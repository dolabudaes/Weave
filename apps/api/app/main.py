from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
from email.message import EmailMessage
import json
import logging
import os
import re
import secrets
import smtplib
import sqlite3
import ssl
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from collections import OrderedDict
from contextlib import asynccontextmanager, closing, suppress
from datetime import datetime, timedelta, timezone
from io import BytesIO
from itertools import islice
from pathlib import Path
from threading import Lock
from typing import Annotated, Any, Literal, Optional
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import BackgroundTasks, Depends, FastAPI, File, Form, Header, HTTPException, Query, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, PlainTextResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

if __package__:
    from . import activities, activity_ranking, demo_profiles, demo_research, notifications
else:
    from apps.api.app import activities, activity_ranking, demo_profiles, demo_research, notifications

ROOT = Path(__file__).resolve().parents[2]
PROJECT_ROOT = Path(__file__).resolve().parents[3]


def load_project_env() -> None:
    path = PROJECT_ROOT / ".env"
    if not path.exists():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#") or "=" not in stripped:
            continue
        key, _, value = stripped.partition("=")
        key = key.strip()
        value = value.strip().strip("\"'")
        if key and key not in os.environ:
            os.environ[key] = value


if os.getenv("APP_ENV") != "production":
    load_project_env()

PRODUCTION = os.getenv("APP_ENV") == "production"
SUPPORT_EMAIL = os.getenv("SUPPORT_EMAIL", "").strip()
DATA_DIR = Path(os.getenv("WEAVE_DATA_DIR", ROOT / "data"))
UPLOAD_DIR = DATA_DIR / "uploads"
MEDIA_DIR = DATA_DIR / "media"
DB_PATH = Path(os.getenv("SQLITE_PATH", DATA_DIR / "weave.db"))
DELETION_DB_PATH = Path(os.environ["WEAVE_DELETION_DB_PATH"]) if os.getenv("WEAVE_DELETION_DB_PATH") else None
SECRET = os.getenv("JWT_SECRET") or ("" if PRODUCTION else secrets.token_hex(32))
ACCESS_TTL = 60 * 60
REFRESH_TTL = 60 * 60 * 24 * 14
SMTP_HOST = os.getenv("SMTP_HOST", "").strip()
SMTP_MODE = os.getenv("SMTP_MODE", "starttls")
SMTP_FROM = os.getenv("SMTP_FROM", SUPPORT_EMAIL).strip()
SMTP_USER = os.getenv("SMTP_USER", "")
SMTP_PASSWORD = os.getenv("SMTP_PASSWORD", "")
REQUIRE_EMAIL_VERIFICATION = PRODUCTION or bool(SMTP_HOST)
EMAIL_CODE_TTL = 15 * 60
EMAIL_RESEND_DELAY = 60
EMAIL_MAX_ATTEMPTS = 5
PENDING_SIGNUP_TTL = timedelta(days=1)
MAX_PHOTO_BYTES = 8 * 1024 * 1024
logger = logging.getLogger("uvicorn.error")

DATA_DIR.mkdir(parents=True, exist_ok=True)
UPLOAD_DIR.mkdir(parents=True, exist_ok=True)

@asynccontextmanager
async def lifespan(_: FastAPI):
    startup()
    scanner = asyncio.create_task(match_scan_loop())
    try:
        yield
    finally:
        scanner.cancel()
        with suppress(asyncio.CancelledError):
            await scanner


