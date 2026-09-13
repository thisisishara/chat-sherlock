import asyncio
import hashlib
import json
import logging
import os
import re
import shutil
import sqlite3
import time
from collections import defaultdict
from pathlib import Path
from typing import Annotated, Any

import chromadb
import numpy as np
from fastapi import APIRouter, BackgroundTasks, FastAPI, File, HTTPException, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel

from .config import *
from .conversation import (
    calculate_statistics,
    format_message,
    get_participants,
    is_same_two_person_conversation,
    merge_conversation_messages,
    normalize_conversation,
    normalize_text,
    parse_datetime,
)
from .frontend import build_frontend, mount_frontend
from .runtime import *

logger = logging.getLogger("convolytics")
if not logger.handlers:
    logging.basicConfig(
        level=os.getenv("LOG_LEVEL", "INFO").upper(),
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
    )


# ---------- database initialization ----------
def _ensure_table(conn: sqlite3.Connection, table_sql: str, table_name: str):
    conn.execute(table_sql)


def _table_columns(conn: sqlite3.Connection, table_name: str) -> set[str]:
    rows = conn.execute(f"PRAGMA table_info({table_name})").fetchall()
    return {row[1] for row in rows}


def _remove_stale_project_unique_constraints(conn: sqlite3.Connection):
    indexes = conn.execute("PRAGMA index_list('projects')").fetchall()
    if not any(index[2] == 1 for index in indexes):
        return

    conn.execute("ALTER TABLE projects RENAME TO projects_old")
    conn.execute(
        """
        CREATE TABLE projects (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT,
            conversation_id INTEGER,
            llm_provider TEXT,
            llm_model TEXT,
            embed_provider TEXT,
            embed_model TEXT,
            status TEXT DEFAULT 'pending',
            progress INTEGER DEFAULT 0,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
        """
    )
    conn.execute(
        """
        INSERT INTO projects (id, name, conversation_id, llm_provider, llm_model, embed_provider, embed_model, status, progress, created_at)
        SELECT id, name, conversation_id, llm_provider, llm_model, embed_provider, embed_model, status, progress, created_at
        FROM projects_old
        """
    )
    conn.execute("DROP TABLE projects_old")
    conn.commit()


def _ensure_db_columns():
    with sqlite3.connect(DB_FILE) as conn:
        tables = {
            "conversations": """
                CREATE TABLE IF NOT EXISTS conversations (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    filename TEXT UNIQUE,
                    raw_data TEXT,
                    uploaded_at DATETIME DEFAULT CURRENT_TIMESTAMP
                )
            """,
            "providers": """
                CREATE TABLE IF NOT EXISTS providers (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    type TEXT NOT NULL,
                    name TEXT NOT NULL,
                    UNIQUE(type, name)
                )
            """,
            "models": """
                CREATE TABLE IF NOT EXISTS models (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    provider_name TEXT NOT NULL,
                    type TEXT NOT NULL,
                    model_name TEXT NOT NULL,
                    UNIQUE(provider_name, type, model_name)
                )
            """,
            "projects": """
                CREATE TABLE IF NOT EXISTS projects (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT,
                    conversation_id INTEGER,
                    llm_provider TEXT,
                    llm_model TEXT,
                    embed_provider TEXT,
                    embed_model TEXT,
                    status TEXT DEFAULT 'pending',
                    progress INTEGER DEFAULT 0,
                    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
                )
            """,
            "project_state": """
                CREATE TABLE IF NOT EXISTS project_state (
                    project_id INTEGER PRIMARY KEY,
                    completed_batches INTEGER DEFAULT 0,
                    total_batches INTEGER DEFAULT 0,
                    raw_events_json TEXT DEFAULT '[]',
                    raw_entities_json TEXT DEFAULT '[]',
                    dedup_completed INTEGER DEFAULT 0,
                    synthesis_completed INTEGER DEFAULT 0,
                    indexing_completed INTEGER DEFAULT 0,
                    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
                )
            """,
            "project_logs": """
                CREATE TABLE IF NOT EXISTS project_logs (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    project_id INTEGER,
                    log_message TEXT,
                    timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
                )
            """,
            "extracted_data": """
                CREATE TABLE IF NOT EXISTS extracted_data (
                    project_id INTEGER PRIMARY KEY,
                    events_json TEXT,
                    entities_json TEXT,
                    model_json TEXT,
                    profiles_json TEXT
                )
            """,
            "qa_history": """
                CREATE TABLE IF NOT EXISTS qa_history (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    project_id INTEGER,
                    chat_id INTEGER,
                    question TEXT,
                    investigation_json TEXT,
                    criticism_json TEXT,
                    answer_json TEXT,
                    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
                )
            """,
            "model_pricing": """
                CREATE TABLE IF NOT EXISTS model_pricing (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    provider TEXT NOT NULL,
                    model TEXT NOT NULL,
                    input_price_per_1k REAL DEFAULT 0,
                    output_price_per_1k REAL DEFAULT 0,
                    embedding_price_per_1k REAL DEFAULT 0,
                    currency TEXT DEFAULT 'USD',
                    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                    UNIQUE(provider, model)
                )
            """,
            "provider_health": """
                CREATE TABLE IF NOT EXISTS provider_health (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    provider_type TEXT NOT NULL,
                    provider_name TEXT NOT NULL,
                    model_name TEXT NOT NULL,
                    status TEXT NOT NULL DEFAULT 'unknown',
                    success INTEGER NOT NULL DEFAULT 0,
                    checked_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                    last_error TEXT,
                    notes TEXT,
                    UNIQUE(provider_type, provider_name, model_name)
                )
            """,
            "usage_log": """
                CREATE TABLE IF NOT EXISTS usage_log (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    project_id INTEGER,
                    provider_type TEXT,
                    provider_name TEXT,
                    model_name TEXT,
                    operation TEXT,
                    input_tokens INTEGER DEFAULT 0,
                    output_tokens INTEGER DEFAULT 0,
                    total_tokens INTEGER DEFAULT 0,
                    input_cost REAL DEFAULT 0,
                    output_cost REAL DEFAULT 0,
                    total_cost REAL DEFAULT 0,
                    currency TEXT DEFAULT 'USD',
                    tokens_estimated INTEGER DEFAULT 0,
                    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                    meta_json TEXT DEFAULT '{}'
                )
            """,
            "chat_sessions": """
                CREATE TABLE IF NOT EXISTS chat_sessions (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    project_id INTEGER NOT NULL,
                    title TEXT NOT NULL DEFAULT 'New chat',
                    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
                )
            """,
        }

        for table_sql in tables.values():
            conn.execute(table_sql)

        project_columns = _table_columns(conn, "projects")
        if "name" not in project_columns:
            conn.execute("ALTER TABLE projects ADD COLUMN name TEXT")

        qa_columns = _table_columns(conn, "qa_history")
        if "chat_id" not in qa_columns:
            conn.execute("ALTER TABLE qa_history ADD COLUMN chat_id INTEGER")

        # Project creation is intentionally user-driven. Do not enforce a unique project identity here;
        # multiple analyses of the same conversation can coexist and are distinguished by project_id.
        _remove_stale_project_unique_constraints(conn)

        conn.commit()


ALLOWED_LLM_PROVIDERS = {"openai", "anthropic", "gemini", "openrouter"}
ALLOWED_EMBEDDING_PROVIDERS = {"openai", "gemini", "openrouter"}


def allowed_providers_for(ptype: str) -> set[str]:
    if ptype == "embedding":
        return ALLOWED_EMBEDDING_PROVIDERS
    return ALLOWED_LLM_PROVIDERS


def normalize_provider(ptype: str, provider: str) -> str:
    name = (provider or "").lower().strip()
    allowed = allowed_providers_for(ptype)
    if name not in allowed:
        raise HTTPException(
            status_code=400,
            detail=(
                f"Unsupported {ptype} provider '{provider}'. "
                f"Allowed: {', '.join(sorted(allowed))}."
            ),
        )
    return name


def seed_default_providers_and_models():
    defaults = {
        "llm": {
            "openrouter": [
                "nvidia/nemotron-3-ultra-550b-a55b:free",
                "meta-llama/llama-3.3-70b-instruct",
                "anthropic/claude-3.5-sonnet",
            ],
            "openai": ["gpt-4o", "gpt-4o-mini"],
            "anthropic": ["claude-3-5-sonnet-20241022", "claude-3-haiku-20240307"],
            "gemini": ["gemini-2.5-flash", "gemini-1.5-pro"],
        },
        "embedding": {
            "openai": ["text-embedding-3-large", "text-embedding-3-small"],
            "openrouter": ["openai/text-embedding-3-large"],
            "gemini": ["text-embedding-004"],
        },
    }
    with sqlite3.connect(DB_FILE) as conn:
        for ptype, providers in defaults.items():
            for prov_name, model_list in providers.items():
                conn.execute(
                    "INSERT OR IGNORE INTO providers (type, name) VALUES (?, ?)",
                    (ptype, prov_name),
                )
                for mname in model_list:
                    conn.execute(
                        "INSERT OR IGNORE INTO models (provider_name, type, model_name) VALUES (?, ?, ?)",
                        (prov_name, ptype, mname),
                    )
        conn.commit()

    seed_default_pricing()


def seed_default_pricing():
    defaults = {
        "openai": {
            "gpt-4o": {"input": 0.005, "output": 0.015},
            "gpt-4o-mini": {"input": 0.00015, "output": 0.0006},
            "text-embedding-3-large": {"embedding": 0.00013},
            "text-embedding-3-small": {"embedding": 0.00002},
        },
        "openrouter": {
            "meta-llama/llama-3.3-70b-instruct": {"input": 0.0008, "output": 0.0008},
            "anthropic/claude-3.5-sonnet": {"input": 0.003, "output": 0.015},
            "openai/text-embedding-3-large": {"embedding": 0.00013},
        },
        "anthropic": {
            "claude-3-5-sonnet-20241022": {"input": 0.003, "output": 0.015},
            "claude-3-haiku-20240307": {"input": 0.00025, "output": 0.00125},
        },
        "gemini": {
            "gemini-2.5-flash": {"input": 0.000075, "output": 0.0003},
            "gemini-1.5-pro": {"input": 0.00125, "output": 0.005},
            "text-embedding-004": {"embedding": 0.0001},
        },
    }
    with sqlite3.connect(DB_FILE) as conn:
        for provider, models in defaults.items():
            for model, prices in models.items():
                input_price = prices.get("input", 0.0)
                output_price = prices.get("output", 0.0)
                embedding_price = prices.get("embedding", 0.0)
                conn.execute(
                    """
                    INSERT OR IGNORE INTO model_pricing (provider, model, input_price_per_1k, output_price_per_1k, embedding_price_per_1k, currency)
                    VALUES (?, ?, ?, ?, ?, 'USD')
                    """,
                    (provider, model, input_price, output_price, embedding_price),
                )
        conn.commit()


def init_db():
    _ensure_db_columns()
    seed_default_providers_and_models()


init_db()


# ---------- log/progress helpers ----------
def log_to_db(project_id: int, message: str):
    logger.info("project=%s %s", project_id, message)
    with sqlite3.connect(DB_FILE) as conn:
        conn.execute(
            "INSERT INTO project_logs (project_id, log_message) VALUES (?, ?)",
            (project_id, message),
        )
        conn.commit()


def update_progress(project_id: int, status: str, progress: int | None = None):
    with sqlite3.connect(DB_FILE) as conn:
        if progress is None:
            conn.execute(
                "UPDATE projects SET status = ? WHERE id = ?", (status, project_id)
            )
        else:
            conn.execute(
                "UPDATE projects SET status = ?, progress = ? WHERE id = ?",
                (status, progress, project_id),
            )
        conn.commit()


def register_custom_model_if_needed(ptype: str, provider: str, model: str):
    if not provider or not model:
        return
    provider = normalize_provider(ptype, provider)
    model = model.strip()
    with sqlite3.connect(DB_FILE) as conn:
        conn.execute(
            "INSERT OR IGNORE INTO providers (type, name) VALUES (?, ?)",
            (ptype, provider),
        )
        conn.execute(
            "INSERT OR IGNORE INTO models (provider_name, type, model_name) VALUES (?, ?, ?)",
            (provider, ptype, model),
        )
        conn.commit()


def build_unique_filename(
    filename: str, existing_names: list[str] | None = None
) -> str:
    filename = (filename or "conversation.json").strip() or "conversation.json"
    if existing_names is None:
        with sqlite3.connect(DB_FILE) as conn:
            existing_names = [
                row[0]
                for row in conn.execute("SELECT filename FROM conversations").fetchall()
            ]
    if filename not in existing_names:
        return filename
    root, ext = os.path.splitext(filename)
    idx = 1
    while True:
        candidate = f"{root} ({idx}){ext}"
        if candidate not in existing_names:
            return candidate
        idx += 1


