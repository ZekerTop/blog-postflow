import base64
import re
from urllib.parse import quote

import httpx

from ..core.errors import UpstreamError

API = "https://api.github.com"
ANSI_RE = re.compile(r"\x1b\[[0-9;]*m")
TS_RE = re.compile(r"^\d{4}-\d{2}-\d{2}T[\d:.]+Z\s*")
ERR_RE = re.compile(r"(?:^|\b)(?:ERROR|FATAL|Error:|Exception:)")


def extract_log_summary(log_text: str) -> str:
    """从 GitHub Actions 失败日志里抽出最关键的报错摘要（SEO 守门 ❌ 项或错误行），最多 6 行 / 500 字。"""
    lines = [TS_RE.sub("", ANSI_RE.sub("", ln)).strip() for ln in log_text.splitlines()]
    lines = [ln for ln in lines if ln]

    picked: list[str] = []
    # 优先：compare_site.py 报告里的 ❌ 阻断标题及下面最多 5 条页面/文件
    for i, ln in enumerate(lines):
        if ln.startswith("### ❌"):
            picked.append(ln.removeprefix("### ").strip())
            bullets = 0
            for sub in lines[i + 1:]:
                if sub.startswith("### "):
                    break
                if sub.startswith("- "):
                    picked.append(sub)
                    bullets += 1
                    if bullets >= 5:
                        break
    if not picked:
        # 其次：##[error]（排除只有一句 exit code 1 的泛提示）或日志尾部报错行
        gh_errs = [ln.removeprefix("##[error]").strip() for ln in lines if ln.startswith("##[error]")]
        specific = [e for e in gh_errs if not e.startswith("Process completed with exit code")]
        picked = specific or [ln for ln in lines[-80:] if ERR_RE.search(ln)][-5:] or gh_errs

    out: list[str] = []
    total = 0
    for ln in picked[:6]:
        if total + len(ln) > 500:
            break
        out.append(ln)
        total += len(ln) + 1
    return "\n".join(out)


class GitHubError(UpstreamError):
    pass


