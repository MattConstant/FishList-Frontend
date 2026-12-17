/**
 * New Brunswick hatchery stocking events joined to stocked-lake outlines.
 * @see https://gis-erd-der.gnb.ca/gisserver/rest/services/Fish_Stocking/Stocking_Lakes/MapServer
 */

import type { StockingRecord } from "@/lib/map/geohub";
import { titleCase, UNKNOWN_NAME, UNKNOWN_STAGE } from "@/lib/map/map-format";
import { STOCKING_OBJECT_ID } from "@/lib/map/record-ids";

const SERVICE =
  "https://gis-erd-der.gnb.ca/gisserver/rest/services/Fish_Stocking/Stocking_Lakes/MapServer";


type NbEvent = {
  OBJECTID: number;
  WATERID: number;
  BROOK_TROUT_NUM: number | null;
  LL_SALMON_NUM: number | null;
  YEAR: number | null;
};

type NbLake = {
  name: string;
  lat: number;
  lng: number;
};

function ringCenter(ring: number[][]): { lat: number; lng: number } | null {
  if (!ring?.length) return null;
  let lat = 0;
  let lng = 0;
  for (const pt of ring) {
    lng += pt[0] ?? 0;
    lat += pt[1] ?? 0;
  }
  return { lat: lat / ring.length, lng: lng / ring.length };
}

async function loadLakes(): Promise<Map<number, NbLake>> {
  const params = new URLSearchParams({
    where: "1=1",
    outFields: "WATERID,NAME1",
    returnGeometry: "true",
    outSR: "4326",
    resultRecordCount: "200",
    f: "json",
  });
  const res = await fetch(`${SERVICE}/3/query?${params}`);
  if (!res.ok) throw new Error(`New Brunswick lakes responded ${res.status}`);
  const data = (await res.json()) as {
    features?: {
      attributes: { WATERID?: number; NAME1?: string | null };
      geometry?: { rings?: number[][][] };
    }[];
    error?: { message?: string };
  };
  if (data.error) throw new Error(data.error.message ?? "New Brunswick lakes error");
  const lakes = new Map<number, NbLake>();
  for (const f of data.features ?? []) {
    const id = f.attributes.WATERID;
    const ring = f.geometry?.rings?.[0];
    const center = ring ? ringCenter(ring) : null;
    if (typeof id !== "number" || !center) continue;
    lakes.set(id, {
      name: titleCase(f.attributes.NAME1?.trim() || UNKNOWN_NAME),
      lat: center.lat,
      lng: center.lng,
    });
  }
  return lakes;
}

export async function fetchNewBrunswickStockingRecords(
  years = 5,
  onProgress?: (loaded: number) => void,
): Promise<StockingRecord[]> {
  const minYear = new Date().getFullYear() - years;
  const params = new URLSearchParams({
    where: `YEAR >= ${minYear}`,
    outFields: "OBJECTID,WATERID,BROOK_TROUT_NUM,LL_SALMON_NUM,YEAR",
    returnGeometry: "false",
    orderByFields: "OBJECTID",
    resultRecordCount: "2000",
    f: "json",
  });
  const res = await fetch(`${SERVICE}/13/query?${params}`);
  if (!res.ok) throw new Error(`New Brunswick stocking responded ${res.status}`);
  const data = (await res.json()) as {
    features?: { attributes: NbEvent }[];
    error?: { message?: string };
  };
  if (data.error) throw new Error(data.error.message ?? "New Brunswick stocking error");

  const lakes = await loadLakes();
  const all: StockingRecord[] = [];
  let seq = 0;
  for (const f of data.features ?? []) {
    const a = f.attributes;
    const lake = lakes.get(a.WATERID);
    if (!lake) continue;
    const year = a.YEAR ?? minYear;
    const species: { name: string; count: number }[] = [];
    if ((a.BROOK_TROUT_NUM ?? 0) > 0) {
      species.push({ name: "Brook Trout", count: a.BROOK_TROUT_NUM ?? 0 });
    }
    if ((a.LL_SALMON_NUM ?? 0) > 0) {
      species.push({ name: "Landlocked Salmon", count: a.LL_SALMON_NUM ?? 0 });
    }
    for (const sp of species) {
      seq += 1;
      all.push({
        objectId: STOCKING_OBJECT_ID.NB + seq,
        waterbody: lake.name,
        district: "New Brunswick",
        developmentalStage: UNKNOWN_STAGE,
        species: sp.name,
        year,
        count: sp.count,
        lat: lake.lat,
        lng: lake.lng,
        province: "NB",
      });
    }
  }
  onProgress?.(all.length);
  return all;
}
