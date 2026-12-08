from __future__ import annotations

import asyncio
from io import BytesIO
from pathlib import Path
import shutil
import tarfile
import tempfile
import unittest
from unittest.mock import patch

import test_noa_permissions as fixtures
from fastapi import UploadFile


class CommunityLaunchTest(unittest.TestCase):
    add_user = fixtures.PermissionAndConsentTest.add_user

    def setUp(self):
        self.main = fixtures.load_main()
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.main.MEDIA_DIR = Path(self.temp.name)
        self.alex = self.add_user("alex")
        self.sam = self.add_user("sam")

    def test_email_code_is_required_consumed_and_limited(self):
        self.main.REQUIRE_EMAIL_VERIFICATION = True
        sent = []
        self.main.deliver_verification_code = lambda email, code: sent.append((email, code))
        with self.assertRaises(self.main.HTTPException):
            self.main.community_user(self.alex)
        self.main.request_email_code(self.alex)
        with self.assertRaises(self.main.HTTPException) as throttle:
            self.main.request_email_code(self.alex)
        self.assertEqual(throttle.exception.status_code, 429)
        email, code = sent[0]
        self.assertEqual(email, self.alex["email"])
        self.assertNotIn(code, str(self.main.one("SELECT code_hash FROM email_verification_codes")))
        wrong_code = "111111" if code != "111111" else "222222"
        with self.assertRaises(self.main.HTTPException):
            self.main.verify_email(self.main.VerifyEmailIn(code=wrong_code), self.alex)
        self.main.verify_email(self.main.VerifyEmailIn(code=code), self.alex)
        alex = self.main.one("SELECT * FROM users WHERE id=?", (self.alex["id"],))
        self.assertTrue(alex["email_verified_at"])
        self.assertIsNone(self.main.one("SELECT * FROM email_verification_codes"))
        self.assertEqual(self.main.community_user(alex)["id"], alex["id"])

    def test_expired_and_exhausted_codes_require_a_new_email(self):
        sent = []
        self.main.deliver_verification_code = lambda _, code: sent.append(code)
        now = 1_800_000_000
        with patch.object(self.main.time, "time", return_value=now):
            self.main.request_email_code(self.alex)
        next_time = now + self.main.EMAIL_CODE_TTL + 1
        with patch.object(self.main.time, "time", return_value=next_time):
            with self.assertRaisesRegex(self.main.HTTPException, "Request a new"):
                self.main.verify_email(self.main.VerifyEmailIn(code=sent[0]), self.alex)
            self.main.request_email_code(self.alex)
            wrong_code = "111111" if sent[-1] != "111111" else "222222"
            for _ in range(self.main.EMAIL_MAX_ATTEMPTS):
                with self.assertRaisesRegex(self.main.HTTPException, "incorrect"):
                    self.main.verify_email(self.main.VerifyEmailIn(code=wrong_code), self.alex)
            with self.assertRaisesRegex(self.main.HTTPException, "Request a new"):
                self.main.verify_email(self.main.VerifyEmailIn(code=sent[-1]), self.alex)

    def test_password_reset_uses_email_once_and_revokes_both_tokens(self):
        self.main.SMTP_HOST = "test-mail"
        old = self.main.make_auth(self.alex)
        known_tasks = self.main.BackgroundTasks()
        unknown_tasks = self.main.BackgroundTasks()
        sent = []
        with patch.object(self.main.secrets, "randbelow", return_value=246810), patch.object(
            self.main, "deliver_account_email", side_effect=lambda *parts: sent.append(parts),
        ):
            self.assertEqual(
                self.main.forgot_password(known_tasks, self.alex["email"]),
                self.main.forgot_password(unknown_tasks, "unknown@example.test"),
            )
            self.main.forgot_password(known_tasks, self.alex["email"])
            asyncio.run(known_tasks())
            asyncio.run(unknown_tasks())
        self.assertEqual(len(sent), 1)
        self.assertEqual(sent[0][0], self.alex["email"])
        self.assertIn("246810", sent[0][2])
        self.assertNotEqual(self.main.one("SELECT code_hash FROM password_reset_codes")["code_hash"], "246810")

        change = self.main.ResetPasswordIn(email=self.alex["email"], code="246810", password="weave-new-password")
        with self.assertRaisesRegex(self.main.HTTPException, "invalid or expired"):
            self.main.reset_password(self.main.ResetPasswordIn(email=self.sam["email"], code="246810", password="weave-new-password"))
        self.main.reset_password(change)
        self.assertIsNone(self.main.one("SELECT * FROM password_reset_codes"))
        with self.assertRaisesRegex(self.main.HTTPException, "invalid or expired"):
            self.main.reset_password(change)
        with self.assertRaisesRegex(self.main.HTTPException, "sign in again"):
            self.main.current_user("Bearer " + old["access_token"])
        with self.assertRaises(self.main.HTTPException):
            self.main.refresh(old["refresh_token"])
        new = self.main.login(self.main.LoginIn(email=self.alex["email"], password=change.password))
        self.assertEqual(self.main.current_user("Bearer " + new["access_token"])["id"], self.alex["id"])

    def test_password_reset_locks_after_invalid_codes_and_expires(self):
        self.main.SMTP_HOST = "test-mail"
        now = 1_800_000_000
        change = self.main.ResetPasswordIn(email=self.alex["email"], code="246810", password="weave-new-password")
        invalid = self.main.ResetPasswordIn(email=self.alex["email"], code="222222", password="weave-new-password")
        with patch.object(self.main.secrets, "randbelow", return_value=246810):
            with patch.object(self.main.time, "time", return_value=now):
                self.main.forgot_password(self.main.BackgroundTasks(), self.alex["email"])
                for _ in range(self.main.EMAIL_MAX_ATTEMPTS):
                    with self.assertRaisesRegex(self.main.HTTPException, "invalid or expired"):
                        self.main.reset_password(invalid)
                with self.assertRaisesRegex(self.main.HTTPException, "invalid or expired"):
                    self.main.reset_password(change)
            with patch.object(self.main.time, "time", return_value=now + self.main.EMAIL_CODE_TTL):
                self.main.forgot_password(self.main.BackgroundTasks(), self.alex["email"])
            with patch.object(self.main.time, "time", return_value=now + 2 * self.main.EMAIL_CODE_TTL):
                with self.assertRaisesRegex(self.main.HTTPException, "invalid or expired"):
                    self.main.reset_password(change)

    def test_abandoned_signup_no_longer_reserves_an_email(self):
        self.main.REQUIRE_EMAIL_VERIFICATION = True
        pending = self.main.register(self.main.RegisterIn(
            email="pending@example.com", username="requested", password="test-password-first",
        ))
        self.main.execute("UPDATE users SET created_at=? WHERE id=?", ("2000-01-01T00:00:00+00:00", pending["user"]["id"]))
        replacement = self.main.register(self.main.RegisterIn(
            email="pending@example.com", username="requested", password="test-password-replacement",
        ))
        self.assertNotEqual(pending["user"]["id"], replacement["user"]["id"])
        with self.assertRaises(self.main.HTTPException):
            self.main.refresh(pending["refresh_token"])

    def test_editorial_recommendations_respect_visibility_and_rank_shared_interests(self):
        self.main.REQUIRE_EMAIL_VERIFICATION = False
        other = self.add_user("other")
        demo = self.add_user("user98")
        hidden = self.add_user("hidden")
        self.main.execute("UPDATE users SET is_test_account=1,email=? WHERE id=?",
                          (f"user98@{self.main.demo_profiles.DOMAIN}", demo["id"]))
        for person in (self.sam, other, demo):
            self.main.execute("UPDATE user_profiles SET discoverable=1 WHERE user_id=?", (person["id"],))
        for person in (self.alex, self.sam, demo, hidden):
            self.main.execute("""INSERT INTO profile_signals(user_id,signal_type,label,normalized_label,confirmation_status,source_type)
                VALUES(?, 'interest', 'cycling', 'cycling', 'confirmed', 'user_confirmed')""", (person["id"],))

        with patch.object(self.main, "demo_profiles_enabled", return_value=True):
            picks = self.main.discover_editorial(self.alex)["people"]
            self.assertEqual([person["id"] for person in picks], [self.sam["id"], other["id"], demo["id"]])
            self.assertEqual(picks[0]["shared_interests"], ["cycling"])
            self.assertNotIn("email", picks[0])
            self.main.execute("UPDATE user_profiles SET show_signals=0 WHERE user_id=?", (self.sam["id"],))
            self.main.execute("INSERT INTO blocks(blocker_user_id,blocked_user_id,created_at) VALUES(?,?,?)",
                              (other["id"], self.alex["id"], self.main.now_iso()))
            picks = self.main.discover_editorial(self.alex)["people"]
            self.assertEqual([person["id"] for person in picks], [self.sam["id"], demo["id"]])
            self.assertEqual(picks[0]["interests"], [])
            self.assertEqual(picks[0]["shared_interests"], [])
        with patch.object(self.main, "demo_profiles_enabled", return_value=False):
            self.assertEqual([person["id"] for person in self.main.discover_editorial(self.alex)["people"]], [self.sam["id"]])

    def test_search_is_opt_in_and_blocking_hides_the_profile(self):
        self.assertEqual(self.main.search_people("sam", self.alex), [])
        self.main.execute("UPDATE user_profiles SET discoverable=1 WHERE user_id=?", (self.sam["id"],))
        result = self.main.search_people("  SAM ", self.alex)
        self.assertEqual([item["id"] for item in result], [self.sam["id"]])
        self.assertNotIn("email", result[0])
        self.main.edit_public_profile(self.main.EditableProfileIn(display_name="摄影搭子"), self.sam)
        self.assertEqual(self.main.search_people("摄影", self.alex)[0]["id"], self.sam["id"])
        self.main.update_visibility(self.main.VisibilityIn(show_city=False), self.sam)
        self.main.create_post(self.main.PostIn(text="A shared post", city="Private city", visibility="public_tags"), self.sam)
        self.assertEqual(self.main.directory_profile(self.sam["id"], self.alex)["posts"][0]["city"], "")
        rec = self.main.start_directory_intro(self.sam["id"], self.alex)["recommendation"]
        self.assertEqual(self.main.list_recommendations(self.sam)[0]["id"], rec["id"])
        self.main.block_user(self.sam["id"], self.alex)
        self.assertEqual(self.main.search_people("sam", self.alex), [])
        with self.assertRaises(self.main.HTTPException):
            self.main.directory_profile(self.sam["id"], self.alex)

    def test_photo_requires_review_and_permission_and_is_removed_on_deletion(self):
        from PIL import Image

        raw = BytesIO()
        Image.new("RGB", (16, 16), (90, 100, 110)).save(raw, format="PNG")
        raw.seek(0)
        post = asyncio.run(self.main.create_photo_post(
            UploadFile(filename="sample.png", file=raw), "My photograph", "public_tags", self.sam,
        ))
        self.assertEqual(post["image_review"], "pending")
        with self.assertRaises(self.main.HTTPException):
            self.main.read_post_photo(post["id"], self.alex)
        self.assertEqual(self.main.read_post_photo(post["id"], self.sam).media_type, "image/jpeg")
        self.main.execute("UPDATE user_profiles SET discoverable=1 WHERE user_id=?", (self.sam["id"],))
        self.main.review_post_photo(post["id"], self.main.PhotoReviewIn(approved=True), self.alex)
        self.assertEqual(self.main.read_post_photo(post["id"], self.alex).media_type, "image/jpeg")
        self.main.block_user(self.sam["id"], self.alex)
        with self.assertRaises(self.main.HTTPException):
            self.main.read_post_photo(post["id"], self.alex)
        self.main.delete_post(post["id"], self.sam)
        self.assertEqual(list(self.main.MEDIA_DIR.glob("*.jpg")), [])

    def test_private_photo_is_never_queued_or_served_to_a_moderator(self):
        from PIL import Image

        encoded = BytesIO()
        exif = Image.Exif()
        exif[0x010E] = "private camera note"
        Image.new("RGB", (16, 16)).save(encoded, format="JPEG", exif=exif)
        encoded.seek(0)
        post = asyncio.run(self.main.create_photo_post(
            UploadFile(filename="sample.jpg", file=encoded), "", "profile_only", self.sam,
        ))
        self.assertEqual(post["image_review"], "private")
        moderator = {**self.alex, "role": "admin"}
        self.assertEqual(self.main.list_photo_review(moderator), [])
        with self.assertRaises(self.main.HTTPException):
            self.main.read_post_photo(post["id"], moderator)
        photo = self.main.read_post_photo(post["id"], self.sam)
        with Image.open(photo.path) as saved:
            self.assertFalse(saved.getexif())
        self.main.delete_me(self.sam)
        self.assertEqual(list(self.main.MEDIA_DIR.glob("*.jpg")), [])

    def test_home_feed_only_includes_discoverable_shared_posts(self):
        from PIL import Image

        raw = BytesIO()
        Image.new("RGB", (24, 16), "green").save(raw, format="PNG")
        text = self.main.create_post(self.main.PostIn(text="Visible text", visibility="public_tags"), self.sam)
        self.main.create_post(self.main.PostIn(text="Private text", visibility="profile_only"), self.sam)
        photo = self.main.save_photo_post(raw.getvalue(), "Shared photo", "public_tags", self.sam["id"])
        self.assertEqual(self.main.home_feed(self.alex), [])
        self.main.execute("UPDATE user_profiles SET discoverable=1 WHERE user_id=?", (self.sam["id"],))
        self.assertEqual([post["id"] for post in self.main.home_feed(self.alex)], [text["id"]])
        self.main.review_post_photo(photo["id"], self.main.PhotoReviewIn(approved=True), self.alex)
        feed = self.main.home_feed(self.alex)
        self.assertEqual([post["id"] for post in feed], [photo["id"], text["id"]])
        self.assertEqual(feed[0]["image_url"], f"/posts/{photo['id']}/photo")
        self.assertNotIn("email", feed[0]["author"])
        self.main.execute("UPDATE user_profiles SET share_posts=0 WHERE user_id=?", (self.sam["id"],))
        self.assertEqual(self.main.home_feed(self.alex), [])
        self.main.execute("UPDATE user_profiles SET share_posts=1 WHERE user_id=?", (self.sam["id"],))
        self.main.block_user(self.sam["id"], self.alex)
        self.assertEqual(self.main.home_feed(self.alex), [])

    def test_interest_moments_match_caption_aliases_without_revealing_private_posts(self):
        self.main.execute("UPDATE user_profiles SET discoverable=1 WHERE user_id=?", (self.sam["id"],))
        visible = self.main.create_post(self.main.PostIn(text="Sunday at the café", visibility="public_tags"), self.sam)
        self.main.create_post(self.main.PostIn(text="Coffee at home", visibility="profile_only"), self.sam)
        self.main.create_post(self.main.PostIn(text="Making dinner", visibility="public_tags"), self.sam)
        self.assertEqual([post["id"] for post in self.main.home_feed(self.alex, interest="Coffee")], [visible["id"]])

    def test_home_can_include_own_published_moment(self):
        own = self.main.create_post(self.main.PostIn(text="First Weave moment", visibility="public_tags"), self.alex)
        self.main.create_post(self.main.PostIn(text="Private draft", visibility="profile_only"), self.alex)
        self.assertEqual([post["id"] for post in self.main.home_feed(self.alex, include_self=True)], [own["id"]])

    def test_database_and_media_can_be_restored_together(self):
        from PIL import Image

        raw = BytesIO()
        Image.new("RGB", (24, 16), "green").save(raw, format="JPEG")
        post = self.main.save_photo_post(raw.getvalue(), "Stored with its owner", "profile_only", self.sam["id"])
        stored = Path(self.main.read_post_photo(post["id"], self.sam).path).read_bytes()
        root = Path(self.temp.name)
        snapshot = root / "backup.tar.gz"
        with tarfile.open(snapshot, "w:gz") as archive:
            archive.add(self.main.DB_PATH, arcname="weave.db")
            for path in self.main.MEDIA_DIR.glob("*.jpg"):
                archive.add(path, arcname=f"media/{path.name}")
        restored = root / "restored"
        shutil.unpack_archive(snapshot, restored, filter="data")
        self.main.DB_PATH = restored / "weave.db"
        self.main.MEDIA_DIR = restored / "media"
        self.main.init_db()
        self.assertEqual(self.main.one("PRAGMA integrity_check")["integrity_check"], "ok")
        self.assertEqual(self.main.get_post(post["id"], self.sam)["text"], "Stored with its owner")
        self.assertEqual(Path(self.main.read_post_photo(post["id"], self.sam).path).read_bytes(), stored)
        with self.assertRaises(self.main.HTTPException):
            self.main.read_post_photo(post["id"], self.alex)

    def test_restoring_an_old_snapshot_does_not_bring_back_deleted_photos(self):
        from PIL import Image

        root = Path(self.temp.name)
        self.main.DELETION_DB_PATH = root / "deletions" / "tombstones.sqlite3"
        self.main.init_deletion_log()
        raw = BytesIO()
        Image.new("RGB", (24, 16)).save(raw, format="JPEG")
        post = self.main.save_photo_post(raw.getvalue(), "", "profile_only", self.sam["id"])
        second_post = self.main.create_post(self.main.PostIn(text="A removed post"), self.alex)
        photo_path = Path(self.main.read_post_photo(post["id"], self.sam).path)
        snapshot_db = root / "old-weave.db"
        snapshot_photo = photo_path.read_bytes()
        shutil.copy2(self.main.DB_PATH, snapshot_db)
        self.main.delete_me(self.sam)
        self.main.delete_post(second_post["id"], self.alex)
        self.main.DB_PATH = snapshot_db
        photo_path.write_bytes(snapshot_photo)
        self.main.replay_deletions()
        self.assertIsNone(self.main.one("SELECT id FROM users WHERE id=?", (self.sam["id"],)))
        self.assertFalse(photo_path.exists())
        self.assertEqual(self.main.list_posts(self.alex), [])
