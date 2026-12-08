from __future__ import annotations

import json
from datetime import datetime, timedelta
from itertools import islice
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, StrictBool

from . import demo_profiles


INTRODUCTION_KINDS = {"candidate_found", "introduction_offered"}
LABELS = {
    "candidate_found": "Noa found a possible introduction",
    "introduction_offered": "You received an introduction",
    "activity_invite": "You were invited to an activity",
    "activity_request": "Someone asked to join your activity",
    "activity_request_approved": "Your activity request was accepted",
    "activity_request_declined": "Your activity request was declined",
    "activity_updated": "An activity you’re attending was updated",
    "activity_cancelled": "An activity you’re attending was cancelled",
    "activity_removed": "You were removed from an activity",
    "activity_reminder": "An activity on your schedule starts within 24 hours",
    "direct_message": "New direct message",
    "activity_message": "New group message",
}
DEFAULT_PREFERENCES = {"reminders": True, "messages": True, "activity_updates": True}
PREFERENCE_BY_KIND = {
    "activity_reminder": "reminders",
    "direct_message": "messages",
    "activity_message": "messages",
    "activity_updated": "activity_updates",
    "activity_cancelled": "activity_updates",
}


class PreferencesPatch(BaseModel):
    reminders: Optional[StrictBool] = None
    messages: Optional[StrictBool] = None
    activity_updates: Optional[StrictBool] = None


def init_schema(conn) -> None:
    columns = {row["name"] for row in conn.execute("PRAGMA table_info(notifications)")}
    for name, data_type in (("target_id", "INTEGER"), ("actor_id", "INTEGER"), ("event_key", "TEXT"),
                            ("message_id", "INTEGER"), ("scheduled_start", "TEXT")):
        if name not in columns:
            conn.execute(f"ALTER TABLE notifications ADD COLUMN {name} {data_type}")
    conn.execute("CREATE UNIQUE INDEX IF NOT EXISTS notification_event_key ON notifications(user_id,type,event_key)")
    conn.execute("CREATE INDEX IF NOT EXISTS notification_inbox ON notifications(user_id,id DESC)")
    conn.execute("CREATE INDEX IF NOT EXISTS notification_unread ON notifications(user_id,id DESC) WHERE read_at IS NULL")
    conn.execute("""CREATE INDEX IF NOT EXISTS notification_conversation
                    ON notifications(user_id,type,target_id,message_id) WHERE read_at IS NULL""")
    conn.execute("""CREATE INDEX IF NOT EXISTS activity_reminder_schedule ON activities(starts_at)
                    WHERE removed_at IS NULL AND cancelled_at IS NULL""")
    conn.execute("""CREATE TABLE IF NOT EXISTS notification_preferences (
        user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        reminders INTEGER NOT NULL DEFAULT 1,
        messages INTEGER NOT NULL DEFAULT 1,
        activity_updates INTEGER NOT NULL DEFAULT 1
    )""")


def preferences(conn, user_id: int) -> dict[str, bool]:
    row = conn.execute("SELECT * FROM notification_preferences WHERE user_id=?", (user_id,)).fetchone()
    return {name: bool(row[name]) if row else default for name, default in DEFAULT_PREFERENCES.items()}


def record(conn, user_id: int, kind: str, target: int, now: str, *, actor_id: int | None = None,
           dedupe: str | None = None, message_id: int | None = None, scheduled_start: str | None = None) -> int | None:
    if kind not in LABELS:
        raise ValueError(f"Unknown notification type: {kind}")
    preference = PREFERENCE_BY_KIND.get(kind)
    if preference and not preferences(conn, user_id)[preference]:
        return None
    added = conn.execute("""
        INSERT INTO notifications(user_id,type,target_id,actor_id,event_key,message_id,scheduled_start,payload,created_at)
        VALUES(?,?,?,?,?,?,?,'{}',?) ON CONFLICT(user_id,type,event_key) DO NOTHING
        RETURNING id
    """, (user_id, kind, target, actor_id, dedupe, message_id, scheduled_start, now)).fetchone()
    if added:
        return added["id"]
    return conn.execute("SELECT id FROM notifications WHERE user_id=? AND type=? AND event_key=?",
                        (user_id, kind, dedupe)).fetchone()["id"]


def mark_conversation_read(conn, user_id: int, kind: str, target: int, message_ids, now: str) -> None:
    delivered = tuple(message_ids)
    for start in range(0, len(delivered), 500):
        ids = delivered[start:start + 500]
        placeholders = ",".join("?" for _ in ids)
        conn.execute(f"""
            UPDATE notifications SET read_at=? WHERE read_at IS NULL AND user_id=? AND type=?
            AND target_id=? AND message_id IN ({placeholders})
        """, (now, user_id, kind, target, *ids))


