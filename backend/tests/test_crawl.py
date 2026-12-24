from itertools import permutations
from random import Random
from urllib.parse import parse_qs, urlsplit

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select, text

from app import backup, crawl
from app.db import init_db
from app.main import app
from app.models import CrawlStop, Place, Trip
from tests.test_api import bob, client, db  # noqa: F401  (fixtures)


def pin(name, lat=37.8, lng=-122.2, address=None, approx=False):
    return Place(name=name, lat=lat, lng=lng, address=address or f"1 {name} St, Oakland, CA 94607", is_approximate=approx)


def query(url):
    return {k: v[0] for k, v in parse_qs(urlsplit(url).query).items()}


@pytest.fixture
def line(client):
    """Four hand-added places on a west-to-east line, A to D: {name: id}."""
    return {
        n: client.post("/api/places", json={"name": f"{n} Spot", "lat": 37.8, "lng": -122.4 + i * 0.05, "address": f"{i + 1} Main St",
                                            "force": True}).json()["id"]
        for i, n in enumerate("ABCD")
    }


@pytest.fixture
def home(client):
    return f"/api/trips/{client.get('/api/trips').json()[0]['id']}/crawl"


def add(c, home, *ids):
    for i in ids:
        res = c.post(f"{home}/stops", json={"place_id": i})
        assert res.status_code == 200, res.text
    return res.json()


# --- the logic ---

def test_shortest_matches_trying_every_order():
    rng = Random(7)
    for n in (3, 5, 7):
        places = [pin(str(i), 37 + rng.random(), -122 + rng.random()) for i in range(n)]
        length = lambda order: sum(crawl.between(a, b) for a, b in zip(order, order[1:]))  # noqa: E731
        got = crawl.shortest(places)
        assert got[0] is places[0] and {id(p) for p in got} == {id(p) for p in places}
        assert length(got) == pytest.approx(min(length([places[0], *rest]) for rest in permutations(places[1:])))


def test_route_starts_at_the_first_stop_and_never_uses_names():
    landmark = pin("Kiosk", 37.79, -122.39, "Ferry Building, San Francisco, CA")
    popup = pin("Pop-up", 37.5, -122.1, "Oakland, CA", approx=True)
    q = query(crawl.route_url([pin("A"), pin("B", address="1 | 2 Main St, Oakland, CA"), landmark, popup], "walking"))
    assert q == {"api": "1", "origin": "1 A St, Oakland, CA 94607", "destination": "37.5,-122.1",
                 "waypoints": "1   2 Main St, Oakland, CA|37.79,-122.39", "travelmode": "walking"}


def test_parts_overlap_by_one_stop_and_fit_a_phone_browser():
    places = [pin(str(i)) for i in range(9)]
    parts = crawl.route_parts(places, "driving")
    assert [(p["first"], p["last"]) for p in parts] == [(1, 5), (5, 9)]
    assert all(query(p["url"])["waypoints"].count("|") == 2 for p in parts)  # three in between
    assert query(parts[0]["url"])["destination"] == query(parts[1]["url"])["origin"]
    assert [(p["first"], p["last"]) for p in crawl.route_parts(places[:5], "driving")] == [(1, 5)]
    assert [(p["first"], p["last"]) for p in crawl.route_parts(places[:6], "driving")] == [(1, 5), (5, 6)]
    assert crawl.route_parts(places[:1], "driving") == []


def test_a_link_too_long_for_google_uses_coordinates():
    url = crawl.route_url([pin("x" * 120, address="1 " + "y" * 290) for _ in range(9)], "walking")
    assert len(url) <= crawl.MAX_URL and query(url)["origin"] == "37.8,-122.2"


# --- the API ---

def test_adding_slots_a_stop_in_on_the_way(client, home, line):
    assert client.get(home).json() == {"place_ids": [], "mode": "walking", "legs": [], "max_stops": 9, "url": None, "parts": []}
    assert add(client, home, line["B"])["url"] is None  # one stop is no route
    out = add(client, home, line["D"], line["C"])
    assert out["place_ids"] == [line["B"], line["C"], line["D"]]  # C is between B and D
    assert len(out["legs"]) == 2 and all(4000 < m < 5000 for m in out["legs"])
    assert query(out["url"])["travelmode"] == "walking" and len(out["parts"]) == 1
    # Never before the start, even when that would be shorter; adding twice changes nothing.
    assert add(client, home, line["A"], line["A"])["place_ids"][0] == line["B"]


