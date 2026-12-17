import { NextRequest, NextResponse } from "next/server";
import { FISH_VIEW_MAX_SPAN_DEG, fishEnvelope, readFishBounds, rejectFishView } from "@/app/api/geohub/fish-view";
import { titleCase, UNKNOWN_NAME } from "@/lib/map/map-format";
import { PRESENCE_OBJECT_ID, presenceObjectId } from "@/lib/map/record-ids";

export const runtime = "nodejs";

/**
 * Prince Edward Island angling watersheds (brook trout, rainbow trout).
 * Pins use the watershed centroid.
 */
const LAYERS: { url: string; species: string; key: string }[] = [
  {
    url: "https://services9.arcgis.com/zow9Ot3ujGSyJI3C/arcgis/rest/services/All_Brook_Trout/FeatureServer/0/query",
    species: "Brook Trout",
    key: "brook_trout",
  },
  {
    url: "https://services9.arcgis.com/zow9Ot3ujGSyJI3C/arcgis/rest/services/All_Rainbow_Trout/FeatureServer/0/query",
    species: "Rainbow Trout",
    key: "rainbow_trout",
  },
];

export async function GET(req: NextRequest) {
  const box = readFishBounds(req);
  const rejected = rejectFishView(box);
  if (rejected) return rejected;

  const wanted = new Set(
    (req.nextUrl.searchParams.get("species") ?? "")
      .split(",")
      .map((v) => v.trim())
      .filter(Boolean),
  );
  const layers = LAYERS.filter((layer) => wanted.has(layer.key));
  if (layers.length === 0) {
    return NextResponse.json({ features: [], tooWide: false, maxSpanDeg: FISH_VIEW_MAX_SPAN_DEG });
  }

  const geometry = fishEnvelope(box);

  const grouped = new Map<
    string,
    { id: number; name: string; species: Set<string>; lat: number; lng: number }
  >();

  try {
    for (const layer of layers) {
      const params = new URLSearchParams({
        f: "json",
        where: "1=1",
        geometry,
        geometryType: "esriGeometryEnvelope",
        inSR: "4326",
        spatialRel: "esriSpatialRelIntersects",
        outFields: "OBJECTID,WATERSHED",
        returnGeometry: "false",
        returnCentroid: "true",
        outSR: "4326",
        resultRecordCount: "500",
      });
      const res = await fetch(`${layer.url}?${params.toString()}`, {
        headers: { Accept: "application/json" },
        next: { revalidate: 0 },
      });
      if (!res.ok) {
        return NextResponse.json(
          { error: "Prince Edward Island fish layer request failed", status: res.status },
          { status: 502 },
        );
      }
      const data = (await res.json()) as {
        features?: {
          attributes: { OBJECTID?: number; WATERSHED?: string | null };
          centroid?: { x?: number; y?: number };
        }[];
        error?: { message?: string };
      };
      if (data.error) {
        return NextResponse.json(
          { error: data.error.message ?? "Prince Edward Island fish layer error" },
          { status: 502 },
        );
      }
      for (const f of data.features ?? []) {
        const id = f.attributes.OBJECTID;
        const lat = f.centroid?.y;
        const lng = f.centroid?.x;
        if (typeof id !== "number" || typeof lat !== "number" || typeof lng !== "number") {
          continue;
        }
        const name = titleCase(f.attributes.WATERSHED?.trim() || UNKNOWN_NAME);
        const key = `${name}|${lat.toFixed(3)}|${lng.toFixed(3)}`;
        const existing = grouped.get(key);
        if (existing) existing.species.add(layer.species);
        else {
          grouped.set(key, {
            id: presenceObjectId(PRESENCE_OBJECT_ID.PE, id),
            name,
            species: new Set([layer.species]),
            lat,
            lng,
          });
        }
      }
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
      { error: "Failed to load Prince Edward Island fish presence" },
      { status: 502 },
    );
  }
}
