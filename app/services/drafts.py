"""草稿业务：校验、规范化与增删改查。"""
from ..core.errors import BadRequest, NotFound
from ..storage.draft_store import DraftStore


def _clean_list(items) -> list[str]:
    if not items:
        return []
    return [s.strip() for s in items if isinstance(s, str) and s.strip()]


class DraftService:
    def __init__(self, store: DraftStore):
        self.store = store

    def _normalize(self, data: dict) -> dict:
        editing_raw = data.get("editing")
        editing = None
        if isinstance(editing_raw, dict):
            bid = str(editing_raw.get("blog_id") or "").strip()
            path = str(editing_raw.get("path") or "").strip()
            if bid and path:
                editing = {"blog_id": bid, "path": path}

        norm = {
            "title": str(data.get("title") or "").strip(),
            "slug": str(data.get("slug") or "").strip(),
            "date": str(data.get("date") or "").strip(),
            "tags": _clean_list(data.get("tags")),
            "categories": _clean_list(data.get("categories")),
            "description": str(data.get("description") or "").strip(),
            "keywords": _clean_list(data.get("keywords")),
            "cover": str(data.get("cover") or "").strip(),
            "body": str(data.get("body") or ""),
            "blog_ids": _clean_list(data.get("blog_ids")),
            "editing": editing,
        }
        has_text = any(
            [
                norm["title"],
                norm["slug"],
                norm["description"],
                norm["cover"],
                norm["body"].strip(),
            ]
        )
        has_list = any([norm["tags"], norm["categories"], norm["keywords"]])
        if not has_text and not has_list:
            raise BadRequest("草稿内容为空，至少填标题或正文")
        return norm

    def list(self) -> list[dict]:
        return self.store.list()

    def count(self) -> int:
        return self.store.count()

    def get(self, draft_id: int) -> dict:
        d = self.store.get(draft_id)
        if not d:
            raise NotFound(f"草稿 #{draft_id} 不存在")
        return d

    def create(self, data: dict) -> dict:
        return self.store.create(self._normalize(data))

    def update(self, draft_id: int, data: dict) -> dict:
        norm = self._normalize(data)
        d = self.store.update(draft_id, norm)
        if not d:
            raise NotFound(f"草稿 #{draft_id} 不存在")
        return d

    def delete(self, draft_id: int) -> dict:
        if not self.store.delete(draft_id):
            raise NotFound(f"草稿 #{draft_id} 不存在")
        return {"ok": True}

    def delete_if_exists(self, draft_id: int) -> bool:
        return self.store.delete(draft_id)
