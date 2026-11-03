import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
os.environ.setdefault("RW_LLM", "rules")
os.environ.setdefault("RW_DB_PATH", ":memory:")
os.environ["TEAMS_WEBHOOK_URL"] = ""
os.environ["GOOGLE_SHEETS_ID"] = ""

import pytest  # noqa: E402

from watcher.config import Settings  # noqa: E402
from watcher.store import Store  # noqa: E402


@pytest.fixture
def store() -> Store:
    return Store(":memory:")


@pytest.fixture
def rules_settings() -> Settings:
    s = Settings()
    s.llm = "rules"
    s.teams_webhook_url = ""
    s.sheets_id = ""
    return s
