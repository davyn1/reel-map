import { useEffect, useMemo, useRef, useState } from "react";
import { AttributionControl, MapContainer, Marker, Polyline, useMap, useMapEvents } from "react-leaflet";
import MarkerClusterGroup from "react-leaflet-cluster";
import L from "leaflet";
import type { LatLngBoundsExpression, Marker as LeafletMarker, MarkerClusterGroup as LeafletClusterGroup } from "leaflet";
import { api, ApiError, type Crawl, type Place, type Stats, type Trip, type VisitUpdate } from "../api";
import { MinimalBasemap } from "../basemap";
import BottomSheet, { snapHeights, type Snap } from "../components/BottomSheet";
import { BookmarkIcon, CheckIcon, ChevronDownIcon, ChevronLeftIcon, CloseIcon, DiceIcon, DirectionsIcon, FilterIcon, PlusIcon, RouteIcon, SearchIcon } from "../components/Icons";
import { CrawlView } from "../components/Crawl";
import { ImportForm, NewTripForm, TripsList, tripBounds, tripCenter } from "../components/Trips";
import { TagEditor } from "../components/TagEditor";
import { BeenButton, FavoriteButton, FriendLines, Rating, VisitDetails } from "../components/VisitLog";
import { dishLine } from "../captions";
import { clusterIcon, pinClasses, pinIcon, placeIcon, spreadOverlaps, type Pin } from "../mapUtils";
import { useOnDataChanged } from "../liveSync";

// Zoomed in this far, every pin shows on its own.
const NO_CLUSTER_ZOOM = 14;
// The food-type row floats this tall over the map's top edge.
const CHIP_ROW = 52;

type Status = "all" | "todo" | "new" | "visited" | "favorites" | "both";
type Accuracy = "any" | "exact" | "approx";
type SortKey = "number" | "newest" | "rating" | "recent" | "favorites";
type Mode = "list" | "place" | "filters" | "trips" | "new-trip" | "import" | "crawl";

const SORTS: [SortKey, string][] = [
  ["number", "Order saved"],
  ["newest", "Newest first"],
  ["favorites", "Want to go first"],
  ["rating", "Top rated"],
  ["recent", "Recently visited"],
];

function matchesStatus(place: Place, status: Status): boolean {
  switch (status) {
    case "todo": return !place.visited;
    case "new": return place.is_new;
    case "visited": return place.visited;
    case "favorites": return place.favorite;
    case "both": return place.favorite && place.others.some((o) => o.favorite);
    default: return true;
  }
}

// How each filter reads on the chips that name it over the list.
const STATUS_LABELS: Record<Status, string> = {
  all: "Everything",
  todo: "To try",
  new: "New",
  visited: "Been here",
  favorites: "Want to go",
  both: "Both want to go",
};
const ACCURACY_LABELS: Record<Accuracy, string> = { any: "Any pin", exact: "Exact address", approx: "Approximate pins" };

function matchesAccuracy(place: Place, accuracy: Accuracy): boolean {
  if (accuracy === "exact") return !place.is_approximate;
  if (accuracy === "approx") return place.is_approximate;
  return true;
}

