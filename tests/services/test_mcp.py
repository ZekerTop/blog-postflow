import asyncio
import json

import pytest

from app.services.ai import AIService
from app.services.drafts import DraftService
from app.services.mcp import MCPService
from app.storage.draft_store import DraftStore


@pytest.fixture
def mcp_env(config, tmp_path):
    drafts = DraftService(DraftStore(tmp_path / "drafts.sqlite"))
    ai = AIService(config)
    return MCPService(config, drafts, ai), drafts, ai


def test_mcp_protocol_handshake_and_errors(mcp_env):
    mcp, _, _ = mcp_env
    run = asyncio.run

    init = run(mcp.handle({"jsonrpc": "2.0", "id": 1, "method": "initialize",
                           "params": {"protocolVersion": "2025-11-25"}}))
    assert init["result"]["protocolVersion"] == "2025-11-25"
    assert init["result"]["serverInfo"]["name"] == "postflow"

    init_old = run(mcp.handle({"jsonrpc": "2.0", "id": 2, "method": "initialize",
                               "params": {"protocolVersion": "1999-01-01"}}))
    assert init_old["result"]["protocolVersion"] == "2025-03-26"

    assert run(mcp.handle({"jsonrpc": "2.0", "id": 3, "method": "ping"}))["result"] == {}

    listed = run(mcp.handle({"jsonrpc": "2.0", "id": 4, "method": "tools/list"}))
    names = [t["name"] for t in listed["result"]["tools"]]
    assert names == ["list_blogs", "create_draft", "list_drafts", "get_draft", "update_draft", "delete_draft"]

    assert run(mcp.handle({"jsonrpc": "2.0", "id": 5, "method": "nope"}))["error"]["code"] == -32601
    assert run(mcp.handle({"jsonrpc": "2.0", "id": 6, "method": "tools/call",
                           "params": {"name": "nope", "arguments": {}}}))["error"]["code"] == -32602


def test_mcp_tools_crud_and_auto_enrich(mcp_env, monkeypatch):
    mcp, drafts, ai = mcp_env
    run = asyncio.run

    # list_blogs
    res = run(mcp.handle({"jsonrpc": "2.0", "id": 1, "method": "tools/call",
                          "params": {"name": "list_blogs", "arguments": {}}}))
    blogs = json.loads(res["result"]["content"][0]["text"])["blogs"]
    assert [b["id"] for b in blogs] == ["blog1", "blog2"]

    # create_draft defaults blog_ids to all blogs & auto_enrich fills only missing fields
    async def fake_suggest(title, body):
        return {
            "title": title or "AI 标题",
            "slug": "ai-generated-slug",
            "description": "AI 生成的描述",
            "keywords": ["AI", "MCP"],
        }

    monkeypatch.setattr(ai, "suggest", fake_suggest)
    created_res = run(mcp.handle({"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {
        "name": "create_draft",
        "arguments": {"title": "手写标题", "body": "正文内容", "description": "手写描述", "auto_enrich": True},
    }}))
    assert not created_res["result"]["isError"]
    created = json.loads(created_res["result"]["content"][0]["text"])
    assert created["title"] == "手写标题"
    assert created["description"] == "手写描述"
    assert created["slug"] == "ai-generated-slug"
    assert created["keywords"] == ["AI", "MCP"]
    assert created["blog_ids"] == ["blog1", "blog2"]
    assert created["date"]

    did = created["id"]

    # list_drafts with query
    listed = run(mcp.handle({"jsonrpc": "2.0", "id": 3, "method": "tools/call",
                             "params": {"name": "list_drafts", "arguments": {"query": "手写"}}}))
    items = json.loads(listed["result"]["content"][0]["text"])["drafts"]
    assert len(items) == 1 and items[0]["id"] == did

    # get_draft
    got = run(mcp.handle({"jsonrpc": "2.0", "id": 4, "method": "tools/call",
                          "params": {"name": "get_draft", "arguments": {"draft_id": did}}}))
    assert json.loads(got["result"]["content"][0]["text"])["data"]["body"] == "正文内容"

    # update_draft partial merge keeps untouched fields
    upd = run(mcp.handle({"jsonrpc": "2.0", "id": 5, "method": "tools/call",
                          "params": {"name": "update_draft",
                                     "arguments": {"draft_id": did, "tags": ["MCP"], "blog_ids": ["blog1"]}}}))
    updated = json.loads(upd["result"]["content"][0]["text"])
    assert updated["data"]["title"] == "手写标题"
    assert updated["data"]["tags"] == ["MCP"]
    assert updated["data"]["blog_ids"] == ["blog1"]

    # unknown blog & empty draft return isError: True
    bad_blog = run(mcp.handle({"jsonrpc": "2.0", "id": 6, "method": "tools/call",
                               "params": {"name": "create_draft", "arguments": {"title": "x", "blog_ids": ["nope"]}}}))
    assert bad_blog["result"]["isError"] is True and "未知博客" in bad_blog["result"]["content"][0]["text"]

    empty_err = run(mcp.handle({"jsonrpc": "2.0", "id": 7, "method": "tools/call",
                                "params": {"name": "create_draft", "arguments": {}}}))
    assert empty_err["result"]["isError"] is True

    # delete_draft & missing draft error
    deleted = run(mcp.handle({"jsonrpc": "2.0", "id": 8, "method": "tools/call",
                              "params": {"name": "delete_draft", "arguments": {"draft_id": did}}}))
    assert json.loads(deleted["result"]["content"][0]["text"]) == {"ok": True}
    assert drafts.count() == 0

    missing = run(mcp.handle({"jsonrpc": "2.0", "id": 9, "method": "tools/call",
                              "params": {"name": "get_draft", "arguments": {"draft_id": did}}}))
    assert missing["result"]["isError"] is True and "不存在" in missing["result"]["content"][0]["text"]
