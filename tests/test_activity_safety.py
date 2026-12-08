from __future__ import annotations

import asyncio
import json
import shutil
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path
from threading import Barrier
from urllib.parse import urlencode, urlsplit

import test_activities as fixtures


class ActivitySafetyTest(unittest.TestCase):
    setUp = fixtures.ActivityTest.setUp
    add_user = fixtures.ActivityTest.add_user
    connect = fixtures.ActivityTest.connect
    create = fixtures.ActivityTest.create
    ok = fixtures.ActivityTest.ok

    def request(self, method, path, user, data=None, *, headers=None, form=None):
        target = urlsplit(path)
        request_headers = [(key.lower().encode(), value.encode()) for key, value in (headers or {}).items()]
        content_type = b"application/x-www-form-urlencoded" if form is not None else b"application/json"
        request_headers.append((b"content-type", content_type))
        if user:
            token = self.main.sign_token(user["id"], user["role"], 60, "access")
            request_headers.append((b"authorization", f"Bearer {token}".encode()))
        request_body = urlencode(form).encode() if form is not None else json.dumps(data).encode() if data is not None else b""
        messages = []

        async def receive():
            return {"type": "http.request", "body": request_body}

        async def send(message):
            messages.append(message)

        asyncio.run(self.main.app({"type": "http", "asgi": {"version": "3.0"}, "method": method,
                                   "scheme": "http", "path": target.path, "query_string": target.query.encode(),
                                   "headers": request_headers, "server": ("localhost", 80)}, receive, send))
        result = b"".join(message.get("body", b"") for message in messages)
        if b"application/json" in dict(messages[0]["headers"]).get(b"content-type", b""):
            result = json.loads(result)
        return messages[0]["status"], result

    def admin(self):
        admin = self.add_user("activity_moderator")
        self.main.execute("UPDATE users SET role='admin' WHERE id=?", (admin["id"],))
        return {**admin, "role": "admin"}

    def test_removal_revokes_public_activity_chat_cover_and_rejoin(self):
        activity = self.create(capacity=3)
        activity_id = activity["id"]
        path = f"/activities/{activity_id}"
        self.ok("POST", path + "/join", self.peer)
        self.ok("POST", path + "/join", self.other)
        self.ok("POST", path + "/messages", self.peer, {"text": "My prior message"})
        self.main.execute(
            "INSERT INTO activity_covers(activity_id,jpeg,status,version) VALUES(?,?,'approved',1)", (activity_id, b"cover"),
        )
        self.assertEqual(self.request("GET", path + "/cover", self.peer)[0], 200)
        remove = path + f"/participants/{self.peer['id']}"
        self.assertEqual(self.request("DELETE", remove, self.other)[0], 403)
        for _ in range(2):
            self.assertEqual(self.ok("DELETE", remove, self.host)["joined_count"], 2)
        for suffix in ("", "/messages", "/cover"):
            self.assertEqual(self.request("GET", path + suffix, self.peer)[0], 404)
        self.assertEqual(self.request("POST", path + "/join", self.peer)[0], 404)
        self.assertEqual(self.ok("GET", "/activities", self.peer), [])
        self.assertEqual(self.ok("GET", path + "/messages", self.other), [])
        self.assertFalse(any(item["type"] == "activity_message" for item in self.ok("GET", "/notifications", self.other)))
        removed = self.ok("GET", "/notifications", self.peer)[0]
        self.assertEqual(removed["type"], "activity_removed")
        self.assertNotIn("activity_id", removed["payload"])

    def test_block_revokes_existing_host_activity_even_if_later_unblocked(self):
        activity_id = self.create()["id"]
        path = f"/activities/{activity_id}"
        self.ok("POST", path + "/join", self.peer)
        self.ok("POST", path + "/messages", self.host, {"text": "For attendees"})
        block = f"/users/{self.host['id']}/block"
        self.ok("POST", block, self.peer)
        self.ok("DELETE", block, self.peer)
        self.assertEqual(self.request("POST", path + "/join", self.peer)[0], 404)
        self.assertEqual(self.request("GET", path + "/messages", self.peer)[0], 404)
        self.assertEqual(self.ok("GET", "/notifications", self.peer), [])

    def test_message_limit_is_shared_across_activity_rooms(self):
        first = self.create()["id"]
        second = self.create(starts_at=(self.starts_at + timedelta(days=1)).isoformat())["id"]
        for index in range(12):
            activity_id = [first, second][index % 2]
            self.ok("POST", f"/activities/{activity_id}/messages", self.host, {"text": f"Message {index}"})
        self.assertEqual(self.request("POST", f"/activities/{second}/messages", self.host, {"text": "Too many"})[0], 429)
        self.main.execute("UPDATE activity_rate_events SET created_at=? WHERE user_id=?",
                          ((datetime.now(timezone.utc) - timedelta(seconds=90)).isoformat(), self.host["id"]))
        self.assertEqual(self.ok("POST", f"/activities/{second}/messages", self.host, {"text": "One minute later"})["text"],
                         "One minute later")

    def test_discussions_prioritize_current_rooms_without_admitting_pending_viewers(self):
        first = self.create()["id"]
        second = self.create(starts_at=(self.starts_at + timedelta(days=1)).isoformat(), approval="request")["id"]
        self.ok("POST", f"/activities/{first}/join", self.peer)
        self.ok("POST", f"/activities/{second}/join", self.peer)
        self.main.execute("UPDATE activities SET starts_at=?,ends_at=? WHERE id=?",
                          ("2000-01-01T10:00:00+00:00", "2000-01-01T12:00:00+00:00", first))
        self.assertEqual([item["id"] for item in self.ok("GET", "/activities?scope=discussions", self.host)], [second, first])
        self.assertEqual([item["id"] for item in self.ok("GET", "/activities?scope=discussions", self.peer)], [first])

    def test_restore_keeps_moderated_messages_and_removed_participants_inaccessible(self):
        admin = self.admin()
        activity_id = self.create()["id"]
        path = f"/activities/{activity_id}"
        self.ok("POST", path + "/join", self.peer)
        message = self.ok("POST", path + "/messages", self.peer, {"text": "Content to be removed"})
        report = self.ok("POST", path + f"/messages/{message['id']}/report", self.host, {"category": "safety"})
        with tempfile.TemporaryDirectory() as directory:
            original = self.main.DB_PATH
            self.main.DELETION_DB_PATH = Path(directory) / "tombstones.sqlite3"
            self.main.init_deletion_log()
            snapshot = Path(directory) / "snapshot.sqlite3"
            shutil.copy2(original, snapshot)
            self.ok("PATCH", f"/admin/reports/{report['id']}", admin, form={"status": "removed"})
            self.ok("DELETE", path + f"/participants/{self.peer['id']}", self.host)
            self.main.DB_PATH = snapshot
            try:
                self.main.replay_deletions()
                self.assertEqual(self.request("GET", path, self.peer)[0], 404)
                self.assertEqual(self.ok("GET", path + "/messages", self.host), [])
                self.assertEqual(self.main.one("SELECT text FROM activity_messages WHERE id=?", (message["id"],))["text"], "")
            finally:
                self.main.DB_PATH = original

    def test_report_checks_activity_and_message_scope_and_supports_moderation(self):
        admin = self.admin()
        activity = self.create()
        path = f"/activities/{activity['id']}"
        self.ok("POST", path + "/join", self.peer)
        message = self.ok("POST", path + "/messages", self.host, {"text": "Meet at the north door"})
        report_path = path + f"/messages/{message['id']}/report"
        issue = {"category": "safety", "description": "The group message concerns me"}
        self.assertEqual(self.request("POST", report_path, self.other, issue)[0], 403)
        self.assertEqual(self.request("POST", report_path, self.host, issue)[0], 404)
        report = self.ok("POST", report_path, self.peer, issue)
        self.assertEqual(self.ok("POST", report_path, self.peer, issue)["id"], report["id"])
        listed = self.ok("GET", "/admin/reports", admin)[0]
        self.assertEqual((listed["reported_content"], listed["activity_message_id"]), (message["text"], message["id"]))
        self.ok("PATCH", f"/admin/reports/{report['id']}", admin, form={"status": "removed"})
        self.assertEqual(self.ok("GET", path + "/messages", self.peer), [])
        activity_report = self.ok("POST", path + "/report", self.other, issue)
        self.ok("PATCH", f"/admin/reports/{activity_report['id']}", admin, form={"status": "removed"})
        self.assertEqual(self.request("GET", path, self.host)[0], 404)
        self.assertEqual(self.ok("GET", "/activities?scope=discussions", self.peer), [])

    def test_idempotency_key_serializes_retries_and_rejects_changed_body(self):
        payload = {"title": "New event", "interest": "Coffee", "starts_at": self.starts_at.isoformat(),
                   "location": "Corner café", "capacity": 3}
        headers = {"Idempotency-Key": "launch-form-key"}
        barrier = Barrier(2)

        def publish(_):
            barrier.wait()
            return self.ok("POST", "/activities", self.host, payload, headers=headers)["id"]

        with ThreadPoolExecutor(max_workers=2) as pool:
            first, second = pool.map(publish, range(2))
        self.assertEqual(first, second)
        self.assertEqual(self.request("POST", "/activities", self.host, {**payload, "title": "Changed"}, headers=headers)[0], 409)
        other_id = self.ok("POST", "/activities", self.peer, payload, headers=headers)["id"]
        self.assertNotEqual(first, other_id)

    def test_activity_time_requires_offset_or_zone_and_resolves_dst(self):
        year = datetime.now(timezone.utc).year + 1
        # Find New York's spring transition (second Sunday in March) for that year.
        march = datetime(year, 3, 1)
        spring = march + timedelta(days=(6 - march.weekday()) % 7 + 7)
        november = datetime(year, 11, 1)
        fall = november + timedelta(days=(6 - november.weekday()) % 7)
        base = {"title": "Coffee", "interest": "Coffee", "location": "Café", "capacity": 3}
        zone = {"time_zone": "America/New_York"}
        for start, zone_fields in [(spring.replace(hour=1), {}), (spring.replace(hour=2, minute=30), zone),
                                   (fall.replace(hour=1, minute=30), zone)]:
            self.assertEqual(self.request("POST", "/activities", self.host,
                             {**base, **zone_fields, "starts_at": start.isoformat()})[0], 422)
        valid = self.ok("POST", "/activities", self.host, {
            **base, **zone, "starts_at": fall.replace(hour=1, minute=30).isoformat() + "-05:00",
        })
        self.assertEqual(valid["starts_at"], fall.replace(hour=6, minute=30, tzinfo=timezone.utc).isoformat(timespec="microseconds"))
        self.assertEqual(valid["time_zone"], zone["time_zone"])

    def test_export_contains_own_activity_data_and_never_peers_messages(self):
        activity_id = self.create()["id"]
        path = f"/activities/{activity_id}"
        self.ok("POST", path + "/join", self.peer)
        self.ok("POST", path + "/messages", self.host, {"text": "Host private message"})
        self.ok("POST", path + "/messages", self.peer, {"text": "My private message"})
        exported = self.ok("GET", "/me/export", self.peer)
        self.assertEqual(exported["activities"]["memberships"][0]["activity_id"], activity_id)
        self.assertEqual([message["text"] for message in exported["activities"]["messages"]], ["My private message"])
        self.ok("DELETE", "/me", self.peer)
        self.assertEqual(self.main.query("PRAGMA foreign_key_check"), [])
        self.assertEqual(self.main.query("SELECT text FROM activity_messages WHERE user_id=?", (self.peer["id"],)), [])

    def test_moment_requires_real_past_participation_without_exposing_private_activity(self):
        activity_id = self.create(visibility="connections")["id"]
        self.connect(self.host, self.peer)
        self.ok("POST", f"/activities/{activity_id}/join", self.peer)
        moment = {"activity_id": activity_id, "text": "My reflection", "visibility": "profile_only"}
        self.assertEqual(self.request("POST", "/posts", self.peer, moment)[0], 404)
        self.main.execute("UPDATE activities SET starts_at=?,ends_at=? WHERE id=?",
                          ("2000-01-01T10:00:00+00:00", "2000-01-01T12:00:00+00:00", activity_id))
        self.assertEqual(self.request("POST", "/posts", self.other, moment)[0], 404)
        self.assertEqual(self.request("POST", "/posts", self.peer, {**moment, "visibility": "public_tags"})[0], 422)
        post = self.ok("POST", "/posts", self.peer, moment)
        self.assertEqual(post["activity_id"], activity_id)
        self.assertNotIn("activity_id", self.main.candidate_context(self.peer["id"])["posts"][0])
