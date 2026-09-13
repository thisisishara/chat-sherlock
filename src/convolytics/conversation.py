"""Conversation parsing, normalization, and deterministic helper operations."""

from collections import Counter, defaultdict
from datetime import UTC, datetime
from typing import Any

DATE_FORMATS = [
    "%Y-%m-%d %H:%M:%S UTC",
    "%Y-%m-%d %H:%M:%S",
    "%d-%m-%Y %H:%M:%S",
    "%d-%m-%Y",
]


def normalize_text(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, str):
        return value.strip()
    return str(value).strip()


def _as_utc(value: datetime) -> datetime:
    if value.tzinfo is None:
        return value.replace(tzinfo=UTC)
    return value.astimezone(UTC)


def parse_datetime(value: Any) -> datetime | None:
    if value is None:
        return None
    if isinstance(value, datetime):
        return _as_utc(value)
    value = str(value).strip()
    for fmt in DATE_FORMATS:
        try:
            return datetime.strptime(value, fmt).replace(tzinfo=UTC)
        except ValueError:
            continue
    try:
        cleaned = value.replace("Z", "+00:00")
        return _as_utc(datetime.fromisoformat(cleaned))
    except ValueError:
        return None


def normalize_reformatted(data: dict[str, Any]) -> list[dict[str, Any]]:
    messages = []
    for date_key, items in data.items():
        if not isinstance(items, list):
            continue
        for item in items:
            if not isinstance(item, dict):
                continue
            user = normalize_text(
                item.get("user")
                or item.get("User")
                or item.get("from")
                or item.get("From")
            )
            text = normalize_text(
                item.get("text")
                or item.get("Text")
                or item.get("content")
                or item.get("Content")
            )
            time_value = normalize_text(item.get("time") or item.get("Time"))
            if not user or not text:
                continue
            dt = parse_datetime(f"{date_key} {time_value}") if time_value else None
            if dt is None:
                dt = parse_datetime(date_key)
            messages.append(
                {
                    "index": len(messages),
                    "user": user,
                    "text": text,
                    "datetime": dt.isoformat() if dt else None,
                    "date": dt.strftime("%Y-%m-%d") if dt else date_key,
                    "time": dt.strftime("%H:%M:%S") if dt else time_value,
                }
            )
    return messages


def normalize_filtered_list(data: list[Any]) -> list[dict[str, Any]]:
    messages = []
    for item in data:
        if not isinstance(item, dict):
            continue
        user = normalize_text(
            item.get("From") or item.get("from") or item.get("user") or item.get("User")
        )
        text = normalize_text(
            item.get("Content")
            or item.get("content")
            or item.get("text")
            or item.get("Text")
        )
        created = (
            item.get("Created")
            or item.get("created")
            or item.get("datetime")
            or item.get("Date")
        )
        if not user or not text:
            continue
        dt = parse_datetime(created)
        messages.append(
            {
                "index": len(messages),
                "user": user,
                "text": text,
                "datetime": dt.isoformat() if dt else None,
                "date": dt.strftime("%Y-%m-%d") if dt else normalize_text(created),
                "time": dt.strftime("%H:%M:%S") if dt else "",
            }
        )

    if len(messages) >= 2:
        dated = [m["datetime"] for m in messages if m["datetime"]]
        if len(dated) >= 2 and dated[0] > dated[-1]:
            messages.reverse()
    for index, message in enumerate(messages):
        message["index"] = index
    return messages


def normalize_conversation(data: Any) -> list[dict[str, Any]]:
    if isinstance(data, dict):
        messages = normalize_reformatted(data)
    elif isinstance(data, list):
        messages = normalize_filtered_list(data)
    else:
        raise TypeError("Unsupported conversation JSON format.")
    if not messages:
        raise RuntimeError("No usable messages found.")
    return messages


def is_same_two_person_conversation(
    participants_a: list[str], participants_b: list[str]
) -> bool:
    left = sorted(
        {
            normalize_text(name).casefold()
            for name in (participants_a or [])
            if normalize_text(name)
        }
    )
    right = sorted(
        {
            normalize_text(name).casefold()
            for name in (participants_b or [])
            if normalize_text(name)
        }
    )
    return len(left) == 2 and len(right) == 2 and left == right


def merge_conversation_messages(
    existing_messages: list[dict[str, Any]], incoming_messages: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    merged: list[dict[str, Any]] = []
    seen: set[tuple[str, str, str]] = set()

    for message in (existing_messages or []) + (incoming_messages or []):
        if not isinstance(message, dict):
            continue
        user = normalize_text(message.get("user"))
        text = normalize_text(message.get("text"))
        if not user or not text:
            continue
        timestamp = normalize_text(
            message.get("datetime") or message.get("date") or message.get("time") or ""
        )
        signature = (user.casefold(), text.casefold(), timestamp.casefold())
        if signature in seen:
            continue
        seen.add(signature)
        merged.append({**message, "user": user, "text": text})

    def sort_key(item: dict[str, Any]) -> tuple[int, datetime]:
        dt = parse_datetime(item.get("datetime"))
        if dt is None:
            dt = parse_datetime(item.get("date"))
            if dt is None:
                return (1, datetime.min.replace(tzinfo=UTC))
        return (0, dt)

    if merged and any(item.get("datetime") or item.get("date") for item in merged):
        merged.sort(key=sort_key)
    for index, message in enumerate(merged):
        message["index"] = index
    return merged


def get_participants(messages: list[dict[str, Any]]) -> list[str]:
    counts = Counter(message["user"] for message in messages)
    return [user for user, _ in counts.most_common()]


def calculate_statistics(messages: list[dict[str, Any]]) -> dict[str, Any]:
    user_counts = Counter(message["user"] for message in messages)
    date_counts = Counter(message["date"] for message in messages)
    stats = {
        "message_count": len(messages),
        "participants": dict(user_counts),
        "dates": dict(sorted(date_counts.items())),
        "first_datetime": messages[0].get("datetime"),
        "last_datetime": messages[-1].get("datetime"),
    }
    starts = Counter()
    previous_date = None
    for message in messages:
        if message["date"] != previous_date:
            starts[message["user"]] += 1
        previous_date = message["date"]
    stats["conversation_starts_by_user"] = dict(starts)
    response_gaps = defaultdict(list)
    for index in range(1, len(messages)):
        previous = messages[index - 1]
        current = messages[index]
        if previous["user"] == current["user"]:
            continue
        dt1 = parse_datetime(previous.get("datetime"))
        dt2 = parse_datetime(current.get("datetime"))
        if not dt1 or not dt2:
            continue
        gap = (dt2 - dt1).total_seconds()
        if gap >= 0:
            response_gaps[current["user"]].append(gap)
    stats["response_gaps_seconds"] = {}
    for user, gaps in response_gaps.items():
        sorted_gaps = sorted(gaps)
        stats["response_gaps_seconds"][user] = {
            "count": len(gaps),
            "average": sum(gaps) / len(gaps),
            "median": sorted_gaps[len(sorted_gaps) // 2],
            "maximum": max(gaps),
        }
    return stats


def format_message(message: dict[str, Any]) -> str:
    timestamp = message.get("datetime") or message.get("date") or ""
    return f"[{timestamp}] {message['user']}: {message['text']}"
