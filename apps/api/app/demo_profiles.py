"""Development-only fictional profiles illustrated by Untitled UI stock avatars."""

import json
import os
import re
from pathlib import Path

ASSET_DIR = Path(__file__).resolve().parents[1] / "demo-avatars"
DOMAIN = "weave-demo.invalid"
RETIRED_DOMAIN = "socialpersona.local"
AVATAR_ROUTE = "/demo/avatars/v1"
IMAGE_NAME = re.compile(r"[0-9]{3}\.webp")
FIXTURE_ACCOUNT_SQL = f"(u.is_test_account=1 AND u.email LIKE '%@{DOMAIN}')"
PROFILE_NAME_SQL = f"""CASE
    WHEN {FIXTURE_ACCOUNT_SQL} AND u.email=u.username||'@{DOMAIN}'
         AND u.username='user'||CAST(substr(u.username,5) AS INTEGER)
         AND CAST(substr(u.username,5) AS INTEGER)>0
         AND p.display_name=printf('Example %02d',CAST(substr(u.username,5) AS INTEGER))
    THEN printf('User %02d',CAST(substr(u.username,5) AS INTEGER))
    ELSE p.display_name END"""


def available_identity_sql(allow_demo_param: str) -> str:
    return (f"u.email NOT LIKE '%@{RETIRED_DOMAIN}' AND "
            f"(u.email NOT LIKE '%@{DOMAIN}' OR ({allow_demo_param}=1 AND {FIXTURE_ACCOUNT_SQL}))")

# Fictional preferences authored for Weave. Avatar subjects did not supply this data.
EXAMPLE_INTERESTS = (
    ("photography", "coffee", "Film walks and a table by the window."),
    ("coffee", "exhibitions", "Always up for a new café or a small gallery."),
    ("cycling", "outdoors", "Slow morning rides and long routes by the water."),
    ("music", "coffee", "Record shops, small gigs, and espresso."),
    ("exhibitions", "design", "Art openings and things made by hand."),
    ("travel", "photography", "Taking the train somewhere new with my camera."),
    ("reading", "coffee", "Bookstores and a coffee after the last chapter."),
    ("music", "photography", "Live music and late afternoon light."),
)


def is_fixture_email(email: str) -> bool:
    return email.endswith(f"@{DOMAIN}")


def is_retired_email(email: str) -> bool:
    return email.endswith(f"@{RETIRED_DOMAIN}")


def enabled(production: bool) -> bool:
    return not production and os.getenv("SEED_DEMO_PROFILES", "1") == "1"


def avatar_path(filename: str) -> Path | None:
    if not IMAGE_NAME.fullmatch(filename):
        return None
    path = ASSET_DIR / filename
    return path if path.is_file() else None


def seed_accounts(conn, timestamp, hash_password):
    for path in sorted(ASSET_DIR.glob("*.webp")):
        if not IMAGE_NAME.fullmatch(path.name):
            continue
        index = int(path.stem)
        if index < 1:
            continue
        username = f"user{index}"
        email = f"{username}@{DOMAIN}"
        if conn.execute("SELECT 1 FROM users WHERE email=? OR lower(username)=?", (email, username)).fetchone():
            continue
        password = hash_password(os.getenv("DEV_DEMO_PASSWORD") or username)
        user_id = conn.execute(
            """INSERT INTO users(email,password_hash,username,role,status,is_test_account,email_verified_at,created_at,updated_at)
               VALUES(?,?,?,'user','active',1,?,?,?)""",
            (email, password, username, timestamp, timestamp, timestamp),
        ).lastrowid
        first, second, bio = EXAMPLE_INTERESTS[(index - 1) % len(EXAMPLE_INTERESTS)]
        conn.execute(
            """INSERT INTO user_profiles(user_id,display_name,avatar_url,city,bio,age_confirmed,accepts_local,
               accepts_online,onboarding_completed,discoverable,created_at,updated_at)
               VALUES(?,?,?,'Online',?,1,0,1,1,1,?,?)""",
            (user_id, f"User {index:02d}", f"{AVATAR_ROUTE}/{path.name}", bio, timestamp, timestamp),
        )
        conn.executemany(
            """INSERT INTO profile_signals(user_id,signal_type,label,normalized_label,confidence,confirmation_status,
               source_type,source_post_ids,created_at,updated_at)
               VALUES(?,'stable_interest',?,?,1,'confirmed','weave_demo','[]',?,?)""",
            [(user_id, interest, interest, timestamp, timestamp) for interest in (first, second)],
        )
        conn.execute(
            """INSERT INTO introduction_preferences(user_id,enabled,topics,activities,availability,location,circle,updated_at)
               VALUES(?,1,?,'[]','','','',?)""",
            (user_id, json.dumps([first, second]), timestamp),
        )


def seed_admin(conn, timestamp, hash_password):
    email = f"user0@{DOMAIN}"
    if conn.execute("SELECT 1 FROM users WHERE email=? OR lower(username)='user0'", (email,)).fetchone():
        return
    admin_password = os.getenv("DEV_ADMIN_PASSWORD")
    if not admin_password:
        return
    password = hash_password(admin_password)
    user_id = conn.execute(
        """INSERT INTO users(email,password_hash,username,role,status,is_test_account,email_verified_at,created_at,updated_at)
           VALUES(?,?,'user0','admin','active',1,?,?,?)""",
        (email, password, timestamp, timestamp, timestamp),
    ).lastrowid
    conn.execute(
        """INSERT INTO user_profiles(user_id,display_name,age_confirmed,onboarding_completed,created_at,updated_at)
           VALUES(?,'Development admin',1,1,?,?)""",
        (user_id, timestamp, timestamp),
    )
