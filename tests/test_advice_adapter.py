"""Offline checks for the optional SDK adapter. Uses only the standard library."""
import importlib.util
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import Mock

path = Path(__file__).resolve().parents[1] / "adapters" / "hermes_advice.py"
spec = importlib.util.spec_from_file_location("advice_adapter", path)
adapter = importlib.util.module_from_spec(spec)
spec.loader.exec_module(adapter)


def fixture(**result):
    return SimpleNamespace(enabled_toolsets=[], tools=[], valid_tool_names=set(),
                           run_conversation=Mock(return_value=result))


class AdviceTests(unittest.TestCase):
    def test_complete_answer(self):
        agent = fixture(final_response="  done  ", completed=True)
        self.assertEqual(adapter.consult(agent, "question"), "done")
        agent.run_conversation.assert_called_once_with(user_message="question", conversation_history=[])

    def test_existing_tools_block_calls(self):
        agent = fixture(final_response="unexpected")
        agent.valid_tool_names.add("synthetic")
        with self.assertRaisesRegex(RuntimeError, "ZERO_TOOLS"):
            adapter.consult(agent, "question")
        agent.run_conversation.assert_not_called()

    def test_late_tools_block_receipt(self):
        agent = fixture()

        def refresh(**kwargs):
            agent.tools.append("synthetic")
            return {"final_response": "unexpected"}

        agent.run_conversation.side_effect = refresh
        with self.assertRaisesRegex(RuntimeError, "ZERO_TOOLS"):
            adapter.consult(agent, "question")
        agent.run_conversation.assert_called_once()

    def test_partial_text_cannot_become_an_answer(self):
        for flag in ({"partial": True}, {"failed": True}, {"completed": False},
                     {"interrupted": True}, {"error": "synthetic"}):
            with self.subTest(flag=flag), self.assertRaisesRegex(RuntimeError, "NO_VERIFIED_RESPONSE"):
                adapter.consult(fixture(final_response="partial", **flag), "question")

    def test_explicit_source_must_be_absolute(self):
        with self.assertRaisesRegex(RuntimeError, "SOURCE_UNAVAILABLE"):
            adapter.resolve_runtime_root("relative")
