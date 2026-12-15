"""Backups: GET /api/backup returns one zip with everything needed to rebuild the map.

    food_map.db     a consistent copy of the database (SQLite's own backup, safe while the app runs)
    my-log.json     the personal backup (app/backup.py), readable and diffable
    exports/...     every Muse export the server has kept (uploads, a trip's under exports/trips/<slug>/)

Who may download: a logged-in person (the "Download a backup" link in the account menu), or whoever
sends the secret from FOOD_MAP_BACKUP_TOKEN (the nightly GitHub Action in .github/workflows/backup.yml,
which commits the contents to a private repo). With no token configured, token downloads are off.
The demo refuses: its data is shared by every visitor.
"""

import hmac
import os
import sqlite3
import tempfile
import zipfile
from datetime import datetime, timezone
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session
from starlette.background import BackgroundTask

from app import backup, demo
from app.auth import COOKIE_NAME, user_for_token
from app.db import get_session
from app.routers import imports

router = APIRouter(prefix="/api", tags=["backup"])


def backup_token() -> str:
    return os.getenv("FOOD_MAP_BACKUP_TOKEN", "")


def allow_backup(request: Request, session: Session = Depends(get_session)) -> None:
    if demo.DEMO:
        raise HTTPException(403, "Backups are off in the demo.")
    header = request.headers.get("authorization", "")
    if header.lower().startswith("bearer "):
        expected = backup_token()
        if not expected:
            raise HTTPException(503, "Backups by token aren't set up on this server (FOOD_MAP_BACKUP_TOKEN).")
        if hmac.compare_digest(header[7:].strip().encode(), expected.encode()):
            return
        raise HTTPException(401, "Wrong backup token.")
    if user_for_token(session, request.cookies.get(COOKIE_NAME)) is None:
        raise HTTPException(401, "Send the backup token as 'Authorization: Bearer <token>', or log in.")


def write_backup(session: Session, dest: Path) -> None:
    """Write the backup zip to dest."""
    with tempfile.TemporaryDirectory() as tmp:
        db_copy = Path(tmp) / "food_map.db"
        source = session.connection().connection.driver_connection  # the raw sqlite3 connection
        target = sqlite3.connect(db_copy)
        try:
            source.backup(target)
        finally:
            target.close()
        with zipfile.ZipFile(dest, "w", zipfile.ZIP_DEFLATED) as z:
            z.write(db_copy, "food_map.db")
            if backup.LOG_PATH.is_file():
                z.write(backup.LOG_PATH, "my-log.json")
            exports = Path(imports.DATA_DIR)
            if exports.is_dir():
                for f in sorted(exports.rglob("*")):
                    if f.is_file():
                        z.write(f, "exports/" + f.relative_to(exports).as_posix())


@router.get("/backup", dependencies=[Depends(allow_backup)])
def download_backup(session: Session = Depends(get_session)):
    fd, name = tempfile.mkstemp(suffix=".zip")
    os.close(fd)
    path = Path(name)
    try:
        write_backup(session, path)
    except Exception:
        path.unlink(missing_ok=True)
        raise
    stamp = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    return FileResponse(
        path,
        media_type="application/zip",
        filename=f"yums-backup-{stamp}.zip",
        headers={"Cache-Control": "no-store"},
        background=BackgroundTask(path.unlink, missing_ok=True),
    )
