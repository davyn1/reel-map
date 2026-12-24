"""A trip's food crawl (app/crawl.py): one per trip, shared. Every change returns the whole crawl."""

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app import backup, crawl
from app.auth import require_user
from app.db import get_session
from app.models import CrawlStop, Place, Trip
from app.routers.trips import get_trip
from app.schemas import CrawlAddIn, CrawlIn, CrawlOut

router = APIRouter(prefix="/api/trips/{trip_id}/crawl", tags=["crawl"], dependencies=[Depends(require_user)])


def crawl_out(session: Session, trip: Trip) -> CrawlOut:
    places = [s.place for s in crawl.stops(session, trip)]
    routed = len(places) > 1
    return CrawlOut(
        place_ids=[p.id for p in places], mode=trip.crawl_mode, legs=crawl.legs(places), max_stops=crawl.MAX_STOPS,
        url=crawl.route_url(places, trip.crawl_mode) if routed else None,
        parts=crawl.route_parts(places, trip.crawl_mode),
    )


def saved(session: Session, trip: Trip) -> CrawlOut:
    session.commit()
    backup.save_log_quietly(session)
    return crawl_out(session, trip)


@router.get("", response_model=CrawlOut)
def read_crawl(trip_id: int, session: Session = Depends(get_session)):
    return crawl_out(session, get_trip(session, trip_id))


@router.post("/stops", response_model=CrawlOut)
def add_stop(trip_id: int, body: CrawlAddIn, session: Session = Depends(get_session)):
    """Add a place where it lengthens the route least (never before the first stop). Adding one
    that's already in changes nothing."""
    trip = get_trip(session, trip_id)
    place = session.get(Place, body.place_id)
    if place is None or place.removed or place.trip_id != trip.id:
        raise HTTPException(404, f"That place isn't on the {trip.name} map.")
    current = crawl.stops(session, trip)
    if any(s.place_id == place.id for s in current):
        return crawl_out(session, trip)
    if len(current) >= crawl.MAX_STOPS:
        raise HTTPException(409, f"A crawl holds up to {crawl.MAX_STOPS} stops. Take one out first.")
    stop = CrawlStop(place=place, position=0)
    current.insert(crawl.cheapest_slot([s.place for s in current], place), stop)
    crawl.renumber(current)
    session.add(stop)
    return saved(session, trip)


@router.delete("/stops/{place_id}", response_model=CrawlOut)
def remove_stop(trip_id: int, place_id: int, session: Session = Depends(get_session)):
    """Take a place out of the crawl. It stays on the map. Fine if it's already out."""
    trip = get_trip(session, trip_id)
    for stop in crawl.stops(session, trip):
        if stop.place_id == place_id:
            session.delete(stop)
    return saved(session, trip)


@router.patch("", response_model=CrawlOut)
def change_crawl(trip_id: int, body: CrawlIn, session: Session = Depends(get_session)):
    """Reorder (`place_ids`: the same stops in a new order; 409 if the other phone added or removed
    one meanwhile) and/or switch between walking and driving."""
    trip = get_trip(session, trip_id)
    if body.place_ids is not None:
        by_place = {s.place_id: s for s in crawl.stops(session, trip)}
        if sorted(body.place_ids) != sorted(by_place):
            raise HTTPException(409, "The crawl changed on the other phone. Try again.")
        crawl.renumber([by_place[i] for i in body.place_ids])
    if body.mode is not None:
        trip.crawl_mode = body.mode
    return saved(session, trip)


@router.post("/shortest", response_model=CrawlOut)
def shortest_order(trip_id: int, session: Session = Depends(get_session)):
    """Put the stops in the shortest order, keeping the first one first."""
    trip = get_trip(session, trip_id)
    by_place = {s.place_id: s for s in crawl.stops(session, trip)}
    crawl.renumber([by_place[p.id] for p in crawl.shortest([s.place for s in by_place.values()])])
    return saved(session, trip)


@router.delete("", response_model=CrawlOut)
def clear_crawl(trip_id: int, session: Session = Depends(get_session)):
    """Take every stop out. The places stay on the map."""
    trip = get_trip(session, trip_id)
    for stop in crawl.stops(session, trip):
        session.delete(stop)
    return saved(session, trip)