def available_actor(conn, user_id: int, actor_id: int, *, verified: bool, allow_demo: int) -> bool:
    return conn.execute(f"""
        SELECT 1 FROM users u WHERE u.id=:actor AND u.status='active'
        AND (:verified=0 OR u.email_verified_at IS NOT NULL)
        AND {demo_profiles.available_identity_sql(":allow_demo")}
        AND NOT EXISTS (SELECT 1 FROM blocks WHERE
             (blocker_user_id=:actor AND blocked_user_id=:viewer) OR
             (blocked_user_id=:actor AND blocker_user_id=:viewer))
    """, {"viewer": user_id, "actor": actor_id, "verified": int(verified), "allow_demo": allow_demo}).fetchone() is not None


def linked(conn, first_id: int, second_id: int) -> bool:
    return conn.execute("""
        SELECT 1 FROM connections WHERE status='active'
        AND ((user_a_id=? AND user_b_id=?) OR (user_a_id=? AND user_b_id=?))
    """, (first_id, second_id, second_id, first_id)).fetchone() is not None


def legacy_target(row, field: str) -> int | None:
    if row["target_id"]:
        return row["target_id"]
    try:
        payload = json.loads(row["payload"] or "{}")
        target = payload.get(field) if isinstance(payload, dict) else None
        return target if type(target) is int and target > 0 else None
    except (TypeError, ValueError):
        return None


def record_introduction(conn, user_id: int, kind: str, rec_id: int, now: str) -> None:
    older = conn.execute("""SELECT * FROM notifications
                            WHERE user_id=? AND type=? AND target_id IS NULL""", (user_id, kind))
    if any(legacy_target(row, "recommendation_id") == rec_id for row in older):
        return
    record(conn, user_id, kind, rec_id, now, dedupe=str(rec_id))


def delete_for_account(conn, user_id: int) -> None:
    conn.execute("""
        DELETE FROM notifications WHERE user_id=:owner OR actor_id=:owner
        OR (type='direct_message' AND target_id IN (
            SELECT id FROM connections WHERE user_a_id=:owner OR user_b_id=:owner
        ))
        OR (substr(type,1,9)='activity_' AND target_id IN (SELECT id FROM activities WHERE host_id=:owner))
        OR (type IN ('candidate_found','introduction_offered') AND COALESCE(
            target_id, CASE WHEN json_valid(payload) THEN json_extract(payload, '$.recommendation_id') END
        ) IN (SELECT id FROM recommendations WHERE source_user_id=:owner OR candidate_user_id=:owner))
    """, {"owner": user_id})


def introduction_destination(conn, user_id, kind, target, now, verified, allow_demo):
    rec = conn.execute("""
        SELECT * FROM recommendations WHERE id=? AND (source_user_id=? OR candidate_user_id=?)
        AND status<>'stale' AND (expires_at IS NULL OR expires_at>?)
    """, (target, user_id, user_id, now)).fetchone()
    if not rec:
        return None
    if rec["source_intent_id"] and rec["status"] != "mutual_interest":
        plan = conn.execute("""
            SELECT 1 FROM connection_intents WHERE id=? AND user_id=? AND status='active'
            AND (active_from IS NULL OR active_from<=?) AND (expires_at IS NULL OR expires_at>?)
        """, (rec["source_intent_id"], rec["source_user_id"], now, now)).fetchone()
        if not plan:
            return None
    is_source = rec["source_user_id"] == user_id
    peer = rec["candidate_user_id"] if is_source else rec["source_user_id"]
    if not available_actor(conn, user_id, peer, verified=verified, allow_demo=allow_demo):
        return None
    if kind == "candidate_found" and not is_source:
        return None
    if kind == "introduction_offered" and not is_source and rec["status"] != "mutual_interest":
        offer = conn.execute("""
            SELECT decision FROM recommendation_decisions WHERE recommendation_id=? AND user_id=?
            ORDER BY id DESC LIMIT 1
        """, (target, peer)).fetchone()
        if not offer or offer["decision"] != "interested":
            return None
    return "introduction"


