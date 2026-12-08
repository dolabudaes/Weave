from __future__ import annotations

import hashlib
import re
import sqlite3
import unicodedata
from contextlib import closing, contextmanager
from datetime import datetime, timedelta, timezone
from typing import Annotated, Any, Literal, Optional, Union
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import APIRouter, Depends, File, Header, HTTPException, Query, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel, Field, StringConstraints, field_validator, model_validator
from starlette.concurrency import run_in_threadpool

from . import activity_ranking, demo_profiles, notifications


def init_schema(conn: sqlite3.Connection) -> None:
    needs_block_backfill = not conn.execute("""
        SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='activity_block_exclusions'
    """).fetchone()
    conn.executescript("""
        CREATE TABLE IF NOT EXISTS activities (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            host_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            title TEXT NOT NULL,
            interest TEXT NOT NULL,
            interest_slug TEXT NOT NULL,
            starts_at TEXT NOT NULL,
            ends_at TEXT NOT NULL,
            location TEXT NOT NULL,
            description TEXT NOT NULL,
            capacity INTEGER NOT NULL CHECK(capacity BETWEEN 2 AND 100),
            visibility TEXT NOT NULL CHECK(visibility IN ('public', 'connections')),
            approval TEXT NOT NULL CHECK(approval IN ('instant', 'request')),
            origin TEXT NOT NULL CHECK(origin IN ('manual', 'noa')),
            created_at TEXT NOT NULL,
            cancelled_at TEXT,
            removed_at TEXT,
            time_zone TEXT
        );
        CREATE INDEX IF NOT EXISTS activities_schedule ON activities(ends_at, starts_at);
        CREATE INDEX IF NOT EXISTS activities_host_schedule ON activities(host_id, starts_at);
        CREATE INDEX IF NOT EXISTS activities_interest ON activities(interest_slug, starts_at);

        CREATE TABLE IF NOT EXISTS activity_members (
            activity_id INTEGER NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            status TEXT NOT NULL CHECK(status IN ('pending', 'joined', 'declined')),
            updated_at TEXT NOT NULL,
            PRIMARY KEY(activity_id, user_id)
        );
        CREATE INDEX IF NOT EXISTS activity_members_user ON activity_members(user_id, status, activity_id);

        CREATE TABLE IF NOT EXISTS activity_saves (
            activity_id INTEGER NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            PRIMARY KEY(activity_id, user_id)
        );
        CREATE INDEX IF NOT EXISTS activity_saves_user ON activity_saves(user_id, activity_id);

        CREATE TABLE IF NOT EXISTS activity_messages (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            activity_id INTEGER NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            text TEXT NOT NULL,
            created_at TEXT NOT NULL,
            removed_at TEXT
        );
        CREATE INDEX IF NOT EXISTS activity_messages_room ON activity_messages(activity_id, id);

        CREATE TABLE IF NOT EXISTS interest_follows (
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            interest_slug TEXT NOT NULL,
            PRIMARY KEY(user_id, interest_slug)
        );

        CREATE TABLE IF NOT EXISTS activity_covers (
            activity_id INTEGER PRIMARY KEY REFERENCES activities(id) ON DELETE CASCADE,
            jpeg BLOB,
            status TEXT NOT NULL CHECK(status IN ('pending', 'approved', 'rejected')),
            version INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS activity_invites (
            activity_id INTEGER NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            notification_id INTEGER NOT NULL,
            PRIMARY KEY(activity_id, user_id)
        );
        CREATE TABLE IF NOT EXISTS activity_exclusions (
            activity_id INTEGER NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            removed_at TEXT NOT NULL,
            PRIMARY KEY(activity_id, user_id)
        );
        CREATE INDEX IF NOT EXISTS activity_exclusions_user ON activity_exclusions(user_id, activity_id);
        CREATE TABLE IF NOT EXISTS activity_publish_keys (
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            key TEXT NOT NULL,
            payload_hash TEXT NOT NULL,
            activity_id INTEGER NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
            PRIMARY KEY(user_id, key)
        );
        CREATE TABLE IF NOT EXISTS activity_rate_events (
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            action TEXT NOT NULL,
            created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS activity_rate_actor ON activity_rate_events(user_id, action, created_at);
        CREATE INDEX IF NOT EXISTS activity_rate_expiry ON activity_rate_events(created_at);
        CREATE TRIGGER IF NOT EXISTS activity_invite_notification_cleanup AFTER DELETE ON activity_invites
        BEGIN
            DELETE FROM notifications WHERE id=OLD.notification_id AND type='activity_invite';
        END;
        CREATE TRIGGER IF NOT EXISTS activity_block_cleanup AFTER INSERT ON blocks
        BEGIN
            DELETE FROM activity_members
                WHERE (user_id=NEW.blocked_user_id AND activity_id IN (SELECT id FROM activities WHERE host_id=NEW.blocker_user_id))
                    OR (user_id=NEW.blocker_user_id AND activity_id IN (SELECT id FROM activities WHERE host_id=NEW.blocked_user_id));
            DELETE FROM activity_saves
                WHERE (user_id=NEW.blocked_user_id AND activity_id IN (SELECT id FROM activities WHERE host_id=NEW.blocker_user_id))
                    OR (user_id=NEW.blocker_user_id AND activity_id IN (SELECT id FROM activities WHERE host_id=NEW.blocked_user_id));
            DELETE FROM activity_invites
                WHERE (user_id=NEW.blocked_user_id AND activity_id IN (SELECT id FROM activities WHERE host_id=NEW.blocker_user_id))
                    OR (user_id=NEW.blocker_user_id AND activity_id IN (SELECT id FROM activities WHERE host_id=NEW.blocked_user_id));
        END;
        CREATE TRIGGER IF NOT EXISTS activity_block_exclusions AFTER INSERT ON blocks
        BEGIN
            INSERT OR IGNORE INTO activity_exclusions(activity_id, user_id, removed_at)
                SELECT id, NEW.blocked_user_id, COALESCE(NEW.created_at,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
                FROM activities WHERE host_id=NEW.blocker_user_id
                UNION ALL
                SELECT id, NEW.blocker_user_id, COALESCE(NEW.created_at,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
                FROM activities WHERE host_id=NEW.blocked_user_id;
        END;
    """)
    for table, additions in (("activities", ("removed_at", "time_zone")), ("activity_messages", ("removed_at",))):
        columns = {row[1] for row in conn.execute(f"PRAGMA table_info({table})")}
        for column in additions:
            if column not in columns:
                conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} TEXT")
    if needs_block_backfill:
        conn.execute("""
            WITH host_blocks(host_id,user_id,created_at) AS (
                SELECT blocker_user_id,blocked_user_id,created_at FROM blocks
                UNION
                SELECT blocked_user_id,blocker_user_id,created_at FROM blocks
            )
            INSERT OR IGNORE INTO activity_exclusions(activity_id,user_id,removed_at)
            SELECT a.id,u.id,COALESCE(b.created_at,?) FROM host_blocks b
            JOIN activities a ON a.host_id=b.host_id JOIN users u ON u.id=b.user_id
        """, (timestamp(),))


