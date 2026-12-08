from __future__ import annotations

import unittest

import test_noa_permissions as fixtures


class IOSReleaseTest(unittest.TestCase):
    add_user = fixtures.PermissionAndConsentTest.add_user
    add_recommendation = fixtures.PermissionAndConsentTest.add_recommendation

    def setUp(self):
        self.main = fixtures.load_main()
        self.alex = self.add_user("alex")
        self.sam = self.add_user("sam")
        self.rec = self.add_recommendation(self.alex, self.sam)
        self.connection_id = self.main.execute(
            "INSERT INTO connections(user_a_id,user_b_id,recommendation_id,status) VALUES(?,?,?,?)",
            (self.alex["id"], self.sam["id"], self.rec["id"], "active"),
        ).lastrowid

    def test_users_can_finish_onboarding_and_accept_terms(self):
        signup = self.main.register(self.main.RegisterIn(
            email="New@example.com", username="new_user", password="test-password-123",
        ))
        self.assertFalse(signup["user"]["profile"]["onboarding_completed"])
        user = self.main.current_user("Bearer " + signup["access_token"])
        self.main.complete_onboarding(self.main.OnboardingIn(age_confirmed=True, terms_accepted=True), user)
        self.assertTrue(self.main.me(user)["profile"]["onboarding_completed"])
        self.assertEqual(self.main.login(self.main.LoginIn(email="new@EXAMPLE.COM", password="test-password-123"))["user"]["id"], user["id"])

    def test_incoming_interests_reach_the_recipient(self):
        self.main.execute("DELETE FROM connections WHERE id=?", (self.connection_id,))
        self.main.decide_recommendation(self.rec["id"], self.main.DecisionIn(decision="interested"), self.alex)
        incoming = self.main.list_recommendations(self.sam)
        self.assertEqual([row["id"] for row in incoming], [self.rec["id"]])
        result = self.main.decide_recommendation(self.rec["id"], self.main.DecisionIn(decision="interested"), self.sam)
        self.assertEqual(result["connection"]["status"], "privacy_pending")

    def test_interests_on_opposite_cards_create_one_connection(self):
        self.main.execute("DELETE FROM connections WHERE id=?", (self.connection_id,))
        reverse = self.add_recommendation(self.sam, self.alex)
        first = self.main.decide_recommendation(self.rec["id"], self.main.DecisionIn(decision="interested"), self.alex)
        self.assertIsNone(first["connection"])
        second = self.main.decide_recommendation(reverse["id"], self.main.DecisionIn(decision="interested"), self.sam)
        self.assertEqual(second["connection"]["status"], "privacy_pending")
        self.assertEqual(self.main.one("SELECT COUNT(*) AS count FROM connections")["count"], 1)

    def test_block_prevents_access_in_both_directions(self):
        self.main.block_user(self.sam["id"], self.alex)
        self.assertEqual(self.main.list_connections(self.alex), [])
        self.assertEqual(self.main.list_connections(self.sam), [])
        for user in (self.alex, self.sam):
            with self.assertRaises(self.main.HTTPException) as detail:
                self.main.get_recommendation(self.rec["id"], user)
            self.assertEqual(detail.exception.status_code, 404)
            with self.assertRaises(self.main.HTTPException):
                self.main.send_message(self.connection_id, self.main.MessageIn(content="hello"), user)

    def test_account_deletion_removes_content_and_revokes_tokens(self):
        auth = self.main.make_auth(self.alex)
        self.main.create_post(self.main.PostIn(text="personal draft"), self.alex)
        self.main.save_ai_message(self.alex["id"], "user", "private conversation")
        self.main.save_ai_message(self.sam["id"], "assistant", "About Alex", about_recommendation_id=self.rec["id"])
        self.main.send_message(self.connection_id, self.main.MessageIn(content="hello"), self.alex)
        self.main.delete_me(self.alex)
        for table in ("social_posts", "ai_messages", "messages", "recommendations", "connections"):
            self.assertEqual(self.main.one(f"SELECT COUNT(*) AS count FROM {table}")["count"], 0)
        with self.assertRaises(self.main.HTTPException):
            self.main.refresh(auth["refresh_token"])

    def test_filter_rejects_threats_and_reports_validate_the_target(self):
        with self.assertRaises(self.main.HTTPException) as detail:
            self.main.create_post(self.main.PostIn(text="I'll kill you"), self.alex)
        self.assertEqual(detail.exception.status_code, 422)
        with self.assertRaises(self.main.HTTPException):
            self.main.report_user(9999, self.main.ReportIn(category="harassment"), self.alex)
        report = self.main.report_user(self.sam["id"], self.main.ReportIn(category="harassment"), self.alex)
        self.assertEqual(report["status"], "open")


if __name__ == "__main__":
    unittest.main()
