/**
 * Alberta Fish Culture stocking (FWMIS / Stocking_ARTR_Range).
 * @see https://geospatial.alberta.ca/arcgis/rest/services/Hosted/Stocking_ARTR_Range/FeatureServer/0
 */

import type { StockingRecord } from "@/lib/map/geohub";
import { titleCase, UNKNOWN_NAME, UNKNOWN_STAGE } from "@/lib/map/map-format";
import { STOCKING_OBJECT_ID } from "@/lib/map/record-ids";

const FEATURE_SERVER =
  "https://geospatial.alberta.ca/arcgis/rest/services/Hosted/Stocking_ARTR_Range/FeatureServer/0/query";

const PAGE_SIZE = 2000;

const FIELDS = [
  "objectid",
  "wtb_offici",
  "wtb_common",
  "station",
  "spec_name",
  "spec_count",
  "terminatio",
  "latitude",
  "longitude",
] as const;

type AbAttrs = {
  objectid: number;
  wtb_offici: string | null;
  wtb_common: string | null;
  station: string | null;
  spec_name: string | null;
  spec_count: number | null;
  terminatio: number | null;
  latitude: number | null;
  longitude: number | null;
};

function yearFromEpoch(ms: number | null): number | null {
  if (ms == null || !Number.isFinite(ms)) return null;
  const y = new Date(ms).getUTCFullYear();
  return y >= 1900 && y <= 2100 ? y : null;
}

export async function fetchAlbertaStockingRecords(
  years = 5,
  onProgress?: (loaded: number) => void,
): Promise<StockingRecord[]> {
  const minYear = new Date().getFullYear() - years;
  const all: StockingRecord[] = [];
  let offset = 0;
  let hasMore = true;

  while (hasMore) {
    const params = new URLSearchParams({
      where: `terminatio >= DATE '${minYear}-01-01'`,
      outFields: FIELDS.join(","),
      returnGeometry: "false",
      orderByFields: "objectid",
      resultOffset: String(offset),
      resultRecordCount: String(PAGE_SIZE),
      f: "json",
    });
    const res = await fetch(`${FEATURE_SERVER}?${params}`);
    if (!res.ok) throw new Error(`Alberta stocking responded ${res.status}`);
    const data = (await res.json()) as {
      exceededTransferLimit?: boolean;
      features?: { attributes: AbAttrs }[];
      error?: { message?: string };
    };
    if (data.error) throw new Error(data.error.message ?? "Alberta stocking error");
    const feats = data.features ?? [];

    for (const f of feats) {
      const a = f.attributes;
      if (a.latitude == null || a.longitude == null) continue;
      const year = yearFromEpoch(a.terminatio) ?? minYear;
      const name = a.wtb_offici || a.wtb_common || a.station || UNKNOWN_NAME;
      all.push({
        objectId: STOCKING_OBJECT_ID.AB + a.objectid,
        waterbody: titleCase(name),
        district: a.station ? titleCase(a.station) : "Alberta",
        developmentalStage: UNKNOWN_STAGE,
        species: titleCase(a.spec_name ?? UNKNOWN_NAME),
        year,
        count: a.spec_count ?? 0,
        lat: a.latitude,
        lng: a.longitude,
        province: "AB",
      });
    }

    onProgress?.(all.length);
    hasMore = data.exceededTransferLimit === true && feats.length === PAGE_SIZE;
    offset += PAGE_SIZE;
  }

  return all;
}
