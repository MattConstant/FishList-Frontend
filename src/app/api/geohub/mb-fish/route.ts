import { NextRequest, NextResponse } from "next/server";
import { FISH_VIEW_MAX_SPAN_DEG } from "@/app/api/geohub/fish-view";
import { ARA_FILTER_SUMMARY_NAMES, type AraSpeciesFilter } from "@/lib/map/ara-fish";
import { titleCase } from "@/lib/map/map-format";
import { PRESENCE_OBJECT_ID } from "@/lib/map/record-ids";

export const runtime = "nodejs";

/**
 * Manitoba Lake Information for Anglers — waterbody centroids with species lists.
 * @see https://services.arcgis.com/mMUesHYPkXjaFGfS/arcgis/rest/services/Manitoba_Waterbody_Data/FeatureServer/0
 */
const MB_LAYER =
  "https://services.arcgis.com/mMUesHYPkXjaFGfS/arcgis/rest/services/Manitoba_Waterbody_Data/FeatureServer/0/query";

const PAGE = 2000;
const MAX_TOTAL = 5000;

function buildWhere(speciesKeys: string[]): string {
  const parts: string[] = [];
  for (const key of speciesKeys) {
    if (!(key in ARA_FILTER_SUMMARY_NAMES)) continue;
    const names = ARA_FILTER_SUMMARY_NAMES[key as AraSpeciesFilter];
    if (!names.length) continue;
    const clause = names
      .map((name) => {
        const esc = name.replace(/'/g, "''");
        return `SPECIES LIKE '%${esc}%'`;
      })
      .join(" OR ");
    parts.push(`(${clause})`);
  }
  if (parts.length === 0) {
    return "1=0";
  }
  return `SPECIES IS NOT NULL AND (${parts.join(" OR ")})`;
}

export async function GET(req: NextRequest) {
  const p = req.nextUrl.searchParams;
  const south = Number.parseFloat(p.get("south") ?? "");
  const west = Number.parseFloat(p.get("west") ?? "");
  const north = Number.parseFloat(p.get("north") ?? "");
  const east = Number.parseFloat(p.get("east") ?? "");
  if (
    !Number.isFinite(south) ||
    !Number.isFinite(west) ||
    !Number.isFinite(north) ||
    !Number.isFinite(east) ||
    south >= north ||
    west >= east
  ) {
    return NextResponse.json(
      { error: "valid south, west, north, east required" },
      { status: 400 },
    );
  }

  const latSpan = north - south;
  const lngSpan = east - west;
  if (Math.max(latSpan, lngSpan) > FISH_VIEW_MAX_SPAN_DEG) {
    return NextResponse.json(
      { features: [], tooWide: true, maxSpanDeg: FISH_VIEW_MAX_SPAN_DEG },
      { status: 200 },
    );
  }

  const species = (p.get("species") ?? "")
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
  const where = buildWhere(species);

  const geometry = {
    xmin: west,
    ymin: south,
    xmax: east,
    ymax: north,
    spatialReference: { wkid: 4326 },
  };

  const base = new URLSearchParams({
    f: "json",
    where,
    returnGeometry: "false",
    outFields: "OBJECTID,WATERBODY_NAME,SPECIES,LAT_DD,LONG_DD",
    inSR: "4326",
    geometry: JSON.stringify(geometry),
    geometryType: "esriGeometryEnvelope",
    spatialRel: "esriSpatialRelIntersects",
  });

  const all: {
    id: number;
    name: string;
    species: string;
    lat: number;
    lng: number;
  }[] = [];

  try {
    let offset = 0;
    let hasMore = true;
    while (hasMore && all.length < MAX_TOTAL) {
      const params = new URLSearchParams(base);
      params.set("resultRecordCount", String(PAGE));
      params.set("resultOffset", String(offset));

      const res = await fetch(`${MB_LAYER}?${params.toString()}`, {
        headers: { Accept: "application/json" },
        next: { revalidate: 0 },
      });
      if (!res.ok) {
        return NextResponse.json(
          { error: "Manitoba fish layer request failed", status: res.status },
          { status: 502 },
        );
      }
      const data = (await res.json()) as {
        features?: { attributes: Record<string, unknown> }[];
        exceededTransferLimit?: boolean;
        error?: { message?: string };
      };
      if (data.error) {
        return NextResponse.json(
          { error: data.error.message ?? "Manitoba fish layer error" },
          { status: 502 },
        );
      }
      const feats = data.features ?? [];
      for (const f of feats) {
        const a = f.attributes;
        const id = a.OBJECTID;
        if (typeof id !== "number") continue;
        const lat = a.LAT_DD;
        const lng = a.LONG_DD;
        if (typeof lat !== "number" || typeof lng !== "number") continue;
        all.push({
          id: PRESENCE_OBJECT_ID.MB + id,
          name: titleCase(String(a.WATERBODY_NAME ?? "-")),
          species: String(a.SPECIES ?? ""),
          lat,
          lng,
        });
      }
      hasMore = data.exceededTransferLimit === true && feats.length === PAGE;
      offset += PAGE;
    }

    return NextResponse.json({
      features: all,
      tooWide: false,
      maxSpanDeg: FISH_VIEW_MAX_SPAN_DEG,
    });
  } catch {
    return NextResponse.json(
      { error: "Failed to load Manitoba fish presence" },
      { status: 502 },
    );
  }
}
