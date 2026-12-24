"""Your personal log as a small, readable JSON file: personal/my-log.json.

The database can be rebuilt from Muse exports, except what people added by hand: been-here,
visit dates, ratings, notes, favorites (per person) and hand-picked food tags (shared). That part
is written here after every change, so it can be kept and restored onto a fresh database.

Places are identified by their reels' post URLs (stable across re-imports), not database IDs.
Output is sorted and has no timestamps, so a diff shows only what changed.

Format (version 3):
    {"version": 3,
     "trips": [{"slug", "name", "south", "west", "north", "east"}, ...],
     "users": {"davy": {"places": [{"name", "post_urls", "visited"?, "visited_date"?, "rating"?,
                                    "notes"?, "favorite"?}, ...]}, ...},
     "tags":  [{"name", "post_urls", "tags": [...]}, ...],
     "removed": [{"name", "post_urls"}, ...],
     "manual_places": [{"post_url", "name", "lat", "lng", "address"?, "is_approximate", "added_by", "trip"?}, ...],
     "crawls": [{"trip", "mode", "stops": [{"name", "post_urls"}, ...]}, ...]}
"trips" are the trips besides the Bay Area (which is always made automatically); restore recreates
them first, so trip exports in data/trips/<slug>/ can be imported after it. Places added by hand
in the app aren't in any Muse export, so they're saved whole in "manual_places" (with their trip's
slug, unless it's the Bay Area) and recreated on restore (before visits and tags are applied).
"removed" lists places taken off the map by hand, so a restore keeps them hidden.
"crawls" are the trips' food crawls, stops in order; left out when there are none.
Versions 1 (before logins: one person's entries, tags inline) and 2 (before trips) still restore.

All personal data in the repo lives under personal/; see the README to remove it.

    python -m app.backup export                  # write personal/my-log.json from the database
    python -m app.backup restore                 # apply it to the database
    python -m app.backup restore --user davy     # a version-1 file: whose log it is
"""

import argparse
import json
import logging
import sys
from datetime import date, datetime, timezone
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from app.config import PERSONAL_DIR
from app.models import CrawlStop, Place, Reel, Trip, User, Visit

LOG_PATH = PERSONAL_DIR / "my-log.json"
VERSION = 3
LEGACY_USER = "me"  # visits.user before logins existed


def _post_urls(place: Place) -> list[str]:
    return sorted({r.post_url for r in [*place.reels, *place.extra_reels]})


def _visit_entry(place: Place, visit: Visit) -> dict | None:
    entry: dict = {"name": place.name, "post_urls": _post_urls(place)}
    if visit.visited:
        entry["visited"] = True
        if visit.visited_date:
            entry["visited_date"] = visit.visited_date.isoformat()
        if visit.rating:
            entry["rating"] = visit.rating
    if visit.notes:
        entry["notes"] = visit.notes
    if visit.favorite:
        entry["favorite"] = True
    return entry if len(entry) > 2 else None  # only name + post_urls: nothing logged


def _sort_key(e: dict) -> tuple[str, str]:
    return (e["name"].lower(), e["post_urls"][0])