Title = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
Interest = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
Location = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=160)]
Description = Annotated[str, StringConstraints(strip_whitespace=True, max_length=2000)]
Capacity = Annotated[int, Field(ge=2, le=100)]
Duration = Annotated[int, Field(ge=15, le=1440)]
Visibility = Literal["public", "connections"]
Approval = Literal["instant", "request"]
Origin = Literal["manual", "noa"]
Scope = Literal["discover", "upcoming", "hosting", "past", "saved", "profile", "discussions"]


class ActivityTimeFields(BaseModel):
    time_zone: Optional[Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]] = None

    @field_validator("starts_at", mode="before", check_fields=False)
    @classmethod
    def validate_start(cls, value):
        if isinstance(value, datetime):
            return value
        if isinstance(value, str):
            try:
                return datetime.fromisoformat(value.replace("Z", "+00:00"))
            except ValueError:
                pass
        if value is None:
            return value
        raise ValueError("Choose a valid activity date and time")


class ActivityIn(ActivityTimeFields):
    title: Title
    interest: Interest
    starts_at: datetime
    location: Location
    description: Description = ""
    capacity: Capacity
    visibility: Visibility = "public"
    approval: Approval = "instant"
    origin: Origin = "manual"
    duration_minutes: Duration = 120


class ActivityPatch(ActivityTimeFields):
    title: Optional[Title] = None
    interest: Optional[Interest] = None
    starts_at: Optional[datetime] = None
    location: Optional[Location] = None
    description: Optional[Description] = None
    capacity: Optional[Capacity] = None
    visibility: Optional[Visibility] = None
    approval: Optional[Approval] = None
    origin: Optional[Origin] = None
    duration_minutes: Optional[Duration] = None

    @model_validator(mode="after")
    def validate_updates(self):
        if any(getattr(self, field) is None for field in self.model_fields_set - {"time_zone"}):
            raise ValueError("Activity fields cannot be null")
        return self


class GroupMessageIn(BaseModel):
    text: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2000)]


class ActivityReportIn(BaseModel):
    category: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=50)]
    description: Annotated[str, StringConstraints(strip_whitespace=True, max_length=1000)] = ""


class InterestFollowIn(BaseModel):
    following: bool


class InviteIn(BaseModel):
    user_id: Annotated[int, Field(gt=0)]


class CoverReviewIn(BaseModel):
    approved: bool
    version: Annotated[int, Field(gt=0)]


def folded(value: str) -> str:
    return unicodedata.normalize("NFKC", value).casefold().strip()


def interest_key(value: str) -> str:
    key = re.sub(r"[^\w]+", "-", folded(value)).strip("-_")
    return {"gallery": "exhibitions", "exhibition": "exhibitions"}.get(key, key)


def valid_interest(value: str) -> str:
    key = interest_key(value)
    if not key:
        raise HTTPException(422, "Enter an interest")
    return key


def timestamp(value: Optional[datetime] = None) -> str:
    return (value or datetime.now(timezone.utc)).astimezone(timezone.utc).isoformat(timespec="microseconds")


def normalized_date(value: Union[datetime, str]) -> datetime:
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00")) if isinstance(value, str) else value
        return parsed.replace(tzinfo=timezone.utc) if parsed.tzinfo is None else parsed.astimezone(timezone.utc)
    except (ValueError, OverflowError):
        raise HTTPException(422, "Choose a valid activity date") from None


def date_range(starts_at: datetime, duration_minutes: int, time_zone: Optional[str] = None) -> tuple[str, str]:
    try:
        zone = ZoneInfo(time_zone) if time_zone else None
    except (ValueError, ZoneInfoNotFoundError):
        raise HTTPException(422, "Choose a valid time zone") from None
    try:
        if starts_at.utcoffset() is not None:
            start = starts_at.astimezone(timezone.utc)
        elif zone is None:
            raise HTTPException(422, "Provide a time zone or UTC offset")
        else:
            candidates = {starts_at.replace(tzinfo=zone, fold=fold).astimezone(timezone.utc) for fold in (0, 1)}
            candidates = {instant for instant in candidates if instant.astimezone(zone).replace(tzinfo=None) == starts_at}
            if not candidates:
                raise HTTPException(422, "This local time does not exist because the clocks change")
            if len(candidates) > 1:
                raise HTTPException(422, "This local time occurs twice. Provide a UTC offset")
            start = candidates.pop()
        return timestamp(start), timestamp(start + timedelta(minutes=duration_minutes))
    except (OverflowError, ValueError):
        raise HTTPException(422, "Choose a valid activity date") from None


def blocked_sql(person: str, viewer: str) -> str:
    return f"""NOT EXISTS (
        SELECT 1 FROM blocks b
        WHERE (b.blocker_user_id={person} AND b.blocked_user_id={viewer})
           OR (b.blocker_user_id={viewer} AND b.blocked_user_id={person})
    )"""


def connected_sql(person: str, viewer: str) -> str:
    return f"""EXISTS (
        SELECT 1 FROM connections c WHERE c.status='active'
          AND ((c.user_a_id={person} AND c.user_b_id={viewer})
            OR (c.user_b_id={person} AND c.user_a_id={viewer}))
    )"""


AVAILABLE_IDENTITY_SQL = demo_profiles.available_identity_sql(":allow_demo")


