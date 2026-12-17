/**
 * Manitoba Wildlife and Fisheries — waterbody stocking events (live ArcGIS).
 * @see https://services.arcgis.com/mMUesHYPkXjaFGfS/arcgis/rest/services/Manitoba_Waterbody_Stocking_Records/FeatureServer/0
 */

import type { StockingRecord } from "@/lib/map/geohub";
import { titleCase, UNKNOWN_NAME, UNKNOWN_STAGE } from "@/lib/map/map-format";
import { STOCKING_OBJECT_ID } from "@/lib/map/record-ids";

const FEATURE_SERVER =
  "https://services.arcgis.com/mMUesHYPkXjaFGfS/arcgis/rest/services/" +
  "Manitoba_Waterbody_Stocking_Records/FeatureServer/0/query";

const PAGE_SIZE = 2000;

const FIELDS = [
  "OBJECTID",
  "WATERBODY_NAME",
  "FISHING_DIVISION",
  "YEAR",
  "SPECIES",
  "SIZE",
  "QUANTITY",
  "LAT_DD",
  "LONG_DD",
  "WATERBODY_LAT",
  "WATERBODY_LONG",
] as const;

type MbAttrs = {
  OBJECTID: number;
  WATERBODY_NAME: string | null;
  FISHING_DIVISION: string | null;
  YEAR: number | null;
  SPECIES: string | null;
  SIZE: string | null;
  QUANTITY: number | null;
  LAT_DD: number | null;
  LONG_DD: number | null;
  WATERBODY_LAT: number | null;
  WATERBODY_LONG: number | null;
};

type ArcGISResponse = {
  exceededTransferLimit?: boolean;
  features: { attributes: MbAttrs }[];
};

function buildUrl(offset: number, minYear: number): string {
  const params = new URLSearchParams({
    where: `YEAR>=${minYear}`,
    outFields: FIELDS.join(","),
    returnGeometry: "false",
    orderByFields: "OBJECTID",
    resultOffset: String(offset),
    resultRecordCount: String(PAGE_SIZE),
    f: "json",
  });
  return `${FEATURE_SERVER}?${params}`;
}

export async function fetchManitobaStockingRecords(
  years = 5,
  onProgress?: (loaded: number) => void,
): Promise<StockingRecord[]> {
  const minYear = new Date().getFullYear() - years;
  const all: StockingRecord[] = [];
  let offset = 0;
  let hasMore = true;

  while (hasMore) {
    const res = await fetch(buildUrl(offset, minYear));
    if (!res.ok) throw new Error(`Manitoba stocking responded ${res.status}`);
    const data = (await res.json()) as ArcGISResponse;
    const feats = data.features ?? [];

    for (const f of feats) {
      const a = f.attributes;
      const lat = a.LAT_DD ?? a.WATERBODY_LAT;
      const lng = a.LONG_DD ?? a.WATERBODY_LONG;
      if (lat == null || lng == null) continue;
      const species = titleCase(a.SPECIES ?? UNKNOWN_NAME);
      all.push({
        objectId: STOCKING_OBJECT_ID.MB + a.OBJECTID,
        waterbody: titleCase(a.WATERBODY_NAME ?? UNKNOWN_NAME),
        district: titleCase(a.FISHING_DIVISION ?? UNKNOWN_NAME),
        developmentalStage: a.SIZE ? titleCase(a.SIZE) : UNKNOWN_STAGE,
        species,
        year: a.YEAR ?? minYear,
        count: a.QUANTITY ?? 0,
        lat,
        lng,
        province: "MB",
      });
    }

    onProgress?.(all.length);
    hasMore = data.exceededTransferLimit === true && feats.length === PAGE_SIZE;
    offset += PAGE_SIZE;
  }

  return all;
}