def export_log(session: Session) -> dict:
    places = session.scalars(
        select(Place).options(selectinload(Place.reels), selectinload(Place.extra_reels), selectinload(Place.visits))
    ).all()
    users: dict[str, list[dict]] = {}
    tags: list[dict] = []
    removed: list[dict] = []
    manual = [
        {k: v for k, v in {
            "post_url": r.post_url, "name": r.place.name, "lat": r.place.lat, "lng": r.place.lng,
            "address": r.place.address, "is_approximate": r.place.is_approximate, "added_by": r.added_by,
            "trip": r.place.trip.slug if r.place.trip is not None and not r.place.trip.is_home else None,
        }.items() if v is not None}
        for r in session.scalars(select(Reel).where(Reel.source_file == "manual"))
        if r.place is not None
    ]
    trips = [
        {"slug": t.slug, "name": t.name, "south": t.south, "west": t.west, "north": t.north, "east": t.east}
        for t in session.scalars(select(Trip).where(Trip.is_home.is_(False)).order_by(Trip.slug))
    ]
    for place in places:
        if not _post_urls(place):
            continue
        for visit in place.visits:
            if (entry := _visit_entry(place, visit)) is not None:
                users.setdefault(visit.user, []).append(entry)
        if place.tags_override is not None:
            tags.append({"name": place.name, "post_urls": _post_urls(place), "tags": place.tags_override})
        if place.removed:
            removed.append({"name": place.name, "post_urls": _post_urls(place)})
    crawls = [
        {"trip": t.slug, "mode": t.crawl_mode, "stops": [{"name": p.name, "post_urls": _post_urls(p)} for p in stops]}
        for t in session.scalars(select(Trip).order_by(Trip.slug))
        if (stops := list(session.scalars(
            select(Place).join(CrawlStop).where(Place.trip_id == t.id).order_by(CrawlStop.position, CrawlStop.id)
        )))
    ]
    log = {
        "version": VERSION,
        "trips": trips,
        "users": {u: {"places": sorted(entries, key=_sort_key)} for u, entries in sorted(users.items())},
        "tags": sorted(tags, key=_sort_key),
        "removed": sorted(removed, key=_sort_key),
        "manual_places": sorted(manual, key=lambda m: (m["name"].lower(), m["post_url"])),
    }
    if crawls:
        log["crawls"] = crawls
    return log


def write_log(session: Session, path: Path | None = None) -> None:
    """Rewrite the log file, only if its content changed (keeps file times and git quiet)."""
    path = path or LOG_PATH
    text = json.dumps(export_log(session), indent=2, ensure_ascii=False) + "\n"
    if path.exists() and path.read_text(encoding="utf-8") == text:
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


def save_log_quietly(session: Session) -> None:
    """Called after every change to logged data. A failed write must never fail the request."""
    try:
        write_log(session)
    except Exception as e:  # noqa: BLE001
        logging.getLogger(__name__).warning("could not write %s: %s", LOG_PATH, e)


def _find_place(session: Session, post_urls: list[str]) -> Place | None:
    reel = session.scalars(select(Reel).where(Reel.post_url.in_(post_urls))).first()
    if reel is None:
        return None
    return reel.place or (reel.extra_places[0] if reel.extra_places else None)


def _apply_visit(session: Session, place: Place, username: str, entry: dict) -> None:
    visit = next((v for v in place.visits if v.user == username), None)
    if visit is None:
        visit = Visit(place=place, user=username)
        session.add(visit)
    visit.visited = bool(entry.get("visited"))
    visit.visited_date = date.fromisoformat(entry["visited_date"]) if entry.get("visited_date") else None
    visit.rating = entry.get("rating")
    visit.notes = entry.get("notes")
    visit.favorite = bool(entry.get("favorite"))


def _upgrade(data: dict, v1_user: str) -> dict:
    """Version 1 (single person, tags inline) -> version 2 layout."""
    if data.get("version", 1) >= 2:
        return data
    entries = data.get("places", [])
    return {
        "version": 2,
        "users": {v1_user: {"places": entries}},
        "tags": [{"name": e.get("name", "?"), "post_urls": e.get("post_urls", []), "tags": e["tags"]} for e in entries if "tags" in e],
    }


