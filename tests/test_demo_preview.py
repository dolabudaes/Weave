import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient
from PIL import Image

import test_noa_permissions as fixtures


class DemoPreviewTest(unittest.TestCase):
    add_user = fixtures.PermissionAndConsentTest.add_user

    def setUp(self):
        self.main = fixtures.load_main()
        self.addCleanup(self.main.DB_PATH.unlink, missing_ok=True)
        self.visitor = self.add_user("visitor")
        self.main.REQUIRE_EMAIL_VERIFICATION = False
        environment = patch.dict("os.environ", {"SEED_DEMO_PROFILES": "1"})
        environment.start()
        self.addCleanup(environment.stop)
        assets = Path(self.enterContext(TemporaryDirectory()))
        for index in range(1, 9):
            Image.new("RGB", (2, 2), "white").save(assets / f"{index:03d}.webp")
        self.enterContext(patch.object(self.main.demo_profiles, "ASSET_DIR", assets))
        self.main.seed_dev_data()
        self.demo = self.main.one("SELECT * FROM users WHERE username='user1'")
        self.assertIsNotNone(self.demo)

    def test_demo_profiles_link_to_a_bundled_avatar_and_can_match_a_plan(self):
        people = self.main.discover_demo_people(self.visitor)
        self.assertEqual(len(people), 8)
        self.assertTrue(all(row["is_demo"] for row in people))
        demo = next(row for row in people if row["id"] == self.demo["id"])
        self.assertEqual(demo["avatar_url"], "/demo/avatars/v1/001.webp")
        client = TestClient(self.main.app)
        photo = client.get(demo["avatar_url"])
        self.assertEqual(photo.status_code, 200)
        self.assertEqual(photo.headers["content-type"], "image/webp")
        self.assertEqual(photo.content[:4], b"RIFF")
        self.assertEqual(client.get("/demo/avatars/v1/999.webp").status_code, 404)
        topics = self.main.introduction_preferences(self.demo["id"])["topics"]
        plan = self.main.create_plan(self.main.PlanIn(topic=topics[0]), self.visitor)
        self.main.transition_plan(plan["id"], "confirm", self.visitor)
        cards = self.main.list_recommendations(self.visitor)
        self.assertTrue(cards)
        self.assertTrue(all(card["candidate"]["is_demo"] for card in cards))
        self.assertEqual(self.main.social_funnel()["candidate_found"], 0)
        self.assertEqual(self.main.one("SELECT COUNT(*) c FROM social_posts")["c"], 0)

    def test_disabled_preview_hides_avatars_and_previously_seeded_accounts(self):
        with patch.object(self.main, "PRODUCTION", True):
            self.assertEqual(self.main.discover_demo_people(self.visitor), [])
            self.assertIsNone(self.main.directory_user(self.demo["id"], self.visitor))
            with self.assertRaises(self.main.HTTPException):
                self.main.demo_avatar("001.webp")
            with self.assertRaises(self.main.HTTPException):
                self.main.login(self.main.LoginIn(email="user1", password="user1"))
        self.main.block_user(self.demo["id"], self.visitor)
        self.assertNotIn(self.demo["id"], {row["id"] for row in self.main.discover_demo_people(self.visitor)})

    def test_seed_does_not_overwrite_existing_users_or_duplicate_rows(self):
        existing = self.add_user("user9")
        with TemporaryDirectory() as assets:
            for index in (1, 9, 10):
                (Path(assets) / f"{index:03d}.webp").write_bytes(b"fixture")
            with patch.object(self.main.demo_profiles, "ASSET_DIR", Path(assets)):
                self.main.seed_dev_data()
                self.main.seed_dev_data()
        self.assertEqual(self.main.one("SELECT * FROM users WHERE id=?", (existing["id"],)), existing)
        self.assertEqual(self.main.one("SELECT COUNT(*) c FROM users WHERE is_test_account=1 AND role='user'")["c"], 9)
        self.assertEqual(self.main.one("SELECT COUNT(*) c FROM profile_signals WHERE user_id=?", (self.demo["id"],))["c"], 2)

    def test_research_profiles_attach_once_to_the_matching_local_account(self):
        plain = self.main.one("SELECT * FROM users WHERE username='user2'")
        with TemporaryDirectory() as directory:
            root = Path(directory)
            folder = root / "anon_00001"
            folder.mkdir()
            (folder / "gold_profile.json").write_text(json.dumps({
                "user_id": folder.name, "domains": [{"status": "active", "long_term_interests": [{"label": "cycling"}]}],
            }), encoding="utf-8")
            records = [
                {"user_id": folder.name, "post_id": "1111111111111111", "text": "An early bike ride", "created_at": "2025-03-01T10:00:00"},
                {"user_id": "anon_00002", "post_id": "2222222222222222", "text": "Different person's text", "created_at": "2025-03-01T10:00:00Z"},
            ]
            (folder / "posts.jsonl").write_text("\n".join(map(json.dumps, records)), encoding="utf-8")
            self.main.import_socialpersona_preview(root)
            posts = self.main.list_posts(self.demo)
            self.assertEqual([post["text"] for post in posts], ["An early bike ride"])
            self.assertEqual(posts[0]["preview_source"], "socialpersona")
            self.assertEqual(posts[0]["posted_at"], "2025-03-01T10:00:00+00:00")
            member = self.main.directory_profile(self.demo["id"], self.visitor)
            self.assertTrue(member["research_preview"])
            self.assertEqual(member["posts"][0]["preview_source"], "socialpersona")
            self.assertIn("cycling", member["interests"])
            self.assertEqual(member["avatar_url"], "/demo/avatars/v1/001.webp")
            self.assertEqual(self.main.list_posts(plain), [])
            self.main.delete_post(posts[0]["id"], self.demo)
            self.main.import_socialpersona_preview(root)
            self.assertEqual(self.main.list_posts(self.demo), [])
            self.assertEqual(self.main.one("SELECT COUNT(*) c FROM social_posts")["c"], 1)

    def test_research_import_disabled_in_production(self):
        with patch.object(self.main, "PRODUCTION", True):
            self.assertEqual(self.main.import_socialpersona_preview(Path("not-present")), 0)

    def test_display_name_uses_preview_alias_without_overwriting_nicknames(self):
        uid = self.demo["id"]
        self.main.execute("UPDATE user_profiles SET display_name='Example 01' WHERE user_id=?", (uid,))
        self.assertEqual(self.main.public_user(self.demo)["profile"]["display_name"], "User 01")
        self.assertEqual(self.main.search_people("User 01", self.visitor)[0]["id"], uid)
        self.assertEqual(self.main.directory_profile(uid, self.visitor)["display_name"], "User 01")
        self.assertEqual(self.main.one("SELECT display_name FROM user_profiles WHERE user_id=?", (uid,))["display_name"], "Example 01")
        self.main.execute("UPDATE user_profiles SET display_name='June' WHERE user_id=?", (uid,))
        self.assertEqual(self.main.public_user(self.demo)["profile"]["display_name"], "June")
        real = self.add_user("user100")
        self.main.execute("UPDATE user_profiles SET display_name='Example 100' WHERE user_id=?", (real["id"],))
        self.assertEqual(self.main.public_user(real)["profile"]["display_name"], "Example 100")