def test_reorder_shortest_mode_remove_and_clear(client, bob, home, line):
    a, b, c, d = (line[n] for n in "ABCD")
    add(client, home, a, b, c, d)
    assert client.patch(home, json={"place_ids": [a, d, b, c]}).json()["place_ids"] == [a, d, b, c]
    assert client.post(f"{home}/shortest").json()["place_ids"] == [a, b, c, d]
    assert client.patch(home, json={"mode": "driving"}).json()["mode"] == "driving"
    assert client.patch(home, json={"mode": "flying"}).status_code == 422
    assert client.delete(f"{home}/stops/{b}").json()["place_ids"] == [a, c, d]
    assert bob.get(home).json()["place_ids"] == [a, c, d]  # shared
    # An order built before that removal is refused rather than bringing B back.
    assert client.patch(home, json={"place_ids": [d, c, b, a]}).status_code == 409
    assert client.patch(home, json={"place_ids": [a, a, c]}).status_code == 409
    assert client.delete(home).json()["place_ids"] == []
    assert len(client.get("/api/places").json()) >= 4  # the places stay


def test_limits(client, db, home, line):
    with db() as s:
        trip = s.scalars(select(Trip)).one()
        extra = [pin(f"E{i}", 37.8, -122.0 + i / 100) for i in range(6)]
        for p in extra:
            p.trip = trip
        s.add_all(extra)
        s.commit()
        ids = [p.id for p in extra]
    add(client, home, *line.values(), *ids[:5])
    assert client.post(f"{home}/stops", json={"place_id": ids[5]}).status_code == 409
    assert client.post(f"{home}/stops", json={"place_id": 9999}).status_code == 404
    assert client.get("/api/trips/999/crawl").status_code == 404
    assert TestClient(app).get(home).status_code == 401


def test_a_place_from_another_trip_is_refused(client, home, line):
    tokyo = client.post("/api/trips", json={"name": "Tokyo", "south": 35, "west": 139, "north": 36, "east": 140}).json()["id"]
    assert client.post(f"/api/trips/{tokyo}/crawl/stops", json={"place_id": line["A"]}).status_code == 404


def test_a_removed_place_drops_out_and_comes_back(client, home, line):
    a, b, c = line["A"], line["B"], line["C"]
    add(client, home, a, b, c)
    client.put(f"/api/places/{b}/removed", json={"removed": True})
    assert client.get(home).json()["place_ids"] == [a, c]
    assert client.post(f"{home}/stops", json={"place_id": b}).status_code == 404
    client.put(f"/api/places/{b}/removed", json={"removed": False})
    assert client.get(home).json()["place_ids"] == [a, b, c]


def test_rejecting_the_only_reel_deletes_the_place_and_its_stop(client, db, home, line):
    place = next(p for p in client.get("/api/places").json() if p["name"] == "Its On The Flo")
    add(client, home, place["id"], line["A"])
    assert client.post(f"/api/reels/{place['reels'][0]['id']}/reject").status_code == 200
    assert client.get(home).json()["place_ids"] == [line["A"]]
    with db() as s:
        assert len(s.scalars(select(CrawlStop)).all()) == 1


def test_changes_reach_the_other_phone(client, home, line):
    version = lambda: client.get("/api/version").json()["version"]  # noqa: E731
    for change in (lambda: add(client, home, line["A"], line["B"], line["C"]),
                   lambda: client.patch(home, json={"place_ids": [line["C"], line["A"], line["B"]]}),
                   lambda: client.patch(home, json={"mode": "driving"}),
                   lambda: client.delete(home)):
        before = version()
        change()
        assert version() > before


def test_backup_round_trip(client, db, home, line):
    assert "crawls" not in backup.export_log(db())
    add(client, home, line["A"], line["C"], line["B"])
    client.patch(home, json={"place_ids": [line["C"], line["A"], line["B"]], "mode": "driving"})
    with db() as s:
        log = backup.export_log(s)
    assert [x["name"] for x in log["crawls"][0]["stops"]] == ["C Spot", "A Spot", "B Spot"]
    client.delete(home)
    client.patch(home, json={"mode": "walking"})
    with db() as s:
        assert backup.restore_log(s, log)[1] == []
        assert backup.export_log(s) == log


def test_existing_databases_get_the_column_and_table(tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path / 'old.db'}")
    init_db(engine)
    with engine.begin() as conn:
        conn.execute(text("DROP TABLE crawl_stops"))
        conn.execute(text("ALTER TABLE trips DROP COLUMN crawl_mode"))
    init_db(engine)
    with engine.connect() as conn:
        assert conn.execute(text("SELECT crawl_mode FROM trips")).scalar() == "walking"
        assert conn.execute(text("SELECT count(*) FROM crawl_stops")).scalar() == 0
