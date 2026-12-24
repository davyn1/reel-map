import type { Crawl, CrawlMode, Place } from "../api";
import { dishLine } from "../captions";
import { ChevronDownIcon, CloseIcon, DirectionsIcon } from "./Icons";

/** Straight-line distance, in miles: "0.4 mi". */
export function miles(meters: number): string {
  const mi = meters / 1609.34;
  if (mi < 0.1) return "under 0.1 mi";
  return `${mi < 10 ? mi.toFixed(1) : Math.round(mi)} mi`;
}

// A link opened in a phone's browser carries only 3 stops between start and end; Google drops the
// rest. So phones get the route in parts.
const onPhone = () => window.matchMedia("(pointer: coarse)").matches;

/** The food crawl in the sheet: its stops in order, and the way into Google Maps. */
export function CrawlView({
  crawl,
  stops,
  busy,
  onOpen,
  onOrder,
  onShortest,
  onMode,
  onRemove,
}: {
  crawl: Crawl;
  stops: Place[];
  busy: boolean; // a change is being saved: another one now would be built on an old order
  onOpen: (id: number) => void;
  onOrder: (ids: number[]) => void;
  onShortest: () => void;
  onMode: (mode: CrawlMode) => void;
  onRemove: (id: number) => void;
}) {
  if (stops.length === 0) {
    return (
      <div className="empty">
        <p>No stops yet. Open a place and tap “Add to crawl”.</p>
      </div>
    );
  }
  const move = (from: number, to: number) => {
    const ids = [...crawl.place_ids];
    ids.splice(to, 0, ...ids.splice(from, 1));
    onOrder(ids);
  };
  const total = crawl.legs.reduce((a, b) => a + b, 0);
  const links =
    onPhone() && crawl.parts.length > 1
      ? crawl.parts.map((p) => ({ url: p.url, label: `Stops ${p.first}–${p.last}` }))
      : crawl.url
        ? [{ url: crawl.url, label: "Open in Google Maps" }]
        : [];
  return (
    <div className="crawl-view">
      {links.length > 0 ? (
        <div className="crawl-go">
          <div className="crawl-links">
            {links.map((l) => (
              <a key={l.label} className="btn primary-link" href={l.url} target="_blank" rel="noreferrer">
                <DirectionsIcon size={18} />
                {l.label}
              </a>
            ))}
          </div>
          <p className="crawl-note">
            {links.length > 1 && "Google Maps takes 5 stops at a time on a phone, so the route is in two. "}
            {miles(total)} in all, measured in straight lines.
          </p>
        </div>
      ) : (
        <p className="crawl-note">Add one more place to get a route.</p>
      )}

      <div className="crawl-tools">
        <div className="chip-row" role="group" aria-label="How you're getting around">
          {(["walking", "driving"] as const).map((m) => (
            <button
              key={m}
              type="button"
              className={`chip${crawl.mode === m ? " on" : ""}`}
              aria-pressed={crawl.mode === m}
              disabled={busy}
              onClick={() => onMode(m)}
            >
              {m === "walking" ? "Walking" : "Driving"}
            </button>
          ))}
        </div>
        {stops.length > 2 && (
          <button type="button" className="link-btn" disabled={busy} onClick={onShortest} title="Keeps the first stop first">
            Shortest order
          </button>
        )}
      </div>

      <ol className="crawl-stops">
        {stops.map((place, i) => {
          const caption = dishLine(place.reels[0]?.dish ?? null, { name: place.name, city: place.city });
          return (
            <li key={place.id}>
              {i > 0 && <p className="crawl-leg">{miles(crawl.legs[i - 1])}</p>}
              <div className="crawl-stop">
                <button type="button" className="row-main" onClick={() => onOpen(place.id)}>
                  <span className="crawl-num" aria-hidden="true">
                    {i + 1}
                  </span>
                  <span className="row-text">
                    <span className="row-name">{place.name}</span>
                    {caption && <span className="row-dish">{caption}</span>}
                    {place.is_approximate && <span className="row-meta">Approximate pin, so check where it is first</span>}
                  </span>
                </button>
                <button
                  type="button"
                  className="icon-btn bare up"
                  disabled={busy || i === 0}
                  aria-label={`Move ${place.name} earlier`}
                  onClick={() => move(i, i - 1)}
                >
                  <ChevronDownIcon size={20} />
                </button>
                <button
                  type="button"
                  className="icon-btn bare"
                  disabled={busy}
                  aria-label={`Take ${place.name} out of the crawl`}
                  onClick={() => onRemove(place.id)}
                >
                  <CloseIcon size={18} />
                </button>
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
