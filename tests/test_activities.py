from __future__ import annotations

import asyncio
import json
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from io import BytesIO
from threading import Barrier
from urllib.parse import urlencode, urlsplit

import test_noa_permissions as fixtures


class ActivityTest(unittest.TestCase):
    add_user = fixtures.PermissionAndConsentTest.add_user

    def setUp(self):
        self.main = fixtures.load_main()
        self.addCleanup(self.main.DB_PATH.unlink, missing_ok=True)
        self.host = self.add_user("activity_host")
        self.peer = self.add_user("activity_peer")
        self.other = self.add_user("activity_other")
        self.starts_at = datetime.now(timezone.utc) + timedelta(days=3)

    def request(self, method, path, user, data=None, *, content_type="application/json"):
        target = urlsplit(path)
        headers = [(b"content-type", content_type.encode())]
        if user:
            token = self.main.sign_token(user["id"], user["role"], 60, "access")
            headers.append((b"authorization", f"Bearer {token}".encode()))
        body = data if isinstance(data, bytes) else json.dumps(data).encode() if data is not None else b""
        messages = []

        async def receive():
            return {"type": "http.request", "body": body}

        async def send(message):
            messages.append(message)

        asyncio.run(self.main.app({"type": "http", "asgi": {"version": "3.0"}, "method": method,
                                   "scheme": "http", "path": target.path, "query_string": target.query.encode(),
                                   "headers": headers, "server": ("localhost", 80)}, receive, send))
        raw = b"".join(message.get("body", b"") for message in messages)
        if b"application/json" in dict(messages[0]["headers"]).get(b"content-type", b""):
            raw = json.loads(raw)
        return messages[0]["status"], raw

    def ok(self, method, path, user, data=None, **kwargs):
        status, result = self.request(method, path, user, data, **kwargs)
        self.assertIn(status, (200, 201), result)
        return result

    def create(self, **overrides):
        payload = {"title": "Museum walk", "interest": "Exhibitions", "starts_at": self.starts_at.isoformat(),
                   "location": "East Museum", "description": "Meet at the doors", "capacity": 2,
                   "visibility": "public", "approval": "instant", "origin": "manual"}
        return self.ok("POST", "/activities", self.host, {**payload, **overrides})

    def connect(self, first, second):
        self.main.execute("INSERT INTO connections(user_a_id,user_b_id,status) VALUES(?,?,'active')",
                          (first["id"], second["id"]))

    def test_only_one_concurrent_join_wins_the_last_seat(self):
        activity = self.create()
        path = f"/activities/{activity['id']}"
        sync = Barrier(2)

        def join(user):
            sync.wait()
            return self.request("POST", path + "/join", user)[0]

        with ThreadPoolExecutor(max_workers=2) as pool:
            outcomes = list(pool.map(join, [self.peer, self.other]))
        self.assertEqual(sorted(outcomes), [200, 409])
        saved = self.ok("GET", path, self.host)
        self.assertEqual((saved["status"], saved["joined_count"], saved["remaining"]), ("full", 2, 0))

    def test_discovery_date_window_keeps_visibility_and_half_open_boundaries(self):
        end = self.starts_at + timedelta(days=2)
        included = self.create()
        self.create(title="After weekend", starts_at=end.isoformat())
        self.create(title="Before weekend", starts_at=(self.starts_at - timedelta(days=1)).isoformat())
        self.create(title="Private weekend", visibility="connections", starts_at=(end - timedelta(hours=4)).isoformat())
        query = urlencode({"from_at": self.starts_at.isoformat(), "to_at": end.isoformat(), "sort": "soon"})
        rows = self.ok("GET", f"/activities?{query}", self.peer)
        self.assertEqual([row["id"] for row in rows], [included["id"]])
        reversed_query = urlencode({"from_at": end.isoformat(), "to_at": self.starts_at.isoformat()})
        self.assertEqual(self.request("GET", f"/activities?{reversed_query}", self.peer)[0], 422)

    def test_interest_people_use_visible_public_activity_and_profile_preferences(self):
        self.main.execute("UPDATE user_profiles SET discoverable=1,show_signals=0")
        self.create(interest="Exhibitions")
        self.ok("PUT", "/interests/exhibitions/follow", self.other, {"following": True})
        path = "/interests/gallery/people"
        people = self.ok("GET", path, self.peer)
        self.assertEqual([person["id"] for person in people], [self.host["id"]])
        self.main.execute("UPDATE user_profiles SET show_signals=1 WHERE user_id=?", (self.other["id"],))
        self.assertEqual({person["id"] for person in self.ok("GET", path, self.peer)}, {self.host["id"], self.other["id"]})
        self.ok("POST", f"/users/{self.host['id']}/block", self.peer)
        self.assertEqual([person["id"] for person in self.ok("GET", path, self.peer)], [self.other["id"]])

    def test_requests_need_host_approval_and_cancellation_archives_activity(self):
        activity = self.create(approval="request")
        path = f"/activities/{activity['id']}"
        requests = path + f"/requests/{self.peer['id']}"
        self.assertEqual(self.ok("POST", path + "/join", self.peer)["viewer_status"], "pending")
        self.assertEqual(self.request("GET", path + "/messages", self.peer)[0], 403)
        self.assertNotIn("requests", self.ok("GET", path, self.peer))
        self.assertEqual(self.ok("GET", path, self.host)["requests"][0]["id"], self.peer["id"])
        self.assertEqual(self.request("POST", requests + "/approve", self.other)[0], 403)
        self.assertEqual(self.request("PATCH", path, self.peer, {"title": "Other host"})[0], 403)
        self.ok("POST", requests + "/approve", self.host)
        message = self.ok("POST", path + "/messages", self.peer, {"text": "See you there"})
        self.assertEqual(self.ok("GET", path + "/messages", self.host), [message])
        self.assertEqual(self.ok("GET", path + f"/messages?after_id={message['id']}", self.host), [])
        self.assertEqual(self.ok("POST", path + "/cancel", self.host)["status"], "cancelled")
        self.assertEqual(self.ok("GET", "/activities?scope=upcoming", self.peer), [])
        self.assertEqual(self.ok("GET", "/activities?scope=past", self.peer)[0]["id"], activity["id"])
        self.assertEqual(self.request("POST", path + "/messages", self.peer, {"text": "Is it still on?"})[0], 409)
        self.assertEqual(self.ok("GET", path + "/messages", self.peer), [message])

    def test_connections_only_visibility_and_host_block_remove_membership(self):
        self.connect(self.host, self.peer)
        activity = self.create(visibility="connections")
        path = f"/activities/{activity['id']}"
        self.assertEqual(self.request("GET", "/activities", None)[0], 401)
        self.assertEqual(self.request("GET", path, self.other)[0], 404)
        self.assertEqual(self.ok("GET", "/activities", self.other), [])
        self.assertEqual(self.ok("GET", "/activities", self.peer)[0]["id"], activity["id"])
        self.ok("POST", path + "/join", self.peer)
        self.ok("POST", path + "/save", self.peer)
        self.ok("POST", f"/users/{self.peer['id']}/block", self.host)
        self.assertEqual(self.request("GET", path, self.peer)[0], 404)
        self.assertEqual(self.ok("GET", "/activities?scope=saved", self.peer), [])
        self.assertEqual(self.ok("GET", path, self.host)["joined_count"], 1)
        self.ok("DELETE", f"/users/{self.peer['id']}/block", self.host)
        self.assertEqual(self.request("GET", path, self.peer)[0], 404)

    def test_joined_attendee_can_leave_connections_only_activity_after_connection_closes(self):
        self.connect(self.host, self.peer)
        path = f"/activities/{self.create(visibility='connections')['id']}"
        self.ok("POST", path + "/join", self.peer)
        self.main.execute("UPDATE connections SET status='closed'")
        self.assertEqual(self.ok("POST", path + "/leave", self.peer)["viewer_status"], "none")
        self.assertEqual(self.request("GET", path, self.peer)[0], 404)
        self.assertEqual(self.ok("GET", path, self.host)["joined_count"], 1)

    def test_blocked_attendees_cannot_see_each_others_messages_or_profiles(self):
        activity = self.create(capacity=3)
        path = f"/activities/{activity['id']}"
        for person in (self.peer, self.other):
            self.ok("POST", path + "/join", person)
            self.ok("POST", path + "/messages", person, {"text": person["username"]})
        self.ok("POST", f"/users/{self.peer['id']}/block", self.other)
        self.assertEqual([message["user_id"] for message in self.ok("GET", path + "/messages", self.peer)], [self.peer["id"]])
        detail = self.ok("GET", path, self.peer)
        self.assertEqual([person["id"] for person in detail["participants"]], [self.host["id"], self.peer["id"]])
        self.assertEqual(detail["remaining"], 0)

    def test_discovery_follows_interest_and_supports_saved_filters(self):
        coffee = self.create(title="Coffee flight", interest="Coffee")
        gallery = self.create(starts_at=(self.starts_at + timedelta(days=1)).isoformat())
        self.assertEqual(self.ok("GET", "/interests/gallery/follow", self.peer), {"following": False})
        self.assertEqual(self.ok("PUT", "/interests/gallery/follow", self.peer, {"following": True}), {"following": True})
        self.assertEqual(self.ok("GET", "/interests/exhibitions/follow", self.peer), {"following": True})
        self.assertEqual(self.ok("GET", "/interests/following", self.peer), ["exhibitions"])
        self.assertEqual(self.ok("GET", "/interests/following", self.other), [])
        self.assertEqual([item["id"] for item in self.ok("GET", "/activities", self.peer)], [gallery["id"], coffee["id"]])
        self.assertEqual(self.ok("GET", "/activities?interest=gallery&q=east%20museum", self.peer)[0]["id"], gallery["id"])
        path = f"/activities/{gallery['id']}"
        self.assertTrue(self.ok("POST", path + "/save", self.peer)["saved"])
        self.assertEqual(self.ok("GET", "/activities?scope=saved", self.peer)[0]["id"], gallery["id"])
        self.assertFalse(self.ok("POST", path + "/unsave", self.peer)["saved"])
        self.assertEqual(self.ok("GET", "/activities?scope=saved", self.peer), [])
        self.assertEqual(self.ok("PUT", "/interests/gallery/follow", self.peer, {"following": False}), {"following": False})

    def test_public_history_requires_opt_in_and_never_includes_connections_only_activities(self):
        self.connect(self.host, self.peer)
        public = self.create(capacity=3)
        private = self.create(visibility="connections", starts_at=(self.starts_at + timedelta(days=1)).isoformat())
        upcoming = self.create(starts_at=(self.starts_at + timedelta(days=2)).isoformat())
        for activity in (public, private, upcoming):
            self.ok("POST", f"/activities/{activity['id']}/join", self.peer)
        self.main.execute("UPDATE activities SET starts_at=?,ends_at=? WHERE id IN (?,?)",
                          ("2000-01-01T10:00:00+00:00", "2000-01-01T12:00:00+00:00", public["id"], private["id"]))
        self.main.execute("UPDATE user_profiles SET discoverable=1 WHERE user_id=?", (self.peer["id"],))
        path = f"/activities?scope=profile&person_id={self.peer['id']}"
        self.assertEqual(self.ok("GET", path, self.other), [])
        self.main.execute("UPDATE user_profiles SET share_activity_history=1 WHERE user_id=?", (self.peer["id"],))
        self.assertEqual([item["id"] for item in self.ok("GET", path, self.other)], [public["id"]])
        self.ok("POST", f"/users/{self.other['id']}/block", self.peer)
        self.assertEqual(self.ok("GET", path, self.other), [])

    def test_host_cannot_shrink_capacity_below_membership_and_cannot_overlap(self):
        activity = self.create(capacity=3)
        path = f"/activities/{activity['id']}"
        self.ok("POST", path + "/join", self.peer)
        self.ok("POST", path + "/join", self.other)
        self.assertEqual(self.request("PATCH", path, self.host, {"capacity": 2})[0], 409)
        self.assertEqual(self.request("PATCH", path, self.host, {"title": " "})[0], 422)
        self.assertEqual(self.ok("PATCH", path, self.host, {"duration_minutes": 60})["ends_at"],
                         (self.starts_at + timedelta(hours=1)).isoformat())
        second = self.create(starts_at=(self.starts_at + timedelta(hours=2)).isoformat())
        self.assertEqual(self.request("PATCH", f"/activities/{second['id']}", self.host,
                                      {"starts_at": self.starts_at.isoformat()})[0], 409)

    def test_invites_are_issued_only_to_active_connections_and_do_not_join(self):
        self.connect(self.host, self.peer)
        activity = self.create()
        path = f"/activities/{activity['id']}"
        self.assertEqual(self.request("POST", path + "/invite", self.host, {"user_id": self.other["id"]})[0], 404)
        for _ in range(2):
            self.assertEqual(self.ok("POST", path + "/invite", self.host, {"user_id": self.peer["id"]}), {"invited": True})
        self.assertEqual(self.ok("GET", path, self.peer)["viewer_status"], "none")
        invites = self.ok("GET", "/notifications", self.peer)
        self.assertEqual([(notice["type"], notice["payload"]["activity_id"]) for notice in invites],
                         [("activity_invite", activity["id"])])
        self.ok("DELETE", "/me", self.host)
        self.assertEqual(self.request("GET", path, self.peer)[0], 404)
        self.assertEqual(self.ok("GET", "/notifications", self.peer), [])

    def test_cover_requires_review_and_activity_audience(self):
        from PIL import Image

        self.connect(self.host, self.peer)
        admin = self.add_user("activity_admin")
        self.main.execute("UPDATE users SET role='admin' WHERE id=?", (admin["id"],))
        admin["role"] = "admin"
        path = f"/activities/{self.create(visibility='connections')['id']}"
        image = BytesIO()
        Image.new("RGB", (10, 10), "white").save(image, format="PNG")
        file = (b'--test-boundary\r\nContent-Disposition: form-data; name="file"; filename="cover.png"\r\n'
                b'Content-Type: image/png\r\n\r\n' + image.getvalue() + b'\r\n--test-boundary--\r\n')
        result = self.ok("POST", path + "/cover", self.host, file, content_type="multipart/form-data; boundary=test-boundary")
        self.assertEqual(result["cover_review"], "pending")
        self.assertEqual(self.request("GET", result["cover_url"], self.peer)[0], 404)
        pending = self.ok("GET", "/admin/activity-covers", admin)[0]
        self.assertEqual(self.request("GET", pending["cover_url"], admin)[0], 200)
        self.ok("PATCH", f"/admin/activity-covers/{pending['id']}", admin,
                {"approved": True, "version": pending["version"]})
        status, jpeg = self.request("GET", result["cover_url"], self.peer)
        self.assertEqual(status, 200)
        self.assertTrue(jpeg.startswith(b"\xff\xd8"))
        self.assertEqual(self.request("GET", result["cover_url"], self.other)[0], 404)


if __name__ == "__main__":
    unittest.main()
