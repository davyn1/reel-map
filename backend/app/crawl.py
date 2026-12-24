"""Food crawls: a few places in an order, opened as one multi-stop route in Google Maps.

Each trip has at most one crawl, shared by everyone. Distances are straight lines between pins: good
enough to order a handful of stops, no routing service needed. The route always starts at the first
stop, never at the phone's location (Google uses that when a link has no origin).
"""

import math
import re
from itertools import pairwise
from urllib.parse import urlencode

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import CrawlStop, Place, Trip

MODES = ("walking", "driving")
MAX_STOPS = 9
# Google Maps links carry 9 stops between start and end, but only 3 when opened in a phone's browser.
# So a crawl also comes in parts of 5 stops, each starting where the last one ended: 9 stops, 2 parts.
PART_STOPS = 5
MAX_URL = 2048  # Google's limit for these links


def meters(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    a = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(lng2 - lng1) / 2) ** 2
    return 2 * 6_371_000 * math.asin(math.sqrt(a))


def between(a: Place, b: Place) -> float:
    return meters(a.lat, a.lng, b.lat, b.lng)


def stops(session: Session, trip: Trip) -> list[CrawlStop]:
    """The crawl's stops in order. A place taken off the map drops out, and returns with Undo."""
    return list(session.scalars(
        select(CrawlStop).join(Place).where(Place.trip_id == trip.id, Place.removed.is_(False))
        .order_by(CrawlStop.position, CrawlStop.id)
    ))


def renumber(ordered: list[CrawlStop]) -> None:
    for i, stop in enumerate(ordered):
        stop.position = i


def cheapest_slot(places: list[Place], new: Place) -> int:
    """Where adding `new` lengthens the route least. Never before the first stop: that's the start
    someone chose. The order of the others stays as it is."""
    if len(places) < 2:
        return len(places)

    def added(i: int) -> float:
        before = between(places[i - 1], new)
        if i == len(places):
            return before
        return before + between(new, places[i]) - between(places[i - 1], places[i])

    return min(range(len(places), 0, -1), key=added)  # on a tie, the later slot


def shortest(places: list[Place]) -> list[Place]:
    """The shortest order that keeps the first stop first (exact: Held-Karp over at most a dozen stops)."""
    n = len(places)
    if n < 3:
        return list(places)
    d = [[between(a, b) for b in places] for a in places]
    # best[(visited set, last stop)] = (length, path); stop 0 is the start and always visited.
    best = {(1 << i, i): (d[0][i], (0, i)) for i in range(1, n)}
    for _ in range(n - 2):
        step: dict[tuple[int, int], tuple[float, tuple[int, ...]]] = {}
        for (seen, last), (length, path) in best.items():
            for j in range(1, n):
                if seen & (1 << j):
                    continue
                key, candidate = (seen | (1 << j), j), (length + d[last][j], (*path, j))
                if key not in step or candidate < step[key]:
                    step[key] = candidate
        best = step
    return [places[i] for i in min(best.values())[1]]


def _where(place: Place) -> str:
    """How a stop reads in the link: its street address, else the pin itself. Never the name: when
    Google doesn't know a name it quietly routes to a similar one, even in another city."""
    street = (place.address or "").split(",")[0]
    if not place.is_approximate and re.search(r"\d", street):
        return place.address
    return f"{place.lat},{place.lng}"


def route_url(places: list[Place], mode: str) -> str:
    def build(points: list[str]) -> str:
        params = {"api": "1", "origin": points[0], "destination": points[-1], "travelmode": mode}
        if len(points) > 2:
            # "|" separates stops, so it can't appear inside one.
            params["waypoints"] = "|".join(p.replace("|", " ") for p in points[1:-1])
        return "https://www.google.com/maps/dir/?" + urlencode(params)

    url = build([_where(p) for p in places])
    return url if len(url) <= MAX_URL else build([f"{p.lat},{p.lng}" for p in places])


def route_parts(places: list[Place], mode: str) -> list[dict]:
    """The route in links of at most PART_STOPS stops: [{"first", "last", "url"}], stops numbered from 1."""
    parts = []
    for start in range(0, len(places) - 1, PART_STOPS - 1):
        chunk = places[start:start + PART_STOPS]
        parts.append({"first": start + 1, "last": start + len(chunk), "url": route_url(chunk, mode)})
    return parts


def legs(places: list[Place]) -> list[int]:
    return [round(between(a, b)) for a, b in pairwise(places)]
