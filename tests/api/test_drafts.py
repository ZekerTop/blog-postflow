from tests.conftest import POST, login


def test_drafts_require_login_and_csrf(client):
    assert client.get("/api/drafts").status_code == 401
    assert client.post("/api/drafts", json={"title": "x"}).status_code == 401
    h = login(client)
    assert client.post("/api/drafts", json={"title": "x"}).status_code == 403
    assert client.post("/api/drafts", headers=h, json={"title": "x"}).status_code == 200


def test_drafts_crud_and_me_count(client):
    h = login(client)
    assert client.get("/api/me").json()["draft_count"] == 0

    created = client.post(
        "/api/drafts",
        headers=h,
        json={"title": "草稿标题", "body": "草稿正文", "tags": ["AI"], "blog_ids": ["blog1"]},
    ).json()
    did = created["id"]
    assert client.get("/api/me").json()["draft_count"] == 1

    items = client.get("/api/drafts").json()
    assert len(items) == 1 and items[0]["id"] == did
    assert client.get(f"/api/drafts/{did}").json()["data"]["title"] == "草稿标题"

    updated = client.post(
        f"/api/drafts/{did}",
        headers=h,
        json={"title": "改后标题", "body": "改后正文", "blog_ids": ["blog1", "blog2"]},
    ).json()
    assert updated["data"]["title"] == "改后标题"
    assert updated["data"]["blog_ids"] == ["blog1", "blog2"]

    assert client.post(f"/api/drafts/{did}/delete", headers=h).json() == {"ok": True}
    assert client.get(f"/api/drafts/{did}").status_code == 404
    assert client.get("/api/me").json()["draft_count"] == 0


def test_publish_auto_deletes_draft_only_when_all_succeed(client, fake_github):
    h = login(client)

    # 1. Partial failure preserves draft
    d1 = client.post("/api/drafts", headers=h, json={"title": "T", "body": "B"}).json()
    fake_github.fail_repos.add("o/r2")
    rec1 = client.post(
        "/api/publish",
        headers=h,
        json={"post": POST, "blog_ids": ["blog1", "blog2"], "draft_id": d1["id"]},
    ).json()
    assert not rec1.get("draft_deleted")
    assert client.get(f"/api/drafts/{d1['id']}").status_code == 200

    # 2. All succeed -> draft auto-removed
    fake_github.fail_repos.clear()
    rec2 = client.post(
        "/api/publish",
        headers=h,
        json={"post": POST, "blog_ids": ["blog1", "blog2"], "overwrite": True, "draft_id": d1["id"]},
    ).json()
    assert rec2.get("draft_deleted") is True
    assert client.get(f"/api/drafts/{d1['id']}").status_code == 404
    assert client.get("/api/me").json()["draft_count"] == 0

    # 3. Non-existent draft_id still allows publish to succeed cleanly
    rec3 = client.post(
        "/api/publish",
        headers=h,
        json={"post": POST, "blog_ids": ["blog1"], "overwrite": True, "draft_id": 9999},
    ).json()
    assert rec3["results"][0]["ok"] is True
    assert rec3.get("draft_deleted") is False
