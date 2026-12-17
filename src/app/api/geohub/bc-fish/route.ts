import { NextRequest, NextResponse } from "next/server";
import { FISH_VIEW_MAX_SPAN_DEG, readFishBounds, rejectFishView } from "@/app/api/geohub/fish-view";
import { speciesLikeWhere } from "@/lib/map/ara-fish";
import { titleCase } from "@/lib/map/map-format";
import { PRESENCE_OBJECT_ID, presenceObjectId } from "@/lib/map/record-ids";

export const runtime = "nodejs";

/**
 * B.C. FISS fish observations / distributions.
 * @see https://delivery.maps.gov.bc.ca/arcgis/rest/services/whse/bcgw_pub_whse_fish/MapServer/20
 */
const BC_LAYER =
  "https://delivery.maps.gov.bc.ca/arcgis/rest/services/whse/bcgw_pub_whse_fish/MapServer/20/query";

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
  const where = speciesLikeWhere(species, "SPECIES_NAME");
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
    outFields: "OBJECTID,GAZETTED_NAME,SPECIES_NAME",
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
      const res = await fetch(`${BC_LAYER}?${params.toString()}`, {
        headers: { Accept: "application/json" },
        next: { revalidate: 0 },
      });
      if (!res.ok) {
        return NextResponse.json(
          { error: "B.C. fish layer request failed", status: res.status },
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
          { error: data.error.message ?? "B.C. fish layer error" },
          { status: 502 },
        );
      }
      const feats = data.features ?? [];
      scanned += feats.length;
      for (const f of feats) {
        const a = f.attributes;
        const id = a.OBJECTID;
        if (typeof id !== "number") continue;
        const lat = f.geometry?.y;
        const lng = f.geometry?.x;
        if (typeof lat !== "number" || typeof lng !== "number") continue;
        const speciesName = String(a.SPECIES_NAME ?? "").trim();
        if (!speciesName) continue;
        const name = titleCase(String(a.GAZETTED_NAME ?? "-"));
        const key = `${name}|${roundCoord(lat)}|${roundCoord(lng)}`;
        const existing = grouped.get(key);
        if (existing) existing.species.add(speciesName);
        else {
          grouped.set(key, {
            id: presenceObjectId(PRESENCE_OBJECT_ID.BC, id),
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
      { error: "Failed to load B.C. fish presence" },
      { status: 502 },
    );
  }
}
