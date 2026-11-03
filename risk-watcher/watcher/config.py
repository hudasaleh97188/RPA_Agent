"""Runtime settings, read from environment variables (and an optional .env file)."""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CONFIG_DIR = Path(os.environ.get("RW_CONFIG_DIR", ROOT / "config"))
SKILLS_DIR = ROOT / "skills"
UI_DIST = ROOT / "ui" / "dist"


def _load_dotenv() -> None:
    """Minimal .env loader (KEY=VALUE lines); real env vars win."""
    for candidate in (ROOT / ".env", ROOT.parent / ".env"):
        if not candidate.is_file():
            continue
        for line in candidate.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, _, value = line.partition("=")
            os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


_load_dotenv()


def _bool(name: str, default: bool) -> bool:
    raw = os.environ.get(name)
    if raw is None or raw == "":
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on"}


def _has_anthropic_credentials() -> bool:
    if os.environ.get("ANTHROPIC_API_KEY") or os.environ.get("ANTHROPIC_AUTH_TOKEN"):
        return True
    if os.environ.get("ANTHROPIC_PROFILE"):
        return True
    return (Path.home() / ".config" / "anthropic").is_dir()


@dataclass
class Settings:
    db_path: Path = field(default_factory=lambda: Path(os.environ.get("RW_DB_PATH", ROOT / "data" / "watcher.db")))
    timezone: str = os.environ.get("RW_TIMEZONE", "Asia/Dubai")
    # LLM: "claude", "rules" (no LLM, deterministic), or "auto" (claude when credentials exist).
    llm: str = os.environ.get("RW_LLM", "auto")
    model: str = os.environ.get("RW_MODEL", "claude-opus-5-5")
    classify_effort: str = os.environ.get("RW_CLASSIFY_EFFORT", "low")
    summary_effort: str = os.environ.get("RW_SUMMARY_EFFORT", "medium")
    claude_fallbacks: bool = _bool("RW_CLAUDE_FALLBACKS", True)
    classify_batch: int = int(os.environ.get("RW_CLASSIFY_BATCH", "12"))
    group_window_days: int = int(os.environ.get("RW_GROUP_WINDOW_DAYS", "14"))
    # Crawl4AI
    headless: bool = _bool("RW_HEADLESS", True)
    browser_no_sandbox: bool = _bool("RW_BROWSER_NO_SANDBOX", False)
    crawl_concurrency: int = int(os.environ.get("RW_CRAWL_CONCURRENCY", "4"))
    enrich_limit: int = int(os.environ.get("RW_ENRICH_LIMIT", "40"))
    respect_robots: bool = _bool("RW_RESPECT_ROBOTS", True)
    user_agent: str = os.environ.get(
        "RW_USER_AGENT", "RiskWatcher/0.1 (food and animal health monitoring; +https://www.adafsa.gov.ae)"
    )
    # Outputs
    teams_webhook_url: str = os.environ.get("TEAMS_WEBHOOK_URL", "")
    dashboard_url: str = os.environ.get("RW_DASHBOARD_URL", "")
    sheets_id: str = os.environ.get("GOOGLE_SHEETS_ID", "")
    sheets_credentials: str = os.environ.get("GOOGLE_SERVICE_ACCOUNT_FILE", "")
    # WOAH inbox (IMAP)
    imap_host: str = os.environ.get("IMAP_HOST", "")
    imap_user: str = os.environ.get("IMAP_USER", "")
    imap_password: str = os.environ.get("IMAP_PASSWORD", "")
    # Server
    port: int = int(os.environ.get("RW_PORT", "8800"))
    schedule: bool = _bool("RW_SCHEDULE", False)
    schedule_time: str = os.environ.get("RW_SCHEDULE_TIME", "06:00")
    working_days: str = os.environ.get("RW_WORKING_DAYS", "0,1,2,3,4")  # Mon–Fri (UAE week)

    @property
    def use_claude(self) -> bool:
        if self.llm == "claude":
            return True
        if self.llm == "rules":
            return False
        return _has_anthropic_credentials()

    @property
    def working_day_set(self) -> set[int]:
        return {int(d) for d in self.working_days.split(",") if d.strip()}


settings = Settings()