PROFILE_FIELDS = f"""
    u.id, CASE WHEN u.id=:viewer_id OR p.show_name=1 THEN u.username ELSE '' END AS username,
    CASE WHEN u.id=:viewer_id OR p.show_name=1 THEN NULLIF({demo_profiles.PROFILE_NAME_SQL},'') END AS display_name,
    CASE WHEN u.id=:viewer_id OR p.show_name=1 THEN p.avatar_url END AS avatar_url,
    CASE WHEN u.id=:viewer_id OR p.show_name=1 THEN {demo_profiles.FIXTURE_ACCOUNT_SQL} ELSE 0 END AS person_is_demo
"""
ACTIVITY_ROWS = f"""
    SELECT a.*, {PROFILE_FIELDS}, u.id AS person_id, u.is_test_account AS is_demo,
        COALESCE(m.status,'none') AS member_status, s.user_id IS NOT NULL AS saved,
        f.user_id IS NOT NULL AS followed, cover.status AS cover_status, cover.version AS cover_version
    FROM activities a
    JOIN users u ON u.id=a.host_id AND u.status='active'
    LEFT JOIN user_profiles p ON p.user_id=u.id
    LEFT JOIN activity_members m ON m.activity_id=a.id AND m.user_id=:viewer_id
    LEFT JOIN activity_saves s ON s.activity_id=a.id AND s.user_id=:viewer_id
    LEFT JOIN interest_follows f ON f.interest_slug=a.interest_slug AND f.user_id=:viewer_id
    LEFT JOIN activity_covers cover ON cover.activity_id=a.id
    WHERE a.removed_at IS NULL AND {AVAILABLE_IDENTITY_SQL} AND (:segregate=0 OR u.is_test_account=:test_account)
      AND {blocked_sql("u.id", ":viewer_id")}
      AND NOT EXISTS (SELECT 1 FROM activity_exclusions x WHERE x.activity_id=a.id AND x.user_id=:viewer_id)
      AND (a.cancelled_at IS NULL OR a.host_id=:viewer_id OR m.status IN ('joined','pending'))
      AND (a.host_id=:viewer_id OR a.visibility='public' OR m.status IN ('joined','pending')
           OR {connected_sql("u.id", ":viewer_id")})
"""
ACTIVE = "a.removed_at IS NULL AND a.cancelled_at IS NULL AND a.ends_at>:now"
SCOPES = {
    "discover": ACTIVE,
    "upcoming": ACTIVE + " AND m.status IN ('joined','pending')",
    "hosting": "a.host_id=:viewer_id",
    "past": f"NOT ({ACTIVE}) AND (a.host_id=:viewer_id OR m.status IN ('joined','pending'))",
    "saved": "s.user_id IS NOT NULL",
    "discussions": "(a.host_id=:viewer_id OR m.status='joined')",
    "profile": """a.visibility='public' AND a.cancelled_at IS NULL AND a.ends_at<=:now
        AND (a.host_id=:person_id OR EXISTS (SELECT 1 FROM activity_members member
            WHERE member.activity_id=a.id AND member.user_id=:person_id AND member.status='joined'))""",
}


def profile(row, id_column="id") -> dict[str, Any]:
    return {
        "id": row[id_column],
        "username": row["username"],
        "display_name": row["display_name"] or row["username"] or "Member",
        "avatar_url": row["avatar_url"],
        "is_demo": bool(row["person_is_demo"]),
    }


def cover_url(activity_id: int, version: int) -> str:
    return f"/activities/{activity_id}/cover?v={version}"


