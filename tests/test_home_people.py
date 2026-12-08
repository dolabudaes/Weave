import unittest

import test_noa_permissions as fixtures


class HomePeopleTest(unittest.TestCase):
    add_user = fixtures.PermissionAndConsentTest.add_user

    def setUp(self):
        self.main = fixtures.load_main()
        self.addCleanup(self.main.DB_PATH.unlink, missing_ok=True)
        self.viewer = self.add_user("viewer")
        self.peer = self.add_user("peer")
        self.main.execute("UPDATE user_profiles SET discoverable=1,share_posts=1 WHERE user_id=?", (self.peer["id"],))
        self.main.save_discovery_preferences(self.main.activity_ranking.DiscoveryPreferencesIn(interests=["photography"]), self.viewer)

    def test_post_matching_requires_explicit_opt_in_and_shared_audience(self):
        self.main.create_post(self.main.PostIn(text="Photography on film", visibility="profile_only"), self.peer)
        with self.main.db() as conn:
            self.assertEqual(self.main.home_people(self.viewer)["items"], [])
            self.assertFalse(self.main.matchable_post_tags(conn, [self.peer["id"]]))
        self.main.save_discovery_preferences(self.main.activity_ranking.DiscoveryPreferencesIn(
            use_shared_posts_for_matching=True), self.peer)
        self.assertEqual(self.main.home_people(self.viewer)["items"], [])
        self.main.create_post(self.main.PostIn(text="Street photography this morning", visibility="public_tags"), self.peer)
        picks = self.main.home_people(self.viewer)["items"]
        self.assertEqual([p["id"] for p in picks], [self.peer["id"]])
        self.assertEqual(picks[0]["moment"]["text"], "Street photography this morning")
        self.assertNotIn("email", picks[0])
        self.assertNotIn("score", picks[0])
        self.main.save_discovery_preferences(self.main.activity_ranking.DiscoveryPreferencesIn(
            use_shared_posts_for_matching=False), self.peer)
        self.assertEqual(self.main.home_people(self.viewer)["items"], [])
        self.main.save_discovery_preferences(self.main.activity_ranking.DiscoveryPreferencesIn(
            use_shared_posts_for_matching=True), self.peer)
        self.main.block_user(self.peer["id"], self.viewer)
        self.assertEqual(self.main.home_people(self.viewer)["items"], [])

    def test_shared_interests_work_without_post_permission(self):
        self.main.execute("""INSERT INTO profile_signals(user_id,signal_type,label,normalized_label,confirmation_status)
            VALUES(?,'stable_interest','Photography','photography','confirmed')""", (self.peer["id"],))
        picks = self.main.home_people(self.viewer)["items"]
        self.assertEqual(picks[0]["shared_interests"], ["photography"])
        self.main.execute("UPDATE user_profiles SET show_signals=0 WHERE user_id=?", (self.peer["id"],))
        self.assertEqual(self.main.home_people(self.viewer)["items"], [])

    def test_home_feed_requires_confirmed_connection(self):
        self.main.create_post(self.main.PostIn(text="Shared moment", visibility="public_tags"), self.peer)
        self.assertFalse(self.main.home_feed(self.viewer, connections_only=True))
        self.main.execute("""INSERT INTO connections(user_a_id,user_b_id,status,created_at)
            VALUES(?,?,'active',?)""", (self.viewer["id"], self.peer["id"], self.main.now_iso()))
        self.assertEqual([post["text"] for post in self.main.home_feed(self.viewer, connections_only=True)], ["Shared moment"])
