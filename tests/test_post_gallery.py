from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from fastapi.testclient import TestClient
from PIL import Image

import test_noa_permissions as fixtures


class PostGalleryTest(unittest.TestCase):
    add_user = fixtures.PermissionAndConsentTest.add_user

    def setUp(self):
        self.main = fixtures.load_main()
        self.addCleanup(self.main.DB_PATH.unlink, missing_ok=True)
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.main.MEDIA_DIR = Path(directory.name)
        self.owner = self.add_user("member")
        self.viewer = self.add_user("visitor")
        self.main.execute("UPDATE user_profiles SET discoverable=1,share_posts=1 WHERE user_id=?", (self.owner["id"],))

    @staticmethod
    def image(color):
        buffer = BytesIO()
        Image.new("RGB", (12, 10), color).save(buffer, format="PNG")
        return buffer.getvalue()

    def test_gallery_permissions_and_publication_review(self):
        api = self.main
        post = api.save_photo_post([self.image("red"), self.image("blue")], "Weekend walk", "profile_only", self.owner["id"])
        primary, secondary = post["image_urls"]
        self.assertEqual(primary, f"/posts/{post['id']}/photo")
        self.assertEqual(secondary, f"/posts/{post['id']}/photos/1")
        self.assertNotIn("image_files", post)
        with self.assertRaises(api.HTTPException):
            api.get_post(post["id"], self.viewer)
        changed = api.patch_post(post["id"], api.PostEditIn(text="Our walk", visibility="public_tags"), self.owner)
        self.assertEqual(changed["image_review"], "pending")
        self.assertEqual(changed["posted_at"], post["posted_at"])
        self.assertEqual(api.read_gallery_photo(post["id"], 1, self.owner).media_type, "image/jpeg")
        with self.assertRaises(api.HTTPException):
            api.read_gallery_photo(post["id"], 1, self.viewer)
        api.review_post_photo(post["id"], api.PhotoReviewIn(approved=True), self.owner)
        shared = api.get_post(post["id"], self.viewer)
        self.assertEqual(shared["image_urls"], [primary, secondary])
        self.assertFalse(shared["can_edit"])
        self.assertNotIn("original_url", shared)
        self.assertNotIn("is_used_for_profile", shared)
        self.assertEqual(api.read_gallery_photo(post["id"], 1, self.viewer).media_type, "image/jpeg")
        api.patch_post(post["id"], api.PostEditIn(text="For me", visibility="profile_only"), self.owner)
        with self.assertRaises(api.HTTPException):
            api.read_gallery_photo(post["id"], 1, self.viewer)
        api.delete_post(post["id"], self.owner)
        self.assertEqual(list(api.MEDIA_DIR.iterdir()), [])
        self.assertEqual(api.list_posts(self.owner), [])

    def test_owner_history_is_paginated_and_excludes_deleted_posts(self):
        api = self.main
        initial = api.create_post(api.PostIn(text="A previous post"), self.owner)
        deleted = api.create_post(api.PostIn(text="A removed post"), self.owner)
        latest = api.create_post(api.PostIn(text="A later post"), self.owner)
        api.delete_post(deleted["id"], self.owner)
        self.assertEqual([post["id"] for post in api.list_posts(self.owner, limit=1)], [latest["id"]])
        self.assertEqual([post["id"] for post in api.list_posts(self.owner, limit=1, before=latest["id"])], [initial["id"]])
        self.assertEqual(api.list_posts(self.viewer), [])

    def test_owner_history_pages_by_publish_date_and_keeps_a_deleted_cursor(self):
        api = self.main
        newest = api.create_post(api.PostIn(text="Most recent by date", posted_at="2026-03-05T12:00:00Z"), self.owner)
        previous = api.create_post(api.PostIn(text="Imported earlier post", posted_at="2026-02-01T12:00:00Z"), self.owner)
        tied = api.create_post(api.PostIn(text="Same publish time", posted_at="2026-02-01T12:00:00Z"), self.owner)
        self.assertEqual([post["id"] for post in api.list_posts(self.owner, limit=1)], [newest["id"]])
        api.delete_post(newest["id"], self.owner)
        self.assertEqual([post["id"] for post in api.list_posts(self.owner, before=newest["id"])],
                         [tied["id"], previous["id"]])

    def test_gallery_accepts_multipart_and_rejects_a_bad_image_without_partial_post(self):
        api = self.main
        client = TestClient(api.app)
        headers = {"Authorization": "Bearer " + api.make_auth(self.owner)["access_token"]}
        valid = ("files", ("sample.png", self.image("green"), "image/png"))
        corrupted = ("files", ("broken.png", b"not an image", "image/png"))
        failure = client.post("/posts/photo", files=[valid, corrupted], headers=headers)
        self.assertEqual(failure.status_code, 422)
        self.assertEqual(api.list_posts(self.owner), [])
        self.assertEqual(list(api.MEDIA_DIR.iterdir()), [])
        response = client.post("/posts/photo", files=[valid, valid], data={"visibility": "profile_only"}, headers=headers)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(len(response.json()["image_urls"]), 2)
        album = client.get("/posts?limit=1", headers=headers)
        self.assertEqual(album.status_code, 200, album.text)
        self.assertEqual(album.json()[0]["image_urls"], response.json()["image_urls"])

    def test_safety_shows_only_the_callers_blocks_and_reports(self):
        api = self.main
        api.report_user(self.viewer["id"], api.ReportIn(category="harassment", description="Unwanted contact"), self.owner)
        api.block_user(self.viewer["id"], self.owner)
        state = api.my_safety(self.owner)
        self.assertEqual([p["id"] for p in state["blocked"]], [self.viewer["id"]])
        self.assertEqual([r["category"] for r in state["reports"]], ["harassment"])
        self.assertEqual(api.my_safety(self.viewer), {"blocked": [], "reports": []})
        api.unblock_user(self.viewer["id"], self.owner)
        self.assertEqual(api.my_safety(self.owner)["blocked"], [])
