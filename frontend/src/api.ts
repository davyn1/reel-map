// Types mirror backend/app/schemas.py.

export interface ReelBrief {
  id: number;
  post_url: string;
  posted_by: string | null;
  dish: string | null;
  status: string;
  added_by: string | null; // display name, for places added by hand in the app
}

export interface FriendVisit {
  username: string;
  display_name: string;
  visited: boolean;
  rating: number | null;
  notes: string | null;
  favorite: boolean;
}

export interface ImportRun {
  at: string; // ISO time, UTC
  source: "upload" | "cli";
  filename: string | null;
  ok: boolean;
  error: string | null;
  imported: number;
  pinned: number;
  approximate: number;
  needs_review: number;
  skipped: number;
  merged: number;
}

export interface Me {
  username: string;
  display_name: string;
}

/** The public demo's login (GET /api/demo); that call fails on the real app. */
export interface DemoInfo {
  username: string;
  password: string;
  source_url: string;
}

/** A map: the Bay Area (home) or a trip elsewhere. Its area is a lat/lng box. */
export interface Trip {
  id: number;
  slug: string; // Muse's upload address for it: /api/import?trip=<slug>
  name: string;
  is_home: boolean;
  south: number;
  west: number;
  north: number;
  east: number;
  places: number; // on the map
}

export interface NewTrip {
  name: string;
  south: number;
  west: number;
  north: number;
  east: number;
}

/** What POST /api/import reports back. */
export interface ImportResult {
  saved_as: string;
  trip: string;
  imported: number;
  pinned: number;
  approximate: number;
  needs_review: number;
  skipped: number;
  merged: number;
}

/** A place added by hand (POST /api/places). */
export interface CreatePlace {
  trip_id?: number;
  name: string;
  lat: number;
  lng: number;
  address?: string | null;
  link?: string | null;
  is_approximate?: boolean;
  tags?: string[] | null;
  favorite?: boolean;
  visited?: boolean;
  notes?: string | null;
  force?: boolean;
}

/** An HTTP error with the server's `detail` kept as-is (string or object, e.g. 409 duplicate info). */
export class ApiError extends Error {
  constructor(
    public status: number,
    public detail: unknown,
  ) {
    super(`${status}: ${typeof detail === "string" ? detail : JSON.stringify(detail)}`);
  }
}

/** Fired when the server says the login has expired or is missing; App shows the login screen. */
export const AUTH_REQUIRED_EVENT = "auth-required";

export interface Place {
  id: number;
  trip_id: number;
  name: string;
  lat: number;
  lng: number;
  address: string | null;
  city: string | null;
  is_approximate: boolean;
  google_maps_url: string;
  tags: string[];
  tags_edited: boolean; // picked by hand rather than worked out from captions
  visited: boolean;
  visited_date: string | null; // YYYY-MM-DD
  rating: number | null; // 1-5
  notes: string | null;
  favorite: boolean;
  is_new: boolean; // put on the map in the last week, not by you
  others: FriendVisit[]; // the other person's log for this place (friend mode)
  reels: ReelBrief[];
}

export type CrawlMode = "walking" | "driving";

/** A trip's food crawl: its stops in order and the route as Google Maps links. Shared by everyone. */
export interface Crawl {
  place_ids: number[];
  mode: CrawlMode;
  legs: number[]; // straight-line metres from each stop to the next
  max_stops: number;
  url: string | null; // the whole route; null with fewer than two stops
  parts: { first: number; last: number; url: string }[]; // the same route, 5 stops at a time
}

export interface Stats {
  needs_review: number;
  visited: number;
  favorites: number;
}

/** Partial visit-log update: only the fields given change; null clears rating/notes/date. */
export interface VisitUpdate {
  visited?: boolean;
  visited_date?: string | null;
  rating?: number | null;
  notes?: string | null;
  favorite?: boolean;
}

export interface PlaceBrief {
  id: number;
  name: string;
  address: string | null;
  is_approximate: boolean;
}

export interface ReviewReel {
  id: number;
  post_url: string;
  posted_by: string | null;
  venue_raw: string | null;
  address_raw: string | null;
  city_raw: string | null;
  lat_raw: number | null;
  lng_raw: number | null;
  dish: string | null;
  muse_confidence: string | null;
  muse_note: string | null;
  status: string;
  flags: string[];
  review_reason: string | null;
  place: PlaceBrief | null;
  extra_places: PlaceBrief[];
  trip: { id: number; name: string; is_home: boolean }; // the trip it was imported into
}

export interface NewPlace {
  name: string;
  lat: number;
  lng: number;
  address?: string | null;
  is_approximate?: boolean;
}

