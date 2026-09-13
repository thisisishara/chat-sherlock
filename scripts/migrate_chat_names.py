import asyncio
import sqlite3
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from convolytics import app

GENERIC_NAMES = {"", "new chat", "main chat", "untitled chat"}


def needs_name(title: str) -> bool:
    normalized = (title or "").strip().lower()
    return normalized in GENERIC_NAMES or normalized.startswith("new chat ")


def get_chats() -> list[tuple[int, int, str, str | None]]:
    with sqlite3.connect(app.DB_FILE) as conn:
        return conn.execute(
            """
                 SELECT c.id, c.project_id, c.title,
                     (SELECT q.question FROM qa_history q WHERE q.chat_id = c.id ORDER BY q.id LIMIT 1)
            FROM chat_sessions c
            ORDER BY c.id
            """
        ).fetchall()


async def migrate() -> None:
    rows = get_chats()
    updated = 0
    skipped = 0
    for chat_id, project_id, title, first_question in rows:
        if not needs_name(title):
            skipped += 1
            continue

        with sqlite3.connect(app.DB_FILE) as conn:
            project = conn.execute(
                "SELECT llm_provider, llm_model FROM projects WHERE id = ?",
                (project_id,),
            ).fetchone()
        if not project or not first_question:
            fallback = f"Chat {chat_id}"
            with sqlite3.connect(app.DB_FILE) as conn:
                conn.execute(
                    "UPDATE chat_sessions SET title = ? WHERE id = ?",
                    (fallback, chat_id),
                )
                conn.commit()
            updated += 1
            continue

        try:
            llm = app.build_llm_provider(project[0], project[1])
            new_title = await app.generate_chat_title(
                project_id, chat_id, first_question, llm
            )
        except (RuntimeError, ValueError, TypeError, OSError, KeyError) as exc:
            print(f"Chat {chat_id}: title generation failed: {exc}", file=sys.stderr)
            new_title = f"Chat {chat_id}"

        with sqlite3.connect(app.DB_FILE) as conn:
            conn.execute(
                "UPDATE chat_sessions SET title = ? WHERE id = ?", (new_title, chat_id)
            )
            conn.commit()
        print(f"Chat {chat_id}: {new_title}")
        updated += 1

    print(f"Migration complete: updated={updated}, skipped={skipped}")


if __name__ == "__main__":
    asyncio.run(migrate())
