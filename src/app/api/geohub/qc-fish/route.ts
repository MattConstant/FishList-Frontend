import { NextRequest, NextResponse } from "next/server";
import { FISH_VIEW_MAX_SPAN_DEG } from "@/app/api/geohub/fish-view";
import { ARA_FILTER_SUMMARY_NAMES, type AraSpeciesFilter } from "@/lib/map/ara-fish";
import { PRESENCE_OBJECT_ID } from "@/lib/map/record-ids";

export const runtime = "nodejs";

/**
 * Quebec MELCCFP Guide de consommation du poisson — sample sites (points).
 * Species + hydronyme + lat/lng. Not a full ARA inventory, but the public live layer.
 * @see https://geo.environnement.gouv.qc.ca/serveur/rest/services/Hosted/Guide_poisson_listes/FeatureServer/3
 */
const QC_LAYER =
  "https://geo.environnement.gouv.qc.ca/serveur/rest/services/Hosted/Guide_poisson_listes/FeatureServer/3/query";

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
        return `nom_anglais LIKE '%${esc}%'`;
      })
      .join(" OR ");
    parts.push(`(${clause})`);
  }
  if (parts.length === 0) {
    return "1=0";
  }
  return `(${parts.join(" OR ")})`;
}

function roundCoord(n: number): number {
  return Math.round(n * 1e4) / 1e4;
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
    returnGeometry: "true",
    outFields: "objectid,hydronyme,nom_anglais",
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

      const res = await fetch(`${QC_LAYER}?${params.toString()}`, {
        headers: { Accept: "application/json" },
        next: { revalidate: 0 },
      });
      if (!res.ok) {
        return NextResponse.json(
          { error: "Quebec fish layer request failed", status: res.status },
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
          { error: data.error.message ?? "Quebec fish layer error" },
          { status: 502 },
        );
      }
      const feats = data.features ?? [];
      scanned += feats.length;
      for (const f of feats) {
        const a = f.attributes;
        const id = a.objectid;
        if (typeof id !== "number") continue;
        const lat =
          typeof f.geometry?.y === "number"
            ? f.geometry.y
            : typeof a.latitude === "number"
              ? a.latitude
              : NaN;
        const lng =
          typeof f.geometry?.x === "number"
            ? f.geometry.x
            : typeof a.longitude === "number"
              ? a.longitude
              : NaN;
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
        const speciesName = String(a.nom_anglais ?? "").trim();
        if (!speciesName) continue;
        const name = String(a.hydronyme ?? "-");
        const key = `${name}|${roundCoord(lat)}|${roundCoord(lng)}`;
        const existing = grouped.get(key);
        if (existing) {
          existing.species.add(speciesName);
        } else {
          grouped.set(key, {
            id: PRESENCE_OBJECT_ID.QC + id,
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

    const features = [...grouped.values()].map((g) => ({
      id: g.id,
      name: g.name,
      species: [...g.species].join(", "),
      lat: g.lat,
      lng: g.lng,
    }));

    return NextResponse.json({
      features,
      tooWide: false,
      maxSpanDeg: FISH_VIEW_MAX_SPAN_DEG,
    });
  } catch {
    return NextResponse.json(
      { error: "Failed to load Quebec fish presence" },
      { status: 502 },
    );
  }
}
