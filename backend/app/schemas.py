from datetime import date
from typing import Literal

from pydantic import BaseModel, Field, model_validator


class ReelBrief(BaseModel):
    id: int
    post_url: str  # "manual:<id>" for a place added by hand without a link
    posted_by: str | None
    dish: str | None
    status: str
    added_by: str | None = None  # display name of whoever added it by hand


class FriendVisitOut(BaseModel):
    """Someone else's log for a place (friend mode). Only people who logged something appear."""

    username: str
    display_name: str
    visited: bool
    rating: int | None
    notes: str | None
    favorite: bool


class TripOut(BaseModel):
    id: int
    slug: str  # Muse's upload address for this trip: /api/import?trip=<slug>
    name: str
    is_home: bool
    south: float
    west: float
    north: float
    east: float
    places: int  # on the map (removed ones left out)


class TripIn(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    south: float
    west: float
    north: float
    east: float


class TripRenameIn(BaseModel):
    name: str = Field(min_length=1, max_length=80)


class CrawlPart(BaseModel):
    first: int  # stop numbers, from 1
    last: int
    url: str


class CrawlOut(BaseModel):
    """A trip's food crawl: its stops in order, and the route as Google Maps links."""

    place_ids: list[int]
    mode: str
    legs: list[int]  # straight-line metres from each stop to the next
    max_stops: int
    url: str | None  # the whole route; None with fewer than two stops
    parts: list[CrawlPart]  # the same route in links short enough for a phone's browser


class CrawlAddIn(BaseModel):
    place_id: int


class CrawlIn(BaseModel):
    """Send only what changes."""

    place_ids: list[int] | None = None
    mode: Literal["walking", "driving"] | None = None


class PlaceOut(BaseModel):
    id: int
    trip_id: int
    name: str
    lat: float
    lng: float
    address: str | None
    city: str | None
    is_approximate: bool
    google_maps_url: str
    tags: list[str]
    tags_edited: bool  # tags were picked by hand rather than worked out from captions
    visited: bool
    visited_date: date | None
    rating: int | None
    notes: str | None
    favorite: bool
    is_new: bool  # put on the map in the last few days (not by the person asking); see places.NEW_DAYS
    others: list[FriendVisitOut]
    reels: list[ReelBrief]


class VersionOut(BaseModel):
    version: int
    build: str | None = None  # the served app's main script; None when no built map is served


class StatsOut(BaseModel):
    needs_review: int
    visited: int
    favorites: int


class PlaceBrief(BaseModel):
    id: int
    name: str
    address: str | None
    is_approximate: bool


class TripBrief(BaseModel):
    id: int
    name: str
    is_home: bool


class ReviewReelOut(BaseModel):
    id: int
    post_url: str
    posted_by: str | None
    venue_raw: str | None
    address_raw: str | None
    city_raw: str | None
    lat_raw: float | None
    lng_raw: float | None
    dish: str | None
    muse_confidence: str | None
    muse_note: str | None
    status: str
    flags: list[str]
    review_reason: str | None
    place: PlaceBrief | None
    extra_places: list[PlaceBrief]
    trip: TripBrief  # the trip it was imported into; new places for it must fall in that trip's area


class CreatePlaceIn(BaseModel):
    """A place added by hand in the app."""

    name: str = Field(min_length=1, max_length=120)
    lat: float
    lng: float
    address: str | None = Field(None, max_length=300)
    link: str | None = Field(None, max_length=500)  # Instagram reel, website, anything; optional
    is_approximate: bool = False
    tags: list[str] | None = None  # from GET /api/tags; omit for automatic
    favorite: bool = False
    visited: bool = False
    notes: str | None = Field(None, max_length=2000)
    force: bool = False  # add even though a similar place is nearby
    trip_id: int | None = None  # the trip it goes in; default the Bay Area (home)


class RemovedIn(BaseModel):
    removed: bool


class TagsIn(BaseModel):
    """Tags to show for a place, from GET /api/tags. null goes back to automatic tags."""

    tags: list[str] | None


class VisitIn(BaseModel):
    """Partial update of the place's visit log: send only the fields that change."""

    visited: bool | None = None
    visited_date: date | None = None
    rating: int | None = Field(None, ge=1, le=5)
    notes: str | None = Field(None, max_length=2000)
    favorite: bool | None = None


class NewPlace(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    lat: float
    lng: float
    address: str | None = Field(None, max_length=300)
    is_approximate: bool = False


class AttachPlaceIn(BaseModel):
    """Either an existing place_id or a new place. mode "replace" sets the reel's main place
    and resolves it; "add" links an extra spot (multi-spot reels) and leaves it in review."""

    place_id: int | None = None
    new_place: NewPlace | None = None
    mode: Literal["replace", "add"] = "replace"

    @model_validator(mode="after")
    def exactly_one(self):
        if (self.place_id is None) == (self.new_place is None):
            raise ValueError("give exactly one of place_id or new_place")
        return self
