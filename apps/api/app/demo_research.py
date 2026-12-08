"""Import anonymized SocialPersona text into local preview accounts."""

from datetime import datetime, timezone
import json
from pathlib import Path
import re
from sqlite3 import Connection

from fastapi import HTTPException

from . import demo_profiles

SOURCE = "socialpersona"
SOURCE_SIGNAL = "socialpersona_preview"
ACCOUNT_NAME = re.compile(r"user([1-9]\d{0,2})")
SOURCE_POST = re.compile(r"[0-9a-f]{16}")


def init_schema(conn: Connection) -> None:
    conn.execute("""CREATE TABLE IF NOT EXISTS demo_research_imports (
        user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        source_id TEXT NOT NULL UNIQUE
    )""")
    if "preview_source" not in {row[1] for row in conn.execute("PRAGMA table_info(social_posts)")}:
        conn.execute("ALTER TABLE social_posts ADD COLUMN preview_source TEXT")


def interest_labels(profile: dict) -> list[tuple[str, str]]:
    labels = {}
    for field, kind in (("long_term_interests", "stable_interest"), ("short_term_interests", "recent_topic")):
        for domain in profile.get("domains", []):
            if domain.get("status") != "active":
                continue
            for item in domain.get(field, []):
                label = " ".join(str(item.get("label") or "").split())[:100]
                if label:
                    labels.setdefault(label.casefold(), (kind, label))
    return list(labels.values())


def load_posts(path: Path, source_id: str, moderate) -> list[tuple[str, str]]:
    posts = {}
    with path.open(encoding="utf-8") as lines:
        for line in lines:
            try:
                entry = json.loads(line)
                posted_at = datetime.fromisoformat(entry.get("created_at") or "")
                if posted_at.tzinfo is None:
                    # The local export omits offsets. Keep dates stable across devices.
                    posted_at = posted_at.replace(tzinfo=timezone.utc)
                key = entry.get("post_id") or ""
                text = str(entry.get("text") or "").strip()[:2000]
                if entry.get("user_id") != source_id or not SOURCE_POST.fullmatch(key) or not text:
                    continue
                moderate(text)
            except (AttributeError, ValueError, TypeError, HTTPException):
                continue
            posts.setdefault(key, (posted_at.astimezone(timezone.utc).isoformat(), text))
    return sorted(posts.values())


def import_accounts(conn: Connection, source: Path, timestamp: str, moderate) -> int:
    accounts = conn.execute(f"""SELECT u.id,u.username,u.email FROM users u JOIN user_profiles p ON p.user_id=u.id
        WHERE {demo_profiles.FIXTURE_ACCOUNT_SQL} AND u.role='user' AND u.status='active'
          AND NOT EXISTS (SELECT 1 FROM demo_research_imports r WHERE r.user_id=u.id)
        ORDER BY u.id""").fetchall()
    count = 0
    for account in accounts:
        match = ACCOUNT_NAME.fullmatch(account["username"])
        if not match or account["email"] != f"{account['username']}@{demo_profiles.DOMAIN}":
            continue
        index = int(match[1])
        source_id = f"anon_{index:05d}"
        folder = source / source_id
        try:
            profile = json.loads((folder / "gold_profile.json").read_text(encoding="utf-8"))
            if profile.get("user_id") != source_id:
                continue
            posts = load_posts(folder / "posts.jsonl", source_id, moderate)
            labels = interest_labels(profile)
        except (OSError, UnicodeError, ValueError, TypeError, AttributeError):
            continue
        if not posts:
            continue

        owner = account["id"]
        conn.execute("INSERT INTO demo_research_imports VALUES(?,?)", (owner, source_id))
        conn.executemany("""INSERT INTO social_posts(user_id,text,posted_at,is_used_for_profile,visibility,status,created_at,preview_source)
                            VALUES(?,?,?,0,'public_tags','active',?,?)""",
                         ((owner, text, date, date, SOURCE) for date, text in posts))
        if labels:
            conn.execute("DELETE FROM profile_signals WHERE user_id=? AND source_type='weave_demo'", (owner,))
            conn.executemany("""INSERT INTO profile_signals(user_id,signal_type,label,normalized_label,confidence,
                                confirmation_status,source_type,source_post_ids,created_at,updated_at)
                                VALUES(?,?,?,?,1,'confirmed',?,'[]',?,?)""",
                             ((owner, kind, label, label.casefold(), SOURCE_SIGNAL, timestamp, timestamp)
                              for kind, label in labels[:24]))
            first, second, original_bio = demo_profiles.EXAMPLE_INTERESTS[(index - 1) % len(demo_profiles.EXAMPLE_INTERESTS)]
            supplied = [label for _, label in labels[:8]]
            conn.execute("UPDATE user_profiles SET bio='' WHERE user_id=? AND bio=?", (owner, original_bio))
            conn.execute("""UPDATE introduction_preferences SET topics=? WHERE user_id=? AND topics=?
                AND activities='[]' AND availability='' AND location='' AND circle=''""",
                         (json.dumps(supplied, ensure_ascii=False), owner, json.dumps([first, second])))
        count += 1
    return count
