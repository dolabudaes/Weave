"""Private discovery preferences and bounded, explainable activity ranking."""
from __future__ import annotations

from collections import Counter
from datetime import datetime, timedelta, timezone
import re
from typing import Literal, Optional
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import HTTPException
from pydantic import BaseModel, Field, field_validator


TimePreference = Literal["any", "weekdays", "weekends"]
ActivitySort = Literal["recommended", "soon", "nearby"]
MAX_RANKED_ACTIVITIES = 240
CITY = re.compile(r"[^\W\d_](?:[^\W\d_]|[ .’'-])*")


class DiscoveryPreferencesIn(BaseModel):
    city: Optional[str] = Field(default=None, max_length=60)
    time_preference: Optional[TimePreference] = None
    time_zone: Optional[str] = Field(default=None, max_length=64)
    personalize: Optional[bool] = None
    use_activity_history: Optional[bool] = None
    use_shared_posts_for_matching: Optional[bool] = None
    interests: Optional[list[str]] = Field(default=None, max_length=30)

    @field_validator("city")
    @classmethod
    def city_name_only(cls, value):
        if value is None:
            return None
        city = " ".join(value.strip().split())
        if city and not CITY.fullmatch(city):
            raise ValueError("Enter a city name without an address or coordinates")
        return city

    @field_validator("time_zone")
    @classmethod
    def available_zone(cls, value):
        if value is None:
            return None
        try:
            return ZoneInfo(value).key
        except (ValueError, ZoneInfoNotFoundError):
            raise ValueError("Choose a valid time zone") from None

    @field_validator("interests")
    @classmethod
    def validate_interests(cls, values):
        if values is not None and any(not value.strip() or len(value) > 100 for value in values):
            raise ValueError("Keep each interest between 1 and 100 characters")
        return values


def init_schema(conn) -> None:
    conn.execute("""CREATE TABLE IF NOT EXISTS discovery_preferences (
        user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        city TEXT NOT NULL DEFAULT '', time_preference TEXT NOT NULL DEFAULT 'any',
        time_zone TEXT NOT NULL DEFAULT 'UTC', personalize INTEGER NOT NULL DEFAULT 1,
        use_activity_history INTEGER NOT NULL DEFAULT 1,
        CHECK(time_preference IN ('any', 'weekdays', 'weekends')),
        CHECK(personalize IN (0,1)), CHECK(use_activity_history IN (0,1))
    )""")
    columns = {row[1] for row in conn.execute("PRAGMA table_info(discovery_preferences)")}
    if "use_shared_posts_for_matching" not in columns:
        conn.execute("""ALTER TABLE discovery_preferences ADD COLUMN use_shared_posts_for_matching
                        INTEGER NOT NULL DEFAULT 0 CHECK(use_shared_posts_for_matching IN (0,1))""")


def get_preferences(conn, user_id):
    row = conn.execute("""SELECT city,time_preference,time_zone,personalize,use_activity_history,use_shared_posts_for_matching
                          FROM discovery_preferences WHERE user_id=?""", (user_id,)).fetchone()
    if row:
        result = {**dict(row), "personalize": bool(row["personalize"]),
                  "use_activity_history": bool(row["use_activity_history"]),
                  "use_shared_posts_for_matching": bool(row["use_shared_posts_for_matching"])}
    else:
        profile = conn.execute("SELECT city FROM user_profiles WHERE user_id=?", (user_id,)).fetchone()
        prior_city = (profile["city"] or "").strip() if profile else ""
        result = {"city": prior_city if len(prior_city) <= 60 and CITY.fullmatch(prior_city) else "",
                  "time_preference": "any", "time_zone": "UTC", "personalize": True, "use_activity_history": True,
                  "use_shared_posts_for_matching": False}
    result["interests"] = [row["interest_slug"] for row in conn.execute(
        "SELECT interest_slug FROM interest_follows WHERE user_id=? ORDER BY interest_slug", (user_id,))]
    return result


