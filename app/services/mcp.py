"""内置 MCP 服务（JSON-RPC 2.0 / Streamable HTTP）：管理服务端草稿箱，不直接发布上线。"""
import json
from datetime import datetime

from ..core.errors import AppError, BadRequest
from .ai import AIService
from .config import ConfigService
from .drafts import DraftService

SUPPORTED_PROTOCOL_VERSIONS = ("2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05")

TOOLS = [
    {
        "name": "list_blogs",
        "description": "列出 Postflow 已配置的博客及其 id、名称、主题适配器和分类目录映射（不含任何密钥）。",
        "inputSchema": {
            "type": "object",
            "properties": {},
            "additionalProperties": False,
        },
        "annotations": {"readOnlyHint": True, "openWorldHint": False},
    },
    {
        "name": "create_draft",
        "description": "创建一篇服务端草稿保存到 Postflow 草稿箱（不会提交到 GitHub 或发布上线）。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "title": {"type": "string", "description": "文章标题"},
                "body": {"type": "string", "description": "Markdown 正文"},
                "slug": {"type": "string", "description": "文章网址 slug（如 python-314-tips）"},
                "date": {"type": "string", "description": "发布时间，YYYY-MM-DDTHH:MM；留空默认当前时间"},
                "tags": {"type": "array", "items": {"type": "string"}, "description": "标签列表"},
                "categories": {"type": "array", "items": {"type": "string"}, "description": "分类列表"},
                "description": {"type": "string", "description": "SEO 描述摘要"},
                "keywords": {"type": "array", "items": {"type": "string"}, "description": "SEO 关键词列表"},
                "cover": {"type": "string", "description": "封面图 URL"},
                "blog_ids": {"type": "array", "items": {"type": "string"}, "description": "目标博客 id 列表；不传则默认全部已配置博客"},
                "auto_enrich": {"type": "boolean", "description": "是否调用 Postflow 已配置的 AI 自动补全未填写的 slug/description/keywords（默认 false）"},
            },
            "additionalProperties": False,
        },
        "annotations": {"destructiveHint": False, "openWorldHint": False},
    },
    {
        "name": "list_drafts",
        "description": "列出 Postflow 草稿箱里的草稿摘要，支持按关键词搜索标题、slug、正文、标签或分类。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "可选搜索关键词"},
                "limit": {"type": "integer", "description": "返回数量上限（1~100，默认 20）", "minimum": 1, "maximum": 100},
            },
            "additionalProperties": False,
        },
        "annotations": {"readOnlyHint": True, "openWorldHint": False},
    },
    {
        "name": "get_draft",
        "description": "按 draft_id 读取草稿完整内容（含正文与全部元数据）。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "draft_id": {"type": "integer", "description": "草稿 ID"},
            },
            "required": ["draft_id"],
            "additionalProperties": False,
        },
        "annotations": {"readOnlyHint": True, "openWorldHint": False},
    },
    {
        "name": "update_draft",
        "description": "局部更新已有草稿，仅覆盖传入的字段，未传入的字段保持不变。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "draft_id": {"type": "integer", "description": "草稿 ID"},
                "title": {"type": "string"},
                "body": {"type": "string"},
                "slug": {"type": "string"},
                "date": {"type": "string"},
                "tags": {"type": "array", "items": {"type": "string"}},
                "categories": {"type": "array", "items": {"type": "string"}},
                "description": {"type": "string"},
                "keywords": {"type": "array", "items": {"type": "string"}},
                "cover": {"type": "string"},
                "blog_ids": {"type": "array", "items": {"type": "string"}},
            },
            "required": ["draft_id"],
            "additionalProperties": False,
        },
        "annotations": {"destructiveHint": False, "idempotentHint": True, "openWorldHint": False},
    },
    {
        "name": "delete_draft",
        "description": "从 Postflow 草稿箱永久删除指定草稿。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "draft_id": {"type": "integer", "description": "草稿 ID"},
            },
            "required": ["draft_id"],
            "additionalProperties": False,
        },
        "annotations": {"destructiveHint": True, "openWorldHint": False},
    },
]

TOOL_NAMES = {t["name"] for t in TOOLS}


def _rpc_error(rid, code: int, message: str) -> dict:
    return {"jsonrpc": "2.0", "id": rid, "error": {"code": code, "message": message}}


def _require_draft_id(args: dict) -> int:
    raw = args.get("draft_id")
    if isinstance(raw, bool) or not isinstance(raw, int):
        raise BadRequest("draft_id 必须是整数")
    return raw


