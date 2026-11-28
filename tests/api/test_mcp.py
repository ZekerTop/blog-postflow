import json

from tests.conftest import login


def test_mcp_auth_and_rate_limit(client):
    # Unconfigured MCP token -> 401
    r = client.post("/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "ping"})
    assert r.status_code == 401 and "尚未配置 MCP Token" in r.json()["detail"]

    # Generate token in settings (returns plaintext once, masked in /api/config)
    h = login(client)
    gen = client.post("/api/config/mcp/generate", headers=h).json()
    token = gen["token"]
    assert token.startswith("pf_")
    assert gen["mcp_token"]["set"] is True and gen["mcp_token"]["source"] == "page"
    assert token not in client.get("/api/config").text

    # Wrong bearer token -> 401, then rate-limited 429 after 20 failures
    for _ in range(20):
        bad = client.post("/mcp", headers={"Authorization": "Bearer wrong"},
                          json={"jsonrpc": "2.0", "id": 1, "method": "ping"})
        assert bad.status_code == 401
    locked = client.post("/mcp", headers={"Authorization": f"Bearer {token}"},
                         json={"jsonrpc": "2.0", "id": 1, "method": "ping"})
    assert locked.status_code == 429


def test_mcp_http_end_to_end_and_clear_token(client):
    h = login(client)
    token = client.post("/api/config/mcp/generate", headers=h).json()["token"]
    auth = {"Authorization": f"Bearer {token}"}

    # GET 405, DELETE 204
    g = client.get("/mcp", headers=auth)
    assert g.status_code == 405 and g.headers["allow"] == "POST"
    assert client.delete("/mcp", headers=auth).status_code == 204

    # initialize + notifications/initialized (202) + tools/list
    init = client.post("/mcp", headers=auth, json={"jsonrpc": "2.0", "id": 1, "method": "initialize",
                                                   "params": {"protocolVersion": "2025-03-26"}})
    assert init.status_code == 200 and init.headers["cache-control"] == "no-store"
    assert init.json()["result"]["serverInfo"]["name"] == "postflow"

    notif = client.post("/mcp", headers=auth, json={"jsonrpc": "2.0", "method": "notifications/initialized"})
    assert notif.status_code == 202

    # create_draft via MCP -> visible in /api/drafts and /api/me draft_count
    call = client.post("/mcp", headers=auth, json={
        "jsonrpc": "2.0", "id": 2, "method": "tools/call",
        "params": {"name": "create_draft", "arguments": {
            "title": "MCP 上传的文章", "body": "## 小节\n\n正文内容", "tags": ["MCP"], "categories": ["AI"],
        }},
    })
    assert call.status_code == 200
    created = json.loads(call.json()["result"]["content"][0]["text"])
    assert created["blog_ids"] == ["blog1", "blog2"]

    drafts = client.get("/api/drafts").json()
    assert len(drafts) == 1 and drafts[0]["id"] == created["id"]
    assert drafts[0]["data"]["title"] == "MCP 上传的文章"
    assert client.get("/api/me").json()["draft_count"] == 1

    # Clear token disables /mcp immediately
    cleared = client.post("/api/config/mcp/clear", headers=h).json()
    assert cleared["mcp_token"] == {"set": False, "hint": "", "source": ""}
    assert client.post("/mcp", headers=auth, json={"jsonrpc": "2.0", "id": 3, "method": "ping"}).status_code == 401
