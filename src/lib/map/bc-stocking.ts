/**
 * B.C. stocking-ish points from FISS observations attributed to
 * Freshwater Fisheries Society of BC (no public hatchery FeatureServer).
 * @see https://delivery.maps.gov.bc.ca/arcgis/rest/services/whse/bcgw_pub_whse_fish/MapServer/20
 */

import type { StockingRecord } from "@/lib/map/geohub";
import { titleCase, UNKNOWN_NAME, UNKNOWN_STAGE } from "@/lib/map/map-format";
import { STOCKING_OBJECT_ID } from "@/lib/map/record-ids";

const FEATURE_SERVER =
  "https://delivery.maps.gov.bc.ca/arcgis/rest/services/whse/bcgw_pub_whse_fish/MapServer/20/query";

const PAGE_SIZE = 1000;

type BcAttrs = {
  OBJECTID: number;
  GAZETTED_NAME: string | null;
  SPECIES_NAME: string | null;
  OBSERVATION_DATE: number | null;
};

function yearFromEpoch(ms: number | null): number | null {
  if (ms == null || !Number.isFinite(ms)) return null;
  const y = new Date(ms).getUTCFullYear();
  return y >= 1900 && y <= 2100 ? y : null;
}

export async function fetchBritishColumbiaStockingRecords(
  years = 5,
  onProgress?: (loaded: number) => void,
): Promise<StockingRecord[]> {
  const minYear = new Date().getFullYear() - years;
  const all: StockingRecord[] = [];
  let offset = 0;
  let hasMore = true;

  while (hasMore) {
    const params = new URLSearchParams({
      where: `UPPER(AGENCY_NAME) LIKE '%FRESHWATER FISHERIES SOCIETY%' AND OBSERVATION_DATE >= DATE '${minYear}-01-01'`,
      outFields: "OBJECTID,GAZETTED_NAME,SPECIES_NAME,OBSERVATION_DATE",
      returnGeometry: "true",
      outSR: "4326",
      orderByFields: "OBJECTID",
      resultOffset: String(offset),
      resultRecordCount: String(PAGE_SIZE),
      f: "json",
    });
    const res = await fetch(`${FEATURE_SERVER}?${params}`);
    if (!res.ok) throw new Error(`B.C. stocking responded ${res.status}`);
    const data = (await res.json()) as {
      exceededTransferLimit?: boolean;
      features?: {
        attributes: BcAttrs;
        geometry?: { x?: number; y?: number };
      }[];
      error?: { message?: string };
    };
    if (data.error) throw new Error(data.error.message ?? "B.C. stocking error");
    const feats = data.features ?? [];

    for (const f of feats) {
      const a = f.attributes;
      const lat = f.geometry?.y;
      const lng = f.geometry?.x;
      if (typeof lat !== "number" || typeof lng !== "number") continue;
      const name = a.GAZETTED_NAME?.trim() || UNKNOWN_NAME;
      all.push({
        objectId: STOCKING_OBJECT_ID.BC + a.OBJECTID,
        waterbody: titleCase(name),
        district: "British Columbia",
        developmentalStage: UNKNOWN_STAGE,
        species: titleCase(a.SPECIES_NAME ?? UNKNOWN_NAME),
        year: yearFromEpoch(a.OBSERVATION_DATE) ?? minYear,
        count: null,
        lat,
        lng,
        province: "BC",
      });
    }

    onProgress?.(all.length);
    hasMore = data.exceededTransferLimit === true && feats.length === PAGE_SIZE;
    offset += PAGE_SIZE;
  }

  return all;
}
