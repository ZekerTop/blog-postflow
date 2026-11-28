import pytest

from app.core.errors import BadRequest, NotFound
from app.services.drafts import DraftService
from app.storage.draft_store import DraftStore


@pytest.fixture
def drafts(tmp_path):
    return DraftService(DraftStore(tmp_path / "db.sqlite"))


def test_crud_and_list_order(drafts):
    d1 = drafts.create({"title": "第一篇", "body": "内容一", "tags": [" AI ", ""]})
    d2 = drafts.create({"body": "仅正文草稿"})
    assert d1["id"] < d2["id"]
    assert d1["data"]["tags"] == ["AI"]
    assert drafts.count() == 2

    items = drafts.list()
    assert [x["id"] for x in items] == [d2["id"], d1["id"]]

    updated = drafts.update(d1["id"], {"title": "第一篇（改）", "body": "新正文", "blog_ids": ["blog1"]})
    assert updated["data"]["title"] == "第一篇（改）"
    assert updated["data"]["blog_ids"] == ["blog1"]
    assert drafts.get(d1["id"])["data"]["body"] == "新正文"

    assert drafts.delete(d2["id"]) == {"ok": True}
    assert drafts.count() == 1
    assert drafts.delete_if_exists(d2["id"]) is False
    assert drafts.delete_if_exists(d1["id"]) is True
    assert drafts.count() == 0


def test_allows_incomplete_fields(drafts):
    d = drafts.create({"title": "只有标题", "slug": "not valid slug!", "date": ""})
    assert d["data"]["title"] == "只有标题"
    assert d["data"]["slug"] == "not valid slug!"
    assert d["data"]["date"] == ""


def test_rejects_empty_draft(drafts):
    with pytest.raises(BadRequest, match="草稿内容为空"):
        drafts.create({"title": "  ", "body": "\n ", "tags": [" "]})


def test_missing_draft_raises_not_found(drafts):
    with pytest.raises(NotFound, match="草稿 #999 不存在"):
        drafts.get(999)
    with pytest.raises(NotFound, match="草稿 #999 不存在"):
        drafts.update(999, {"title": "t"})
    with pytest.raises(NotFound, match="草稿 #999 不存在"):
        drafts.delete(999)
