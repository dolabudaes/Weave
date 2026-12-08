from datetime import datetime, timedelta, timezone
import unittest

import test_activities as activity_fixtures


class NotificationInboxTest(unittest.TestCase):
    setUp = activity_fixtures.ActivityTest.setUp
    add_user = activity_fixtures.ActivityTest.add_user
    request = activity_fixtures.ActivityTest.request
    ok = activity_fixtures.ActivityTest.ok
    create = activity_fixtures.ActivityTest.create
    connect = activity_fixtures.ActivityTest.connect

    def inbox(self, user):
        return self.ok("GET", "/notifications/inbox", user)

    def test_invite_idempotency_and_access_revoked_after_connection_closes(self):
        self.connect(self.host, self.peer)
        activity_id = self.create(visibility="connections")["id"]
        path = f"/activities/{activity_id}/invite"
        for _ in range(2):
            self.ok("POST", path, self.host, {"user_id": self.peer["id"]})
        inbox = self.inbox(self.peer)
        self.assertEqual(inbox["unread_count"], 1)
        notice = inbox["items"][0]
        self.assertEqual(notice["destination"], {"kind": "activity", "id": activity_id})
        read_path = f"/notifications/{notice['id']}/read"
        self.assertEqual(self.request("POST", read_path, self.other)[0], 404)
        self.ok("POST", read_path, self.peer)
        self.assertEqual(self.inbox(self.peer)["unread_count"], 0)
        self.main.execute("UPDATE connections SET status='closed'")
        self.assertEqual(self.inbox(self.peer)["items"], [])
        self.assertEqual(self.request("POST", read_path, self.peer)[0], 404)

    def test_direct_messages_use_real_threads_and_read_only_recipient_notices(self):
        self.connect(self.host, self.peer)
        connection_id = self.main.one("SELECT id FROM connections")["id"]
        path = f"/connections/{connection_id}/messages"
        self.ok("POST", path, self.host, {"content": "Hello"})
        self.ok("POST", path, self.host, {"content": "See you soon"})
        self.assertEqual(self.inbox(self.host)["unread_count"], 0)
        self.assertEqual(self.inbox(self.other)["items"], [])
        inbox = self.inbox(self.peer)
        self.assertEqual(inbox["unread_count"], 2)
        for notice in inbox["items"]:
            self.assertEqual(notice["destination"], {"kind": "direct_chat", "id": connection_id})
            self.assertNotIn("Hello", str(notice))
        self.ok("GET", path, self.peer)
        self.assertEqual(self.inbox(self.peer)["unread_count"], 0)
        self.ok("POST", path, self.host, {"content": "Another message"})
        self.ok("POST", "/notifications/read-all", self.peer)
        self.assertEqual(self.inbox(self.peer)["unread_count"], 0)
        self.ok("POST", f"/users/{self.host['id']}/block", self.peer)
        self.assertEqual(self.inbox(self.peer)["items"], [])

    def test_recent_chat_sort_uses_visible_person_messages(self):
        self.connect(self.host, self.peer)
        self.connect(self.host, self.other)
        oldest, latest = self.main.query("SELECT id FROM connections ORDER BY id")
        self.main.execute("UPDATE connections SET created_at='2020-01-01T00:00:00+00:00' WHERE id=?", (oldest["id"],))
        greeting_time = self.main.now_iso()
        self.main.execute("UPDATE connections SET created_at=? WHERE id=?", (greeting_time, latest["id"]))
        self.main.execute(
            "INSERT INTO messages(connection_id,sender_type,content,status,created_at) VALUES(?,'system',?,'sent',?)",
            (latest["id"], "Backend fixture", greeting_time),
        )
        [first, second] = self.ok("GET", "/connections", self.host)
        self.assertEqual((first["id"], second["id"]), (latest["id"], oldest["id"]))
        self.assertEqual(first["last_message_preview"], "")
        self.assertIsNone(first["last_message_at"])
        message = self.ok("POST", f"/connections/{oldest['id']}/messages", self.host, {"content": "See you soon"})
        [first, second] = self.ok("GET", "/connections", self.host)
        self.assertEqual((first["id"], second["id"]), (oldest["id"], latest["id"]))
        self.assertEqual(first["last_message_preview"], "See you soon")
        self.assertEqual(first["last_message_at"], message["created_at"])
        self.main.execute("UPDATE connections SET status='privacy_pending' WHERE id=?", (oldest["id"],))
        pending = self.ok("GET", f"/connections/{oldest['id']}", self.host)
        self.assertEqual(pending["last_message_preview"], "")
        self.assertIsNone(pending["last_message_at"])

    def test_group_chat_previews_use_the_same_audience_as_messages(self):
        activity_id = self.create(capacity=4)["id"]
        path = f"/activities/{activity_id}"
        self.ok("POST", path + "/join", self.peer)
        self.ok("POST", path + "/join", self.other)
        earlier = self.ok("POST", path + "/messages", self.host, {"text": "Bring a camera"})
        self.ok("POST", path + "/messages", self.peer, {"text": "I’ll bring film"})
        [room] = self.ok("GET", "/activities?scope=discussions", self.other)
        self.assertEqual(room["last_message_preview"], "I’ll bring film")
        self.assertNotIn("last_message_preview", self.ok("GET", path, self.other))
        self.ok("POST", f"/users/{self.peer['id']}/block", self.other)
        [room] = self.ok("GET", "/activities?scope=discussions", self.other)
        self.assertEqual(room["last_message_preview"], "Bring a camera")
        self.assertEqual(room["last_message_at"], earlier["created_at"])

    def test_deleting_an_actor_erases_their_notice_metadata_from_other_inboxes(self):
        self.connect(self.host, self.peer)
        connection_id = self.main.one("SELECT id FROM connections")["id"]
        self.ok("POST", f"/connections/{connection_id}/messages", self.host, {"content": "Hello"})
        [notice] = self.inbox(self.peer)["items"]
        self.ok("DELETE", "/me", self.host)
        self.assertEqual(self.inbox(self.peer)["items"], [])
        self.assertIsNone(self.main.one("SELECT id FROM notifications WHERE id=?", (notice["id"],)))

    def test_reminders_only_for_enrolled_users_and_preferences_gate_new_events(self):
        self.starts_at = datetime.now(timezone.utc) + timedelta(hours=3)
        activity_id = self.create(approval="request", capacity=3)["id"]
        path = f"/activities/{activity_id}"
        for person in self.peer, self.other:
            self.ok("POST", path + "/join", person)
        self.ok("POST", path + f"/requests/{self.peer['id']}/approve", self.host)
        for person in self.host, self.peer:
            self.assertEqual([item["id"] for item in self.ok("GET", "/activities?scope=discussions", person)], [activity_id])
        self.assertEqual(self.ok("GET", "/activities?scope=discussions", self.other), [])
        self.ok("PATCH", "/notifications/preferences", self.host, {"reminders": False})
        self.ok("PATCH", "/notifications/preferences", self.peer, {"messages": False, "activity_updates": False})
        self.assertEqual(self.ok("GET", "/notifications/preferences", self.peer), {
            "reminders": True, "messages": False, "activity_updates": False,
        })
        self.ok("PATCH", path, self.host, {"location": "North doors"})
        self.ok("POST", path + "/messages", self.host, {"text": "See you at the doors"})
        for _ in range(2):
            self.main.refresh_activity_reminders()
        self.assertEqual([item["type"] for item in self.inbox(self.peer)["items"]],
                         ["activity_reminder", "activity_request_approved"])
        self.assertNotIn("activity_reminder", [item["type"] for item in self.inbox(self.host)["items"]])
        self.assertNotIn("activity_reminder", [item["type"] for item in self.inbox(self.other)["items"]])
        self.ok("POST", path + "/leave", self.peer)
        self.assertEqual(self.inbox(self.peer)["items"], [])

    def test_group_message_notice_requires_current_access_to_sender_and_thread(self):
        activity_id = self.create(capacity=3)["id"]
        path = f"/activities/{activity_id}"
        for person in self.peer, self.other:
            self.ok("POST", path + "/join", person)
        self.ok("POST", path + "/messages", self.other, {"text": "See you there"})
        inbox = self.inbox(self.peer)
        self.assertEqual(inbox["unread_count"], 1)
        self.assertEqual(inbox["items"][0]["destination"], {"kind": "group_chat", "id": activity_id})
        self.ok("GET", path + "/messages", self.peer)
        self.assertEqual(self.inbox(self.peer)["unread_count"], 0)
        self.ok("POST", f"/users/{self.other['id']}/block", self.peer)
        self.assertEqual(self.inbox(self.peer)["items"], [])

    def test_withdrawn_request_does_not_reappear_when_user_reapplies(self):
        activity_id = self.create(approval="request")["id"]
        path = f"/activities/{activity_id}"
        self.ok("POST", path + "/join", self.peer)
        old = self.inbox(self.host)["items"][0]
        self.assertEqual(old["destination"], {"kind": "activity_requests", "id": activity_id})
        self.ok("POST", path + "/leave", self.peer)
        self.assertEqual(self.inbox(self.host)["items"], [])
        self.ok("POST", path + "/join", self.peer)
        current = self.inbox(self.host)["items"]
        self.assertEqual(len(current), 1)
        self.assertNotEqual(old["id"], current[0]["id"])

    def test_private_decline_is_visible_without_revealing_revoked_activity_details(self):
        self.connect(self.host, self.peer)
        activity_id = self.create(approval="request", visibility="connections", title="Private museum visit")["id"]
        path = f"/activities/{activity_id}"
        self.ok("POST", path + "/join", self.peer)
        self.main.execute("UPDATE connections SET status='closed'")
        self.ok("POST", path + f"/requests/{self.peer['id']}/decline", self.host)
        self.assertEqual(self.request("GET", path, self.peer)[0], 404)
        [notice] = self.inbox(self.peer)["items"]
        self.assertEqual(notice["type"], "activity_request_declined")
        self.assertEqual(notice["payload"], {})
        self.assertIsNone(notice["detail"])
        self.assertIsNone(notice["destination"])

    def test_edit_and_cancel_notify_only_the_active_audience(self):
        activity_id = self.create(approval="request", capacity=3)["id"]
        path = f"/activities/{activity_id}"
        self.ok("POST", path + "/join", self.peer)
        self.ok("POST", path + f"/requests/{self.peer['id']}/approve", self.host)
        for _ in range(2):
            self.ok("PATCH", path, self.host, {"location": "North doors"})
            self.ok("POST", "/notifications/read-all", self.peer)
        for _ in range(2):
            result = self.ok("POST", path + "/cancel", self.host)
            self.assertEqual(result["status"], "cancelled")
        [cancelled, updated, approved] = self.inbox(self.peer)["items"]
        self.assertEqual([cancelled["type"], updated["type"], approved["type"]],
                         ["activity_cancelled", "activity_updated", "activity_request_approved"])
        self.assertEqual(cancelled["destination"], {"kind": "activity", "id": activity_id})
        self.assertEqual(self.inbox(self.other)["items"], [])
