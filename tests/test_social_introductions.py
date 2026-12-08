import unittest
from datetime import datetime, timedelta, timezone

import test_noa_permissions as fixtures


class SocialIntroductionsTest(unittest.TestCase):
    add_user = fixtures.PermissionAndConsentTest.add_user

    def setUp(self):
        self.main = fixtures.load_main()
        self.alex = self.add_user("Alex")
        self.sam = self.add_user("Sam")

    def add_plan(self, user):
        now = self.main.now_iso()
        return self.main.execute(
            """INSERT INTO connection_intents(user_id,raw_text,target_topics,plan_title,plan_topic,plan_time_window,
               plan_location,status,created_at,updated_at,expires_at) VALUES(?,?,?,?,?,?,?,'active',?,?,?)""",
            (user["id"], "photography", '["photography"]', "Photo walk", "photography", "Saturday afternoon",
             "Shanghai", now, now, "2099-01-01T00:00:00+00:00"),
        ).lastrowid

    def open_sam(self, **kwargs):
        self.main.save_introduction_preferences(self.main.IntroductionPreferencesIn(
            enabled=True, topics=["photography"], **kwargs,
        ), self.sam)

    def accept(self, rec_id, user):
        preview = self.main.get_introduction_preview(rec_id, user)
        return self.main.respond_to_introduction(rec_id, self.main.IntroductionResponseIn(
            decision="accept", revision=preview["revision"],
        ), user)

    def test_later_open_candidate_is_found_and_owner_notified_once(self):
        plan = self.add_plan(self.alex)
        self.assertEqual(self.main.generate_recommendations(self.alex, intent_id=plan)["items"], [])
        self.open_sam(availability="Sunday", location="Shanghai")
        self.assertEqual(self.main.generate_recommendations(self.alex, intent_id=plan)["items"], [])
        self.open_sam(availability="周六", location="Shanghai")
        self.main.refresh_waiting_matches()
        first = self.main.generate_recommendations(self.alex, intent_id=plan)["items"]
        second = self.main.generate_recommendations(self.alex, intent_id=plan)["items"]
        self.assertEqual([rec["candidate"]["id"] for rec in first], [self.sam["id"]])
        self.assertEqual(first[0]["id"], second[0]["id"])
        self.assertEqual(len(self.main.list_social_notifications(self.alex)), 1)
        self.assertEqual(self.main.list_recommendations(self.sam), [])

    def test_decline_does_not_open_a_conversation(self):
        plan = self.add_plan(self.alex)
        self.open_sam()
        rec_id = self.main.generate_recommendations(self.alex, intent_id=plan)["items"][0]["id"]
        self.assertIsNone(self.accept(rec_id, self.alex)["connection"])
        result = self.main.respond_to_introduction(rec_id, self.main.IntroductionResponseIn(decision="decline"), self.sam)
        self.assertIsNone(result["connection"])
        self.assertEqual(self.main.list_connections(self.alex), [])
        self.assertEqual(self.main.list_waiting(self.alex), [])
        self.assertEqual(self.main.generate_recommendations(self.alex, intent_id=plan)["items"], [])

    def test_receipt_scopes_apply_to_card_and_conversation(self):
        plan = self.add_plan(self.alex)
        self.open_sam()
        self.main.execute(
            "UPDATE user_profiles SET city='Shanghai',share_posts=1,discoverable=0 WHERE user_id=?", (self.alex["id"],),
        )
        rec_id = self.main.generate_recommendations(self.alex, intent_id=plan)["items"][0]["id"]
        with self.assertRaises(self.main.HTTPException) as withheld:
            self.main.get_recommendation(rec_id, self.sam)
        self.assertEqual(withheld.exception.status_code, 404)
        with self.assertRaises(self.main.HTTPException):
            self.main.get_introduction_preview(rec_id, self.sam)
        with self.assertRaises(self.main.HTTPException):
            self.main.ai_chat(self.main.AiChatIn(content="Tell me about them", about_recommendation_id=rec_id), self.sam)
        self.assertFalse(self.main.can_view_shared_posts(self.alex["id"], self.sam))
        preview = self.main.get_introduction_preview(rec_id, self.alex)
        self.main.respond_to_introduction(rec_id, self.main.IntroductionResponseIn(
            decision="accept", revision=preview["revision"], share_fields=[],
        ), self.alex)
        for other in (self.main.get_recommendation(rec_id, self.sam)["candidate"],
                      self.accept(rec_id, self.sam)["connection"]["other_user"]):
            self.assertEqual(other["username"], "")
            self.assertEqual(other["profile"]["display_name"], "")
            self.assertEqual(other["profile"]["city"], "")
        self.assertFalse(self.main.can_view_shared_posts(self.alex["id"], self.sam))
        connection = self.main.list_connections(self.alex)[0]
        with self.assertRaises(self.main.HTTPException):
            self.main.confirm_privacy(connection["id"], self.main.PrivacyIn(allowed_fields=["Name"]), self.alex)

    def test_both_sharing_receipts_open_message_thread_and_changed_scope_requires_reapproval(self):
        plan = self.add_plan(self.alex)
        self.open_sam()
        rec_id = self.main.generate_recommendations(self.alex, intent_id=plan)["items"][0]["id"]
        self.assertIsNone(self.accept(rec_id, self.alex)["connection"])
        self.assertEqual(self.main.list_recommendations(self.sam)[0]["id"], rec_id)
        accepted = self.accept(rec_id, self.sam)["connection"]
        self.assertEqual(accepted["status"], "active")
        self.main.execute("UPDATE user_profiles SET display_name=? WHERE user_id=?", ("Changed name", self.alex["id"]))
        self.assertEqual(self.main.get_connection(accepted["id"], self.alex)["status"], "privacy_pending")
        with self.assertRaises(self.main.HTTPException):
            self.main.send_message(accepted["id"], self.main.MessageIn(content="hello"), self.alex)
        updated = self.main.get_connection(accepted["id"], self.alex)["privacy_preview"]
        reopened = self.main.confirm_privacy(accepted["id"], self.main.PrivacyIn(
            allowed_fields=[item["key"] for item in updated["fields"]], revision=updated["revision"],
        ), self.alex)
        self.assertEqual(reopened["status"], "active")

    def test_metrics_exclude_system_and_suggested_messages(self):
        plan = self.add_plan(self.alex)
        self.main.record_social_event("intent_confirmed", plan)
        self.open_sam()
        rec_id = self.main.generate_recommendations(self.alex, intent_id=plan)["items"][0]["id"]
        self.accept(rec_id, self.alex)
        conn_id = self.accept(rec_id, self.sam)["connection"]["id"]
        self.main.send_message(conn_id, self.main.MessageIn(content="suggested", origin="noa_suggestion"), self.alex)
        self.main.send_message(conn_id, self.main.MessageIn(content="actual reply"), self.sam)
        self.assertIsNone(self.main.one("SELECT 1 FROM social_events WHERE event='two_way_conversation'"))
        self.main.send_message(conn_id, self.main.MessageIn(content="actual first message"), self.alex)
        self.assertIsNotNone(self.main.one("SELECT 1 FROM social_events WHERE event='two_way_conversation'"))
        past = (datetime.now(timezone.utc) - timedelta(days=8)).isoformat()
        self.main.execute("UPDATE social_events SET created_at=?", (past,))
        self.assertEqual(self.main.social_funnel()["meaningful_connection_rate_7d"], 1)

    def test_reciprocal_plan_matches_credit_both_users(self):
        first, second = self.add_plan(self.alex), self.add_plan(self.sam)
        self.main.record_social_event("intent_confirmed", first)
        self.main.record_social_event("intent_confirmed", second)
        forward = self.main.generate_recommendations(self.alex, intent_id=first)["items"][0]["id"]
        reverse = self.main.generate_recommendations(self.sam, intent_id=second)["items"][0]["id"]
        self.assertIsNone(self.accept(forward, self.alex)["connection"])
        connection = self.accept(reverse, self.sam)["connection"]
        self.main.send_message(connection["id"], self.main.MessageIn(content="How about the bridge?"), self.alex)
        self.main.send_message(connection["id"], self.main.MessageIn(content="Sounds good to me!"), self.sam)
        self.assertEqual(self.main.social_funnel()["two_way_conversation"], 2)
        self.assertIsNone(self.main.social_funnel()["meaningful_connection_rate_7d"])