class ActivityService:
    def __init__(self, open_db, moderate, normalize_cover, max_cover_bytes: int, segregate_accounts,
                 directory_query, directory_parameters):
        self.open_db = open_db
        self.moderate = moderate
        self.normalize_cover = normalize_cover
        self.max_cover_bytes = max_cover_bytes
        self.segregate_accounts = segregate_accounts
        self.directory_query = directory_query
        self.directory_parameters = directory_parameters

    @contextmanager
    def transaction(self, *, write=False):
        with closing(self.open_db()) as conn, conn:
            conn.execute("BEGIN IMMEDIATE" if write else "BEGIN")
            yield conn

    def params(self, user) -> dict[str, Any]:
        production = self.segregate_accounts()
        return {"viewer_id": user["id"], "now": timestamp(), "segregate": int(production),
                "allow_demo": int(demo_profiles.enabled(production)), "test_account": user.get("is_test_account", 0)}

    def row(self, conn, activity_id, params):
        return conn.execute(ACTIVITY_ROWS + " AND a.id=:activity_id", {**params, "activity_id": activity_id}).fetchone()

    def require_activity(self, conn, activity_id, params):
        row = self.row(conn, activity_id, params)
        if row is None:
            raise HTTPException(404, "Activity not found")
        return row

    def visible_activity(self, activity_id: int, user: dict[str, Any]) -> Optional[dict[str, Any]]:
        params = self.params(user)
        with self.transaction() as conn:
            row = self.row(conn, activity_id, params)
            return self.present(conn, row, params) if row else None

    def require_past_participation(self, conn, activity_id, user):
        params = self.params(user)
        row = self.require_activity(conn, activity_id, params)
        if (row["cancelled_at"] or row["is_demo"] or row["ends_at"] > params["now"]
                or (row["host_id"] != user["id"] and row["member_status"] != "joined")):
            raise HTTPException(404, "Past activity not found")
        return row

    def list_activities(self, user, scope, interest="", q="", limit=30, *, from_at=None, to_at=None, location=None,
                        active_only=False, person_id=None, sort="recommended", offset=0):
        params = self.params(user)
        params.update(interest=valid_interest(interest) if interest.strip() else "", q=folded(q),
                      location=folded(location or ""), limit=limit, person_id=person_id,
                      from_at=timestamp(normalized_date(from_at)) if from_at else "",
                      to_at=timestamp(normalized_date(to_at)) if to_at else "")
        conditions = SCOPES[scope] + (f" AND {ACTIVE}" if active_only else "")
        if scope == "discussions":
            order = f"({ACTIVE}) DESC, CASE WHEN {ACTIVE} THEN a.starts_at END, a.starts_at DESC, a.id DESC"
        elif scope in ("hosting", "past", "profile"):
            order = "a.starts_at DESC, a.id DESC"
        else:
            order = "a.starts_at, a.id"
        with self.transaction() as conn:
            preferences = activity_ranking.get_preferences(conn, user["id"]) if scope == "discover" else None
            ranked = bool(preferences and preferences["personalize"] and sort == "recommended")
            nearby = scope == "discover" and sort == "nearby"
            params.update(nearby=int(nearby), limit=activity_ranking.MAX_RANKED_ACTIVITIES if ranked else limit,
                          offset=0 if ranked else offset)
            conn.create_function("matches_city", 1, lambda location: activity_ranking.city_matches(
                location, preferences["city"] if preferences else ""
            ), deterministic=True)
            if scope == "profile":
                if person_id is None:
                    raise HTTPException(422, "Choose a member to view")
                allowed = conn.execute(self.directory_query + " AND u.id=? AND p.share_activity_history=1",
                                       (*self.directory_parameters(user), person_id)).fetchone()
                if not allowed:
                    return []
            conn.create_function("text_fold", 1, folded, deterministic=True)
            rows = conn.execute(ACTIVITY_ROWS + f""" AND ({conditions})
                AND (:interest='' OR a.interest_slug=:interest)
                AND (:q='' OR instr(text_fold(a.title || ' ' || a.interest || ' ' || a.location || ' ' || a.description), :q)>0)
                AND (:location='' OR instr(text_fold(a.location), :location)>0)
                AND (:nearby=0 OR matches_city(a.location))
                AND (:from_at='' OR a.ends_at>:from_at)
                AND (:to_at='' OR a.starts_at<:to_at)
                ORDER BY {order} LIMIT :limit OFFSET :offset
            """, params).fetchall()
            if ranked:
                ordered = activity_ranking.ranked_activities(conn, rows, user["id"], preferences,
                    offset=offset, limit=limit, interest_key=interest_key)
                return [{**self.present(conn, row, params), "recommendation_reason": reason} for row, reason in ordered]
            items = [self.present(conn, row, params) for row in rows]
            if scope == "discussions":
                for item in items:
                    messages = group_messages(conn, params, item["id"], limit=1)
                    item["last_message_preview"] = messages[0]["text"] if messages else ""
                    item["last_message_at"] = messages[0]["created_at"] if messages else None
            return items

    def find_activities(self, user, interest="", q="", limit=12, from_at=None, to_at=None, location=None):
        return self.list_activities(user, "discover", interest, q, min(max(limit, 1), 100),
                                    from_at=from_at, to_at=to_at, location=location, sort="soon")

    def hosted_activities(self, user, limit=12):
        return self.list_activities(user, "hosting", limit=min(max(limit, 1), 100), active_only=True)

    def roster(self, conn, activity_id, params, state, include_private):
        rows = conn.execute(f"""
            SELECT {PROFILE_FIELDS}
            FROM activity_members m JOIN users u ON u.id=m.user_id AND u.status='active'
            LEFT JOIN user_profiles p ON p.user_id=u.id
            WHERE m.activity_id=:activity_id AND m.status=:state AND {blocked_sql("u.id", ":viewer_id")}
              AND {AVAILABLE_IDENTITY_SQL} AND (:segregate=0 OR u.is_test_account=:test_account)
              AND (:include_private=1 OR (p.discoverable=1 AND p.show_name=1)
                   OR {connected_sql("u.id", ":viewer_id")})
            ORDER BY m.updated_at,m.user_id
        """, {**params, "activity_id": activity_id, "state": state, "include_private": include_private}).fetchall()
        return [profile(row) for row in rows]

    def present(self, conn, row, params):
        host = profile(row, "person_id")
        hosting = params["viewer_id"] == host["id"]
        count = joined_count(conn, row["id"])
        remaining = max(0, row["capacity"] - count)
        if row["cancelled_at"]:
            status = "cancelled"
        elif row["ends_at"] <= params["now"]:
            status = "ended"
        else:
            status = "open" if remaining else "full"
        review = row["cover_status"] if hosting or row["cover_status"] == "approved" else None
        result = {field: row[field] for field in (
            "title", "interest", "starts_at", "ends_at", "location", "description", "capacity", "visibility",
            "approval", "origin", "time_zone",
        )}
        result.update(
            id=row["id"], status=status, host=host, saved=bool(row["saved"]), is_demo=bool(row["is_demo"]),
            duration_minutes=duration(row), joined_count=count, remaining=remaining,
            viewer_status="host" if hosting else row["member_status"],
            participants=[host, *self.roster(conn, row["id"], params, "joined", hosting or row["member_status"] == "joined")],
            cover_review=review, cover_url=cover_url(row["id"], row["cover_version"])
            if review in ("pending", "approved") else None,
        )
        if hosting:
            result["requests"] = self.roster(conn, row["id"], params, "pending", True)
        return result


def duration(row) -> int:
    return int((datetime.fromisoformat(row["ends_at"]) - datetime.fromisoformat(row["starts_at"])).total_seconds() / 60)


def require_host(row, user_id) -> None:
    if row["host_id"] != user_id:
        raise HTTPException(403, "Only the host can manage this activity")


def require_open(row, now) -> None:
    if row["cancelled_at"] or row["ends_at"] <= now:
        raise HTTPException(409, "This activity has closed")


def require_chat_member(row, user_id) -> None:
    if row["host_id"] != user_id and row["member_status"] != "joined":
        raise HTTPException(403, "Join this activity to use its group chat")


def joined_count(conn, activity_id) -> int:
    return 1 + conn.execute(
        "SELECT COUNT(*) FROM activity_members WHERE activity_id=? AND status='joined'", (activity_id,),
    ).fetchone()[0]


def require_seat(conn, row) -> None:
    if joined_count(conn, row["id"]) >= row["capacity"]:
        raise HTTPException(409, "This activity is full")


def require_available(conn, user_id, starts_at, ends_at, activity_id=0) -> None:
    conflict = conn.execute("""
        SELECT 1 FROM activities a LEFT JOIN activity_members m
          ON m.activity_id=a.id AND m.user_id=:user_id AND m.status='joined'
        WHERE a.id<>:activity_id AND a.removed_at IS NULL AND a.cancelled_at IS NULL
          AND a.starts_at<:ends AND a.ends_at>:starts
          AND (a.host_id=:user_id OR m.user_id IS NOT NULL)
    """, {"user_id": user_id, "activity_id": activity_id, "starts": starts_at, "ends": ends_at}).fetchone()
    if conflict:
        raise HTTPException(409, "This time overlaps another activity")


def set_membership(conn, activity_id, user_id, status, now) -> None:
    conn.execute("""
        INSERT INTO activity_members(activity_id,user_id,status,updated_at) VALUES(?,?,?,?)
        ON CONFLICT(activity_id,user_id) DO UPDATE SET status=excluded.status,updated_at=excluded.updated_at
    """, (activity_id, user_id, status, now))


def exclude_participant(conn, activity_id, user_id, now):
    conn.execute("INSERT OR IGNORE INTO activity_exclusions(activity_id,user_id,removed_at) VALUES(?,?,?)",
                 (activity_id, user_id, now))
    for table in ("activity_members", "activity_saves", "activity_invites"):
        conn.execute(f"DELETE FROM {table} WHERE activity_id=? AND user_id=?", (activity_id, user_id))


RATE_LIMITS = {
    "message": ((60, 12), (3600, 120)),
    "invite": ((3600, 25),),
    "report": ((3600, 10),),
    "request": ((3600, 15),),
}


