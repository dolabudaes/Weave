from __future__ import annotations

import importlib.util
import os
import sys
import tempfile
import unittest
import uuid
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]


def load_main():
    db_path = Path(tempfile.gettempdir()) / f"weave-permissions-{uuid.uuid4().hex}.sqlite3"
    os.environ["SQLITE_PATH"] = str(db_path)
    path = ROOT / "apps" / "api" / "app" / "main.py"
    name = f"weave_permissions_{uuid.uuid4().hex}"
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    assert spec and spec.loader
    spec.loader.exec_module(module)
    module.init_db()
    return module


class PermissionAndConsentTest(unittest.TestCase):
    def setUp(self) -> None:
        self.main = load_main()

    def add_user(self, name: str) -> dict:
        ts = self.main.now_iso()
        cursor = self.main.execute(
            "INSERT INTO users(email,password_hash,username,role,status,is_test_account,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",
            (f"{name}@synthetic.invalid", "unused", name, "user", "active", 0, ts, ts),
        )
        user_id = int(cursor.lastrowid)
        self.main.execute(
            """INSERT INTO user_profiles(user_id,display_name,city,bio,age_confirmed,accepts_local,accepts_online,onboarding_completed,created_at,updated_at)
            VALUES(?,?,?,?,?,?,?,?,?,?)""",
            (user_id, name, "", "", 1, 1, 1, 1, ts, ts),
        )
        return self.main.one("SELECT * FROM users WHERE id=?", (user_id,))

    def add_recommendation(self, a: dict, b: dict) -> dict:
        cursor = self.main.execute(
            """INSERT INTO recommendations(
                source_user_id,candidate_user_id,source_intent_id,directional_score_source_to_candidate,
                directional_score_candidate_to_source,reciprocal_score,reason_for_source,reason_for_candidate,
                why_now,mismatch_note,evidence_json,status,created_at,expires_at
            ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (a["id"], b["id"], None, 0.5, 0.5, 0.5, "shared topic", "shared topic", "", "", "{}", "new", self.main.now_iso(), "2099-01-01"),
        )
        return self.main.one("SELECT * FROM recommendations WHERE id=?", (cursor.lastrowid,))

    def test_hidden_public_fields_are_removed_before_person_answer_context(self) -> None:
        person = {"email": "secret@example.com", "username": "hidden", "profile": {"display_name": "Hidden", "city": "X", "show_name": 0, "show_city": 0, "show_intent": 0, "show_signals": 0, "share_posts": 0}}
        context = {"signals": [{"label": "secret"}], "posts": [{"text": "secret", "city": "X"}], "active_intent": {"raw_text": "secret"}}
        redacted_person, redacted_context = self.main.redact_public_profile(person, context)
        self.assertEqual(redacted_person["email"], "")
        self.assertEqual(redacted_person["profile"]["display_name"], "")
        self.assertEqual(redacted_context["signals"], [])
        self.assertEqual(redacted_context["posts"], [])
        self.assertIsNone(redacted_context["active_intent"])

    def test_one_sided_interest_does_not_create_connection(self) -> None:
        a, b = self.add_user("one_a"), self.add_user("one_b")
        rec = self.add_recommendation(a, b)
        self.main.execute(
            "INSERT INTO recommendation_decisions(recommendation_id,user_id,decision,reason,created_at) VALUES(?,?,?,?,?)",
            (rec["id"], a["id"], "interested", "", self.main.now_iso()),
        )
        self.assertIsNone(self.main.create_connection_if_mutual(rec))
        self.assertEqual(self.main.one("SELECT COUNT(*) c FROM connections")["c"], 0)

    def test_mutual_interest_waits_for_both_privacy_confirmations(self) -> None:
        a, b = self.add_user("mutual_a"), self.add_user("mutual_b")
        rec = self.add_recommendation(a, b)
        for user in (a, b):
            self.main.execute(
                "INSERT INTO recommendation_decisions(recommendation_id,user_id,decision,reason,created_at) VALUES(?,?,?,?,?)",
                (rec["id"], user["id"], "interested", "", self.main.now_iso()),
            )
        connection = self.main.create_connection_if_mutual(rec)
        self.assertEqual(connection["status"], "privacy_pending")
        self.assertEqual(self.main.one("SELECT COUNT(*) c FROM messages")["c"], 0)

        first = self.main.confirm_privacy(connection["id"], self.main.PrivacyIn(allowed_fields=["Name"]), a)
        self.assertEqual(first["status"], "privacy_pending")
        second = self.main.confirm_privacy(connection["id"], self.main.PrivacyIn(allowed_fields=["Name"]), b)
        self.assertEqual(second["status"], "active")
        self.assertEqual(self.main.one("SELECT COUNT(*) c FROM messages WHERE sender_type='system'")["c"], 1)


if __name__ == "__main__":
    unittest.main()
