"""SQLite persistence layer for BriefReady (users, drafts, dictionaries).

Configuration:
    DATABASE_PATH  Path to the SQLite database file (default: ./briefready.db).

Deployment note (Render):
    Render's free filesystem is ephemeral — local SQLite files are wiped on
    restart or redeploy. Mount a Render Persistent Disk and set DATABASE_PATH
    to a path on that disk (for example, /var/data/briefready.db).

PostgreSQL migration note:
    To move to managed PostgreSQL (via DATABASE_URL), replace sqlite3 calls in
    this module with psycopg (v3) using %s placeholders, SERIAL/BIGSERIAL or
    UUID keys, and JSONB columns for payload_json / words_json. Route handlers
    in app.py only call the helper functions exported here.
"""

from __future__ import annotations

import json
import os
import sqlite3
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator

BASE_DIR = Path(__file__).resolve().parent


def get_database_path() -> str:
    configured = (os.getenv("DATABASE_PATH") or "").strip()
    if configured:
        return configured
    return str(BASE_DIR / "briefready.db")


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


@contextmanager
def get_conn() -> Iterator[sqlite3.Connection]:
    db_path = get_database_path()
    parent = Path(db_path).parent
    if db_path != ":memory:" and str(parent) not in ("", "."):
        parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(db_path, timeout=10.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def init_db() -> None:
    """Create tables if they do not exist."""
    with get_conn() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS users (
                id TEXT PRIMARY KEY,
                email TEXT NOT NULL UNIQUE,
                name TEXT NOT NULL,
                password_hash TEXT,
                google_sub TEXT UNIQUE,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS drafts (
                id TEXT PRIMARY KEY,
                user_id TEXT NOT NULL,
                title TEXT NOT NULL,
                score INTEGER NOT NULL DEFAULT 0,
                readiness_label TEXT NOT NULL DEFAULT '',
                payload_json TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_drafts_user_updated
                ON drafts (user_id, updated_at DESC);

            CREATE TABLE IF NOT EXISTS dictionaries (
                user_id TEXT PRIMARY KEY,
                words_json TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
            );
            """
        )


# ---------------------------------------------------------------------------
# Users
# ---------------------------------------------------------------------------


def _serialize_user(row: sqlite3.Row | None) -> dict[str, Any] | None:
    if row is None:
        return None
    return {
        "id": row["id"],
        "email": row["email"],
        "name": row["name"],
        "auth_provider": "google" if row["google_sub"] and not row["password_hash"] else (
            "both" if row["google_sub"] else "email"
        ),
        "created_at": row["created_at"],
    }


def get_user_by_id(user_id: str) -> dict[str, Any] | None:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
        return _serialize_user(row)


def get_user_auth_row_by_email(email: str) -> sqlite3.Row | None:
    norm_email = email.strip().lower()
    with get_conn() as conn:
        return conn.execute("SELECT * FROM users WHERE email = ?", (norm_email,)).fetchone()


def create_email_user(email: str, name: str, password_hash: str) -> dict[str, Any]:
    norm_email = email.strip().lower()
    user_id = f"u_{uuid.uuid4().hex}"
    now = _utc_now_iso()
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO users (id, email, name, password_hash, google_sub, created_at)
            VALUES (?, ?, ?, ?, NULL, ?)
            """,
            (user_id, norm_email, name.strip(), password_hash, now),
        )
        row = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
        return _serialize_user(row)  # type: ignore[return-value]


def upsert_google_user(google_sub: str, email: str, name: str) -> dict[str, Any]:
    norm_email = email.strip().lower()
    display_name = (name or norm_email.split("@")[0]).strip()[:80]
    now = _utc_now_iso()
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM users WHERE google_sub = ?", (google_sub,)).fetchone()
        if row is not None:
            conn.execute(
                "UPDATE users SET name = ?, email = ? WHERE id = ?",
                (display_name, norm_email, row["id"]),
            )
            updated = conn.execute("SELECT * FROM users WHERE id = ?", (row["id"],)).fetchone()
            return _serialize_user(updated)  # type: ignore[return-value]

        existing_email = conn.execute(
            "SELECT * FROM users WHERE email = ?", (norm_email,)
        ).fetchone()
        if existing_email is not None:
            conn.execute(
                "UPDATE users SET google_sub = ? WHERE id = ?",
                (google_sub, existing_email["id"]),
            )
            updated = conn.execute(
                "SELECT * FROM users WHERE id = ?", (existing_email["id"],)
            ).fetchone()
            return _serialize_user(updated)  # type: ignore[return-value]

        user_id = f"u_{uuid.uuid4().hex}"
        conn.execute(
            """
            INSERT INTO users (id, email, name, password_hash, google_sub, created_at)
            VALUES (?, ?, ?, NULL, ?, ?)
            """,
            (user_id, norm_email, display_name, google_sub, now),
        )
        created = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
        return _serialize_user(created)  # type: ignore[return-value]


# ---------------------------------------------------------------------------
# Drafts (always strictly scoped to user_id)
# ---------------------------------------------------------------------------


def list_drafts_for_user(user_id: str, limit: int = 50) -> list[dict[str, Any]]:
    with get_conn() as conn:
        rows = conn.execute(
            """
            SELECT id, title, score, readiness_label, payload_json, created_at, updated_at
            FROM drafts
            WHERE user_id = ?
            ORDER BY updated_at DESC
            LIMIT ?
            """,
            (user_id, limit),
        ).fetchall()

    results: list[dict[str, Any]] = []
    for row in rows:
        try:
            payload = json.loads(row["payload_json"])
        except json.JSONDecodeError:
            payload = {}
        results.append(
            {
                "id": row["id"],
                "title": row["title"],
                "score": row["score"],
                "readinessLabel": row["readiness_label"],
                "savedAt": row["updated_at"],
                "source": "cloud",
                **payload,
            }
        )
    return results


def create_draft_for_user(
    user_id: str,
    title: str,
    score: int,
    readiness_label: str,
    payload: dict[str, Any],
    max_per_user: int = 50,
) -> dict[str, Any]:
    draft_id = f"d_{uuid.uuid4().hex}"
    now = _utc_now_iso()
    clean_title = (title or "Untitled draft").strip()[:120]
    payload_json = json.dumps(payload, ensure_ascii=False)

    with get_conn() as conn:
        count = conn.execute(
            "SELECT COUNT(*) AS c FROM drafts WHERE user_id = ?", (user_id,)
        ).fetchone()["c"]
        if count >= max_per_user:
            raise ValueError("DRAFT_LIMIT_REACHED")
        conn.execute(
            """
            INSERT INTO drafts (id, user_id, title, score, readiness_label, payload_json, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (draft_id, user_id, clean_title, int(score), readiness_label[:60], payload_json, now, now),
        )

    return {
        "id": draft_id,
        "title": clean_title,
        "score": int(score),
        "readinessLabel": readiness_label[:60],
        "savedAt": now,
        "source": "cloud",
        **payload,
    }


def delete_draft_for_user(user_id: str, draft_id: str) -> bool:
    with get_conn() as conn:
        cur = conn.execute(
            "DELETE FROM drafts WHERE id = ? AND user_id = ?",
            (draft_id, user_id),
        )
        return cur.rowcount > 0


def rename_draft_for_user(user_id: str, draft_id: str, new_title: str) -> dict[str, Any] | None:
    clean_title = " ".join((new_title or "").strip().split())[:120]
    if not clean_title:
        return None
    now = _utc_now_iso()
    with get_conn() as conn:
        cur = conn.execute(
            """
            UPDATE drafts
            SET title = ?, updated_at = ?
            WHERE id = ? AND user_id = ?
            """,
            (clean_title, now, draft_id, user_id),
        )
        if cur.rowcount == 0:
            return None
        row = conn.execute(
            "SELECT id, title, score, readiness_label, updated_at FROM drafts WHERE id = ? AND user_id = ?",
            (draft_id, user_id),
        ).fetchone()
    if row is None:
        return None
    return {
        "id": row["id"],
        "title": row["title"],
        "score": row["score"],
        "readinessLabel": row["readiness_label"],
        "savedAt": row["updated_at"],
    }


# ---------------------------------------------------------------------------
# Dictionaries (always strictly scoped to user_id)
# ---------------------------------------------------------------------------


def get_dictionary_for_user(user_id: str) -> list[str]:
    with get_conn() as conn:
        row = conn.execute(
            "SELECT words_json FROM dictionaries WHERE user_id = ?", (user_id,)
        ).fetchone()
    if row is None:
        return []
    try:
        parsed = json.loads(row["words_json"])
        return [w for w in parsed if isinstance(w, str)] if isinstance(parsed, list) else []
    except json.JSONDecodeError:
        return []


def set_dictionary_for_user(user_id: str, words: list[str]) -> list[str]:
    now = _utc_now_iso()
    cleaned: list[str] = []
    seen: set[str] = set()
    for raw in words[:100]:
        if not isinstance(raw, str):
            continue
        w = " ".join(raw.strip().split())[:60]
        if not w:
            continue
        key = w.lower()
        if key not in seen:
            seen.add(key)
            cleaned.append(w)

    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO dictionaries (user_id, words_json, updated_at)
            VALUES (?, ?, ?)
            ON CONFLICT (user_id) DO UPDATE SET
                words_json = excluded.words_json,
                updated_at = excluded.updated_at
            """,
            (user_id, json.dumps(cleaned, ensure_ascii=False), now),
        )
    return cleaned