class GitHub:
    def __init__(self, token: str, transport: httpx.AsyncBaseTransport | None = None):
        self.client = httpx.AsyncClient(
            base_url=API,
            headers={
                "Authorization": f"Bearer {token}",
                "Accept": "application/vnd.github+json",
                "X-GitHub-Api-Version": "2022-11-28",
            },
            timeout=30,
            transport=transport,
        )

    async def _check(self, r: httpx.Response) -> dict:
        if r.status_code >= 400:
            try:
                msg = r.json().get("message", r.text)
            except ValueError:
                msg = r.text
            raise GitHubError(f"GitHub {r.status_code}: {msg}")
        return r.json()

    async def file_sha(self, repo: str, path: str, branch: str) -> str | None:
        r = await self.client.get(f"/repos/{repo}/contents/{quote(path)}", params={"ref": branch})
        if r.status_code == 404:
            return None
        return (await self._check(r))["sha"]

    async def put_file(self, repo: str, path: str, branch: str, content: str, message: str, sha: str | None) -> dict:
        body = {
            "message": message,
            "content": base64.b64encode(content.encode()).decode(),
            "branch": branch,
        }
        if sha:
            body["sha"] = sha
        r = await self.client.put(f"/repos/{repo}/contents/{quote(path)}", json=body)
        data = await self._check(r)
        return {"commit_sha": data["commit"]["sha"], "commit_url": data["commit"]["html_url"]}

    async def get_file(self, repo: str, path: str, branch: str) -> tuple[str, str]:
        """返回 (文本内容, sha)。"""
        r = await self.client.get(f"/repos/{repo}/contents/{quote(path)}", params={"ref": branch})
        if r.status_code == 404:
            raise GitHubError(f"文件不存在：{path}")
        data = await self._check(r)
        return base64.b64decode(data["content"]).decode("utf-8"), data["sha"]

    async def list_files(self, repo: str, branch: str) -> list[str]:
        """分支上的全部文件路径（git tree，递归）。"""
        data = await self._check(await self.client.get(f"/repos/{repo}/git/trees/{quote(branch)}", params={"recursive": "1"}))
        if data.get("truncated"):
            raise GitHubError("仓库文件太多，GitHub 返回的列表被截断了")
        return [t["path"] for t in data["tree"] if t["type"] == "blob"]

    async def commit_files(self, repo: str, branch: str, message: str, changes: dict[str, str | None]) -> dict:
        """一次提交多个改动（内容 = 写入，None = 删除），要么全成功要么全不生效。"""
        ref = await self._check(await self.client.get(f"/repos/{repo}/git/ref/heads/{quote(branch)}"))
        head = ref["object"]["sha"]
        base_tree = (await self._check(await self.client.get(f"/repos/{repo}/git/commits/{head}")))["tree"]["sha"]
        tree = [{"path": p, "mode": "100644", "type": "blob", "sha": None} if c is None
                else {"path": p, "mode": "100644", "type": "blob", "content": c} for p, c in changes.items()]
        new_tree = await self._check(await self.client.post(f"/repos/{repo}/git/trees", json={"base_tree": base_tree, "tree": tree}))
        commit = await self._check(await self.client.post(f"/repos/{repo}/git/commits",
                                                           json={"message": message, "tree": new_tree["sha"], "parents": [head]}))
        await self._check(await self.client.patch(f"/repos/{repo}/git/refs/heads/{quote(branch)}", json={"sha": commit["sha"]}))
        return {"commit_sha": commit["sha"], "commit_url": commit["html_url"]}

    async def check_target(self, repo: str, branch: str, posts_dir: str) -> list[str]:
        """配置自检：仓库可访问、Token 有写权限、分支存在、文章目录存在。返回问题列表，空 = 通过。"""
        r = await self.client.get(f"/repos/{repo}")
        if r.status_code in (401, 403, 404):
            hint = {401: "Token 无效或已过期", 403: "Token 无权访问", 404: "仓库不存在，或 Token 没授权这个仓库"}
            return [f"GitHub {r.status_code}：{hint[r.status_code]}"]
        info = await self._check(r)
        problems = []
        if not info.get("permissions", {}).get("push"):
            problems.append("Token 对这个仓库没有写权限（需要 Contents: Read and write）")
        r = await self.client.get(f"/repos/{repo}/branches/{quote(branch)}")
        if r.status_code == 404:
            return problems + [f"分支 {branch} 不存在"]
        await self._check(r)
        r = await self.client.get(f"/repos/{repo}/contents/{quote(posts_dir.rstrip('/'))}", params={"ref": branch})
        if r.status_code == 404:
            problems.append(f"目录 {posts_dir} 在分支 {branch} 上不存在")
        else:
            await self._check(r)
        return problems

    async def _failure_detail(self, repo: str, run_id: int) -> dict:
        r = await self.client.get(f"/repos/{repo}/actions/runs/{run_id}/jobs", params={"per_page": 10})
        if r.status_code >= 400:
            return {}
        jobs = r.json().get("jobs", [])
        failed_jobs = [j for j in jobs if j.get("conclusion") and j["conclusion"] != "success"]
        if not failed_jobs:
            return {}
        steps = [s["name"] for j in failed_jobs for s in j.get("steps", [])
                 if s.get("conclusion") and s["conclusion"] != "success"]
        detail: dict = {"failed_steps": steps, "job_url": failed_jobs[0].get("html_url", "")}
        job_id = failed_jobs[0].get("id")
        if job_id:
            try:
                lr = await self.client.get(f"/repos/{repo}/actions/jobs/{job_id}/logs", follow_redirects=True)
                if lr.status_code == 200:
                    summary = extract_log_summary(lr.text[-262144:])
                    if summary:
                        detail["error_summary"] = summary
            except Exception:
                pass
        return detail

    async def runs_for_commit(self, repo: str, sha: str) -> list[dict]:
        r = await self.client.get(f"/repos/{repo}/actions/runs", params={"head_sha": sha, "per_page": 5})
        data = await self._check(r)
        out = []
        for w in data.get("workflow_runs", []):
            item = {"name": w["name"], "status": w["status"], "conclusion": w["conclusion"], "url": w["html_url"]}
            if w.get("conclusion") and w["conclusion"] != "success" and w.get("id"):
                try:
                    item |= await self._failure_detail(repo, w["id"])
                except Exception:
                    pass
            out.append(item)
        return out

    async def aclose(self) -> None:
        await self.client.aclose()
