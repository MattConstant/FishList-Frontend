import { NextRequest, NextResponse } from "next/server";
import { FISH_VIEW_MAX_SPAN_DEG, fishEnvelope, readFishBounds, rejectFishView } from "@/app/api/geohub/fish-view";
import { speciesLikeWhere } from "@/lib/map/ara-fish";
import { titleCase, UNKNOWN_NAME } from "@/lib/map/map-format";
import { PRESENCE_OBJECT_ID, presenceObjectId } from "@/lib/map/record-ids";

export const runtime = "nodejs";

/**
 * Nova Scotia freshwater fish distribution records.
 * @see https://services.arcgis.com/9PtzeAadJyclx9t7/arcgis/rest/services/NS_Freshwater_Fish_Species_Distribu/FeatureServer/0
 */
const LAYER =
  "https://services.arcgis.com/9PtzeAadJyclx9t7/arcgis/rest/services/NS_Freshwater_Fish_Species_Distribu/FeatureServer/0/query";

const PAGE = 2000;
const MAX_TOTAL = 4000;

function roundCoord(n: number): number {
  return Math.round(n * 1e4) / 1e4;
}

export async function GET(req: NextRequest) {
  const box = readFishBounds(req);
  const rejected = rejectFishView(box);
  if (rejected) return rejected;

  const species = (req.nextUrl.searchParams.get("species") ?? "")
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
  const where = speciesLikeWhere(species, "SPECIES_COMMON_NAME", { upper: true });
  const geometry = fishEnvelope(box);

  const grouped = new Map<
    string,
    { id: number; name: string; species: Set<string>; lat: number; lng: number }
  >();

  try {
    let offset = 0;
    let hasMore = true;
    let scanned = 0;
    while (hasMore && scanned < MAX_TOTAL) {
      const params = new URLSearchParams({
        f: "json",
        where,
        returnGeometry: "true",
        outFields: "OBJECTID,NAME,SPECIES_COMMON_NAME",
        outSR: "4326",
        inSR: "4326",
        geometry,
        geometryType: "esriGeometryEnvelope",
        spatialRel: "esriSpatialRelIntersects",
        resultRecordCount: String(PAGE),
        resultOffset: String(offset),
      });
      const res = await fetch(`${LAYER}?${params.toString()}`, {
        headers: { Accept: "application/json" },
        next: { revalidate: 0 },
      });
      if (!res.ok) {
        return NextResponse.json(
          { error: "Nova Scotia fish layer request failed", status: res.status },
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
          { error: data.error.message ?? "Nova Scotia fish layer error" },
          { status: 502 },
        );
      }
      const feats = data.features ?? [];
      scanned += feats.length;
      for (const f of feats) {
        const id = f.attributes.OBJECTID;
        const lat = f.geometry?.y;
        const lng = f.geometry?.x;
        if (typeof id !== "number" || typeof lat !== "number" || typeof lng !== "number") {
          continue;
        }
        const speciesName = titleCase(String(f.attributes.SPECIES_COMMON_NAME ?? ""));
        if (!speciesName) continue;
        const name = titleCase(String(f.attributes.NAME ?? UNKNOWN_NAME));
        const key = `${name}|${roundCoord(lat)}|${roundCoord(lng)}`;
        const existing = grouped.get(key);
        if (existing) existing.species.add(speciesName);
        else {
          grouped.set(key, {
            id: presenceObjectId(PRESENCE_OBJECT_ID.NS, id),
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
      { error: "Failed to load Nova Scotia fish presence" },
      { status: 502 },
    );
  }
}
