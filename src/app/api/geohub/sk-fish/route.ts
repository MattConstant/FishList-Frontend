import { NextRequest, NextResponse } from "next/server";
import { FISH_VIEW_MAX_SPAN_DEG, fishEnvelope, readFishBounds, rejectFishView } from "@/app/api/geohub/fish-view";
import { speciesLikeWhere } from "@/lib/map/ara-fish";
import { titleCase, UNKNOWN_NAME } from "@/lib/map/map-format";
import { PRESENCE_OBJECT_ID, presenceObjectId } from "@/lib/map/record-ids";

export const runtime = "nodejs";

/**
 * Saskatchewan fish atlas (species table) joined to fisheries waterbody points.
 * @see https://gis.saskatchewan.ca/arcgis/rest/services/Fisheries/FeatureServer
 */
const SERVICE =
  "https://gis.saskatchewan.ca/arcgis/rest/services/Fisheries/FeatureServer";

const POINT_LAYERS = [0, 1, 2] as const;
const PAGE = 2000;
const MAX_TOTAL = 4000;

type Waterbody = { id: number; name: string; lat: number; lng: number };

async function waterbodiesInView(
  geometry: string,
): Promise<Map<string, Waterbody>> {
  const byCode = new Map<string, Waterbody>();
  for (const layer of POINT_LAYERS) {
    let offset = 0;
    let hasMore = true;
    while (hasMore && byCode.size < MAX_TOTAL) {
      const params = new URLSearchParams({
        f: "json",
        where: "1=1",
        returnGeometry: "true",
        outFields: "OBJECTID,LOCATIONID,NAME",
        outSR: "4326",
        inSR: "4326",
        geometry,
        geometryType: "esriGeometryEnvelope",
        spatialRel: "esriSpatialRelIntersects",
        resultRecordCount: String(PAGE),
        resultOffset: String(offset),
      });
      const res = await fetch(`${SERVICE}/${layer}/query?${params.toString()}`, {
        headers: { Accept: "application/json" },
        next: { revalidate: 0 },
      });
      if (!res.ok) throw new Error(`Saskatchewan lakes responded ${res.status}`);
      const data = (await res.json()) as {
        features?: {
          attributes: {
            OBJECTID?: number;
            LOCATIONID?: string | null;
            NAME?: string | null;
          };
          geometry?: { x?: number; y?: number };
        }[];
        exceededTransferLimit?: boolean;
        error?: { message?: string };
      };
      if (data.error) throw new Error(data.error.message ?? "Saskatchewan lakes error");
      const feats = data.features ?? [];
      for (const f of feats) {
        const code = f.attributes.LOCATIONID?.trim();
        const lat = f.geometry?.y;
        const lng = f.geometry?.x;
        const id = f.attributes.OBJECTID;
        if (!code || typeof lat !== "number" || typeof lng !== "number") continue;
        if (typeof id !== "number" || byCode.has(code)) continue;
        byCode.set(code, {
          id,
          name: titleCase(f.attributes.NAME?.trim() || UNKNOWN_NAME),
          lat,
          lng,
        });
      }
      hasMore = data.exceededTransferLimit === true && feats.length === PAGE;
      offset += PAGE;
    }
  }
  return byCode;
}

export async function GET(req: NextRequest) {
  const box = readFishBounds(req);
  const rejected = rejectFishView(box);
  if (rejected) return rejected;

  const species = (req.nextUrl.searchParams.get("species") ?? "")
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
  const matched = speciesLikeWhere(species, "S_PRIMARY_COMMON_NAME", { upper: true });
  const speciesWhere =
    matched === "1=0"
      ? matched
      : `${matched} AND UPPER(S_PRIMARY_COMMON_NAME) NOT LIKE '%EXTIRPATED%'`;
  const geometry = fishEnvelope(box);
  try {
    const waters = await waterbodiesInView(geometry);
    const codes = [...waters.keys()];
    const grouped = new Map<
      string,
      { id: number; name: string; species: Set<string>; lat: number; lng: number }
    >();

    for (let i = 0; i < codes.length; i += 75) {
      const group = codes.slice(i, i + 75);
      const list = group.map((c) => `'${c.replace(/'/g, "''")}'`).join(",");
      const params = new URLSearchParams({
        f: "json",
        where: `${speciesWhere} AND NRCANCODE IN (${list})`,
        outFields: "OBJECTID,S_PRIMARY_COMMON_NAME,NRCANCODE",
        returnGeometry: "false",
        resultRecordCount: String(PAGE),
      });
      const res = await fetch(`${SERVICE}/3/query?${params.toString()}`, {
        headers: { Accept: "application/json" },
        next: { revalidate: 0 },
      });
      if (!res.ok) {
        return NextResponse.json(
          { error: "Saskatchewan fish layer request failed", status: res.status },
          { status: 502 },
        );
      }
      const data = (await res.json()) as {
        features?: {
          attributes: {
            OBJECTID?: number;
            S_PRIMARY_COMMON_NAME?: string | null;
            NRCANCODE?: string | null;
          };
        }[];
        error?: { message?: string };
      };
      if (data.error) {
        return NextResponse.json(
          { error: data.error.message ?? "Saskatchewan fish layer error" },
          { status: 502 },
        );
      }
      for (const f of data.features ?? []) {
        const code = f.attributes.NRCANCODE?.trim();
        if (!code) continue;
        const water = waters.get(code);
        if (!water) continue;
        const speciesName = titleCase(String(f.attributes.S_PRIMARY_COMMON_NAME ?? ""));
        if (!speciesName) continue;
        const existing = grouped.get(code);
        if (existing) existing.species.add(speciesName);
        else {
          grouped.set(code, {
            id: presenceObjectId(PRESENCE_OBJECT_ID.SK, water.id),
            name: water.name,
            species: new Set([speciesName]),
            lat: water.lat,
            lng: water.lng,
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
      { error: "Failed to load Saskatchewan fish presence" },
      { status: 502 },
    );
  }
}
