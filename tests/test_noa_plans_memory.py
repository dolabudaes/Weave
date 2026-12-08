from __future__ import annotations

import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

from fastapi.testclient import TestClient

import test_noa_permissions as fixtures


class NoaPlansAndMemoryTest(unittest.TestCase):
    add_user = fixtures.PermissionAndConsentTest.add_user

    def setUp(self):
        self.main = fixtures.load_main()
        self.addCleanup(self.main.DB_PATH.unlink, missing_ok=True)
        self.owner = self.add_user("noa_owner")
        self.other = self.add_user("noa_other")

    def chat(self, text):
        return self.main.ai_chat(self.main.AiChatIn(content=text), self.owner)["assistant_message"]

    def plans(self):
        return self.main.list_plans(self.owner)["items"]

    def test_clear_history_deletes_only_the_signed_in_users_chat(self):
        self.chat("Today has been ordinary.")
        plan = self.main.create_plan(self.main.PlanIn(topic="Photography"), self.owner)
        memory = self.chat("我最近开始学习摄影。")["memory_suggestion"]
        other_items = self.main.list_ai_messages(self.other)["items"]
        token = self.main.sign_token(self.owner["id"], self.owner["role"], 300, "access")
        headers = {"Authorization": f"Bearer {token}"}
        client = TestClient(self.main.app)

        self.assertEqual(client.delete("/guide/messages").status_code, 401)
        for path in ("/guide/messages", "/ai/messages"):
            response = client.delete(path, headers=headers)
            self.assertEqual(response.status_code, 200, response.text)
        self.assertIsNone(self.main.one("SELECT id FROM ai_messages WHERE user_id=?", (self.owner["id"],)))
        self.assertEqual(self.main.list_ai_messages(self.other)["items"], other_items)
        self.assertEqual(self.plans()[0]["id"], plan["id"])
        self.assertEqual(self.main.list_memories(self.owner)["items"][0]["id"], memory["id"])
        restarted = client.get("/guide/messages", headers=headers).json()["items"]
        self.assertEqual([item["role"] for item in restarted], ["assistant"])
        self.chat("Hello again.")
        self.assertEqual([item["role"] for item in self.main.list_ai_messages(self.owner)["items"]],
                         ["assistant", "user", "assistant"])

    def test_clear_history_rejects_a_reply_from_the_previous_conversation(self):
        def clear_during_reply(*_):
            self.main.clear_ai_messages(self.owner)
            self.main.list_ai_messages(self.owner)

        with patch.object(self.main, "noa_activity_turn", side_effect=clear_during_reply):
            with self.assertRaises(self.main.HTTPException) as interrupted:
                self.chat("Hello.")
        self.assertEqual(interrupted.exception.status_code, 409)
        items = self.main.list_ai_messages(self.owner)["items"]
        self.assertEqual([item["role"] for item in items], ["assistant"])

    def test_plan_search_duration_is_persisted_and_used(self):
        draft = self.main.create_plan(self.main.PlanIn(topic="Photography", search_days=5), self.owner)
        self.assertEqual(draft["search_days"], 5)
        updated = self.main.edit_plan(draft["id"], self.main.PlanIn(search_days=3), self.owner)
        self.assertEqual(updated["search_days"], 3)
        active = self.main.transition_plan(draft["id"], "confirm", self.owner)
        remaining = datetime.fromisoformat(active["expires_at"]) - datetime.now(timezone.utc)
        self.assertLess(abs(remaining - timedelta(days=3)), timedelta(seconds=2))
        edited = self.main.edit_plan(draft["id"], self.main.PlanIn(search_days=8), self.owner)
        remaining = datetime.fromisoformat(edited["expires_at"]) - datetime.now(timezone.utc)
        self.assertLess(abs(remaining - timedelta(days=8)), timedelta(seconds=2))

    def test_chat_saves_a_draft_only_and_never_replaces_active_plans(self):
        first = self.chat("Is anyone free to visit an exhibition together this Saturday afternoon?")
        self.assertEqual(first["category"], "plan")
        draft = first["intent_draft"]
        self.assertEqual(draft["status"], "draft")
        self.assertIn("Saturday", draft["time_window"])
        self.assertIsNone(draft["expires_at"])
        self.assertEqual(self.main.one("SELECT COUNT(*) n FROM recommendations")["n"], 0)

        confirmed = self.main.transition_plan(draft["id"], "confirm", self.owner)
        self.assertEqual(confirmed["status"], "active")
        self.assertEqual(confirmed["match_status"], "waiting")
        self.assertIsNotNone(confirmed["expires_at"])
        second = self.chat("想认识一些同样对 AI 感兴趣的人。")
        self.assertEqual(second["category"], "intent")
        other_draft = second["intent_draft"]
        self.assertEqual(other_draft["topic"], "AI")
        self.main.transition_plan(other_draft["id"], "confirm", self.owner)

        for text in ("Today has been ordinary.", "最近比较忙，下周可能有空。", "I don't want to meet anyone right now."):
            self.assertIsNone(self.chat(text)["intent_draft"])
        self.assertEqual({item["id"]: item["status"] for item in self.plans()},
                         {draft["id"]: "active", other_draft["id"]: "active"})
        restored = self.main.list_ai_messages(self.owner)["items"]
        self.assertEqual(next(item for item in restored if item["id"] == first["id"])["intent_draft"]["status"], "active")

    def test_plan_lifecycle_is_scoped_to_owner_and_removes_private_notes_from_matching_text(self):
        draft = self.main.create_plan(self.main.PlanIn(topic="Photography", notes="private street address"), self.owner)
        with self.assertRaises(self.main.HTTPException) as unauthorized:
            self.main.transition_plan(draft["id"], "confirm", self.other)
        self.assertEqual(unauthorized.exception.status_code, 404)
        self.main.edit_plan(draft["id"], self.main.PlanIn(location="Public areas"), self.owner)
        self.main.transition_plan(draft["id"], "confirm", self.owner)
        stored = self.main.get_intent(draft["id"], self.owner)
        self.assertIn("Photography", stored["raw_text"])
        self.assertNotIn("private street address", stored["raw_text"])
        self.assertEqual(self.main.transition_plan(draft["id"], "pause", self.owner)["status"], "paused")
        self.assertEqual(self.main.transition_plan(draft["id"], "resume", self.owner)["status"], "active")
        self.assertEqual(self.main.transition_plan(draft["id"], "complete", self.owner)["status"], "completed")
        with self.assertRaises(self.main.HTTPException) as invalid:
            self.main.transition_plan(draft["id"], "confirm", self.owner)
        self.assertEqual(invalid.exception.status_code, 409)

    def test_confirmed_memory_drives_private_replies_and_suggestions_are_persisted(self):
        suggestion = self.chat("我最近开始学习摄影。")
        self.assertEqual(suggestion["category"], "interest")
        memory = suggestion["memory_suggestion"]
        self.assertEqual(memory["kind"], "interests")
        self.assertEqual(memory["status"], "suggested")
        self.assertIsNone(suggestion["intent_draft"])
        self.assertEqual(self.main.confirmed_match_tags(self.owner["id"]), [])
        self.assertEqual(self.main.list_memories(self.other)["items"], [])
        with self.assertRaises(self.main.HTTPException) as unauthorized:
            self.main.edit_memory(memory["id"], self.main.MemoryPatch(status="confirmed"), self.other)
        self.assertEqual(unauthorized.exception.status_code, 404)

        confirmed = self.main.edit_memory(memory["id"], self.main.MemoryPatch(value="Paper folding", status="confirmed"), self.owner)
        self.assertEqual(confirmed["status"], "confirmed")
        self.assertIn("Paper folding", self.main.confirmed_match_tags(self.owner["id"]))
        self.assertIn("Paper folding", self.chat("What could we talk about?")["content"])
        self.assertNotIn("Paper folding", str(self.main.candidate_context(self.owner["id"])))
        self.assertEqual(self.main.list_memories(self.owner)["items"], [confirmed])

        self.main.delete_memory(memory["id"], self.owner)
        self.assertEqual(self.main.list_memories(self.owner)["items"], [])
        self.assertNotIn("Paper folding", self.chat("What could we talk about?")["content"])
        restored = self.main.list_ai_messages(self.owner)["items"]
        self.assertIsNone(next(item for item in restored if item["id"] == suggestion["id"])["memory_suggestion"])

    def test_legacy_chat_intents_return_to_draft_without_changing_manual_intents(self):
        text = "Just talked privately about fingerstyle guitar"
        self.main.save_ai_message(self.owner["id"], "user", text)
        old = self.main.create_intent(self.main.IntentIn(raw_text=text), self.owner)
        self.main.execute("UPDATE connection_intents SET plan_origin=NULL WHERE id=?", (old["id"],))
        manual = self.main.create_intent(self.main.IntentIn(raw_text="Looking for a coffee group"), self.owner)
        self.main.init_db()
        self.main.init_db()
        status = {item["id"]: item["status"] for item in self.plans()}
        self.assertEqual(status[old["id"]], "draft")
        self.assertEqual(status[manual["id"]], "active")

    def test_chat_retry_returns_the_same_draft_and_context_can_edit_it(self):
        body = self.main.AiChatIn(content="周六想去看展，有没有人一起？", client_request_id="chat-retry-1")
        first = self.main.ai_chat(body, self.owner)["assistant_message"]
        repeated = self.main.ai_chat(body, self.owner)["assistant_message"]
        changed = self.chat("那就改成周日下午吧。")
        self.assertEqual(first["id"], repeated["id"])
        self.assertEqual(changed["intent_draft"]["id"], first["intent_draft"]["id"])
        self.assertEqual(changed["intent_draft"]["time_window"], "周日下午")
        self.assertEqual(len(self.plans()), 1)

    def test_explicit_short_topic_matches_an_opted_in_peer(self):
        self.main.save_introduction_preferences(self.main.IntroductionPreferencesIn(enabled=True, topics=["AI"]), self.other)
        draft = self.chat("想认识一些对AI感兴趣的人。 ")["intent_draft"]
        self.assertEqual(draft["topic"], "AI")
        confirmed = self.main.transition_plan(draft["id"], "confirm", self.owner)
        self.assertEqual(confirmed["match_status"], "candidates")
        items = self.main.generate_recommendations(self.owner, intent_id=draft["id"])["items"]
        self.assertEqual([(item["source_intent_id"], item["candidate_user_id"]) for item in items],
                         [(draft["id"], self.other["id"])])

        self.main.save_introduction_preferences(self.main.IntroductionPreferencesIn(enabled=False), self.other)
        self.assertEqual(self.plans()[0]["match_status"], "waiting")
        self.main.transition_plan(draft["id"], "pause", self.owner)
        self.assertEqual(self.main.one("SELECT status FROM recommendations WHERE id=?", (items[0]["id"],))["status"], "stale")

    def test_feedback_about_a_recommendation_is_a_private_suggestion(self):
        rec = fixtures.PermissionAndConsentTest.add_recommendation(self, self.owner, self.other)
        body = self.main.AiChatIn(content="That wasn't relevant to what I was looking for.", about_recommendation_id=rec["id"])
        message = self.main.ai_chat(body, self.owner)["assistant_message"]
        self.assertEqual(message["category"], "feedback")
        self.assertEqual(message["memory_suggestion"]["kind"], "feedback")
        self.assertEqual(message["memory_suggestion"]["status"], "suggested")
        self.assertIsNone(message["intent_draft"])
        self.assertEqual(self.main.list_memories(self.other)["items"], [])

    def test_hosted_model_is_opt_in_and_only_receives_the_current_turn(self):
        self.chat("My name is Noa Private History Marker.")
        self.main.create_memory(self.main.MemoryIn(kind="interests", value="Confirmed private memory marker"), self.owner)
        model_reply = {
            "reply": "I can help make a draft.",
            "draft": {"topic": "paint miniatures", "time_window": "next Sunday", "location": "Denver"},
        }
        text = "People here who paint miniatures would be fun to meet next Sunday."
        config = {"AI_PROVIDER": "openai-compatible", "AI_BASE_URL": "https://model.invalid/v1", "AI_API_KEY": "test",
                  "AI_TEXT_MODEL": "test", "AI_PROVIDER_NAME": "Example AI"}
        with patch.dict(self.main.os.environ, config), patch.object(self.main, "complete_live_chat", return_value=model_reply) as model:
            self.assertEqual(self.main.get_noa_model_preference(self.owner),
                             {"available": True, "enabled": False, "provider_name": "Example AI"})
            self.assertIsNone(self.chat(text)["intent_draft"])
            self.assertEqual(model.call_count, 0)

            self.main.set_noa_model_preference(self.main.NoaModelPreference(enabled=True), self.owner)
            self.assertFalse(self.main.get_noa_model_preference(self.other)["enabled"])
            response = self.main.ai_chat(self.main.AiChatIn(content=text), self.owner)
            model.assert_called_once()
            self.assertEqual(model.call_args.args[1], [{"role": "user", "content": text}])
            self.assertEqual(response["ai"]["used"], "openai-compatible")
            draft = response["assistant_message"]["intent_draft"]
            self.assertEqual(draft["topic"], "paint miniatures")
            self.assertEqual(draft["status"], "draft")
            self.assertEqual(draft["location"], "")
            self.assertEqual(self.main.one("SELECT COUNT(*) n FROM recommendations")["n"], 0)

            with patch.dict(self.main.os.environ, {"AI_BASE_URL": "https://another-model.invalid/v1"}):
                self.assertFalse(self.main.get_noa_model_preference(self.owner)["enabled"])
                self.chat("Will the new provider see this?")
                self.assertEqual(model.call_count, 1)

            model.return_value = {"reply": "I’ve matched you and sent an invite."}
            fallback = self.main.ai_chat(self.main.AiChatIn(content="Checking again."), self.owner)
            self.assertEqual(fallback["ai"]["used"], "local-fallback")
            self.assertNotIn("sent an invite", fallback["assistant_message"]["content"])

            self.main.set_noa_model_preference(self.main.NoaModelPreference(enabled=False), self.owner)
            self.chat("Checking in again.")
            self.assertEqual(model.call_count, 2)


if __name__ == "__main__":
    unittest.main()