app = FastAPI(
    title="Weave API", version="1.0.0", lifespan=lifespan,
    docs_url=None if PRODUCTION else "/docs",
    redoc_url=None if PRODUCTION else "/redoc",
    openapi_url=None if PRODUCTION else "/openapi.json",
)
app.add_middleware(
    CORSMiddleware,
    allow_origins=os.getenv("CORS_ORIGINS", "").split() if PRODUCTION else [
        "http://localhost:3000",
        "http://localhost:3001",
        "http://localhost:3002",
        "http://localhost:8081",
        "http://localhost:8082",
        "http://localhost:8091",
        "http://localhost:8096",
        "http://127.0.0.1:3000",
        "http://127.0.0.1:3001",
        "http://127.0.0.1:3002",
        "http://127.0.0.1:8081",
        "http://127.0.0.1:8082",
        "http://127.0.0.1:8091",
        "http://127.0.0.1:8096",
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
if not PRODUCTION:
    app.mount("/uploads", StaticFiles(directory=str(UPLOAD_DIR)), name="uploads")

AUTH_RATE_LIMITS = {
    "/auth/login": 25, "/auth/register": 10, "/auth/email/request": 15,
    "/auth/forgot-password": 8, "/auth/reset-password": 15, "/people/search": 120, "/posts/photo": 20,
}
auth_attempts: OrderedDict[tuple[str, str], tuple[float, int]] = OrderedDict()
auth_attempts_lock = Lock()


def limit_auth(request: Request) -> None:
    if not PRODUCTION or not request.client:
        return
    path = request.url.path.rstrip("/")
    key = (request.client.host, path)
    now = time.monotonic()
    with auth_attempts_lock:
        while auth_attempts:
            oldest = next(iter(auth_attempts))
            if auth_attempts[oldest][0] > now and len(auth_attempts) < 10000:
                break
            auth_attempts.popitem(last=False)
        reset_at, count = auth_attempts.get(key, (now + 120, 0))
        if count >= AUTH_RATE_LIMITS[path]:
            raise HTTPException(429, "Too many attempts. Try again in a few minutes.", headers={"Retry-After": "120"})
        auth_attempts[key] = (reset_at, count + 1)


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def db() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH, timeout=5.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def enable_storage_journal() -> None:
    with closing(db()) as conn:
        mode = conn.execute("PRAGMA journal_mode=WAL").fetchone()[0]
    if mode != "wal":
        raise RuntimeError("Weave data storage must support SQLite WAL")


def execute(sql: str, params: tuple[Any, ...] = ()) -> sqlite3.Cursor:
    with db() as conn:
        cur = conn.execute(sql, params)
        conn.commit()
        return cur


def query(sql: str, params: tuple[Any, ...] = ()) -> list[dict[str, Any]]:
    with db() as conn:
        rows = conn.execute(sql, params).fetchall()
        return [dict(row) for row in rows]


def one(sql: str, params: tuple[Any, ...] = ()) -> Optional[dict[str, Any]]:
    rows = query(sql, params)
    return rows[0] if rows else None


def encode_json(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False)


def decode_json(value: Optional[str], default: Any) -> Any:
    if not value:
        return default
    try:
        return json.loads(value)
    except json.JSONDecodeError:
        return default


def hash_password(password: str) -> str:
    salt = secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt.encode(), 120_000).hex()
    return f"pbkdf2_sha256${salt}${digest}"


def verify_password(password: str, password_hash: str) -> bool:
    try:
        _, salt, digest = password_hash.split("$", 2)
    except ValueError:
        return False
    check = hashlib.pbkdf2_hmac("sha256", password.encode(), salt.encode(), 120_000).hex()
    return hmac.compare_digest(check, digest)


def sign_token(user_id: int, role: str, ttl: int, token_type: str, session_version: int = 0) -> str:
    payload = {"sub": user_id, "role": role, "type": token_type, "exp": int(time.time()) + ttl, "version": session_version}
    body = base64.urlsafe_b64encode(json.dumps(payload).encode()).decode().rstrip("=")
    sig = hmac.new(SECRET.encode(), body.encode(), hashlib.sha256).hexdigest()
    return f"{body}.{sig}"


def parse_token(token: str, expected_type: str = "access") -> dict[str, Any]:
    try:
        body, sig = token.split(".", 1)
    except ValueError:
        raise HTTPException(status_code=401, detail="Invalid token format")
    expected = hmac.new(SECRET.encode(), body.encode(), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(expected, sig):
        raise HTTPException(status_code=401, detail="Invalid token signature")
    payload = json.loads(base64.urlsafe_b64decode(body + "=" * (-len(body) % 4)))
    if payload.get("type") != expected_type or payload.get("exp", 0) < int(time.time()):
        raise HTTPException(status_code=401, detail="Token expired")
    return payload


def demo_profiles_enabled() -> bool:
    return demo_profiles.enabled(PRODUCTION)


def development_identity_disabled(user: dict[str, Any]) -> bool:
    email = user["email"]
    return demo_profiles.is_retired_email(email) or (
        demo_profiles.is_fixture_email(email) and (not demo_profiles_enabled() or not user["is_test_account"])
    )


@app.get(f"{demo_profiles.AVATAR_ROUTE}/{{filename}}", include_in_schema=False)
def demo_avatar(filename: str):
    path = demo_profiles.avatar_path(filename) if demo_profiles_enabled() else None
    if not path:
        raise HTTPException(404, "Avatar not found")
    return FileResponse(path, media_type="image/webp", headers={"X-Content-Type-Options": "nosniff"})


def current_user(authorization: Optional[str] = Header(default=None)) -> dict[str, Any]:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Please sign in first")
    payload = parse_token(authorization.removeprefix("Bearer ").strip())
    user = one("SELECT * FROM users WHERE id = ?", (payload["sub"],))
    if not user or user["status"] != "active" or development_identity_disabled(user):
        raise HTTPException(status_code=403, detail="Account is unavailable")
    if payload.get("version", 0) != user["session_version"]:
        raise HTTPException(401, "Please sign in again")
    return user


def community_user(user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    require_verified_email(user)
    if PRODUCTION:
        profile = one("SELECT terms_accepted_at, age_confirmed FROM user_profiles WHERE user_id=?", (user["id"],))
        if not profile or not profile["age_confirmed"] or not profile["terms_accepted_at"]:
            raise HTTPException(403, "Complete onboarding first")
    return user


def admin_user(user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    require_verified_email(user)
    if user["role"] != "admin":
        raise HTTPException(status_code=403, detail="Admin access required")
    return user


class RegisterIn(BaseModel):
    email: str = Field(max_length=254)
    username: str = Field(pattern=r"^[a-zA-Z0-9_]{2,32}$")
    password: str = Field(min_length=8, max_length=128)


class LoginIn(BaseModel):
    email: str = Field(max_length=254)
    password: str = Field(max_length=128)


class OnboardingIn(BaseModel):
    age_confirmed: bool
    terms_accepted: bool
    discoverable: bool = False
    city: Optional[str] = Field(default=None, max_length=60)
    interests: Optional[list[str]] = Field(default=None, max_length=8)
    time_preference: Optional[activity_ranking.TimePreference] = None
    time_zone: Optional[str] = Field(default=None, max_length=64)


class VerifyEmailIn(BaseModel):
    code: str = Field(pattern=r"^[0-9]{6}$")


class ResetPasswordIn(VerifyEmailIn):
    email: str = Field(max_length=254)
    password: str = Field(min_length=8, max_length=128)


class PhotoReviewIn(BaseModel):
    approved: bool


class ProfileIn(BaseModel):
    display_name: str = Field(min_length=1, max_length=80)
    city: str = Field(max_length=80)
    bio: str = Field(default="", max_length=500)
    avatar_url: str = ""
    age_confirmed: bool = True
    accepts_local: bool = True
    accepts_online: bool = True


class VisibilityIn(BaseModel):
    accepts_online: bool = True
    show_name: bool = True
    show_city: bool = True
    show_intent: bool = True
    show_signals: bool = True
    share_posts: bool = True
    discoverable: Optional[bool] = None
    share_activity_history: Optional[bool] = None


class PostIn(BaseModel):
    text: str = Field(default="", max_length=2000)
    image_url: str = ""
    original_url: str = ""
    posted_at: str = ""
    city: str = ""
    is_used_for_profile: bool = True
    visibility: str = "profile_only"
    activity_id: Optional[int] = Field(default=None, gt=0)


class PostEditIn(BaseModel):
    text: str = Field(max_length=2000)
    visibility: Literal["profile_only", "public_tags"]


class SignalPatch(BaseModel):
    label: Optional[str] = Field(default=None, min_length=1, max_length=80)
    confirmation_status: Optional[str] = None


class IntentIn(BaseModel):
    raw_text: str = Field(min_length=1, max_length=2000)
    local_or_online: str = "both"
    max_introductions_per_week: int = 3
    expires_in_days: int = 14


class PlanIn(BaseModel):
    title: Optional[str] = Field(default=None, max_length=100)
    topic: Optional[str] = Field(default=None, max_length=100)
    time_window: Optional[str] = Field(default=None, max_length=100)
    location: Optional[str] = Field(default=None, max_length=120)
    preferences: Optional[str] = Field(default=None, max_length=240)
    notes: Optional[str] = Field(default=None, max_length=500)
    search_days: Optional[int] = Field(default=None, ge=1, le=30)


PlanAction = Literal["confirm", "pause", "resume", "cancel", "complete"]
MemoryKind = Literal["identity", "interests", "preferences", "availability", "current_plans", "social_history", "feedback"]
MemoryStatus = Literal["suggested", "confirmed"]


class MemoryIn(BaseModel):
    kind: MemoryKind
    value: str = Field(min_length=1, max_length=500)
    status: MemoryStatus = "confirmed"


class MemoryPatch(BaseModel):
    kind: Optional[MemoryKind] = None
    value: Optional[str] = Field(default=None, min_length=1, max_length=500)
    status: Optional[MemoryStatus] = None


class NoaModelPreference(BaseModel):
    enabled: bool


class DecisionIn(BaseModel):
    decision: str
    reason: str = ""


class PrivacyIn(BaseModel):
    allowed_fields: list[str] = Field(max_length=5)
    revision: Optional[str] = None


class MessageIn(BaseModel):
    content: str = Field(min_length=1, max_length=2000)
    origin: Literal["user", "noa_suggestion"] = "user"


class FeedbackIn(BaseModel):
    outcome: str
    accurate_factors: list[str] = []
    improvement_factors: list[str] = []
    comment: str = ""


class ReportIn(BaseModel):
    category: str = Field(min_length=1, max_length=50)
    description: str = Field(default="", max_length=1000)
    connection_id: Optional[int] = None
    post_id: Optional[int] = None
    message_id: Optional[int] = None


class AiChatIn(BaseModel):
    content: str = Field(min_length=1, max_length=2000)
    about_recommendation_id: Optional[int] = None
    client_request_id: Optional[str] = Field(default=None, min_length=8, max_length=100)
    time_zone: Optional[str] = Field(default=None, max_length=100)


def init_noa_experience(conn: sqlite3.Connection) -> None:
    conn.execute("""CREATE TABLE IF NOT EXISTS noa_memories (
        id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        kind TEXT NOT NULL, value TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('suggested','confirmed')),
        source TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    )""")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_noa_memories_owner ON noa_memories(user_id, status, updated_at)")
    conn.execute("""CREATE TABLE IF NOT EXISTS noa_model_preferences (
        user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        enabled INTEGER NOT NULL CHECK(enabled IN (0,1)), provider_scope TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL
    )""")
    if "provider_scope" not in {row["name"] for row in conn.execute("PRAGMA table_info(noa_model_preferences)")}:
        conn.execute("ALTER TABLE noa_model_preferences ADD COLUMN provider_scope TEXT NOT NULL DEFAULT ''")
    columns = {row["name"] for row in conn.execute("PRAGMA table_info(connection_intents)")}
    for name in ("title", "topic", "time_window", "location", "preferences", "notes", "origin"):
        if f"plan_{name}" not in columns:
            conn.execute(f"ALTER TABLE connection_intents ADD COLUMN plan_{name} TEXT")
    if "plan_search_days" not in columns:
        conn.execute("ALTER TABLE connection_intents ADD COLUMN plan_search_days INTEGER NOT NULL DEFAULT 14")
    columns = {row["name"] for row in conn.execute("PRAGMA table_info(ai_messages)")}
    additions = {
        "category": "TEXT NOT NULL DEFAULT 'conversation'",
        "intent_draft_id": "INTEGER REFERENCES connection_intents(id) ON DELETE SET NULL",
        "memory_suggestion_id": "INTEGER REFERENCES noa_memories(id) ON DELETE SET NULL",
        "reply_to_id": "INTEGER",
        "client_request_id": "TEXT",
        "used_provider": "TEXT",
        "activity_payload": "TEXT",
    }
    for name, column_type in additions.items():
        if name not in columns:
            conn.execute(f"ALTER TABLE ai_messages ADD COLUMN {name} {column_type}")
    conn.execute("""CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_user_request ON ai_messages(user_id,client_request_id)
        WHERE client_request_id IS NOT NULL""")
    conn.execute("""CREATE INDEX IF NOT EXISTS idx_ai_replies ON ai_messages(reply_to_id) WHERE reply_to_id IS NOT NULL""")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_ai_user_messages ON ai_messages(user_id, id)")
    # Old Noa inserted the exact chat message into a matching row immediately after saving it.
    conn.execute("""UPDATE connection_intents AS plan
        SET status=CASE WHEN status IN ('active','paused') THEN 'draft' ELSE status END,
            plan_origin='legacy_chat', plan_title='Review earlier plan', plan_topic='',
            plan_notes=substr(raw_text,1,500), expires_at=NULL, active_from=NULL, raw_text='',
            structured_summary='', target_topics='[]', target_context='', embedding='[]'
        WHERE plan_origin IS NULL AND raw_text=target_context AND EXISTS (
            SELECT 1 FROM ai_messages AS message WHERE message.user_id=plan.user_id
            AND message.role='user' AND message.about_recommendation_id IS NULL AND message.content=plan.raw_text
            AND (julianday(plan.created_at)-julianday(message.created_at))*86400 BETWEEN 0 AND 120
        )""")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_connection_intents_owner ON connection_intents(user_id, status, expires_at)")


def init_db() -> None:
    ddl = [
        """CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL,
            username TEXT UNIQUE NOT NULL, role TEXT NOT NULL DEFAULT 'user', status TEXT NOT NULL DEFAULT 'active',
            is_test_account INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, last_login_at TEXT
        )""",
        """CREATE TABLE IF NOT EXISTS user_profiles (
            user_id INTEGER PRIMARY KEY, display_name TEXT, avatar_url TEXT, city TEXT, bio TEXT,
            age_confirmed INTEGER, accepts_local INTEGER, accepts_online INTEGER, onboarding_completed INTEGER DEFAULT 0,
            open_status TEXT DEFAULT 'open', open_until TEXT, created_at TEXT, updated_at TEXT,
            FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
        )""",
        """CREATE TABLE IF NOT EXISTS social_posts (
            id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, text TEXT, image_url TEXT, original_url TEXT,
            posted_at TEXT, city TEXT, is_used_for_profile INTEGER, visibility TEXT, status TEXT DEFAULT 'active', created_at TEXT,
            FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
        )""",
        """CREATE TABLE IF NOT EXISTS profile_signals (
            id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, signal_type TEXT, label TEXT, normalized_label TEXT,
            confidence REAL, confirmation_status TEXT, source_type TEXT, source_post_ids TEXT, evidence_summary TEXT,
            expires_at TEXT, created_at TEXT, updated_at TEXT,
            FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
        )""",
        """CREATE TABLE IF NOT EXISTS connection_intents (
            id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, raw_text TEXT, structured_summary TEXT,
            target_topics TEXT, target_context TEXT, local_or_online TEXT, max_introductions_per_week INTEGER,
            active_from TEXT, expires_at TEXT, status TEXT, embedding TEXT, created_at TEXT, updated_at TEXT,
            FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
        )""",
        """CREATE TABLE IF NOT EXISTS recommendations (
            id INTEGER PRIMARY KEY AUTOINCREMENT, source_user_id INTEGER, candidate_user_id INTEGER, source_intent_id INTEGER,
            directional_score_source_to_candidate REAL, directional_score_candidate_to_source REAL, reciprocal_score REAL,
            reason_for_source TEXT, reason_for_candidate TEXT, why_now TEXT, mismatch_note TEXT, evidence_json TEXT,
            status TEXT, created_at TEXT, expires_at TEXT
        )""",
        """CREATE TABLE IF NOT EXISTS recommendation_decisions (
            id INTEGER PRIMARY KEY AUTOINCREMENT, recommendation_id INTEGER, user_id INTEGER, decision TEXT, reason TEXT, created_at TEXT
        )""",
        """CREATE TABLE IF NOT EXISTS connections (
            id INTEGER PRIMARY KEY AUTOINCREMENT, user_a_id INTEGER, user_b_id INTEGER, recommendation_id INTEGER, status TEXT,
            privacy_a_confirmed INTEGER DEFAULT 0, privacy_b_confirmed INTEGER DEFAULT 0, privacy_a TEXT, privacy_b TEXT,
            created_at TEXT, closed_at TEXT
        )""",
        """CREATE TABLE IF NOT EXISTS messages (
            id INTEGER PRIMARY KEY AUTOINCREMENT, connection_id INTEGER, sender_type TEXT, sender_user_id INTEGER,
            content TEXT, created_at TEXT, read_at TEXT, status TEXT
        )""",
        """CREATE TABLE IF NOT EXISTS connection_feedback (
            id INTEGER PRIMARY KEY AUTOINCREMENT, connection_id INTEGER, user_id INTEGER, outcome TEXT,
            accurate_factors TEXT, improvement_factors TEXT, comment TEXT, created_at TEXT
        )""",
        """CREATE TABLE IF NOT EXISTS blocks (blocker_user_id INTEGER, blocked_user_id INTEGER, created_at TEXT, PRIMARY KEY(blocker_user_id, blocked_user_id))""",
        """CREATE TABLE IF NOT EXISTS reports (
            id INTEGER PRIMARY KEY AUTOINCREMENT, reporter_user_id INTEGER, reported_user_id INTEGER, connection_id INTEGER,
            category TEXT, description TEXT, status TEXT, created_at TEXT, resolved_at TEXT, admin_note TEXT
        )""",
        """CREATE TABLE IF NOT EXISTS notifications (
            id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, type TEXT, payload TEXT, read_at TEXT, created_at TEXT
        )""",
        """CREATE TABLE IF NOT EXISTS audit_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT, actor_type TEXT, actor_id INTEGER, action TEXT, target_type TEXT, target_id INTEGER,
            metadata TEXT, created_at TEXT
        )""",
        """CREATE TABLE IF NOT EXISTS ai_messages (
            id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL,
            recommendation_ids TEXT, about_recommendation_id INTEGER, created_at TEXT,
            FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
        )""",
        """CREATE TABLE IF NOT EXISTS email_verification_codes (
            user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
            code_hash TEXT NOT NULL, sent_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, attempts INTEGER NOT NULL
        )""",
        """CREATE TABLE IF NOT EXISTS password_reset_codes (
            user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
            code_hash TEXT NOT NULL, sent_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, attempts INTEGER NOT NULL
        )""",
    ]
    with db() as conn:
        for sql in ddl:
            conn.execute(sql)
        init_noa_experience(conn)
        init_social_experience(conn)
        columns = {row["name"] for row in conn.execute("PRAGMA table_info(user_profiles)")}
        for name, column_type in (
            ("show_name", "INTEGER NOT NULL DEFAULT 1"),
            ("show_city", "INTEGER NOT NULL DEFAULT 1"),
            ("show_intent", "INTEGER NOT NULL DEFAULT 1"),
            ("show_signals", "INTEGER NOT NULL DEFAULT 1"),
            ("share_posts", "INTEGER NOT NULL DEFAULT 1"),
            ("share_activity_history", "INTEGER NOT NULL DEFAULT 0"),
            ("terms_accepted_at", "TEXT"),
            ("discoverable", "INTEGER NOT NULL DEFAULT 0"),
        ):
            if name not in columns:
                conn.execute(f"ALTER TABLE user_profiles ADD COLUMN {name} {column_type}")
        report_columns = {row["name"] for row in conn.execute("PRAGMA table_info(reports)")}
        for name, column_type in (
            ("post_id", "INTEGER"), ("message_id", "INTEGER"),
            ("activity_id", "INTEGER REFERENCES activities(id) ON DELETE CASCADE"),
            ("activity_message_id", "INTEGER REFERENCES activity_messages(id) ON DELETE CASCADE"),
        ):
            if name not in report_columns:
                conn.execute(f"ALTER TABLE reports ADD COLUMN {name} {column_type}")
        conn.execute("""CREATE INDEX IF NOT EXISTS reports_activity_targets
                    ON reports(reporter_user_id,activity_id,activity_message_id,status) WHERE activity_id IS NOT NULL""")
        user_columns = {row["name"] for row in conn.execute("PRAGMA table_info(users)")}
        if "email_verified_at" not in user_columns:
            conn.execute("ALTER TABLE users ADD COLUMN email_verified_at TEXT")
        if "session_version" not in user_columns:
            conn.execute("ALTER TABLE users ADD COLUMN session_version INTEGER NOT NULL DEFAULT 0")
        post_columns = {row["name"] for row in conn.execute("PRAGMA table_info(social_posts)")}
        if "image_review" not in post_columns:
            conn.execute("ALTER TABLE social_posts ADD COLUMN image_review TEXT")
        if "image_files" not in post_columns:
            conn.execute("ALTER TABLE social_posts ADD COLUMN image_files TEXT")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_posts_owner_status_id ON social_posts(user_id,status,id)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_posts_photo_review ON social_posts(image_review, status, id)")
        activities.init_schema(conn)
        activity_ranking.init_schema(conn)
        if "activity_id" not in post_columns:
            conn.execute("ALTER TABLE social_posts ADD COLUMN activity_id INTEGER REFERENCES activities(id) ON DELETE SET NULL")
        notifications.init_schema(conn)
        demo_research.init_schema(conn)
        conn.commit()


def startup() -> None:
    if PRODUCTION:
        if len(SECRET) < 32:
            raise RuntimeError("Production requires a unique JWT_SECRET of at least 32 characters")
        if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", SUPPORT_EMAIL):
            raise RuntimeError("Production requires a valid SUPPORT_EMAIL")
        model = ai_runtime()
        if model["provider"] not in {"local-dev-rule-analyzer", "openai-compatible"}:
            raise RuntimeError("Configure a supported Noa provider")
        if model["provider"] == "openai-compatible" and not model["live"]:
            raise RuntimeError("Hosted Noa requires an HTTPS API base URL, API key, model, and AI_PROVIDER_NAME")
        if not SMTP_HOST or not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", SMTP_FROM) or SMTP_MODE not in {"starttls", "ssl"}:
            raise RuntimeError("Production requires SMTP_HOST, a valid SMTP_FROM, and encrypted SMTP")
        if bool(SMTP_USER) != bool(SMTP_PASSWORD):
            raise RuntimeError("Configure SMTP_USER and SMTP_PASSWORD together")
    MEDIA_DIR.mkdir(parents=True, exist_ok=True)
    enable_storage_journal()
    init_db()
    init_deletion_log()
    replay_deletions()
    seed_dev_data()
    execute(
        "UPDATE ai_messages SET content=? WHERE role='assistant' AND content LIKE 'I''m Wei.%'",
        ("I'm Noa. Tell me who you want to meet. One sharp detail is enough.",),
    )


@app.get("/healthz")
def health() -> dict[str, str]:
    try:
        with closing(db()) as conn:
            conn.execute("SELECT 1 FROM users LIMIT 1").fetchone()
            conn.execute("SELECT 1 FROM activities LIMIT 1").fetchone()
            conn.execute("SELECT 1 FROM notifications LIMIT 1").fetchone()
    except sqlite3.Error as error:
        logger.error("Weave database readiness failed (%s)", type(error).__name__)
        raise HTTPException(503, "Weave storage is temporarily unavailable") from None
    return {"status": "ok"}


@app.get("/privacy", response_class=PlainTextResponse)
def privacy_notice() -> str:
    return published_policy("privacy.md")


@app.get("/terms", response_class=PlainTextResponse)
def community_terms() -> str:
    return published_policy("terms.md")


@app.get("/support", response_class=PlainTextResponse)
def support_notice() -> str:
    if SUPPORT_EMAIL:
        return f"Weave Support\n\nEmail {SUPPORT_EMAIL} for help with your account or to report a concern.\n"
    return "Weave Support\n\nConfigure SUPPORT_EMAIL for this instance.\n"


def published_policy(filename: str) -> str:
    return (PROJECT_ROOT / "docs" / filename).read_text(encoding="utf-8").replace(
        "{{SUPPORT_EMAIL}}", SUPPORT_EMAIL or "See /support on your Weave server",
    )


OBJECTIONABLE_TEXT = re.compile(
    r"\b(?:kill|rape|doxx?)\s+(?:you|yourself|them)\b"
    r"|\b(?:child\s+porn|nazi\s+scum|go\s+die|send\s+nudes)\b"
    r"|杀了你|弄死你|去死吧|发裸照|儿童色情",
    re.IGNORECASE,
)


def moderate_text(*parts: str) -> None:
    normalized = unicodedata.normalize("NFKC", " ".join(parts))
    if OBJECTIONABLE_TEXT.search(normalized):
        raise HTTPException(422, "This text cannot be shared under the Weave Community Rules.")


def audit(actor_type: str, actor_id: int, action: str, target_type: str, target_id: int, metadata: Any = None) -> None:
    execute(
        "INSERT INTO audit_logs(actor_type, actor_id, action, target_type, target_id, metadata, created_at) VALUES(?,?,?,?,?,?,?)",
        (actor_type, actor_id, action, target_type, target_id, encode_json(metadata or {}), now_iso()),
    )


def make_auth(user: dict[str, Any]) -> dict[str, Any]:
    return {
        "access_token": sign_token(user["id"], user["role"], ACCESS_TTL, "access", user["session_version"]),
        "refresh_token": sign_token(user["id"], user["role"], REFRESH_TTL, "refresh", user["session_version"]),
        "token_type": "bearer",
        "user": public_user(user),
    }


def public_user(user: dict[str, Any]) -> dict[str, Any]:
    profile = one(f"""SELECT p.*, {demo_profiles.PROFILE_NAME_SQL} AS presented_name
        FROM user_profiles p JOIN users u ON u.id=p.user_id WHERE p.user_id=?""", (user["id"],)) or {}
    if profile:
        profile["display_name"] = profile.pop("presented_name")
    email_verified = bool(user.get("email_verified_at")) or not REQUIRE_EMAIL_VERIFICATION
    if not email_verified or (PRODUCTION and profile and (not profile.get("terms_accepted_at") or not profile.get("age_confirmed"))):
        profile["onboarding_completed"] = 0
    example = (demo_profiles_enabled() and user["role"] == "user" and bool(user["is_test_account"])
               and demo_profiles.is_fixture_email(user["email"]))
    return {
        "id": user["id"],
        "email": user["email"],
        "email_verified": email_verified,
        "username": user["username"],
        "role": user["role"],
        "status": user["status"],
        "is_test_account": bool(user["is_test_account"]),
        "is_demo": example,
        "research_preview": example and has_research_preview(user["id"]),
        "profile": profile,
    }


@app.post("/auth/register", dependencies=[Depends(limit_auth)])
def register(body: RegisterIn) -> dict[str, Any]:
    email = body.email.strip().lower()
    if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email):
        raise HTTPException(422, "Enter a valid email address")
    if demo_profiles.is_fixture_email(email) or demo_profiles.is_retired_email(email):
        raise HTTPException(422, "Enter an email address you can verify")
    moderate_text(body.username)
    now = datetime.now(timezone.utc)
    ts = now.isoformat()
    password_hash = hash_password(body.password)
    try:
        with db() as conn:
            conn.execute("BEGIN IMMEDIATE")
            matches = conn.execute(
                """SELECT u.id,u.email_verified_at,u.created_at,u.status,u.role,u.is_test_account,p.onboarding_completed
                FROM users u LEFT JOIN user_profiles p ON p.user_id=u.id
                WHERE u.email=? COLLATE NOCASE OR u.username=? COLLATE NOCASE""",
                (email, body.username),
            ).fetchall()
            deadline = (now - PENDING_SIGNUP_TTL).isoformat()
            for existing in matches:
                expired_draft = (
                    REQUIRE_EMAIL_VERIFICATION and not existing["email_verified_at"] and existing["created_at"] <= deadline
                    and existing["status"] == "active" and existing["role"] == "user" and not existing["is_test_account"]
                    and existing["onboarding_completed"] == 0
                )
                if not expired_draft:
                    raise HTTPException(409, "That email or username is already registered")
                conn.execute("DELETE FROM audit_logs WHERE actor_type='user' AND actor_id=?", (existing["id"],))
                conn.execute("DELETE FROM users WHERE id=?", (existing["id"],))
            user_id = conn.execute(
                "INSERT INTO users(email,password_hash,username,created_at,updated_at) VALUES(?,?,?,?,?)",
                (email, password_hash, body.username, ts, ts),
            ).lastrowid
            conn.execute(
                """INSERT INTO user_profiles(user_id,display_name,city,bio,age_confirmed,accepts_local,accepts_online,
                onboarding_completed,show_city,show_intent,show_signals,share_posts,created_at,updated_at)
                VALUES(?,?,'','',0,0,1,0,0,0,0,0,?,?)""",
                (user_id, body.username, ts, ts),
            )
    except sqlite3.IntegrityError:
        raise HTTPException(409, "That email or username is already registered")
    user = one("SELECT * FROM users WHERE id = ?", (user_id,))
    audit("user", user_id, "register", "user", user_id)
    return make_auth(user)


@app.post("/auth/login", dependencies=[Depends(limit_auth)])
def login(body: LoginIn) -> dict[str, Any]:
    identifier = body.email.strip()
    field = "email" if "@" in identifier else "username"
    user = one(f"SELECT * FROM users WHERE {field} = ? COLLATE NOCASE ORDER BY {field}=? DESC LIMIT 1", (identifier, identifier))
    if (not user or user["status"] != "active" or development_identity_disabled(user)
            or not verify_password(body.password, user["password_hash"])):
        raise HTTPException(401, "Email or password is incorrect")
    execute("UPDATE users SET last_login_at = ?, updated_at = ? WHERE id = ?", (now_iso(), now_iso(), user["id"]))
    return make_auth(user)


@app.post("/auth/refresh")
def refresh(refresh_token: str = Form(...)) -> dict[str, Any]:
    payload = parse_token(refresh_token, "refresh")
    user = one("SELECT * FROM users WHERE id = ?", (payload["sub"],))
    if (not user or user["status"] != "active" or development_identity_disabled(user)
            or payload.get("version", 0) != user["session_version"]):
        raise HTTPException(401, "Account is unavailable")
    return make_auth(user)


def require_verified_email(user: dict[str, Any]) -> None:
    if REQUIRE_EMAIL_VERIFICATION and not user.get("email_verified_at"):
        raise HTTPException(403, "Verify your email before continuing")


def email_code_hash(user_id: int, code: str) -> str:
    return hmac.new(SECRET.encode(), f"weave-email-verification:{user_id}:{code}".encode(), hashlib.sha256).hexdigest()


def deliver_verification_code(email: str, code: str) -> None:
    deliver_account_email(email, "Your Weave verification code", f"Your Weave verification code is {code}. It expires in 15 minutes.\n")


def deliver_account_email(email: str, subject: str, content: str) -> None:
    if not SMTP_HOST:
        raise OSError("SMTP is not configured")
    port = int(os.getenv("SMTP_PORT") or ("465" if SMTP_MODE == "ssl" else "587"))
    context = ssl.create_default_context()
    message = EmailMessage()
    message["Subject"] = subject
    message["From"] = SMTP_FROM
    message["To"] = email
    message.set_content(content)
    client = smtplib.SMTP_SSL(SMTP_HOST, port, timeout=10, context=context) if SMTP_MODE == "ssl" else smtplib.SMTP(SMTP_HOST, port, timeout=10)
    with client:
        if SMTP_MODE == "starttls":
            client.starttls(context=context)
        if SMTP_USER:
            client.login(SMTP_USER, SMTP_PASSWORD)
        client.send_message(message)


@app.post("/auth/email/request", dependencies=[Depends(limit_auth)])
def request_email_code(user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    if user.get("email_verified_at"):
        return {"verified": True}
    now = int(time.time())
    code = f"{secrets.randbelow(1_000_000):06d}"
    digest = email_code_hash(user["id"], code)
    with db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        account = conn.execute("SELECT email_verified_at FROM users WHERE id=?", (user["id"],)).fetchone()
        if account is None:
            raise HTTPException(404, "Account is unavailable")
        if account["email_verified_at"]:
            return {"verified": True}
        previous = conn.execute("SELECT sent_at FROM email_verification_codes WHERE user_id=?", (user["id"],)).fetchone()
        if previous and now - previous["sent_at"] < EMAIL_RESEND_DELAY:
            raise HTTPException(429, "Wait one minute before sending another code")
        conn.execute(
            """INSERT INTO email_verification_codes(user_id,code_hash,sent_at,expires_at,attempts) VALUES(?,?,?,?,0)
            ON CONFLICT(user_id) DO UPDATE SET code_hash=excluded.code_hash,sent_at=excluded.sent_at,
            expires_at=excluded.expires_at,attempts=0""",
            (user["id"], digest, now, now + EMAIL_CODE_TTL),
        )
    try:
        deliver_verification_code(user["email"], code)
    except (smtplib.SMTPException, OSError, ValueError) as error:
        execute("DELETE FROM email_verification_codes WHERE user_id=? AND code_hash=?", (user["id"], digest))
        logger.warning("Verification email delivery failed (%s)", type(error).__name__)
        raise HTTPException(503, "Couldn't send your verification email. Try again.") from None
    return {"verified": False, "resend_after": EMAIL_RESEND_DELAY}


@app.post("/auth/email/verify")
def verify_email(body: VerifyEmailIn, user: dict[str, Any] = Depends(current_user)) -> dict[str, bool]:
    with db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        account = conn.execute("SELECT email_verified_at FROM users WHERE id=?", (user["id"],)).fetchone()
        if account and account["email_verified_at"]:
            return {"verified": True}
        row = conn.execute("SELECT * FROM email_verification_codes WHERE user_id=?", (user["id"],)).fetchone()
        if not row or row["expires_at"] <= int(time.time()) or row["attempts"] >= EMAIL_MAX_ATTEMPTS:
            raise HTTPException(422, "Request a new verification code")
        matched = hmac.compare_digest(row["code_hash"], email_code_hash(user["id"], body.code))
        if matched:
            conn.execute("UPDATE users SET email_verified_at=? WHERE id=?", (now_iso(), user["id"]))
            conn.execute("DELETE FROM email_verification_codes WHERE user_id=?", (user["id"],))
        else:
            conn.execute("UPDATE email_verification_codes SET attempts=attempts+1 WHERE user_id=?", (user["id"],))
    if not matched:
        raise HTTPException(422, "The verification code is incorrect")
    return {"verified": True}


@app.post("/auth/logout")
def logout(_: dict[str, Any] = Depends(current_user)) -> dict[str, str]:
    return {"message": "Signed out"}


def reset_code_hash(user_id: int, code: str) -> str:
    return hmac.new(SECRET.encode(), f"weave-password-reset:{user_id}:{code}".encode(), hashlib.sha256).hexdigest()


def send_reset_code(user_id: int, email: str, code: str, digest: str) -> None:
    try:
        deliver_account_email(email, "Reset your Weave password", f"Your Weave password reset code is {code}. It expires in 15 minutes.\nIf you didn’t request a reset, you can ignore this email.\n")
    except (smtplib.SMTPException, OSError, ValueError) as error:
        execute("DELETE FROM password_reset_codes WHERE user_id=? AND code_hash=?", (user_id, digest))
        logger.warning("Password reset email delivery failed (%s)", type(error).__name__)


@app.post("/auth/forgot-password", dependencies=[Depends(limit_auth)])
def forgot_password(background: BackgroundTasks, email: str = Form(..., max_length=254)) -> dict[str, str]:
    email = email.strip().lower()
    if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email):
        raise HTTPException(422, "Enter a valid email address")
    if not SMTP_HOST:
        raise HTTPException(503, "Password reset email is unavailable right now")
    response = {"message": "If that email belongs to a Weave account, we’ll send a reset code."}
    now = int(time.time())
    with db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        user = conn.execute("SELECT id, email FROM users WHERE email=? AND status='active' AND is_test_account=0", (email,)).fetchone()
        if user is None:
            return response
        previous = conn.execute("SELECT sent_at FROM password_reset_codes WHERE user_id=?", (user["id"],)).fetchone()
        if previous and now - previous["sent_at"] < EMAIL_RESEND_DELAY:
            return response
        code = f"{secrets.randbelow(1_000_000):06d}"
        digest = reset_code_hash(user["id"], code)
        conn.execute(
            """INSERT INTO password_reset_codes(user_id,code_hash,sent_at,expires_at,attempts) VALUES(?,?,?,?,0)
            ON CONFLICT(user_id) DO UPDATE SET code_hash=excluded.code_hash,sent_at=excluded.sent_at,expires_at=excluded.expires_at,attempts=0""",
            (user["id"], digest, now, now + EMAIL_CODE_TTL),
        )
    background.add_task(send_reset_code, user["id"], user["email"], code, digest)
    return response


@app.post("/auth/reset-password", dependencies=[Depends(limit_auth)])
def reset_password(body: ResetPasswordIn) -> dict[str, str]:
    invalid = "This code is invalid or expired. Check your email or request a new code."
    with db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute(
            """SELECT codes.* FROM password_reset_codes codes JOIN users ON users.id=codes.user_id
            WHERE users.email=? AND users.status='active' AND users.is_test_account=0""",
            (body.email.strip().lower(),),
        ).fetchone()
        if not row or row["expires_at"] <= int(time.time()) or row["attempts"] >= EMAIL_MAX_ATTEMPTS:
            raise HTTPException(422, invalid)
        matched = hmac.compare_digest(row["code_hash"], reset_code_hash(row["user_id"], body.code))
        if matched:
            conn.execute("UPDATE users SET password_hash=?, session_version=session_version+1, updated_at=? WHERE id=?", (hash_password(body.password), now_iso(), row["user_id"]))
            conn.execute("DELETE FROM password_reset_codes WHERE user_id=?", (row["user_id"],))
        else:
            conn.execute("UPDATE password_reset_codes SET attempts=attempts+1 WHERE user_id=?", (row["user_id"],))
    if not matched:
        raise HTTPException(422, invalid)
    return {"message": "Your password was updated."}


@app.get("/me")
def me(user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    return public_user(user)


@app.post("/me/onboarding")
def complete_onboarding(body: OnboardingIn, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    require_verified_email(user)
    if not body.age_confirmed or not body.terms_accepted:
        raise HTTPException(422, "Confirm you are 18 or older and accept the Community Rules")
    try:
        preferences = activity_ranking.DiscoveryPreferencesIn(city=body.city, interests=body.interests,
            time_preference=body.time_preference, time_zone=body.time_zone).model_dump(exclude_none=True)
    except ValueError as error:
        raise HTTPException(422, "Check your city, interests and time preference.") from error
    moderate_text(preferences.get("city", ""), *preferences.get("interests", []))
    with db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        profile = conn.execute("SELECT onboarding_completed,terms_accepted_at FROM user_profiles WHERE user_id=?",
                               (user["id"],)).fetchone()
        first_setup = profile and (not profile["onboarding_completed"] or not profile["terms_accepted_at"])
        timestamp = now_iso()
        conn.execute(
            """UPDATE user_profiles SET age_confirmed=1, onboarding_completed=1,
            discoverable=CASE WHEN onboarding_completed=0 OR terms_accepted_at IS NULL THEN ? ELSE discoverable END,
            terms_accepted_at=COALESCE(terms_accepted_at, ?), updated_at=? WHERE user_id=?""",
            (int(body.discoverable), timestamp, timestamp, user["id"]),
        )
        if first_setup and preferences:
            activity_ranking.update_preferences(conn, user["id"], preferences, activities.interest_key)
    return me(user)


@app.get("/me/discovery-preferences")
def discovery_preferences(user: dict[str, Any] = Depends(community_user)) -> dict[str, Any]:
    with db() as conn:
        return activity_ranking.get_preferences(conn, user["id"])


@app.put("/me/discovery-preferences")
def save_discovery_preferences(body: activity_ranking.DiscoveryPreferencesIn,
                               user: dict[str, Any] = Depends(community_user)) -> dict[str, Any]:
    changes = body.model_dump(exclude_none=True)
    moderate_text(changes.get("city", ""), *changes.get("interests", []))
    with db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        return activity_ranking.update_preferences(conn, user["id"], changes, activities.interest_key)


@app.delete("/me/discovery-preferences")
def clear_discovery_preferences(user: dict[str, Any] = Depends(community_user)) -> dict[str, Any]:
    with db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        return activity_ranking.clear_preferences(conn, user["id"], activities.interest_key)


@app.put("/me")
def update_me(body: ProfileIn, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    require_verified_email(user)
    moderate_text(body.display_name, body.city, body.bio)
    if PRODUCTION:
        profile = me(user)["profile"]
        if not body.age_confirmed or not profile.get("terms_accepted_at"):
            raise HTTPException(403, "Complete onboarding first")
        if body.avatar_url:
            raise HTTPException(422, "Custom avatars are not supported")
    execute(
        """UPDATE user_profiles SET display_name=?, avatar_url=?, city=?, bio=?, age_confirmed=?, accepts_local=?,
        accepts_online=?, onboarding_completed=1, open_until=?, updated_at=? WHERE user_id=?""",
        (
            body.display_name,
            body.avatar_url,
            body.city,
            body.bio,
            int(body.age_confirmed),
            int(body.accepts_local),
            int(body.accepts_online),
            (datetime.now(timezone.utc) + timedelta(days=14)).isoformat(),
            now_iso(),
            user["id"],
        ),
    )
    audit("user", user["id"], "update_profile", "user", user["id"])
    return me(user)


class EditableProfileIn(BaseModel):
    display_name: str = Field(min_length=1, max_length=80)
    bio: str = Field(default="", max_length=500)


@app.patch("/me/profile")
def edit_public_profile(body: EditableProfileIn, user: dict[str, Any] = Depends(community_user)) -> dict[str, Any]:
    name, bio = body.display_name.strip(), body.bio.strip()
    if not name:
        raise HTTPException(422, "Enter a display name")
    moderate_text(name, bio)
    execute("UPDATE user_profiles SET display_name=?, bio=?, updated_at=? WHERE user_id=?", (name, bio, now_iso(), user["id"]))
    return me(user)


def _pref_on(value: Any, default: bool = True) -> bool:
    if value is None:
        return default
    if isinstance(value, bool):
        return value
    try:
        return int(value) != 0
    except (TypeError, ValueError):
        return default


@app.put("/me/visibility")
def update_visibility(body: VisibilityIn, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    require_verified_email(user)
    execute(
        """UPDATE user_profiles
        SET accepts_online=?, show_name=?, show_city=?, show_intent=?, show_signals=?, share_posts=?,
        discoverable=COALESCE(?,discoverable), share_activity_history=COALESCE(?,share_activity_history), updated_at=?
        WHERE user_id=?""",
        (
            int(body.accepts_online),
            int(body.show_name),
            int(body.show_city),
            int(body.show_intent),
            int(body.show_signals),
            int(body.share_posts),
            None if body.discoverable is None else int(body.discoverable),
            None if body.share_activity_history is None else int(body.share_activity_history),
            now_iso(),
            user["id"],
        ),
    )
    audit("user", user["id"], "update_visibility", "user", user["id"])
    return me(user)


@app.delete("/me")
def delete_me(user: dict[str, Any] = Depends(current_user)) -> dict[str, str]:
    delete_user_fully(user["id"])
    return {"message": "Account deleted."}


@app.get("/me/export")
def export_me(user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    with activity_service.transaction() as conn:
        owned_activities = activities.export_owned(conn, user["id"])
        preferences = activity_ranking.get_preferences(conn, user["id"])
    return {
        "user": public_user(user),
        "posts": query("SELECT * FROM social_posts WHERE user_id=?", (user["id"],)),
        "signals": query("SELECT * FROM profile_signals WHERE user_id=?", (user["id"],)),
        "intents": query("SELECT * FROM connection_intents WHERE user_id=?", (user["id"],)),
        "noa_memories": list_memories(user)["items"],
        "noa_inputs": query("SELECT content,created_at FROM ai_messages WHERE user_id=? AND role='user' ORDER BY id", (user["id"],)),
        "sent_messages": query("""SELECT connection_id,content,created_at FROM messages WHERE sender_user_id=?
            AND sender_type='user' AND status='sent' ORDER BY id""", (user["id"],)),
        "discovery_preferences": preferences,
        "activities": owned_activities,
    }


@app.post("/uploads")
async def upload(file: UploadFile = File(...), user: dict[str, Any] = Depends(current_user)) -> dict[str, str]:
    if PRODUCTION:
        raise HTTPException(404, "Image uploads are unavailable")
    if file.content_type not in {"image/png", "image/jpeg", "image/webp"}:
        raise HTTPException(400, "Only png, jpg, and webp images are supported")
    raw = await file.read()
    if len(raw) > 5 * 1024 * 1024:
        raise HTTPException(400, "Images cannot exceed 5MB")
    suffix = Path(file.filename or "image.jpg").suffix.lower() or ".jpg"
    name = f"{user['id']}-{secrets.token_hex(8)}{suffix}"
    path = UPLOAD_DIR / name
    path.write_bytes(raw)
    return {"url": f"/uploads/{name}"}


@app.post("/posts")
def create_post(body: PostIn, user: dict[str, Any] = Depends(community_user)) -> dict[str, Any]:
    validate_post_content(body)
    with activity_service.transaction(write=True) as conn:
        validate_post_activity(conn, body.activity_id, body.visibility, user)
        post = conn.execute("""
            INSERT INTO social_posts(user_id,text,image_url,original_url,posted_at,city,is_used_for_profile,visibility,
                                     status,created_at,activity_id)
            VALUES(?,?,?,?,?,?,?,?,'active',?,?) RETURNING *
        """, (user["id"], body.text, body.image_url, body.original_url, body.posted_at or now_iso(), body.city,
              int(body.is_used_for_profile), body.visibility, now_iso(), body.activity_id)).fetchone()
    return present_post(dict(post), include_activity=True)


def present_post(post: dict[str, Any], *, include_activity: bool = False) -> dict[str, Any]:
    pictures = post_photo_names(post)
    post = {key: value for key, value in post.items() if key != "image_files"
            and (key != "activity_id" or (include_activity and value is not None))}
    if post.get("image_review"):
        first = f"/posts/{post['id']}/photo"
        return {**post, "image_url": first,
                "image_urls": [first, *(f"/posts/{post['id']}/photos/{index}" for index in range(1, len(pictures)))]}
    return post


def validate_post_activity(conn, activity_id, visibility, user) -> None:
    if activity_id is not None:
        activity = activity_service.require_past_participation(conn, activity_id, user)
        if activity["visibility"] == "connections" and visibility != "profile_only":
            raise HTTPException(422, "Connections-only activities can only be linked to profile-only posts")


POST_PHOTO_LIMIT = 6


def post_photo_names(post: dict[str, Any]) -> list[str]:
    additional = decode_json(post.get("image_files"), [])
    names = [post.get("image_url"), *(additional if isinstance(additional, list) else [])]
    return [name for name in names[:POST_PHOTO_LIMIT] if isinstance(name, str) and re.fullmatch(r"[0-9]+-[0-9a-f]{32}\.jpg", name)]


def normalize_photo(raw: bytes) -> bytes:
    from PIL import Image, ImageOps, UnidentifiedImageError

    try:
        with Image.open(BytesIO(raw), formats=("JPEG", "PNG", "WEBP")) as source:
            if source.width * source.height > 25_000_000 or getattr(source, "n_frames", 1) != 1:
                raise HTTPException(422, "Choose a still image under 25 megapixels")
            image = ImageOps.exif_transpose(source)
            image.thumbnail((1920, 1920))
            output = BytesIO()
            image.convert("RGB").save(output, format="JPEG", quality=86, optimize=True)
            return output.getvalue()
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError):
        raise HTTPException(422, "Choose a valid JPEG, PNG or WebP image") from None


@app.post("/posts/photo", dependencies=[Depends(limit_auth)])
async def create_photo_post(
    file: Optional[UploadFile] = File(None),
    text: str = Form("", max_length=2000),
    visibility: Literal["profile_only", "public_tags"] = Form("profile_only"),
    user: dict[str, Any] = Depends(community_user),
    activity_id: Annotated[Optional[int], Form(gt=0)] = None,
    files: Annotated[Optional[list[UploadFile]], File()] = None,
) -> dict[str, Any]:
    from starlette.concurrency import run_in_threadpool

    text = text.strip()
    moderate_text(text)
    if PRODUCTION and re.search(r"https?://|www\.", text, re.I):
        raise HTTPException(422, "Remove links from your caption before publishing")
    uploads = [file] if file is not None else files or []
    if not 1 <= len(uploads) <= POST_PHOTO_LIMIT or (file is not None and files):
        raise HTTPException(422, "Choose one to six photos")
    remaining = MAX_PHOTO_BYTES
    gallery = []
    for upload in uploads:
        raw = await upload.read(remaining + 1)
        remaining -= len(raw)
        if remaining < 0:
            raise HTTPException(413, "Choose photos totaling under 8 MB")
        gallery.append(raw)
    return await run_in_threadpool(save_photo_post, gallery, text, visibility, user["id"], activity_id)


def save_photo_post(raw: bytes | list[bytes], text: str, visibility: str, user_id: int, activity_id: Optional[int] = None) -> dict[str, Any]:
    photos = [raw] if isinstance(raw, bytes) else raw
    if not 1 <= len(photos) <= POST_PHOTO_LIMIT:
        raise HTTPException(422, "Choose one to six photos")
    encoded = [normalize_photo(photo) for photo in photos]
    paths = [MEDIA_DIR / f"{user_id}-{secrets.token_hex(16)}.jpg" for _ in encoded]
    timestamp = now_iso()
    try:
        for path, photo in zip(paths, encoded):
            path.write_bytes(photo)
        with activity_service.transaction(write=True) as conn:
            if activity_id is not None:
                user = conn.execute("SELECT id,is_test_account FROM users WHERE id=? AND status='active'", (user_id,)).fetchone()
                if user is None:
                    raise HTTPException(404, "User not found")
                validate_post_activity(conn, activity_id, visibility, dict(user))
            post = conn.execute("""
                INSERT INTO social_posts(user_id,text,image_url,posted_at,is_used_for_profile,visibility,status,created_at,
                                         image_review,activity_id,image_files)
                VALUES(?,?,?,?,1,?,'active',?,?,?,?) RETURNING *
            """, (user_id, text, paths[0].name, timestamp, visibility, timestamp,
                  "pending" if visibility == "public_tags" else "private", activity_id,
                  encode_json([path.name for path in paths[1:]]))).fetchone()
    except (sqlite3.Error, HTTPException, OSError):
        for path in paths:
            path.unlink(missing_ok=True)
        raise
    return present_post(dict(post), include_activity=True)


@app.get("/posts/{post_id}/photo")
def read_post_photo(post_id: int, user: dict[str, Any] = Depends(community_user)) -> FileResponse:
    return read_gallery_photo(post_id, 0, user)


@app.get("/posts/{post_id}/photos/{index}")
def read_gallery_photo(post_id: int, index: int, user: dict[str, Any] = Depends(community_user)) -> FileResponse:
    post = one("SELECT * FROM social_posts WHERE id=? AND status='active'", (post_id,))
    pictures = post_photo_names(post) if post and post.get("image_review") else []
    if not 0 <= index < len(pictures):
        raise HTTPException(404, "Photo not found")
    path = MEDIA_DIR / pictures[index]
    if not path.is_file():
        raise HTTPException(404, "Photo not found")
    if user["id"] != post["user_id"]:
        moderator = user["role"] == "admin" and post["visibility"] == "public_tags"
        shared = post["image_review"] == "approved" and post["visibility"] == "public_tags" and can_view_shared_posts(post["user_id"], user)
        if not (moderator or shared):
            raise HTTPException(404, "Photo not found")
    return FileResponse(path, media_type="image/jpeg", headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"})


@app.get("/posts")
def list_posts(user: dict[str, Any] = Depends(current_user),
               limit: Annotated[Optional[int], Query(ge=1, le=100)] = None,
               before: Annotated[Optional[int], Query(gt=0)] = None) -> list[dict[str, Any]]:
    # The cursor still names a post. Its publish date anchors the next page, even after a soft delete.
    published = "COALESCE(julianday(posted_at), julianday(created_at), 0)"
    posts = query(f"""WITH cursor AS (
                        SELECT {published} AS published, id FROM social_posts WHERE id=? AND user_id=?
                     )
                     SELECT * FROM social_posts WHERE user_id=? AND status='active'
                       AND (? IS NULL OR ({published}, id) < (SELECT published, id FROM cursor))
                     ORDER BY {published} DESC, id DESC LIMIT ?""",
                  (before, user["id"], user["id"], before, limit if limit is not None else -1))
    return [present_post(post, include_activity=True) for post in posts]


@app.get("/posts/count")
def own_post_count(user: dict[str, Any] = Depends(current_user)) -> dict[str, int]:
    return one("SELECT COUNT(*) AS count FROM social_posts WHERE user_id=? AND status='active'", (user["id"],))


@app.get("/posts/{post_id}")
def get_post(post_id: int, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    post = one("SELECT * FROM social_posts WHERE id=? AND status='active'", (post_id,))
    if not post:
        raise HTTPException(404, "Post not found")
    is_owner = post["user_id"] == user["id"]
    if not is_owner:
        community_user(user)
        if (post["visibility"] != "public_tags" or post.get("image_review") not in (None, "approved")
                or not can_view_shared_posts(post["user_id"], user)):
            raise HTTPException(404, "Post not found")
        shared = present_post(post)
        profile = one("SELECT show_city FROM user_profiles WHERE user_id=?", (post["user_id"],))
        return {
            **{key: shared[key] for key in ("id", "text", "posted_at", "image_review", "preview_source") if key in shared},
            **({key: shared[key] for key in ("image_url", "image_urls")} if "image_urls" in shared else {}),
            "city": shared["city"] if profile and profile["show_city"] else "",
            "can_edit": False,
        }
    return {**present_post(post, include_activity=True), "can_edit": True}


@app.patch("/posts/{post_id}")
def patch_post(post_id: int, body: PostEditIn, user: dict[str, Any] = Depends(community_user)) -> dict[str, Any]:
    text = body.text.strip()
    moderate_text(text)
    if PRODUCTION and re.search(r"https?://|www\.", text, re.I):
        raise HTTPException(422, "Remove links before publishing")
    with activity_service.transaction(write=True) as conn:
        post = conn.execute("SELECT * FROM social_posts WHERE id=? AND user_id=? AND status='active'",
                            (post_id, user["id"])).fetchone()
        if post is None:
            raise HTTPException(404, "Post not found")
        review = post["image_review"]
        if not text and not review:
            raise HTTPException(422, "Write something before saving")
        if body.visibility != post["visibility"]:
            if body.visibility == "public_tags":
                validate_post_activity(conn, post["activity_id"], body.visibility, user)
            if review:
                review = "pending" if body.visibility == "public_tags" else "private"
        conn.execute("UPDATE social_posts SET text=?,visibility=?,image_review=? WHERE id=?",
                     (text, body.visibility, review, post_id))
    return get_post(post_id, user)


@app.put("/posts/{post_id}")
def update_post(post_id: int, body: PostIn, user: dict[str, Any] = Depends(community_user)) -> dict[str, Any]:
    current = get_post(post_id, user)
    if not current["can_edit"]:
        raise HTTPException(404, "Post not found")
    if current.get("image_review"):
        raise HTTPException(409, "Create a new photo post to change the caption or photo")
    validate_post_content(body)
    with activity_service.transaction(write=True) as conn:
        latest = conn.execute("SELECT activity_id,visibility FROM social_posts WHERE id=? AND user_id=? AND status!='deleted'",
                              (post_id, user["id"])).fetchone()
        if latest is None:
            raise HTTPException(404, "Post not found")
        activity_id = body.activity_id if "activity_id" in body.model_fields_set else latest["activity_id"]
        if activity_id != latest["activity_id"] or body.visibility != latest["visibility"]:
            validate_post_activity(conn, activity_id, body.visibility, user)
        conn.execute("""
            UPDATE social_posts SET text=?, image_url=?, original_url=?, posted_at=?, city=?, is_used_for_profile=?,
                                    visibility=?, activity_id=? WHERE id=? AND user_id=?
        """, (body.text, body.image_url, body.original_url, body.posted_at, body.city, int(body.is_used_for_profile),
              body.visibility, activity_id, post_id, user["id"]))
    return get_post(post_id, user)


def validate_post_content(body: PostIn) -> None:
    moderate_text(body.text, body.city)
    if PRODUCTION and (not body.text.strip() or body.image_url or body.original_url or re.search(r"https?://|www\.", body.text, re.I)):
        raise HTTPException(422, "Share a text post without images or links")


@app.delete("/posts/{post_id}")
def delete_post(post_id: int, user: dict[str, Any] = Depends(current_user)) -> dict[str, str]:
    post = one("SELECT * FROM social_posts WHERE id=? AND user_id=?", (post_id, user["id"]))
    if post:
        remember_deletion("post", post["id"], post["created_at"])
    execute("UPDATE social_posts SET status='deleted' WHERE id=? AND user_id=?", (post_id, user["id"]))
    if post:
        remove_post_photo(post)
    return {"message": "Deleted"}


def remove_post_photo(post: dict[str, Any]) -> None:
    for name in post_photo_names(post) if post.get("image_review") else []:
        try:
            (MEDIA_DIR / name).unlink(missing_ok=True)
        except OSError:
            logger.error("Could not remove media file for post %s", post["id"])


def local_analyze(posts: list[dict[str, Any]]) -> list[dict[str, Any]]:
    normalized_posts = [(p, str(p.get("text") or "").lower()) for p in posts]
    stable_rules = [
        ("city photography", ["摄影", "拍照", "影像", "photography", "camera", "lens"]),
        ("independent film", ["电影", "放映", "导演", "film", "cinema"]),
        ("walking", ["徒步", "路线", "户外", "walking", "outdoor"]),
        ("design", ["设计", "空间", "展览", "design", "space", "exhibition"]),
    ]
    recent_rules = [
        ("Shanghai culture spaces", ["上海", "空间", "展览", "shanghai", "gallery"]),
        ("city nights", ["夜晚", "夜景", "城市", "night", "city"]),
        ("small screenings", ["放映", "独立电影", "screening", "film"]),
    ]
    interaction_rules = [
        ("starts from a concrete topic", ["一起", "交流", "讨论", "talk", "discuss"]),
        ("comfortable starting online", ["线上", "先聊", "语音", "online", "chat"]),
    ]
    out: list[dict[str, Any]] = []
    for label, keys in stable_rules:
        matching = [(post, [key for key in keys if key in text]) for post, text in normalized_posts]
        matching = [(post, hits) for post, hits in matching if hits]
        if not matching:
            continue
        distinct_ids = [post["id"] for post, _ in matching]
        all_hits = sorted({hit for _, hits in matching for hit in hits})
        repeated = len(set(distinct_ids)) >= 2
        out.append(
            {
                "signal_type": "stable_interest" if repeated else "recent_topic",
                "label": label if repeated else f"{label} (one observed post)",
                "normalized_label": label,
                "confidence": min(0.9, 0.58 + max(0, len(set(distinct_ids)) - 1) * 0.12),
                "confirmation_status": "pending" if repeated else "needs_confirmation",
                "source_type": "user_submitted_posts",
                "source_post_ids": distinct_ids,
                "evidence_summary": (
                    f"Repeated across {len(set(distinct_ids))} user-submitted posts: {', '.join(all_hits)}"
                    if repeated
                    else f"Observed once; not enough for a stable interest: {', '.join(all_hits)}"
                ),
            }
        )
    for signal_type, rules in (("recent_topic", recent_rules), ("interaction_preference", interaction_rules)):
        for label, keys in rules:
            matching = [(post, [key for key in keys if key in text]) for post, text in normalized_posts]
            matching = [(post, hits) for post, hits in matching if hits]
            if not matching:
                continue
            out.append(
                {
                    "signal_type": signal_type,
                    "label": label,
                    "normalized_label": label,
                    "confidence": 0.6,
                    "confirmation_status": "needs_confirmation",
                    "source_type": "user_submitted_posts",
                    "source_post_ids": [post["id"] for post, _ in matching],
                    "evidence_summary": "Observed in submitted posts; confirm before treating it as durable.",
                }
            )
    if not out:
        out.append(
            {
                "signal_type": "current_context",
                "label": "needs more context",
                "normalized_label": "needs more context",
                "confidence": 0.3,
                "confirmation_status": "needs_confirmation",
                "source_type": "insufficient_posts",
                "source_post_ids": [p["id"] for p in posts],
                "evidence_summary": "There is not enough content yet for a stable signal.",
            }
        )
    return out


@app.post("/profile/analyze")
def analyze_profile(user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    posts = query("SELECT * FROM social_posts WHERE user_id=? AND is_used_for_profile=1 AND status='active'", (user["id"],))
    if len(posts) < 3:
        raise HTTPException(400, "Add at least 3 posts before building a profile")
    execute("DELETE FROM profile_signals WHERE user_id=? AND confirmation_status='pending'", (user["id"],))
    signals = local_analyze(posts)
    for s in signals:
        execute(
            """INSERT INTO profile_signals(user_id,signal_type,label,normalized_label,confidence,confirmation_status,source_type,source_post_ids,evidence_summary,created_at,updated_at)
            VALUES(?,?,?,?,?,?,?,?,?,?,?)""",
            (user["id"], s["signal_type"], s["label"], s["normalized_label"], s["confidence"], s["confirmation_status"], s["source_type"], encode_json(s["source_post_ids"]), s["evidence_summary"], now_iso(), now_iso()),
        )
    return {"provider": os.getenv("AI_PROVIDER", "local-dev-rule-analyzer"), "ai_configured": bool(os.getenv("AI_API_KEY")), "signals": query("SELECT * FROM profile_signals WHERE user_id=?", (user["id"],))}


@app.get("/profile/signals")
def profile_signals(user: dict[str, Any] = Depends(current_user)) -> list[dict[str, Any]]:
    return query("SELECT * FROM profile_signals WHERE user_id=? ORDER BY created_at DESC", (user["id"],))


@app.get("/profile/life-index")
def my_life_index(_: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    # Compatibility for clients that still query the old research-only view.
    return {"gold_profile": None}


@app.put("/profile/signals/{signal_id}")
def update_signal(signal_id: int, body: SignalPatch, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    signal = one("SELECT * FROM profile_signals WHERE id=? AND user_id=?", (signal_id, user["id"]))
    if not signal:
        raise HTTPException(404, "Profile signal not found")
    if body.label is not None:
        moderate_text(body.label)
    execute(
        "UPDATE profile_signals SET label=COALESCE(?, label), normalized_label=COALESCE(?, normalized_label), confirmation_status=COALESCE(?, confirmation_status), updated_at=? WHERE id=?",
        (body.label, body.label, body.confirmation_status, now_iso(), signal_id),
    )
    return one("SELECT * FROM profile_signals WHERE id=?", (signal_id,))


@app.post("/profile/confirm")
def confirm_profile(user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    execute("UPDATE profile_signals SET confirmation_status='confirmed', updated_at=? WHERE user_id=? AND confirmation_status IN ('pending','needs_confirmation')", (now_iso(), user["id"]))
    execute("UPDATE user_profiles SET onboarding_completed=1, updated_at=? WHERE user_id=?", (now_iso(), user["id"]))
    return {"message": "Profile confirmed", "signals": profile_signals(user)}


@app.post("/profile/rebuild")
def rebuild_profile(user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    execute("DELETE FROM profile_signals WHERE user_id=?", (user["id"],))
    return analyze_profile(user)


TOPIC_ALIASES: dict[str, list[str]] = {
    "AI": ["artificial intelligence", "人工智能"],
    "photography": ["photo", "camera", "film photography", "visual art", "creation", "拍照", "影像", "摄影"],
    "film": ["movie", "movies", "cinema", "tv", "entertainment", "独立电影", "放映", "电影"],
    "music": ["kpop", "k-pop", "concert", "album", "entertainment", "音乐"],
    "gaming": ["video game", "board game", "esports", "game", "游戏"],
    "food": ["cooking", "restaurant", "dining", "coffee", "café", "cafe", "drink", "recipe", "食物", "咖啡"],
    "travel": ["city exploration", "tourism", "sightseeing", "city", "旅行"],
    "outdoors": ["sports", "outdoor", "hiking", "fitness", "camping", "running", "徒步", "户外", "运动", "跑步"],
    "pets": ["pet", "dog", "cat", "宠物"],
    "exhibitions": ["exhibition", "museum", "gallery", "art", "visual art", "展览", "看展", "美术馆", "博物馆"],
    "city life": ["city", "urban", "street", "上海", "city exploration", "城市"],
    "writing": ["story", "book", "books", "写作", "故事"],
    "design": ["architecture", "space", "设计", "空间"],
    "online": ["线上"],
    "weekend": ["周末"],
}

LOW_SIGNAL_MATCH_TAGS = {
    "city",
    "urban",
    "street",
    "travel",
    "tourism",
    "sightseeing",
    "city exploration",
    "online",
    "weekend",
    "city life",
    "shanghai",
}


def topic_term_matches(term: str, text: str) -> bool:
    if term.isascii():
        return bool(re.search(rf"(?<![a-z0-9]){re.escape(term)}(?:s|es)?(?![a-z0-9])", text))
    return term in text


def topic_variants(label: str) -> set[str]:
    raw = (label or "").strip().lower()
    variants = {raw} if raw else set()
    for canonical, aliases in TOPIC_ALIASES.items():
        terms = [canonical.lower(), *[a.lower() for a in aliases]]
        if any(topic_term_matches(term, raw) for term in terms):
            variants.update(terms)
    return {v for v in variants if v}


def keywords(text: str) -> list[str]:
    lower = text.lower()
    found: list[str] = []
    for canonical, aliases in TOPIC_ALIASES.items():
        if canonical in found:
            continue
        if any(topic_term_matches(term.lower(), lower) for term in (canonical, *aliases)):
            found.append(canonical)
    return found


def meaningful_match_tags(raw_tags: list[str]) -> list[str]:
    tags: list[str] = []
    for tag in raw_tags:
        for variant in topic_variants(str(tag)):
            if variant.lower() not in LOW_SIGNAL_MATCH_TAGS:
                tags.append(variant)
    return list(dict.fromkeys(tags))


def canonical_match_tags(raw_tags: list[str]) -> list[str]:
    tags: list[str] = []
    for tag in raw_tags:
        raw = str(tag or "").strip()
        lower = raw.lower()
        if not raw or lower in LOW_SIGNAL_MATCH_TAGS:
            continue
        matched = False
        for canonical, aliases in TOPIC_ALIASES.items():
            terms = [canonical.lower(), *[alias.lower() for alias in aliases]]
            if any(topic_term_matches(term, lower) for term in terms):
                if canonical.lower() not in LOW_SIGNAL_MATCH_TAGS:
                    tags.append(canonical)
                matched = True
        if not matched:
            tags.append(raw)
    return list(dict.fromkeys(tags))


def sort_match_tags(tags: set[str]) -> list[str]:
    return sorted(tags, key=lambda tag: (0 if tag in TOPIC_ALIASES else 1, tag.lower()))


def topic_phrase(topics: list[str], limit: int = 4) -> str:
    selected = [str(topic).strip() for topic in topics[:limit] if str(topic).strip()]
    return ", ".join(selected) if selected else "similar things"


@app.post("/intents")
def create_intent(body: IntentIn, user: dict[str, Any] = Depends(community_user)) -> dict[str, Any]:
    moderate_text(body.raw_text)
    topics = keywords(body.raw_text)
    summary = f"Looking for people into {topic_phrase(topics)}"
    now = datetime.now(timezone.utc)
    cur = execute(
        """INSERT INTO connection_intents(user_id,raw_text,structured_summary,target_topics,target_context,local_or_online,max_introductions_per_week,active_from,expires_at,status,embedding,created_at,updated_at,plan_origin)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,'manual_legacy')""",
        (user["id"], body.raw_text, summary, encode_json(topics), body.raw_text, body.local_or_online, body.max_introductions_per_week, now.isoformat(), (now + timedelta(days=body.expires_in_days)).isoformat(), "active", encode_json(topics), now_iso(), now_iso()),
    )
    record_social_event("intent_confirmed", cur.lastrowid)
    return one("SELECT * FROM connection_intents WHERE id=?", (cur.lastrowid,))


@app.get("/intents")
def list_intents(user: dict[str, Any] = Depends(current_user)) -> list[dict[str, Any]]:
    return query("SELECT * FROM connection_intents WHERE user_id=? ORDER BY created_at DESC", (user["id"],))


@app.get("/intents/{intent_id}")
def get_intent(intent_id: int, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    intent = one("SELECT * FROM connection_intents WHERE id=? AND user_id=?", (intent_id, user["id"]))
    if not intent:
        raise HTTPException(404, "Connection intent not found")
    return intent


@app.put("/intents/{intent_id}")
def update_intent(intent_id: int, body: IntentIn, user: dict[str, Any] = Depends(community_user)) -> dict[str, Any]:
    moderate_text(body.raw_text)
    if get_intent(intent_id, user).get("plan_title") is not None:
        edit_plan(intent_id, PlanIn(topic=body.raw_text[:100]), user)
        return get_intent(intent_id, user)
    topics = keywords(body.raw_text)
    execute("UPDATE connection_intents SET raw_text=?, structured_summary=?, target_topics=?, local_or_online=?, max_introductions_per_week=?, updated_at=? WHERE id=?", (body.raw_text, f"Looking for people into {topic_phrase(topics)}", encode_json(topics), body.local_or_online, body.max_introductions_per_week, now_iso(), intent_id))
    return get_intent(intent_id, user)


@app.delete("/intents/{intent_id}")
def delete_intent(intent_id: int, user: dict[str, Any] = Depends(current_user)) -> dict[str, str]:
    if get_intent(intent_id, user).get("plan_title") is not None:
        transition_plan(intent_id, "cancel", user)
        return {"message": "Deleted"}
    execute("UPDATE connection_intents SET status='deleted' WHERE id=?", (intent_id,))
    return {"message": "Deleted"}


@app.post("/intents/{intent_id}/pause")
def pause_intent(intent_id: int, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    if get_intent(intent_id, user).get("plan_title") is not None:
        transition_plan(intent_id, "pause", user)
        return get_intent(intent_id, user)
    execute("UPDATE connection_intents SET status='paused' WHERE id=?", (intent_id,))
    return get_intent(intent_id, user)


@app.post("/intents/{intent_id}/activate")
def activate_intent(intent_id: int, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    intent = get_intent(intent_id, user)
    if intent.get("plan_title") is not None:
        transition_plan(intent_id, "confirm" if intent["status"] == "draft" else "resume", user)
        return get_intent(intent_id, user)
    execute("UPDATE connection_intents SET status='active' WHERE id=?", (intent_id,))
    return get_intent(intent_id, user)


PLAN_FIELDS = ("title", "topic", "time_window", "location", "preferences", "notes")
PLAN_TRANSITIONS = {
    "confirm": ({"draft"}, "active"),
    "pause": ({"active"}, "paused"),
    "resume": ({"paused", "active"}, "active"),
    "cancel": ({"draft", "active", "paused"}, "cancelled"),
    "complete": ({"active", "paused"}, "completed"),
}


def plan_topic_tags(topic: str) -> list[str]:
    if not topic or topic in {"Meet new people", "认识新朋友"}:
        return []
    tags = keywords(topic)
    return tags or [topic]


def serialize_plan(row: dict[str, Any], match_status: Optional[str] = None) -> dict[str, Any]:
    status = {"deleted": "cancelled", "expired": "completed"}.get(row["status"], row["status"])
    fields = {key: row.get(f"plan_{key}") or "" for key in PLAN_FIELDS}
    if row.get("plan_title") is None:
        fields["title"] = (row.get("structured_summary") or "Social plan")[:100]
        fields["topic"] = ", ".join(decode_json(row.get("target_topics"), []))[:100]
    if status == "active" and row["expires_at"] and row["expires_at"] <= now_iso():
        match_status = "expired"
    if status == "active" and match_status is None:
        candidates = query("""SELECT r.* FROM recommendations r WHERE r.source_intent_id=?
            AND r.status IN ('new','active') AND (r.expires_at IS NULL OR r.expires_at>?)
            AND NOT EXISTS(SELECT 1 FROM recommendation_decisions d WHERE d.recommendation_id=r.id
                        AND d.decision IN ('not_relevant','declined'))""", (row["id"], now_iso()))
        unavailable = unavailable_peer_ids(row["user_id"]) if candidates else set()
        eligible = any(item["candidate_user_id"] not in unavailable and is_current_introduction(item) for item in candidates)
        match_status = "candidates" if eligible else "waiting"
    return {"id": row["id"], **fields, "status": status, "created_at": row["created_at"],
            "search_days": row["plan_search_days"],
            "expires_at": row["expires_at"], "match_status": match_status or status}


def plan_row(conn: sqlite3.Connection, plan_id: int, user_id: int) -> dict[str, Any]:
    row = conn.execute("SELECT * FROM connection_intents WHERE id=? AND user_id=?", (plan_id, user_id)).fetchone()
    if row is None:
        raise HTTPException(404, "Plan not found")
    return dict(row)


def insert_plan(conn: sqlite3.Connection, user_id: int, body: PlanIn, origin: str) -> dict[str, Any]:
    fields = {key: (getattr(body, key) or "").strip() for key in PLAN_FIELDS}
    fields["title"] = fields["title"] or fields["topic"] or "Social plan"
    timestamp = now_iso()
    plan_id = conn.execute("""INSERT INTO connection_intents (
        user_id,raw_text,structured_summary,target_topics,target_context,local_or_online,max_introductions_per_week,
        status,embedding,created_at,updated_at,plan_title,plan_topic,plan_time_window,plan_location,plan_preferences,plan_notes,
        plan_origin,plan_search_days
        ) VALUES (?,'','','[]','','both',3,'draft','[]',?,?,?,?,?,?,?,?,?,?)""",
        (user_id, timestamp, timestamp, *(fields[key] for key in PLAN_FIELDS), origin, body.search_days or 14),
    ).lastrowid
    return plan_row(conn, plan_id, user_id)


def update_plan_fields(conn: sqlite3.Connection, plan: dict[str, Any], changes: dict[str, str]) -> bool:
    previous = {key: plan[f"plan_{key}"] or "" for key in PLAN_FIELDS}
    if plan["plan_title"] is None:
        previous["title"] = (plan["structured_summary"] or "Social plan")[:100]
        previous["topic"] = ", ".join(decode_json(plan["target_topics"], []))[:100]
    fields = {**previous, **changes}
    fields["title"] = fields["title"] or fields["topic"] or "Social plan"
    if plan["status"] in {"active", "paused"} and not fields["topic"]:
        raise HTTPException(422, "Enter a topic for this plan")
    if fields == previous:
        return False
    approved_topic = fields["topic"] if plan["status"] in {"active", "paused"} else ""
    tags = encode_json(plan_topic_tags(approved_topic))
    conn.execute("""UPDATE connection_intents SET plan_title=?,plan_topic=?,plan_time_window=?,plan_location=?,
                 plan_preferences=?,plan_notes=?,raw_text=?,structured_summary=?,target_topics=?,target_context='',
                 embedding=?,plan_origin=COALESCE(plan_origin,'manual_legacy'),updated_at=? WHERE id=?""",
                 (*(fields[key] for key in PLAN_FIELDS), approved_topic, approved_topic, tags, tags, now_iso(), plan["id"]))
    return any(previous[key] != fields[key] for key in ("topic", "time_window", "location", "preferences"))


@app.get("/plans")
def list_plans(user: dict[str, Any] = Depends(community_user)) -> dict[str, Any]:
    rows = query("SELECT * FROM connection_intents WHERE user_id=? ORDER BY created_at DESC,id DESC", (user["id"],))
    return {"items": [serialize_plan(row) for row in rows]}


@app.post("/plans")
def create_plan(body: PlanIn, user: dict[str, Any] = Depends(community_user)) -> dict[str, Any]:
    moderate_text(*(getattr(body, key) for key in PLAN_FIELDS if getattr(body, key)))
    with db() as conn:
        return serialize_plan(insert_plan(conn, user["id"], body, "manual"))


@app.patch("/plans/{plan_id}")
def edit_plan(plan_id: int, body: PlanIn, user: dict[str, Any] = Depends(community_user)) -> dict[str, Any]:
    changes = {key: value.strip() for key, value in body.model_dump(include=set(PLAN_FIELDS), exclude_none=True).items()}
    moderate_text(*changes.values())
    with db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        plan = plan_row(conn, plan_id, user["id"])
        if plan["status"] not in {"draft", "active", "paused"}:
            raise HTTPException(409, "This plan can no longer be edited")
        changed = update_plan_fields(conn, plan, changes)
        if body.search_days is not None and plan["plan_search_days"] != body.search_days:
            now = datetime.now(timezone.utc)
            expiry = (now + timedelta(days=body.search_days)).isoformat() if plan["status"] == "active" else plan["expires_at"]
            conn.execute("UPDATE connection_intents SET plan_search_days=?,expires_at=?,updated_at=? WHERE id=?",
                         (body.search_days, expiry, now.isoformat(), plan_id))
            changed = True
        rematch = changed and plan["status"] == "active"
        if rematch:
            invalidate_plan_introductions(plan_id, conn)
    if rematch:
        match_updated_plan(plan_id, user)
    return serialize_plan(get_intent(plan_id, user))


@app.post("/plans/{plan_id}/{action}")
def transition_plan(plan_id: int, action: PlanAction, user: dict[str, Any] = Depends(community_user)) -> dict[str, Any]:
    allowed, target = PLAN_TRANSITIONS[action]
    now = datetime.now(timezone.utc)
    with db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        plan = plan_row(conn, plan_id, user["id"])
        current = plan["status"]
        expires_at = plan["expires_at"]
        if current not in allowed and current != target:
            raise HTTPException(409, "This action is unavailable for the current plan status")
        if target == "active" and (current != "active" or (action == "resume" and expires_at and expires_at <= now.isoformat())):
            topic = plan["plan_topic"] if plan["plan_title"] is not None else plan["raw_text"]
            if not topic:
                raise HTTPException(422, "Enter a topic for this plan before confirming")
            tags = encode_json(plan_topic_tags(topic))
            expiry = (now + timedelta(days=plan["plan_search_days"])).isoformat()
            conn.execute("""UPDATE connection_intents SET status='active',active_from=?,expires_at=?,updated_at=?,
                         raw_text=?,structured_summary=?,target_topics=?,embedding=? WHERE id=?""",
                         (now.isoformat(), expiry, now.isoformat(), topic, topic, tags, tags, plan_id))
        elif current != target:
            conn.execute("UPDATE connection_intents SET status=?,updated_at=? WHERE id=?", (target, now.isoformat(), plan_id))
            if current == "active":
                invalidate_plan_introductions(plan_id, conn)
    if target == "active":
        if action == "confirm":
            record_social_event("intent_confirmed", plan_id)
        match_updated_plan(plan_id, user)
    return serialize_plan(get_intent(plan_id, user))


def match_updated_plan(plan_id: int, user: dict[str, Any]) -> None:
    if not active_social_plans(user["id"], plan_id):
        return
    try:
        generate_recommendations(user, intent_id=plan_id)
    except HTTPException as exc:
        if exc.status_code != 400 or active_social_plans(user["id"], plan_id):
            raise


def serialize_memory(row: dict[str, Any]) -> dict[str, Any]:
    return {key: row[key] for key in ("id", "kind", "value", "status", "source", "updated_at")}


def memory_row(conn: sqlite3.Connection, memory_id: int, user_id: int) -> dict[str, Any]:
    row = conn.execute("SELECT * FROM noa_memories WHERE id=? AND user_id=?", (memory_id, user_id)).fetchone()
    if row is None:
        raise HTTPException(404, "Memory not found")
    return dict(row)


def insert_memory(conn: sqlite3.Connection, user_id: int, body: MemoryIn, source: str) -> dict[str, Any]:
    value = body.value.strip()
    if not value:
        raise HTTPException(422, "Enter something for Noa to remember")
    existing = conn.execute("SELECT * FROM noa_memories WHERE user_id=? AND kind=? AND value=? ORDER BY id DESC LIMIT 1",
                            (user_id, body.kind, value)).fetchone()
    if existing:
        if body.status == "confirmed" and existing["status"] == "suggested":
            conn.execute("UPDATE noa_memories SET status='confirmed',updated_at=? WHERE id=?", (now_iso(), existing["id"]))
        return memory_row(conn, existing["id"], user_id)
    timestamp = now_iso()
    memory_id = conn.execute("""INSERT INTO noa_memories(user_id,kind,value,status,source,created_at,updated_at)
                            VALUES (?,?,?,?,?,?,?)""", (user_id, body.kind, value, body.status, source, timestamp, timestamp)).lastrowid
    return memory_row(conn, memory_id, user_id)


@app.get("/guide/memory")
def list_memories(user: dict[str, Any] = Depends(community_user)) -> dict[str, Any]:
    rows = query("SELECT * FROM noa_memories WHERE user_id=? ORDER BY updated_at DESC,id DESC", (user["id"],))
    return {"items": [serialize_memory(row) for row in rows]}


@app.post("/guide/memory")
def create_memory(body: MemoryIn, user: dict[str, Any] = Depends(community_user)) -> dict[str, Any]:
    with db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        return serialize_memory(insert_memory(conn, user["id"], body, "user"))


@app.patch("/guide/memory/{memory_id}")
def edit_memory(memory_id: int, body: MemoryPatch, user: dict[str, Any] = Depends(community_user)) -> dict[str, Any]:
    with db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        existing = memory_row(conn, memory_id, user["id"])
        value = body.value.strip() if body.value is not None else existing["value"]
        if not value:
            raise HTTPException(422, "Enter something for Noa to remember")
        conn.execute("UPDATE noa_memories SET kind=?,value=?,status=?,updated_at=? WHERE id=?",
                     (body.kind or existing["kind"], value, body.status or existing["status"], now_iso(), memory_id))
        return serialize_memory(memory_row(conn, memory_id, user["id"]))


@app.delete("/guide/memory/{memory_id}")
def delete_memory(memory_id: int, user: dict[str, Any] = Depends(community_user)) -> dict[str, str]:
    deleted = execute("DELETE FROM noa_memories WHERE id=? AND user_id=?", (memory_id, user["id"]))
    if deleted.rowcount == 0:
        raise HTTPException(404, "Memory not found")
    return {"message": "Memory deleted"}


def confirmed_match_tags(user_id: int) -> list[str]:
    rows = query("""SELECT value FROM noa_memories WHERE user_id=? AND status='confirmed' AND kind='interests'
                 ORDER BY updated_at DESC LIMIT 12""", (user_id,))
    return list(dict.fromkeys(tag for item in rows for tag in plan_topic_tags(item["value"])))


def user_tags(user_id: int) -> list[str]:
    signals = query(
        """SELECT normalized_label FROM profile_signals WHERE user_id=? AND confirmation_status='confirmed'
           AND signal_type!='negative_interest' AND COALESCE(source_type,'')!='noa_live_analysis'""",
        (user_id,),
    )
    intent = one("SELECT target_topics FROM connection_intents WHERE user_id=? AND status='active' ORDER BY created_at DESC", (user_id,))
    raw_tags = [s["normalized_label"] for s in signals]
    raw_tags += decode_json(intent["target_topics"], []) if intent else []
    return canonical_match_tags(raw_tags)


WEI_GREETING = "I'm Noa. Tell me who you want to meet. One sharp detail is enough."



def active_intent_for_user(user_id: int) -> Optional[dict[str, Any]]:
    return one("""SELECT plan_topic AS raw_text,plan_topic AS structured_summary FROM connection_intents
                  WHERE user_id=? AND status='active' AND trim(plan_topic)!='' AND (expires_at IS NULL OR expires_at>?)
                  ORDER BY created_at DESC,id DESC LIMIT 1""", (user_id, now_iso()))


def candidate_context(user_id: int, full_posts: bool = False, shared_posts_only: bool = False) -> dict[str, Any]:
    signals = query(
        """SELECT signal_type,label,evidence_summary,source_type,created_at,updated_at
        FROM profile_signals
        WHERE user_id=? AND confirmation_status='confirmed' AND COALESCE(source_type,'')!='noa_live_analysis'
        ORDER BY updated_at DESC, id DESC
        LIMIT 30""",
        (user_id,),
    )
    limit = "" if full_posts else "LIMIT 20"
    public_posts = "AND visibility='public_tags'" if PRODUCTION or shared_posts_only else ""
    posts = query(
        f"""SELECT id,text,original_url,posted_at,city,visibility,image_url,image_review,image_files,preview_source
        FROM social_posts WHERE user_id=? AND status='active' {public_posts}
        AND (image_review IS NULL OR image_review='approved')
        ORDER BY posted_at DESC, id DESC
        {limit}""",
        (user_id,),
    )
    return {
        "signals": [{key: value for key, value in signal.items() if key != "evidence_summary"} for signal in signals] if PRODUCTION else signals,
        "posts": [present_post(post) for post in posts],
        "gold_profile": None,
        "active_intent": active_intent_for_user(user_id),
    }


AVAILABLE_IDENTITY_SQL = demo_profiles.available_identity_sql("?")


DIRECTORY_QUERY = f"""
    SELECT u.id, u.username, u.is_test_account, {demo_profiles.PROFILE_NAME_SQL} AS display_name, p.avatar_url, p.bio,
           {demo_profiles.FIXTURE_ACCOUNT_SQL} AS is_demo,
           p.share_posts, p.accepts_online, p.show_city
    FROM users u JOIN user_profiles p ON p.user_id=u.id
    WHERE u.id!=? AND u.role='user' AND u.status='active' AND {AVAILABLE_IDENTITY_SQL}
    AND p.onboarding_completed=1 AND p.discoverable=1 AND p.show_name=1
    AND (?=0 OR (u.is_test_account=? AND p.terms_accepted_at IS NOT NULL AND p.age_confirmed=1))
    AND (?=0 OR u.email_verified_at IS NOT NULL)
    AND NOT EXISTS (SELECT 1 FROM blocks b WHERE
        (b.blocker_user_id=? AND b.blocked_user_id=u.id) OR (b.blocker_user_id=u.id AND b.blocked_user_id=?))
"""


def directory_parameters(user: dict[str, Any]) -> tuple:
    viewer_id = user["id"]
    return (viewer_id, int(demo_profiles_enabled()), int(PRODUCTION), user["is_test_account"],
            int(REQUIRE_EMAIL_VERIFICATION), viewer_id, viewer_id)


def directory_user(person_id: int, user: dict[str, Any]) -> Optional[dict[str, Any]]:
    return one(DIRECTORY_QUERY + " AND u.id=?", (*directory_parameters(user), person_id))


def directory_entry(row: Any) -> dict[str, Any]:
    return {
        **{key: row[key] for key in ("id", "username", "display_name", "avatar_url")},
        "is_demo": bool(row["is_demo"]),
    }


def can_view_shared_posts(owner_id: int, user: dict[str, Any]) -> bool:
    viewer_id = user["id"]
    if owner_id in unavailable_peer_ids(viewer_id):
        return False
    owner = one("SELECT share_posts FROM user_profiles WHERE user_id=?", (owner_id,))
    if not owner or not owner["share_posts"]:
        return False
    if directory_user(owner_id, user):
        return True
    connection = find_pair_connection(viewer_id, owner_id)
    if connection:
        details = connection_share_details(connection, owner_id)
        return details is None or any(field["key"] == "Name" for field in details)
    cards = query(
        """SELECT * FROM recommendations WHERE
        (source_user_id=? AND candidate_user_id=?) OR (source_user_id=? AND candidate_user_id=?) ORDER BY id DESC""",
        (viewer_id, owner_id, owner_id, viewer_id),
    )
    for card in cards:
        if not has_introduction_offer(card, viewer_id) or not is_current_introduction(card):
            continue
        details = offered_share_details(card, owner_id)
        if details is None or any(field["key"] == "Name" for field in details):
            return True
    return False


@app.get("/people/search", dependencies=[Depends(limit_auth)])
def search_people(q: str, user: dict[str, Any] = Depends(community_user)) -> list[dict[str, Any]]:
    term = q.strip().casefold()
    if not 2 <= len(term) <= 64:
        return []
    with db() as conn:
        conn.create_function("casefold", 1, lambda value: (value or "").casefold(), deterministic=True)
        rows = conn.execute(
            DIRECTORY_QUERY + f""" AND (instr(casefold(u.username),?)>0 OR instr(casefold({demo_profiles.PROFILE_NAME_SQL}),?)>0
            OR (p.show_signals=1 AND EXISTS (
                SELECT 1 FROM profile_signals s WHERE s.user_id=u.id AND s.confirmation_status='confirmed'
                  AND COALESCE(s.source_type,'')!='noa_live_analysis'
                  AND (s.expires_at IS NULL OR s.expires_at>?) AND instr(casefold(s.label),?)>0
            )) OR (p.show_intent=1 AND EXISTS (
                SELECT 1 FROM connection_intents i WHERE i.user_id=u.id AND i.status='active'
                  AND (i.expires_at IS NULL OR i.expires_at>?) AND instr(casefold(i.plan_topic),?)>0
            )))
            ORDER BY casefold(u.username)=? DESC, casefold(u.username), u.id LIMIT 25""",
            (*directory_parameters(user), term, term, now_iso(), term, now_iso(), term, term),
        ).fetchall()
    return [directory_entry(row) for row in rows]


@app.get("/discover/demo-people")
def discover_demo_people(user: dict[str, Any] = Depends(community_user)) -> list[dict[str, Any]]:
    if not demo_profiles_enabled():
        return []
    rows = query(
        DIRECTORY_QUERY + f" AND {demo_profiles.FIXTURE_ACCOUNT_SQL} ORDER BY u.id LIMIT 10",
        directory_parameters(user),
    )
    return [directory_entry(row) for row in rows]


@app.get("/discover/topics")
def discover_shared_topics(user: dict[str, Any] = Depends(community_user)) -> list[str]:
    people = query(DIRECTORY_QUERY + " LIMIT 200", directory_parameters(user))
    if not people:
        return []
    ids = [person["id"] for person in people]
    marks = ",".join("?" for _ in ids)
    rows = query(
        f"""SELECT label FROM (
            SELECT s.label FROM profile_signals s JOIN user_profiles p ON p.user_id=s.user_id
              WHERE s.user_id IN ({marks}) AND p.show_signals=1 AND s.confirmation_status='confirmed'
                AND COALESCE(s.source_type,'')!='noa_live_analysis'
                AND (s.expires_at IS NULL OR s.expires_at>?)
            UNION ALL
            SELECT i.plan_topic AS label FROM connection_intents i JOIN user_profiles p ON p.user_id=i.user_id
              WHERE i.user_id IN ({marks}) AND p.show_intent=1 AND i.status='active'
                AND (i.expires_at IS NULL OR i.expires_at>?)
        ) WHERE trim(label)!='' GROUP BY label ORDER BY COUNT(*) DESC,label LIMIT 8""",
        (*ids, now_iso(), *ids, now_iso()),
    )
    return [row["label"] for row in rows]


@app.get("/discover/editorial")
def discover_editorial(user: dict[str, Any] = Depends(community_user)) -> dict[str, Any]:
    interests = list(dict.fromkeys([*confirmed_match_tags(user["id"]), *user_tags(user["id"])]))[:40]
    wanted = set(interests)
    rows = query(
        f"""WITH directory AS ({DIRECTORY_QUERY} AND (?=1 OR u.is_test_account=0) ORDER BY u.is_test_account, u.id LIMIT 250),
        signals AS (
            SELECT s.user_id, s.label, s.normalized_label,
                ROW_NUMBER() OVER (PARTITION BY s.user_id ORDER BY s.id DESC) AS signal_rank
            FROM profile_signals s JOIN directory d ON d.id=s.user_id
            JOIN user_profiles p ON p.user_id=s.user_id
            WHERE p.show_signals=1 AND s.confirmation_status='confirmed' AND s.signal_type!='negative_interest'
              AND COALESCE(s.source_type,'')!='noa_live_analysis' AND (s.expires_at IS NULL OR s.expires_at>?)
        ) SELECT d.*, s.label, s.normalized_label FROM directory d
          LEFT JOIN signals s ON s.user_id=d.id AND s.signal_rank<=24""",
        (*directory_parameters(user), int(demo_profiles_enabled()), now_iso()),
    )
    people: dict[int, dict[str, Any]] = {}
    for row in rows:
        person = people.setdefault(row["id"], {
            **directory_entry(row), "bio": row["bio"] or "", "interests": [], "shared_interests": [],
        })
        if not row["label"]:
            continue
        label = row["label"]
        if label not in person["interests"]:
            person["interests"].append(label)
        if wanted.intersection(canonical_match_tags([row["normalized_label"] or label])) and label not in person["shared_interests"]:
            person["shared_interests"].append(label)
    picks = sorted(people.values(), key=lambda person: (bool(person["is_demo"]), -len(person["shared_interests"]), person["id"]))[:12]
    for person in picks:
        person["interests"] = person["interests"][:3]
        person["shared_interests"] = person["shared_interests"][:3]
    return {"interests": interests, "people": picks, "topics": discover_shared_topics(user)}


def matchable_post_tags(conn: sqlite3.Connection, user_ids: list[int]) -> dict[int, set[str]]:
    """Read only topics from opted-in, currently shared posts."""
    if not user_ids:
        return {}
    marks = ",".join("?" for _ in user_ids)
    rows = conn.execute(f"""WITH eligible AS (
        SELECT s.user_id,s.text, ROW_NUMBER() OVER (PARTITION BY s.user_id ORDER BY s.id DESC) AS recency
        FROM social_posts s JOIN user_profiles p ON p.user_id=s.user_id
        JOIN discovery_preferences d ON d.user_id=s.user_id
        WHERE s.user_id IN ({marks}) AND p.discoverable=1 AND p.show_name=1 AND p.share_posts=1
          AND d.use_shared_posts_for_matching=1 AND s.is_used_for_profile=1
          AND s.status='active' AND s.visibility='public_tags'
          AND (s.image_review='approved' OR (s.image_review IS NULL AND COALESCE(s.image_url,'')=''))
    ) SELECT user_id,text FROM eligible WHERE recency<=8""", user_ids)
    tags: dict[int, set[str]] = {}
    for row in rows:
        tags.setdefault(row["user_id"], set()).update(keywords(row["text"] or ""))
    return tags


@app.get("/home/people")
def home_people(user: dict[str, Any] = Depends(community_user), limit: int = 12) -> dict[str, Any]:
    if not 1 <= limit <= 240:
        raise HTTPException(422, "People page is unavailable")
    with closing(db()) as conn:
        settings = activity_ranking.get_preferences(conn, user["id"])
        candidates = conn.execute(DIRECTORY_QUERY + """ AND p.accepts_online=1
            AND NOT EXISTS (SELECT 1 FROM connections c WHERE c.status!='closed'
                AND ((c.user_a_id=? AND c.user_b_id=u.id) OR (c.user_b_id=? AND c.user_a_id=u.id)))
            ORDER BY u.is_test_account,u.id DESC LIMIT 240""",
            (*directory_parameters(user), user["id"], user["id"])).fetchall()
        demo_people = [row for row in candidates if row["is_demo"]]
        research_accounts = {row["user_id"] for row in conn.execute("SELECT user_id FROM demo_research_imports")} if demo_people else set()
        demo_people.sort(key=lambda row: row["id"] not in research_accounts)
        examples = [{**directory_entry(row), "bio": row["bio"] or "", "research_preview": row["id"] in research_accounts}
                    for row in demo_people[:6]]
        people = [row for row in candidates if not row["is_demo"] and row["is_test_account"] == user["is_test_account"]]
        if not settings["personalize"] or not people:
            return {"items": [], "examples": examples, "has_more": False}
        wanted = set(canonical_match_tags([*settings["interests"], *user_tags(user["id"]),
                                          *confirmed_match_tags(user["id"])]))
        own_preferences = introduction_preferences(user["id"])
        if own_preferences["enabled"]:
            wanted.update(canonical_match_tags([*own_preferences["topics"], *own_preferences["activities"]]))
        if not wanted:
            return {"items": [], "examples": examples, "has_more": False}
        ids = [row["id"] for row in people]
        marks = ",".join("?" for _ in ids)
        visible = conn.execute(f"""
            SELECT s.user_id,s.normalized_label AS label FROM profile_signals s
            JOIN user_profiles p ON p.user_id=s.user_id
            WHERE s.user_id IN ({marks}) AND p.show_signals=1 AND s.confirmation_status='confirmed'
              AND s.signal_type!='negative_interest' AND COALESCE(s.source_type,'')!='noa_live_analysis'
              AND (s.expires_at IS NULL OR s.expires_at>?)
            UNION SELECT f.user_id,f.interest_slug FROM interest_follows f JOIN user_profiles p ON p.user_id=f.user_id
            WHERE f.user_id IN ({marks}) AND p.show_signals=1
        """, (*ids, now_iso(), *ids)).fetchall()
        tags: dict[int, list[str]] = {}
        for signal in visible:
            tags.setdefault(signal["user_id"], []).append(signal["label"])
        post_tags = matchable_post_tags(conn, ids)
        offered = {row["user_id"]: row for row in conn.execute(
            f"SELECT user_id,topics,activities,circle FROM introduction_preferences WHERE enabled=1 AND user_id IN ({marks})", ids)}
        ranked = []
        for person in people:
            person_id = person["id"]
            prefs = offered.get(person_id)
            if (own_preferences["circle"] or (prefs and prefs["circle"])) and (
                own_preferences["circle"] != (prefs["circle"] if prefs else "")
            ):
                continue
            shared = wanted & set(canonical_match_tags(tags.get(person_id, [])))
            from_posts = wanted & post_tags.get(person_id, set())
            proposed = set(canonical_match_tags(decode_json(prefs["topics"], []) + decode_json(prefs["activities"], []))) if prefs else set()
            preference_overlap = wanted & proposed
            if not (shared or from_posts or preference_overlap):
                continue
            interests = sort_match_tags(shared)[:3]
            reason = (f"You both enjoy {english_list(interests, '')}." if interests else
                      "Their shared moments touch on things you enjoy." if from_posts else "You’re open to similar plans.")
            ranked.append((len(shared) * 3 + len(preference_overlap) * 2 + len(from_posts), person,
                           {**directory_entry(person), "bio": person["bio"] or "", "shared_interests": interests,
                            "reason": reason}))
        ranked.sort(key=lambda item: (-item[0], -item[1]["id"]))
        page = ranked[:limit]
        for _, person, result in page:
            if person["share_posts"]:
                post = conn.execute("""SELECT id,text,image_review FROM social_posts
                    WHERE user_id=? AND status='active' AND visibility='public_tags'
                      AND (image_review='approved' OR (image_review IS NULL AND COALESCE(image_url,'')='' AND trim(text)!=''))
                    ORDER BY (image_review='approved') DESC,id DESC LIMIT 1""", (person["id"],)).fetchone()
                if post:
                    result["moment"] = {"id": post["id"], "text": (post["text"] or "")[:160],
                                        "image_url": f"/posts/{post['id']}/photo" if post["image_review"] == "approved" else None}
        return {"items": [result for _, _, result in page], "examples": examples, "has_more": limit < len(ranked)}


def community_interest_words(interest: str) -> tuple[str, ...]:
    term = interest.strip().casefold()
    known = {
        "coffee": ("coffee", "café", "cafe", "咖啡"),
        "exhibitions": ("exhibition", "gallery", "galleries", "museum", "art show", "展览", "美术馆", "博物馆"),
        "cycling": ("cycling", "bicycle", "bike", "biking", "骑行", "单车"),
        "music": ("music", "concert", "vinyl", "gig", "音乐", "演出"),
        "travel": ("travel", "city exploration", "road trip", "旅行", "城市探索"),
    }
    return known.get(activities.interest_key(term), (term,))


@app.get("/interests/{interest}/people")
def interest_people(interest: str, user: dict[str, Any] = Depends(community_user)) -> list[dict[str, Any]]:
    slug = activities.valid_interest(interest[:100])
    words = community_interest_words(interest)
    now = now_iso()
    with db() as conn:
        conn.create_function("matches_interest", 1, lambda label: any(
            topic_term_matches(word, (label or "").casefold()) for word in words
        ), deterministic=True)
        rows = conn.execute(DIRECTORY_QUERY + """
            AND (EXISTS (SELECT 1 FROM activities a WHERE a.host_id=u.id AND a.interest_slug=?
                AND a.visibility='public' AND a.cancelled_at IS NULL AND a.removed_at IS NULL AND a.ends_at>?
                AND NOT EXISTS (SELECT 1 FROM activity_exclusions x WHERE x.activity_id=a.id AND x.user_id=?))
                OR (p.show_signals=1 AND (EXISTS (SELECT 1 FROM interest_follows f
                        WHERE f.user_id=u.id AND f.interest_slug=?)
                    OR EXISTS (SELECT 1 FROM profile_signals s WHERE s.user_id=u.id
                        AND s.confirmation_status='confirmed' AND s.signal_type!='negative_interest'
                        AND COALESCE(s.source_type,'')!='noa_live_analysis'
                        AND (s.expires_at IS NULL OR s.expires_at>?) AND matches_interest(s.label)))))
            ORDER BY u.is_test_account, u.id LIMIT 25""", (*directory_parameters(user), slug, now, user["id"], slug, now)).fetchall()
    return [directory_entry(row) for row in rows]


@app.get("/feed")
def home_feed(user: dict[str, Any] = Depends(community_user), interest: str = "", include_self: bool = False,
              sort: Literal["recent", "for_you"] = "recent", connections_only: bool = False) -> list[dict[str, Any]]:
    term = interest.strip().casefold()
    if len(term) > 100:
        raise HTTPException(422, "Keep the interest under 100 characters")
    words = community_interest_words(term)
    with db() as conn:
        conn.create_function("matches_interest", 1, lambda caption: not term or any(
            topic_term_matches(word, (caption or "").casefold()) for word in words
        ), deterministic=True)
        rows = conn.execute(
            f"""WITH directory AS ({DIRECTORY_QUERY}
            UNION ALL
            SELECT u.id, u.username, u.is_test_account, {demo_profiles.PROFILE_NAME_SQL}, p.avatar_url, p.bio,
                {demo_profiles.FIXTURE_ACCOUNT_SQL} AS is_demo, p.share_posts, p.accepts_online, p.show_city
            FROM users u JOIN user_profiles p ON p.user_id=u.id WHERE ?=1 AND u.id=?),
        shared AS (
            SELECT post.id, post.text, post.posted_at, post.image_review, post.preview_source,
                person.id AS author_id, person.username, person.display_name, person.avatar_url, person.is_test_account, person.is_demo,
                CASE WHEN ?=1 AND EXISTS (SELECT 1 FROM connections c WHERE c.status='active'
                    AND ((c.user_a_id=? AND c.user_b_id=person.id) OR (c.user_b_id=? AND c.user_a_id=person.id)))
                    THEN 1 ELSE 0 END AS from_connection,
                ROW_NUMBER() OVER (PARTITION BY person.id ORDER BY post.id DESC) AS author_rank
            FROM directory person JOIN social_posts post ON post.user_id=person.id
            WHERE person.share_posts=1 AND post.status='active' AND post.visibility='public_tags'
              AND (post.image_review='approved' OR (COALESCE(post.image_url,'')='' AND TRIM(post.text)!=''))
              AND matches_interest(post.text)
        )
        SELECT * FROM shared WHERE author_rank<=2 AND (?=0 OR from_connection=1)
        ORDER BY is_test_account, from_connection DESC, id DESC LIMIT 16""",
            (*directory_parameters(user), int(include_self), user["id"], int(sort == "for_you" or connections_only),
             user["id"], user["id"], int(connections_only)),
        ).fetchall()
    return [
        {"id": row["id"], "text": row["text"], "posted_at": row["posted_at"], "preview_source": row["preview_source"],
         "image_url": f"/posts/{row['id']}/photo" if row["image_review"] == "approved" else None,
         "author": directory_entry({**dict(row), "id": row["author_id"]})}
        for row in rows
    ]


@app.get("/people/{person_id}")
def directory_profile(person_id: int, user: dict[str, Any] = Depends(community_user)) -> dict[str, Any]:
    person = directory_user(person_id, user)
    if not person:
        raise HTTPException(404, "Profile not found")
    context = candidate_context(person_id, shared_posts_only=True) if person["share_posts"] else {}
    _, context = redact_public_profile({"profile": {"show_city": person.pop("show_city")}}, context)
    interests = query("""SELECT DISTINCT s.label FROM profile_signals s
        JOIN user_profiles p ON p.user_id=s.user_id WHERE s.user_id=? AND p.show_signals=1
        AND s.confirmation_status='confirmed' AND s.signal_type!='negative_interest'
        AND COALESCE(s.source_type,'')!='noa_live_analysis' AND (s.expires_at IS NULL OR s.expires_at>?)
        ORDER BY s.label LIMIT 12""", (person_id, now_iso()))
    relation = relationship_for(user["id"], person_id)
    connection = find_pair_connection(user["id"], person_id) if relation == "connected" else None
    post_count = one("""SELECT COUNT(*) AS count FROM social_posts WHERE user_id=? AND status='active'
        AND visibility='public_tags' AND (image_review IS NULL OR image_review='approved')""", (person_id,))["count"] if person["share_posts"] else 0
    connection_count = one("""SELECT COUNT(*) AS count FROM connections c JOIN users peer
        ON peer.id=CASE WHEN c.user_a_id=? THEN c.user_b_id ELSE c.user_a_id END
        WHERE (c.user_a_id=? OR c.user_b_id=?) AND c.status='active' AND peer.status='active'
        AND (?=0 OR peer.is_test_account=?)
        AND NOT EXISTS (SELECT 1 FROM blocks b
            WHERE (b.blocker_user_id=? AND b.blocked_user_id=peer.id) OR (b.blocker_user_id=peer.id AND b.blocked_user_id=?))
        """, (person_id, person_id, person_id, int(PRODUCTION), person["is_test_account"], user["id"], user["id"]))["count"]
    own_interests = canonical_match_tags([*user_tags(user["id"]), *confirmed_match_tags(user["id"]),
        *[row["interest_slug"] for row in query("SELECT interest_slug FROM interest_follows WHERE user_id=?", (user["id"],))]])
    shared_interests = [row["label"] for row in interests if set(own_interests) & set(canonical_match_tags([row["label"]]))]
    return {
        **directory_entry(person), "bio": person["bio"], "accepts_online": person["accepts_online"],
        "posts": context.get("posts", []), "relationship": relation, "interests": [item["label"] for item in interests],
        "connection_id": connection["id"] if connection and connection["status"] == "active" else None,
        "post_count": post_count, "connection_count": connection_count, "shared_interests": shared_interests,
        "research_preview": bool(person["is_demo"]) and has_research_preview(person_id),
    }


def directory_introduction_id(person_id: int, user: dict[str, Any]) -> int:
    person = directory_user(person_id, user)
    if not person:
        raise HTTPException(404, "Profile not found")
    if not person["accepts_online"] or not me(user)["profile"].get("accepts_online"):
        raise HTTPException(409, "Both people must be open to introductions")
    source_id = user["id"]
    timestamp = now_iso()
    with db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute(
            """SELECT id FROM recommendations WHERE source_user_id=? AND candidate_user_id=?
            AND source_intent_id IS NULL AND status!='stale' AND expires_at>? ORDER BY id DESC LIMIT 1""",
            (source_id, person_id, timestamp),
        ).fetchone()
        rec_id = row["id"] if row else conn.execute(
            """INSERT INTO recommendations(source_user_id,candidate_user_id,
            directional_score_source_to_candidate,directional_score_candidate_to_source,reciprocal_score,
            reason_for_source,reason_for_candidate,evidence_json,status,created_at,expires_at)
            VALUES(?,?,0,0,0,?,?,?,'new',?,?)""",
            (source_id, person_id, "An introduction you started in People.", "This person found you in People.",
             "{}", timestamp, (datetime.now(timezone.utc) + timedelta(days=7)).isoformat()),
        ).lastrowid
    return rec_id


@app.post("/people/{person_id}/prepare-introduction")
def prepare_directory_intro(person_id: int, user: dict[str, Any] = Depends(community_user)) -> dict[str, Any]:
    rec_id = directory_introduction_id(person_id, user)
    return {"recommendation": get_recommendation(rec_id, user)}


@app.post("/people/{person_id}/interest")
def start_directory_intro(person_id: int, user: dict[str, Any] = Depends(community_user)) -> dict[str, Any]:
    return decide_recommendation(directory_introduction_id(person_id, user), DecisionIn(decision="interested"), user)


def relationship_for(viewer_id: int, other_id: int) -> str:
    if find_pair_connection(viewer_id, other_id):
        return "connected"
    leaned = one(
        """SELECT d.id FROM recommendation_decisions d
        JOIN recommendations r ON r.id=d.recommendation_id
        WHERE d.user_id=? AND d.decision='interested'
          AND r.status!='stale' AND (r.expires_at IS NULL OR r.expires_at>?)
          AND NOT EXISTS (SELECT 1 FROM recommendation_decisions newer WHERE newer.recommendation_id=r.id
                          AND newer.user_id=d.user_id AND newer.id>d.id)
          AND ((r.source_user_id=? AND r.candidate_user_id=?) OR (r.source_user_id=? AND r.candidate_user_id=?))
        LIMIT 1""",
        (viewer_id, now_iso(), viewer_id, other_id, other_id, viewer_id),
    )
    if leaned:
        return "one_way"
    return "open"


def unavailable_peer_ids(user_id: int) -> set[int]:
    hidden = query(
        f"""SELECT blocked_user_id AS id FROM blocks WHERE blocker_user_id=?
        UNION SELECT blocker_user_id FROM blocks WHERE blocked_user_id=?
        UNION SELECT u.id FROM users u WHERE u.status!='active' OR (?=1 AND u.email_verified_at IS NULL)
            OR NOT ({AVAILABLE_IDENTITY_SQL})""",
        (user_id, user_id, int(REQUIRE_EMAIL_VERIFICATION), int(demo_profiles_enabled())),
    )
    return {int(row["id"]) for row in hidden}


def recommendation_peer(rec: dict[str, Any], user_id: int) -> int:
    return int(rec["source_user_id"] if user_id == rec["candidate_user_id"] else rec["candidate_user_id"])


def redact_public_profile(person: dict[str, Any], context: dict[str, Any]) -> tuple[dict[str, Any], dict[str, Any]]:
    person = dict(person)
    profile = dict(person.get("profile") or {})
    context = dict(context)
    person["email"] = ""
    if not _pref_on(profile.get("show_name")):
        profile["display_name"] = ""
        profile["name_hidden"] = 1
        person["username"] = ""
    if not _pref_on(profile.get("show_city")):
        profile["city"] = ""
        profile["city_hidden"] = 1
        context["posts"] = [{**post, "city": ""} for post in context.get("posts") or []]
    if not _pref_on(profile.get("show_intent")):
        context["active_intent"] = None
    if not _pref_on(profile.get("show_signals")):
        profile["signals_hidden"] = 1
        context["signals"] = []
    if not _pref_on(profile.get("share_posts")):
        context["posts"] = []
    person["profile"] = profile
    return person, context


def redact_introduction_profile(person: dict[str, Any], context: dict[str, Any], details: list[dict[str, str]]) -> tuple[dict[str, Any], dict[str, Any]]:
    values = {field["key"]: field["value"] for field in details}
    profile = dict(person.get("profile") or {})
    for key, flag in (("Name", "show_name"), ("City", "show_city"),
                      ("Current intent", "show_intent"), ("Confirmed signals", "show_signals")):
        if key not in values:
            profile[flag] = 0
    if "Name" not in values:
        profile.update(avatar_url="", bio="", share_posts=0)
    context = {**context, "gold_profile": None}
    if "Current intent" in values:
        context["active_intent"] = {"raw_text": values["Current intent"], "structured_summary": values["Current intent"]}
    if "Confirmed signals" in values:
        context["signals"] = [{"label": values["Confirmed signals"], "signal_type": "confirmed_interests"}]
    return redact_public_profile({**person, "profile": profile}, context)


class IntroductionPreferencesIn(BaseModel):
    enabled: bool = False
    topics: list[str] = Field(default_factory=list, max_length=12)
    activities: list[str] = Field(default_factory=list, max_length=12)
    availability: str = Field(default="", max_length=120)
    location: str = Field(default="", max_length=100)
    circle: str = Field(default="", max_length=32)


class IntroductionResponseIn(BaseModel):
    decision: Literal["accept", "decline"]
    revision: Optional[str] = None
    share_fields: Optional[list[str]] = Field(default=None, max_length=5)


def init_social_experience(conn: sqlite3.Connection) -> None:
    conn.execute("""CREATE TABLE IF NOT EXISTS introduction_preferences (
        user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        enabled INTEGER NOT NULL, topics TEXT NOT NULL, activities TEXT NOT NULL,
        availability TEXT NOT NULL, location TEXT NOT NULL, circle TEXT NOT NULL, updated_at TEXT NOT NULL
    )""")
    conn.execute("""CREATE TABLE IF NOT EXISTS introduction_consents (
        recommendation_id INTEGER NOT NULL, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        fields TEXT NOT NULL, revision TEXT NOT NULL, created_at TEXT NOT NULL,
        PRIMARY KEY(recommendation_id, user_id)
    )""")
    conn.execute("""CREATE TABLE IF NOT EXISTS social_events (
        intent_id INTEGER NOT NULL REFERENCES connection_intents(id) ON DELETE CASCADE,
        event TEXT NOT NULL, scope_id INTEGER NOT NULL, created_at TEXT NOT NULL,
        PRIMARY KEY(intent_id, event, scope_id)
    )""")
    conn.execute("""CREATE TABLE IF NOT EXISTS plan_match_scans (
        intent_id INTEGER PRIMARY KEY REFERENCES connection_intents(id) ON DELETE CASCADE,
        checked_at TEXT NOT NULL
    )""")
    conn.execute("""CREATE TABLE IF NOT EXISTS connection_plan_credits (
        connection_id INTEGER NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
        intent_id INTEGER NOT NULL REFERENCES connection_intents(id) ON DELETE CASCADE,
        PRIMARY KEY(connection_id,intent_id)
    )""")
    fields = {row["name"] for row in conn.execute("PRAGMA table_info(messages)")}
    if "origin" not in fields:
        conn.execute("ALTER TABLE messages ADD COLUMN origin TEXT NOT NULL DEFAULT 'user'")
    fields = {row["name"] for row in conn.execute("PRAGMA table_info(connections)")}
    for name, sql_type in (("share_a_revision", "TEXT"), ("share_b_revision", "TEXT"), ("share_a_rec_id", "INTEGER"), ("share_b_rec_id", "INTEGER")):
        if name not in fields:
            conn.execute(f"ALTER TABLE connections ADD COLUMN {name} {sql_type}")


def introduction_preferences(user_id: int) -> dict[str, Any]:
    row = one("SELECT * FROM introduction_preferences WHERE user_id=?", (user_id,))
    if not row:
        return IntroductionPreferencesIn().model_dump()
    return {
        "enabled": bool(row["enabled"]), "topics": decode_json(row["topics"], []),
        "activities": decode_json(row["activities"], []), "availability": row["availability"],
        "location": row["location"], "circle": row["circle"],
    }


@app.get("/me/introductions")
def my_introduction_preferences(user: dict[str, Any] = Depends(community_user)) -> dict[str, Any]:
    return introduction_preferences(user["id"])


@app.put("/me/introductions")
def save_introduction_preferences(body: IntroductionPreferencesIn, user: dict[str, Any] = Depends(community_user)) -> dict[str, Any]:
    topics = list(dict.fromkeys(value.strip() for value in body.topics if value.strip()))
    activities = list(dict.fromkeys(value.strip() for value in body.activities if value.strip()))
    if any(len(value) > 64 for value in topics + activities):
        raise HTTPException(422, "Keep each topic or activity under 64 characters")
    circle = body.circle.strip().lower()
    if circle and not re.fullmatch(r"[a-z0-9][a-z0-9-]{1,31}", circle):
        raise HTTPException(422, "Enter a circle code using letters, numbers, or hyphens")
    if body.enabled and not (topics or activities):
        raise HTTPException(422, "Choose a topic or activity for introductions")
    moderate_text(*topics, *activities, body.availability, body.location)
    execute(
        """INSERT INTO introduction_preferences(user_id,enabled,topics,activities,availability,location,circle,updated_at)
        VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET enabled=excluded.enabled,topics=excluded.topics,
        activities=excluded.activities,availability=excluded.availability,location=excluded.location,
        circle=excluded.circle,updated_at=excluded.updated_at""",
        (user["id"], int(body.enabled), encode_json(topics), encode_json(activities), body.availability.strip(),
         body.location.strip(), circle, now_iso()),
    )
    return introduction_preferences(user["id"])


def record_social_event(event: str, intent_id: Optional[int], recommendation_id: Optional[int] = None, connection_id: Optional[int] = None) -> None:
    if not intent_id:
        return
    execute(
        """INSERT OR IGNORE INTO social_events(intent_id,event,scope_id,created_at)
        SELECT i.id,?,?,? FROM connection_intents i JOIN users u ON u.id=i.user_id
        WHERE i.id=? AND u.is_test_account=0 AND u.role='user'""",
        (event, connection_id or recommendation_id or 0, now_iso(), intent_id),
    )


def social_funnel() -> dict[str, Any]:
    counts = one("""
        WITH cohorts AS (
            SELECT e.intent_id, i.user_id, julianday(e.created_at) AS started
            FROM social_events e JOIN connection_intents i ON i.id=e.intent_id
            JOIN users u ON u.id=i.user_id
            WHERE e.event='intent_confirmed' AND u.role='user' AND u.is_test_account=0
        ),
        reached AS (
            SELECT c.user_id, c.started, e.event FROM cohorts c JOIN social_events e ON e.intent_id=c.intent_id
            WHERE julianday(e.created_at) BETWEEN c.started AND c.started+7
        )
        SELECT (SELECT COUNT(DISTINCT user_id) FROM cohorts) AS intent_confirmed,
            COUNT(DISTINCT CASE WHEN event='candidate_found' THEN user_id END) AS candidate_found,
            COUNT(DISTINCT CASE WHEN event='introduction_offered' THEN user_id END) AS introduction_offered,
            COUNT(DISTINCT CASE WHEN event='mutual_acceptance' THEN user_id END) AS mutual_acceptance,
            COUNT(DISTINCT CASE WHEN event='conversation_started' THEN user_id END) AS conversation_started,
            COUNT(DISTINCT CASE WHEN event='two_way_conversation' THEN user_id END) AS two_way_conversation,
            COUNT(DISTINCT CASE WHEN started<=julianday('now')-7 THEN user_id END) AS cohort_users_7d,
            COUNT(DISTINCT CASE WHEN started<=julianday('now')-7 AND event='two_way_conversation' THEN user_id END)
                AS cohort_connected_7d
        FROM reached
    """)
    denominator = counts["cohort_users_7d"]
    return {
        **counts, "meaningful_connection_rate_7d": counts["cohort_connected_7d"] / denominator if denominator else None,
        "window_days": 7,
    }


@app.get("/admin/social-funnel")
def get_social_funnel(_: dict[str, Any] = Depends(admin_user)) -> dict[str, Any]:
    return social_funnel()


@app.get("/notifications")
def list_social_notifications(user: dict[str, Any] = Depends(community_user)) -> list[dict[str, Any]]:
    return recent_notifications(user)


def recent_notifications(user: dict[str, Any], *, introductions_only: bool = False) -> list[dict[str, Any]]:
    with activity_service.transaction() as conn:
        return list(islice(notifications.visible_notices(conn, activity_service, user, verified=REQUIRE_EMAIL_VERIFICATION,
                                                        introductions_only=introductions_only), 50))


def notify_introduction(user_id: int, kind: str, rec_id: int) -> None:
    with activity_service.transaction(write=True) as conn:
        notifications.record_introduction(conn, user_id, kind, rec_id, now_iso())


def recommendation_payload(rec: dict[str, Any], viewer_id: Optional[int] = None, full_context: bool = False) -> dict[str, Any]:
    other_id = rec["candidate_user_id"]
    viewer_side = "source"
    if viewer_id == rec["candidate_user_id"]:
        other_id = rec["source_user_id"]
        viewer_side = "candidate"
    other = public_user(one("SELECT * FROM users WHERE id=?", (other_id,)))
    relationship = relationship_for(viewer_id, int(other_id)) if viewer_id else "open"
    context = candidate_context(other_id, full_context, shared_posts_only=True)
    connection = find_pair_connection(viewer_id, other_id) if relationship == "connected" and viewer_id else None
    shared_details = connection_share_details(connection, other_id) if connection else offered_share_details(rec, other_id)
    stored_evidence = decode_json(rec["evidence_json"], {})
    evidence = stored_evidence if isinstance(stored_evidence, dict) else {}
    if shared_details is not None:
        other, context = redact_introduction_profile(other, context, shared_details)
    else:
        other, context = redact_public_profile(other, context)
    if other["profile"].get("signals_hidden") or not _pref_on(other["profile"].get("show_intent")):
        evidence = {**evidence, "shared_tags": []}
    if "candidate_plan_id" in evidence:
        other_flags = other.get("profile", {})
        viewer_flags = one("SELECT show_intent,show_signals FROM user_profiles WHERE user_id=?", (viewer_id,)) or {}
        can_share_plans = bool(other_flags.get("show_intent") and viewer_flags.get("show_intent"))
        can_share_tags = bool(other_flags.get("show_intent") or (shared_details and
                              any(field["key"] == "Introduction topics" for field in shared_details))) and bool(viewer_flags.get("show_intent"))
        tags = evidence.get("shared_tags", []) if can_share_tags else []
        shared_time = str(evidence.get("shared_time") or "") if can_share_plans else ""
        evidence = {"shared_tags": tags, "shared_time": shared_time}
        reason = f"You both expressed interest in {topic_phrase(tags, 3)}." if tags else "Your interests fit a plan or an introduction preference each of you set."
        rec = {**rec, "reason_for_source": reason, "reason_for_candidate": reason,
               "why_now": f"Your plans overlap around {shared_time}." if shared_time else "An active plan or open introduction preference brought you together."}
    else:
        evidence = {key: value for key, value in evidence.items() if key not in {"candidate_intent", "source_intent"}}
        if shared_details is not None or (PRODUCTION and not _pref_on(other["profile"].get("show_intent"))):
            evidence = {"shared_tags": []}
            reason = "You have a possible introduction through Weave."
            rec = {**rec, "reason_for_source": reason, "reason_for_candidate": reason, "why_now": None, "mismatch_note": None}
    public_intent = context.get("active_intent")
    if public_intent and public_intent.get("plan_title"):
        fields = plan_match_fields(public_intent)
        context = {**context, "active_intent": {"raw_text": fields["topic"], "structured_summary": fields["topic"]}}
    opening = f"What first got you interested in {evidence['shared_tags'][0]}?" if evidence.get("shared_tags") else "What have you been enjoying lately?"
    return {
        **rec,
        "viewer_side": viewer_side,
        "evidence_json": evidence,
        "candidate": other,
        "candidate_context": context,
        "shared_details": shared_details or [],
        "reason_for_viewer": rec["reason_for_candidate"] if viewer_side == "candidate" else rec["reason_for_source"],
        "reason_for_other": rec["reason_for_source"] if viewer_side == "candidate" else rec["reason_for_candidate"],
        "relationship": relationship,
        "connection_id": connection["id"] if connection else None,
        "conversation_starter": opening,
    }


def active_social_plans(user_id: int, intent_id: Optional[int] = None) -> list[dict[str, Any]]:
    sql = """SELECT * FROM connection_intents WHERE user_id=? AND status='active'
             AND (expires_at IS NULL OR expires_at>?)"""
    if intent_id is not None:
        return query(sql + " AND id=?", (user_id, now_iso(), intent_id))
    return query(sql + " ORDER BY updated_at DESC,id DESC", (user_id, now_iso()))


def invalidate_plan_introductions(intent_id: int, conn: Optional[sqlite3.Connection] = None) -> None:
    sql = """UPDATE recommendations SET status='stale' WHERE status IN ('new','active')
             AND (source_intent_id=? OR (json_valid(evidence_json) AND json_extract(evidence_json,'$.candidate_plan_id')=?))"""
    if conn is not None:
        conn.execute(sql, (intent_id, intent_id))
    else:
        execute(sql, (intent_id, intent_id))


def matching_scope(value: str) -> str:
    normalized = unicodedata.normalize("NFKC", value or "").casefold()
    for source, target in (
        ("周一", "monday"), ("周二", "tuesday"), ("周三", "wednesday"), ("周四", "thursday"),
        ("周五", "friday"), ("周六", "saturday"), ("周日", "sunday"), ("周天", "sunday"),
        ("上午", "morning"), ("下午", "afternoon"), ("晚上", "evening"), ("线上", "online"),
    ):
        normalized = normalized.replace(source, f" {target} ")
    return " ".join(normalized.split())


def scope_compatible(wanted: str, offered: str) -> bool:
    wanted, offered = matching_scope(wanted), matching_scope(offered)
    if not wanted or not offered or wanted == offered:
        return True
    # Whole phrases let "Saturday" align with "Saturday afternoon" without accepting other days.
    return f" {wanted} " in f" {offered} " or f" {offered} " in f" {wanted} "


def candidate_match(source: dict[str, Any], candidate_id: int, private_interests: set[str], circle: str) -> Optional[dict[str, Any]]:
    profile = introduction_preferences(candidate_id)
    if (circle or profile["circle"]) and circle != profile["circle"]:
        return None
    source_fields = plan_match_fields(source)
    topic_tags = set(canonical_match_tags(keywords(source_fields["topic"]))) or set(decode_json(source["target_topics"], []))
    source_tags = topic_tags
    for candidate in active_social_plans(candidate_id):
        fields = plan_match_fields(candidate)
        tags = source_tags & set(canonical_match_tags(decode_json(candidate["target_topics"], []) + keywords(fields["topic"])))
        if tags and all(scope_compatible(source_fields[key], fields[key]) for key in ("time_window", "location")):
            shared_time = fields["time_window"] if fields["time_window"] and source_fields["time_window"] else ""
            return {"tags": sort_match_tags(tags), "time": shared_time, "plan_id": candidate["id"],
                    "affinity": len(private_interests & set(decode_json(candidate["target_topics"], [])))}
    if not profile["enabled"]:
        return None
    for key, wanted in (("availability", source_fields["time_window"]), ("location", source_fields["location"])):
        if profile[key] and (not wanted or not scope_compatible(wanted, profile[key])):
            return None
    offered = set(canonical_match_tags([tag for item in profile["topics"] + profile["activities"] for tag in [item, *keywords(item)]]))
    tags = source_tags & offered
    if not tags:
        return None
    return {"tags": sort_match_tags(tags), "time": "", "plan_id": None, "affinity": len(private_interests & offered)}


def is_current_introduction(rec: dict[str, Any]) -> bool:
    if rec["status"] == "stale" or (rec["expires_at"] and rec["expires_at"] <= now_iso()):
        return False
    if rec["status"] == "mutual_interest" or not rec.get("source_intent_id"):
        return True
    plans = active_social_plans(rec["source_user_id"], rec["source_intent_id"])
    if not plans:
        return False
    evidence = decode_json(rec["evidence_json"], {})
    if isinstance(evidence, dict) and "candidate_plan_id" in evidence:
        circle = introduction_preferences(rec["source_user_id"])["circle"]
        return candidate_match(plans[0], rec["candidate_user_id"], set(), circle) is not None
    return True


@app.post("/recommendations/generate")
def generate_recommendations(user: dict[str, Any] = Depends(community_user), intent_id: Optional[int] = None) -> dict[str, Any]:
    plans = active_social_plans(user["id"], intent_id)
    if not plans:
        raise HTTPException(400, "Publish an active social plan first")
    plan = plans[0]
    source_id = user["id"]
    circle = introduction_preferences(source_id)["circle"]
    excluded = linked_user_ids(source_id) | waiting_user_ids(source_id) | unavailable_peer_ids(source_id)
    candidates = query(
        f"""SELECT u.id,u.is_test_account FROM users u JOIN user_profiles p ON p.user_id=u.id
           WHERE u.id!=? AND u.status='active' AND u.role='user' AND p.onboarding_completed=1
           AND {AVAILABLE_IDENTITY_SQL}
           AND IFNULL(p.accepts_online,1)=1
           AND (?=0 OR (u.is_test_account=? AND p.terms_accepted_at IS NOT NULL AND p.age_confirmed=1))
           AND (?=0 OR u.email_verified_at IS NOT NULL)
           ORDER BY EXISTS(SELECT 1 FROM introduction_preferences ip WHERE ip.user_id=u.id AND ip.enabled=1) DESC,u.updated_at DESC
           LIMIT 180""",
        (source_id, int(demo_profiles_enabled()), int(PRODUCTION), user["is_test_account"], int(REQUIRE_EMAIL_VERIFICATION)),
    )
    private_interests = set(confirmed_match_tags(source_id))
    whole_pool = []
    for peer in candidates:
        peer_id = peer["id"]
        if peer_id in excluded:
            continue
        evidence = candidate_match(plan, peer_id, private_interests, circle)
        if evidence:
            whole_pool.append((peer, evidence))
    with closing(db()) as conn:
        shared_post_topics = matchable_post_tags(conn, [peer["id"] for peer, _ in whole_pool])
    requested_topics = private_interests | set(canonical_match_tags(decode_json(plan["target_topics"], [])))
    whole_pool.sort(key=lambda item: (
        not item[0]["is_test_account"], bool(item[1]["time"]), len(item[1]["tags"]), item[1]["affinity"],
        len(requested_topics & shared_post_topics.get(item[0]["id"], set())),
    ), reverse=True)
    created = []
    for peer, evidence in whole_pool:
        if len(created) == 5:
            break
        peer_id = peer["id"]
        tags = evidence["tags"]
        headline = topic_phrase(tags, 3)
        score = min(1.0, 0.46 + 0.12 * len(tags) + 0.08 * bool(evidence["time"]))
        timestamp = now_iso()
        expiry = min(plan["expires_at"] or "9999", (datetime.now(timezone.utc) + timedelta(days=7)).isoformat())
        reason = f"You both expressed interest in {headline}."
        timing = f"Your plans overlap around {evidence['time']}." if evidence["time"] else "This person has an active plan or is open to relevant introductions."
        data = encode_json({"shared_tags": tags, "candidate_plan_id": evidence["plan_id"], "shared_time": evidence["time"]})
        inserted = False
        with db() as conn:
            conn.execute("BEGIN IMMEDIATE")
            current = conn.execute(
                "SELECT status,updated_at FROM connection_intents WHERE id=?", (plan["id"],),
            ).fetchone()
            if not current or current["status"] != "active" or current["updated_at"] != plan["updated_at"]:
                break
            existing = conn.execute(
                """SELECT r.id, EXISTS(SELECT 1 FROM recommendation_decisions d
                       WHERE d.recommendation_id=r.id AND d.decision='not_relevant') AS declined
                   FROM recommendations r WHERE r.source_user_id=? AND r.candidate_user_id=?
                   AND r.source_intent_id=? AND r.status!='stale' AND (r.expires_at IS NULL OR r.expires_at>?) ORDER BY r.id DESC LIMIT 1""",
                (source_id, peer_id, plan["id"], timestamp),
            ).fetchone()
            if existing and existing["declined"]:
                continue
            if existing:
                rec_id = existing["id"]
                conn.execute(
                    """UPDATE recommendations SET directional_score_source_to_candidate=?, directional_score_candidate_to_source=?,
                       reciprocal_score=?, reason_for_source=?,reason_for_candidate=?,why_now=?,evidence_json=?
                       WHERE id=? AND status IN ('new','active')""",
                    (score, score, score, reason, reason, timing, data, rec_id),
                )
            else:
                rec_id = conn.execute(
                    """INSERT INTO recommendations(source_user_id,candidate_user_id,source_intent_id,
                       directional_score_source_to_candidate,directional_score_candidate_to_source,reciprocal_score,
                       reason_for_source,reason_for_candidate,why_now,evidence_json,status,created_at,expires_at)
                       VALUES (?,?,?,?,?,?,?,?,?,?,'new',?,?)""",
                    (source_id, peer_id, plan["id"], score, score, score, reason, reason, timing, data, timestamp, expiry),
                ).lastrowid
                inserted = True
        if inserted:
            notify_introduction(source_id, "candidate_found", rec_id)
            if not peer["is_test_account"]:
                record_social_event("candidate_found", plan["id"], rec_id)
        rec = one("SELECT * FROM recommendations WHERE id=?", (rec_id,))
        if rec and rec["status"] in {"new", "active"}:
            created.append(recommendation_payload(rec, source_id))
    return {"items": created, "empty_message": None if created else "No one fits this plan yet. Noa will check again while it’s active."}


def refresh_waiting_matches() -> None:
    cutoff = (datetime.now(timezone.utc) - timedelta(minutes=2)).isoformat()
    due = query(
        """SELECT i.id,i.user_id FROM connection_intents i JOIN users u ON u.id=i.user_id
           JOIN user_profiles p ON p.user_id=u.id LEFT JOIN plan_match_scans s ON i.id=s.intent_id
           WHERE i.status='active' AND (i.expires_at IS NULL OR i.expires_at>?) AND u.status='active'
             AND u.role='user' AND u.is_test_account=0 AND p.onboarding_completed=1
             AND (?=0 OR u.email_verified_at IS NOT NULL) AND (s.checked_at IS NULL OR s.checked_at<?)
           ORDER BY s.checked_at,i.id LIMIT 20""",
        (now_iso(), int(REQUIRE_EMAIL_VERIFICATION), cutoff),
    )
    for plan in due:
        execute(
            """INSERT INTO plan_match_scans(intent_id,checked_at) VALUES (?,?)
               ON CONFLICT(intent_id) DO UPDATE SET checked_at=excluded.checked_at""",
            (plan["id"], now_iso()),
        )
        account = one("SELECT * FROM users WHERE id=?", (plan["user_id"],))
        if account:
            try:
                generate_recommendations(account, intent_id=plan["id"])
            except HTTPException:
                # It may have expired or been paused after the batch was selected.
                continue


async def match_scan_loop() -> None:
    while True:
        try:
            await asyncio.to_thread(refresh_activity_reminders)
        except sqlite3.Error:
            logger.exception("Could not refresh activity reminders")
        await asyncio.sleep(30)
        try:
            await asyncio.to_thread(refresh_waiting_matches)
        except sqlite3.Error:
            logger.exception("Could not refresh waiting social plans")


def refresh_activity_reminders() -> None:
    with activity_service.transaction(write=True) as conn:
        notifications.refresh_reminders(conn, activity_service, datetime.now(timezone.utc), verified=REQUIRE_EMAIL_VERIFICATION)


@app.get("/recommendations")
def list_recommendations(user: dict[str, Any] = Depends(community_user)) -> list[dict[str, Any]]:
    rows = query(
        """SELECT r.* FROM recommendations r JOIN connection_intents i ON i.id=r.source_intent_id
           WHERE i.user_id=? AND r.source_user_id=? AND i.status='active' AND (i.expires_at IS NULL OR i.expires_at>?)
             AND r.status IN ('new','active') AND (r.expires_at IS NULL OR r.expires_at>?)
             AND NOT EXISTS (SELECT 1 FROM recommendation_decisions d WHERE d.recommendation_id=r.id
                             AND d.user_id=? AND d.decision='not_relevant')""",
        (user["id"], user["id"], now_iso(), now_iso(), user["id"]),
    )
    incoming = query(
        """SELECT r.* FROM recommendations r
        WHERE r.candidate_user_id=? AND r.status IN ('new','active')
        AND (r.expires_at IS NULL OR r.expires_at>?)
        AND (r.source_intent_id IS NULL OR EXISTS (SELECT 1 FROM connection_intents i WHERE i.id=r.source_intent_id
             AND i.status='active' AND (i.expires_at IS NULL OR i.expires_at>?)))
        AND EXISTS (SELECT 1 FROM recommendation_decisions d WHERE d.recommendation_id=r.id
                    AND d.user_id=r.source_user_id AND d.decision='interested'
                    AND NOT EXISTS (SELECT 1 FROM recommendation_decisions newer WHERE newer.recommendation_id=r.id
                                    AND newer.user_id=d.user_id AND newer.id>d.id))
        AND NOT EXISTS (SELECT 1 FROM recommendation_decisions d WHERE d.recommendation_id=r.id
                        AND d.user_id=r.candidate_user_id)""",
        (user["id"], now_iso(), now_iso()),
    )
    rows = incoming + rows
    linked = linked_user_ids(user["id"])
    waiting = waiting_user_ids(user["id"])
    paused = {int(row["user_id"]) for row in query("SELECT user_id FROM user_profiles WHERE IFNULL(accepts_online, 1)=0")}
    excluded = linked | waiting | paused | unavailable_peer_ids(user["id"])
    items = []
    for row in rows:
        peer = recommendation_peer(row, user["id"])
        if peer not in excluded and is_current_introduction(row):
            items.append(recommendation_payload(row, user["id"]))
    items.sort(
        key=lambda r: (
            len((r.get("evidence_json") or {}).get("shared_tags") or []),
            r["reciprocal_score"],
            r["created_at"] or "",
        ),
        reverse=True,
    )
    return items


@app.get("/recommendations/waiting")
def list_waiting(user: dict[str, Any] = Depends(community_user)) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    for other_id in waiting_user_ids(user["id"]):
        rec = one(
            """SELECT r.* FROM recommendations r JOIN recommendation_decisions d ON d.recommendation_id=r.id
            WHERE ((r.source_user_id=? AND r.candidate_user_id=?) OR (r.source_user_id=? AND r.candidate_user_id=?))
            AND d.user_id=? AND d.decision='interested' AND r.status IN ('new','active')
            AND d.id=(SELECT MAX(id) FROM recommendation_decisions WHERE recommendation_id=r.id AND user_id=?)
            AND COALESCE((SELECT decision FROM recommendation_decisions WHERE recommendation_id=r.id AND user_id=?
                          ORDER BY id DESC LIMIT 1),'')!='not_relevant'
            ORDER BY d.id DESC LIMIT 1""",
            (user["id"], other_id, other_id, user["id"], user["id"], user["id"], other_id),
        )
        if rec and is_current_introduction(rec):
            items.append(recommendation_payload(rec, user["id"]))
    items.sort(key=lambda item: str(item.get("created_at") or ""), reverse=True)
    return items


@app.get("/recommendations/{rec_id}")
def get_recommendation(rec_id: int, user: dict[str, Any] = Depends(community_user)) -> dict[str, Any]:
    rec = recommendation_raw_for_user(rec_id, user["id"])
    if not is_current_introduction(rec) and not find_pair_connection(user["id"], recommendation_peer(rec, user["id"])):
        raise HTTPException(404, "This introduction is no longer available")
    return recommendation_payload(rec, user["id"], full_context=True)


def save_ai_message(
    user_id: int,
    role: str,
    content: str,
    recommendation_ids: Optional[list[int]] = None,
    about_recommendation_id: Optional[int] = None,
) -> dict[str, Any]:
    with db() as conn:
        return insert_ai_message(conn, user_id, role, content, recommendation_ids, about_recommendation_id)


def insert_ai_message(
    conn: sqlite3.Connection, user_id: int, role: str, content: str,
    recommendation_ids: Optional[list[int]] = None, about_recommendation_id: Optional[int] = None,
    *, category: str = "conversation", intent_draft_id: Optional[int] = None, memory_suggestion_id: Optional[int] = None,
    reply_to_id: Optional[int] = None, client_request_id: Optional[str] = None, used_provider: Optional[str] = None,
    activity_payload: Optional[dict[str, Any]] = None,
) -> dict[str, Any]:
    cur = conn.execute(
        """INSERT INTO ai_messages(user_id,role,content,recommendation_ids,about_recommendation_id,created_at,
                                  category,intent_draft_id,memory_suggestion_id,reply_to_id,client_request_id,used_provider,activity_payload)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)""",
        (user_id, role, content, encode_json(recommendation_ids or []), about_recommendation_id, now_iso(),
         category, intent_draft_id, memory_suggestion_id, reply_to_id, client_request_id, used_provider,
         encode_json(activity_payload) if activity_payload else None),
    )
    return dict(conn.execute("SELECT * FROM ai_messages WHERE id=?", (cur.lastrowid,)).fetchone())


def hydrate_ai_message(row: dict[str, Any], user_id: int) -> dict[str, Any]:
    rec_ids = decode_json(row.get("recommendation_ids"), [])
    excluded = (linked_user_ids(user_id) | waiting_user_ids(user_id) | unavailable_peer_ids(user_id)) if rec_ids else set()
    recs = []
    for rec_id in rec_ids[:5]:
        try:
            rec = recommendation_raw_for_user(rec_id, user_id)
        except HTTPException:
            continue
        other_id = rec["candidate_user_id"] if rec["source_user_id"] == user_id else rec["source_user_id"]
        if int(other_id) in excluded or not is_current_introduction(rec):
            continue
        recs.append(recommendation_payload(rec, user_id))
    draft = one("SELECT * FROM connection_intents WHERE id=? AND user_id=?", (row["intent_draft_id"], user_id)) if row.get("intent_draft_id") else None
    memory = one("SELECT * FROM noa_memories WHERE id=? AND user_id=?", (row["memory_suggestion_id"], user_id)) if row.get("memory_suggestion_id") else None
    activity_payload = decode_json(row.get("activity_payload"), {})
    activities = []
    if activity_payload.get("ids"):
        viewer = one("SELECT * FROM users WHERE id=?", (user_id,))
        for activity_id in activity_payload["ids"]:
            activity = visible_activity(activity_id, viewer) if viewer else None
            if activity and activity["status"] in {"open", "full"}:
                activities.append({field: activity[field] for field in (
                    "id", "title", "location", "starts_at", "status", "approval", "viewer_status", "is_demo", "time_zone",
                )})
    return {
        "id": row["id"],
        "role": row["role"],
        "content": row["content"],
        "about_recommendation_id": row.get("about_recommendation_id"),
        "recommendations": recs,
        "category": row.get("category", "conversation"),
        "intent_draft": serialize_plan(draft) if draft else None,
        "memory_suggestion": serialize_memory(memory) if memory else None,
        "activity_recommendations": activities,
        "activity_draft": activity_payload.get("draft"),
        "activity_invite_help": bool(activity_payload.get("invite")),
        "created_at": row["created_at"],
    }


def ensure_ai_thread(user_id: int) -> int:
    first_message = "SELECT id FROM ai_messages WHERE user_id=? ORDER BY id LIMIT 1"
    row = one(first_message, (user_id,))
    if row:
        return row["id"]
    with db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute(first_message, (user_id,)).fetchone()
        if row:
            return row["id"]
        return insert_ai_message(conn, user_id, "assistant", WEI_GREETING)["id"]


def gold_interest_labels(profile: Optional[dict[str, Any]], bucket: str, limit: int = 4) -> list[str]:
    labels: list[str] = []
    for domain in (profile or {}).get("domains") or []:
        status = str(domain.get("status") or "")
        if status == "inactive":
            continue
        for item in domain.get(bucket) or []:
            label = str(item.get("label") or "").strip()
            if label and label not in labels:
                labels.append(label)
            if len(labels) >= limit:
                return labels
    return labels


def person_display_name(payload: dict[str, Any]) -> str:
    candidate = payload.get("candidate") or {}
    profile = candidate.get("profile") or {}
    return str(profile.get("display_name") or candidate.get("username") or "this person")


def english_list(items: list[str], fallback: str) -> str:
    cleaned = [str(item).strip() for item in items if str(item).strip()][:3]
    if not cleaned:
        return fallback
    if len(cleaned) == 1:
        return cleaned[0]
    if len(cleaned) == 2:
        return f"{cleaned[0]} and {cleaned[1]}"
    return f"{cleaned[0]}, {cleaned[1]}, and {cleaned[2]}"


def ai_runtime() -> dict[str, Any]:
    provider = os.getenv("AI_PROVIDER", "local-dev-rule-analyzer").strip() or "local-dev-rule-analyzer"
    base_url = os.getenv("AI_BASE_URL", "").strip().rstrip("/")
    api_key = os.getenv("AI_API_KEY", "").strip()
    model = os.getenv("AI_TEXT_MODEL", "").strip()
    provider_name = " ".join(os.getenv("AI_PROVIDER_NAME", "").split())
    valid_name = 0 < len(provider_name) <= 80
    wants_live = provider == "openai-compatible"
    try:
        endpoint = urllib.parse.urlsplit(base_url)
        port = endpoint.port
        valid_url = bool(endpoint.hostname and endpoint.scheme in ({"https"} if PRODUCTION else {"http", "https"})
                         and endpoint.username is None and endpoint.password is None
                         and not (endpoint.query or endpoint.fragment) and (port is None or port > 0))
    except ValueError:
        valid_url = False
    live = wants_live and bool(valid_url and api_key and model and (valid_name or not PRODUCTION))
    reason = None
    status = "ready"
    if wants_live and not live:
        missing = [name for name, value in (("AI_BASE_URL", valid_url), ("AI_API_KEY", api_key), ("AI_TEXT_MODEL", model)) if not value]
        if PRODUCTION and not valid_name:
            missing.append("AI_PROVIDER_NAME")
        reason = "Set " + ", ".join(missing)
        status = "misconfigured"
    return {
        "provider": provider,
        "live": live,
        "status": status,
        "model": model if live else "local-rules",
        "base_url": base_url,
        "api_key": api_key,
        "provider_name": provider_name if valid_name else "configured AI provider",
        "failed_reason": reason,
    }


def public_ai_status(used: Optional[str] = None) -> dict[str, Any]:
    runtime = ai_runtime()
    return {
        "provider": runtime["provider"],
        "live": runtime["live"],
        "status": runtime["status"],
        "model": runtime["model"],
        "failed_reason": runtime["failed_reason"],
        "used": used or ("openai-compatible" if runtime["live"] else "local-dev-rule-analyzer"),
    }


def parse_model_payload(text: str) -> dict[str, Any]:
    cleaned = (text or "").strip()
    fenced = re.sub(r"^```(?:json)?\s*", "", cleaned)
    fenced = re.sub(r"\s*```$", "", fenced)
    start = fenced.find("{")
    end = fenced.rfind("}")
    if start >= 0 and end > start:
        try:
            data = json.loads(fenced[start : end + 1])
        except json.JSONDecodeError:
            data = None
        if isinstance(data, dict):
            return data
    return {"reply": cleaned}


def message_text(content: Any) -> str:
    if isinstance(content, str):
        return content.strip()
    if isinstance(content, list):
        parts = []
        for part in content:
            if isinstance(part, dict):
                parts.append(str(part.get("text") or part.get("content") or ""))
            else:
                parts.append(str(part))
        return "".join(parts).strip()
    return str(content or "").strip()


class NoHostedRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def complete_live_chat(system: str, messages: list[dict[str, str]]) -> dict[str, Any]:
    runtime = ai_runtime()
    if not runtime["live"]:
        raise RuntimeError(runtime["failed_reason"] or "Live model is not configured")
    body = json.dumps(
        {
            "model": runtime["model"],
            "temperature": 0.4,
            "messages": [{"role": "system", "content": system}, *messages],
        }
    ).encode("utf-8")
    request = urllib.request.Request(
        f"{runtime['base_url']}/chat/completions",
        data=body,
        headers={"Authorization": f"Bearer {runtime['api_key']}", "Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.build_opener(NoHostedRedirect()).open(request, timeout=20) as response:
            payload = json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        raise RuntimeError(f"Live model returned HTTP {exc.code}") from exc
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as exc:
        raise RuntimeError("Live model did not respond") from exc
    try:
        text = message_text(payload["choices"][0]["message"]["content"])
    except (KeyError, IndexError, TypeError) as exc:
        raise RuntimeError("Live model returned an unreadable reply") from exc
    if not text:
        raise RuntimeError("Live model returned an empty reply")
    return parse_model_payload(text)


def public_person_brief(payload: dict[str, Any]) -> str:
    context = payload.get("candidate_context") or {}
    gold = context.get("gold_profile") or {}
    evidence = payload.get("evidence_json") or {}
    intent = str(evidence.get("candidate_intent") or (context.get("active_intent") or {}).get("raw_text") or "").strip()
    signals = context.get("signals") or []
    corrections = [row for row in signals if row.get("source_type") == "user_correction"]
    confirmed = [row for row in signals if row.get("source_type") != "user_correction"]
    posts = context.get("posts") or []
    steady = gold_interest_labels(gold, "long_term_interests", 3)
    recent = gold_interest_labels(gold, "short_term_interests", 3)
    lines = [
        f"Name (confirmed profile field): {person_display_name(payload)}",
        f"Relationship state: {payload.get('relationship') or 'open'}",
        "Long-term interests (confirmed/repeated): " + ("; ".join(steady) if steady else "unknown"),
        "Recent interests (profile evidence): " + ("; ".join(recent) if recent else "unknown"),
        "Social willingness (explicit current intent only): " + (intent if intent else "unknown — not stated"),
    ]
    if corrections:
        lines.append("Explicit updates/corrections (newest first):")
        lines.extend(f"- {row.get('updated_at') or row.get('created_at') or 'time unknown'}: {row.get('label') or ''}" for row in corrections[:4])
    if confirmed:
        lines.append("Confirmed profile signals:")
        lines.extend(f"- {row.get('updated_at') or row.get('created_at') or 'time unknown'}: {row.get('signal_type')}: {row.get('label') or ''}" for row in confirmed[:6])
    if posts:
        lines.append("Dated observations from visible posts (not stable traits by themselves):")
        lines.extend(f"- {post.get('posted_at') or 'time unknown'}: {str(post.get('text') or '').strip()}" for post in posts[:6])
    else:
        lines.append("Dated observations: none visible")
    return "\n".join(lines)


def compose_person_reply(payload: dict[str, Any]) -> str:
    name = person_display_name(payload)
    context = payload.get("candidate_context") or {}
    signals = context.get("signals") or []
    corrections = sorted(
        [row for row in signals if row.get("source_type") == "user_correction"],
        key=lambda row: str(row.get("updated_at") or row.get("created_at") or ""),
        reverse=True,
    )
    if corrections:
        current = corrections[0]
        when = str(current.get("updated_at") or current.get("created_at") or "time unknown")
        return (
            f"{name}'s current explicit update ({when}) says: “{str(current.get('label') or '').strip()}” "
            "Older profile signals are historical wherever they conflict with this correction. "
            "This update does not by itself establish willingness to connect with you personally."
        )

    gold = context.get("gold_profile") or {}
    stable = gold_interest_labels(gold, "long_term_interests", 4)
    stable.extend(
        str(row.get("label") or "").strip()
        for row in signals
        if row.get("signal_type") == "stable_interest" and row.get("source_type") != "user_correction"
    )
    stable = list(dict.fromkeys(label for label in stable if label))
    posts = [post for post in context.get("posts") or [] if str(post.get("text") or "").strip()]
    intent = str((payload.get("evidence_json") or {}).get("candidate_intent") or (context.get("active_intent") or {}).get("raw_text") or "").strip()
    parts: list[str] = []
    if stable:
        stable_text = english_list(stable, "")
        parts.append(f"Confirmed or repeated evidence supports {stable_text} as a steady interest for {name}.")
        parts.append(f"A grounded opener is to ask about {stable_text}.")
    elif len(posts) >= 2:
        observations = "; ".join(
            f"{post.get('posted_at') or 'time unknown'} — {str(post.get('text') or '').strip()}" for post in posts[:3]
        )
        parts.append(f"There are multiple dated observations: {observations}.")
        parts.append("They support a recurring topic, but not a personality judgment.")
        parts.append("A grounded opener is to ask about the activity in those posts.")
    elif posts:
        observed = posts[0]
        parts.append(
            f"The one visible observation is from {observed.get('posted_at') or 'time unknown'}: “{str(observed.get('text') or '').strip()}”"
        )
        parts.append("A single post does not establish a stable trait or long-term preference.")
        parts.append("It can still be used as a cautious conversation opener.")
    else:
        parts.append(f"There is not enough visible evidence to describe {name}'s stable interests or personality; those are unknown.")
        parts.append("A useful next step is to ask for a specific visible detail rather than guess.")
    if intent:
        parts.append(f"Their explicit current intent says: “{intent}”")
        parts.append("That is general openness on those terms, not evidence that they want to connect with you personally.")
    else:
        parts.append("Their willingness to connect is unknown because no explicit current intent is visible.")
    return " ".join(parts)


def ask_live_noa(question: str) -> dict[str, Any]:
    system = (
        "You are Noa, Weave's personal social guide. Respond briefly in the user's language. "
        "Use only the user's current message as evidence. You have no memory, profile, chat history or access to other people. "
        "Never claim to have matched, contacted, remembered, or done anything on the user's behalf. "
        "Suggest a draft only if the message explicitly asks to meet people or find someone for an activity. "
        "Copy the topic and any stated time_window, location, and preferences as short verbatim phrases from the message. "
        "Omit unstated or uncertain fields. Do not generate a draft for ordinary chat, feedback, advice, or a solo outing. "
        'Return JSON only: {"reply":"...","draft":null} or {"reply":"...","draft":{"topic":"...","time_window":"...","location":"...","preferences":"..."}}.'
    )
    result = complete_live_chat(system, [{"role": "user", "content": question}])
    raw_reply = result.get("reply")
    reply = raw_reply.strip() if isinstance(raw_reply, str) else ""
    if not reply or NOA_UNSUPPORTED_ACTION.search(reply):
        raise RuntimeError("Live model returned an unsupported reply")
    return {"reply": reply[:2000], "draft": result.get("draft")}


def noa_provider_scope(runtime: dict[str, Any]) -> str:
    return encode_json([runtime["base_url"], runtime["provider_name"]])


def noa_model_enabled(conn: sqlite3.Connection, user_id: int, provider_scope: Optional[str] = None) -> bool:
    row = conn.execute("SELECT enabled,provider_scope FROM noa_model_preferences WHERE user_id=?", (user_id,)).fetchone()
    return bool(row and row["enabled"] and (provider_scope is None or row["provider_scope"] == provider_scope))


@app.get("/guide/model-preference")
def get_noa_model_preference(user: dict[str, Any] = Depends(community_user)) -> dict[str, Any]:
    runtime = ai_runtime()
    scope = noa_provider_scope(runtime) if runtime["live"] else None
    with db() as conn:
        enabled = noa_model_enabled(conn, user["id"], scope)
    return {"available": runtime["live"], "enabled": enabled, "provider_name": runtime["provider_name"]}


@app.put("/guide/model-preference")
def set_noa_model_preference(body: NoaModelPreference, user: dict[str, Any] = Depends(community_user)) -> dict[str, Any]:
    runtime = ai_runtime()
    if body.enabled and not runtime["live"]:
        raise HTTPException(409, "Hosted replies are currently unavailable")
    scope = noa_provider_scope(runtime) if body.enabled else ""
    execute("""INSERT INTO noa_model_preferences(user_id,enabled,provider_scope,updated_at) VALUES(?,?,?,?)
               ON CONFLICT(user_id) DO UPDATE SET enabled=excluded.enabled,provider_scope=excluded.provider_scope,
                  updated_at=excluded.updated_at""", (user["id"], int(body.enabled), scope, now_iso()))
    return {"available": runtime["live"], "enabled": body.enabled, "provider_name": runtime["provider_name"]}


NOA_TIME = re.compile(
    r"\b(?:(?:(?:this|next|on)\s+)?(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|weekend|today|tomorrow|tonight)|(?:this|next)\s+week)"
    r"(?:\s+(?:morning|afternoon|evening|night))?\b|\b\d{4}-\d{2}-\d{2}\b"
    r"|(?:(?:这|本|下)(?:个)?(?:周|星期)(?:[一二三四五六日天]|末)?|周[一二三四五六日天末]|星期[一二三四五六日天]|今[天晚]|明[天晚]|后天)"
    r"(?:早上|上午|中午|下午|晚上)?", re.IGNORECASE,
)
NOA_SOCIAL_INTENT = re.compile(
    r"\b(?:(?:anyone|someone)\s+(?:want|free|up for|to\b)|looking\s+for\s+(?:someone|people|friends|a |others)|"
    r"(?:want|wanna|would love|like)\s+to\s+meet\b|meet\s+(?:new people|new friends|people who)|"
    r"(?:find|need)\s+(?:someone|a \w+ (?:partner|buddy))|with someone|together\?)|"
    r"(?:想|希望|帮我|试着)(?:去)?(?:认识|找).{0,30}(?:新朋友|朋友|搭子|的人|同好)|有(?:没有|人)[^。！!?]{0,15}(?:一起|同行)|一起吗|求.{0,12}搭子",
    re.IGNORECASE,
)
NOA_NEGATED_INTENT = re.compile(r"\b(?:don['’]t|do not|not looking|no interest in|not ready to)\b.{0,28}\b(?:meet|find|go|join|looking)\b|(?:不想|不打算|不需要|没想过)(?:去)?(?:认识|找|见|交友|一起)", re.IGNORECASE)
NOA_UNSUPPORTED_ACTION = re.compile(
    r"\bI(?:['’]ve| have| already| just)?\s+(?:(?:already|just)\s+)?(?:matched|contacted|messaged|booked|scheduled|invited|found|sent)\b"
    r"|\b(?:invite|introduction|message|reservation)\s+(?:was|is|has been)\s+(?:sent|scheduled|booked)\b"
    r"|(?:我(?:已经|已|刚刚)?|已经|刚刚)(?:为你|帮你)?(?:匹配|找到|联系|发送|邀请|预订)", re.IGNORECASE,
)
NOA_FEEDBACK_TARGET = re.compile(r"\b(?:recommendation|suggested person|that match|that intro)\b|这个推荐|上次的推荐|那条介绍|那个人选", re.IGNORECASE)
NOA_FEEDBACK_OPINION = re.compile(
    r"\b(?:liked|didn['’]t like|not relevant|wasn['’]t relevant|not a good match|a great match|wasn['’]t right|not for me|worked well)\b"
    r"|不合适|不太合适|不相关|不喜欢|挺合适|很合适|挺喜欢|很喜欢|很有帮助", re.IGNORECASE,
)
NOA_TOPIC_LABELS = (
    (r"\bartificial intelligence\b|\bAI\b|人工智能", "AI", "AI"),
    (r"\b(?:photography|take photos|camera)\b|摄影|拍照", "Photography", "摄影"),
    (r"\b(?:exhibitions?|museums?|galler(?:y|ies)|show at)\b|看展|展览|美术馆|博物馆", "Exhibitions", "看展"),
    (r"\b(?:coffee|café|cafe)\b|咖啡", "Coffee", "咖啡"),
    (r"\b(?:cycling|bike rides?|biking|bicycles?)\b|骑行|单车", "Cycling", "骑行"),
    (r"\b(?:hiking|hikes?|trail walk|outdoors)\b|徒步|爬山|户外", "Hiking", "徒步"),
    (r"\b(?:run|running|jogging)\b|跑步", "Running", "跑步"),
    (r"\b(?:tennis|badminton|basketball|football|soccer|sports)\b|网球|羽毛球|篮球|踢球|运动", "Sports", "运动"),
    (r"\b(?:film|movies?|cinema|screening)\b|电影|放映", "Film", "电影"),
    (r"\b(?:board games?|game night)\b|桌游", "Board games", "桌游"),
    (r"\b(?:music|concerts?|gig)\b|音乐|演唱会", "Music", "音乐"),
    (r"\b(?:travel|road trips?|city exploration)\b|旅行|城市探索", "Travel", "旅行"),
    (r"\b(?:pottery|ceramics)\b|陶艺", "Pottery", "陶艺"),
    (r"\b(?:reading|book club|books)\b|读书|阅读", "Reading", "读书"),
)


def noa_topic(text: str, chinese: bool) -> str:
    for pattern, english, localized in NOA_TOPIC_LABELS:
        if re.search(pattern, text, re.IGNORECASE):
            return localized if chinese else english
    custom = re.search(
        r"(?:interested\s+in|(?:people|someone)\s+who\s+(?:like(?:s)?|enjoy(?:s)?|are into)|"
        r"look(?:ing)?\s+for\s+someone\s+to|find\s+someone\s+to|up\s+for|want\s+to\s+try|(?:对|喜欢))\s*([^.!?,，。！？；]{1,75})",
        text, re.IGNORECASE,
    )
    if not custom:
        return ""
    phrase = re.split(r"一起|感兴趣|的人|\b(?:with|together)\b", custom[1], maxsplit=1, flags=re.IGNORECASE)[0]
    return NOA_TIME.split(phrase, maxsplit=1)[0].strip(" .,!，。！？")


def noa_plan_details(text: str) -> dict[str, str]:
    fields = {}
    if found := NOA_TIME.search(text):
        fields["time_window"] = re.sub(r"^on\s+", "", found[0], flags=re.IGNORECASE)
    if found := re.search(r"\b(?:nearby|online|locally|downtown)\b|附近|线上|市中心|同城", text, re.IGNORECASE):
        fields["location"] = found[0]
    elif found := re.search(r"(?:\b(?:near|around|in)\s+)([A-Z][\w -]{1,40})|(?:在|地点[是为：:]?)([\u3400-\u9fff]{2,10}?)(?:附近|那边|[，。！？]|$)", text):
        place = NOA_TIME.split(found[1] or found[2], maxsplit=1)[0].strip()
        if place:
            fields["location"] = place
    if found := re.search(r"\b(?:one-on-one|small group|public place|in person|online first)\b|一对一|小群|小组|公共场所|先线上|线下见面", text, re.IGNORECASE):
        fields["preferences"] = found[0]
    return fields


NOA_ACTIVITY_NOUN = r"(?:activit(?:y|ies)|events?|meet[ -]?ups?|workshops?|gatherings?|sessions?)"
NOA_ACTIVITY_SEARCH = re.compile(
    rf"\b(?:find|search for|show me|recommend|suggest|look(?:ing)? for|are there|any|want to join|can (?:I|we) join|what)\b"
    rf"[^.!?]{{0,110}}\b(?:{NOA_ACTIVITY_NOUN}|hikes?|concerts?|exhibitions?|things to do)\b"
    r"|\b(?:what(?:['’]s| is) happening|what can (?:I|we) join)\b"
    r"|(?:推荐|查找|寻找|帮我找|看看|有没有|哪里有)[^。！？]{0,40}(?:活动|聚会|工作坊|场次|看展)",
    re.IGNORECASE,
)
NOA_ACTIVITY_HOST = re.compile(
    r"\b(?:host|organi[sz]e|create|start|set up|draft|plan|publish|post)\s+(?:(?:my own|my|a|an|the)\s+)?(?:online\s+)?"
    r"(?P<title>[^.!?]{1,120})|(?:创建|发起|组织|发布|举办)(?:一个|一场|一次)?(?P<localized>[^。！？]{1,80})",
    re.IGNORECASE,
)
NOA_ACTIVITY_INVITE = re.compile(
    rf"\b(?:invit(?:e|ing)|send (?:an?|the|some)? ?invitations?)\b[^.!?]{{0,100}}\b(?:my|our|this|the)\b"
    rf"[^.!?]{{0,60}}\b{NOA_ACTIVITY_NOUN}\b|\binvite\b[^.!?]{{0,70}}\bto (?:my|our)\b"
    r"|(?:邀请|发邀请)[^。！？]{0,50}(?:活动|聚会)",
    re.IGNORECASE,
)
NOA_ACTIVITY_NEGATED = re.compile(
    r"\b(?:don['’]t|do not|not looking|not ready to|no interest in|wouldn['’]t)\b"
    r"[^.!?]{0,36}\b(?:find|look|show|join|host|creat\w*|organi[sz]\w*|plan|draft|post|publish|invit\w*)\b"
    r"|(?:不要|不想|不打算|不需要)(?:找|加入|发起|创建|组织|发布|邀请)",
    re.IGNORECASE,
)
NOA_CLOCK = re.compile(
    r"\b(?:at\s+)?(?:(?P<hour>\d{1,2})(?::(?P<minute>\d{2}))?\s*(?P<meridiem>a\.?m\.?|p\.?m\.?)|"
    r"(?P<hour24>[01]?\d|2[0-3]):(?P<minute24>[0-5]\d))\b"
    r"|(?P<daypart>上午|早上|中午|下午|晚上)?\s*(?P<local_hour>\d{1,2})[点時时](?:(?P<local_minute>\d{2})分?|(?P<half>半))?",
    re.IGNORECASE,
)
NOA_BARE_HOUR = re.compile(r"\bat\s+(1[0-2]|[1-9])(?=\s*(?:[.!?,]|$|\b(?:in|near|around|on|this|tomorrow|today|next)\b))", re.IGNORECASE)
NOA_DAY_NAMES = ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")
NOA_DAY_PARTS = {
    "morning": (6, 12), "afternoon": (12, 17), "evening": (17, 22), "night": (18, 24),
    "早上": (6, 12), "上午": (6, 12), "中午": (11, 14), "下午": (12, 17), "晚上": (17, 24),
}


def noa_activity_time(text: str, time_zone: Optional[str]) -> tuple[Optional[datetime], Optional[datetime], bool]:
    try:
        zone = ZoneInfo(time_zone) if time_zone else timezone.utc
    except (ValueError, ZoneInfoNotFoundError):
        zone = timezone.utc
    now = datetime.now(zone)
    midnight = now.replace(hour=0, minute=0, second=0, microsecond=0)
    date = NOA_TIME.search(text)
    clock = NOA_CLOCK.search(text)
    if not date:
        return None, None, False
    phrase = re.sub(r"^on\s+", "", date[0].lower())
    start, days = midnight, 1
    week = midnight - timedelta(days=midnight.weekday())
    if re.match(r"\d{4}-\d{2}-\d{2}", phrase):
        try:
            start = datetime.fromisoformat(phrase[:10]).replace(tzinfo=zone)
        except ValueError:
            return None, None, False
        if not 2 <= start.year <= 9998:
            return None, None, False
    elif "tomorrow" in phrase or "明" in phrase:
        start += timedelta(days=1)
    elif "后天" in phrase:
        start += timedelta(days=2)
    elif "weekend" in phrase or "周末" in phrase:
        start = week + timedelta(days=5 + 7 * (phrase.startswith(("next ", "下"))))
        days = 2
    elif re.fullmatch(r"(?:this|next) week|(?:这|本|下)(?:个)?(?:周|星期)", phrase):
        start, days = week + timedelta(days=7 * phrase.startswith(("next ", "下"))), 7
    elif (weekday := next((i for i, name in enumerate(NOA_DAY_NAMES) if name in phrase), None)) is not None:
        start = week + timedelta(days=weekday + 7 * phrase.startswith("next "))
        if not phrase.startswith(("this ", "next ")) and start < midnight:
            start += timedelta(days=7)
    elif weekday_zh := re.search(r"(?:周|星期)([一二三四五六日天])", phrase):
        weekday = "一二三四五六日天".index(weekday_zh[1])
        start = week + timedelta(days=min(weekday, 6) + 7 * phrase.startswith("下"))
        if not phrase.startswith(("这", "本", "下")) and start < midnight:
            start += timedelta(days=7)
    if clock and days == 1:
        hour = int(clock["hour"] or clock["hour24"] or clock["local_hour"])
        minute = int(clock["minute"] or clock["minute24"] or clock["local_minute"] or ("30" if clock["half"] else "0"))
        meridiem = clock["meridiem"] or clock["daypart"]
        if minute > 59 or hour > 23 or (clock["meridiem"] and not 1 <= hour <= 12):
            return None, None, False
        if meridiem and hour <= 12:
            hour = hour % 12 + (12 if meridiem.lower().startswith("p") or meridiem in {"中午", "下午", "晚上"} else 0)
        start = start.replace(hour=hour, minute=minute)
        if start.utcoffset() != start.replace(fold=1).utcoffset():
            return None, None, False
        return start, start + timedelta(minutes=1), start > now
    for period, hours in NOA_DAY_PARTS.items():
        if phrase.endswith(period) or (period in {"evening", "晚上"} and phrase in {"tonight", "今晚", "明晚"}):
            return start + timedelta(hours=hours[0]), start + timedelta(days=days - 1, hours=hours[1]), False
    return start, start + timedelta(days=days), False


def noa_activity_phrase(text: str) -> str:
    text = NOA_TIME.split(text, maxsplit=1)[0]
    return re.split(
        r"\b(?:at|in|near|around|online|nearby|with)\b|(?:在|线上|附近)|[.!?，。！？\n]",
        text, maxsplit=1, flags=re.IGNORECASE,
    )[0].strip(" ,:：")[:100]


def noa_activity_location(text: str) -> str:
    place_parts = NOA_TIME.sub(" ", NOA_BARE_HOUR.sub(" ", NOA_CLOCK.sub(" ", text)))
    match = re.search(
        r"\b(?:in|at|near|around)\s+([^.!?,;\n]+)|(?:地点(?:是|在|[：:])?|(?<![现正])在)\s*([^，。！？；\n]+)",
        place_parts, re.IGNORECASE,
    )
    if match:
        place = next(group for group in match.groups() if group is not None)
        place = re.split(r"\b(?:please|with|this|next|for me)\b|附近|(?:找|参加|组织|举办)(?:.*活动)?|[吗吧呀]$",
                         place, maxsplit=1, flags=re.IGNORECASE)[0].strip(" ,:：")
        if place and not re.fullmatch(r"(?:me|here|person|(?:the )?(?:morning|afternoon|evening)|a public place|my area|my city)", place, re.IGNORECASE):
            return place[:120]
    return ""


def noa_activity_request(text: str) -> tuple[str, str]:
    if NOA_NEGATED_INTENT.search(text) or NOA_ACTIVITY_NEGATED.search(text):
        return "", ""
    if NOA_ACTIVITY_INVITE.search(text):
        return "invite", ""
    host = NOA_ACTIVITY_HOST.search(text)
    if host:
        title = noa_activity_phrase(host["title"] or host["localized"])
        if re.search(rf"(?i)\b(?:{NOA_ACTIVITY_NOUN}|hike|walk|tournament|game night|book club)\b|活动|聚会|工作坊|读书会", title):
            return "create", title
    if NOA_ACTIVITY_SEARCH.search(text):
        topic = re.search(
            rf"\b(?:find|suggest|recommend|show me|any|looking for|look for|search for|are there|want to join|what)\s+"
            rf"(?:(?:some|any|an?|the)\s+)?(.+?)\b{NOA_ACTIVITY_NOUN}\b",
            text, re.IGNORECASE,
        )
        return "search", noa_activity_phrase(topic[1]) if topic else ""
    if NOA_SOCIAL_INTENT.search(text) and noa_topic(text, False) and not re.search(r"\bmeet people\b|认识.+(?:的人|同好)", text, re.IGNORECASE):
        return "companion", ""
    return "", ""


def noa_activity_turn(user: dict[str, Any], text: str, time_zone: Optional[str]) -> Optional[tuple[str, dict[str, Any]]]:
    intent, phrase = noa_activity_request(text)
    if not intent:
        return None
    chinese = bool(re.search(r"[\u3400-\u9fff]", text))
    if intent == "invite":
        return noa_activity_invite_reply(user, text, chinese)
    subject = phrase or text
    specific_sport = re.search(r"\b(?:tennis|badminton|basketball|football|soccer)\b|网球|羽毛球|篮球|足球", subject, re.IGNORECASE)
    english_topic = specific_sport[0].capitalize() if specific_sport else noa_topic(subject, False)
    if not english_topic:
        words = re.sub(r"\b(?:a|an|any|some|is|are|nearby|local|upcoming|social|online)\b", "", phrase, flags=re.IGNORECASE)
        english_topic = re.sub(rf"\b{NOA_ACTIVITY_NOUN}\b", "", words, flags=re.IGNORECASE).strip()
    location = noa_activity_location(text)
    online = bool(re.search(r"\bonline\b|线上", text, re.IGNORECASE))
    nearby = bool(re.search(r"\b(?:near me|near here|nearby|locally|downtown|my area|my city)\b|附近|同城|市中心", text, re.IGNORECASE))
    if online and not location:
        location = "Online"
    if intent in {"search", "companion"} and nearby and not location:
        with db() as conn:
            location = activity_ranking.get_preferences(conn, user["id"])["city"]
        if not location:
            if intent == "companion":
                return None
            return ("你想在哪个城市找活动？" if chinese else "Which city should I look in?", {"followup": "city"})
    bare_hour = NOA_BARE_HOUR.search(text)
    if bare_hour and intent != "companion":
        return f"Did you mean {bare_hour[1]} am or {bare_hour[1]} pm?", {"followup": "time"}
    start, end, exact_time = noa_activity_time(text, time_zone)
    if intent != "create":
        if not start and (NOA_TIME.search(text) or NOA_CLOCK.search(text)):
            return ("你想找哪一天的活动？" if chinese else "Which date should I search for?", {"followup": "date"})
        filters = {"limit": 3, "from_at": start, "to_at": end, "location": location or None}
        activities = find_activities(user, interest=english_topic, **filters)
        if not activities and english_topic:
            activities = find_activities(user, q=english_topic if specific_sport else noa_topic(subject, chinese) or english_topic, **filters)
        if activities:
            reply = "这些 Weave 活动符合你的搜索条件。打开卡片查看详情和参加方式。" if chinese else (
                "These Weave activities fit your search. Open one to see the details and how to join."
            )
            return reply, {"ids": [activity["id"] for activity in activities]}

    localized_topic = (noa_topic(subject, True) if chinese and not specific_sport else english_topic) or english_topic
    title = (phrase if intent == "create" else localized_topic).strip()
    draft = {key: value for key, value in (
        ("title", title[:1].upper() + title[1:]), ("interest", english_topic), ("location", location),
        ("mode", "online" if online else ""), ("starts_at", start.astimezone(timezone.utc).isoformat() if exact_time else ""),
        ("start_date", start.date().isoformat() if start and end and not exact_time and end - start <= timedelta(days=1) else ""),
    ) if value}
    if details := re.search(r"(?:\bdescription\s*[:：]|活动介绍\s*[:：])\s*(.{1,1000})", text, re.IGNORECASE | re.DOTALL):
        draft["description"] = details[1].strip()
    if intent == "create":
        reply = "我整理了活动草稿。你可以打开草稿检查细节，准备好后再发布。" if chinese else (
            "Open the activity draft to review the details. You can publish it when it’s ready."
        )
    elif intent == "companion":
        reply = "目前没有符合条件的 Weave 活动。你可以发起一场活动，或请我私下寻找兴趣相投的人。" if chinese else (
            "I couldn’t find a Weave activity that fits. You can host one or ask me to look for someone privately."
        )
    else:
        reply = "目前没有符合条件的 Weave 活动。如果你想组织一场，可以打开草稿。" if chinese else (
            "I couldn’t find any Weave activities that fit. You can open a draft if you’d like to host one."
        )
    if not exact_time and NOA_TIME.search(text) and "start_date" in draft:
        reply += " 你想几点开始？" if chinese else " What time should it start?"
    return reply, {"draft": draft, **({"offer_private_match": True} if intent == "companion" else {})}


def noa_activity_invite_reply(user: dict[str, Any], text: str, chinese: bool) -> tuple[str, dict[str, Any]]:
    activities = hosted_activities(user)
    named = [activity for activity in activities if activity["title"].casefold() in text.casefold()]
    choices = named or activities
    if choices:
        reply = "打开你发布的活动，再点邀请选择联系人。" if chinese else (
            "Open one of your hosted activities, then use Invite to choose a connection."
        )
    else:
        reply = "你可以在我的活动里找到自己发布的活动，再选择要邀请的人。" if chinese else (
            "Your published activities are under My Activities. Open one to choose who to invite."
        )
    return reply, {"invite": True, "ids": [activity["id"] for activity in choices[:3]]}


def noa_activity_followup(user_id: int, text: str) -> str:
    previous = one("""SELECT activity_payload FROM ai_messages
                    WHERE user_id=? AND role='assistant' ORDER BY id DESC LIMIT 1""", (user_id,))
    if not previous:
        return text
    payload = decode_json(previous["activity_payload"], {})
    missing = payload.get("followup")
    question = payload.get("prompt", "").rstrip(" .?!。！？")
    if missing == "date" and NOA_TIME.fullmatch(text.rstrip(" .!?。！？")):
        return f"{NOA_TIME.sub(' ', question)} {text}"
    if missing == "time":
        if NOA_CLOCK.fullmatch(text.rstrip(" .!?。！？")):
            return f"{NOA_BARE_HOUR.sub(' ', question)} {text}"
        if re.fullmatch(r"(?:am|pm)", text, re.IGNORECASE):
            return NOA_BARE_HOUR.sub(lambda match: f"{match[0]} {text}", question)
    if missing != "city":
        return text
    city = re.sub(r"^(?:in\s+|在)", "", text.strip().rstrip(".!。！"), flags=re.IGNORECASE)
    if re.fullmatch(r"[\u3400-\u9fff]{2,10}|[\w'-]+(?: [\w'-]+){0,3}", city) and (
        re.match(r"^(?:in\s+|在)", text, re.IGNORECASE) or
        all(word[0].isupper() or re.fullmatch(r"[\u3400-\u9fff]+", word) for word in city.split())
    ):
        return f"{question} in {city}"
    return text


def noa_memory_candidate(text: str) -> Optional[tuple[MemoryKind, str]]:
    cues = (
        ("identity", r"\b(?:my name is|call me)\s+|我叫|可以叫我"),
        ("preferences", r"\b(?:I (?:generally |usually )?prefer|I feel more comfortable with)\s+|我(?:一般|通常)?(?:更)?(?:偏好|倾向)|我更喜欢.{0,10}?(?=聊天|见面)"),
        ("availability", r"\b(?:I am|I['’]m)\s+(?:usually|typically|generally)\s+(?:free|available)\s+|我(?:一般|通常|平时).{0,10}?(?=有空)|我(?:一般|通常|平时)有空(?:的时间是)?"),
        ("interests", r"\b(?:I\s+(?:really\s+)?(?:love|enjoy|like|have started (?:learning|doing)|recently started (?:learning|doing)|am interested in)|I['’]m\s+(?:interested in|into))\s+|我(?:最近)?(?:刚)?(?:开始|在)(?:学习|学)|我(?:一直|很|最近)?(?:很)?喜欢|我对(?=.{1,70}感兴趣)"),
    )
    for kind, pattern in cues:
        if match := re.search(pattern, text, re.IGNORECASE):
            value = re.split(r"[.!?。！？\n]|感兴趣", text[match.end():], maxsplit=1)[0].strip(" ,，:：")[:500]
            if value:
                return (kind, value)
    return None


def noa_personal_reply(conn: sqlite3.Connection, user_id: int, text: str, chinese: bool) -> Optional[str]:
    requests = (
        ("preferences", r"what.*prefer|how.*(?:meet|connect)|我更喜欢怎么|偏好是什么"),
        ("availability", r"when am i free|when.*available|我什么时候有空|我有空的时间"),
        ("identity", r"my name|名字是什么|我叫什么"),
        ("current_plans", r"(?:what|my).*plans?\b|我有什么计划|我的计划"),
        ("interests", r"talk about|what.*(?:like|remember|suggest|try)|what are my interests|聊什么|我的兴趣|记得我|推荐.*活动"),
    )
    for kind, pattern in requests:
        if not re.search(pattern, text, re.IGNORECASE):
            continue
        memories = conn.execute("""SELECT value FROM noa_memories WHERE user_id=? AND status='confirmed' AND kind=?
                                ORDER BY updated_at DESC,id DESC LIMIT 2""", (user_id, kind)).fetchall()
        if not memories:
            continue
        values = [row["value"] for row in memories]
        if kind == "interests":
            if chinese:
                return f"你之前确认过对{'、'.join(values)}感兴趣。我们可以从其中一个话题聊起。"
            return f"You’ve told me you enjoy {english_list(values, '')}. We could start with one of those."
        return f"你之前让我记住：{'、'.join(values)}。" if chinese else f"Here’s what you asked me to remember: {english_list(values, '')}."
    if re.search(r"\bwhat.+remember\b|记得我什么|记住了什么", text, re.IGNORECASE):
        rows = conn.execute("""SELECT value FROM noa_memories WHERE user_id=? AND status='confirmed'
                             ORDER BY updated_at DESC,id DESC LIMIT 2""", (user_id,)).fetchall()
        if rows:
            values = [row["value"] for row in rows]
            return f"你确认过这些记忆：{'、'.join(values)}。" if chinese else f"Here’s what you asked me to remember: {english_list(values, '')}."
    return None


def suggest_noa_memory(
    conn: sqlite3.Connection, user_id: int, category: str, candidate: tuple[MemoryKind, str], chinese: bool,
) -> tuple[str, str, Optional[int], Optional[int]]:
    kind, value = candidate
    memory = insert_memory(conn, user_id, MemoryIn(kind=kind, value=value, status="suggested"), "noa_chat")
    if kind == "feedback":
        reply = "我记下了这条反馈。你可以选择把它保存下来。" if chinese else "Thanks for telling me how that introduction felt. You can save this feedback for later."
    elif memory["status"] == "confirmed":
        reply = "我已经记住了这点。你想多聊聊吗？" if chinese else "I remember you mentioning that. Want to tell me more?"
    else:
        reply = "你愿意的话，可以确认这条记忆，之后我就能用上。" if chinese else "Would you like me to remember that? You can review the wording before you save it."
    return category, reply, None, memory["id"] if memory["status"] == "suggested" else None


def grounded_hosted_plan(raw: Any, text: str) -> Optional[PlanIn]:
    if not isinstance(raw, dict) or NOA_NEGATED_INTENT.search(text):
        return None
    normalized = " ".join(unicodedata.normalize("NFKC", text).casefold().split())
    fields = {}
    for key, length in (("topic", 100), ("time_window", 100), ("location", 120), ("preferences", 240)):
        value = raw.get(key)
        if isinstance(value, str) and 0 < len(value.strip()) <= length:
            token = " ".join(unicodedata.normalize("NFKC", value).casefold().split())
            if token and re.search(rf"(?<![a-z0-9]){re.escape(token)}(?![a-z0-9])", normalized):
                fields[key] = value.strip()
    if not fields.get("topic"):
        return None
    return PlanIn(**fields)


def noa_draft_reply(chinese: bool) -> str:
    return ("我整理了一份计划草稿。你可以修改其中的细节，准备好后再确认。" if chinese
            else "I made a draft you can edit. When it looks right, confirm it and I’ll look for an introduction.")


def interpret_noa_turn(conn: sqlite3.Connection, user_id: int, text: str) -> tuple[str, str, Optional[int], Optional[int]]:
    chinese = bool(re.search(r"[\u3400-\u9fff]", text))
    details = noa_plan_details(text)
    topic = noa_topic(text, chinese)
    if NOA_SOCIAL_INTENT.search(text) and not NOA_NEGATED_INTENT.search(text):
        topic = topic or ("认识新朋友" if chinese else "Meet new people")
        title = f"找人一起聊聊{topic}" if chinese else f"Find someone for {topic}"
        if topic in {"认识新朋友", "Meet new people"}:
            title = topic
        category = "plan" if details.get("time_window") and topic != title else "intent"
        draft = insert_plan(conn, user_id, PlanIn(title=title[:100], topic=topic[:100], **details), "noa_chat")
        return category, noa_draft_reply(chinese), draft["id"], None

    if details and re.search(r"instead\b|^(?:what about|make it|how about|can we|let[’']?s make it|next |this |on )|改成|改到|换成|那就|要不|就定", text, re.IGNORECASE):
        message = conn.execute("SELECT intent_draft_id FROM ai_messages WHERE user_id=? ORDER BY id DESC LIMIT 1", (user_id,)).fetchone()
        if message and message["intent_draft_id"]:
            draft = plan_row(conn, message["intent_draft_id"], user_id)
            if draft["status"] == "draft":
                update_plan_fields(conn, draft, details)
                reply = "我更新了计划草稿，你可以再检查一下。" if chinese else "I updated the draft. Take a look and confirm it when you’re ready."
                return "plan", reply, draft["id"], None

    if NOA_FEEDBACK_TARGET.search(text) and NOA_FEEDBACK_OPINION.search(text):
        candidate = ("feedback", text[:500])
        category = "feedback"
    elif candidate := noa_memory_candidate(text):
        category = "interest" if candidate[0] in {"interests", "preferences"} else "status" if candidate[0] == "availability" else "conversation"
    elif re.search(r"\b(?:busy|free next|not available|away this|traveling this)\b|最近比较忙|最近很忙|下周可能有空|暂时没空", text, re.IGNORECASE):
        reply = "明白，等你确定了什么时候有空，我们再看看适合的活动。" if chinese else "That makes sense. If your schedule opens up, we can look for something that fits."
        return "status", reply, None, None
    elif details.get("time_window") and topic and re.search(r"\b(?:going|planning|want|hoping|plan to)\b|打算|想去|准备", text, re.IGNORECASE):
        category, candidate = "plan", ("current_plans", text[:500])
    else:
        category, candidate = "conversation", None

    if candidate:
        return suggest_noa_memory(conn, user_id, category, candidate, chinese)

    reply = noa_personal_reply(conn, user_id, text, chinese)
    if not reply and NOA_NEGATED_INTENT.search(text):
        reply = "好，我们可以先聊聊，等你想认识新朋友的时候再告诉我。" if chinese else "Of course. We can just talk, and you can tell me when you feel like meeting someone."
    if not reply:
        reply = "我在听。最近有什么让你想聊一聊的事吗？" if chinese else "I’m listening. What’s been on your mind lately?"
    return category, reply, None, None


@app.get("/guide/messages")
@app.get("/ai/messages")
def list_ai_messages(user: dict[str, Any] = Depends(community_user)) -> dict[str, Any]:
    ensure_ai_thread(user["id"])
    rows = query("SELECT * FROM ai_messages WHERE user_id=? ORDER BY id DESC LIMIT 120", (user["id"],))
    used = next((row["used_provider"] for row in rows if row["used_provider"]), "local-dev-rule-analyzer")
    return {"items": [hydrate_ai_message(row, user["id"]) for row in reversed(rows)], "ai": public_ai_status(used)}


@app.delete("/guide/messages")
@app.delete("/ai/messages")
def clear_ai_messages(user: dict[str, Any] = Depends(community_user)) -> dict[str, str]:
    execute("DELETE FROM ai_messages WHERE user_id=?", (user["id"],))
    return {"status": "cleared"}


@app.post("/guide/chat")
@app.post("/ai/chat")
def ai_chat(body: AiChatIn, user: dict[str, Any] = Depends(community_user)) -> dict[str, Any]:
    content = body.content.strip()
    if not content:
        raise HTTPException(422, "Enter a message first")
    moderate_text(content)
    user_id = user["id"]
    thread_start_id = ensure_ai_thread(user_id)
    about_id = body.about_recommendation_id
    rec_ids: list[int] = []
    about_payload: Optional[dict[str, Any]] = None
    if body.client_request_id:
        with db() as conn:
            existing = previous_noa_turn(conn, user_id, body, content)
        if existing:
            return noa_turn_response(user_id, *existing)

    if about_id:
        rec = recommendation_raw_for_user(about_id, user_id)
        if not is_current_introduction(rec) and not find_pair_connection(user_id, recommendation_peer(rec, user_id)):
            raise HTTPException(404, "Recommendation not found")
        about_payload = recommendation_payload(rec, user_id, full_context=True)

    used = "local-dev-rule-analyzer"
    scoped_feedback = bool(about_payload and NOA_FEEDBACK_OPINION.search(content))
    hosted = None
    activity_turn = None
    if about_payload and not scoped_feedback:
        assistant_text = compose_person_reply(about_payload)
        rec_ids = [int(about_payload["id"])]
    elif not about_payload:
        activity_prompt = noa_activity_followup(user_id, content)
        activity_turn = noa_activity_turn(user, activity_prompt, body.time_zone)
        if activity_turn and activity_turn[1].get("followup"):
            activity_turn[1]["prompt"] = activity_prompt
        preference = get_noa_model_preference(user) if activity_turn is None else None
        if preference and preference["available"] and preference["enabled"]:
            # The provider receives a fixed instruction and the current text, with no account or history data.
            try:
                hosted = ask_live_noa(content)
            except RuntimeError:
                used = "local-fallback"
    with db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        # A reply started before a clear must not write into the new conversation.
        if not conn.execute("SELECT 1 FROM ai_messages WHERE id=? AND user_id=?", (thread_start_id, user_id)).fetchone():
            raise HTTPException(409, "Your Noa conversation was cleared. Send a new message to start again.")
        existing = previous_noa_turn(conn, user_id, body, content) if body.client_request_id else None
        if existing:
            user_row, assistant_row = existing
        else:
            category = "conversation"
            draft_id = memory_id = None
            activity_payload = None
            if scoped_feedback:
                chinese = bool(re.search(r"[\u3400-\u9fff]", content))
                category, assistant_text, draft_id, memory_id = suggest_noa_memory(
                    conn, user_id, "feedback", ("feedback", content[:500]), chinese,
                )
            elif activity_turn is not None:
                category = "activity"
                assistant_text, activity_payload = activity_turn
                if activity_payload.get("offer_private_match"):
                    category, _, draft_id, memory_id = interpret_noa_turn(conn, user_id, content)
            elif not about_payload:
                category, assistant_text, draft_id, memory_id = interpret_noa_turn(conn, user_id, content)
                current_scope = noa_provider_scope(ai_runtime()) if hosted else None
                if hosted and category == "conversation" and not draft_id and not memory_id and noa_model_enabled(conn, user_id, current_scope):
                    chinese = bool(re.search(r"[\u3400-\u9fff]", content))
                    if not NOA_NEGATED_INTENT.search(content) and not noa_personal_reply(conn, user_id, content, chinese):
                        proposal = grounded_hosted_plan(hosted["draft"], content)
                        if proposal:
                            draft_id = insert_plan(conn, user_id, proposal, "noa_chat")["id"]
                            category = "plan" if proposal.time_window else "intent"
                            assistant_text = noa_draft_reply(chinese)
                        else:
                            assistant_text = hosted["reply"]
                        used = "openai-compatible"
            user_row = insert_ai_message(conn, user_id, "user", content, about_recommendation_id=about_id,
                                         category=category, client_request_id=body.client_request_id)
            assistant_row = insert_ai_message(conn, user_id, "assistant", assistant_text, rec_ids, about_id,
                                              category=category, intent_draft_id=draft_id, memory_suggestion_id=memory_id,
                                              reply_to_id=user_row["id"], used_provider=used, activity_payload=activity_payload)
    return noa_turn_response(user_id, user_row, assistant_row)


def previous_noa_turn(conn: sqlite3.Connection, user_id: int, body: AiChatIn, content: str) -> Optional[tuple[dict[str, Any], dict[str, Any]]]:
    row = conn.execute("SELECT * FROM ai_messages WHERE user_id=? AND client_request_id=?",
                       (user_id, body.client_request_id)).fetchone()
    if row is None:
        return None
    if row["content"] != content or row["about_recommendation_id"] != body.about_recommendation_id:
        raise HTTPException(409, "This request ID already belongs to a different message")
    reply = conn.execute("SELECT * FROM ai_messages WHERE user_id=? AND reply_to_id=?", (user_id, row["id"])).fetchone()
    if reply is None:
        return None
    return dict(row), dict(reply)


def noa_turn_response(user_id: int, user_row: dict[str, Any], assistant_row: dict[str, Any]) -> dict[str, Any]:
    assistant = hydrate_ai_message(assistant_row, user_id)
    memory = assistant["memory_suggestion"]
    return {
        "user_message": hydrate_ai_message(user_row, user_id),
        "assistant_message": assistant,
        "ai": public_ai_status(assistant_row["used_provider"]),
        "analysis": [{"label": memory["value"], "signal_type": memory["kind"]}] if memory else [],
    }


def waiting_user_ids(user_id: int) -> set[int]:
    excluded = linked_user_ids(user_id) | unavailable_peer_ids(user_id)
    rows = query(
        """SELECT r.source_user_id, r.candidate_user_id
        FROM recommendation_decisions d
        JOIN recommendations r ON r.id=d.recommendation_id
        WHERE d.user_id=? AND d.decision='interested' AND r.status!='stale'
        AND (r.expires_at IS NULL OR r.expires_at>?)
        AND NOT EXISTS (SELECT 1 FROM recommendation_decisions newer WHERE newer.recommendation_id=r.id
                        AND newer.user_id=d.user_id AND newer.id>d.id)""",
        (user_id, now_iso()),
    )
    waiting: set[int] = set()
    for row in rows:
        other = row["candidate_user_id"] if row["source_user_id"] == user_id else row["source_user_id"]
        other_id = int(other)
        if other_id != user_id and other_id not in excluded:
            waiting.add(other_id)
    return waiting


def linked_user_ids(user_id: int) -> set[int]:
    rows = query(
        """SELECT user_a_id, user_b_id FROM connections
        WHERE status!='closed' AND (user_a_id=? OR user_b_id=?)""",
        (user_id, user_id),
    )
    linked: set[int] = set()
    for row in rows:
        other = row["user_b_id"] if row["user_a_id"] == user_id else row["user_a_id"]
        if other != user_id:
            linked.add(int(other))
    return linked


def find_pair_connection(user_a: int, user_b: int) -> Optional[dict[str, Any]]:
    rows = query(
        """SELECT * FROM connections
        WHERE status!='closed' AND (
            (user_a_id=? AND user_b_id=?) OR (user_a_id=? AND user_b_id=?)
        )""",
        (user_a, user_b, user_b, user_a),
    )
    if not rows:
        return None

    def rank(row: dict[str, Any]) -> tuple[int, int, int]:
        last = one("SELECT id FROM messages WHERE connection_id=? ORDER BY id DESC LIMIT 1", (row["id"],))
        status_rank = 0 if row["status"] == "active" else 1 if row["status"] == "privacy_pending" else 2
        return (status_rank, -(int(last["id"]) if last else 0), -int(row["id"]))

    return min(rows, key=rank)


SHARE_FIELDS = ("Name", "City", "Current intent", "Introduction topics", "Confirmed signals")


def plan_match_fields(plan: dict[str, Any]) -> dict[str, str]:
    return {
        "topic": str(plan.get("plan_topic") or ""),
        "time_window": str(plan.get("plan_time_window") or ""),
        "location": str(plan.get("plan_location") or ""),
    }


def share_snapshot(rec: dict[str, Any], user_id: int, selected: Optional[list[str]] = None) -> list[dict[str, str]]:
    profile = one("SELECT * FROM user_profiles WHERE user_id=?", (user_id,)) or {}
    raw_evidence = decode_json(rec.get("evidence_json"), {})
    evidence = raw_evidence if isinstance(raw_evidence, dict) else {}
    plan_id = rec.get("source_intent_id") if rec["source_user_id"] == user_id else evidence.get("candidate_plan_id")
    plan = one("SELECT * FROM connection_intents WHERE id=? AND user_id=?", (plan_id, user_id)) if plan_id else None
    values = {}
    if _pref_on(profile.get("show_name")) and profile.get("display_name"):
        values["Name"] = profile["display_name"]
    if _pref_on(profile.get("show_city")) and profile.get("city"):
        values["City"] = profile["city"]
    if _pref_on(profile.get("show_intent")) and plan:
        fields = plan_match_fields(plan)
        # A legacy plan may contain raw chat. Only the confirmed structured fields are eligible.
        if fields["topic"]:
            values["Current intent"] = " · ".join(value for value in fields.values() if value)
    if _pref_on(profile.get("show_intent")) and user_id == rec["candidate_user_id"] and not plan:
        preferences = introduction_preferences(user_id)
        if preferences["enabled"]:
            offered = set(canonical_match_tags([
                tag for item in preferences["topics"] + preferences["activities"] for tag in [item, *keywords(item)]
            ]))
            topics = [tag for tag in evidence.get("shared_tags", []) if tag in offered]
            if topics:
                values["Introduction topics"] = ", ".join(topics)
    if _pref_on(profile.get("show_signals")):
        signals = query(
            """SELECT DISTINCT label FROM profile_signals WHERE user_id=? AND confirmation_status='confirmed'
               AND COALESCE(source_type,'')!='noa_live_analysis'
               AND (expires_at IS NULL OR expires_at>?) ORDER BY label LIMIT 8""",
            (user_id, now_iso()),
        )
        if signals:
            values["Confirmed signals"] = ", ".join(item["label"] for item in signals)
    return [{"key": key, "value": str(values[key])} for key in SHARE_FIELDS if key in values and (selected is None or key in selected)]


def share_revision(fields: list[dict[str, str]]) -> str:
    return hashlib.sha256(encode_json(fields).encode()).hexdigest()


def introduction_preview(rec: dict[str, Any], user_id: int) -> dict[str, Any]:
    fields = share_snapshot(rec, user_id)
    return {"fields": fields, "revision": share_revision(fields)}


def recommendation_raw_for_user(rec_id: int, user_id: int) -> dict[str, Any]:
    rec = one("SELECT * FROM recommendations WHERE id=? AND (source_user_id=? OR candidate_user_id=?)", (rec_id, user_id, user_id))
    if not rec or recommendation_peer(rec, user_id) in unavailable_peer_ids(user_id):
        raise HTTPException(404, "Introduction not found")
    if not has_introduction_offer(rec, user_id):
        raise HTTPException(404, "Introduction not found")
    return rec


def has_introduction_offer(rec: dict[str, Any], user_id: int) -> bool:
    if user_id == rec["source_user_id"] or rec["status"] == "mutual_interest":
        return True
    offer = one(
        """SELECT decision FROM recommendation_decisions WHERE recommendation_id=? AND user_id=?
           ORDER BY id DESC LIMIT 1""", (rec["id"], rec["source_user_id"]),
    )
    return bool(offer and offer["decision"] == "interested")


@app.get("/introductions/{rec_id}/preview")
def get_introduction_preview(rec_id: int, user: dict[str, Any] = Depends(community_user)) -> dict[str, Any]:
    rec = recommendation_raw_for_user(rec_id, user["id"])
    if not is_current_introduction(rec):
        raise HTTPException(409, "This introduction is no longer available")
    return introduction_preview(rec, user["id"])


def offered_share_details(rec: dict[str, Any], user_id: int) -> Optional[list[dict[str, str]]]:
    receipt = one(
        "SELECT fields,revision FROM introduction_consents WHERE recommendation_id=? AND user_id=?",
        (rec["id"], user_id),
    )
    if not receipt:
        return None
    details = share_snapshot(rec, user_id, decode_json(receipt["fields"], []))
    return details if hmac.compare_digest(receipt["revision"], share_revision(details)) else []


def connection_share_details(connection: dict[str, Any], user_id: int) -> Optional[list[dict[str, str]]]:
    side = "a" if connection["user_a_id"] == user_id else "b"
    revision = connection[f"share_{side}_revision"]
    if not revision and not connection[f"privacy_{side}"]:
        return None if connection["status"] == "active" else []
    if not connection[f"privacy_{side}_confirmed"]:
        return []
    rec_id = connection[f"share_{side}_rec_id"] or connection["recommendation_id"]
    rec = one("SELECT * FROM recommendations WHERE id=?", (rec_id,)) if rec_id else None
    details = share_snapshot(rec, user_id, decode_json(connection[f"privacy_{side}"], [])) if rec else []
    return details if not revision or hmac.compare_digest(revision, share_revision(details)) else []


def acceptance_receipt(rec: dict[str, Any], user_id: int) -> Optional[dict[str, Any]]:
    rows = query(
        """SELECT c.recommendation_id,c.fields,c.revision FROM introduction_consents c
           JOIN recommendations r ON r.id=c.recommendation_id WHERE c.user_id=? AND
           ((r.source_user_id=? AND r.candidate_user_id=?) OR (r.source_user_id=? AND r.candidate_user_id=?))
           AND r.status!='stale' AND EXISTS (
             SELECT 1 FROM recommendation_decisions d WHERE d.recommendation_id=r.id AND d.user_id=c.user_id
             AND d.decision='interested' AND d.id=(SELECT MAX(d2.id) FROM recommendation_decisions d2
                 WHERE d2.recommendation_id=r.id AND d2.user_id=c.user_id))
           ORDER BY c.created_at DESC LIMIT 1""",
        (user_id, rec["source_user_id"], rec["candidate_user_id"], rec["candidate_user_id"], rec["source_user_id"]),
    )
    if not rows:
        return None
    receipt = rows[0]
    own_card = one("SELECT * FROM recommendations WHERE id=?", (receipt["recommendation_id"],))
    fields = decode_json(receipt["fields"], [])
    if own_card and hmac.compare_digest(receipt["revision"], share_revision(share_snapshot(own_card, user_id, fields))):
        return receipt
    return None


def apply_introduction_receipts(conn_id: int, rec: dict[str, Any]) -> None:
    connection = one("SELECT * FROM connections WHERE id=?", (conn_id,))
    if not connection or connection["status"] == "closed":
        return
    connection = refresh_connection_sharing(connection)
    for side in ("a", "b"):
        receipt = acceptance_receipt(rec, connection[f"user_{side}_id"])
        if receipt:
            execute(
                f"""UPDATE connections SET privacy_{side}_confirmed=1,privacy_{side}=?,
                    share_{side}_revision=?,share_{side}_rec_id=? WHERE id=? AND status!='closed'""",
                (receipt["fields"], receipt["revision"], receipt["recommendation_id"], conn_id),
            )
    open_active_connection(conn_id)


@app.post("/introductions/{rec_id}/respond")
def respond_to_introduction(rec_id: int, body: IntroductionResponseIn, user: dict[str, Any] = Depends(community_user)) -> dict[str, Any]:
    rec = recommendation_raw_for_user(rec_id, user["id"])
    peer_id = recommendation_peer(rec, user["id"])
    existing = find_pair_connection(user["id"], peer_id)
    if existing:
        if body.decision == "decline":
            raise HTTPException(409, "Manage this connection in Messages")
        return {"recommendation": recommendation_payload(rec, user["id"]),
                "connection": connection_payload(existing, user["id"])}
    if not is_current_introduction(rec):
        raise HTTPException(409, "This introduction is no longer available")
    if rec["source_intent_id"] and not active_social_plans(rec["source_user_id"], rec["source_intent_id"]) and rec["status"] != "mutual_interest":
        raise HTTPException(409, "This plan is no longer looking for introductions")
    if body.decision == "accept":
        peer_open = one("SELECT accepts_online FROM user_profiles WHERE user_id=?", (peer_id,))
        if peer_open and not _pref_on(peer_open["accepts_online"]):
            raise HTTPException(409, "This person has paused new introductions")
        current = share_snapshot(rec, user["id"])
        if not body.revision or not hmac.compare_digest(body.revision, share_revision(current)):
            raise HTTPException(409, "Your sharing preview changed. Review it again before accepting.")
        offered = [field["key"] for field in current]
        selected = offered if body.share_fields is None else list(dict.fromkeys(body.share_fields))
        if any(key not in offered for key in selected):
            raise HTTPException(422, "Select only fields in your sharing preview")
        revision = share_revision([field for field in current if field["key"] in selected])
        execute(
            """INSERT INTO introduction_consents(recommendation_id,user_id,fields,revision,created_at) VALUES(?,?,?,?,?)
            ON CONFLICT(recommendation_id,user_id) DO UPDATE SET fields=excluded.fields,revision=excluded.revision,created_at=excluded.created_at""",
            (rec_id, user["id"], encode_json(selected), revision, now_iso()),
        )
        result = decide_recommendation(rec_id, DecisionIn(decision="interested"), user)
        if user["id"] == rec["source_user_id"]:
            notify_introduction(peer_id, "introduction_offered", rec_id)
            participant = one("SELECT is_test_account FROM users WHERE id=?", (peer_id,))
            if participant and not participant["is_test_account"]:
                record_social_event("introduction_offered", rec["source_intent_id"], rec_id)
        if result["connection"]:
            conn_id = result["connection"]["id"]
            apply_introduction_receipts(conn_id, rec)
            result["connection"] = get_connection(conn_id, user)
        return result
    execute("DELETE FROM introduction_consents WHERE recommendation_id=? AND user_id=?", (rec_id, user["id"]))
    return decide_recommendation(rec_id, DecisionIn(decision="not_relevant"), user)


def refresh_connection_sharing(row: dict[str, Any]) -> dict[str, Any]:
    if row["status"] == "closed":
        return row
    for side in ("a", "b"):
        revision = row.get(f"share_{side}_revision")
        if not revision:
            continue
        rec_id = row.get(f"share_{side}_rec_id") or row["recommendation_id"]
        rec = one("SELECT * FROM recommendations WHERE id=?", (rec_id,))
        chosen = decode_json(row[f"privacy_{side}"], [])
        current = share_snapshot(rec, row[f"user_{side}_id"], chosen) if rec else []
        if rec and hmac.compare_digest(revision, share_revision(current)):
            continue
        execute(
            f"UPDATE connections SET privacy_{side}_confirmed=0,status='privacy_pending' WHERE id=? AND status!='closed'",
            (row["id"],),
        )
        row = {**row, f"privacy_{side}_confirmed": 0, "status": "privacy_pending"}
    return row


@app.get("/introductions/overview")
def introduction_overview(user: dict[str, Any] = Depends(community_user)) -> dict[str, Any]:
    recent = list_recommendations(user)
    connections = list_connections(user)
    user_id = user["id"]
    history = query(
        """SELECT r.id AS recommendation_id,d.decision,d.created_at,r.status
           FROM recommendation_decisions d JOIN recommendations r ON r.id=d.recommendation_id
           WHERE d.user_id=? AND d.id=(SELECT MAX(d2.id) FROM recommendation_decisions d2
                                      WHERE d2.user_id=d.user_id AND d2.recommendation_id=r.id)
           ORDER BY d.id DESC LIMIT 40""",
        (user_id,),
    )
    return {
        "suggested": [item for item in recent if item["viewer_side"] == "source"],
        "incoming": [item for item in recent if item["viewer_side"] == "candidate"],
        "waiting": list_waiting(user), "connections": connections, "history": history,
        "notifications": recent_notifications(user, introductions_only=True),
    }


def create_connection_if_mutual(rec: dict[str, Any]) -> Optional[dict[str, Any]]:
    source_id = int(rec["source_user_id"])
    candidate_id = int(rec["candidate_user_id"])
    with db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        if candidate_id in unavailable_peer_ids(source_id):
            return None
        interested = conn.execute(
            """SELECT recommendation_id,user_id,source_user_id,source_intent_id FROM (
                SELECT r.id AS recommendation_id, d.decision, d.user_id, r.source_user_id, r.source_intent_id,
                       ROW_NUMBER() OVER (PARTITION BY d.user_id ORDER BY d.id DESC) AS position
                FROM recommendation_decisions d JOIN recommendations r ON d.recommendation_id=r.id
                WHERE d.user_id IN (?,?) AND r.status!='stale' AND (r.expires_at IS NULL OR r.expires_at>?)
                AND ((r.source_user_id=? AND r.candidate_user_id=?) OR (r.source_user_id=? AND r.candidate_user_id=?))
            ) WHERE position=1 AND decision='interested'""",
            (source_id, candidate_id, now_iso(), source_id, candidate_id, candidate_id, source_id),
        ).fetchall()
        if len(interested) != 2:
            return None
        existing = find_pair_connection(source_id, candidate_id)
        if existing:
            conn_id = existing["id"]
        else:
            conn_id = conn.execute(
                """INSERT INTO connections(user_a_id,user_b_id,recommendation_id,status,created_at)
                   VALUES(?,?,?,'privacy_pending',?)""",
                (source_id, candidate_id, rec["id"], now_iso()),
            ).lastrowid
            for decision in interested:
                if decision["source_intent_id"] and decision["user_id"] == decision["source_user_id"]:
                    conn.execute("INSERT OR IGNORE INTO connection_plan_credits VALUES (?,?)",
                                 (conn_id, decision["source_intent_id"]))
        conn.execute("UPDATE recommendations SET status='mutual_interest' WHERE id=?", (rec["id"],))
    open_active_connection(conn_id)
    record_connection_stage(conn_id, "mutual_acceptance")
    return one("SELECT * FROM connections WHERE id=? AND status!='closed'", (conn_id,))


def record_connection_stage(conn_id: int, event: str) -> None:
    rows = query(
        """SELECT COALESCE(credit.intent_id,r.source_intent_id) AS intent_id,r.id AS rec_id
           FROM connections c JOIN recommendations r ON r.id=c.recommendation_id
           LEFT JOIN connection_plan_credits credit ON credit.connection_id=c.id
           JOIN users a ON a.id=c.user_a_id JOIN users b ON b.id=c.user_b_id
           WHERE c.id=? AND a.is_test_account=0 AND b.is_test_account=0 AND a.role='user' AND b.role='user'""",
        (conn_id,),
    )
    for row in rows:
        record_social_event(event, row["intent_id"], row["rec_id"], conn_id)


def open_active_connection(conn_id: int) -> None:
    with db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        raw = conn.execute("SELECT * FROM connections WHERE id=?", (conn_id,)).fetchone()
        if not raw or raw["status"] == "closed" or not raw["privacy_a_confirmed"] or not raw["privacy_b_confirmed"]:
            return
        conn.execute("UPDATE connections SET status='active' WHERE id=?", (conn_id,))
        if not conn.execute("SELECT id FROM messages WHERE connection_id=? AND sender_type='system'", (conn_id,)).fetchone():
            conn.execute(
                "INSERT INTO messages(connection_id,sender_type,sender_user_id,content,created_at,status) VALUES(?,?,?,?,?,?)",
                (conn_id, "system", None, introduction_for(dict(raw)), now_iso(), "sent"),
            )


@app.post("/recommendations/{rec_id}/decision")
def decide_recommendation(rec_id: int, body: DecisionIn, user: dict[str, Any] = Depends(community_user)) -> dict[str, Any]:
    rec = recommendation_raw_for_user(rec_id, user["id"])
    if body.decision == "interested" and not is_current_introduction(rec):
        raise HTTPException(409, "This introduction is no longer available")
    if body.decision == "blocked":
        response = recommendation_payload(rec, user["id"])
        block_user(recommendation_peer(rec, user["id"]), user)
        return {"recommendation": response, "connection": None}
    execute("INSERT INTO recommendation_decisions(recommendation_id,user_id,decision,reason,created_at) VALUES(?,?,?,?,?)", (rec_id, user["id"], body.decision, body.reason, now_iso()))
    connection = create_connection_if_mutual(one("SELECT * FROM recommendations WHERE id=?", (rec_id,)) or rec) if body.decision == "interested" else None
    return {"recommendation": get_recommendation(rec_id, user), "connection": connection}


@app.post("/recommendations/{rec_id}/agree")
def agree_recommendation(rec_id: int, user: dict[str, Any] = Depends(community_user)) -> dict[str, Any]:
    rec = recommendation_raw_for_user(rec_id, user["id"])
    if not is_current_introduction(rec):
        raise HTTPException(409, "This introduction is no longer available")
    if not one("SELECT id FROM recommendation_decisions WHERE recommendation_id=? AND user_id=? AND decision='interested'", (rec_id, user["id"])):
        execute(
            "INSERT INTO recommendation_decisions(recommendation_id,user_id,decision,reason,created_at) VALUES(?,?,?,?,?)",
            (rec_id, user["id"], "interested", "Agreed to connect.", now_iso()),
        )
    connection = create_connection_if_mutual(one("SELECT * FROM recommendations WHERE id=?", (rec_id,)) or rec)
    return {"recommendation": get_recommendation(rec_id, user), "connection": connection}


@app.get("/connections")
def list_connections(user: dict[str, Any] = Depends(community_user)) -> list[dict[str, Any]]:
    rows = query(
        "SELECT * FROM connections WHERE (user_a_id=? OR user_b_id=?) AND status!='closed' ORDER BY created_at DESC",
        (user["id"], user["id"]),
    )
    chosen: dict[int, dict[str, Any]] = {}
    unavailable = unavailable_peer_ids(user["id"])
    for row in rows:
        other_id = int(row["user_b_id"] if row["user_a_id"] == user["id"] else row["user_a_id"])
        if other_id in unavailable:
            continue
        current = chosen.get(other_id)
        if current is None:
            chosen[other_id] = row
            continue
        chosen[other_id] = find_pair_connection(int(user["id"]), other_id) or current
    chats = [connection_payload(row, user["id"]) for row in chosen.values()]
    return sorted(chats, key=lambda row: (row["last_message_at"] or row["created_at"] or "", row["id"]), reverse=True)


@app.get("/connections/{connection_id}")
def get_connection(connection_id: int, user: dict[str, Any] = Depends(community_user)) -> dict[str, Any]:
    row = one("SELECT * FROM connections WHERE id=? AND (user_a_id=? OR user_b_id=?)", (connection_id, user["id"], user["id"]))
    if not row:
        raise HTTPException(404, "Connection not found")
    peer = row["user_b_id"] if row["user_a_id"] == user["id"] else row["user_a_id"]
    if peer in unavailable_peer_ids(user["id"]):
        raise HTTPException(404, "Connection not found")
    return connection_payload(row, user["id"])


def connection_payload(row: dict[str, Any], viewer_id: int) -> dict[str, Any]:
    row = refresh_connection_sharing(row)
    other_id = row["user_b_id"] if row["user_a_id"] == viewer_id else row["user_a_id"]
    intro = one(
        "SELECT content FROM messages WHERE connection_id=? AND sender_type='system' ORDER BY created_at ASC LIMIT 1",
        (row["id"],),
    )
    last = one(
        """SELECT content,created_at FROM messages WHERE connection_id=? AND status='sent' AND sender_type='user'
           ORDER BY id DESC LIMIT 1""",
        (row["id"],),
    ) if row["status"] == "active" else None
    rec = one("SELECT * FROM recommendations WHERE id=?", (row["recommendation_id"],))
    side = "a" if row["user_a_id"] == viewer_id else "b"
    viewer_rec_id = row[f"share_{side}_rec_id"]
    viewer_rec = one("SELECT * FROM recommendations WHERE id=?", (viewer_rec_id,)) if viewer_rec_id and viewer_rec_id != row["recommendation_id"] else rec
    preview = introduction_preview(viewer_rec, viewer_id) if viewer_rec else None
    if preview and row[f"privacy_{side}"] is not None:
        preview["selected_fields"] = decode_json(row[f"privacy_{side}"], [])
    starter = "What have you been enjoying lately?"
    if rec and row["status"] == "active":
        topic_scopes = {"Current intent", "Introduction topics"}
        if all(topic_scopes.intersection(decode_json(row[f"privacy_{side}"], [])) for side in ("a", "b")):
            starter = recommendation_payload(rec, viewer_id)["conversation_starter"]
    other = public_user(one("SELECT * FROM users WHERE id=?", (other_id,)))
    details = connection_share_details(row, other_id)
    other = redact_public_profile(other, {})[0] if details is None else redact_introduction_profile(other, {}, details)[0]
    return {
        **row,
        "other_user": other,
        "shared_details": details or [],
        "introduction_message": introduction_for(row) if intro and row["status"] == "active" else "",
        "last_message_preview": last["content"] if last else "",
        "last_message_at": last["created_at"] if last else None,
        "privacy_preview": preview,
        "conversation_starter": starter,
    }


def introduction_for(_: dict[str, Any]) -> str:
    return "You both chose to connect. Start with one light question and let the conversation grow."


@app.post("/connections/{connection_id}/privacy-confirmation")
def confirm_privacy(connection_id: int, body: PrivacyIn, user: dict[str, Any] = Depends(community_user)) -> dict[str, Any]:
    current = get_connection(connection_id, user)
    if current["status"] == "closed":
        raise HTTPException(409, "This connection is closed")
    raw = one("SELECT * FROM connections WHERE id=?", (connection_id,))
    side = "a" if raw["user_a_id"] == user["id"] else "b"
    rec_id = raw[f"share_{side}_rec_id"] or raw["recommendation_id"]
    rec = one("SELECT * FROM recommendations WHERE id=?", (rec_id,)) if rec_id else None
    chosen = list(dict.fromkeys(field for field in body.allowed_fields if field in SHARE_FIELDS))
    revision = None
    if rec:
        preview = introduction_preview(rec, user["id"])
        fresh_preview_required = bool(raw[f"share_{side}_revision"] or
                                      one("SELECT 1 FROM introduction_consents WHERE recommendation_id=?", (rec_id,)))
        if (fresh_preview_required or body.revision is not None) and not hmac.compare_digest(preview["revision"], body.revision or ""):
            raise HTTPException(409, "Your sharing preview changed. Review it again before confirming.")
        offered = {field["key"] for field in preview["fields"]}
        chosen = [field for field in chosen if field in offered]
        revision = share_revision([field for field in preview["fields"] if field["key"] in chosen])
    execute(
        f"""UPDATE connections SET privacy_{side}_confirmed=1,privacy_{side}=?,
           share_{side}_revision=?,share_{side}_rec_id=? WHERE id=? AND status!='closed'""",
        (encode_json(chosen), revision, rec_id, connection_id),
    )
    raw = one("SELECT * FROM connections WHERE id=?", (connection_id,))
    if raw["privacy_a_confirmed"] and raw["privacy_b_confirmed"]:
        open_active_connection(connection_id)
    return get_connection(connection_id, user)


@app.post("/connections/{connection_id}/close")
def close_connection(connection_id: int, user: dict[str, Any] = Depends(community_user)) -> dict[str, str]:
    get_connection(connection_id, user)
    raw = one("SELECT * FROM connections WHERE id=?", (connection_id,))
    execute("UPDATE connections SET status='closed', closed_at=? WHERE id=?", (now_iso(), connection_id))
    if raw:
        release_pair_after_close(int(raw["user_a_id"]), int(raw["user_b_id"]))
    return {"message": "Connection closed"}


def release_pair_after_close(user_a: int, user_b: int) -> None:
    recs = query(
        """SELECT id FROM recommendations
        WHERE (source_user_id=? AND candidate_user_id=?) OR (source_user_id=? AND candidate_user_id=?)""",
        (user_a, user_b, user_b, user_a),
    )
    for rec in recs:
        execute("DELETE FROM introduction_consents WHERE recommendation_id=?", (rec["id"],))
        execute(
            "DELETE FROM recommendation_decisions WHERE recommendation_id=? AND decision='interested' AND user_id IN (?, ?)",
            (rec["id"], user_a, user_b),
        )
        execute("UPDATE recommendations SET status='new' WHERE id=? AND status='mutual_interest'", (rec["id"],))


@app.get("/connections/{connection_id}/messages")
def list_messages(connection_id: int, user: dict[str, Any] = Depends(community_user)) -> list[dict[str, Any]]:
    connection = get_connection(connection_id, user)
    if connection["status"] != "active":
        raise HTTPException(403, "Both people must confirm visibility before viewing messages")
    with activity_service.transaction(write=True) as db_conn:
        recipient = connection["user_b_id"] if connection["user_a_id"] == user["id"] else connection["user_a_id"]
        if not notifications.available_actor(db_conn, user["id"], recipient, verified=REQUIRE_EMAIL_VERIFICATION,
                                             allow_demo=int(demo_profiles_enabled())):
            raise HTTPException(404, "Connection not found")
        current = db_conn.execute("SELECT status FROM connections WHERE id=?", (connection_id,)).fetchone()
        if not current or current["status"] != "active":
            raise HTTPException(403, "Both people must confirm visibility before viewing messages")
        rows = [dict(row) for row in db_conn.execute(
            "SELECT * FROM messages WHERE connection_id=? AND status='sent' ORDER BY id ASC", (connection_id,),
        )]
        notifications.mark_conversation_read(db_conn, user["id"], "direct_message", connection_id,
                                             (row["id"] for row in rows), now_iso())
    return [row if row["sender_type"] != "system" else {**row, "content": introduction_for(connection)} for row in rows]


@app.post("/connections/{connection_id}/messages")
def send_message(connection_id: int, body: MessageIn, user: dict[str, Any] = Depends(community_user)) -> dict[str, Any]:
    conn = get_connection(connection_id, user)
    if conn["status"] != "active":
        raise HTTPException(400, "Both sides must confirm visibility before chatting")
    if not body.content.strip():
        raise HTTPException(422, "Enter a message first")
    moderate_text(body.content)
    recipient = conn["user_b_id"] if conn["user_a_id"] == user["id"] else conn["user_a_id"]
    sent_at = now_iso()
    with activity_service.transaction(write=True) as db_conn:
        if not notifications.available_actor(db_conn, user["id"], recipient, verified=REQUIRE_EMAIL_VERIFICATION,
                                             allow_demo=int(demo_profiles_enabled())):
            raise HTTPException(404, "Connection not found")
        cur = db_conn.execute(
            """INSERT INTO messages(connection_id,sender_type,sender_user_id,content,created_at,status,origin)
            SELECT id,'user',?,?,?,'sent',? FROM connections WHERE id=? AND status='active'""",
            (user["id"], body.content, sent_at, body.origin, connection_id),
        )
        if cur.rowcount == 0:
            raise HTTPException(409, "Connection is no longer active")
        message_id = cur.lastrowid
        notifications.record(db_conn, recipient, "direct_message", connection_id, sent_at,
                             actor_id=user["id"], dedupe=str(message_id), message_id=message_id)
    if body.origin == "user":
        record_connection_stage(connection_id, "conversation_started")
        participants = one(
            """SELECT COUNT(DISTINCT sender_user_id) AS n FROM messages
               WHERE connection_id=? AND sender_type='user' AND origin='user' AND status='sent'""", (connection_id,),
        )["n"]
        if participants >= 2:
            record_connection_stage(connection_id, "two_way_conversation")
    return one("SELECT * FROM messages WHERE id=?", (message_id,))


@app.post("/connections/{connection_id}/feedback")
def submit_feedback(connection_id: int, body: FeedbackIn, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    get_connection(connection_id, user)
    cur = execute("INSERT INTO connection_feedback(connection_id,user_id,outcome,accurate_factors,improvement_factors,comment,created_at) VALUES(?,?,?,?,?,?,?)", (connection_id, user["id"], body.outcome, encode_json(body.accurate_factors), encode_json(body.improvement_factors), body.comment, now_iso()))
    return one("SELECT * FROM connection_feedback WHERE id=?", (cur.lastrowid,))


@app.get("/connections/{connection_id}/feedback-status")
def feedback_status(connection_id: int, user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    get_connection(connection_id, user)
    return {"submitted": bool(one("SELECT id FROM connection_feedback WHERE connection_id=? AND user_id=?", (connection_id, user["id"])))}


@app.post("/users/{user_id}/block")
def block_user(user_id: int, user: dict[str, Any] = Depends(community_user)) -> dict[str, str]:
    require_reportable_user(user_id, user["id"])
    actor = user["id"]
    with db() as conn:
        conn.execute("INSERT OR IGNORE INTO blocks(blocker_user_id,blocked_user_id,created_at) VALUES(?,?,?)", (actor, user_id, now_iso()))
        conn.execute(
            """UPDATE connections SET status='closed',closed_at=? WHERE status!='closed' AND
            ((user_a_id=? AND user_b_id=?) OR (user_a_id=? AND user_b_id=?))""",
            (now_iso(), actor, user_id, user_id, actor),
        )
        conn.execute(
            """DELETE FROM recommendation_decisions WHERE recommendation_id IN (
            SELECT id FROM recommendations WHERE (source_user_id=? AND candidate_user_id=?)
            OR (source_user_id=? AND candidate_user_id=?))""",
            (actor, user_id, user_id, actor),
        )
    return {"message": "Blocked"}


@app.delete("/users/{user_id}/block")
def unblock_user(user_id: int, user: dict[str, Any] = Depends(current_user)) -> dict[str, str]:
    execute("DELETE FROM blocks WHERE blocker_user_id=? AND blocked_user_id=?", (user["id"], user_id))
    return {"message": "Unblocked"}


@app.get("/me/safety")
def my_safety(user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    return {
        "blocked": query(f"""
            SELECT b.blocked_user_id AS id,
                   CASE WHEN p.show_name=1 THEN COALESCE(NULLIF({demo_profiles.PROFILE_NAME_SQL},''),u.username,'Blocked account')
                        ELSE 'Blocked account' END AS name
            FROM blocks b LEFT JOIN users u ON u.id=b.blocked_user_id AND u.status='active'
            LEFT JOIN user_profiles p ON p.user_id=u.id
            WHERE b.blocker_user_id=? ORDER BY b.created_at DESC
        """, (user["id"],)),
        "reports": query("""
            SELECT id,category,status,created_at FROM reports WHERE reporter_user_id=? ORDER BY id DESC LIMIT 50
        """, (user["id"],)),
    }


@app.post("/users/{user_id}/report")
def report_user(user_id: int, body: ReportIn, user: dict[str, Any] = Depends(community_user)) -> dict[str, Any]:
    require_reportable_user(user_id, user["id"])
    if body.connection_id is not None:
        if not one(
            """SELECT 1 FROM connections WHERE id=? AND ((user_a_id=? AND user_b_id=?)
            OR (user_a_id=? AND user_b_id=?))""",
            (body.connection_id, user["id"], user_id, user_id, user["id"]),
        ):
            raise HTTPException(404, "Connection not found")
    if body.message_id is not None and not one(
        "SELECT id FROM messages WHERE id=? AND connection_id=? AND sender_user_id=? AND status='sent'",
        (body.message_id, body.connection_id, user_id),
    ):
        raise HTTPException(404, "Message not found")
    if body.post_id is not None:
        post = one(
            """SELECT id FROM social_posts WHERE id=? AND user_id=? AND status='active'
            AND visibility='public_tags' AND (image_review IS NULL OR image_review='approved')""",
            (body.post_id, user_id),
        )
        if not post or not can_view_shared_posts(user_id, user):
            raise HTTPException(404, "Post not found")
    cur = execute(
        """INSERT INTO reports(reporter_user_id,reported_user_id,connection_id,post_id,message_id,category,description,status,created_at)
        VALUES(?,?,?,?,?,?,?,'open',?)""",
        (user["id"], user_id, body.connection_id, body.post_id, body.message_id, body.category, body.description, now_iso()),
    )
    return one("SELECT * FROM reports WHERE id=?", (cur.lastrowid,))


def require_reportable_user(target: int, actor: int) -> None:
    if target == actor or not one("SELECT id FROM users WHERE id=?", (target,)):
        raise HTTPException(404, "User not found")


@app.get("/admin/metrics")
def admin_metrics(_: dict[str, Any] = Depends(admin_user)) -> dict[str, Any]:
    total_users = one("SELECT COUNT(*) c FROM users")["c"]
    profiled = one("SELECT COUNT(*) c FROM user_profiles WHERE onboarding_completed=1")["c"]
    intents = one("SELECT COUNT(*) c FROM connection_intents WHERE status='active'")["c"]
    recs = one("SELECT COUNT(*) c FROM recommendations")["c"]
    interests = one("SELECT COUNT(*) c FROM recommendation_decisions WHERE decision='interested'")["c"]
    conns = one("SELECT COUNT(*) c FROM connections")["c"]
    msg_conns = one("SELECT COUNT(DISTINCT connection_id) c FROM messages WHERE sender_type='user'")["c"]
    reports = one("SELECT COUNT(*) c FROM reports WHERE status='open'")["c"]
    return {
        "registered users": total_users,
        "profiled users": profiled,
        "active intents": intents,
        "recommendations": recs,
        "one-way interests": interests,
        "mutual connections": conns,
        "connections with messages": msg_conns,
        "effective intro rate": round(msg_conns / conns, 2) if conns else 0,
        "open reports": reports,
    }


@app.get("/admin/users")
def admin_users(_: dict[str, Any] = Depends(admin_user)) -> list[dict[str, Any]]:
    return query("SELECT id,email,username,role,status,is_test_account,created_at,last_login_at FROM users ORDER BY created_at DESC")


@app.patch("/admin/users/{user_id}/status")
def admin_user_status(user_id: int, status: Literal["active", "suspended"] = Form(...), admin: dict[str, Any] = Depends(admin_user)) -> dict[str, Any]:
    if user_id == admin["id"]:
        raise HTTPException(409, "You cannot change your own admin status")
    execute("UPDATE users SET status=?, updated_at=? WHERE id=?", (status, now_iso(), user_id))
    audit("admin", admin["id"], "update_user_status", "user", user_id, {"status": status})
    return one("SELECT id,email,username,role,status FROM users WHERE id=?", (user_id,))


@app.get("/admin/reports")
def admin_reports(_: dict[str, Any] = Depends(admin_user)) -> list[dict[str, Any]]:
    return query(
        """SELECT r.*, COALESCE(m.content, p.text, NULLIF(am.text,''), CASE WHEN r.activity_message_id IS NULL
        THEN a.title || char(10) || a.location || char(10) || a.description END) AS reported_content,
        a.title AS reported_activity_title,
        CASE WHEN p.image_review='approved' AND p.status='active' THEN '/posts/' || p.id || '/photo' END AS reported_image_url
        FROM reports r
        LEFT JOIN messages m ON r.message_id=m.id
        LEFT JOIN social_posts p ON r.post_id=p.id
        LEFT JOIN activities a ON r.activity_id=a.id
        LEFT JOIN activity_messages am ON r.activity_message_id=am.id AND am.activity_id=a.id
        ORDER BY CASE r.status WHEN 'open' THEN 0 ELSE 1 END, r.created_at DESC""",
    )


@app.patch("/admin/reports/{report_id}")
def admin_report_update(report_id: int, status: Literal["dismissed", "resolved", "removed"] = Form(...), note: str = Form(""), admin: dict[str, Any] = Depends(admin_user)) -> dict[str, Any]:
    removed_post = None
    with activity_service.transaction(write=True) as conn:
        report = conn.execute("SELECT * FROM reports WHERE id=?", (report_id,)).fetchone()
        if not report:
            raise HTTPException(404, "Report not found")
        if status == "removed":
            removed_post = conn.execute("SELECT * FROM social_posts WHERE id=?", (report["post_id"],)).fetchone()
            removed_message = conn.execute("SELECT id,created_at FROM messages WHERE id=?", (report["message_id"],)).fetchone()
            if removed_post:
                remember_deletion("post", removed_post["id"], removed_post["created_at"])
            if removed_message:
                remember_deletion("message", removed_message["id"], removed_message["created_at"])
            conn.execute("UPDATE social_posts SET status='deleted' WHERE id=?", (report["post_id"],))
            conn.execute("UPDATE messages SET status='removed' WHERE id=?", (report["message_id"],))
            activities.remove_reported_content(conn, report["activity_id"], report["activity_message_id"],
                                               activities.timestamp(), remember_deletion)
        conn.execute("UPDATE reports SET status=?, admin_note=?, resolved_at=? WHERE id=?", (status, note, now_iso(), report_id))
    if removed_post:
        remove_post_photo(dict(removed_post))
    audit("admin", admin["id"], "resolve_report", "report", report_id, {"status": status})
    return one("SELECT * FROM reports WHERE id=?", (report_id,))


@app.get("/admin/photo-review")
def list_photo_review(_: dict[str, Any] = Depends(admin_user)) -> list[dict[str, Any]]:
    posts = query("""SELECT id,text,user_id,image_url,image_files,image_review,created_at FROM social_posts
                    WHERE image_review='pending' AND status='active' ORDER BY id LIMIT 100""")
    return [present_post(post) for post in posts]


@app.patch("/admin/photo-review/{post_id}")
def review_post_photo(post_id: int, body: PhotoReviewIn, admin: dict[str, Any] = Depends(admin_user)) -> dict[str, str]:
    state = "approved" if body.approved else "rejected"
    result = execute(
        "UPDATE social_posts SET image_review=? WHERE id=? AND status='active' AND image_review='pending'",
        (state, post_id),
    )
    if result.rowcount == 0:
        raise HTTPException(409, "Photo is no longer waiting for review")
    audit("admin", admin["id"], "review_photo", "post", post_id, {"status": state})
    return {"image_review": state}


@app.get("/admin/recommendations")
def admin_recommendations(_: dict[str, Any] = Depends(admin_user)) -> list[dict[str, Any]]:
    return query("SELECT * FROM recommendations ORDER BY created_at DESC LIMIT 100")


@app.get("/admin/ai-jobs")
def admin_ai_jobs(_: dict[str, Any] = Depends(admin_user)) -> list[dict[str, Any]]:
    runtime = ai_runtime()
    return [{"provider": runtime["provider"], "status": runtime["status"], "model": runtime["model"], "failed_reason": runtime["failed_reason"]}]


def init_deletion_log() -> None:
    if DELETION_DB_PATH is None:
        return
    DELETION_DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    with sqlite3.connect(DELETION_DB_PATH) as conn:
        conn.execute(
            """CREATE TABLE IF NOT EXISTS deletions (
                entity TEXT NOT NULL, entity_id INTEGER NOT NULL, entity_created_at TEXT NOT NULL,
                deleted_at TEXT NOT NULL, PRIMARY KEY(entity, entity_id, entity_created_at)
            )""",
        )
    DELETION_DB_PATH.chmod(0o600)


def remember_deletion(entity: str, entity_id: int, created_at: Optional[str]) -> None:
    if DELETION_DB_PATH is None or created_at is None:
        return
    with sqlite3.connect(DELETION_DB_PATH) as conn:
        conn.execute(
            "INSERT OR IGNORE INTO deletions(entity,entity_id,entity_created_at,deleted_at) VALUES(?,?,?,?)",
            (entity, entity_id, created_at, now_iso()),
        )


def replay_deletions() -> None:
    if DELETION_DB_PATH is None:
        return
    with sqlite3.connect(DELETION_DB_PATH) as conn:
        deletions = conn.execute("SELECT entity,entity_id,entity_created_at FROM deletions ORDER BY deleted_at").fetchall()
    for entity, entity_id, created_at in deletions:
        if entity == "account":
            if one("SELECT id FROM users WHERE id=? AND created_at=?", (entity_id, created_at)):
                delete_user_fully(entity_id, record_deletion=False)
        elif entity == "post":
            post = one("SELECT * FROM social_posts WHERE id=? AND created_at=?", (entity_id, created_at))
            if post:
                execute("UPDATE social_posts SET status='deleted' WHERE id=? AND status!='deleted'", (entity_id,))
                remove_post_photo(post)
        elif entity == "message":
            execute("UPDATE messages SET status='removed' WHERE id=? AND created_at=? AND status!='removed'", (entity_id, created_at))
        elif entity == "activity":
            with activity_service.transaction(write=True) as conn:
                removed = conn.execute("UPDATE activities SET removed_at=? WHERE id=? AND created_at=? AND removed_at IS NULL",
                                       (activities.timestamp(), entity_id, created_at))
                if removed.rowcount:
                    conn.execute("DELETE FROM activity_invites WHERE activity_id=?", (entity_id,))
        elif entity == "activity_message":
            execute("""UPDATE activity_messages SET removed_at=?,text=''
                       WHERE id=? AND created_at=? AND removed_at IS NULL""", (activities.timestamp(), entity_id, created_at))
        elif entity.startswith("activity_participant/") and entity.partition("/")[2].isdigit():
            participant = int(entity.partition("/")[2])
            with activity_service.transaction(write=True) as conn:
                if conn.execute("""
                    SELECT 1 FROM activities a JOIN users u ON u.id=? AND u.id<>a.host_id
                    WHERE a.id=? AND a.created_at=?
                """, (participant, entity_id, created_at)).fetchone():
                    activities.exclude_participant(conn, entity_id, participant, activities.timestamp())


def delete_user_fully(user_id: int, *, record_deletion: bool = True) -> None:
    recommendation_ids = "SELECT id FROM recommendations WHERE source_user_id=? OR candidate_user_id=?"
    connection_ids = "SELECT id FROM connections WHERE user_a_id=? OR user_b_id=?"
    pair = (user_id, user_id)
    with db() as conn:
        if record_deletion and DELETION_DB_PATH is not None:
            account = conn.execute("SELECT created_at FROM users WHERE id=?", (user_id,)).fetchone()
            if account:
                remember_deletion("account", user_id, account["created_at"])
        notifications.delete_for_account(conn, user_id)
        conn.execute(f"DELETE FROM ai_messages WHERE about_recommendation_id IN ({recommendation_ids})", pair)
        conn.execute(f"DELETE FROM introduction_consents WHERE recommendation_id IN ({recommendation_ids}) OR user_id=?", (*pair, user_id))
        conn.execute(f"DELETE FROM recommendation_decisions WHERE recommendation_id IN ({recommendation_ids}) OR user_id=?", (*pair, user_id))
        conn.execute(f"DELETE FROM messages WHERE connection_id IN ({connection_ids}) OR sender_user_id=?", (*pair, user_id))
        conn.execute(f"DELETE FROM connection_feedback WHERE connection_id IN ({connection_ids}) OR user_id=?", (*pair, user_id))
        conn.execute("DELETE FROM recommendations WHERE source_user_id=? OR candidate_user_id=?", pair)
        conn.execute("DELETE FROM connections WHERE user_a_id=? OR user_b_id=?", pair)
        conn.execute("DELETE FROM blocks WHERE blocker_user_id=? OR blocked_user_id=?", pair)
        conn.execute("DELETE FROM reports WHERE reporter_user_id=? OR reported_user_id=?", pair)
        conn.execute("DELETE FROM audit_logs WHERE (actor_type='user' AND actor_id=?) OR (target_type='user' AND target_id=?)", pair)
        conn.execute("DELETE FROM users WHERE id=?", (user_id,))
    for upload_path in UPLOAD_DIR.glob(f"{user_id}-*"):
        upload_path.unlink(missing_ok=True)
    for media_path in MEDIA_DIR.glob(f"{user_id}-*.jpg"):
        try:
            media_path.unlink(missing_ok=True)
        except OSError:
            logger.error("Could not remove media file for deleted account %s", user_id)


def seed_dev_data() -> None:
    if not demo_profiles_enabled() or not demo_profiles.ASSET_DIR.is_dir():
        return
    with closing(db()) as conn, conn:
        conn.execute("BEGIN IMMEDIATE")
        timestamp = now_iso()
        demo_profiles.seed_admin(conn, timestamp, hash_password)
        demo_profiles.seed_accounts(conn, timestamp, hash_password)
    if os.getenv("SEED_SOCIALPERSONA_PREVIEW") == "1":
        imported = import_socialpersona_preview(PROJECT_ROOT / "data" / "datasets" / "socialpersona" / "users")
        if imported:
            logger.info("Imported %d local SocialPersona preview profiles", imported)


def has_research_preview(user_id: int) -> bool:
    return one("SELECT 1 FROM demo_research_imports WHERE user_id=?", (user_id,)) is not None


def import_socialpersona_preview(source: Path) -> int:
    if not demo_profiles_enabled() or not source.is_dir():
        return 0
    with closing(db()) as conn, conn:
        conn.execute("BEGIN IMMEDIATE")
        return demo_research.import_accounts(conn, source, now_iso(), moderate_text)


activity_service = activities.ActivityService(
    db, moderate_text, normalize_photo, MAX_PHOTO_BYTES, lambda: PRODUCTION, DIRECTORY_QUERY, directory_parameters,
)
find_activities = activity_service.find_activities
visible_activity = activity_service.visible_activity
hosted_activities = activity_service.hosted_activities
app.include_router(activities.router(activity_service, community_user, admin_user, audit, encode_json, remember_deletion))
app.include_router(notifications.router(activity_service, community_user, now_iso, lambda: REQUIRE_EMAIL_VERIFICATION))
