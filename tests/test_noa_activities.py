from __future__ import annotations

import unittest
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import test_activities as activity_fixtures
import test_noa_permissions as fixtures


class NoaActivitiesTest(unittest.TestCase):
    add_user = fixtures.PermissionAndConsentTest.add_user
    request = activity_fixtures.ActivityTest.request
    ok = activity_fixtures.ActivityTest.ok
    create = activity_fixtures.ActivityTest.create
    connect = activity_fixtures.ActivityTest.connect

    def setUp(self):
        self.main = fixtures.load_main()
        self.addCleanup(self.main.DB_PATH.unlink, missing_ok=True)
        self.viewer = self.add_user("activity_viewer")
        self.host = self.add_user("activity_host")
        tomorrow = datetime.now(timezone.utc).date() + timedelta(days=1)
        self.starts_at = datetime.combine(tomorrow, datetime.min.time(), timezone.utc).replace(hour=18)

    def chat(self, text, **fields):
        body = self.main.AiChatIn(content=text, **fields)
        return self.main.ai_chat(body, self.viewer)["assistant_message"]

    def test_explicit_host_request_prefills_only_stated_fields(self):
        message = self.chat("Help me host a pottery meetup at Clay Room tomorrow at 7 pm.", time_zone="Asia/Shanghai")
        draft = message.get("activity_draft")
        self.assertIsNotNone(draft)
        tomorrow = datetime.now(ZoneInfo("Asia/Shanghai")).date() + timedelta(days=1)
        start = datetime(tomorrow.year, tomorrow.month, tomorrow.day, 11, tzinfo=timezone.utc)
        self.assertEqual(draft["starts_at"], start.isoformat())
        self.assertEqual(draft["interest"], "Pottery")
        self.assertEqual(draft["location"], "Clay Room")
        self.assertNotIn("description", draft)
        self.assertIsNone(message["intent_draft"])
        self.assertEqual(self.ok("GET", "/activities?scope=hosting", self.viewer), [])
        restored = self.main.list_ai_messages(self.viewer)["items"][-1]
        self.assertEqual(restored["activity_draft"], draft)

    def test_clarifies_nearby_without_storing_an_invented_place(self):
        message = self.chat("Find photography activities near me this weekend")
        self.assertEqual(message["category"], "activity")
        self.assertIn("city", message["content"].lower())
        self.assertFalse(message.get("activity_recommendations"))
        self.assertIsNone(message.get("activity_draft"))

    def test_city_followup_reuses_the_activity_search(self):
        item = self.create(title="Street photography walk", interest="Photography", location="Shanghai")
        self.chat("Find nearby photography activities tomorrow", time_zone="UTC")
        message = self.chat("Shanghai", time_zone="UTC")
        self.assertEqual([activity["id"] for activity in message["activity_recommendations"]], [item["id"]])

    def test_ambiguous_hour_is_confirmed_before_it_is_prefilled(self):
        draft_request = self.chat("Host a pottery meetup at Clay Room tomorrow at 7", time_zone="UTC")
        self.assertIsNone(draft_request["activity_draft"])
        self.assertIn("7 am or 7 pm", draft_request["content"])
        draft = self.chat("7 pm", time_zone="UTC")["activity_draft"]
        self.assertEqual(draft["location"], "Clay Room")
        self.assertEqual(datetime.fromisoformat(draft["starts_at"]).hour, 19)

    def test_empty_activity_search_offers_composer_without_guessing_a_venue_or_hour(self):
        message = self.chat("Find pottery activities this Saturday in Shanghai", time_zone="Asia/Shanghai")
        self.assertFalse(message.get("activity_recommendations"))
        self.assertEqual(message["activity_draft"]["interest"], "Pottery")
        self.assertEqual(message["activity_draft"]["location"], "Shanghai")
        self.assertEqual(datetime.fromisoformat(message["activity_draft"]["start_date"]).weekday(), 5)
        self.assertNotIn("starts_at", message["activity_draft"])
        self.assertIsNone(message["intent_draft"])

    def test_casual_gallery_invitation_can_become_public_activity_or_private_match(self):
        message = self.chat("Anyone up for a gallery on Saturday?", time_zone="Asia/Shanghai")
        self.assertEqual(message["activity_draft"]["interest"], "Exhibitions")
        self.assertIsNotNone(message["intent_draft"])
        self.assertEqual(self.ok("GET", "/activities?scope=hosting", self.viewer), [])

    def test_search_filters_real_activities_by_interest_time_and_location(self):
        item = self.create(title="Pottery Meetup", interest="Pottery", location="Shanghai")
        self.create(title="Pottery in Suzhou", interest="Pottery", location="Suzhou", starts_at=(self.starts_at + timedelta(hours=2)).isoformat())
        self.create(title="Pottery the next day", interest="Pottery", location="Shanghai", starts_at=(self.starts_at + timedelta(days=1)).isoformat())
        self.create(title="Photography in Shanghai", interest="Photography", location="Shanghai", starts_at=(self.starts_at + timedelta(hours=4)).isoformat())
        message = self.chat("Find pottery activities tomorrow in Shanghai", time_zone="UTC")
        self.assertEqual([activity["id"] for activity in message["activity_recommendations"]], [item["id"]])
        path = f"/activities/{item['id']}"
        self.assertEqual(self.ok("GET", path, self.viewer)["viewer_status"], "none")

    def test_history_drops_recommendations_after_visibility_changes(self):
        item = self.create()
        original = self.chat("Find exhibitions tomorrow", time_zone="UTC")
        self.assertEqual([activity["id"] for activity in original["activity_recommendations"]], [item["id"]])
        self.ok("PATCH", f"/activities/{item['id']}", self.host, {"visibility": "connections"})
        restored = self.main.list_ai_messages(self.viewer)["items"][-1]
        self.assertEqual(restored["id"], original["id"])
        self.assertEqual(restored["activity_recommendations"], [])
        self.assertEqual(self.chat("Find exhibitions tomorrow", time_zone="UTC")["activity_recommendations"], [])

    def test_invite_assistance_selects_a_hosted_activity_without_sending_an_invite(self):
        own = self.create(title="Museum walk", visibility="connections")
        self.connect(self.viewer, self.host)
        self.host, self.viewer = self.viewer, self.host
        other = self.create(title="Photowalk", interest="Photography")
        request = "Can you invite my connection to my Museum walk?"
        message = self.chat(request)
        self.assertTrue(message["activity_invite_help"])
        self.assertEqual([activity["id"] for activity in message["activity_recommendations"]], [own["id"]])
        self.assertEqual(self.ok("GET", "/notifications", self.host), [])
        self.assertEqual(self.ok("GET", f"/activities/{other['id']}", self.viewer)["viewer_status"], "none")
