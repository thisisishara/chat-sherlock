"""Developer commands for formatting, linting, and type-checking."""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

_ROOT = Path(__file__).resolve().parents[2]
_UI = _ROOT / "convolytics-ui"


def _run(args: list[str], *, cwd: Path | None = None) -> None:
    print("+", " ".join(args), flush=True)
    completed = subprocess.run(args, cwd=cwd, check=False)
    if completed.returncode:
        raise SystemExit(completed.returncode)


def _npm() -> str:
    return "npm.cmd" if sys.platform == "win32" else "npm"


def format_backend() -> None:
    _run(["ruff", "check", "--fix", "."], cwd=_ROOT)
    _run(["ruff", "format", "."], cwd=_ROOT)


def format_frontend() -> None:
    _run([_npm(), "run", "format"], cwd=_UI)
    _run([_npm(), "run", "typecheck"], cwd=_UI)


def format_all() -> None:
    format_backend()
    format_frontend()