def activity_destination(conn, row, activity, target, user_id, now):
    kind = row["type"]
    actor = row["actor_id"]
    if kind in ("activity_removed", "activity_request_declined"):
        # These outcomes can remain useful after a private activity becomes inaccessible.
        if kind == "activity_removed":
            current = conn.execute("""SELECT 1 FROM activity_exclusions x JOIN activities a ON a.id=x.activity_id
                                      WHERE x.activity_id=? AND x.user_id=? AND a.removed_at IS NULL""",
                                   (target, user_id)).fetchone()
            return "status" if current else None
        declined = conn.execute("""SELECT 1 FROM activity_members m JOIN activities a ON a.id=m.activity_id
                                   WHERE m.activity_id=? AND m.user_id=? AND m.status='declined'
                                   AND m.updated_at=? AND a.removed_at IS NULL""", (target, user_id, row["created_at"])).fetchone()
        if not declined:
            return None
        return "activity" if activity else "status"
    if not activity:
        return None

    host = activity["host_id"]
    status = activity["member_status"]
    if kind == "activity_invite":
        invite = conn.execute("""SELECT 1 FROM activity_invites WHERE activity_id=? AND user_id=? AND notification_id=?""",
                              (target, user_id, row["id"])).fetchone()
        if invite and linked(conn, host, user_id) and not activity["cancelled_at"] and activity["ends_at"] > now:
            return "activity"
    elif kind == "activity_request" and host == user_id and not activity["cancelled_at"] and activity["ends_at"] > now:
        request = conn.execute("""SELECT 1 FROM activity_members WHERE activity_id=? AND user_id=?
                                  AND status='pending' AND updated_at=?""", (target, actor, row["created_at"])).fetchone()
        if request:
            return "activity_requests"
    elif kind == "activity_request_approved" and status == "joined":
        joined = conn.execute("SELECT 1 FROM activity_members WHERE activity_id=? AND user_id=? AND updated_at=?",
                              (target, user_id, row["created_at"])).fetchone()
        if joined:
            return "activity"
    elif kind in ("activity_updated", "activity_cancelled") and status in ("joined", "pending"):
        return "activity"
    elif kind == "activity_reminder" and (host == user_id or status == "joined"):
        if not activity["cancelled_at"] and activity["starts_at"] == row["scheduled_start"] and activity["starts_at"] > now:
            return "activity"
    elif kind == "activity_message" and (host == user_id or status == "joined"):
        message = conn.execute("""
            SELECT 1 FROM activity_messages m WHERE m.id=? AND m.activity_id=? AND m.user_id=? AND m.removed_at IS NULL
            AND NOT EXISTS (SELECT 1 FROM activity_exclusions x WHERE x.activity_id=m.activity_id AND x.user_id=m.user_id)
        """, (row["message_id"], target, actor)).fetchone()
        if message:
            return "group_chat"
    return None


def visible_notices(conn, service, user, *, verified=False, introductions_only=False, notification_id=None, unread=None):
    params = service.params(user)
    user_id = user["id"]
    activities = {}
    sql = "SELECT * FROM notifications WHERE user_id=?"
    values = [user_id]
    if introductions_only:
        sql += " AND type IN ('candidate_found','introduction_offered')"
    if notification_id is not None:
        sql += " AND id=?"
        values.append(notification_id)
    if unread is not None:
        sql += " AND read_at IS NULL" if unread else " AND read_at IS NOT NULL"
    for row in conn.execute(sql + " ORDER BY id DESC", values):
        kind = row["type"]
        if kind not in LABELS:
            continue
        if row["actor_id"] and not available_actor(conn, user_id, row["actor_id"], verified=verified, allow_demo=params["allow_demo"]):
            continue
        field = "activity_id"
        activity = None
        if kind in INTRODUCTION_KINDS:
            field = "recommendation_id"
            target = legacy_target(row, field)
            destination = introduction_destination(conn, user_id, kind, target, params["now"], verified, params["allow_demo"])
        elif kind == "direct_message":
            field = "connection_id"
            target = row["target_id"]
            direct = conn.execute("""
                SELECT 1 FROM connections c JOIN messages m ON m.connection_id=c.id
                WHERE c.id=? AND c.status='active' AND (c.user_a_id=? OR c.user_b_id=?)
                AND m.id=? AND m.status='sent' AND m.sender_user_id=? AND m.sender_user_id<>?
            """, (target, user_id, user_id, row["message_id"], row["actor_id"], user_id)).fetchone()
            destination = "direct_chat" if direct else None
        else:
            target = legacy_target(row, field)
            if target not in activities:
                activities[target] = service.row(conn, target, params)
            activity = activities[target]
            destination = activity_destination(conn, row, activity, target, user_id, params["now"])
        if not destination:
            continue
        is_status = destination == "status"
        yield {
            "id": row["id"], "type": kind, "label": LABELS[kind], "read_at": row["read_at"],
            "created_at": row["created_at"], "payload": {} if is_status else {field: target},
            "detail": activity["title"] if activity and not is_status else None,
            "destination": None if is_status else {"kind": destination, "id": target},
        }


