import type { StockingProvince } from "@/lib/map/stocking-provinces";

export type AraMapPoint = {
  id: number;
  lat: number;
  lng: number;
  name: string;
  species: string;
};

export type AraViewport = {
  south: number;
  west: number;
  north: number;
  east: number;
};

export const ARA_SPECIES_FILTERS = [
  "smallmouth_bass",
  "largemouth_bass",
  "rock_bass",
  "northern_pike",
  "walleye",
  "muskellunge",
  "yellow_perch",
  "brook_trout",
  "lake_trout",
  "rainbow_trout",
  "brown_trout",
  "black_crappie",
] as const;

export type AraSpeciesFilter = (typeof ARA_SPECIES_FILTERS)[number];

/**
 * MNRF / ARA `FISH_SPECIES_SUMMARY` token names per map filter key.
 * Used client-side to match summary lines to pills; must match API `buildWhere`.
 */
export const ARA_FILTER_SUMMARY_NAMES: Record<
  AraSpeciesFilter,
  readonly string[]
> = {
  smallmouth_bass: ["Smallmouth Bass"],
  largemouth_bass: ["Largemouth Bass"],
  rock_bass: ["Rock Bass"],
  northern_pike: ["Northern Pike"],
  walleye: ["Walleye", "Yellow Pickerel"],
  muskellunge: ["Muskellunge", "Muskie"],
  yellow_perch: ["Yellow Perch"],
  brook_trout: ["Brook Trout"],
  lake_trout: ["Lake Trout"],
  rainbow_trout: ["Rainbow Trout"],
  brown_trout: ["Brown Trout"],
  black_crappie: ["Black Crappie"],
};

export function araSummaryLineMatchesFilter(
  line: string,
  key: AraSpeciesFilter,
): boolean {
  const n = line.trim().toLowerCase();
  if (!n) return false;
  for (const variant of ARA_FILTER_SUMMARY_NAMES[key]) {
    if (variant.toLowerCase() === n) return true;
  }
  return false;
}

export function araSummaryLineToFilters(line: string): AraSpeciesFilter[] {
  return ARA_SPECIES_FILTERS.filter((k) => araSummaryLineMatchesFilter(line, k));
}

/** ArcGIS WHERE for the species pills. `upper` matches feeds stored in capitals. */
export function speciesLikeWhere(
  speciesKeys: string[],
  field: string,
  options?: { upper?: boolean; notNull?: boolean },
): string {
  const parts: string[] = [];
  for (const key of speciesKeys) {
    if (!(key in ARA_FILTER_SUMMARY_NAMES)) continue;
    const names = ARA_FILTER_SUMMARY_NAMES[key as AraSpeciesFilter];
    if (!names.length) continue;
    const clause = names
      .map((name) => {
        const value = name.replace(/'/g, "''");
        const column = options?.upper ? `UPPER(${field})` : field;
        const text = options?.upper ? value.toUpperCase() : value;
        return `${column} LIKE '%${text}%'`;
      })
      .join(" OR ");
    parts.push(`(${clause})`);
  }
  if (parts.length === 0) return "1=0";
  const body = `(${parts.join(" OR ")})`;
  return options?.notNull ? `${field} IS NOT NULL AND ${body}` : body;
}

function viewportOverlaps(
  v: AraViewport,
  south: number,
  west: number,
  north: number,
  east: number,
): boolean {
  return !(v.east < west || v.west > east || v.north < south || v.south > north);
}

async function fetchPresenceLayer(
  path: string,
  v: AraViewport,
  species: AraSpeciesFilter[],
  signal?: AbortSignal,
): Promise<{ features: AraMapPoint[]; tooWide: boolean }> {
  const q = new URLSearchParams();
  q.set("south", String(v.south));
  q.set("west", String(v.west));
  q.set("north", String(v.north));
  q.set("east", String(v.east));
  q.set("species", species.join(","));

  const res = await fetch(`${path}?${q.toString()}`, { signal });
  if (!res.ok) {
    throw new Error(`${path} request failed`);
  }
  const data = (await res.json()) as {
    features: AraMapPoint[];
    tooWide?: boolean;
  };
  return {
    features: data.features ?? [],
    tooWide: data.tooWide === true,
  };
}

/** south, west, north, east. Slightly wider than the stocking camera so border lakes still load. */
const PRESENCE_SOURCES: {
  province: StockingProvince;
  path: string;
  box: [number, number, number, number];
}[] = [
  { province: "ON", path: "/api/geohub/ara", box: [41.6, -95.2, 57.0, -74.0] },
  { province: "QC", path: "/api/geohub/qc-fish", box: [44.5, -80.0, 63.0, -57.0] },
  { province: "MB", path: "/api/geohub/mb-fish", box: [49.0, -102.2, 60.0, -88.8] },
  { province: "SK", path: "/api/geohub/sk-fish", box: [49.0, -110.0, 60.0, -101.3] },
  { province: "AB", path: "/api/geohub/ab-fish", box: [49.0, -120.0, 60.0, -110.0] },
  { province: "BC", path: "/api/geohub/bc-fish", box: [48.2, -139.0, 60.0, -114.0] },
  { province: "NB", path: "/api/geohub/nb-fish", box: [44.5, -69.1, 48.1, -63.7] },
  { province: "NS", path: "/api/geohub/ns-fish", box: [43.4, -66.4, 47.1, -59.6] },
  { province: "PE", path: "/api/geohub/pe-fish", box: [45.9, -64.5, 47.1, -61.9] },
];

export async function fetchAraInBounds(
  v: AraViewport,
  opt: {
    species: AraSpeciesFilter[];
    provinces: ReadonlySet<StockingProvince>;
  },
  signal?: AbortSignal,
): Promise<{ features: AraMapPoint[]; tooWide: boolean }> {
  const jobs = PRESENCE_SOURCES.filter((src) => {
    if (!opt.provinces.has(src.province)) return false;
    const [south, west, north, east] = src.box;
    return viewportOverlaps(v, south, west, north, east);
  }).map((src) => fetchPresenceLayer(src.path, v, opt.species, signal));

  if (jobs.length === 0) {
    return { features: [], tooWide: false };
  }

  const settled = await Promise.allSettled(jobs);
  const ok = settled.filter(
    (r): r is PromiseFulfilledResult<{ features: AraMapPoint[]; tooWide: boolean }> =>
      r.status === "fulfilled",
  );
  if (ok.length === 0) {
    throw new Error("Presence request failed");
  }
  return {
    features: ok.flatMap((r) => r.value.features),
    tooWide: ok.some((r) => r.value.tooWide),
  };
}
