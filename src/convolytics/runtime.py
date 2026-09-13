"""Token accounting, retry handling, and tolerant JSON parsing."""

import asyncio
import json
import random
import re
from typing import Any

from .config import MAX_RATE_LIMIT_RETRIES, MAX_RETRIES, RETRY_BACKOFF_CAP_SECONDS

try:
    import tiktoken

    _ENCODING = tiktoken.get_encoding("cl100k_base")

    def count_tokens(text: str) -> int:
        if not text:
            return 0
        return len(_ENCODING.encode(text))

except (ImportError, OSError, ValueError, KeyError):

    def count_tokens(text: str) -> int:
        if not text:
            return 0
        return max(1, len(text) // 4)


def cap_items_by_token_budget(
    items: list[Any],
    budget_tokens: int,
    serialize=lambda x: json.dumps(x, ensure_ascii=False),
) -> list[Any]:
    capped = []
    used = 0
    for item in items:
        tokens = count_tokens(serialize(item))
        if capped and used + tokens > budget_tokens:
            break
        capped.append(item)
        used += tokens
    return capped


class RetryableAPIError(Exception):
    def __init__(
        self,
        message: str,
        retry_after: float | None = None,
        is_rate_limit: bool = False,
    ):
        super().__init__(message)
        self.retry_after = retry_after
        self.is_rate_limit = is_rate_limit


class NonRetryableAPIError(Exception):
    pass


def extract_retry_after(exc: Exception) -> float | None:
    for attr_path in (("response", "headers"), ("headers",)):
        obj = exc
        for attr in attr_path:
            obj = getattr(obj, attr, None)
            if obj is None:
                break
        if obj:
            try:
                value = obj.get("retry-after") or obj.get("Retry-After")
                if value is not None:
                    return float(value)
            except (TypeError, ValueError, AttributeError):
                continue
    return None


async def with_retries(op_name: str, call_fn, logger=None):
    generic_attempt = 0
    rate_limit_attempt = 0
    while True:
        try:
            return await call_fn()
        except NonRetryableAPIError as exc:
            raise RuntimeError(f"{op_name} failed (non-retryable): {exc}") from exc
        except RetryableAPIError as exc:
            if exc.is_rate_limit:
                rate_limit_attempt += 1
                used, budget, label = (
                    rate_limit_attempt,
                    MAX_RATE_LIMIT_RETRIES,
                    "rate limit",
                )
            else:
                generic_attempt += 1
                used, budget, label = generic_attempt, MAX_RETRIES, "transient error"
            if used > budget:
                raise RuntimeError(
                    f"{op_name} failed after {used - 1} {label} retries: {exc}"
                ) from exc
            wait = (
                min(max(exc.retry_after, 0.0), RETRY_BACKOFF_CAP_SECONDS)
                if exc.retry_after is not None
                else min(
                    RETRY_BACKOFF_CAP_SECONDS,
                    (2 ** min(used, 6)) + random.uniform(0, 1.5),
                )
            )
            if logger:
                logger(
                    f"{op_name}: {label} — {exc} — waiting {wait:.1f}s (attempt {used}/{budget})"
                )
            await asyncio.sleep(wait)


def extract_json(content: str) -> Any:
    if not content:
        raise ValueError("Empty model response.")
    content = content.strip()
    try:
        return json.loads(content)
    except json.JSONDecodeError:
        pass
    match = re.search(r"```(?:json)?\s*(.*?)\s*```", content, re.DOTALL | re.IGNORECASE)
    if match:
        try:
            return json.loads(match.group(1).strip())
        except json.JSONDecodeError:
            pass
    start_positions = [
        position for position in (content.find("{"), content.find("[")) if position >= 0
    ]
    if not start_positions:
        raise ValueError("No JSON object found in response.")
    start = min(start_positions)
    for end in range(len(content), start, -1):
        try:
            return json.loads(content[start:end].strip())
        except json.JSONDecodeError:
            continue
    raise ValueError("Could not parse model response as JSON.")


def looks_like_json_mode_unsupported(message: str) -> bool:
    msg = (message or "").lower()
    return any(
        trigger in msg
        for trigger in (
            "response_format",
            "json_object",
            "json mode",
            "not support",
            "unrecognized",
        )
    )