def require_rate_capacity(conn, user_id: int, action: str, now: str) -> None:
    instant = datetime.fromisoformat(now)
    for seconds, limit in RATE_LIMITS[action]:
        cutoff = timestamp(instant - timedelta(seconds=seconds))
        bucket = conn.execute("""
            SELECT COUNT(*) AS count, MIN(created_at) AS oldest FROM activity_rate_events
            WHERE user_id=? AND action=? AND created_at>?
        """, (user_id, action, cutoff)).fetchone()
        if bucket["count"] >= limit:
            waits = datetime.fromisoformat(bucket["oldest"]) + timedelta(seconds=seconds) - instant
            retry_after = max(1, int(waits.total_seconds()) + 1)
            raise HTTPException(429, "Too many attempts. Try again later.", headers={"Retry-After": str(retry_after)})
    conn.execute("DELETE FROM activity_rate_events WHERE created_at<=?", (timestamp(instant - timedelta(hours=1)),))
    conn.execute("INSERT INTO activity_rate_events(user_id,action,created_at) VALUES(?,?,?)", (user_id, action, now))


def notice_members(conn, row, params, *, include_pending=False) -> list[int]:
    return [person["id"] for person in conn.execute(f"""
        SELECT u.id FROM (
            SELECT :host_id AS user_id UNION ALL
            SELECT user_id FROM activity_members WHERE activity_id=:activity_id
              AND (status='joined' OR (:include_pending AND status='pending'))
        ) recipients JOIN users u ON u.id=recipients.user_id
        WHERE u.id<>:viewer_id AND u.status='active' AND {blocked_sql("u.id", ":viewer_id")}
          AND {blocked_sql("u.id", ":host_id")}
          AND {AVAILABLE_IDENTITY_SQL} AND (:segregate=0 OR u.is_test_account=:test_account)
          AND NOT EXISTS (SELECT 1 FROM activity_exclusions x WHERE x.activity_id=:activity_id AND x.user_id=u.id)
    """, {**params, "activity_id": row["id"], "host_id": row["host_id"], "include_pending": include_pending})]


def message_payload(row) -> dict[str, Any]:
    return {"id": row["message_id"], "activity_id": row["activity_id"], "user_id": row["id"],
            "sender": profile(row), "text": row["text"], "created_at": row["created_at"]}


def group_messages(conn, params, activity_id, after_id=None, message_id=None, *, limit=100):
    return conn.execute(f"""
        SELECT m.id AS message_id, m.activity_id, m.text, m.created_at, {PROFILE_FIELDS}
        FROM activity_messages m JOIN users u ON u.id=m.user_id AND u.status='active'
        LEFT JOIN user_profiles p ON p.user_id=u.id
        WHERE m.activity_id=:activity_id AND m.removed_at IS NULL AND {blocked_sql("u.id", ":viewer_id")}
          AND {AVAILABLE_IDENTITY_SQL} AND (:segregate=0 OR u.is_test_account=:test_account)
          AND NOT EXISTS (SELECT 1 FROM activity_exclusions x WHERE x.activity_id=m.activity_id AND x.user_id=u.id)
          AND (:message_id IS NULL OR m.id=:message_id) AND (:after_id IS NULL OR m.id>:after_id)
        ORDER BY m.id {'DESC' if after_id is None else 'ASC'} LIMIT :message_limit
    """, {**params, "activity_id": activity_id, "message_id": message_id, "after_id": after_id,
          "message_limit": limit}).fetchall()


def export_owned(conn, user_id: int) -> dict[str, list[dict[str, Any]]]:
    selections = {
        "hosted": "SELECT * FROM activities WHERE host_id=? ORDER BY id",
        "memberships": "SELECT activity_id,status,updated_at FROM activity_members WHERE user_id=? ORDER BY activity_id",
        "saved": "SELECT activity_id FROM activity_saves WHERE user_id=? ORDER BY activity_id",
        "messages": """SELECT id,activity_id,text,created_at FROM activity_messages
            WHERE user_id=? AND removed_at IS NULL ORDER BY id""",
        "interest_follows": "SELECT interest_slug FROM interest_follows WHERE user_id=? ORDER BY interest_slug",
    }
    return {name: [dict(row) for row in conn.execute(sql, (user_id,))] for name, sql in selections.items()}


def remove_reported_content(conn, activity_id, message_id, now, remember_deletion):
    if message_id is not None:
        message = conn.execute("""
            SELECT created_at FROM activity_messages WHERE id=? AND activity_id=? AND removed_at IS NULL
        """, (message_id, activity_id)).fetchone()
        if message:
            remember_deletion("activity_message", message_id, message["created_at"])
            conn.execute("UPDATE activity_messages SET removed_at=?,text='' WHERE id=?", (now, message_id))
    elif activity_id is not None:
        activity = conn.execute("SELECT created_at FROM activities WHERE id=? AND removed_at IS NULL", (activity_id,)).fetchone()
        if activity:
            remember_deletion("activity", activity_id, activity["created_at"])
            conn.execute("UPDATE activities SET removed_at=? WHERE id=?", (now, activity_id))
            conn.execute("DELETE FROM activity_invites WHERE activity_id=?", (activity_id,))