function matchesQuery(place: Place, q: string): boolean {
  if (!q) return true;
  const haystack = [
    place.name,
    place.city,
    place.address,
    place.notes,
    ...place.tags,
    ...place.reels.flatMap((r) => [r.dish, r.posted_by]),
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return q.split(/\s+/).every((word) => haystack.includes(word));
}

/** The server couldn't be reached or fell over, as opposed to it refusing something. */
const unreachable = (error: string) => error.startsWith("TypeError") || error.includes("500") || error.includes("502");

type Numbered = { place: Place; number: number };

function sortBy(items: Numbered[], key: SortKey): Numbered[] {
  const out = [...items];
  if (key === "newest") out.sort((a, b) => b.number - a.number);
  if (key === "favorites") out.sort((a, b) => Number(b.place.favorite) - Number(a.place.favorite) || a.number - b.number);
  if (key === "rating") out.sort((a, b) => (b.place.rating ?? 0) - (a.place.rating ?? 0) || a.number - b.number);
  if (key === "recent")
    out.sort((a, b) => (b.place.visited_date ?? "").localeCompare(a.place.visited_date ?? "") || a.number - b.number);
  return out;
}

/** The fresh list, reusing the old object for every place that didn't change. Returns `prev` itself
 * when nothing changed at all, so a refresh with no news doesn't re-render the map or the list. */
function mergePlaces(prev: Place[] | null, fresh: Place[]): Place[] {
  if (!prev) return fresh;
  const old = new Map(prev.map((p) => [p.id, p]));
  let changed = prev.length !== fresh.length;
  const merged = fresh.map((p, i) => {
    const before = old.get(p.id);
    if (before && JSON.stringify(before) === JSON.stringify(p)) {
      if (prev[i] !== before) changed = true;
      return before;
    }
    changed = true;
    return p;
  });
  return changed ? merged : prev;
}

// Leaflet measures its container once. If the map mounts hidden or zero-sized (a background
// tab, a collapsed pane), every pin projects to one point. Re-measure on resize, and only fit
// the view once the container has a real size. Refits whenever `fitKey` changes (filters),
// keeping pins out from under the top bar and the sheet.
function FitToPins({
  pins,
  fitKey,
  top,
  bottom,
  area,
  ready,
}: {
  pins: Pin[];
  fitKey: string;
  top: number;
  bottom: number;
  area: LatLngBoundsExpression; // the trip's area: what an empty trip shows
  ready: boolean; // places have loaded (so "no pins" means an empty trip, not "still loading")
}) {
  const map = useMap();
  const [fitted, setFitted] = useState<string | null>(null);
  const [size, setSize] = useState(0);

  useEffect(() => {
    const observer = new ResizeObserver(() => {
      map.invalidateSize();
      setSize(map.getSize().x * map.getSize().y);
    });
    observer.observe(map.getContainer());
    return () => observer.disconnect();
  }, [map]);

  useEffect(() => {
    if (fitted === fitKey || !ready || size === 0) return;
    const bounds = pins.length ? (pins.map((p) => p.position) as LatLngBoundsExpression) : area;
    map.fitBounds(bounds, { paddingTopLeft: [32, top + 16], paddingBottomRight: [32, bottom + 16], maxZoom: 14 });
    setFitted(fitKey);
  }, [map, pins, fitted, fitKey, size, top, bottom, area, ready]);
  return null;
}

/** Flies to a chosen place, centering it in the strip of map left between the top bar and the
 * sheet, and opens its cluster if it's still inside one. */
function FlyToSelected({
  target,
  markers,
  cluster,
}: {
  target: { pin: Pin; nonce: number; top: number; bottom: number } | null;
  markers: Map<number, LeafletMarker>;
  cluster: React.RefObject<LeafletClusterGroup>;
}) {
  const map = useMap();
  useEffect(() => {
    if (!target) return;
    const zoom = Math.max(map.getZoom(), NO_CLUSTER_ZOOM);
    const shift = (target.bottom - target.top) / 2;
    const center = map.unproject(map.project(target.pin.position, zoom).add(L.point(0, shift)), zoom);
    map.flyTo(center, zoom, { duration: 0.5 });
    const marker = markers.get(target.pin.place.id);
    map.once("moveend", () => {
      if (marker && cluster.current?.hasLayer(marker)) cluster.current.zoomToShowLayer(marker, () => undefined);
    });
  }, [map, target, markers, cluster]);
  return null;
}

/** A tap on the bare map closes the place view. */
function MapTap({ onTap }: { onTap: () => void }) {
  useMapEvents({ click: onTap });
  return null;
}

function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: [T, string, number?][];
  onChange: (v: T) => void;
}) {
  return (
    <fieldset className="filter-group">
      <legend>{label}</legend>
      <div className="chip-row wrap">
        {options.map(([v, text, count]) => (
          <button key={v} type="button" className={`chip${value === v ? " on" : ""}`} aria-pressed={value === v} onClick={() => onChange(v)}>
            {text}
            {count !== undefined && <span className="chip-count">{count}</span>}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

/** Put on the map in the last week (by someone else or by Muse). */
function NewTag() {
  return (
    <span className="new-tag" title="Added in the last week">
      New
    </span>
  );
}

/** What the colors and marks on pins and list rows mean, at the bottom of the filters. */
function PinLegend() {
  return (
    <section className="pin-legend" aria-label="What the pins mean">
      <span className="legend-like">What the pins mean</span>
      <ul>
        <li>
          <span className="place-icon todo legend-dot" aria-hidden="true" /> To try
        </li>
        <li>
          <span className="place-icon visited legend-dot" aria-hidden="true" /> Been here
        </li>
        <li>
          <span className="place-icon todo approx legend-dot" aria-hidden="true" /> Approximate pin: a pop-up or a city-level spot
        </li>
        <li>
          <BookmarkIcon size={18} filled className="row-fav legend-mark" /> Want to go
        </li>
        <li>
          <NewTag /> Added in the last week
        </li>
      </ul>
    </section>
  );
}

function PlaceView({
  place,
  allTags,
  picked,
  onPickAgain,
  onUpdate,
  onTags,
  onRemove,
  inCrawl,
  onCrawl,
}: {
  place: Place;
  allTags: string[];
  picked: { fallback: boolean } | null;
  onPickAgain: () => void;
  onUpdate: (u: VisitUpdate) => Promise<void>;
  onTags: (tags: string[] | null) => Promise<void>;
  onRemove: () => void;
  inCrawl: boolean;
  onCrawl: () => void; // add it to the food crawl, or take it out
}) {
  const caption = dishLine(place.reels[0]?.dish ?? null, { name: place.name, city: place.city });
  const meta = [place.city, place.tags.join(", ")].filter(Boolean).join(" · ");
  return (
    <div className="place-view">
      {picked && (
        <p className="picked" role="status">
          <DiceIcon size={16} />
          <span>
            Picked for you{picked.fallback ? " (you've been to everything shown)" : ""}
          </span>
          <button type="button" className="link-btn" onClick={onPickAgain}>
            Pick again
          </button>
        </p>
      )}
      {/* The name is in the sheet's header, so it stays in view while this scrolls. */}
      <div className="place-heading">
        {(meta || place.is_new) && (
          <p className="place-meta">
            {place.is_new && <NewTag />}
            {meta}
          </p>
        )}
        {caption && <p className="place-dish">{caption}</p>}
        {(place.address || place.is_approximate) && (
          <p className="place-where">
            {place.address && <span>{place.address}</span>}
            {place.is_approximate && (
              <span className="muted approx-note">Approximate pin: a pop-up, home cook or city-level spot.</span>
            )}
          </p>
        )}
      </div>

      <div className="place-actions">
        <BeenButton place={place} onUpdate={onUpdate} />
        <a className="btn" href={place.google_maps_url} target="_blank" rel="noreferrer">
          <DirectionsIcon size={18} />
          Directions
        </a>
        <button type="button" className={`crawl-btn${inCrawl ? " on" : ""}`} aria-pressed={inCrawl} onClick={onCrawl}>
          {inCrawl ? <CheckIcon size={18} /> : <RouteIcon size={18} />}
          {inCrawl ? "In the crawl" : "Add to crawl"}
        </button>
      </div>
      <VisitDetails place={place} onUpdate={onUpdate} />
      <FriendLines others={place.others} />

      <dl className="place-facts">
        <dt>Food type</dt>
        <dd>
          <TagEditor place={place} allTags={allTags} onSave={onTags} />
        </dd>
        <dt>{place.reels.some((r) => r.added_by) ? "Added" : "Saved from"}</dt>
        <dd className="reel-links">
          {place.reels.map((r) => {
            const isLink = /^https?:\/\//i.test(r.post_url); // hand-added places without a link use "manual:<id>"
            const label = r.posted_by ? `@${r.posted_by}` : /instagram\.com/i.test(r.post_url) ? "Reel" : "Link";
            return (
              <span key={r.id}>
                {isLink && (
                  <a href={r.post_url} target="_blank" rel="noreferrer">
                    {label}
                  </a>
                )}
                {r.added_by && (
                  <span className="muted">
                    {isLink ? " · " : ""}by {r.added_by}
                  </span>
                )}
              </span>
            );
          })}
        </dd>
      </dl>

      <button type="button" className="link-btn danger remove-btn" onClick={onRemove}>
        Remove from map
      </button>
    </div>
  );
}

export default function MapPage({
  stats,
  onChanged,
  focusId = null,
  onFocused,
  account,
  demo,
  trip,
  trips,
  onSwitchTrip,
  onTripsChanged,
}: {
  trip: Trip; // the map being shown: the Bay Area or a trip
  trips: Trip[];
  onSwitchTrip: (trip: Trip) => void;
  onTripsChanged: () => void; // a trip was made, renamed, deleted or imported into
  stats: Stats | null;
  onChanged: () => void;
  focusId?: number | null; // fly to this place once the map has loaded
  onFocused?: () => void;
  account: React.ReactNode; // the avatar button and its menu, from App
  demo: boolean;
}) {
  const [places, setPlaces] = useState<Place[] | null>(null);
  const [allTags, setAllTags] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [city, setCity] = useState("");
  const [tag, setTag] = useState("");
  const [status, setStatus] = useState<Status>("all");
  const [accuracy, setAccuracy] = useState<Accuracy>("any");
  const [sort, setSort] = useState<SortKey>("number");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [mode, setMode] = useState<Mode>("list");
  const [snap, setSnap] = useState<Snap>("peek");
  const [sheetHeight, setSheetHeight] = useState(84);
  const [topBar, setTopBar] = useState(64);
  const [flyTarget, setFlyTarget] = useState<{ pin: Pin; nonce: number; top: number; bottom: number } | null>(null);
  const markers = useRef(new Map<number, LeafletMarker>()).current;
  const [pick, setPick] = useState<{ id: number; fallback: boolean } | null>(null);
  const [nothingToPick, setNothingToPick] = useState(false);
  const [removed, setRemoved] = useState<Place | null>(null); // last place taken off the map, for Undo
  // Last place unmarked as been here, with what that cleared, for Undo.
  const [unvisited, setUnvisited] = useState<{ id: number; name: string; visited_date: string | null; rating: number | null } | null>(null);
  const lastPick = useRef<number | null>(null);
  const cluster = useRef<LeafletClusterGroup>(null);
  const header = useRef<HTMLElement>(null);
  const [crawl, setCrawl] = useState<Crawl | null>(null); // this trip's food crawl
  const [crawlBusy, setCrawlBusy] = useState(false);
  const [fromCrawl, setFromCrawl] = useState(false); // the open place was opened from the crawl
  const [crawlFit, setCrawlFit] = useState(0); // bumped to show the whole crawl again
  const [importInto, setImportInto] = useState<Trip>(trip); // the trip the import view imports into

  useEffect(() => {
    api
      .places(trip.id)
      .then((loaded) => {
        setPlaces(loaded);
        // A new, empty trip: raise the sheet so its "Import a Muse file / Add a place" shows.
        if (loaded.length === 0) setSnap("half");
      })
      .catch((e) => setError(String(e)));
    api.crawl(trip.id).then(setCrawl).catch(() => undefined);
    api.tags().then(setAllTags).catch(() => setAllTags([]));
  }, []);

  useEffect(() => {
    const el = header.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setTopBar(el.getBoundingClientRect().height));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Counts changes made on this screen, so a refresh that was already on its way can't undo one.
  const edits = useRef(0);

  // Live sync: shared data changed (the other phone, a Muse upload, or a change made here). Filters,
  // the map view, the open place and a half-typed note stay as they are; only changed places are
  // swapped in.
  function refresh() {
    const before = edits.current;
    Promise.all([api.places(trip.id), api.crawl(trip.id)])
      .then(([fresh, freshCrawl]) => {
        if (edits.current !== before) {
          // A change made here landed meanwhile, so this list may be older than what's shown. Try
          // again shortly instead of showing it: the version poller has already moved past this change.
          window.setTimeout(refresh, 1000);
          return;
        }
        setPlaces((prev) => mergePlaces(prev, fresh));
        setCrawl((prev) => (JSON.stringify(prev) === JSON.stringify(freshCrawl) ? prev : freshCrawl));
        setError((e) => (e && unreachable(e) ? null : e)); // back online; a refusal stays until read
      })
      .catch(() => undefined); // offline or asleep: keep showing what's there
  }
  useOnDataChanged(refresh);

  // Import order, kept as the default list order and as the tiebreak for other sorts. Not shown.
  const numbered = useMemo(() => (places ?? []).map((place, i) => ({ place, number: i + 1 })), [places]);
  const cities = useMemo(() => countBy(places ?? [], (p) => (p.city ? [p.city] : [])), [places]);
  const tags = useMemo(
    () => countBy(places ?? [], (p) => p.tags).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])),
    [places],
  );
  const q = query.trim().toLowerCase();
  const shown = useMemo(
    () =>
      numbered.filter(
        ({ place }) =>
          (!city || place.city === city) &&
          (!tag || place.tags.includes(tag)) &&
          matchesStatus(place, status) &&
          matchesAccuracy(place, accuracy) &&
          matchesQuery(place, q),
      ),
    [numbered, city, tag, status, accuracy, q],
  );
  const crawlStops = useMemo(() => {
    const byId = new Map((places ?? []).map((p) => [p.id, p]));
    return (crawl?.place_ids ?? []).map((id) => byId.get(id)).filter((p): p is Place => !!p);
  }, [crawl, places]);
  // With the crawl open (or a place opened from it), the map shows its stops and nothing else.
  const crawlOnMap = crawlStops.length > 0 && (mode === "crawl" || (mode === "place" && fromCrawl));
  const onMap = useMemo(
    () => (crawlOnMap ? crawlStops.map((place, i) => ({ place, number: i + 1 })) : shown),
    [crawlOnMap, crawlStops, shown],
  );
  // Each marker keeps the same position array while its place hasn't moved. react-leaflet compares
  // positions by reference, and a "moved" marker is taken out of its cluster and put back. Any change
  // to the places list (a refresh, a been-here tick) would otherwise do that to every marker.
  const positions = useRef(new Map<number, Pin["position"]>()).current;
  const pins = useMemo(
    () =>
      spreadOverlaps(onMap).map((pin) => {
        const prev = positions.get(pin.place.id);
        if (prev && prev[0] === pin.position[0] && prev[1] === pin.position[1]) return { ...pin, position: prev };
        positions.set(pin.place.id, pin.position);
        return pin;
      }),
    [onMap, positions],
  );
  const listed = useMemo(() => sortBy(shown, sort), [shown, sort]);
  const selected = places?.find((p) => p.id === selectedId) ?? null;
  const filterCount = Number(status !== "all") + Number(accuracy !== "any") + Number(city !== "") + Number(sort !== "number");
  const narrowed = shown.length !== (places?.length ?? 0);
  const newCount = useMemo(() => (places ?? []).filter((p) => p.is_new).length, [places]);
  // The filters that are on, named, each with a way to turn it off. Search and food type already
  // show in the top bar and the food row.
  const activeFilters: [string, () => void][] = [];
  if (status !== "all") activeFilters.push([STATUS_LABELS[status], () => setStatus("all")]);
  if (accuracy !== "any") activeFilters.push([ACCURACY_LABELS[accuracy], () => setAccuracy("any")]);
  if (city) activeFilters.push([city, () => setCity("")]);
  if (sort !== "number") activeFilters.push([SORTS.find(([k]) => k === sort)?.[1] ?? sort, () => setSort("number")]);

  // What the map fits: the pins shown, or while the crawl is open its stops, again whenever the sheet
  // comes to rest at another height. A place opened from the crawl keeps the last key, so the flight
  // to its pin isn't undone.
  // It uses the height the sheet is heading for: Leaflet ignores a second fit while the first is still
  // animating, so fitting to the old height first would leave stops behind the sheet.
  const heights = snapHeights(window.innerHeight, topBar);
  const fitBottom = crawlOnMap ? Math.min(heights[snap], heights.half) : sheetHeight;
  const crawlKey = useRef("");
  if (crawlOnMap && mode === "crawl") {
    crawlKey.current = `crawl|${crawlFit}|${Math.round(fitBottom)}|${crawlStops.map((p) => p.id).sort((a, b) => a - b).join()}`;
  }

  // A place that vanished (removed here or on the other phone) closes its view.
  useEffect(() => {
    if (mode === "place" && places && !selected) {
      setMode("list");
      setSelectedId(null);
    }
  }, [mode, places, selected]);

  function replace(updated: Place) {
    setPlaces((prev) => prev?.map((p) => (p.id === updated.id ? updated : p)) ?? null);
  }

  async function update(placeId: number, change: VisitUpdate) {
    edits.current++;
    // Unmarking "been here" clears the date and rating on the server; keep them for Undo.
    const before = places?.find((p) => p.id === placeId);
    try {
      replace(await api.updateVisit(placeId, change));
      if (change.visited === false && before?.visited) {
        setUnvisited({ id: before.id, name: before.name, visited_date: before.visited_date, rating: before.rating });
      } else if (change.visited === true) {
        setUnvisited((u) => (u?.id === placeId ? null : u));
      }
      onChanged();
    } catch (e) {
      setError(String(e));
    }
  }

  async function setTags(placeId: number, tags: string[] | null) {
    edits.current++;
    try {
      replace(await api.setTags(placeId, tags));
    } catch (e) {
      setError(String(e));
    }
  }

  /** Run one change to the food crawl. If it's refused (a full crawl, or the other phone changed it
   * first), say why and show the crawl as it is now. */
  async function changeCrawl(change: Promise<Crawl>) {
    edits.current++;
    setCrawlBusy(true);
    try {
      setCrawl(await change);
    } catch (e) {
      setError(e instanceof ApiError && typeof e.detail === "string" && e.status < 500 ? e.detail : String(e));
      api.crawl(trip.id).then(setCrawl).catch(() => undefined);
    } finally {
      setCrawlBusy(false);
    }
  }

  function openCrawl() {
    setMode("crawl");
    setSelectedId(null);
    setPick(null);
    setCrawlFit((n) => n + 1);
    setSnap("half");
  }

  /** Take a place off the map, e.g. after unsaving its reel. Hidden, not deleted: Undo brings it back. */
  async function remove(place: Place) {
    const ok = window.confirm(
      `Remove "${place.name}" from the map?

Later Muse imports won't add it back. Its log and tags are kept, and you can undo right after.`,
    );
    if (!ok) return;
    edits.current++;
    try {
      await api.setRemoved(place.id, true);
      setPlaces((prev) => prev?.filter((p) => p.id !== place.id) ?? null);
      if (selectedId === place.id) {
        setSelectedId(null);
        setMode("list");
      }
      setRemoved(place);
      onChanged();
    } catch (e) {
      setError(String(e));
    }
  }

  async function undoRemove() {
    if (!removed) return;
    edits.current++;
    try {
      const back = await api.setRemoved(removed.id, false);
      setPlaces((prev) => (prev ? [...prev, back].sort((a, b) => a.id - b.id) : prev));
      setRemoved(null);
      onChanged();
    } catch (e) {
      setError(String(e));
    }
  }

  /** Open a place: the sheet shows it, and the map flies to it above the sheet. */
  function focus(placeId: number, picked: { fallback: boolean } | null = null) {
    setSelectedId(placeId);
    setFromCrawl(crawlOnMap);
    setMode("place");
    const nextSnap: Snap = snap === "full" ? "half" : snap === "peek" ? "half" : snap;
    setSnap(nextSnap);
    setPick(picked ? { id: placeId, ...picked } : null);
    const pin = pins.find((p) => p.place.id === placeId);
    if (pin) {
      const bottom = snapHeights(window.innerHeight, topBar)[nextSnap];
      setFlyTarget({ pin, nonce: Date.now(), top: topBar + CHIP_ROW, bottom });
    }
  }

  function backToList() {
    // Back from a place opened from the crawl goes to the crawl, showing all of it again.
    if (mode === "place" && fromCrawl && crawlStops.length > 0) setCrawlFit((n) => n + 1);
    setMode(mode === "place" && fromCrawl ? "crawl" : "list");
    setSelectedId(null);
    setPick(null);
  }

  function clearFilters() {
    setQuery("");
    setCity("");
    setTag("");
    setStatus("all");
    setAccuracy("any");
    setSort("number");
  }

  // Fly to a place named in the URL (#/place/12) once places and pins are ready.
  useEffect(() => {
    if (focusId === null || !places) return;
    if (pins.some((p) => p.place.id === focusId)) {
      focus(focusId);
    } else if (crawlOnMap) {
      setMode("list"); // the map shows only the crawl; with every pin back, this runs again
      return;
    } else {
      // filtered out (or gone): clear filters so it can be shown
      clearFilters();
      if (!places.some((p) => p.id === focusId)) onFocused?.();
      return;
    }
    onFocused?.();
  }, [focusId, places, pins]); // eslint-disable-line react-hooks/exhaustive-deps

  // Esc closes the place view or the filters.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && mode !== "list") backToList();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mode, fromCrawl]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Random place from what's shown (search + filters), preferring ones you haven't been to;
   * never the same place twice in a row. */
  function pickForMe() {
    const toTry = shown.filter(({ place }) => !place.visited);
    const fallback = toTry.length === 0;
    const pool = (fallback ? shown : toTry).filter(({ place }) => place.id !== lastPick.current || shown.length === 1);
    if (pool.length === 0) {
      setNothingToPick(true);
      return;
    }
    const { place } = pool[Math.floor(Math.random() * pool.length)];
    lastPick.current = place.id;
    setNothingToPick(false);
    focus(place.id, { fallback });
  }

  const countLabel = places === null ? "" : narrowed ? `${shown.length} of ${places.length}` : `${places.length} places`;
  const openTrips = () => {
    setMode("trips");
    setSnap(snap === "full" ? "full" : "half");
  };

  let sheetHeader: React.ReactNode;
  let sheetBody: React.ReactNode;
  if (mode === "place" && selected) {
    sheetHeader = (
      <div className="sheet-bar place-bar">
        <button type="button" className="icon-btn back-icon" onClick={backToList} aria-label={fromCrawl ? "Back to the crawl" : "Back to places"}>
          <ChevronLeftIcon size={22} />
        </button>
        <h2 className="sheet-title place-title">{selected.name}</h2>
        <FavoriteButton place={selected} onUpdate={(u) => update(selected.id, u)} />
      </div>
    );
    sheetBody = (
      <PlaceView
        key={selected.id}
        place={selected}
        allTags={allTags}
        picked={pick && pick.id === selected.id ? { fallback: pick.fallback } : null}
        onPickAgain={pickForMe}
        onUpdate={(u) => update(selected.id, u)}
        onTags={(t) => setTags(selected.id, t)}
        onRemove={() => remove(selected)}
        inCrawl={!!crawl?.place_ids.includes(selected.id)}
        onCrawl={() =>
          changeCrawl(
            crawl?.place_ids.includes(selected.id)
              ? api.removeFromCrawl(trip.id, selected.id)
              : api.addToCrawl(trip.id, selected.id),
          )
        }
      />
    );
  } else if (mode === "crawl") {
    sheetHeader = (
      <div className="sheet-bar place-bar">
        <button type="button" className="icon-btn back-icon" onClick={backToList} aria-label="Back to places">
          <ChevronLeftIcon size={22} />
        </button>
        <h2 className="sheet-title place-title">Food crawl</h2>
        {crawlStops.length > 0 && (
          <button
            type="button"
            className="link-btn"
            disabled={crawlBusy}
            onClick={() => {
              if (window.confirm("Clear the crawl? The places stay on the map.")) {
                changeCrawl(api.clearCrawl(trip.id));
              }
            }}
          >
            Clear
          </button>
        )}
      </div>
    );
    sheetBody = crawl && (
      <CrawlView
        crawl={crawl}
        stops={crawlStops}
        busy={crawlBusy}
        onOpen={focus}
        onOrder={(place_ids) => changeCrawl(api.changeCrawl(trip.id, { place_ids }))}
        onShortest={() => changeCrawl(api.shortestCrawl(trip.id))}
        onMode={(m) => changeCrawl(api.changeCrawl(trip.id, { mode: m }))}
        onRemove={(id) => changeCrawl(api.removeFromCrawl(trip.id, id))}
      />
    );
  } else if (mode === "trips") {
    sheetHeader = (
      <div className="sheet-bar">
        <h2 className="sheet-title">Trips</h2>
        <span className="sheet-bar-actions">
          <button type="button" className="link-btn" onClick={() => setMode("new-trip")}>
            <PlusIcon size={16} /> New trip
          </button>
          <button type="button" className="link-btn" onClick={() => setMode("list")}>
            Done
          </button>
        </span>
      </div>
    );
    sheetBody = (
      <TripsList
        trips={trips}
        currentId={trip.id}
        onSwitch={(t) => (t.id === trip.id ? setMode("list") : onSwitchTrip(t))}
        onImport={(t) => {
          setImportInto(t);
          setMode("import");
        }}
        onChanged={onTripsChanged}
      />
    );
  } else if (mode === "new-trip") {
    sheetHeader = (
      <div className="sheet-bar">
        <button type="button" className="back-btn" onClick={() => setMode("trips")}>
          <ChevronLeftIcon size={20} />
          Trips
        </button>
        <h2 className="sheet-title">New trip</h2>
      </div>
    );
    sheetBody = (
      <NewTripForm
        onCreated={(t) => {
          onTripsChanged();
          onSwitchTrip(t);
        }}
      />
    );
  } else if (mode === "import") {
    sheetHeader = (
      <div className="sheet-bar">
        <button type="button" className="back-btn" onClick={() => setMode(importInto.id === trip.id ? "list" : "trips")}>
          <ChevronLeftIcon size={20} />
          {importInto.id === trip.id ? "Places" : "Trips"}
        </button>
        <h2 className="sheet-title">Import</h2>
      </div>
    );
    sheetBody = (
      <ImportForm
        trip={importInto}
        onImported={() => {
          onTripsChanged();
          if (importInto.id === trip.id) refresh();
        }}
      />
    );
  } else if (mode === "filters") {
    sheetHeader = (
      <div className="sheet-bar">
        <h2 className="sheet-title">Filters</h2>
        <button type="button" className="link-btn" onClick={() => setMode("list")}>
          Done
        </button>
      </div>
    );
    sheetBody = (
      <div className="filters-view">
        <Segmented<Status>
          label="Show"
          value={status}
          onChange={setStatus}
          options={[
            ["all", "Everything"],
            ["todo", "To try"],
            ...(newCount > 0 || status === "new" ? [["new", "New", newCount] as [Status, string, number]] : []),
            ["visited", "Been here", stats?.visited],
            ["favorites", "Want to go", stats?.favorites],
            ["both", "Both want to go"],
          ]}
        />
        <Segmented<Accuracy>
          label="Pins"
          value={accuracy}
          onChange={setAccuracy}
          options={[
            ["any", "Any"],
            ["exact", "Exact address"],
            ["approx", "Approximate"],
          ]}
        />
        <label className="filter-group">
          <span className="legend-like">City</span>
          <select value={city} onChange={(e) => setCity(e.target.value)}>
            <option value="">All cities</option>
            {cities.map(([name, n]) => (
              <option key={name} value={name}>
                {name} ({n})
              </option>
            ))}
          </select>
        </label>
        <label className="filter-group">
          <span className="legend-like">Sort the list</span>
          <select value={sort} onChange={(e) => setSort(e.target.value as SortKey)}>
            {SORTS.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <PinLegend />
        <div className="filters-actions">
          <button type="button" className="link-btn" onClick={clearFilters} disabled={filterCount === 0 && !q && !tag}>
            Clear all
          </button>
          <button
            type="button"
            className="primary"
            onClick={() => {
              setMode("list");
              setSnap("half");
            }}
          >
            Show {shown.length} {shown.length === 1 ? "place" : "places"}
          </button>
        </div>
      </div>
    );
  } else {
    sheetHeader = (
      <div className="sheet-bar">
        <div className="sheet-count">
          <button type="button" className="trip-switch" onClick={openTrips} aria-label={`${trip.name}: switch trips`}>
            <h2 className="sheet-title">{trip.name}</h2>
            <ChevronDownIcon size={18} />
          </button>
          <span className="sheet-sub">{countLabel}</span>
          {narrowed && (
            <button type="button" className="link-btn" onClick={clearFilters}>
              Clear filters
            </button>
          )}
        </div>
        <button type="button" className="pick-btn" onClick={pickForMe} title="A random place from what's shown, preferring ones you haven't tried">
          <DiceIcon size={18} />
          Pick for me
        </button>
      </div>
    );
    sheetBody = (
      <>
        {demo && <p className="demo-note">Demo with made-up places. Changes reset later.</p>}
        {activeFilters.length > 0 && (
          <div className="active-filters" role="group" aria-label="Filters on">
            {activeFilters.map(([label, clear]) => (
              <button key={label} type="button" className="chip on removable" onClick={clear} aria-label={`Turn off ${label}`}>
                {label}
                <CloseIcon size={14} />
              </button>
            ))}
          </div>
        )}
        {places && places.length === 0 && (
          <div className="empty">
            <p>Nothing in {trip.name} yet. Import the Muse file for its collection, or add places by hand.</p>
            <div className="empty-actions">
              <button
                type="button"
                className="primary"
                onClick={() => {
                  setImportInto(trip);
                  setMode("import");
                  setSnap("half");
                }}
              >
                Import a Muse file
              </button>
              <a className="btn" href="#/add">
                Add a place
              </a>
            </div>
          </div>
        )}
        {places && places.length > 0 && shown.length === 0 && (
          <div className="empty">
            <p>No places match.</p>
            <button type="button" onClick={clearFilters}>
              Clear search and filters
            </button>
          </div>
        )}
        <ul className="place-list">
          {listed.map(({ place }) => {
            const caption = dishLine(place.reels[0]?.dish ?? null, { name: place.name, city: place.city });
            const meta = [place.city, place.tags[0], place.is_approximate ? "approximate pin" : null].filter(Boolean).join(" · ");
            return (
              <li key={place.id} className={`place-row${place.id === selectedId ? " selected" : ""}`}>
                <button type="button" className="row-main" onClick={() => focus(place.id)}>
                  <span className={`place-icon ${pinClasses(place)}`} aria-hidden="true">
                    {placeIcon(place)}
                  </span>
                  <span className="row-text">
                    <span className="row-name">
                      <span className="row-name-text">{place.name}</span>
                      {place.is_new && <NewTag />}
                      {place.favorite && <BookmarkIcon size={15} filled className="row-fav" />}
                    </span>
                    {caption && <span className="row-dish">{caption}</span>}
                    <span className="row-meta">
                      {meta}
                      {place.visited && place.rating ? (
                        <>
                          {meta ? " · " : ""}
                          <Rating value={place.rating} />
                        </>
                      ) : null}
                    </span>
                  </span>
                </button>
                <button
                  type="button"
                  className={`been-toggle${place.visited ? " on" : ""}`}
                  aria-pressed={place.visited}
                  aria-label={place.visited ? `Been to ${place.name}` : `Mark ${place.name} as been here`}
                  title={place.visited ? "Been here" : "Mark been here"}
                  onClick={() => update(place.id, { visited: !place.visited })}
                >
                  <span className="tick">
                    <CheckIcon size={18} />
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </>
    );
  }

  // The way into the crawl once it has a stop, over the map's bottom left corner.
  const crawlBar = crawlStops.length > 0 && !crawlOnMap && (mode === "list" || mode === "place") && snap !== "full";
  const toastBottom = sheetHeight + (crawlBar ? 88 : 12);

  return (
    <div className="map-screen" style={{ "--sheet-h": `${sheetHeight}px` } as React.CSSProperties}>
      <header className="map-bar" ref={header}>
        <div className="search">
          <SearchIcon size={18} />
          <input
            type="search"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              if (crawlOnMap) {
                // Searching is about every place again, not the crawl's.
                setMode("list");
                setSelectedId(null);
              }
            }}
            placeholder="Search places or dishes"
            aria-label="Search places"
          />
        </div>
        <button
          type="button"
          className={`icon-btn filter-btn${filterCount ? " on" : ""}`}
          aria-label={filterCount ? `Filters (${filterCount} on)` : "Filters"}
          aria-expanded={mode === "filters"}
          onClick={() => {
            if (mode === "filters") setMode("list");
            else {
              setMode("filters");
              setSnap("half");
            }
          }}
        >
          <FilterIcon size={20} />
          {filterCount > 0 && <span className="badge">{filterCount}</span>}
        </button>
        {account}
      </header>

      {!crawlOnMap && (
      <div className="food-row" style={{ top: topBar }} role="group" aria-label="Food type">
        <button type="button" className={`chip${tag === "" ? " on" : ""}`} aria-pressed={tag === ""} onClick={() => setTag("")}>
          All food
        </button>
        {tags.map(([name, n]) => (
          <button
            key={name}
            type="button"
            className={`chip${tag === name ? " on" : ""}`}
            aria-pressed={tag === name}
            onClick={() => setTag(tag === name ? "" : name)}
          >
            {name}
            <span className="chip-count">{n}</span>
          </button>
        ))}
      </div>
      )}

      <div className="map-fill">
        {/* maxZoom is required by the cluster plugin; the vector basemap doesn't set one like tile layers do */}
        <MapContainer center={tripCenter(trip)} zoom={10} minZoom={3} maxZoom={18} zoomControl={false} attributionControl={false}>
          {/* Bottom left, riding just above the sheet; the add button owns the bottom right. */}
          <AttributionControl position="bottomleft" />
          <MinimalBasemap />
          <FitToPins
            pins={pins}
            // Refit when the filters change, and when the trip goes from empty to having places (an
            // import). While it's empty the view is the trip's area, refit as the sheet moves.
            fitKey={
              crawlOnMap
                ? crawlKey.current
                : `${city}|${tag}|${status}|${accuracy}|${pins.length ? "pins" : `empty-${Math.round(sheetHeight)}`}`
            }
            top={topBar + CHIP_ROW}
            bottom={fitBottom}
            area={tripBounds(trip)}
            ready={places !== null}
          />
          <FlyToSelected target={flyTarget} markers={markers} cluster={cluster} />
          <MapTap
            onTap={() => {
              if (mode === "place") {
                backToList();
                setSnap("peek");
              }
            }}
          />
          <MarkerClusterGroup
            ref={cluster}
            iconCreateFunction={clusterIcon}
            maxClusterRadius={45}
            disableClusteringAtZoom={NO_CLUSTER_ZOOM}
            showCoverageOnHover={false}
            // Off: after a pan the plugin drops markers it thinks are off-screen. Only useful for
            // thousands of markers.
            removeOutsideVisibleBounds={false}
            spiderfyOnMaxZoom
            chunkedLoading
          >
            {(crawlOnMap ? [] : pins).map((pin) => (
              <Marker
                key={pin.place.id}
                position={pin.position}
                icon={pinIcon(pin.place, pin.place.id === selectedId)}
                zIndexOffset={pin.place.id === selectedId ? 1000 : 0}
                title={pin.place.name}
                eventHandlers={{ click: () => focus(pin.place.id) }}
                ref={(m) => {
                  if (m) markers.set(pin.place.id, m);
                  else markers.delete(pin.place.id);
                }}
              />
            ))}
          </MarkerClusterGroup>
          {/* The crawl: numbered stops joined in order, never clustered. */}
          {crawlOnMap && (
            <Polyline
              positions={crawlStops.map((p) => pins.find((pin) => pin.place.id === p.id)?.position ?? [p.lat, p.lng])}
              pathOptions={{ color: "#f2f2f2", weight: 3, opacity: 0.55 }}
              interactive={false}
            />
          )}
          {crawlOnMap &&
            pins.map((pin) => {
              const stop = crawlStops.findIndex((p) => p.id === pin.place.id) + 1;
              return (
                <Marker
                  key={`stop-${pin.place.id}`}
                  position={pin.position}
                  icon={pinIcon(pin.place, pin.place.id === selectedId, stop)}
                  zIndexOffset={pin.place.id === selectedId ? 1000 : 0}
                  title={`${stop}. ${pin.place.name}`}
                  eventHandlers={{ click: () => focus(pin.place.id) }}
                  ref={(m) => {
                    if (m) markers.set(pin.place.id, m);
                    else markers.delete(pin.place.id);
                  }}
                />
              );
            })}
        </MapContainer>
      </div>

      {snap !== "full" && (
        <a
          className="fab"
          href="#/add"
          aria-label="Add a place"
          title="Add a place"
          style={{ bottom: `calc(${sheetHeight + 16}px + env(safe-area-inset-bottom))` }}
        >
          <PlusIcon size={24} />
        </a>
      )}

      {crawlBar && (
        <button
          type="button"
          className="crawl-bar"
          onClick={openCrawl}
          style={{ bottom: `calc(${sheetHeight + 32}px + env(safe-area-inset-bottom))` }}
        >
          <RouteIcon size={18} />
          Crawl · {crawlStops.length} {crawlStops.length === 1 ? "stop" : "stops"}
        </button>
      )}

      <div className="toasts" style={{ bottom: `calc(${toastBottom}px + env(safe-area-inset-bottom))` }}>
        {nothingToPick && (
          <div className="toast" role="status">
            <span>Nothing to pick: no places match the search and filters.</span>
            <button type="button" className="link-btn" onClick={() => setNothingToPick(false)}>
              OK
            </button>
          </div>
        )}
        {unvisited && (
          <div className="toast" role="status">
            <span>
              Unmarked <b>{unvisited.name}</b>
            </span>
            <button
              type="button"
              className="link-btn"
              onClick={() => {
                const u = unvisited;
                setUnvisited(null);
                update(u.id, { visited: true, visited_date: u.visited_date, rating: u.rating });
              }}
            >
              Undo
            </button>
            <button type="button" className="link-btn quiet" onClick={() => setUnvisited(null)}>
              Dismiss
            </button>
          </div>
        )}
        {removed && (
          <div className="toast" role="status">
            <span>
              Removed <b>{removed.name}</b>
            </span>
            <button type="button" className="link-btn" onClick={undoRemove}>
              Undo
            </button>
            <button type="button" className="link-btn quiet" onClick={() => setRemoved(null)}>
              Dismiss
            </button>
          </div>
        )}
        {error && (
          <div className="toast error" role="alert">
            <span>
              {unreachable(error)
                ? "Can't reach the server. Check your connection and try again."
                : error}
            </span>
            <button type="button" className="link-btn" onClick={() => setError(null)}>
              Dismiss
            </button>
          </div>
        )}
      </div>

      <BottomSheet
        snap={snap}
        onSnap={setSnap}
        topSpace={topBar}
        onHeight={setSheetHeight}
        header={sheetHeader}
        label={mode === "place" && selected ? selected.name : mode === "list" ? `${trip.name}: places` : mode === "crawl" ? "Food crawl" : mode}
        view={mode === "place" ? `place-${selectedId}` : mode}
      >
        {sheetBody}
      </BottomSheet>
    </div>
  );
}

function countBy(places: Place[], keys: (p: Place) => string[]): [string, number][] {
  const counts = new Map<string, number>();
  for (const p of places) for (const k of keys(p)) counts.set(k, (counts.get(k) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0]));
}
