import asyncio
import os
import shutil
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from convolytics import app
from convolytics.app import (
    ProjectCreateReq,
    create_project,
    is_same_two_person_conversation,
    merge_conversation_messages,
)


class ConversationMergeTests(unittest.TestCase):
    def test_same_pair_merge_adds_only_missing_messages(self):
        existing = [
            {"user": "Alice", "text": "Hi", "datetime": "2024-01-01 09:00:00"},
            {"user": "Bob", "text": "Hello", "datetime": "2024-01-01 09:00:01"},
        ]
        incoming = [
            {"user": "Alice", "text": "Hi", "datetime": "2024-01-01 09:00:00"},
            {"user": "Bob", "text": "Hello", "datetime": "2024-01-01 09:00:01"},
            {
                "user": "Alice",
                "text": "How are you?",
                "datetime": "2024-01-01 09:00:02",
            },
            {"user": "Bob", "text": "Doing well", "datetime": "2024-01-01 09:00:03"},
        ]

        merged = merge_conversation_messages(existing, incoming)

        self.assertEqual(len(merged), 4)
        self.assertEqual(
            [m["text"] for m in merged], ["Hi", "Hello", "How are you?", "Doing well"]
        )

    def test_pair_match_is_case_and_order_insensitive(self):
        self.assertTrue(
            is_same_two_person_conversation(["Alice", "Bob"], ["bob", "alice"])
        )

    def test_different_pair_fails(self):
        self.assertFalse(
            is_same_two_person_conversation(["Alice", "Bob"], ["Alice", "Charlie"])
        )


class ProjectCreateTests(unittest.TestCase):
    def setUp(self):
        self.original_db_file = app.DB_FILE
        self.temp_dir = tempfile.mkdtemp(prefix="project_test_")
        self.temp_db_path = os.path.join(self.temp_dir, "test.db")
        app.DB_FILE = self.temp_db_path
        app.init_db()

    def tearDown(self):
        app.DB_FILE = self.original_db_file
        if os.path.exists(self.temp_db_path):
            try:
                os.remove(self.temp_db_path)
            except PermissionError:
                pass
        if os.path.exists(self.temp_dir):
            shutil.rmtree(self.temp_dir, ignore_errors=True)

    @patch("convolytics.app.register_custom_model_if_needed")
    @patch(
        "convolytics.app.ensure_provider_validated",
        new_callable=AsyncMock,
        return_value=(True, "healthy"),
    )
    def test_same_conversation_and_models_can_create_multiple_projects(
        self, mock_register_model_if_needed, _mock_validation
    ):
        first_req = ProjectCreateReq(
            name="Project Alpha",
            conversation_id=1,
            llm_provider="openai",
            llm_model="gpt-4o-mini",
            embed_provider="openai",
            embed_model="text-embedding-3-small",
        )
        second_req = ProjectCreateReq(
            name="Project Beta",
            conversation_id=1,
            llm_provider="openai",
            llm_model="gpt-4o-mini",
            embed_provider="openai",
            embed_model="text-embedding-3-small",
        )

        first = asyncio.run(create_project(first_req, app.BackgroundTasks()))
        second = asyncio.run(create_project(second_req, app.BackgroundTasks()))

        self.assertIsInstance(first["project_id"], int)
        self.assertIsInstance(second["project_id"], int)
        self.assertNotEqual(first["project_id"], second["project_id"])


if __name__ == "__main__":
    unittest.main()