def restore_log(session: Session, data: dict, v1_user: str = LEGACY_USER) -> tuple[int, list[str]]:
    """Apply a log to the database. Returns (entries restored, names of entries with no matching place)."""
    from app import trips as trips_mod  # noqa: PLC0415  (app.trips imports models, like this module)

    data = _upgrade(data, v1_user)
    restored, unmatched = 0, []
    for t in data.get("trips", []):
        if trips_mod.by_slug(session, t["slug"]) is None:
            session.add(Trip(slug=t["slug"], name=t["name"], south=t["south"], west=t["west"], north=t["north"],
                             east=t["east"], is_home=False, created_at=datetime.now(timezone.utc).replace(tzinfo=None)))
            restored += 1
    session.flush()
    home = trips_mod.home(session)
    for m in data.get("manual_places", []):
        if session.scalars(select(Reel).where(Reel.post_url == m["post_url"])).first() is not None:
            continue  # already there (e.g. restoring onto the same database)
        trip = (trips_mod.by_slug(session, m["trip"]) if m.get("trip") else None) or home
        place = Place(name=m["name"], lat=m["lat"], lng=m["lng"], address=m.get("address"),
                      is_approximate=bool(m.get("is_approximate")), trip=trip,
                      created_at=None)  # back from a backup, not new
        session.add(place)
        session.add(Reel(post_url=m["post_url"], venue_raw=m["name"], address_raw=m.get("address"), lat_raw=m["lat"],
                         lng_raw=m["lng"], place=place, status="matched", flags=[], source_file="manual",
                         added_by=m.get("added_by"), trip=trip))
        restored += 1
    session.flush()
    for username, section in data.get("users", {}).items():
        for entry in section.get("places", []):
            place = _find_place(session, entry.get("post_urls", []))
            if place is None:
                unmatched.append(entry.get("name", "?"))
                continue
            _apply_visit(session, place, username, entry)
            restored += 1
    for entry in data.get("tags", []):
        place = _find_place(session, entry.get("post_urls", []))
        if place is None:
            unmatched.append(entry.get("name", "?"))
            continue
        place.tags_override = entry.get("tags")
        restored += 1
    for entry in data.get("removed", []):
        place = _find_place(session, entry.get("post_urls", []))
        if place is None:
            continue  # its reels aren't imported, so there's nothing to hide
        place.removed = True
        restored += 1
    for entry in data.get("crawls", []):
        trip = trips_mod.by_slug(session, entry["trip"])
        if trip is None:
            continue
        trip.crawl_mode = entry.get("mode", "walking")
        for i, s in enumerate(entry.get("stops", [])):
            place = _find_place(session, s.get("post_urls", []))
            if place is None or place.trip_id != trip.id:
                unmatched.append(s.get("name", "?"))
                continue
            if place.crawl_stop is None:
                place.crawl_stop = CrawlStop(position=i)
            place.crawl_stop.position = i
        restored += 1
    session.commit()
    return restored, unmatched


def main(argv=None) -> int:
    from app.db import SessionLocal, init_db

    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("action", choices=["export", "restore"])
    parser.add_argument("--file", type=Path, default=LOG_PATH)
    parser.add_argument("--user", help="whose log a version-1 file is (default: the first account, else 'me')")
    args = parser.parse_args(argv)
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

    init_db()
    with SessionLocal() as session:
        if args.action == "export":
            write_log(session, args.file)
            data = export_log(session)
            people = ", ".join(f"{u}: {len(s['places'])}" for u, s in data["users"].items()) or "nobody"
            print(f"Wrote {args.file} ({people}; {len(data['tags'])} hand-picked tag sets)")
            return 0
        if not args.file.exists():
            print(f"No log at {args.file}")
            return 1
        try:
            data = json.loads(args.file.read_text(encoding="utf-8"))
        except json.JSONDecodeError as e:
            print(f"{args.file}: line {e.lineno}, column {e.colno}: {e.msg}. Nothing restored.")
            return 1
        first = session.scalars(select(User).order_by(User.id)).first()
        v1_user = args.user or (first.username if first else LEGACY_USER)
        restored, unmatched = restore_log(session, data, v1_user)
        print(f"Restored {restored} entries.")
        for name in unmatched:
            print(f"  no matching place (import its reels first): {name}")
        return 0


if __name__ == "__main__":
    sys.exit(main())
