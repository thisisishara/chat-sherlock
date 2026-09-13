"""Build the Next.js UI and serve the static export from FastAPI."""

from __future__ import annotations

import mimetypes
import os
import shutil
import subprocess
from pathlib import Path

mimetypes.add_type("font/woff2", ".woff2")
mimetypes.add_type("font/woff", ".woff")
mimetypes.add_type("application/javascript", ".js")
mimetypes.add_type("text/css", ".css")

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

REPO_ROOT = Path(__file__).resolve().parents[2]
WEB_DIR = REPO_ROOT / "convolytics-ui"
WEB_OUT = WEB_DIR / "out"


def build_frontend(*, skip: bool = False) -> None:
    if skip or os.getenv("CONVOLYTICS_SKIP_UI_BUILD") == "1":
        if not (WEB_OUT / "index.html").exists():
            raise RuntimeError(
                "Frontend is not built. Build convolytics-ui or run without --skip-ui-build."
            )
        return

    npm = shutil.which("npm.cmd") or shutil.which("npm")
    if not npm:
        raise RuntimeError("npm is required to build the Convolytics UI.")
    subprocess.run([npm, "run", "build"], cwd=WEB_DIR, check=True)


def _frontend_file(full_path: str) -> Path | None:
    relative = full_path.strip("/")
    if not relative:
        index = WEB_OUT / "index.html"
        return index if index.is_file() else None

    direct = WEB_OUT / relative
    if direct.is_file():
        return direct

    nested_index = WEB_OUT / relative / "index.html"
    if nested_index.is_file():
        return nested_index

    first = relative.split("/", 1)[0]
    section_index = WEB_OUT / first / "index.html"
    if section_index.is_file():
        return section_index

    root = WEB_OUT / "index.html"
    return root if root.is_file() else None


def mount_frontend(app: FastAPI) -> None:
    if WEB_OUT.exists():
        assets = WEB_OUT / "_next"
        if assets.exists():
            app.mount("/_next", StaticFiles(directory=assets), name="next-assets")

    @app.get("/")
    async def serve_root():
        index = WEB_OUT / "index.html"
        if not index.is_file():
            raise HTTPException(
                status_code=503,
                detail="Frontend is not built. Start the app with UI build enabled.",
            )
        return FileResponse(index)

    @app.get("/{full_path:path}")
    async def serve_frontend(full_path: str):
        if full_path == "api" or full_path.startswith("api/"):
            raise HTTPException(status_code=404, detail="Not found")
        target = _frontend_file(full_path)
        if target is None:
            raise HTTPException(status_code=404, detail="Not found")
        return FileResponse(target)
