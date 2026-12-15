import io
import sqlite3
import zipfile

from fastapi.testclient import TestClient

from app import demo
from app.main import app
from tests.test_api import client, db  # noqa: F401  (fixtures)


def unzip(res) -> zipfile.ZipFile:
    assert res.status_code == 200, res.text
    assert res.headers["content-type"] == "application/zip"
    assert "yums-backup-" in res.headers["content-disposition"]
    assert res.headers["cache-control"] == "no-store"
    return zipfile.ZipFile(io.BytesIO(res.content))


def test_logged_in_person_downloads_db_log_and_exports(client, log_in_tmp, uploads_in_tmp, tmp_path):
    (uploads_in_tmp / "trips" / "tokyo").mkdir(parents=True)
    (uploads_in_tmp / "reels-upload-1.json").write_text("[]", encoding="utf-8")
    (uploads_in_tmp / "trips" / "tokyo" / "reels-upload-2.json").write_text("[1]", encoding="utf-8")
    # Logging something writes my-log.json.
    place_id = client.get("/api/places").json()[0]["id"]
    client.post(f"/api/places/{place_id}/visit", json={"visited": True, "notes": "great"})

    z = unzip(client.get("/api/backup"))
    names = set(z.namelist())
    assert names == {"food_map.db", "my-log.json", "exports/reels-upload-1.json", "exports/trips/tokyo/reels-upload-2.json"}
    assert '"great"' in z.read("my-log.json").decode()

    # The database copy is a real SQLite file holding the visit just made.
    path = tmp_path / "restored.db"
    path.write_bytes(z.read("food_map.db"))
    con = sqlite3.connect(path)
    try:
        assert con.execute("select notes from visits where place_id = ?", (place_id,)).fetchone() == ("great",)
        assert con.execute("select count(*) from places").fetchone()[0] >= 1
    finally:
        con.close()


def test_backup_without_log_or_exports_still_has_the_db(client, uploads_in_tmp):
    z = unzip(client.get("/api/backup"))
    assert z.namelist() == ["food_map.db"]


def test_token_download(db, monkeypatch):
    monkeypatch.setenv("FOOD_MAP_BACKUP_TOKEN", "s3cret")
    c = TestClient(app)
    assert c.get("/api/backup").status_code == 401
    assert c.get("/api/backup", headers={"Authorization": "Bearer nope"}).status_code == 401
    unzip(c.get("/api/backup", headers={"Authorization": "Bearer s3cret"}))


def test_token_download_off_without_a_token(db, monkeypatch):
    monkeypatch.delenv("FOOD_MAP_BACKUP_TOKEN", raising=False)
    res = TestClient(app).get("/api/backup", headers={"Authorization": "Bearer anything"})
    assert res.status_code == 503


def test_import_token_is_not_a_backup_token(db, monkeypatch):
    monkeypatch.setenv("FOOD_MAP_IMPORT_TOKEN", "muse-token")
    monkeypatch.setenv("FOOD_MAP_BACKUP_TOKEN", "backup-token")
    res = TestClient(app).get("/api/backup", headers={"Authorization": "Bearer muse-token"})
    assert res.status_code == 401


def test_demo_refuses(client, monkeypatch):
    monkeypatch.setattr(demo, "DEMO", True)
    assert client.get("/api/backup").status_code == 403
