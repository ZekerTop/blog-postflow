"""草稿存储（SQLite）：与发布历史、配置共用同一个数据库文件。"""
import json
import sqlite3
from datetime import datetime
from pathlib import Path

SCHEMA = """
CREATE TABLE IF NOT EXISTS drafts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  data_json TEXT NOT NULL
);
"""


class DraftStore:
    def __init__(self, path: Path):
        path.parent.mkdir(parents=True, exist_ok=True)
        self.db = sqlite3.connect(path, check_same_thread=False)
        self.db.row_factory = sqlite3.Row
        self.db.executescript(SCHEMA)

    @staticmethod
    def _row(row: sqlite3.Row) -> dict:
        return {
            "id": row["id"],
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
            "data": json.loads(row["data_json"]),
        }

    def create(self, data: dict) -> dict:
        now = datetime.now().isoformat(timespec="seconds")
        cur = self.db.execute(
            "INSERT INTO drafts (created_at, updated_at, data_json) VALUES (?, ?, ?)",
            (now, now, json.dumps(data, ensure_ascii=False)),
        )
        self.db.commit()
        return self.get(cur.lastrowid)

    def update(self, draft_id: int, data: dict) -> dict | None:
        now = datetime.now().isoformat(timespec="seconds")
        cur = self.db.execute(
            "UPDATE drafts SET updated_at = ?, data_json = ? WHERE id = ?",
            (now, json.dumps(data, ensure_ascii=False), draft_id),
        )
        self.db.commit()
        if cur.rowcount == 0:
            return None
        return self.get(draft_id)

    def get(self, draft_id: int) -> dict | None:
        row = self.db.execute("SELECT * FROM drafts WHERE id = ?", (draft_id,)).fetchone()
        return self._row(row) if row else None

    def list(self, limit: int = 200) -> list[dict]:
        rows = self.db.execute(
            "SELECT * FROM drafts ORDER BY updated_at DESC, id DESC LIMIT ?", (limit,)
        ).fetchall()
        return [self._row(r) for r in rows]

    def count(self) -> int:
        return int(self.db.execute("SELECT COUNT(*) FROM drafts").fetchone()[0])

    def delete(self, draft_id: int) -> bool:
        cur = self.db.execute("DELETE FROM drafts WHERE id = ?", (draft_id,))
        self.db.commit()
        return cur.rowcount > 0