def create_batches(messages: list[dict[str, Any]]) -> list[list[dict[str, Any]]]:
    batches = []
    current: list[dict[str, Any]] = []
    current_tokens = 0
    for message in messages:
        formatted = format_message(message)
        size = count_tokens(formatted)
        time_gap = 0
        if current:
            prev_dt = parse_datetime(current[-1].get("datetime"))
            curr_dt = parse_datetime(message.get("datetime"))
            if prev_dt and curr_dt:
                time_gap = (curr_dt - prev_dt).total_seconds()
        if current and (
            current_tokens + size > BATCH_TOKEN_LIMIT or time_gap > SEMANTIC_GAP_SECONDS
        ):
            batches.append(current)
            overlap = (
                current[-BATCH_OVERLAP_MESSAGES:]
                if len(current) >= BATCH_OVERLAP_MESSAGES
                else current[:]
            )
            current = list(overlap)
            current_tokens = sum(count_tokens(format_message(m)) for m in current)
        current.append(message)
        current_tokens += size
    if current:
        batches.append(current)
    return batches


# ---------- provider classes ----------
class LLMProvider:
    name: str = "base"
    model: str = ""

    async def complete_json(
        self,
        system_prompt: str,
        user_prompt: str,
        max_tokens: int = MAX_OUTPUT_TOKENS,
        logger=None,
        operation: str = "llm_completion",
        project_id: int | None = None,
    ) -> dict[str, Any]:
        raise NotImplementedError


class EmbeddingProvider:
    name: str = "base"
    model: str = ""
    dim_fallback: int = EMBEDDING_FALLBACK_DIM

    async def embed_batch(
        self,
        texts: list[str],
        logger=None,
        operation: str = "embedding_batch",
        project_id: int | None = None,
    ) -> list[list[float]]:
        raise NotImplementedError


def _require_openai_sdk():
    try:
        from openai import (
            APIConnectionError,
            APIError,
            APIStatusError,
            APITimeoutError,
            AsyncOpenAI,
            RateLimitError,
        )

        return (
            AsyncOpenAI,
            APIError,
            RateLimitError,
            APIStatusError,
            APITimeoutError,
            APIConnectionError,
        )
    except ImportError:
        raise RuntimeError(
            "The 'openai' package is required. Install with: pip install openai"
        )


def _make_async_openai_client(base_url: str | None, api_key_env: str):
    AsyncOpenAI, *_ = _require_openai_sdk()
    api_key = os.getenv(api_key_env)
    if not api_key:
        raise RuntimeError(f"Environment variable {api_key_env} is not set.")
    kwargs: dict[str, Any] = {"api_key": api_key, "timeout": 120.0, "max_retries": 0}
    if base_url:
        kwargs["base_url"] = base_url
    return AsyncOpenAI(**kwargs)


def _safe_int(value: Any, default: int = 0) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def _usage_from_openai_response(response: Any) -> dict[str, Any]:
    usage = getattr(response, "usage", None)
    if usage is None:
        return {
            "input_tokens": 0,
            "output_tokens": 0,
            "total_tokens": 0,
            "tokens_estimated": 1,
        }
    usage_dict = getattr(usage, "model_dump", lambda: usage.__dict__)()
    if isinstance(usage_dict, dict):
        prompt_tokens = usage_dict.get(
            "prompt_tokens", usage_dict.get("input_tokens", 0)
        )
        completion_tokens = usage_dict.get(
            "completion_tokens", usage_dict.get("output_tokens", 0)
        )
        total_tokens = usage_dict.get("total_tokens", prompt_tokens + completion_tokens)
        return {
            "input_tokens": _safe_int(prompt_tokens),
            "output_tokens": _safe_int(completion_tokens),
            "total_tokens": _safe_int(total_tokens),
            "tokens_estimated": 0,
        }
    return {
        "input_tokens": 0,
        "output_tokens": 0,
        "total_tokens": 0,
        "tokens_estimated": 1,
    }


def _usage_from_anthropic_response(response: Any) -> dict[str, Any]:
    usage = getattr(response, "usage", None)
    if usage is None:
        return {
            "input_tokens": 0,
            "output_tokens": 0,
            "total_tokens": 0,
            "tokens_estimated": 1,
        }
    prompt_tokens = getattr(usage, "input_tokens", 0)
    output_tokens = getattr(usage, "output_tokens", 0)
    total_tokens = getattr(
        usage, "total_tokens", (prompt_tokens or 0) + (output_tokens or 0)
    )
    return {
        "input_tokens": _safe_int(prompt_tokens),
        "output_tokens": _safe_int(output_tokens),
        "total_tokens": _safe_int(total_tokens),
        "tokens_estimated": 0,
    }


def _usage_from_gemini_response(response: Any) -> dict[str, Any]:
    usage = getattr(response, "usage_metadata", None)
    if usage is None:
        return {
            "input_tokens": 0,
            "output_tokens": 0,
            "total_tokens": 0,
            "tokens_estimated": 1,
        }
    prompt_tokens = getattr(usage, "prompt_token_count", 0)
    output_tokens = getattr(usage, "candidates_token_count", 0)
    total_tokens = getattr(
        usage, "total_token_count", (prompt_tokens or 0) + (output_tokens or 0)
    )
    return {
        "input_tokens": _safe_int(prompt_tokens),
        "output_tokens": _safe_int(output_tokens),
        "total_tokens": _safe_int(total_tokens),
        "tokens_estimated": 0,
    }


def _usage_from_embedding_response(response: Any) -> dict[str, Any]:
    usage = getattr(response, "usage", None)
    if usage is None:
        usage = getattr(response, "usage_metadata", None)
    if usage is None:
        return {
            "input_tokens": 0,
            "output_tokens": 0,
            "total_tokens": 0,
            "tokens_estimated": 1,
        }

    if hasattr(usage, "prompt_tokens"):
        prompt_tokens = getattr(usage, "prompt_tokens", 0)
        total_tokens = getattr(usage, "total_tokens", prompt_tokens)
        return {
            "input_tokens": _safe_int(prompt_tokens),
            "output_tokens": 0,
            "total_tokens": _safe_int(total_tokens),
            "tokens_estimated": 0,
        }

    if hasattr(usage, "prompt_token_count"):
        prompt_tokens = getattr(usage, "prompt_token_count", 0)
        total_tokens = getattr(usage, "total_token_count", prompt_tokens)
        return {
            "input_tokens": _safe_int(prompt_tokens),
            "output_tokens": 0,
            "total_tokens": _safe_int(total_tokens),
            "tokens_estimated": 0,
        }

    try:
        usage_dict = usage.model_dump()
        prompt_tokens = usage_dict.get(
            "prompt_tokens", usage_dict.get("input_tokens", 0)
        )
        total_tokens = usage_dict.get("total_tokens", prompt_tokens)
        return {
            "input_tokens": _safe_int(prompt_tokens),
            "output_tokens": 0,
            "total_tokens": _safe_int(total_tokens),
            "tokens_estimated": 0,
        }
    except (AttributeError, TypeError, ValueError):
        return {
            "input_tokens": 0,
            "output_tokens": 0,
            "total_tokens": 0,
            "tokens_estimated": 1,
        }


def compute_cost(
    provider: str,
    model: str,
    input_tokens: int = 0,
    output_tokens: int = 0,
    provider_type: str = "llm",
) -> dict[str, float]:
    pricing = get_pricing(provider, model)
    if provider_type == "embedding":
        unit = float(
            pricing.get("embedding_price_per_1k")
            or pricing.get("input_price_per_1k")
            or 0.0
        )
        total = (input_tokens / 1000.0) * unit
        return {
            "input_cost": total,
            "output_cost": 0.0,
            "total_cost": total,
            "currency": pricing.get("currency", "USD"),
        }

    input_rate = float(pricing.get("input_price_per_1k") or 0.0)
    output_rate = float(pricing.get("output_price_per_1k") or 0.0)
    input_cost = (input_tokens / 1000.0) * input_rate
    output_cost = (output_tokens / 1000.0) * output_rate
    total = input_cost + output_cost
    return {
        "input_cost": input_cost,
        "output_cost": output_cost,
        "total_cost": total,
        "currency": pricing.get("currency", "USD"),
    }


def get_pricing(provider: str, model: str) -> dict[str, Any]:
    with sqlite3.connect(DB_FILE) as conn:
        row = conn.execute(
            "SELECT input_price_per_1k, output_price_per_1k, embedding_price_per_1k, currency FROM model_pricing WHERE lower(provider)=lower(?) AND lower(model)=lower(?)",
            (provider, model),
        ).fetchone()
    if row:
        return {
            "input_price_per_1k": float(row[0] or 0),
            "output_price_per_1k": float(row[1] or 0),
            "embedding_price_per_1k": float(row[2] or 0),
            "currency": row[3] or "USD",
        }
    return {
        "input_price_per_1k": 0.0,
        "output_price_per_1k": 0.0,
        "embedding_price_per_1k": 0.0,
        "currency": "USD",
    }


def set_pricing(
    provider: str,
    model: str,
    input_price_per_1k: float,
    output_price_per_1k: float = 0.0,
    embedding_price_per_1k: float = 0.0,
    currency: str = "USD",
):
    with sqlite3.connect(DB_FILE) as conn:
        conn.execute(
            """
            INSERT INTO model_pricing (provider, model, input_price_per_1k, output_price_per_1k, embedding_price_per_1k, currency)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(provider, model)
            DO UPDATE SET
                input_price_per_1k = excluded.input_price_per_1k,
                output_price_per_1k = excluded.output_price_per_1k,
                embedding_price_per_1k = excluded.embedding_price_per_1k,
                currency = excluded.currency,
                updated_at = CURRENT_TIMESTAMP
            """,
            (
                provider,
                model,
                float(input_price_per_1k),
                float(output_price_per_1k),
                float(embedding_price_per_1k),
                currency,
            ),
        )
        conn.commit()


