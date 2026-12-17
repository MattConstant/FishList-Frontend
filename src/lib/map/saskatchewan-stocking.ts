/**
 * Saskatchewan fish stocking (FishStockingHistory) joined to fisheries waterbody points.
 * The stocking table has no geometry; NRCAN codes match LOCATIONID on the point layers.
 * @see https://gis.saskatchewan.ca/arcgis/rest/services/Fisheries/FeatureServer/4
 */

import type { StockingRecord } from "@/lib/map/geohub";
import { titleCase, UNKNOWN_NAME, UNKNOWN_STAGE } from "@/lib/map/map-format";
import { STOCKING_OBJECT_ID } from "@/lib/map/record-ids";

const SERVICE =
  "https://gis.saskatchewan.ca/arcgis/rest/services/Fisheries/FeatureServer";

const PAGE_SIZE = 2000;
const POINT_LAYERS = [0, 1, 2] as const;

type SkStockAttrs = {
  OBJECTID: number;
  SPECIES: string | null;
  SIZE_: string | null;
  STOCKING_DATE: number | null;
  WATERBODY: string | null;
  NUMBER_: number | null;
  NRCAN: string | null;
};

type SkPoint = {
  lat: number;
  lng: number;
  name: string;
};

function yearFromEpoch(ms: number | null): number | null {
  if (ms == null || !Number.isFinite(ms)) return null;
  const y = new Date(ms).getUTCFullYear();
  return y >= 1900 && y <= 2100 ? y : null;
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

async function lookupLocations(codes: string[]): Promise<Map<string, SkPoint>> {
  const found = new Map<string, SkPoint>();
  let remaining = codes.filter(Boolean);
  for (const layer of POINT_LAYERS) {
    if (remaining.length === 0) break;
    const still = new Set(remaining);
    for (const group of chunk(remaining, 75)) {
      const list = group.map((c) => `'${c.replace(/'/g, "''")}'`).join(",");
      const params = new URLSearchParams({
        where: `LOCATIONID IN (${list})`,
        outFields: "LOCATIONID,NAME",
        returnGeometry: "true",
        outSR: "4326",
        f: "json",
      });
      const res = await fetch(`${SERVICE}/${layer}/query?${params}`);
      if (!res.ok) throw new Error(`Saskatchewan lakes responded ${res.status}`);
      const data = (await res.json()) as {
        features?: {
          attributes: { LOCATIONID?: string | null; NAME?: string | null };
          geometry?: { x?: number; y?: number };
        }[];
        error?: { message?: string };
      };
      if (data.error) throw new Error(data.error.message ?? "Saskatchewan lakes error");
      for (const f of data.features ?? []) {
        const code = f.attributes.LOCATIONID?.trim();
        const lat = f.geometry?.y;
        const lng = f.geometry?.x;
        if (!code || typeof lat !== "number" || typeof lng !== "number") continue;
        if (found.has(code)) continue;
        found.set(code, {
          lat,
          lng,
          name: f.attributes.NAME?.trim() || code,
        });
        still.delete(code);
      }
    }
    remaining = [...still];
  }
  return found;
}

export async function fetchSaskatchewanStockingRecords(
  years = 5,
  onProgress?: (loaded: number) => void,
): Promise<StockingRecord[]> {
  const minYear = new Date().getFullYear() - years;
  const raw: SkStockAttrs[] = [];
  let offset = 0;
  let hasMore = true;

  while (hasMore) {
    const params = new URLSearchParams({
      where: `STOCKING_DATE >= DATE '${minYear}-01-01'`,
      outFields: "OBJECTID,SPECIES,SIZE_,STOCKING_DATE,WATERBODY,NUMBER_,NRCAN",
      returnGeometry: "false",
      orderByFields: "OBJECTID",
      resultOffset: String(offset),
      resultRecordCount: String(PAGE_SIZE),
      f: "json",
    });
    const res = await fetch(`${SERVICE}/4/query?${params}`);
    if (!res.ok) throw new Error(`Saskatchewan stocking responded ${res.status}`);
    const data = (await res.json()) as {
      exceededTransferLimit?: boolean;
      features?: { attributes: SkStockAttrs }[];
      error?: { message?: string };
    };
    if (data.error) {
      throw new Error(data.error.message ?? "Saskatchewan stocking error");
    }
    const feats = data.features ?? [];
    for (const f of feats) raw.push(f.attributes);
    onProgress?.(raw.length);
    hasMore = data.exceededTransferLimit === true && feats.length === PAGE_SIZE;
    offset += PAGE_SIZE;
  }

  const codes = [...new Set(raw.map((a) => a.NRCAN?.trim() || "").filter(Boolean))];
  const locations = await lookupLocations(codes);
  const all: StockingRecord[] = [];

  for (const a of raw) {
    const code = a.NRCAN?.trim();
    if (!code) continue;
    const loc = locations.get(code);
    if (!loc) continue;
    const year = yearFromEpoch(a.STOCKING_DATE) ?? minYear;
    all.push({
      objectId: STOCKING_OBJECT_ID.SK + a.OBJECTID,
      waterbody: titleCase(a.WATERBODY?.trim() || loc.name),
      district: "Saskatchewan",
      developmentalStage: titleCase(a.SIZE_?.trim() || UNKNOWN_STAGE),
      species: titleCase(a.SPECIES?.trim() || UNKNOWN_NAME),
      year,
      count: a.NUMBER_ ?? 0,
      lat: loc.lat,
      lng: loc.lng,
      province: "SK",
    });
  }

  return all;
}
