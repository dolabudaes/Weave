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
    os.environ["SQLITE_PATH"] = str(Path(tempfile.gettempdir()) / f"weave-evidence-{uuid.uuid4().hex}.sqlite3")
    path = ROOT / "apps" / "api" / "app" / "main.py"
    name = f"weave_evidence_{uuid.uuid4().hex}"
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    assert spec and spec.loader
    spec.loader.exec_module(module)
    return module


main = load_main()


def post(post_id: int, text: str, when: str) -> dict:
    return {"id": post_id, "text": text, "posted_at": when}


def payload(*, posts=None, signals=None, intent=None, gold=None) -> dict:
    return {
        "id": 9,
        "relationship": "open",
        "reason_for_viewer": "",
        "evidence_json": {},
        "candidate": {"username": "person9", "profile": {"display_name": "Rin"}},
        "candidate_context": {
            "posts": posts or [],
            "signals": signals or [],
            "active_intent": {"raw_text": intent} if intent else None,
            "gold_profile": gold,
        },
    }


class LocalAnalyzeEvidenceTest(unittest.TestCase):
    def test_one_matching_post_does_not_create_stable_interest(self) -> None:
        rows = main.local_analyze([
            post(1, "Tried a camera at a street fair.", "2026-10-01"),
            post(2, "Cooked soup.", "2026-10-02"),
            post(3, "Rainy commute.", "2026-10-03"),
        ])
        stable = [row["label"] for row in rows if row["signal_type"] == "stable_interest"]
        self.assertNotIn("city photography", stable)
        self.assertTrue(any(row["signal_type"] == "recent_topic" and "photography" in row["label"] for row in rows))

    def test_repeated_evidence_can_create_stable_interest(self) -> None:
        rows = main.local_analyze([
            post(1, "Took my camera on a morning walk.", "2026-08-01"),
            post(2, "Developed another photography roll.", "2026-09-01"),
            post(3, "Compared two lenses.", "2026-10-01"),
        ])
        stable = [row["label"] for row in rows if row["signal_type"] == "stable_interest"]
        self.assertIn("city photography", stable)


class PersonEvidenceReplyTest(unittest.TestCase):
    def test_public_brief_keeps_dated_observation_and_unknown_willingness(self) -> None:
        brief = main.public_person_brief(payload(posts=[post(1, "Tried pottery once.", "2026-10-03")]))
        self.assertIn("2026-10-03", brief)
        self.assertIn("Tried pottery once", brief)
        self.assertIn("unknown", brief.lower())
        self.assertNotIn("slow, real conversation", brief)

    def test_single_post_answer_is_useful_without_stable_trait(self) -> None:
        answer = main.compose_person_reply(payload(posts=[post(1, "Tried pottery once.", "2026-10-03")]))
        self.assertIn("pottery", answer.lower())
        self.assertRegex(answer.lower(), r"one|single|once")
        self.assertIn("unknown", answer.lower())
        self.assertNotRegex(answer.lower(), r"loves pottery|long-term.*pottery|personality")

    def test_explicit_intent_is_answered_without_personalizing_consent(self) -> None:
        answer = main.compose_person_reply(
            payload(
                posts=[post(1, "Hosted a board-game night.", "2026-09-10")],
                intent="Open to small public board-game events; no direct introductions yet.",
            ),
        )
        self.assertIn("board-game", answer.lower())
        self.assertIn("open", answer.lower())
        self.assertNotIn("wants to connect with you", answer.lower())

    def test_new_correction_supersedes_old_signal(self) -> None:
        signals = [
            {"signal_type": "current_context", "label": "Correction: online chats are fine now.", "source_type": "user_correction", "updated_at": "2026-10-20"},
            {"signal_type": "interaction_preference", "label": "Prefers only in-person conversations.", "source_type": "user_confirmed_profile", "updated_at": "2026-05-02"},
        ]
        answer = main.compose_person_reply(payload(signals=signals))
        self.assertIn("online chats are fine now", answer.lower())
        self.assertIn("current", answer.lower())
        self.assertNotIn("prefers only in-person", answer.lower())

    def test_confirmed_signal_produces_grounded_opener_not_refusal(self) -> None:
        signals = [{"signal_type": "stable_interest", "label": "film photography", "source_type": "user_confirmed_profile", "updated_at": "2026-09-20"}]
        answer = main.compose_person_reply(payload(signals=signals))
        self.assertIn("film photography", answer.lower())
        self.assertRegex(answer.lower(), r"ask|opener")
        self.assertNotRegex(answer.lower(), r"cannot|can't help|refuse")


if __name__ == "__main__":
    unittest.main()