def update_preferences(conn, user_id, changes, interest_key):
    following = changes.get("interests")
    if following is not None:
        slugs = sorted({interest_key(value) for value in following})
        if "" in slugs:
            raise HTTPException(422, "Choose a named interest")
        conn.execute("DELETE FROM interest_follows WHERE user_id=?", (user_id,))
        conn.executemany("INSERT INTO interest_follows(user_id,interest_slug) VALUES (?,?)",
                         ((user_id, slug) for slug in slugs))
    previous = get_preferences(conn, user_id)
    settings = {**previous, **{name: value for name, value in changes.items() if name != "interests" and value is not None}}
    conn.execute("""INSERT INTO discovery_preferences(user_id,city,time_preference,time_zone,personalize,use_activity_history,
        use_shared_posts_for_matching)
        VALUES (:user_id,:city,:time_preference,:time_zone,:personalize,:use_activity_history,:use_shared_posts_for_matching)
        ON CONFLICT(user_id) DO UPDATE SET city=excluded.city,time_preference=excluded.time_preference,
        time_zone=excluded.time_zone,personalize=excluded.personalize,use_activity_history=excluded.use_activity_history,
        use_shared_posts_for_matching=excluded.use_shared_posts_for_matching""",
        {**settings, "user_id": user_id})
    return settings


def clear_preferences(conn, user_id, interest_key):
    return update_preferences(conn, user_id, {"city": "", "interests": [], "time_preference": "any", "time_zone": "UTC",
                                              "personalize": False, "use_activity_history": False,
                                              "use_shared_posts_for_matching": False}, interest_key)


def city_matches(location: str, city: str) -> bool:
    if not city:
        return False
    city = city.casefold()
    location = location.casefold()
    if not city.isascii():
        return city in location
    return bool(re.search(rf"(?<!\w){re.escape(city)}(?!\w)", location))


def interests_from_history(conn, user_id, now):
    cutoff = (now - timedelta(days=120)).isoformat()
    rows = conn.execute("""SELECT a.interest_slug, COUNT(*) AS weight FROM activities a
        LEFT JOIN activity_members m ON m.activity_id=a.id AND m.user_id=? AND m.status='joined'
        LEFT JOIN activity_saves s ON s.activity_id=a.id AND s.user_id=?
        WHERE (m.user_id IS NOT NULL OR s.user_id IS NOT NULL) AND a.ends_at>=?
            AND a.cancelled_at IS NULL AND a.removed_at IS NULL
        GROUP BY a.interest_slug""", (user_id, user_id, cutoff))
    return {row["interest_slug"]: min(2, row["weight"]) for row in rows}


def ranked_activities(conn, rows, user_id, preferences, *, offset, limit, interest_key):
    if not preferences["personalize"]:
        return [(row, None) for row in rows[offset:offset + limit]]
    now = datetime.now(timezone.utc)
    history = interests_from_history(conn, user_id, now) if preferences["use_activity_history"] else {}
    follows = set(preferences["interests"])
    connections = {
        row["user_b_id"] if row["user_a_id"] == user_id else row["user_a_id"]
        for row in conn.execute("""SELECT user_a_id,user_b_id FROM connections WHERE status='active'
            AND (user_a_id=? OR user_b_id=?)""", (user_id, user_id))
    }
    goals = {interest_key(row["plan_topic"]) for row in conn.execute("""SELECT plan_topic FROM connection_intents
        WHERE user_id=? AND status='active' AND trim(plan_topic)!='' AND (expires_at IS NULL OR expires_at>?)""",
        (user_id, now.isoformat()))}
    zone = ZoneInfo(preferences["time_zone"])
    preference = preferences["time_preference"]

    scored = []
    for row in rows:
        tag = row["interest_slug"]
        starts = datetime.fromisoformat(row["starts_at"])
        weekend = starts.astimezone(zone).weekday() >= 5
        has_time_preference = preference != "any" and weekend == (preference == "weekends")
        signals = (
            (6 if tag in follows else 0, "An interest you follow"),
            (4 if city_matches(row["location"], preferences["city"]) else 0, "In your city"),
            (3 if row["host_id"] in connections else 0, "Hosted by a connection"),
            (history.get(tag, 0) if not row["saved"] else 0, "Similar to an activity you saved or joined"),
            (2 if tag in goals else 0, "Related to your Noa plan"),
            (2 if has_time_preference else 0, "Fits your preferred days"),
        )
        base = sum(weight for weight, _ in signals)
        if starts <= now + timedelta(days=3):
            base += 1
        reason = next((label for weight, label in signals if weight), None)
        scored.append((row, base, reason))

    # Keep the ordering deterministic across pages and introduce variety when
    # qualified activities from several interests are available.
    selected = []
    seen = Counter()
    for _ in range(min(offset + limit, len(scored))):
        choice = max(range(len(scored)), key=lambda index: (
            scored[index][1] - min(6, seen[scored[index][0]["interest_slug"]] * 3),
            -index,
        ))
        row, _, reason = scored.pop(choice)
        seen[row["interest_slug"]] += 1
        selected.append((row, reason))
    return selected[offset:]