def record_usage(
    project_id: int | None,
    provider_type: str,
    provider_name: str,
    model_name: str,
    operation: str,
    input_tokens: int = 0,
    output_tokens: int = 0,
    total_tokens: int | None = None,
    tokens_estimated: int = 0,
    meta: dict[str, Any] | None = None,
):
    input_tokens = int(input_tokens or 0)
    output_tokens = int(output_tokens or 0)
    total_tokens = int(total_tokens or (input_tokens + output_tokens))
    cost = compute_cost(
        provider_name,
        model_name,
        input_tokens=input_tokens,
        output_tokens=output_tokens,
        provider_type=provider_type,
    )
    payload = {
        "project_id": project_id,
        "provider_type": provider_type,
        "provider_name": provider_name,
        "model_name": model_name,
        "operation": operation,
        "input_tokens": input_tokens,
        "output_tokens": output_tokens,
        "total_tokens": total_tokens,
        "input_cost": cost["input_cost"],
        "output_cost": cost["output_cost"],
        "total_cost": cost["total_cost"],
        "currency": cost["currency"],
        "tokens_estimated": tokens_estimated,
        "meta_json": json.dumps(meta or {}, ensure_ascii=False),
    }
    with sqlite3.connect(DB_FILE) as conn:
        conn.execute(
            """
            INSERT INTO usage_log (
                project_id, provider_type, provider_name, model_name, operation,
                input_tokens, output_tokens, total_tokens,
                input_cost, output_cost, total_cost, currency,
                tokens_estimated, meta_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                payload["project_id"],
                payload["provider_type"],
                payload["provider_name"],
                payload["model_name"],
                payload["operation"],
                payload["input_tokens"],
                payload["output_tokens"],
                payload["total_tokens"],
                payload["input_cost"],
                payload["output_cost"],
                payload["total_cost"],
                payload["currency"],
                payload["tokens_estimated"],
                payload["meta_json"],
            ),
        )
        conn.commit()
    return payload


# ---------- provider health ----------
def _provider_health_key(
    provider_type: str, provider_name: str, model_name: str
) -> str:
    return f"{(provider_type or '').lower()}::{(provider_name or '').lower()}::{(model_name or '').strip()}"


def upsert_provider_health(
    provider_type: str,
    provider_name: str,
    model_name: str,
    status: str,
    success: int,
    notes: str = "",
    last_error: str | None = None,
):
    with sqlite3.connect(DB_FILE) as conn:
        conn.execute(
            """
            INSERT INTO provider_health (provider_type, provider_name, model_name, status, success, notes, last_error, checked_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
            ON CONFLICT(provider_type, provider_name, model_name)
            DO UPDATE SET
                status = excluded.status,
                success = excluded.success,
                notes = excluded.notes,
                last_error = excluded.last_error,
                checked_at = CURRENT_TIMESTAMP
            """,
            (
                provider_type,
                provider_name,
                model_name,
                status,
                success,
                notes,
                last_error,
            ),
        )
        conn.commit()


def is_provider_healthy(
    provider_type: str, provider_name: str, model_name: str
) -> bool:
    with sqlite3.connect(DB_FILE) as conn:
        row = conn.execute(
            "SELECT success, status FROM provider_health WHERE provider_type=? AND provider_name=? AND model_name=? ORDER BY checked_at DESC LIMIT 1",
            (provider_type, provider_name, model_name),
        ).fetchone()
    if not row:
        return False
    return bool(row[0]) and str(row[1]).lower() in {"healthy", "ok", "success", "ready"}


async def ensure_provider_validated(
    provider_type: str,
    provider_name: str,
    model_name: str,
    project_id: int | None = None,
) -> tuple[bool, str]:
    provider_type = (provider_type or "").lower().strip()
    provider_name = (provider_name or "").strip()
    model_name = (model_name or "").strip()
    if not provider_type or not provider_name or not model_name:
        return False, "provider_type, provider_name, and model_name are required"

    if is_provider_healthy(provider_type, provider_name, model_name):
        return True, "healthy"

    result = await run_provider_dummy_test(
        provider_type, provider_name, model_name, project_id=project_id
    )
    if result.get("healthy"):
        return True, result.get("message", "healthy")
    return False, result.get("message", f"{provider_type} provider validation failed")


async def run_provider_dummy_test(
    provider_type: str,
    provider_name: str,
    model_name: str,
    project_id: int | None = None,
) -> dict[str, Any]:
    provider_type = (provider_type or "").lower().strip()
    provider_name = (provider_name or "").strip()
    model_name = (model_name or "").strip()
    if not provider_type or not provider_name or not model_name:
        return {
            "status": "error",
            "healthy": False,
            "message": "provider_type, provider_name, and model_name are required",
        }

    try:
        if provider_type == "llm":
            llm = build_llm_provider(provider_name, model_name)
            result = await llm.complete_json(
                "You are a provider health validator. Reply with valid JSON only.",
                '{"request":"ping","kind":"health_check"}',
                max_tokens=64,
                operation="provider_test",
                project_id=project_id,
            )
            # ensure valid response structure exists
            if not isinstance(result, dict):
                raise RuntimeError("model returned a non-dictionary JSON response")
            notes = "LLM provider test successful"
            upsert_provider_health(
                provider_type, provider_name, model_name, "healthy", 1, notes, None
            )
            return {
                "status": "healthy",
                "healthy": True,
                "message": notes,
                "result": result,
            }

        if provider_type == "embedding":
            embedder = build_embedding_provider(provider_name, model_name)
            vectors = await embedder.embed_batch(
                ["provider health ping"],
                operation="provider_test",
                project_id=project_id,
            )
            if not vectors or not isinstance(vectors[0], list):
                raise RuntimeError("embedding test returned no vectors")
            notes = "Embedding provider test successful"
            upsert_provider_health(
                provider_type, provider_name, model_name, "healthy", 1, notes, None
            )
            return {
                "status": "healthy",
                "healthy": True,
                "message": notes,
                "vector_count": len(vectors),
            }

        raise RuntimeError(f"Unsupported provider type: {provider_type}")
    except Exception as exc:  # noqa: BLE001
        message = str(exc)
        upsert_provider_health(
            provider_type,
            provider_name,
            model_name,
            "error",
            0,
            "Provider validation failed",
            message,
        )
        return {"status": "error", "healthy": False, "message": message}


# ---------- conversation analysis provider implementations ----------
class OpenAICompatibleLLMProvider(LLMProvider):
    def __init__(self, name: str, client, model: str):
        self.name = name
        self.client = client
        self.model = model
        self.use_json_mode = True
        (
            _,
            self._APIError,
            self._RateLimitError,
            self._APIStatusError,
            self._APITimeoutError,
            self._APIConnectionError,
        ) = (None,) + _require_openai_sdk()[1:]

    async def _raw_call(
        self, system_prompt: str, user_prompt: str, max_tokens: int, logger=None
    ) -> tuple[str, dict[str, Any]]:
        json_mode_pass = 0
        reasoning_pass = 0
        completion_budget = max_tokens
        while True:
            try:
                kwargs: dict[str, Any] = {
                    "model": self.model,
                    "messages": [
                        {"role": "system", "content": system_prompt},
                        {"role": "user", "content": user_prompt},
                    ],
                }
                if self.model.lower().startswith("gpt-5"):
                    kwargs["max_completion_tokens"] = completion_budget
                    if reasoning_pass == 0:
                        kwargs["reasoning_effort"] = "low"
                else:
                    kwargs["max_tokens"] = completion_budget
                if self.use_json_mode:
                    kwargs["response_format"] = {"type": "json_object"}
                response = await self.client.chat.completions.create(**kwargs)
                if not response.choices or not response.choices[0].message:
                    raise NonRetryableAPIError("The model returned no choices.")
                message = response.choices[0].message
                finish_reason = getattr(response.choices[0], "finish_reason", None)
                if (
                    finish_reason == "length"
                    and completion_budget < MAX_COMPLETION_TOKEN_CAP
                ):
                    next_budget = min(completion_budget * 2, MAX_COMPLETION_TOKEN_CAP)
                    if logger:
                        logger(
                            f"[{self.name}] response reached the completion limit ({completion_budget}); retrying with {next_budget} tokens"
                        )
                    completion_budget = next_budget
                    continue
                if not message.content:
                    refusal = getattr(message, "refusal", None)
                    detail = f"Empty message payload (finish_reason={finish_reason}"
                    if refusal:
                        detail += f", refusal={refusal}"
                    detail += ")."
                    raise NonRetryableAPIError(detail)
                usage = _usage_from_openai_response(response)
                return message.content, usage
            except self._RateLimitError as e:
                raise RetryableAPIError(
                    str(e), retry_after=extract_retry_after(e), is_rate_limit=True
                ) from e
            except self._APIStatusError as e:
                status = getattr(e, "status_code", None)
                msg = getattr(e, "message", str(e))
                output_limit_error = status == 400 and any(
                    phrase in msg.lower()
                    for phrase in (
                        "max_tokens",
                        "output limit",
                        "could not finish the message",
                    )
                )
                if output_limit_error and completion_budget < MAX_COMPLETION_TOKEN_CAP:
                    next_budget = min(completion_budget * 2, MAX_COMPLETION_TOKEN_CAP)
                    if logger:
                        logger(
                            f"[{self.name}] provider rejected completion budget {completion_budget}; retrying with {next_budget} tokens"
                        )
                    completion_budget = next_budget
                    continue
                if (
                    self.use_json_mode
                    and status == 400
                    and _looks_like_json_mode_unsupported(msg)
                    and json_mode_pass == 0
                ):
                    self.use_json_mode = False
                    json_mode_pass += 1
                    continue
                if (
                    self.model.lower().startswith("gpt-5")
                    and status == 400
                    and "reasoning_effort" in msg.lower()
                    and reasoning_pass == 0
                ):
                    reasoning_pass += 1
                    continue
                if status in (408, 409, 425, 429, 500, 502, 503, 504, 529):
                    raise RetryableAPIError(
                        msg,
                        retry_after=extract_retry_after(e),
                        is_rate_limit=(status == 429),
                    ) from e
                raise NonRetryableAPIError(f"[HTTP {status}] {msg}") from e
            except (self._APITimeoutError, self._APIConnectionError) as e:
                raise RetryableAPIError(str(e)) from e
            except self._APIError as e:
                raise RetryableAPIError(str(e)) from e
        raise RetryableAPIError("Exhausted JSON-mode fallback path.")

    async def complete_json(
        self,
        system_prompt,
        user_prompt,
        max_tokens=MAX_OUTPUT_TOKENS,
        logger=None,
        operation: str = "llm_completion",
        project_id: int | None = None,
    ):
        async def op():
            content, usage = await self._raw_call(
                system_prompt, user_prompt, max_tokens, logger=logger
            )
            result = extract_json(content)
            if not isinstance(result, dict):
                raise RetryableAPIError("Expected a JSON object as the root result.")
            if usage.get("total_tokens"):
                record_usage(
                    project_id,
                    "llm",
                    self.name,
                    self.model,
                    operation,
                    input_tokens=usage.get("input_tokens", 0),
                    output_tokens=usage.get("output_tokens", 0),
                    total_tokens=usage.get("total_tokens", 0),
                    tokens_estimated=usage.get("tokens_estimated", 0),
                    meta={"response_mode": "json"},
                )
            else:
                est = (
                    count_tokens(content)
                    + count_tokens(system_prompt)
                    + count_tokens(user_prompt)
                )
                record_usage(
                    project_id,
                    "llm",
                    self.name,
                    self.model,
                    operation,
                    input_tokens=est,
                    output_tokens=0,
                    total_tokens=est,
                    tokens_estimated=1,
                    meta={"response_mode": "json", "estimated": True},
                )
            return result

        result = await with_retries(f"[{self.name}] completion", op, logger=logger)
        await asyncio.sleep(REQUEST_DELAY_SECONDS)
        return result


class OpenAICompatibleEmbeddingProvider(EmbeddingProvider):
    def __init__(self, name: str, client, model: str):
        self.name = name
        self.client = client
        self.model = model
        (
            _,
            self._APIError,
            self._RateLimitError,
            self._APIStatusError,
            self._APITimeoutError,
            self._APIConnectionError,
        ) = (None,) + _require_openai_sdk()[1:]

    async def _raw_embed(
        self, texts: list[str]
    ) -> tuple[list[list[float]], dict[str, Any]]:
        try:
            response = await self.client.embeddings.create(
                model=self.model, input=texts, encoding_format="float"
            )
            sorted_data = sorted(response.data, key=lambda x: x.index)
            usage = _usage_from_embedding_response(response)
            return [item.embedding for item in sorted_data], usage
        except self._RateLimitError as e:
            raise RetryableAPIError(
                str(e), retry_after=extract_retry_after(e), is_rate_limit=True
            ) from e
        except self._APIStatusError as e:
            status = getattr(e, "status_code", None)
            msg = getattr(e, "message", str(e))
            if status in (408, 409, 425, 429, 500, 502, 503, 504, 529):
                raise RetryableAPIError(
                    msg,
                    retry_after=extract_retry_after(e),
                    is_rate_limit=(status == 429),
                ) from e
            raise NonRetryableAPIError(f"[HTTP {status}] {msg}") from e
        except (self._APITimeoutError, self._APIConnectionError) as e:
            raise RetryableAPIError(str(e)) from e
        except self._APIError as e:
            raise RetryableAPIError(str(e)) from e

    async def embed_batch(
        self,
        texts,
        logger=None,
        operation: str = "embedding_batch",
        project_id: int | None = None,
    ):
        async def op():
            vectors, usage = await self._raw_embed(texts)
            if usage.get("total_tokens"):
                record_usage(
                    project_id,
                    "embedding",
                    self.name,
                    self.model,
                    operation,
                    input_tokens=usage.get("input_tokens", 0),
                    output_tokens=usage.get("output_tokens", 0),
                    total_tokens=usage.get("total_tokens", 0),
                    tokens_estimated=usage.get("tokens_estimated", 0),
                    meta={"batch_size": len(texts)},
                )
            else:
                est = sum(count_tokens(t) for t in texts)
                record_usage(
                    project_id,
                    "embedding",
                    self.name,
                    self.model,
                    operation,
                    input_tokens=est,
                    output_tokens=0,
                    total_tokens=est,
                    tokens_estimated=1,
                    meta={"batch_size": len(texts), "estimate": True},
                )
            return vectors

        result = await with_retries(f"[{self.name}] embedding", op, logger=logger)
        await asyncio.sleep(REQUEST_DELAY_SECONDS)
        return result


class AnthropicLLMProvider(LLMProvider):
    def __init__(self, model: str):
        try:
            from anthropic import (
                APIConnectionError,
                APIStatusError,
                APITimeoutError,
                AsyncAnthropic,
                RateLimitError,
            )
        except ImportError:
            raise RuntimeError(
                "The 'anthropic' package is required. Install with: pip install anthropic"
            )
        api_key = os.getenv("ANTHROPIC_API_KEY")
        if not api_key:
            raise RuntimeError("ANTHROPIC_API_KEY is not set.")
        self.client = AsyncAnthropic(api_key=api_key)
        self.model = model
        self.name = "anthropic"
        self._RateLimitError = RateLimitError
        self._APIStatusError = APIStatusError
        self._APITimeoutError = APITimeoutError
        self._APIConnectionError = APIConnectionError

    async def _raw_call(
        self, system_prompt: str, user_prompt: str, max_tokens: int
    ) -> tuple[str, dict[str, Any]]:
        json_instruction = (
            system_prompt
            + "\n\nRespond with ONLY a single valid JSON object — no markdown fences, no text before or after the JSON."
        )
        try:
            response = await self.client.messages.create(
                model=self.model,
                max_tokens=max_tokens,
                system=json_instruction,
                messages=[{"role": "user", "content": user_prompt}],
            )
        except self._RateLimitError as e:
            raise RetryableAPIError(
                str(e), retry_after=extract_retry_after(e), is_rate_limit=True
            ) from e
        except self._APIStatusError as e:
            status = getattr(e, "status_code", None)
            msg = getattr(e, "message", str(e))
            if status in (408, 409, 425, 429, 500, 502, 503, 504, 529):
                raise RetryableAPIError(
                    msg,
                    retry_after=extract_retry_after(e),
                    is_rate_limit=(status == 429),
                ) from e
            raise NonRetryableAPIError(f"[HTTP {status}] {msg}") from e
        except (self._APITimeoutError, self._APIConnectionError) as e:
            raise RetryableAPIError(str(e)) from e
        if not response.content:
            raise RetryableAPIError("Empty message payload.")
        text = "".join(
            block.text
            for block in response.content
            if getattr(block, "type", None) == "text"
        )
        if not text:
            raise RetryableAPIError("No text content in response.")
        return "{" + text, _usage_from_anthropic_response(response)

    async def complete_json(
        self,
        system_prompt,
        user_prompt,
        max_tokens=MAX_OUTPUT_TOKENS,
        logger=None,
        operation: str = "llm_completion",
        project_id: int | None = None,
    ):
        async def op():
            content, usage = await self._raw_call(
                system_prompt, user_prompt, max_tokens
            )
            result = extract_json(content)
            if not isinstance(result, dict):
                raise RetryableAPIError("Expected a JSON object as the root result.")
            if usage.get("total_tokens"):
                record_usage(
                    project_id,
                    "llm",
                    self.name,
                    self.model,
                    operation,
                    input_tokens=usage.get("input_tokens", 0),
                    output_tokens=usage.get("output_tokens", 0),
                    total_tokens=usage.get("total_tokens", 0),
                    tokens_estimated=usage.get("tokens_estimated", 0),
                    meta={"provider": self.name},
                )
            else:
                est = (
                    count_tokens(content)
                    + count_tokens(system_prompt)
                    + count_tokens(user_prompt)
                )
                record_usage(
                    project_id,
                    "llm",
                    self.name,
                    self.model,
                    operation,
                    input_tokens=est,
                    output_tokens=0,
                    total_tokens=est,
                    tokens_estimated=1,
                )
            return result

        result = await with_retries(f"[{self.name}] completion", op, logger=logger)
        await asyncio.sleep(REQUEST_DELAY_SECONDS)
        return result


class GeminiLLMProvider(LLMProvider):
    def __init__(self, model: str):
        try:
            from google import genai
            from google.genai import types as genai_types
        except ImportError:
            raise RuntimeError(
                "The 'google-genai' package is required. Install with: pip install google-genai"
            )
        api_key = os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY")
        if not api_key:
            raise RuntimeError("GEMINI_API_KEY (or GOOGLE_API_KEY) is not set.")
        self.client = genai.Client(api_key=api_key)
        self.model = model
        self.name = "gemini"
        self._types = genai_types

    async def _raw_call(
        self, system_prompt: str, user_prompt: str, max_tokens: int
    ) -> tuple[str, dict[str, Any]]:
        try:
            response = await self.client.aio.models.generate_content(
                model=self.model,
                contents=user_prompt,
                config=self._types.GenerateContentConfig(
                    system_instruction=system_prompt,
                    response_mime_type="application/json",
                    max_output_tokens=max_tokens,
                ),
            )
        except Exception as e:
            raise RetryableAPIError(str(e)) from e
        text = getattr(response, "text", None)
        if not text:
            raise RetryableAPIError("Empty message payload.")
        return text, _usage_from_gemini_response(response)

    async def complete_json(
        self,
        system_prompt,
        user_prompt,
        max_tokens=MAX_OUTPUT_TOKENS,
        logger=None,
        operation: str = "llm_completion",
        project_id: int | None = None,
    ):
        async def op():
            content, usage = await self._raw_call(
                system_prompt, user_prompt, max_tokens
            )
            result = extract_json(content)
            if not isinstance(result, dict):
                raise RetryableAPIError("Expected a JSON object as the root result.")
            if usage.get("total_tokens"):
                record_usage(
                    project_id,
                    "llm",
                    self.name,
                    self.model,
                    operation,
                    input_tokens=usage.get("input_tokens", 0),
                    output_tokens=usage.get("output_tokens", 0),
                    total_tokens=usage.get("total_tokens", 0),
                    tokens_estimated=usage.get("tokens_estimated", 0),
                    meta={"provider": self.name},
                )
            else:
                est = (
                    count_tokens(content)
                    + count_tokens(system_prompt)
                    + count_tokens(user_prompt)
                )
                record_usage(
                    project_id,
                    "llm",
                    self.name,
                    self.model,
                    operation,
                    input_tokens=est,
                    output_tokens=0,
                    total_tokens=est,
                    tokens_estimated=1,
                )
            return result

        result = await with_retries(f"[{self.name}] completion", op, logger=logger)
        await asyncio.sleep(REQUEST_DELAY_SECONDS)
        return result


class GeminiEmbeddingProvider(EmbeddingProvider):
    def __init__(self, model: str):
        try:
            from google import genai
        except ImportError:
            raise RuntimeError(
                "The 'google-genai' package is required. Install with: pip install google-genai"
            )
        api_key = os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY")
        if not api_key:
            raise RuntimeError("GEMINI_API_KEY (or GOOGLE_API_KEY) is not set.")
        self.client = genai.Client(api_key=api_key)
        self.model = model
        self.name = "gemini"

    async def _raw_embed(
        self, texts: list[str]
    ) -> tuple[list[list[float]], dict[str, Any]]:
        try:
            response = await self.client.aio.models.embed_content(
                model=self.model, contents=texts
            )
            vectors = [e.values for e in response.embeddings]
            return vectors, _usage_from_embedding_response(response)
        except Exception as e:
            raise RetryableAPIError(str(e)) from e

    async def embed_batch(
        self,
        texts,
        logger=None,
        operation: str = "embedding_batch",
        project_id: int | None = None,
    ):
        async def op():
            vectors, usage = await self._raw_embed(texts)
            if usage.get("total_tokens"):
                record_usage(
                    project_id,
                    "embedding",
                    self.name,
                    self.model,
                    operation,
                    input_tokens=usage.get("input_tokens", 0),
                    output_tokens=usage.get("output_tokens", 0),
                    total_tokens=usage.get("total_tokens", 0),
                    tokens_estimated=usage.get("tokens_estimated", 0),
                    meta={"provider": self.name},
                )
            else:
                est = sum(count_tokens(t) for t in texts)
                record_usage(
                    project_id,
                    "embedding",
                    self.name,
                    self.model,
                    operation,
                    input_tokens=est,
                    output_tokens=0,
                    total_tokens=est,
                    tokens_estimated=1,
                )
            return vectors

        result = await with_retries(f"[{self.name}] embedding", op, logger=logger)
        await asyncio.sleep(REQUEST_DELAY_SECONDS)
        return result


def build_llm_provider(prov: str, model: str) -> LLMProvider:
    provider_name = normalize_provider("llm", prov)
    if provider_name == "openrouter":
        client = _make_async_openai_client(
            "https://openrouter.ai/api/v1", "OPENROUTER_API_KEY"
        )
        return OpenAICompatibleLLMProvider("openrouter", client, model)
    if provider_name == "openai":
        client = _make_async_openai_client(None, "OPENAI_API_KEY")
        return OpenAICompatibleLLMProvider("openai", client, model)
    if provider_name == "anthropic":
        return AnthropicLLMProvider(model)
    return GeminiLLMProvider(model)


def build_embedding_provider(prov: str, model: str) -> EmbeddingProvider:
    provider_name = normalize_provider("embedding", prov)
    if provider_name == "openrouter":
        client = _make_async_openai_client(
            "https://openrouter.ai/api/v1", "OPENROUTER_API_KEY"
        )
        return OpenAICompatibleEmbeddingProvider("openrouter", client, model)
    if provider_name == "openai":
        client = _make_async_openai_client(None, "OPENAI_API_KEY")
        return OpenAICompatibleEmbeddingProvider("openai", client, model)
    return GeminiEmbeddingProvider(model)


# ---------- embeddings and dedup ----------
def embedding_namespace(embedder: EmbeddingProvider) -> str:
    raw = f"{embedder.name}:{embedder.model}"
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:8]


async def get_embeddings_batch_async(
    embedder: EmbeddingProvider,
    texts: list[str],
    semaphore: asyncio.Semaphore,
    batch_size: int = 20,
    logger=None,
    operation: str = "embedding_batch",
    project_id: int | None = None,
) -> list[list[float]]:
    if not texts:
        return []
    chunks = [texts[i : i + batch_size] for i in range(0, len(texts), batch_size)]
    results: list[list[list[float]] | None] = [None] * len(chunks)

    async def embed_chunk(idx: int, chunk: list[str]) -> None:
        cleaned = [t.replace("\n", " ").strip() or "empty" for t in chunk]
        async with semaphore:
            try:
                results[idx] = await embedder.embed_batch(
                    cleaned, logger=logger, operation=operation, project_id=project_id
                )
            except (
                RetryableAPIError,
                NonRetryableAPIError,
                RuntimeError,
                ValueError,
                TypeError,
                OSError,
            ) as e:
                if logger:
                    logger(
                        f"Batch embedding failed: {e}. Falling back to single-item mode..."
                    )
                vectors = []
                for text in cleaned:
                    try:
                        vec = await embedder.embed_batch(
                            [text],
                            logger=logger,
                            operation=operation,
                            project_id=project_id,
                        )
                        vectors.append(vec[0])
                    except (
                        RetryableAPIError,
                        NonRetryableAPIError,
                        RuntimeError,
                        ValueError,
                        TypeError,
                        OSError,
                        IndexError,
                    ):
                        vectors.append([0.0] * embedder.dim_fallback)
                results[idx] = vectors

    tasks = [asyncio.create_task(embed_chunk(i, c)) for i, c in enumerate(chunks)]
    await asyncio.gather(*tasks)
    embeddings: list[list[float]] = []
    for r in results:
        embeddings.extend(r or [])
    return embeddings


async def embed_text(
    embedder: EmbeddingProvider,
    semaphore: asyncio.Semaphore,
    text: str,
    logger=None,
    operation: str = "retrieval_embedding",
    project_id: int | None = None,
) -> list[float]:
    vectors = await get_embeddings_batch_async(
        embedder,
        [text],
        semaphore,
        logger=logger,
        operation=operation,
        project_id=project_id,
    )
    return vectors[0]


def _cosine_similarity(a: np.ndarray, b: np.ndarray) -> float:
    na, nb = np.linalg.norm(a), np.linalg.norm(b)
    if na == 0 or nb == 0:
        return 0.0
    return float(np.dot(a, b) / (na * nb))


async def deduplicate_entities(
    embedder: EmbeddingProvider,
    semaphore: asyncio.Semaphore,
    entities: list[dict[str, Any]],
    logger=None,
    operation: str = "dedup_embedding",
    project_id: int | None = None,
) -> list[dict[str, Any]]:
    if not entities:
        return []
    groups: dict[tuple[str, str], list[int]] = defaultdict(list)
    for i, ent in enumerate(entities):
        key = (
            normalize_text(ent.get("person", "")).lower(),
            normalize_text(ent.get("category", "")).lower(),
        )
        groups[key].append(i)

    texts = [normalize_text(e.get("detail", "")) for e in entities]
    raw_embeddings = await get_embeddings_batch_async(
        embedder,
        texts,
        semaphore,
        logger=logger,
        operation=operation,
        project_id=project_id,
    )
    embeddings = [np.array(e, dtype=float) for e in raw_embeddings]
    merged: list[dict[str, Any]] = []

    for key, idxs in groups.items():
        clusters: list[list[int]] = []
        for i in idxs:
            placed = False
            for cluster in clusters:
                rep = cluster[0]
                if (
                    _cosine_similarity(embeddings[i], embeddings[rep])
                    >= DEDUP_SIMILARITY_THRESHOLD
                ):
                    cluster.append(i)
                    placed = True
                    break
            if not placed:
                clusters.append([i])
        for cluster in clusters:
            members = [entities[i] for i in cluster]
            confidences = [m.get("confidence", "inferred") for m in members]
            confidence = "explicit" if "explicit" in confidences else "inferred"
            evidence_indices = sorted(
                {
                    idx
                    for m in members
                    for idx in m.get("evidence_message_indices", []) or []
                }
            )
            quotes = []
            for m in members:
                for q in m.get("evidence_quotes") or []:
                    if q not in quotes:
                        quotes.append(q)
            best = max(members, key=lambda m: len(normalize_text(m.get("detail", ""))))
            merged.append(
                {
                    "entity_id": best.get("entity_id") or f"ent_{len(merged) + 1}",
                    "person": best.get("person"),
                    "category": best.get("category"),
                    "detail": best.get("detail"),
                    "confidence": confidence,
                    "mention_count": len(members),
                    "evidence_message_indices": evidence_indices,
                    "evidence_quotes": quotes[:5],
                    "source_entity_ids": [
                        m.get("entity_id") for m in members if m.get("entity_id")
                    ],
                }
            )
    merged.sort(
        key=lambda e: (e["confidence"] == "explicit", e["mention_count"]), reverse=True
    )
    return merged


def build_message_windows(
    messages: list[dict[str, Any]],
    window_size: int = MESSAGE_WINDOW_SIZE,
    stride: int = MESSAGE_WINDOW_STRIDE,
) -> list[dict[str, Any]]:
    windows = []
    n = len(messages)
    if n == 0:
        return windows
    i = 0
    while i < n:
        window = messages[i : i + window_size]
        if not window:
            break
        text = "\n".join(format_message(m) for m in window)
        windows.append(
            {
                "window_id": f"win_{window[0]['index']}_{window[-1]['index']}",
                "start_index": window[0]["index"],
                "end_index": window[-1]["index"],
                "text": text,
                "date": window[0].get("date", ""),
            }
        )
        if i + window_size >= n:
            break
        i += stride
    return windows


def build_search_queries(question: str, max_queries: int = 4) -> list[str]:
    question = normalize_text(question).strip()
    if not question:
        return []
    queries = [question]
    clauses = [
        part.strip(" ,;:!?-")
        for part in re.split(
            r"\?|\.|\n|\band\b|\bbut\b|\balso\b", question, flags=re.IGNORECASE
        )
    ]
    for clause in clauses:
        words = clause.split()
        if len(words) >= 3 and clause.lower() not in {
            query.lower() for query in queries
        }:
            queries.append(clause)
        if len(queries) >= max_queries:
            break
    return queries[:max_queries]


async def plan_search_queries(
    llm: LLMProvider, question: str, project_id: int | None = None
) -> list[str]:
    fallback = build_search_queries(question)
    try:
        result = await llm.complete_json(
            "You are a search planner. Return only JSON with a queries array.",
            f'Create up to 3 concise semantic search queries for this question. Cover distinct relevant aspects without inventing facts. Return {{"queries": ["query 1"]}}. Question: {question}',
            max_tokens=256,
            operation="search_planning",
            project_id=project_id,
        )
        planned = result.get("queries", []) if isinstance(result, dict) else []
        combined = (
            [question.strip()]
            + [
                normalize_text(item).strip()
                for item in planned
                if isinstance(item, str)
            ]
            + fallback
        )
        unique: list[str] = []
        seen = set()
        for query in combined:
            key = query.lower()
            if key and key not in seen:
                unique.append(query)
                seen.add(key)
            if len(unique) >= 6:
                break
        return unique or fallback
    except (
        RetryableAPIError,
        NonRetryableAPIError,
        RuntimeError,
        ValueError,
        TypeError,
    ) as exc:
        logger.warning(
            "project=%s search planning failed; using heuristic queries: %s",
            project_id,
            exc,
        )
        return fallback


async def multi_query_embeddings(
    question: str,
    embedder: EmbeddingProvider,
    semaphore: asyncio.Semaphore,
    logger=None,
    project_id: int | None = None,
    queries: list[str] | None = None,
) -> tuple[list[str], list[list[float]]]:
    queries = queries or build_search_queries(question)
    embeddings = await get_embeddings_batch_async(
        embedder,
        queries,
        semaphore,
        logger=logger,
        operation="retrieval_query",
        project_id=project_id,
    )
    return queries, embeddings


async def setup_vector_store(
    project_id: int,
    events: list[dict[str, Any]],
    entities: list[dict[str, Any]],
    message_windows: list[dict[str, Any]],
    embedder: EmbeddingProvider,
    semaphore: asyncio.Semaphore,
    logger=None,
) -> tuple[chromadb.Collection, chromadb.Collection, chromadb.Collection]:
    db_path = Path(f"./chroma_db_project_{project_id}")
    chroma_client = chromadb.PersistentClient(path=str(db_path))
    ns = embedding_namespace(embedder)
    events_col = chroma_client.get_or_create_collection(name=f"events_{ns}")
    entities_col = chroma_client.get_or_create_collection(name=f"entities_{ns}")
    windows_col = chroma_client.get_or_create_collection(name=f"windows_{ns}")

    if events_col.count() < len(events) and events:
        if logger:
            logger("Indexing events into ChromaDB...")
        event_ids, event_texts, event_metas = [], [], []
        for i, event in enumerate(events):
            eid = f"project_{project_id}_event_{i}"
            event["event_id"] = eid
            desc = event.get("description", "")
            facts = " ".join(event.get("facts", []))
            etype = event.get("event_type", "general")
            event_ids.append(eid)
            event_texts.append(f"Type: {etype}. Description: {desc}. Facts: {facts}")
            event_metas.append(
                {"event_id": eid, "importance": event.get("importance", 1)}
            )
        event_embeddings = await get_embeddings_batch_async(
            embedder,
            event_texts,
            semaphore,
            logger=logger,
            operation="index_events",
            project_id=project_id,
        )
        chunk_size = 100
        for i in range(0, len(event_ids), chunk_size):
            events_col.upsert(
                ids=event_ids[i : i + chunk_size],
                embeddings=event_embeddings[i : i + chunk_size],
                documents=event_texts[i : i + chunk_size],
                metadatas=event_metas[i : i + chunk_size],
            )

    if entities_col.count() < len(entities) and entities:
        if logger:
            logger("Indexing entities into ChromaDB...")
        ent_ids, ent_texts, ent_metas = [], [], []
        for i, ent in enumerate(entities):
            ent_id = f"project_{project_id}_entity_{i}"
            ent["entity_id"] = ent_id
            person = ent.get("person", "Unknown")
            cat = ent.get("category", "general")
            detail = ent.get("detail", "")
            ent_ids.append(ent_id)
            ent_texts.append(f"Person: {person}. Category: {cat}. Detail: {detail}")
            ent_metas.append(
                {
                    "person": person,
                    "category": cat,
                    "entity_id": ent_id,
                    "mention_count": ent.get("mention_count", 1),
                }
            )
        ent_embeddings = await get_embeddings_batch_async(
            embedder,
            ent_texts,
            semaphore,
            logger=logger,
            operation="index_entities",
            project_id=project_id,
        )
        chunk_size = 100
        for i in range(0, len(ent_ids), chunk_size):
            entities_col.upsert(
                ids=ent_ids[i : i + chunk_size],
                embeddings=ent_embeddings[i : i + chunk_size],
                documents=ent_texts[i : i + chunk_size],
                metadatas=ent_metas[i : i + chunk_size],
            )

    if windows_col.count() < len(message_windows) and message_windows:
        if logger:
            logger("Indexing message windows into ChromaDB...")
        win_ids = [w["window_id"] for w in message_windows]
        win_texts = [w["text"] for w in message_windows]
        win_metas = [
            {
                "start_index": w["start_index"],
                "end_index": w["end_index"],
                "date": w.get("date", ""),
            }
            for w in message_windows
        ]
        win_embeddings = await get_embeddings_batch_async(
            embedder,
            win_texts,
            semaphore,
            logger=logger,
            operation="index_windows",
            project_id=project_id,
        )
        chunk_size = 100
        for i in range(0, len(win_ids), chunk_size):
            windows_col.upsert(
                ids=win_ids[i : i + chunk_size],
                embeddings=win_embeddings[i : i + chunk_size],
                documents=win_texts[i : i + chunk_size],
                metadatas=win_metas[i : i + chunk_size],
            )

    return events_col, entities_col, windows_col


async def retrieve_events_semantic(
    query: str,
    events_col,
    events,
    embedder,
    semaphore,
    top_k=MAX_RETRIEVED_EVENTS,
    project_id: int | None = None,
    search_queries: list[str] | None = None,
):
    try:
        n = min(top_k, events_col.count())
        if n <= 0:
            return sorted(events, key=lambda x: x.get("importance", 1), reverse=True)[
                :top_k
            ]
        _, query_embeddings = await multi_query_embeddings(
            query, embedder, semaphore, project_id=project_id, queries=search_queries
        )
        results = events_col.query(query_embeddings=query_embeddings, n_results=n)
        retrieved_ids = {item for group in (results.get("ids") or []) for item in group}
        return [e for e in events if e.get("event_id") in retrieved_ids]
    except (
        RetryableAPIError,
        NonRetryableAPIError,
        RuntimeError,
        ValueError,
        TypeError,
        KeyError,
        OSError,
    ):
        return sorted(events, key=lambda x: x.get("importance", 1), reverse=True)[
            :top_k
        ]


async def retrieve_entities_semantic(
    query: str,
    entities_col,
    entities,
    embedder,
    semaphore,
    top_k=MAX_RETRIEVED_ENTITIES,
    project_id: int | None = None,
    search_queries: list[str] | None = None,
):
    if entities_col.count() == 0:
        return entities[:top_k]
    try:
        _, query_embeddings = await multi_query_embeddings(
            query, embedder, semaphore, project_id=project_id, queries=search_queries
        )
        n = min(top_k, entities_col.count())
        results = entities_col.query(query_embeddings=query_embeddings, n_results=n)
        retrieved_ids = {item for group in (results.get("ids") or []) for item in group}
        return [ent for ent in entities if ent.get("entity_id") in retrieved_ids]
    except (
        RetryableAPIError,
        NonRetryableAPIError,
        RuntimeError,
        ValueError,
        TypeError,
        KeyError,
        OSError,
    ):
        return entities[:top_k]


async def retrieve_messages_semantic(
    query: str,
    windows_col,
    messages,
    embedder,
    semaphore,
    top_k=MAX_RETRIEVED_MESSAGES,
    project_id: int | None = None,
    search_queries: list[str] | None = None,
):
    try:
        n = min(top_k, windows_col.count())
        if n <= 0:
            return messages[:top_k]
        _, query_embeddings = await multi_query_embeddings(
            query, embedder, semaphore, project_id=project_id, queries=search_queries
        )
        results = windows_col.query(query_embeddings=query_embeddings, n_results=n)
        indices = set()
        if results.get("metadatas"):
            for group in results["metadatas"]:
                for meta in group:
                    for idx in range(meta["start_index"], meta["end_index"] + 1):
                        indices.add(idx)
        selected = [m for m in messages if m["index"] in indices]
        selected.sort(key=lambda m: m["index"])
        return selected[:top_k]
    except (
        RetryableAPIError,
        NonRetryableAPIError,
        RuntimeError,
        ValueError,
        TypeError,
        KeyError,
        OSError,
    ):
        return messages[:top_k]


# ---------- prompts ----------
BATCH_SYSTEM_PROMPT = """
You are a professional conversation analyst.
Analyze ONE PART of a conversation batch for evidence.

Pay equal attention to:
1. Significant relationship events, plans, and turning points.
2. PERSONAL ENTITIES & PREFERENCES: Exact facts mentioned by or about participants (favorite foods, hobbies, habits, birthdates, dislikes, personal boundaries).
3. Communication dynamics and subtexts.

Do NOT diagnose any participant.
Return ONLY valid JSON with a 'chain_of_thought' field at the top.
"""


def build_batch_prompt(
    batch: list[dict[str, Any]], batch_number: int, total_batches: int
) -> str:
    conversation = "\n".join(format_message(m) for m in batch)
    return f"""
Chronological batch {batch_number} of {total_batches}.
Message indices: {batch[0]["index"]} through {batch[-1]["index"]}

Analyze conversation dynamics and extract personal details. Return JSON structure:
{{
  "chain_of_thought": "Reasoning...",
  "batch_summary": "...",
  "events": [
    {{
      "event_id": "batch_{batch_number}_event_1",
      "event_type": "conflict|milestone|plan|general",
      "date": "YYYY-MM-DD or null",
      "participants": [],
      "description": "...",
      "facts": [],
      "observations": [],
      "importance": 1,
      "evidence_message_indices": []
    }}
  ],
  "personal_entities": [
    {{
      "entity_id": "batch_{batch_number}_ent_1",
      "person": "Name",
      "category": "food_preference | habit | hobby | important_date | favorite_thing | boundary | dislike | background",
      "detail": "Specific preference",
      "confidence": "explicit | inferred",
      "evidence_message_indices": [],
      "evidence_quotes": []
    }}
  ]
}}

CONVERSATION:
{conversation}
"""


GLOBAL_SYSTEM_PROMPT = """
You are a senior analyst synthesizing a complete conversation model and participant dossiers.
Reason across the entire dataset chronologically.
Return ONLY valid JSON including 'chain_of_thought' at the start.
"""


def build_global_prompt(stats, participants, events, entities) -> str:
    events_sorted = sorted(events, key=lambda e: e.get("importance", 1), reverse=True)
    events_sample = cap_items_by_token_budget(events_sorted, GLOBAL_EVENTS_TOKEN_BUDGET)
    entities_sample = cap_items_by_token_budget(entities, GLOBAL_ENTITIES_TOKEN_BUDGET)
    return f"""
Participants: {json.dumps(participants, ensure_ascii=False)}
Statistics: {json.dumps(stats, ensure_ascii=False, indent=2)}
Extracted Events Sample ({len(events_sample)} of {len(events)}): {json.dumps(events_sample, ensure_ascii=False, indent=2)}
Extracted Personal Entities ({len(entities_sample)} of {len(entities)}): {json.dumps(entities_sample, ensure_ascii=False, indent=2)}

Construct global model and person profiles JSON:
{{
  "chain_of_thought": "...",
  "global_summary": "...",
  "relationship_nature": {{ "description": "...", "confidence": "low|moderate|high" }},
  "participant_dossiers": {{
    "Person_Name": {{
      "food_preferences": [],
      "hobbies_and_interests": [],
      "habits_and_routines": [],
      "important_dates_and_milestones": [],
      "dislikes_and_boundaries": [],
      "communication_style": "..."
    }}
  }},
  "relationship_dynamics": []
}}
"""


INVESTIGATOR_SYSTEM_PROMPT = """
You are the INVESTIGATOR in a conversation insights system.
Evaluate user questions using global model context, participant dossiers, extracted entities, events, and raw messages.
Return ONLY valid JSON with 'chain_of_thought' at the top.
"""

CRITIC_SYSTEM_PROMPT = """
You are an adversarial critic reviewing a conversation insight analysis.
Check for confirmation bias, misquoted preferences, or unwarranted assumptions.
Return ONLY valid JSON with 'chain_of_thought' at the top.
"""

FINAL_SYSTEM_PROMPT = """
You are the senior conversation analyst giving the user a direct, nuanced, evidence-backed answer.
Return ONLY valid JSON with 'chain_of_thought' at the top.
"""


# ---------- application ----------
app = FastAPI(title="Convolytics")
api_router = APIRouter()


# ---------- API endpoints ----------
@api_router.get("/providers")
async def get_providers():
    with sqlite3.connect(DB_FILE) as conn:
        conn.row_factory = sqlite3.Row
        rows = conn.execute(
            "SELECT provider_name, type, model_name FROM models ORDER BY provider_name, model_name"
        ).fetchall()
    result = {"llm": defaultdict(list), "embedding": defaultdict(list)}
    for r in rows:
        provider_name = r["provider_name"]
        allowed = allowed_providers_for(r["type"])
        if provider_name not in allowed:
            continue
        result[r["type"]][provider_name].append(r["model_name"])
    for provider in sorted(ALLOWED_LLM_PROVIDERS):
        result["llm"].setdefault(provider, [])
    for provider in sorted(ALLOWED_EMBEDDING_PROVIDERS):
        result["embedding"].setdefault(provider, [])
    return {"llm": dict(result["llm"]), "embedding": dict(result["embedding"])}


class AddModelReq(BaseModel):
    type: str
    provider: str
    model: str


@api_router.post("/providers")
async def add_provider_model(req: AddModelReq):
    req.provider = normalize_provider(req.type, req.provider)
    register_custom_model_if_needed(req.type, req.provider, req.model)
    result = await run_provider_dummy_test(req.type, req.provider, req.model)
    return {
        "status": "ok",
        "healthy": result["healthy"],
        "message": result["message"],
        "provider": req.provider,
        "model": req.model,
    }


@api_router.post("/providers/test")
async def test_provider_endpoint(req: AddModelReq):
    req.provider = normalize_provider(req.type, req.provider)
    return await run_provider_dummy_test(req.type, req.provider, req.model)


@api_router.get("/providers/health")
async def get_provider_health():
    with sqlite3.connect(DB_FILE) as conn:
        conn.row_factory = sqlite3.Row
        rows = conn.execute(
            "SELECT provider_type, provider_name, model_name, status, success, checked_at, last_error, notes FROM provider_health ORDER BY checked_at DESC"
        ).fetchall()
    return [dict(r) for r in rows]


@api_router.delete("/providers")
async def delete_provider_model(type: str, provider: str, model: str):
    with sqlite3.connect(DB_FILE) as conn:
        conn.execute(
            "DELETE FROM models WHERE type = ? AND provider_name = ? AND model_name = ?",
            (type, provider, model),
        )
        conn.commit()
    return {"status": "ok"}


def refresh_conversation_projects(conversation_id: int) -> list[int]:
    with sqlite3.connect(DB_FILE) as conn:
        conn.row_factory = sqlite3.Row
        project_rows = conn.execute(
            "SELECT id FROM projects WHERE conversation_id = ?", (conversation_id,)
        ).fetchall()

    refreshed_ids: list[int] = []
    for row in project_rows:
        project_id = int(row["id"])
        refreshed_ids.append(project_id)
        with sqlite3.connect(DB_FILE) as conn:
            conn.execute(
                "DELETE FROM project_state WHERE project_id = ?", (project_id,)
            )
            conn.execute(
                "INSERT INTO project_state (project_id) VALUES (?)", (project_id,)
            )
            conn.execute(
                "DELETE FROM extracted_data WHERE project_id = ?", (project_id,)
            )
            conn.execute(
                "UPDATE projects SET status = 'pending', progress = 0 WHERE id = ?",
                (project_id,),
            )
            conn.commit()

        db_path = Path(f"./chroma_db_project_{project_id}")
        if db_path.exists() and db_path.is_dir():
            shutil.rmtree(db_path, ignore_errors=True)

    return refreshed_ids


@api_router.post("/upload")
async def upload_conversation(file: Annotated[UploadFile, File()]):
    content = await file.read()
    raw_str = content.decode("utf-8")
    try:
        parsed = json.loads(raw_str)
        incoming_messages = normalize_conversation(parsed)
    except Exception as exc:
        raise HTTPException(
            status_code=400, detail=f"Invalid conversation JSON: {exc}"
        ) from exc

    incoming_participants = get_participants(incoming_messages)
    if len(incoming_participants) != 2:
        raise HTTPException(
            status_code=400, detail="Only two-person conversations can be uploaded."
        )

    with sqlite3.connect(DB_FILE) as conn:
        existing_names = [
            row[0]
            for row in conn.execute("SELECT filename FROM conversations").fetchall()
        ]
        safe_name = build_unique_filename(file.filename, existing_names)
        conn.execute(
            "INSERT INTO conversations (filename, raw_data) VALUES (?, ?)",
            (safe_name, json.dumps(incoming_messages, ensure_ascii=False)),
        )
        conn.commit()

    return {
        "status": "ok",
        "merged": False,
        "filename": safe_name,
        "renamed": safe_name != (file.filename or ""),
        "message_count": len(incoming_messages),
        "participants": incoming_participants,
    }


@api_router.post("/projects/{project_id}/conversation/upload")
async def append_project_conversation(
    project_id: int, file: Annotated[UploadFile, File()]
):
    content = await file.read()
    raw_str = content.decode("utf-8")
    try:
        parsed = json.loads(raw_str)
        incoming_messages = normalize_conversation(parsed)
    except Exception as exc:
        raise HTTPException(
            status_code=400, detail=f"Invalid conversation JSON: {exc}"
        ) from exc

    with sqlite3.connect(DB_FILE) as conn:
        conn.row_factory = sqlite3.Row
        proj = conn.execute(
            "SELECT conversation_id FROM projects WHERE id = ?", (project_id,)
        ).fetchone()
        if not proj:
            raise HTTPException(status_code=404, detail="Project not found.")
        conv = conn.execute(
            "SELECT raw_data FROM conversations WHERE id = ?",
            (proj["conversation_id"],),
        ).fetchone()
        if not conv:
            raise HTTPException(
                status_code=400, detail="Project conversation data was not found."
            )
        existing_messages = normalize_conversation(json.loads(conv["raw_data"]))

    existing_participants = get_participants(existing_messages)
    incoming_participants = get_participants(incoming_messages)
    if not is_same_two_person_conversation(
        existing_participants, incoming_participants
    ):
        raise HTTPException(
            status_code=409,
            detail="Uploaded conversation is not the same two-person chat as this project. Create a new project or rename the file to keep it separate.",
        )

    merged_messages = merge_conversation_messages(existing_messages, incoming_messages)
    with sqlite3.connect(DB_FILE) as conn:
        conn.execute(
            "UPDATE conversations SET raw_data = ? WHERE id = ?",
            (json.dumps(merged_messages, ensure_ascii=False), proj["conversation_id"]),
        )
        conn.commit()

    refresh_conversation_projects(int(proj["conversation_id"]))
    return {
        "status": "ok",
        "merged": True,
        "conversation_id": int(proj["conversation_id"]),
        "message_count": len(merged_messages),
        "added_messages": len(merged_messages) - len(existing_messages),
        "participants": existing_participants,
    }


@api_router.get("/projects/{project_id}/conversation/export")
async def export_project_conversation(project_id: int):
    with sqlite3.connect(DB_FILE) as conn:
        conn.row_factory = sqlite3.Row
        proj = conn.execute(
            "SELECT conversation_id FROM projects WHERE id = ?", (project_id,)
        ).fetchone()
        if not proj:
            raise HTTPException(status_code=404, detail="Project not found.")
        conv = conn.execute(
            "SELECT filename, raw_data FROM conversations WHERE id = ?",
            (proj["conversation_id"],),
        ).fetchone()
        if not conv:
            raise HTTPException(
                status_code=404, detail="Project conversation data not found."
            )

    payload = json.loads(conv["raw_data"])
    filename = (
        (conv["filename"] or "conversation.json").rsplit(".", 1)[0] + ".json"
        if "." in (conv["filename"] or "")
        else "conversation.json"
    )
    return Response(
        content=json.dumps(payload, ensure_ascii=False, indent=2),
        media_type="application/json",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@api_router.get("/conversations")
async def list_conversations():
    with sqlite3.connect(DB_FILE) as conn:
        conn.row_factory = sqlite3.Row
        rows = conn.execute(
            "SELECT id, filename, uploaded_at FROM conversations ORDER BY id DESC"
        ).fetchall()
        return [dict(r) for r in rows]


class PricingReq(BaseModel):
    provider: str
    model: str
    input_price_per_1k: float = 0.0
    output_price_per_1k: float = 0.0
    embedding_price_per_1k: float = 0.0
    currency: str = "USD"


@api_router.get("/pricing")
async def get_pricing_api():
    with sqlite3.connect(DB_FILE) as conn:
        conn.row_factory = sqlite3.Row
        rows = conn.execute(
            "SELECT provider, model, input_price_per_1k, output_price_per_1k, embedding_price_per_1k, currency FROM model_pricing ORDER BY provider, model"
        ).fetchall()
        return [dict(r) for r in rows]


@api_router.post("/pricing")
async def save_pricing_api(req: PricingReq):
    set_pricing(
        req.provider,
        req.model,
        req.input_price_per_1k,
        req.output_price_per_1k,
        req.embedding_price_per_1k,
        req.currency,
    )
    return {
        "status": "ok",
        "message": f"Updated pricing for {req.provider}/{req.model}",
    }


class ProjectCreateReq(BaseModel):
    name: str | None = None
    conversation_id: int
    llm_provider: str
    llm_model: str
    embed_provider: str
    embed_model: str


class ProjectControlError(Exception):
    def __init__(self, status: str):
        self.status = status


def get_project_control_status(project_id: int) -> str:
    with sqlite3.connect(DB_FILE) as conn:
        row = conn.execute(
            "SELECT status FROM projects WHERE id = ?", (project_id,)
        ).fetchone()
    return str(row[0]).lower() if row else "cancelled"


def check_project_control(project_id: int) -> None:
    status = get_project_control_status(project_id)
    if status in {"paused", "cancelled"}:
        raise ProjectControlError(status)


@api_router.post("/projects")
async def create_project(req: ProjectCreateReq, background_tasks: BackgroundTasks):
    req.llm_provider = normalize_provider("llm", req.llm_provider)
    req.embed_provider = normalize_provider("embedding", req.embed_provider)
    register_custom_model_if_needed("llm", req.llm_provider, req.llm_model)
    register_custom_model_if_needed("embedding", req.embed_provider, req.embed_model)

    llm_ok, llm_message = await ensure_provider_validated(
        "llm", req.llm_provider, req.llm_model
    )
    embed_ok, embed_message = await ensure_provider_validated(
        "embedding", req.embed_provider, req.embed_model
    )
    if not llm_ok or not embed_ok:
        detail = "LLM and embedding providers must both pass a health check before creating a project. "
        if not llm_ok:
            detail += f"LLM: {llm_message}. "
        if not embed_ok:
            detail += f"Embedding: {embed_message}."
        raise HTTPException(status_code=400, detail=detail.strip())

    with sqlite3.connect(DB_FILE) as conn:
        conn.row_factory = sqlite3.Row
        if req.name and req.name.strip():
            inserted_name = req.name.strip()
        else:
            inserted_name = f"Project {int(time.time() * 1000)}"

        c = conn.cursor()
        try:
            c.execute(
                "INSERT INTO projects (name, conversation_id, llm_provider, llm_model, embed_provider, embed_model) VALUES (?, ?, ?, ?, ?, ?)",
                (
                    inserted_name,
                    req.conversation_id,
                    req.llm_provider,
                    req.llm_model,
                    req.embed_provider,
                    req.embed_model,
                ),
            )
        except sqlite3.IntegrityError as exc:
            if "UNIQUE constraint failed: projects.conversation_id" not in str(exc):
                raise
            _remove_stale_project_unique_constraints(conn)
            c.execute(
                "INSERT INTO projects (name, conversation_id, llm_provider, llm_model, embed_provider, embed_model) VALUES (?, ?, ?, ?, ?, ?)",
                (
                    inserted_name,
                    req.conversation_id,
                    req.llm_provider,
                    req.llm_model,
                    req.embed_provider,
                    req.embed_model,
                ),
            )

        project_id = c.lastrowid
        if not req.name or not req.name.strip():
            c.execute(
                "UPDATE projects SET name = ? WHERE id = ?",
                (f"Project {project_id}", project_id),
            )
        conn.execute("INSERT INTO project_state (project_id) VALUES (?)", (project_id,))
        conn.commit()

    return {"project_id": project_id, "status": "pending"}


@api_router.get("/projects")
async def list_projects():
    with sqlite3.connect(DB_FILE) as conn:
        conn.row_factory = sqlite3.Row
        rows = conn.execute("SELECT * FROM projects ORDER BY id DESC").fetchall()
        return [dict(r) for r in rows]


@api_router.get("/projects/{project_id}/status")
async def project_status(project_id: int):
    with sqlite3.connect(DB_FILE) as conn:
        conn.row_factory = sqlite3.Row
        proj = conn.execute(
            "SELECT * FROM projects WHERE id = ?", (project_id,)
        ).fetchone()
        logs = conn.execute(
            "SELECT log_message, timestamp FROM project_logs WHERE project_id = ? ORDER BY id ASC",
            (project_id,),
        ).fetchall()
        if not proj:
            raise HTTPException(status_code=404, detail="Project not found")
        pdict = dict(proj)
        pdict["logs"] = [dict(l) for l in logs]
        return pdict


@api_router.post("/projects/{project_id}/resume")
async def resume_project(project_id: int, background_tasks: BackgroundTasks):
    logger.info("project=%s resume requested", project_id)
    update_progress(project_id, "extracting")
    background_tasks.add_task(run_project_extraction, project_id, False)
    return {"status": "resuming"}


@api_router.post("/projects/{project_id}/initialize")
async def initialize_project(project_id: int, background_tasks: BackgroundTasks):
    logger.info("project=%s initialize requested", project_id)
    update_progress(project_id, "extracting", 5)
    background_tasks.add_task(run_project_extraction, project_id, False)
    return {"status": "initializing"}


@api_router.post("/projects/{project_id}/pause")
async def pause_project(project_id: int):
    logger.info("project=%s pause requested", project_id)
    update_progress(project_id, "paused", None)
    return {"status": "paused"}


@api_router.post("/projects/{project_id}/cancel")
async def cancel_project(project_id: int):
    logger.info("project=%s cancel requested", project_id)
    update_progress(project_id, "cancelled", 0)
    return {"status": "cancelled"}


@api_router.post("/projects/{project_id}/restart")
async def restart_project(project_id: int, background_tasks: BackgroundTasks):
    background_tasks.add_task(run_project_extraction, project_id, True)
    return {"status": "restarting"}


@api_router.delete("/projects/{project_id}")
async def delete_project(project_id: int):
    with sqlite3.connect(DB_FILE) as conn:
        conn.execute("DELETE FROM projects WHERE id = ?", (project_id,))
        conn.execute("DELETE FROM project_state WHERE project_id = ?", (project_id,))
        conn.execute("DELETE FROM project_logs WHERE project_id = ?", (project_id,))
        conn.execute("DELETE FROM extracted_data WHERE project_id = ?", (project_id,))
        conn.execute("DELETE FROM qa_history WHERE project_id = ?", (project_id,))
        conn.execute("DELETE FROM chat_sessions WHERE project_id = ?", (project_id,))
        conn.execute("DELETE FROM usage_log WHERE project_id = ?", (project_id,))
        conn.commit()
    db_path = Path(f"./chroma_db_project_{project_id}")
    if db_path.exists() and db_path.is_dir():
        shutil.rmtree(db_path, ignore_errors=True)
    return {"status": "deleted"}


# ---------- usage summary ----------
@api_router.get("/usage/summary")
async def usage_summary():
    with sqlite3.connect(DB_FILE) as conn:
        conn.row_factory = sqlite3.Row
        overall = conn.execute(
            "SELECT COALESCE(SUM(total_cost), 0) AS total_cost, COALESCE(SUM(total_tokens), 0) AS total_tokens, COUNT(DISTINCT project_id) AS project_count, COUNT(DISTINCT operation) AS operation_count FROM usage_log"
        ).fetchone()
        by_project = conn.execute(
            "SELECT p.name AS project_name, COALESCE(SUM(u.total_cost), 0) AS total_cost, COALESCE(SUM(u.total_tokens), 0) AS total_tokens FROM usage_log u LEFT JOIN projects p ON p.id = u.project_id GROUP BY u.project_id, p.name ORDER BY total_cost DESC LIMIT 10"
        ).fetchall()
        by_model = conn.execute(
            "SELECT provider_name || '/' || model_name AS model_name, COALESCE(SUM(total_cost), 0) AS total_cost, COALESCE(SUM(total_tokens), 0) AS total_tokens FROM usage_log GROUP BY provider_name, model_name ORDER BY total_cost DESC LIMIT 10"
        ).fetchall()
        by_operation = conn.execute(
            "SELECT operation, COALESCE(SUM(total_cost), 0) AS total_cost, COALESCE(SUM(total_tokens), 0) AS total_tokens FROM usage_log GROUP BY operation ORDER BY total_cost DESC LIMIT 10"
        ).fetchall()

    return {
        "overall": {
            "total_cost": float(overall["total_cost"] or 0),
            "total_tokens": int(overall["total_tokens"] or 0),
            "project_count": int(overall["project_count"] or 0),
            "operation_count": int(overall["operation_count"] or 0),
        },
        "by_project": [dict(r) for r in by_project],
        "by_model": [dict(r) for r in by_model],
        "by_operation": [dict(r) for r in by_operation],
    }


@api_router.get("/projects/{project_id}/usage")
async def project_usage(project_id: int):
    with sqlite3.connect(DB_FILE) as conn:
        conn.row_factory = sqlite3.Row
        summary = conn.execute(
            "SELECT COALESCE(SUM(total_cost), 0) AS total_cost, COALESCE(SUM(total_tokens), 0) AS total_tokens, COUNT(DISTINCT operation) AS operation_count FROM usage_log WHERE project_id = ?",
            (project_id,),
        ).fetchone()
        operations = conn.execute(
            "SELECT operation, COALESCE(SUM(total_cost), 0) AS total_cost, COALESCE(SUM(total_tokens), 0) AS total_tokens, COUNT(*) AS calls FROM usage_log WHERE project_id = ? GROUP BY operation ORDER BY total_cost DESC",
            (project_id,),
        ).fetchall()
        rows = conn.execute(
            "SELECT provider_type, provider_name, model_name, operation, input_tokens, output_tokens, total_tokens, total_cost, created_at FROM usage_log WHERE project_id = ? ORDER BY created_at DESC",
            (project_id,),
        ).fetchall()
    return {
        "total_cost": float(summary["total_cost"] or 0),
        "total_tokens": int(summary["total_tokens"] or 0),
        "operation_count": int(summary["operation_count"] or 0),
        "operations": [dict(r) for r in operations],
        "usage": [dict(r) for r in rows],
    }


# ---------- resumable extraction pipeline ----------
async def run_project_extraction(project_id: int, restart: bool = False):
    def logger(msg: str):
        log_to_db(project_id, msg)

    try:
        if not restart:
            check_project_control(project_id)
        if restart:
            logger("Restarting project from scratch...")
            with sqlite3.connect(DB_FILE) as conn:
                conn.execute(
                    "DELETE FROM project_state WHERE project_id = ?", (project_id,)
                )
                conn.execute(
                    "INSERT INTO project_state (project_id) VALUES (?)", (project_id,)
                )
                conn.execute(
                    "DELETE FROM extracted_data WHERE project_id = ?", (project_id,)
                )
                conn.commit()
            db_path = Path(f"./chroma_db_project_{project_id}")
            if db_path.exists() and db_path.is_dir():
                shutil.rmtree(db_path, ignore_errors=True)

        update_progress(project_id, "extracting", 5)

        with sqlite3.connect(DB_FILE) as conn:
            conn.row_factory = sqlite3.Row
            proj = conn.execute(
                "SELECT * FROM projects WHERE id = ?", (project_id,)
            ).fetchone()
            conv = conn.execute(
                "SELECT raw_data FROM conversations WHERE id = ?",
                (proj["conversation_id"],),
            ).fetchone()
            state = conn.execute(
                "SELECT * FROM project_state WHERE project_id = ?", (project_id,)
            ).fetchone()

        raw_json = json.loads(conv["raw_data"])
        messages = normalize_conversation(raw_json)
        participants = get_participants(messages)
        stats = calculate_statistics(messages)

        llm = build_llm_provider(proj["llm_provider"], proj["llm_model"])
        embedder = build_embedding_provider(proj["embed_provider"], proj["embed_model"])
        llm_sem = asyncio.Semaphore(LLM_MAX_CONCURRENCY)
        embed_sem = asyncio.Semaphore(EMBED_MAX_CONCURRENCY)
        batches = create_batches(messages)
        total_batches = len(batches)

        completed_batches = state["completed_batches"] if state else 0
        raw_events = (
            json.loads(state["raw_events_json"])
            if state and state["raw_events_json"]
            else []
        )
        raw_entities = (
            json.loads(state["raw_entities_json"])
            if state and state["raw_entities_json"]
            else []
        )

        if completed_batches < total_batches:
            logger(
                f"Resuming batch processing from batch {completed_batches + 1}/{total_batches}..."
            )
            for i in range(completed_batches, total_batches):
                check_project_control(project_id)
                batch = batches[i]
                batch_num = i + 1
                prompt = build_batch_prompt(batch, batch_num, total_batches)
                async with llm_sem:
                    res = await llm.complete_json(
                        BATCH_SYSTEM_PROMPT,
                        prompt,
                        logger=logger,
                        operation="batch_extraction",
                        project_id=project_id,
                    )
                for j, ev in enumerate(res.get("events", [])):
                    ev["event_id"] = ev.get("event_id") or f"b{batch_num}_e{j + 1}"
                    raw_events.append(ev)
                for j, ent in enumerate(res.get("personal_entities", [])):
                    ent["entity_id"] = (
                        ent.get("entity_id") or f"b{batch_num}_ent{j + 1}"
                    )
                    raw_entities.append(ent)
                prog = 10 + int((batch_num / total_batches) * 55)
                with sqlite3.connect(DB_FILE) as conn:
                    conn.execute(
                        "UPDATE project_state SET completed_batches = ?, total_batches = ?, raw_events_json = ?, raw_entities_json = ? WHERE project_id = ?",
                        (
                            batch_num,
                            total_batches,
                            json.dumps(raw_events, ensure_ascii=False),
                            json.dumps(raw_entities, ensure_ascii=False),
                            project_id,
                        ),
                    )
                    conn.commit()
                update_progress(project_id, "extracting", prog)
                logger(f"Completed batch {batch_num}/{total_batches}")

        check_project_control(project_id)
        if not state["dedup_completed"]:
            logger("Phase 2: Deduplicating extracted entities...")
            update_progress(project_id, "deduplicating", 70)
            entities = await deduplicate_entities(
                embedder,
                embed_sem,
                raw_entities,
                logger=logger,
                operation="dedup_embedding",
                project_id=project_id,
            )
            with sqlite3.connect(DB_FILE) as conn:
                conn.execute(
                    "UPDATE project_state SET dedup_completed = 1 WHERE project_id = ?",
                    (project_id,),
                )
                conn.execute(
                    "INSERT OR REPLACE INTO extracted_data (project_id, events_json, entities_json) VALUES (?, ?, ?)",
                    (
                        project_id,
                        json.dumps(raw_events, ensure_ascii=False),
                        json.dumps(entities, ensure_ascii=False),
                    ),
                )
                conn.commit()
        else:
            with sqlite3.connect(DB_FILE) as conn:
                conn.row_factory = sqlite3.Row
                data = conn.execute(
                    "SELECT entities_json FROM extracted_data WHERE project_id = ?",
                    (project_id,),
                ).fetchone()
                entities = json.loads(data["entities_json"])

        check_project_control(project_id)
        if not state["synthesis_completed"]:
            logger("Phase 3: Synthesizing Global Model & Dossiers...")
            update_progress(project_id, "synthesizing", 85)
            global_prompt = build_global_prompt(
                stats, participants, raw_events, entities
            )
            async with llm_sem:
                global_model = await llm.complete_json(
                    GLOBAL_SYSTEM_PROMPT,
                    global_prompt,
                    logger=logger,
                    operation="global_synthesis",
                    project_id=project_id,
                )
            profiles = global_model.get("participant_dossiers", {})
            with sqlite3.connect(DB_FILE) as conn:
                conn.execute(
                    "UPDATE project_state SET synthesis_completed = 1 WHERE project_id = ?",
                    (project_id,),
                )
                conn.execute(
                    "UPDATE extracted_data SET model_json = ?, profiles_json = ? WHERE project_id = ?",
                    (
                        json.dumps(global_model, ensure_ascii=False),
                        json.dumps(profiles, ensure_ascii=False),
                        project_id,
                    ),
                )
                conn.commit()

        check_project_control(project_id)
        if not state["indexing_completed"]:
            logger("Phase 4: Building ChromaDB vector indexes...")
            update_progress(project_id, "indexing", 95)
            message_windows = build_message_windows(messages)
            await setup_vector_store(
                project_id,
                raw_events,
                entities,
                message_windows,
                embedder,
                embed_sem,
                logger=logger,
            )
            with sqlite3.connect(DB_FILE) as conn:
                conn.execute(
                    "UPDATE project_state SET indexing_completed = 1 WHERE project_id = ?",
                    (project_id,),
                )
                conn.commit()

        logger("Project extraction and indexing complete!")
        update_progress(project_id, "completed", 100)
    except ProjectControlError as e:
        logger(f"Project {e.status}; progress saved for later continuation.")
        update_progress(project_id, e.status, None)
    except Exception as e:  # noqa: BLE001
        logger(f"Execution Error: {e!s}")
        update_progress(project_id, "failed", 0)


# ---------- Q&A ----------
class QuestionReq(BaseModel):
    question: str
    chat_id: int | None = None


def ensure_default_chat(project_id: int) -> int:
    with sqlite3.connect(DB_FILE) as conn:
        row = conn.execute(
            "SELECT id FROM chat_sessions WHERE project_id = ? ORDER BY id LIMIT 1",
            (project_id,),
        ).fetchone()
        if row:
            return int(row[0])
        cursor = conn.execute(
            "INSERT INTO chat_sessions (project_id, title) VALUES (?, ?)",
            (project_id, "Main chat"),
        )
        conn.commit()
        return int(cursor.lastrowid)


@api_router.get("/projects/{project_id}/chats")
async def list_chats(project_id: int):
    default_chat_id = ensure_default_chat(project_id)
    with sqlite3.connect(DB_FILE) as conn:
        conn.row_factory = sqlite3.Row
        conn.execute(
            "UPDATE qa_history SET chat_id = ? WHERE project_id = ? AND chat_id IS NULL",
            (default_chat_id, project_id),
        )
        conn.commit()
        rows = conn.execute(
            "SELECT id, title, created_at, updated_at FROM chat_sessions WHERE project_id = ? ORDER BY updated_at DESC, id DESC",
            (project_id,),
        ).fetchall()
    return [dict(row) for row in rows]


class ChatCreateReq(BaseModel):
    title: str | None = None


async def generate_chat_title(
    project_id: int, chat_id: int, question: str, llm: LLMProvider
) -> str:
    fallback = (
        " ".join(question.strip().split())[:40] if question.strip() else "New Chat"
    )
    try:
        result = await llm.complete_json(
            "You name conversation chats. Return only JSON with a short title.",
            f"Create a concise 3-6 word title for this user request: {question}",
            max_tokens=32,
            operation="chat_title",
            project_id=project_id,
        )
        title = (
            normalize_text(result.get("title", "")) if isinstance(result, dict) else ""
        )
        title = " ".join(title.split()).strip(" .:;\"'")
        return title[:80] or fallback
    except (
        RetryableAPIError,
        NonRetryableAPIError,
        RuntimeError,
        ValueError,
        TypeError,
    ) as exc:
        logger.warning(
            "project=%s chat=%s title generation failed: %s", project_id, chat_id, exc
        )
        return fallback


@api_router.post("/projects/{project_id}/chats")
async def create_chat(project_id: int, req: ChatCreateReq):
    with sqlite3.connect(DB_FILE) as conn:
        project = conn.execute(
            "SELECT status FROM projects WHERE id = ?", (project_id,)
        ).fetchone()
        if not project:
            raise HTTPException(status_code=404, detail="Project not found.")
        if project[0] != "completed":
            raise HTTPException(
                status_code=409,
                detail="Chat is available only after project processing is completed.",
            )
        cursor = conn.execute(
            "INSERT INTO chat_sessions (project_id, title) VALUES (?, ?)",
            (project_id, (req.title or "New chat").strip() or "New chat"),
        )
        conn.commit()
        return {"id": cursor.lastrowid, "title": req.title or "New chat"}


@api_router.post("/projects/{project_id}/ask")
async def ask_question(project_id: int, req: QuestionReq):
    logger.info(
        "project=%s chat request started chat_id=%s question_chars=%s",
        project_id,
        req.chat_id,
        len(req.question or ""),
    )
    with sqlite3.connect(DB_FILE) as conn:
        conn.row_factory = sqlite3.Row
        proj = conn.execute(
            "SELECT * FROM projects WHERE id = ?", (project_id,)
        ).fetchone()
        data = (
            conn.execute(
                "SELECT * FROM extracted_data WHERE project_id = ?", (project_id,)
            ).fetchone()
            if proj
            else None
        )

    if not proj or not data:
        raise HTTPException(
            status_code=400, detail="Project data not ready or complete."
        )
    if proj["status"] != "completed":
        raise HTTPException(
            status_code=409,
            detail="Chat is available only after project processing is completed.",
        )
    with sqlite3.connect(DB_FILE) as conn:
        conn.row_factory = sqlite3.Row
        conv = conn.execute(
            "SELECT raw_data FROM conversations WHERE id = ?",
            (proj["conversation_id"],),
        ).fetchone()
    chat_id = req.chat_id or ensure_default_chat(project_id)
    with sqlite3.connect(DB_FILE) as conn:
        chat = conn.execute(
            "SELECT id FROM chat_sessions WHERE id = ? AND project_id = ?",
            (chat_id, project_id),
        ).fetchone()
    if not chat:
        raise HTTPException(status_code=404, detail="Chat not found for this project.")

    if not conv:
        raise HTTPException(
            status_code=400, detail="Project conversation data was not found."
        )
    messages = normalize_conversation(json.loads(conv[0]))
    participants = get_participants(messages)
    events = json.loads(data["events_json"])
    entities = json.loads(data["entities_json"])
    global_model = json.loads(data["model_json"])
    profiles = json.loads(data["profiles_json"])

    llm = build_llm_provider(proj["llm_provider"], proj["llm_model"])
    embedder = build_embedding_provider(proj["embed_provider"], proj["embed_model"])
    embed_sem = asyncio.Semaphore(EMBED_MAX_CONCURRENCY)

    logger.info("project=%s chat phase=retrieve_context", project_id)
    message_windows = build_message_windows(messages)
    events_col, entities_col, windows_col = await setup_vector_store(
        project_id, events, entities, message_windows, embedder, embed_sem
    )
    search_queries = await plan_search_queries(llm, req.question, project_id=project_id)
    logger.info(
        "project=%s search planning produced %s queries",
        project_id,
        len(search_queries),
    )

    rel_events, rel_entities, rel_messages = await asyncio.gather(
        retrieve_events_semantic(
            req.question,
            events_col,
            events,
            embedder,
            embed_sem,
            project_id=project_id,
            search_queries=search_queries,
        ),
        retrieve_entities_semantic(
            req.question,
            entities_col,
            entities,
            embedder,
            embed_sem,
            project_id=project_id,
            search_queries=search_queries,
        ),
        retrieve_messages_semantic(
            req.question,
            windows_col,
            messages,
            embedder,
            embed_sem,
            project_id=project_id,
            search_queries=search_queries,
        ),
    )

    inv_prompt = f"""
Participants: {json.dumps(participants)}
USER QUESTION: {req.question}
GLOBAL MODEL: {json.dumps(global_model, ensure_ascii=False)}
DOSSIERS: {json.dumps(profiles, ensure_ascii=False)}
RELEVANT ENTITIES: {json.dumps(rel_entities, ensure_ascii=False)}
RELEVANT EVENTS: {json.dumps(rel_events, ensure_ascii=False)}
RELEVANT MESSAGES: {chr(10).join(format_message(m) for m in rel_messages)}

Return JSON:
{{
  "chain_of_thought": "...",
  "question_interpretation": "...",
  "hypotheses": [],
  "preliminary_conclusion": "..."
}}
"""
    logger.info("project=%s chat phase=investigation", project_id)
    investigation = await llm.complete_json(
        INVESTIGATOR_SYSTEM_PROMPT,
        inv_prompt,
        operation="qa_investigation",
        project_id=project_id,
    )

    crit_prompt = f'QUESTION: {req.question}\nINVESTIGATION: {json.dumps(investigation)}\nReturn JSON:\n{{\n  "chain_of_thought": "...",\n  "overall_assessment": "..."\n}}'
    logger.info("project=%s chat phase=criticism", project_id)
    criticism = await llm.complete_json(
        CRITIC_SYSTEM_PROMPT,
        crit_prompt,
        operation="qa_criticism",
        project_id=project_id,
    )

    final_prompt = f'QUESTION: {req.question}\nINVESTIGATION: {json.dumps(investigation)}\nCRITIC: {json.dumps(criticism)}\nReturn JSON:\n{{\n  "chain_of_thought": "...",\n  "bottom_line": "...",\n  "answer": "...",\n  "confidence": "high|moderate|low"\n}}'
    logger.info("project=%s chat phase=final_answer", project_id)
    answer = await llm.complete_json(
        FINAL_SYSTEM_PROMPT, final_prompt, operation="qa_final", project_id=project_id
    )

    with sqlite3.connect(DB_FILE) as conn:
        current_title = conn.execute(
            "SELECT title FROM chat_sessions WHERE id = ?", (chat_id,)
        ).fetchone()
    if current_title and current_title[0].strip().lower() in {
        "new chat",
        "main chat",
        "untitled chat",
    }:
        title = await generate_chat_title(project_id, chat_id, req.question, llm)
        with sqlite3.connect(DB_FILE) as conn:
            conn.execute(
                "UPDATE chat_sessions SET title = ? WHERE id = ?", (title, chat_id)
            )
            conn.commit()

    with sqlite3.connect(DB_FILE) as conn:
        conn.execute(
            "INSERT INTO qa_history (project_id, chat_id, question, investigation_json, criticism_json, answer_json) VALUES (?, ?, ?, ?, ?, ?)",
            (
                project_id,
                chat_id,
                req.question,
                json.dumps(investigation),
                json.dumps(criticism),
                json.dumps(answer),
            ),
        )
        conn.execute(
            "UPDATE chat_sessions SET updated_at = CURRENT_TIMESTAMP WHERE id = ?",
            (chat_id,),
        )
        conn.commit()

    logger.info("project=%s chat request completed chat_id=%s", project_id, chat_id)
    return {
        "investigation": investigation,
        "criticism": criticism,
        "final_answer": answer,
    }


@api_router.get("/projects/{project_id}/qa")
async def get_qa_history(project_id: int, chat_id: int | None = None):
    chat_id = chat_id or ensure_default_chat(project_id)
    with sqlite3.connect(DB_FILE) as conn:
        conn.row_factory = sqlite3.Row
        rows = conn.execute(
            "SELECT question, answer_json FROM qa_history WHERE project_id = ? AND chat_id = ? ORDER BY id ASC",
            (project_id, chat_id),
        ).fetchall()
        return [
            {"question": r["question"], "answer": json.loads(r["answer_json"])}
            for r in rows
        ]


app.include_router(api_router, prefix="/api")
mount_frontend(app)


def run() -> None:
    import argparse

    import uvicorn

    parser = argparse.ArgumentParser(
        prog="convolytics", description="Run the Convolytics API and UI."
    )
    parser.add_argument(
        "--host", default="127.0.0.1", help="Bind address (default: 127.0.0.1)"
    )
    parser.add_argument(
        "-p", "--port", type=int, default=8000, help="Bind port (default: 8000)"
    )
    parser.add_argument(
        "-r",
        "--reload",
        action=argparse.BooleanOptionalAction,
        default=True,
        help="Reload on Python changes (default: enabled)",
    )
    parser.add_argument(
        "-s",
        "--skip-ui-build",
        action="store_true",
        help="Serve an existing convolytics-ui/out build without running npm run build",
    )
    args = parser.parse_args()

    build_frontend(skip=args.skip_ui_build)
    uvicorn.run(
        "convolytics.app:app",
        host=args.host,
        port=args.port,
        reload=args.reload,
    )


if __name__ == "__main__":
    run()
