import L from "leaflet";
import type { Place } from "./api";
import { BOOKMARK_SVG } from "./components/Icons";

// Pins sharing exact coordinates (e.g. pop-ups pinned to a city centre) are fanned out
// around the shared point by this many degrees so each one is clickable.
const SPREAD_DEG = 0.0015;

export interface Pin {
  place: Place;
  number: number;
  position: [number, number];
}

export function spreadOverlaps(items: { place: Place; number: number }[]): Pin[] {
  const groups = new Map<string, { place: Place; number: number }[]>();
  for (const item of items) {
    const key = `${item.place.lat.toFixed(5)},${item.place.lng.toFixed(5)}`;
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  const pins: Pin[] = [];
  for (const group of groups.values()) {
    group.forEach(({ place, number }, i) => {
      if (group.length === 1) {
        pins.push({ place, number, position: [place.lat, place.lng] });
        return;
      }
      const angle = (2 * Math.PI * i) / group.length;
      const dLat = SPREAD_DEG * Math.sin(angle);
      const dLng = (SPREAD_DEG * Math.cos(angle)) / Math.cos((place.lat * Math.PI) / 180);
      pins.push({ place, number, position: [place.lat + dLat, place.lng + dLng] });
    });
  }
  return pins;
}

// One icon per food tag (backend/app/tags.py); a place shows the icon of its first tag.
const TAG_ICONS: Record<string, string> = {
  Mexican: "🌮",
  Korean: "🍲",
  Chinese: "🥟",
  Japanese: "🍣",
  Thai: "🌶️",
  Vietnamese: "🍜",
  "Middle Eastern": "🧆",
  Hawaiian: "🌺",
  "Pizza & Italian": "🍕",
  American: "🍔",
  Seafood: "🦞",
  "Sweets & bakery": "🍩",
};

export function placeIcon(place: Place): string {
  return TAG_ICONS[place.tags[0]] ?? "🍽️";
}

export function pinClasses(place: Place): string {
  return [place.visited ? "visited" : "todo", place.is_approximate ? "approx" : ""].join(" ").trim();
}

const iconCache = new Map<string, L.DivIcon>();

/** Teardrop pin showing the place's food icon, with a bookmark badge for want-to-go places.
 * No numbers (they read like a ranking), except a stop's place in the food crawl. Cached so re-renders don't rebuild every marker's DOM. */
export function pinIcon(place: Place, selected: boolean, stop?: number): L.DivIcon {
  const classes = `pin ${pinClasses(place)}${selected ? " selected" : ""}`;
  const glyph = placeIcon(place);
  const key = `${glyph}|${classes}|${place.favorite}|${stop ?? ""}`;
  let icon = iconCache.get(key);
  if (!icon) {
    const badge = stop ? `<b class="pin-stop">${stop}</b>` : place.favorite ? `<b class="pin-fav">${BOOKMARK_SVG}</b>` : "";
    icon = L.divIcon({
      className: "pin-icon",
      html: `<div class="${classes}"><span>${glyph}</span></div>${badge}`,
      iconSize: [32, 32],
      iconAnchor: [16, 39], // the tip sits ~7px below the rotated square
    });
    iconCache.set(key, icon);
  }
  return icon;
}

/** Cluster bubble: count of pins inside; teal when every place in it is visited. */
export function clusterIcon(cluster: L.MarkerCluster): L.DivIcon {
  const markers = cluster.getAllChildMarkers();
  const allVisited = markers.every((m) => String((m.options.icon as L.DivIcon)?.options.html ?? "").includes("visited"));
  const count = cluster.getChildCount();
  const size = count < 10 ? 38 : count < 25 ? 44 : 50;
  return L.divIcon({
    className: "cluster-icon",
    html: `<div class="cluster${allVisited ? " visited" : ""}" style="width:${size}px;height:${size}px">${count}</div>`,
    iconSize: [size, size],
  });
}
