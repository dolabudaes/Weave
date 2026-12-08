from datetime import datetime, timedelta, timezone
from contextlib import closing
import sqlite3
import unittest

import test_activities as activity_fixtures
import test_noa_permissions as account_fixtures


class DiscoveryPreferencesTest(unittest.TestCase):
    add_user = account_fixtures.PermissionAndConsentTest.add_user
    request = activity_fixtures.ActivityTest.request
    ok = activity_fixtures.ActivityTest.ok
    create = activity_fixtures.ActivityTest.create
    connect = activity_fixtures.ActivityTest.connect

    def setUp(self):
        self.main = account_fixtures.load_main()
        self.addCleanup(self.main.DB_PATH.unlink, missing_ok=True)
        self.host = self.add_user("ranking_host")
        self.viewer = self.add_user("ranking_viewer")
        self.other = self.add_user("ranking_other")
        self.starts_at = datetime.now(timezone.utc) + timedelta(days=3)

    def test_optional_onboarding_preferences_are_private_persistent_and_idempotent(self):
        body = {"age_confirmed": True, "terms_accepted": True, "discoverable": True,
                "city": "Shanghai", "interests": ["Coffee", "coffee", "Cycling"], "time_preference": "weekends"}
        self.ok("POST", "/me/onboarding", self.viewer, body)
        self.ok("POST", "/me/onboarding", self.viewer, {**body, "city": "Hangzhou", "interests": ["Music"]})
        self.main.init_db()
        prefs = self.ok("GET", "/me/discovery-preferences", self.viewer)
        self.assertEqual((prefs["city"], prefs["interests"], prefs["time_preference"]),
                         ("Shanghai", ["coffee", "cycling"], "weekends"))
        visible = self.ok("GET", f"/people/{self.viewer['id']}", self.other)
        self.assertNotIn("Shanghai", str(visible))
        self.assertNotIn("time_preference", visible)

    def test_recommendations_mix_interests_and_city_sort_is_explicit(self):
        self.ok("PUT", "/me/discovery-preferences", self.viewer,
                {"city": "Shanghai", "interests": ["Coffee"], "time_zone": "Asia/Shanghai"})
        coffee_away = self.create(title="Coffee in Suzhou", interest="Coffee", location="Suzhou")
        gallery_here = self.create(title="Gallery after work", location="Shanghai · East Museum",
                                   starts_at=(self.starts_at + timedelta(days=1)).isoformat())
        coffee_here = self.create(title="Coffee in Shanghai", interest="Coffee", location="Shanghai · Cafe",
                                  starts_at=(self.starts_at + timedelta(days=2)).isoformat())
        hidden = self.create(title="Private in Shanghai", location="Shanghai", visibility="connections",
                             starts_at=(self.starts_at + timedelta(days=3)).isoformat())
        result = self.ok("GET", "/activities?sort=recommended", self.viewer)
        self.assertEqual(result[0]["id"], coffee_here["id"])
        self.assertEqual(result[0]["recommendation_reason"], "An interest you follow")
        self.assertNotIn(hidden["id"], [row["id"] for row in result])
        nearby = self.ok("GET", "/activities?sort=nearby&limit=1&offset=1", self.viewer)
        self.assertEqual([row["id"] for row in nearby], [coffee_here["id"]])
        soon = self.ok("GET", "/activities?sort=soon", self.viewer)
        self.assertEqual([row["id"] for row in soon], [coffee_away["id"], gallery_here["id"], coffee_here["id"]])

    def test_clear_preferences_preserves_saves_and_disables_history_signal(self):
        self.ok("PUT", "/me/discovery-preferences", self.viewer,
                {"city": "Shanghai", "interests": ["Coffee"], "use_activity_history": True})
        event = self.create(interest="Coffee")
        self.ok("POST", f"/activities/{event['id']}/save", self.viewer)
        prefs = self.ok("DELETE", "/me/discovery-preferences", self.viewer)
        self.assertEqual((prefs["city"], prefs["interests"], prefs["time_preference"]), ("", [], "any"))
        self.assertFalse(prefs["use_activity_history"])
        self.assertTrue(self.ok("GET", f"/activities/{event['id']}", self.viewer)["saved"])

    def test_city_rejects_precise_coordinates_without_erasing_existing_preference(self):
        self.ok("PUT", "/me/discovery-preferences", self.viewer, {"city": "New York"})
        invalid, _ = self.request("PUT", "/me/discovery-preferences", self.viewer, {"city": "40.7128, -74.0060"})
        self.assertEqual(invalid, 422)
        self.assertEqual(self.ok("GET", "/me/discovery-preferences", self.viewer)["city"], "New York")

    def test_backup_preserves_preferences_and_activity_from_a_live_wal(self):
        self.main.enable_storage_journal()
        self.ok("PUT", "/me/discovery-preferences", self.viewer, {"city": "Shanghai"})
        activity = self.create()
        with closing(self.main.db()) as live, closing(sqlite3.connect(":memory:")) as restored:
            self.assertEqual(live.execute("PRAGMA journal_mode").fetchone()[0], "wal")
            live.backup(restored)
            self.assertEqual(restored.execute("PRAGMA integrity_check").fetchone()[0], "ok")
            self.assertEqual(restored.execute("SELECT title FROM activities WHERE id=?", (activity["id"],)).fetchone()[0], "Museum walk")
            self.assertEqual(restored.execute("SELECT city FROM discovery_preferences WHERE user_id=?", (self.viewer["id"],)).fetchone()[0], "Shanghai")
