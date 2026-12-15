from datetime import timedelta

from sqlalchemy import select, text

from app.db import init_db
from app.models import Place, utcnow
from app.routers.places import NEW_DAYS
from tests.test_api import bob, client, db, login  # noqa: F401  (fixtures)


def new_names(c):
    return {p["name"] for p in c.get("/api/places").json() if p["is_new"]}


def test_imported_places_are_new_for_a_week(client, db):
    assert new_names(client) == {"Test Cafe", "Its On The Flo", "Deli Board"}
    with db() as s:
        cafe = s.scalars(select(Place).where(Place.name == "Test Cafe")).one()
        cafe.created_at = utcnow() - timedelta(days=NEW_DAYS, minutes=1)
        s.commit()
    assert new_names(client) == {"Its On The Flo", "Deli Board"}


def test_places_without_a_date_are_not_new(client, db):
    with db() as s:
        for place in s.scalars(select(Place)):
            place.created_at = None
        s.commit()
    assert new_names(client) == set()


def test_a_hand_added_place_is_new_to_the_friend_only(client, bob):
    res = client.post("/api/places", json={"name": "Corner Bakery", "lat": 37.80, "lng": -122.20})
    assert res.status_code == 201, res.text
    assert res.json()["is_new"] is False
    assert "Corner Bakery" not in new_names(client)
    assert "Corner Bakery" in new_names(bob)


def test_existing_databases_get_the_column_with_no_dates(tmp_path):
    from sqlalchemy import create_engine

    engine = create_engine(f"sqlite:///{tmp_path / 'old.db'}")
    init_db(engine)
    with engine.begin() as conn:
        conn.execute(text("ALTER TABLE places DROP COLUMN created_at"))
        conn.execute(text("INSERT INTO places (name, lat, lng, is_approximate, removed) VALUES ('Old', 37.8, -122.2, 0, 0)"))
    init_db(engine)
    with engine.connect() as conn:
        assert conn.execute(text("SELECT created_at FROM places WHERE name = 'Old'")).scalar() is None
