import { NextRequest, NextResponse } from "next/server";
import { FISH_VIEW_MAX_SPAN_DEG, readFishBounds, rejectFishView } from "@/app/api/geohub/fish-view";
import { speciesLikeWhere } from "@/lib/map/ara-fish";
import { titleCase } from "@/lib/map/map-format";
import { PRESENCE_OBJECT_ID, presenceObjectId } from "@/lib/map/record-ids";

export const runtime = "nodejs";

/**
 * Alberta FWMIS fish survey points (FWIMT Pub).
 * @see https://geospatial.alberta.ca/titan/rest/services/biota/fwimt_pub_species_inventory/MapServer/30
 */
const AB_LAYER =
  "https://geospatial.alberta.ca/titan/rest/services/biota/fwimt_pub_species_inventory/MapServer/30/query";

const PAGE = 1000;
const MAX_TOTAL = 5000;

function roundCoord(n: number): number {
  return Math.round(n * 1e4) / 1e4;
}

export async function GET(req: NextRequest) {
  const box = readFishBounds(req);
  const rejected = rejectFishView(box);
  if (rejected) return rejected;
  const { south, west, north, east } = box;

  const species = (req.nextUrl.searchParams.get("species") ?? "")
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
  const where = speciesLikeWhere(species, "SPEC_NAME", { upper: true });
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
    returnGeometry: "true",
    outFields: "OBJECTID,WTB_OFFICIAL_NAME,SPEC_NAME,LATITUDE,LONGITUDE",
    outSR: "4326",
    inSR: "4326",
    geometry: JSON.stringify(geometry),
    geometryType: "esriGeometryEnvelope",
    spatialRel: "esriSpatialRelIntersects",
  });

  const grouped = new Map<
    string,
    { id: number; name: string; species: Set<string>; lat: number; lng: number }
  >();

  try {
    let offset = 0;
    let hasMore = true;
    let scanned = 0;
    while (hasMore && scanned < MAX_TOTAL) {
      const params = new URLSearchParams(base);
      params.set("resultRecordCount", String(PAGE));
      params.set("resultOffset", String(offset));
      const res = await fetch(`${AB_LAYER}?${params.toString()}`, {
        headers: { Accept: "application/json" },
        next: { revalidate: 0 },
      });
      if (!res.ok) {
        return NextResponse.json(
          { error: "Alberta fish layer request failed", status: res.status },
          { status: 502 },
        );
      }
      const data = (await res.json()) as {
        features?: {
          attributes: Record<string, unknown>;
          geometry?: { x?: number; y?: number };
        }[];
        exceededTransferLimit?: boolean;
        error?: { message?: string };
      };
      if (data.error) {
        return NextResponse.json(
          { error: data.error.message ?? "Alberta fish layer error" },
          { status: 502 },
        );
      }
      const feats = data.features ?? [];
      scanned += feats.length;
      for (const f of feats) {
        const a = f.attributes;
        const id = a.OBJECTID;
        if (typeof id !== "number") continue;
        const lat =
          typeof f.geometry?.y === "number"
            ? f.geometry.y
            : typeof a.LATITUDE === "number"
              ? a.LATITUDE
              : NaN;
        const lng =
          typeof f.geometry?.x === "number"
            ? f.geometry.x
            : typeof a.LONGITUDE === "number"
              ? a.LONGITUDE
              : NaN;
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
        const speciesName = titleCase(String(a.SPEC_NAME ?? "").trim());
        if (!speciesName) continue;
        const name = titleCase(String(a.WTB_OFFICIAL_NAME ?? "-"));
        const key = `${name}|${roundCoord(lat)}|${roundCoord(lng)}`;
        const existing = grouped.get(key);
        if (existing) existing.species.add(speciesName);
        else {
          grouped.set(key, {
            id: presenceObjectId(PRESENCE_OBJECT_ID.AB, id),
            name,
            species: new Set([speciesName]),
            lat,
            lng,
          });
        }
      }
      hasMore = data.exceededTransferLimit === true && feats.length === PAGE;
      offset += PAGE;
    }

    return NextResponse.json({
      features: [...grouped.values()].map((g) => ({
        id: g.id,
        name: g.name,
        species: [...g.species].join(", "),
        lat: g.lat,
        lng: g.lng,
      })),
      tooWide: false,
      maxSpanDeg: FISH_VIEW_MAX_SPAN_DEG,
    });
  } catch {
    return NextResponse.json(
      { error: "Failed to load Alberta fish presence" },
      { status: 502 },
    );
  }
}