export type AttachBody = ({ place_id: number } | { new_place: NewPlace }) & { mode?: "replace" | "add" };

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: { "Content-Type": "application/json", ...init?.headers },
  });
  if (res.status === 401 && !path.startsWith("/api/auth/")) {
    window.dispatchEvent(new Event(AUTH_REQUIRED_EVENT));
  }
  if (!res.ok) {
    let detail: unknown = res.statusText;
    try {
      detail = (await res.json()).detail ?? detail;
    } catch {
      // not JSON; keep statusText
    }
    throw new ApiError(res.status, detail);
  }
  if (res.status === 204) return undefined as T;
  return res.json();
}

export const api = {
  me: () => request<Me>("/api/auth/me"),
  login: (username: string, password: string) =>
    request<Me>("/api/auth/login", { method: "POST", body: JSON.stringify({ username, password }) }),
  logout: () => request<void>("/api/auth/logout", { method: "POST" }),
  demoInfo: () => request<DemoInfo>("/api/demo"),
  /** passcode: the server has a single account, so the login screen asks only for its password. */
  authMode: () => request<{ passcode: boolean }>("/api/auth/mode"),
  /** Places on the map in one trip (default the Bay Area), or in every trip ("all"). */
  places: (trip?: number | "all") => request<Place[]>(trip === undefined ? "/api/places" : `/api/places?trip=${trip}`),
  createPlace: (body: CreatePlace) => request<Place>("/api/places", { method: "POST", body: JSON.stringify(body) }),
  updateVisit: (placeId: number, update: VisitUpdate) =>
    request<Place>(`/api/places/${placeId}/visit`, {
      method: "POST",
      body: JSON.stringify(update),
    }),
  /** Reels to sort out (every trip), and your visited / want-to-go counts in one trip. */
  stats: (trip?: number) => request<Stats>(trip === undefined ? "/api/stats" : `/api/stats?trip=${trip}`),
  trips: () => request<Trip[]>("/api/trips"),
  createTrip: (body: NewTrip) => request<Trip>("/api/trips", { method: "POST", body: JSON.stringify(body) }),
  renameTrip: (id: number, name: string) =>
    request<Trip>(`/api/trips/${id}`, { method: "PATCH", body: JSON.stringify({ name }) }),
  /** Only an empty trip can be deleted (409 otherwise); never the Bay Area. */
  deleteTrip: (id: number) => request<void>(`/api/trips/${id}`, { method: "DELETE" }),
  crawl: (tripId: number) => request<Crawl>(`/api/trips/${tripId}/crawl`),
  addToCrawl: (tripId: number, placeId: number) =>
    request<Crawl>(`/api/trips/${tripId}/crawl/stops`, { method: "POST", body: JSON.stringify({ place_id: placeId }) }),
  removeFromCrawl: (tripId: number, placeId: number) =>
    request<Crawl>(`/api/trips/${tripId}/crawl/stops/${placeId}`, { method: "DELETE" }),
  /** place_ids: the same stops in a new order (409 if they changed on the other phone). */
  changeCrawl: (tripId: number, change: { place_ids?: number[]; mode?: CrawlMode }) =>
    request<Crawl>(`/api/trips/${tripId}/crawl`, { method: "PATCH", body: JSON.stringify(change) }),
  shortestCrawl: (tripId: number) => request<Crawl>(`/api/trips/${tripId}/crawl/shortest`, { method: "POST" }),
  clearCrawl: (tripId: number) => request<Crawl>(`/api/trips/${tripId}/crawl`, { method: "DELETE" }),
  /** Import a Muse export (its JSON text, as-is) into a trip. */
  importExport: (tripSlug: string, json: string) =>
    request<ImportResult>(`/api/import?trip=${encodeURIComponent(tripSlug)}`, { method: "POST", body: json }),
  version: () => request<{ version: number; build: string | null }>("/api/version"),
  recentImports: (limit = 1) => request<ImportRun[]>(`/api/imports?limit=${limit}`),
  tags: () => request<string[]>("/api/tags"),
  /** Take a place off the map (true) or bring it back (false). Nothing is deleted. */
  setRemoved: (placeId: number, removed: boolean) =>
    request<Place>(`/api/places/${placeId}/removed`, { method: "PUT", body: JSON.stringify({ removed }) }),
  /** Pick a place's tags by hand, or pass null to go back to the automatic ones. */
  setTags: (placeId: number, tags: string[] | null) =>
    request<Place>(`/api/places/${placeId}/tags`, { method: "PUT", body: JSON.stringify({ tags }) }),
  flags: () => request<Record<string, string>>("/api/flags"),
  reviewQueue: () => request<ReviewReel[]>("/api/reels/review"),
  attachPlace: (reelId: number, body: AttachBody) =>
    request<ReviewReel>(`/api/reels/${reelId}/place`, { method: "POST", body: JSON.stringify(body) }),
  resolve: (reelId: number) => request<ReviewReel>(`/api/reels/${reelId}/resolve`, { method: "POST" }),
  reject: (reelId: number) => request<ReviewReel>(`/api/reels/${reelId}/reject`, { method: "POST" }),
};
