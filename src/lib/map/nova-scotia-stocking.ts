/**
 * Nova Scotia hatchery stocking (open data). Coordinates are UTM zone 20.
 * @see https://data.novascotia.ca/resource/8e4a-m6fw.json
 */

import type { StockingRecord } from "@/lib/map/geohub";
import { titleCase, UNKNOWN_NAME, UNKNOWN_STAGE } from "@/lib/map/map-format";
import { STOCKING_OBJECT_ID } from "@/lib/map/record-ids";

const SODA = "https://data.novascotia.ca/resource/8e4a-m6fw.json";
const PAGE_SIZE = 1000;

type NsRow = {
  county?: string;
  name?: string;
  easting?: string;
  northing?: string;
  number_released?: string;
  stocking_date?: string;
  growth_stage?: string;
  stock?: string;
};

/** NAD83 / UTM zone 20N to WGS84. Nova Scotia open data is published this way. */
function utmZone20ToLatLng(easting: number, northing: number): { lat: number; lng: number } {
  const a = 6378137;
  const f = 1 / 298.257223563;
  const k0 = 0.9996;
  const e = Math.sqrt(f * (2 - f));
  const e1sq = (e * e) / (1 - e * e);
  const x = easting - 500000;
  const y = northing;
  const lon0 = (((20 - 1) * 6 - 180 + 3) * Math.PI) / 180;
  const M = y / k0;
  const mu =
    M /
    (a *
      (1 -
        (e * e) / 4 -
        (3 * e ** 4) / 64 -
        (5 * e ** 6) / 256));
  const e1 = (1 - Math.sqrt(1 - e * e)) / (1 + Math.sqrt(1 - e * e));
  const phi1 =
    mu +
    (3 * e1 / 2 - (27 * e1 ** 3) / 32) * Math.sin(2 * mu) +
    ((21 * e1 * e1) / 16 - (55 * e1 ** 4) / 32) * Math.sin(4 * mu) +
    ((151 * e1 ** 3) / 96) * Math.sin(6 * mu) +
    ((1097 * e1 ** 4) / 512) * Math.sin(8 * mu);
  const s = Math.sin(phi1);
  const c = Math.cos(phi1);
  const N1 = a / Math.sqrt(1 - e * e * s * s);
  const T1 = Math.tan(phi1) ** 2;
  const C1 = e1sq * c * c;
  const R1 = (a * (1 - e * e)) / (1 - e * e * s * s) ** 1.5;
  const D = x / (N1 * k0);
  const lat =
    phi1 -
    ((N1 * Math.tan(phi1)) / R1) *
      (D * D / 2 -
        ((5 + 3 * T1 + 10 * C1 - 4 * C1 * C1 - 9 * e1sq) * D ** 4) / 24 +
        ((61 + 90 * T1 + 298 * C1 + 45 * T1 * T1 - 252 * e1sq - 3 * C1 * C1) * D ** 6) /
          720);
  const lng =
    lon0 +
    (D -
      ((1 + 2 * T1 + C1) * D ** 3) / 6 +
      ((5 - 2 * C1 + 28 * T1 - 3 * C1 * C1 + 8 * e1sq + 24 * T1 * T1) * D ** 5) / 120) /
      c;
  return { lat: (lat * 180) / Math.PI, lng: (lng * 180) / Math.PI };
}

export async function fetchNovaScotiaStockingRecords(
  years = 5,
  onProgress?: (loaded: number) => void,
): Promise<StockingRecord[]> {
  const minYear = new Date().getFullYear() - years;
  const all: StockingRecord[] = [];
  let nextId = STOCKING_OBJECT_ID.NS;
  let offset = 0;
  let hasMore = true;

  while (hasMore) {
    const params = new URLSearchParams({
      $where: `stocking_date >= '${minYear}-01-01T00:00:00'`,
      $limit: String(PAGE_SIZE),
      $offset: String(offset),
      $order: "stocking_date",
    });
    const res = await fetch(`${SODA}?${params}`);
    if (!res.ok) throw new Error(`Nova Scotia stocking responded ${res.status}`);
    const rows = (await res.json()) as NsRow[];
    if (!Array.isArray(rows)) throw new Error("Nova Scotia stocking error");

    for (const row of rows) {
      const easting = Number(row.easting);
      const northing = Number(row.northing);
      if (!Number.isFinite(easting) || !Number.isFinite(northing)) continue;
      const { lat, lng } = utmZone20ToLatLng(easting, northing);
      if (lat < 43 || lat > 48 || lng < -68 || lng > -59) continue;
      const year = Number(row.stocking_date?.slice(0, 4));
      const count = Number(row.number_released);
      all.push({
        objectId: ++nextId,
        waterbody: titleCase(row.name || UNKNOWN_NAME),
        district: titleCase(row.county || "Nova Scotia"),
        developmentalStage: row.growth_stage?.trim() || UNKNOWN_STAGE,
        species: titleCase(row.stock || UNKNOWN_NAME),
        year: Number.isFinite(year) ? year : minYear,
        count: Number.isFinite(count) ? count : 0,
        lat,
        lng,
        province: "NS",
      });
    }

    onProgress?.(all.length);
    hasMore = rows.length === PAGE_SIZE;
    offset += PAGE_SIZE;
  }

  return all;
}