class MCPService:
    def __init__(self, config: ConfigService, drafts: DraftService, ai: AIService):
        self.config = config
        self.drafts = drafts
        self.ai = ai

    def _validate_blog_ids(self, blog_ids: list[str] | None) -> list[str]:
        all_ids = [b.id for b in self.config.blogs()]
        if blog_ids is None:
            return all_ids
        if not isinstance(blog_ids, list) or any(not isinstance(x, str) for x in blog_ids):
            raise BadRequest("blog_ids 必须是字符串数组")
        cleaned = [x.strip() for x in blog_ids if x.strip()]
        valid = set(all_ids)
        unknown = [x for x in cleaned if x not in valid]
        if unknown:
            raise BadRequest(f"未知博客：{unknown}")
        return cleaned

    async def _call_tool(self, name: str, args: dict) -> dict:
        if name == "list_blogs":
            return {
                "blogs": [
                    {
                        "id": b.id,
                        "name": b.name,
                        "adapter": b.adapter,
                        "category_dirs": b.category_dirs,
                        "default_category_dir": b.default_category_dir,
                        "post_url": b.post_url,
                    }
                    for b in self.config.blogs()
                ]
            }

        if name == "create_draft":
            payload = dict(args)
            auto_enrich = bool(payload.pop("auto_enrich", False))
            payload["blog_ids"] = self._validate_blog_ids(payload.get("blog_ids"))
            if not str(payload.get("date") or "").strip():
                payload["date"] = datetime.now().strftime("%Y-%m-%dT%H:%M")
            if auto_enrich:
                suggestion = await self.ai.suggest(
                    str(payload.get("title") or ""), str(payload.get("body") or "")
                )
                if not str(payload.get("title") or "").strip() and suggestion.get("title"):
                    payload["title"] = suggestion["title"]
                if not str(payload.get("slug") or "").strip() and suggestion.get("slug"):
                    payload["slug"] = suggestion["slug"]
                if not str(payload.get("description") or "").strip() and suggestion.get("description"):
                    payload["description"] = suggestion["description"]
                if not payload.get("keywords") and suggestion.get("keywords"):
                    payload["keywords"] = suggestion["keywords"]
            created = self.drafts.create(payload)
            d = created["data"]
            return {
                "id": created["id"],
                "created_at": created["created_at"],
                "updated_at": created["updated_at"],
                "title": d["title"],
                "slug": d["slug"],
                "date": d["date"],
                "tags": d["tags"],
                "categories": d["categories"],
                "description": d["description"],
                "keywords": d["keywords"],
                "cover": d["cover"],
                "blog_ids": d["blog_ids"],
            }

        if name == "list_drafts":
            q = str(args.get("query") or "").strip().lower()
            raw_limit = args.get("limit", 20)
            limit = max(1, min(100, raw_limit if isinstance(raw_limit, int) and not isinstance(raw_limit, bool) else 20))
            items = self.drafts.list()
            out = []
            for item in items:
                d = item["data"]
                if q:
                    haystack = [d.get("title"), d.get("slug"), d.get("body"),
                                *(d.get("tags") or []), *(d.get("categories") or [])]
                    if not any(q in str(x or "").lower() for x in haystack):
                        continue
                body = d.get("body") or ""
                out.append({
                    "id": item["id"],
                    "title": d.get("title") or "",
                    "slug": d.get("slug") or "",
                    "updated_at": item["updated_at"],
                    "char_count": len("".join(body.split())),
                    "blog_ids": d.get("blog_ids") or [],
                    "tags": d.get("tags") or [],
                    "categories": d.get("categories") or [],
                    "excerpt": " ".join(body.split())[:120],
                })
                if len(out) >= limit:
                    break
            return {"drafts": out, "total": len(items)}

        if name == "get_draft":
            return self.drafts.get(_require_draft_id(args))

        if name == "update_draft":
            did = _require_draft_id(args)
            existing = self.drafts.get(did)
            merged = dict(existing["data"])
            for k in ("title", "body", "slug", "date", "tags", "categories", "description", "keywords", "cover"):
                if k in args and args[k] is not None:
                    merged[k] = args[k]
            if "blog_ids" in args and args["blog_ids"] is not None:
                merged["blog_ids"] = self._validate_blog_ids(args["blog_ids"])
            return self.drafts.update(did, merged)

        if name == "delete_draft":
            return self.drafts.delete(_require_draft_id(args))

        raise BadRequest(f"未知工具：{name}")

    async def handle(self, req: dict) -> dict:
        rid = req.get("id")
        if req.get("jsonrpc") != "2.0" or not isinstance(req.get("method"), str):
            return _rpc_error(rid, -32600, "Invalid Request")

        method = req["method"]
        params = req.get("params") or {}
        if not isinstance(params, dict):
            return _rpc_error(rid, -32602, "Invalid params")

        if method == "initialize":
            req_ver = params.get("protocolVersion")
            proto = req_ver if req_ver in SUPPORTED_PROTOCOL_VERSIONS else "2025-03-26"
            return {
                "jsonrpc": "2.0",
                "id": rid,
                "result": {
                    "protocolVersion": proto,
                    "capabilities": {"tools": {"listChanged": False}},
                    "serverInfo": {"name": "postflow", "version": "1.0.0"},
                    "instructions": "用于将文章保存和管理在 Postflow 服务端草稿箱（只写草稿，不会直接发布到博客）。可先调用 list_blogs 查看目标博客 id，再调用 create_draft 保存草稿。",
                },
            }

        if method == "ping":
            return {"jsonrpc": "2.0", "id": rid, "result": {}}

        if method == "tools/list":
            return {"jsonrpc": "2.0", "id": rid, "result": {"tools": TOOLS}}

        if method == "tools/call":
            name = params.get("name")
            args = params.get("arguments") or {}
            if not isinstance(name, str) or name not in TOOL_NAMES:
                return _rpc_error(rid, -32602, f"Unknown tool: {name}")
            if not isinstance(args, dict):
                return _rpc_error(rid, -32602, "Tool arguments must be an object")
            try:
                res = await self._call_tool(name, args)
                return {
                    "jsonrpc": "2.0",
                    "id": rid,
                    "result": {
                        "content": [{"type": "text", "text": json.dumps(res, ensure_ascii=False, indent=2)}],
                        "isError": False,
                    },
                }
            except AppError as e:
                return {
                    "jsonrpc": "2.0",
                    "id": rid,
                    "result": {
                        "content": [{"type": "text", "text": e.message}],
                        "isError": True,
                    },
                }

        return _rpc_error(rid, -32601, f"Method not found: {method}")