def router(service: ActivityService, community_user, admin_user, audit, encode_json, remember_deletion) -> APIRouter:
    routes = APIRouter()

    @routes.get("/activities")
    def list_activities(interest: str = Query("", max_length=100), q: str = Query("", max_length=200),
                        scope: Scope = "discover", limit: int = Query(30, ge=1, le=100),
                        sort: activity_ranking.ActivitySort = "recommended", offset: int = Query(0, ge=0, le=10000),
                        from_at: Optional[str] = Query(None, max_length=48),
                        to_at: Optional[str] = Query(None, max_length=48),
                        person_id: Optional[int] = Query(None, ge=1),
                        user=Depends(community_user)):
        if from_at and to_at and normalized_date(from_at) >= normalized_date(to_at):
            raise HTTPException(422, "Choose an end time after the start time")
        return service.list_activities(user, scope, interest, q, limit, person_id=person_id, sort=sort,
                                       offset=offset, from_at=from_at, to_at=to_at)

    @routes.post("/activities")
    def create_activity(body: ActivityIn, user=Depends(community_user), idempotency_key: Optional[str] = Header(
            None, min_length=1, max_length=128, pattern=r"^[!-~]+$")):
        interest_slug = valid_interest(body.interest)
        start, end = date_range(body.starts_at, body.duration_minutes, body.time_zone)
        payload_hash = hashlib.sha256(encode_json({**body.model_dump(mode="json"), "starts_at": start}).encode()).hexdigest()
        with service.transaction(write=True) as conn:
            params = service.params(user)
            if idempotency_key is not None:
                replay = conn.execute("""
                    SELECT activity_id,payload_hash FROM activity_publish_keys WHERE user_id=? AND key=?
                """, (user["id"], idempotency_key)).fetchone()
                if replay:
                    if replay["payload_hash"] != payload_hash:
                        raise HTTPException(409, "This idempotency key was already used with different activity details")
                    return service.present(conn, service.require_activity(conn, replay["activity_id"], params), params)
            service.moderate(body.title, body.interest, body.location, body.description)
            if start <= params["now"]:
                raise HTTPException(422, "Choose a start time in the future")
            require_available(conn, user["id"], start, end)
            added = conn.execute("""
                INSERT INTO activities(host_id,title,interest,interest_slug,starts_at,ends_at,location,
                                       description,capacity,visibility,approval,origin,created_at,time_zone)
                VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            """, (user["id"], body.title, body.interest, interest_slug, start, end, body.location, body.description,
                  body.capacity, body.visibility, body.approval, body.origin, params["now"], body.time_zone))
            if idempotency_key is not None:
                conn.execute("INSERT INTO activity_publish_keys(user_id,key,payload_hash,activity_id) VALUES(?,?,?,?)",
                             (user["id"], idempotency_key, payload_hash, added.lastrowid))
            return service.present(conn, service.require_activity(conn, added.lastrowid, params), params)

    @routes.get("/activities/{activity_id}")
    def get_activity(activity_id: int, user=Depends(community_user)):
        result = service.visible_activity(activity_id, user)
        if result is None:
            raise HTTPException(404, "Activity not found")
        return result

    @routes.patch("/activities/{activity_id}")
    def edit_activity(activity_id: int, body: ActivityPatch, user=Depends(community_user)):
        with service.transaction(write=True) as conn:
            params = service.params(user)
            row = service.require_activity(conn, activity_id, params)
            require_host(row, user["id"])
            require_open(row, params["now"])
            changes = body.model_dump(exclude_unset=True)
            if changes.pop("origin", row["origin"]) != row["origin"]:
                raise HTTPException(422, "The activity's origin cannot change")
            combined = {**dict(row), **changes}
            service.moderate(combined["title"], combined["interest"], combined["location"], combined["description"])
            interest_slug = valid_interest(combined["interest"])
            requested_start = combined["starts_at"]
            if isinstance(requested_start, str):
                requested_start = normalized_date(requested_start)
            start, end = date_range(requested_start, combined.get("duration_minutes", duration(row)), combined["time_zone"])
            if start != row["starts_at"] and start <= params["now"]:
                raise HTTPException(422, "Choose a start time in the future")
            if combined["capacity"] < joined_count(conn, activity_id):
                raise HTTPException(409, "Capacity cannot be lower than the number of attendees")
            if (start, end) != (row["starts_at"], row["ends_at"]):
                require_available(conn, user["id"], start, end, activity_id)
            conn.execute("""
                UPDATE activities SET title=?,interest=?,interest_slug=?,starts_at=?,ends_at=?,location=?,description=?,
                                      capacity=?,visibility=?,approval=?,time_zone=? WHERE id=?
            """, (combined["title"], combined["interest"], interest_slug, start, end, combined["location"],
                  combined["description"], combined["capacity"], combined["visibility"], combined["approval"],
                  combined["time_zone"], activity_id))
            if (start, end, combined["location"], combined["time_zone"]) != (
                    row["starts_at"], row["ends_at"], row["location"], row["time_zone"]):
                for recipient in notice_members(conn, row, params, include_pending=True):
                    notifications.record(conn, recipient, "activity_updated", activity_id, params["now"], actor_id=user["id"])
            return service.present(conn, service.require_activity(conn, activity_id, params), params)

    @routes.post("/activities/{activity_id}/requests/{user_id}/{action}")
    def review_request(activity_id: int, user_id: int, action: Literal["approve", "decline"], user=Depends(community_user)):
        next_state = "joined" if action == "approve" else "declined"
        with service.transaction(write=True) as conn:
            params = service.params(user)
            row = service.require_activity(conn, activity_id, params)
            require_host(row, user["id"])
            requested = conn.execute("""
                SELECT m.status FROM activity_members m JOIN users u ON u.id=m.user_id AND u.status='active'
                WHERE m.activity_id=? AND m.user_id=?
            """, (activity_id, user_id)).fetchone()
            if not requested or requested["status"] not in ("pending", next_state):
                raise HTTPException(404, "Request not found")
            if requested["status"] == "pending":
                require_open(row, params["now"])
                if action == "approve":
                    require_seat(conn, row)
                    require_available(conn, user_id, row["starts_at"], row["ends_at"], activity_id)
                set_membership(conn, activity_id, user_id, next_state, params["now"])
                kind = "activity_request_approved" if action == "approve" else "activity_request_declined"
                notifications.record(conn, user_id, kind, activity_id, params["now"], actor_id=user["id"],
                                     dedupe=f"{activity_id}:{params['now']}")
            return service.present(conn, service.require_activity(conn, activity_id, params), params)

    @routes.delete("/activities/{activity_id}/participants/{user_id}")
    def remove_participant(activity_id: int, user_id: int, user=Depends(community_user)):
        with service.transaction(write=True) as conn:
            params = service.params(user)
            row = service.require_activity(conn, activity_id, params)
            require_host(row, user["id"])
            member = conn.execute("""
                SELECT 1 FROM activity_members WHERE activity_id=? AND user_id=? AND status IN ('joined','pending')
            """, (activity_id, user_id)).fetchone()
            if member:
                remember_deletion(f"activity_participant/{user_id}", activity_id, row["created_at"])
                exclude_participant(conn, activity_id, user_id, params["now"])
                notifications.record(conn, user_id, "activity_removed", activity_id, params["now"], actor_id=user["id"],
                                     dedupe=str(activity_id))
            elif not conn.execute("SELECT 1 FROM activity_exclusions WHERE activity_id=? AND user_id=?",
                                  (activity_id, user_id)).fetchone():
                raise HTTPException(404, "Participant not found")
            return service.present(conn, service.require_activity(conn, activity_id, params), params)

    @routes.get("/activities/{activity_id}/messages")
    def read_messages(activity_id: int, after_id: Optional[int] = Query(None, ge=0), user=Depends(community_user)):
        params = service.params(user)
        with service.transaction(write=True) as conn:
            row = service.require_activity(conn, activity_id, params)
            require_chat_member(row, user["id"])
            messages = group_messages(conn, params, activity_id, after_id=after_id)
            notifications.mark_conversation_read(conn, user["id"], "activity_message", activity_id,
                                                [message["message_id"] for message in messages], params["now"])
            return [message_payload(message) for message in (reversed(messages) if after_id is None else messages)]

    @routes.post("/activities/{activity_id}/messages")
    def post_message(activity_id: int, body: GroupMessageIn, user=Depends(community_user)):
        service.moderate(body.text)
        with service.transaction(write=True) as conn:
            params = service.params(user)
            row = service.require_activity(conn, activity_id, params)
            require_chat_member(row, user["id"])
            require_open(row, params["now"])
            require_rate_capacity(conn, user["id"], "message", params["now"])
            message_id = conn.execute(
                "INSERT INTO activity_messages(activity_id,user_id,text,created_at) VALUES(?,?,?,?)",
                (activity_id, user["id"], body.text, params["now"]),
            ).lastrowid
            for recipient in notice_members(conn, row, params):
                notifications.record(conn, recipient, "activity_message", activity_id, params["now"], actor_id=user["id"],
                                     message_id=message_id, dedupe=str(message_id))
            return message_payload(group_messages(conn, params, activity_id, message_id=message_id)[0])

    def submit_report(activity_id, body, user, message_id=None):
        with service.transaction(write=True) as conn:
            params = service.params(user)
            row = service.require_activity(conn, activity_id, params)
            target = row["host_id"]
            if message_id is not None:
                require_chat_member(row, user["id"])
                messages = group_messages(conn, params, activity_id, message_id=message_id)
                if not messages:
                    raise HTTPException(404, "Message not found")
                target = messages[0]["id"]
            if target == user["id"]:
                raise HTTPException(404, "Report target not found")
            existing = conn.execute("""
                SELECT * FROM reports WHERE reporter_user_id=? AND activity_id=? AND activity_message_id IS ?
                  AND status='open' ORDER BY id DESC LIMIT 1
            """, (user["id"], activity_id, message_id)).fetchone()
            if existing:
                return dict(existing)
            require_rate_capacity(conn, user["id"], "report", params["now"])
            return dict(conn.execute("""
                INSERT INTO reports(reporter_user_id,reported_user_id,activity_id,activity_message_id,category,
                                    description,status,created_at)
                VALUES(?,?,?,?,?,?,'open',?) RETURNING *
            """, (user["id"], target, activity_id, message_id, body.category, body.description, params["now"])).fetchone())

    @routes.post("/activities/{activity_id}/report")
    def report_activity(activity_id: int, body: ActivityReportIn, user=Depends(community_user)):
        return submit_report(activity_id, body, user)

    @routes.post("/activities/{activity_id}/messages/{message_id}/report")
    def report_activity_message(activity_id: int, message_id: int, body: ActivityReportIn, user=Depends(community_user)):
        return submit_report(activity_id, body, user, message_id)

    @routes.post("/activities/{activity_id}/invite")
    def invite(activity_id: int, body: InviteIn, user=Depends(community_user)):
        with service.transaction(write=True) as conn:
            params = service.params(user)
            row = service.require_activity(conn, activity_id, params)
            require_host(row, user["id"])
            require_open(row, params["now"])
            recipient = conn.execute(f"""
                SELECT u.id, COALESCE(m.status,'none') AS member_status FROM users u
                LEFT JOIN activity_members m ON m.activity_id=:activity_id AND m.user_id=u.id
                WHERE u.id=:recipient AND u.id<>:viewer_id AND u.status='active'
                  AND {AVAILABLE_IDENTITY_SQL} AND (:segregate=0 OR u.is_test_account=:test_account)
                  AND {connected_sql("u.id", ":viewer_id")} AND {blocked_sql("u.id", ":viewer_id")}
                  AND NOT EXISTS (SELECT 1 FROM activity_exclusions x WHERE x.activity_id=:activity_id AND x.user_id=u.id)
            """, {**params, "recipient": body.user_id, "activity_id": activity_id}).fetchone()
            if recipient is None or recipient["member_status"] == "declined":
                raise HTTPException(404, "An active connection could not be found")
            existing = conn.execute("SELECT 1 FROM activity_invites WHERE activity_id=? AND user_id=?",
                                    (activity_id, body.user_id)).fetchone()
            if not existing and recipient["member_status"] == "none":
                require_seat(conn, row)
                require_rate_capacity(conn, user["id"], "invite", params["now"])
                notice_id = notifications.record(conn, body.user_id, "activity_invite", activity_id, params["now"],
                                                 actor_id=user["id"], dedupe=str(activity_id))
                conn.execute("INSERT INTO activity_invites(activity_id,user_id,notification_id) VALUES(?,?,?)",
                             (activity_id, body.user_id, notice_id))
            return {"invited": True}

    def save_cover(activity_id: int, raw: bytes, user):
        # Decode outside the write transaction. Recheck ownership before updating the row.
        with service.transaction() as conn:
            params = service.params(user)
            row = service.require_activity(conn, activity_id, params)
            require_host(row, user["id"])
            require_open(row, params["now"])
        jpeg = service.normalize_cover(raw)
        with service.transaction(write=True) as conn:
            params = service.params(user)
            row = service.require_activity(conn, activity_id, params)
            require_host(row, user["id"])
            require_open(row, params["now"])
            conn.execute("""
                INSERT INTO activity_covers(activity_id,jpeg,status,version) VALUES(?,?,'pending',1)
                ON CONFLICT(activity_id) DO UPDATE SET jpeg=excluded.jpeg,status='pending',version=activity_covers.version+1
            """, (activity_id, jpeg))
            return service.present(conn, service.require_activity(conn, activity_id, params), params)

    @routes.post("/activities/{activity_id}/cover")
    async def upload_cover(activity_id: int, file: UploadFile = File(...), user=Depends(community_user)):
        raw = await file.read(service.max_cover_bytes + 1)
        if len(raw) > service.max_cover_bytes:
            raise HTTPException(413, "Choose a photo under 8 MB")
        return await run_in_threadpool(save_cover, activity_id, raw, user)

    @routes.get("/activities/{activity_id}/cover")
    def read_cover(activity_id: int, v: Optional[int] = Query(None, ge=1), user=Depends(community_user)):
        params = service.params(user)
        with service.transaction() as conn:
            row = service.row(conn, activity_id, params)
            if not (row and (row["host_id"] == user["id"] or row["cover_status"] == "approved")):
                raise HTTPException(404, "Cover not found")
            cover = conn.execute("""
                SELECT jpeg FROM activity_covers WHERE activity_id=? AND status IN ('pending','approved')
                  AND (? IS NULL OR version=?)
            """, (activity_id, v, v)).fetchone()
            return cover_response(cover)

    def cover_response(cover):
        if not cover or not cover["jpeg"]:
            raise HTTPException(404, "Cover not found")
        return Response(cover["jpeg"], media_type="image/jpeg",
                        headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"})

    @routes.get("/admin/activity-covers/{activity_id}/image")
    def read_cover_for_review(activity_id: int, v: int = Query(..., ge=1), admin=Depends(admin_user)):
        with service.transaction() as conn:
            cover = conn.execute("""
                SELECT cover.jpeg FROM activity_covers cover JOIN activities a ON a.id=cover.activity_id
                WHERE cover.activity_id=? AND cover.version=? AND cover.status='pending' AND a.removed_at IS NULL
            """, (activity_id, v)).fetchone()
            return cover_response(cover)

    @routes.get("/admin/activity-covers")
    def list_covers(admin=Depends(admin_user)):
        params = service.params(admin)
        with service.transaction() as conn:
            rows = conn.execute(f"""
                SELECT {PROFILE_FIELDS}, a.id AS activity_id,a.title,cover.version
                FROM activity_covers cover JOIN activities a ON a.id=cover.activity_id
                JOIN users u ON u.id=a.host_id
                LEFT JOIN user_profiles p ON p.user_id=u.id
                WHERE cover.status='pending' AND a.removed_at IS NULL ORDER BY a.id LIMIT 100
            """, params).fetchall()
            return [{"id": row["activity_id"], "title": row["title"], "host": profile(row), "version": row["version"],
                     "cover_url": f"/admin/activity-covers/{row['activity_id']}/image?v={row['version']}",
                     "cover_review": "pending"} for row in rows]

    @routes.patch("/admin/activity-covers/{activity_id}")
    def review_cover(activity_id: int, body: CoverReviewIn, admin=Depends(admin_user)):
        status = "approved" if body.approved else "rejected"
        with service.transaction(write=True) as conn:
            change = conn.execute("""
                UPDATE activity_covers SET status=?, jpeg=CASE WHEN ? THEN jpeg END
                WHERE activity_id=? AND version=? AND status='pending'
                  AND EXISTS (SELECT 1 FROM activities a WHERE a.id=activity_covers.activity_id AND a.removed_at IS NULL)
            """, (status, body.approved, activity_id, body.version))
            if not change.rowcount:
                raise HTTPException(409, "This cover is no longer waiting for review")
        audit("admin", admin["id"], "review_cover", "activity", activity_id, {"status": status, "version": body.version})
        return {"cover_review": status}

    @routes.post("/activities/{activity_id}/{action}")
    def change_activity(activity_id: int, action: Literal["join", "leave", "save", "unsave", "cancel"],
                        user=Depends(community_user)):
        user_id = user["id"]
        with service.transaction(write=True) as conn:
            params = service.params(user)
            row = service.require_activity(conn, activity_id, params)
            if action == "save":
                conn.execute("INSERT OR IGNORE INTO activity_saves(activity_id,user_id) VALUES(?,?)", (activity_id, user_id))
            elif action == "unsave":
                conn.execute("DELETE FROM activity_saves WHERE activity_id=? AND user_id=?", (activity_id, user_id))
            elif action == "cancel":
                require_host(row, user_id)
                if not row["cancelled_at"]:
                    require_open(row, params["now"])
                    conn.execute("UPDATE activities SET cancelled_at=? WHERE id=?", (params["now"], activity_id))
                    conn.execute("DELETE FROM activity_invites WHERE activity_id=?", (activity_id,))
                    for recipient in notice_members(conn, row, params, include_pending=True):
                        notifications.record(conn, recipient, "activity_cancelled", activity_id, params["now"],
                                             actor_id=user_id, dedupe=str(activity_id))
            elif action == "leave":
                if row["host_id"] == user_id:
                    raise HTTPException(409, "The host can cancel the activity")
                removed = conn.execute("DELETE FROM activity_members WHERE activity_id=? AND user_id=? AND status<>'declined'",
                                       (activity_id, user_id))
                if removed.rowcount:
                    return service.present(conn, {**dict(row), "member_status": "none"}, params)
            elif row["host_id"] != user_id and row["member_status"] not in ("pending", "joined"):
                require_open(row, params["now"])
                if row["member_status"] == "declined":
                    raise HTTPException(409, "The host declined this request")
                require_seat(conn, row)
                require_available(conn, user_id, row["starts_at"], row["ends_at"], activity_id)
                status = "pending" if row["approval"] == "request" else "joined"
                if status == "pending":
                    require_rate_capacity(conn, user_id, "request", params["now"])
                set_membership(conn, activity_id, user_id, status, params["now"])
                conn.execute("DELETE FROM activity_invites WHERE activity_id=? AND user_id=?", (activity_id, user_id))
                if status == "pending":
                    notifications.record(conn, row["host_id"], "activity_request", activity_id, params["now"],
                                         actor_id=user_id, dedupe=f"{activity_id}:{user_id}:{params['now']}")
            return service.present(conn, service.require_activity(conn, activity_id, params), params)

    @routes.get("/interests/following")
    def list_follows(user=Depends(community_user)):
        with service.transaction() as conn:
            rows = conn.execute("SELECT interest_slug FROM interest_follows WHERE user_id=? ORDER BY interest_slug",
                                (user["id"],)).fetchall()
            return [row["interest_slug"] for row in rows]

    @routes.get("/interests/{slug}/follow")
    def get_follow(slug: Interest, user=Depends(community_user)):
        with service.transaction() as conn:
            row = conn.execute("SELECT 1 FROM interest_follows WHERE user_id=? AND interest_slug=?",
                               (user["id"], valid_interest(slug))).fetchone()
            return {"following": row is not None}

    @routes.put("/interests/{slug}/follow")
    def set_follow(slug: Interest, body: InterestFollowIn, user=Depends(community_user)):
        params = (user["id"], valid_interest(slug))
        with service.transaction(write=True) as conn:
            if body.following:
                conn.execute("INSERT OR IGNORE INTO interest_follows(user_id,interest_slug) VALUES(?,?)", params)
            else:
                conn.execute("DELETE FROM interest_follows WHERE user_id=? AND interest_slug=?", params)
        return {"following": body.following}

    return routes