def refresh_reminders(conn, service, current: datetime, *, verified=False) -> None:
    now = current.isoformat(timespec="microseconds")
    end = (current + timedelta(hours=24)).isoformat(timespec="microseconds")
    upcoming = conn.execute(f"""
        WITH due AS (
          SELECT id,host_id,starts_at FROM activities
          WHERE removed_at IS NULL AND cancelled_at IS NULL AND starts_at>? AND starts_at<=?
        ), enrolled AS (
          SELECT id AS activity_id,host_id AS user_id,starts_at FROM due
          UNION ALL
          SELECT d.id,m.user_id,d.starts_at FROM due d JOIN activity_members m ON m.activity_id=d.id
          WHERE m.status='joined'
        )
        SELECT e.activity_id,e.starts_at,u.id,u.is_test_account FROM enrolled e JOIN users u ON u.id=e.user_id
        LEFT JOIN notification_preferences p ON p.user_id=e.user_id
        WHERE u.status='active' AND (?=0 OR u.email_verified_at IS NOT NULL)
          AND {demo_profiles.available_identity_sql('?')}
          AND COALESCE(p.reminders,1)=1 AND NOT EXISTS (
            SELECT 1 FROM notifications n WHERE n.user_id=e.user_id AND n.type='activity_reminder'
                AND n.event_key=e.activity_id || ':' || e.starts_at
          )
    """, (now, end, int(verified), int(demo_profiles.enabled(service.segregate_accounts())))).fetchall()
    for recipient in upcoming:
        activity_id = recipient["activity_id"]
        params = {**service.params(dict(recipient)), "now": now}
        activity = service.row(conn, activity_id, params)
        if activity and available_actor(conn, recipient["id"], activity["host_id"], verified=verified, allow_demo=params["allow_demo"]):
            record(conn, recipient["id"], "activity_reminder", activity_id, now, actor_id=activity["host_id"],
                   dedupe=f"{activity_id}:{recipient['starts_at']}", scheduled_start=recipient["starts_at"])


def router(service, community_user, now, verification_required) -> APIRouter:
    routes = APIRouter(prefix="/notifications")

    @routes.get("/inbox")
    def inbox(user=Depends(community_user)) -> dict[str, Any]:
        with service.transaction() as conn:
            verified = verification_required()
            unread = list(visible_notices(conn, service, user, verified=verified, unread=True))
            items = unread[:50]
            if len(items) < 50:
                history = visible_notices(conn, service, user, verified=verified, unread=False)
                items.extend(islice(history, 50 - len(items)))
            return {"items": items, "unread_count": len(unread)}

    @routes.get("/preferences")
    def get_preferences(user=Depends(community_user)) -> dict[str, bool]:
        with service.transaction() as conn:
            return preferences(conn, user["id"])

    @routes.patch("/preferences")
    def update_preferences(body: PreferencesPatch, user=Depends(community_user)) -> dict[str, bool]:
        with service.transaction(write=True) as conn:
            saved = preferences(conn, user["id"]) | body.model_dump(exclude_none=True)
            conn.execute("""
                INSERT INTO notification_preferences(user_id,reminders,messages,activity_updates) VALUES(?,?,?,?)
                ON CONFLICT(user_id) DO UPDATE SET reminders=excluded.reminders,messages=excluded.messages,
                    activity_updates=excluded.activity_updates
            """, (user["id"], saved["reminders"], saved["messages"], saved["activity_updates"]))
            return saved

    @routes.post("/read-all")
    def read_all(user=Depends(community_user)) -> dict[str, int]:
        with service.transaction(write=True) as conn:
            unread = [row["id"] for row in visible_notices(conn, service, user, verified=verification_required(), unread=True)]
            read_at = now()
            conn.executemany("UPDATE notifications SET read_at=? WHERE user_id=? AND id=? AND read_at IS NULL",
                             ((read_at, user["id"], notification_id) for notification_id in unread))
            return {"updated": len(unread)}

    @routes.post("/{notification_id}/read")
    def read(notification_id: int, user=Depends(community_user)) -> dict[str, str]:
        with service.transaction(write=True) as conn:
            row = next(visible_notices(conn, service, user, verified=verification_required(),
                                       notification_id=notification_id), None)
            if not row:
                raise HTTPException(404, "Notification not found")
            read_at = row["read_at"] or now()
            conn.execute("UPDATE notifications SET read_at=? WHERE id=? AND user_id=?", (read_at, notification_id, user["id"]))
            return {"message": "Read", "read_at": read_at}

    return routes
