import { NextRequest, NextResponse } from "next/server";
import { FISH_VIEW_MAX_SPAN_DEG, fishEnvelope, readFishBounds, rejectFishView } from "@/app/api/geohub/fish-view";
import { titleCase, UNKNOWN_NAME } from "@/lib/map/map-format";
import { PRESENCE_OBJECT_ID, presenceObjectId } from "@/lib/map/record-ids";

export const runtime = "nodejs";

/**
 * New Brunswick regulated trout and smallmouth waterbodies.
 * @see https://gis-erd-der.gnb.ca/gisserver/rest/services/Fishing_Regs_Site/Rivers_Lakes/MapServer
 */
const SERVICE =
  "https://gis-erd-der.gnb.ca/gisserver/rest/services/Fishing_Regs_Site/Rivers_Lakes/MapServer";

const PAGE = 500;
const MAX_TOTAL = 1500;

const LAYERS: { id: number; species: string; key: string }[] = [
  { id: 8, species: "Brook Trout", key: "brook_trout" },
  { id: 6, species: "Smallmouth Bass", key: "smallmouth_bass" },
];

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
      let offset = 0;
      let hasMore = true;
      let scanned = 0;
      while (hasMore && scanned < MAX_TOTAL) {
        const params = new URLSearchParams({
          f: "json",
          where: "1=1",
          geometry,
          geometryType: "esriGeometryEnvelope",
          inSR: "4326",
          spatialRel: "esriSpatialRelIntersects",
          outFields: "OBJECTID,NAME1",
          returnGeometry: "true",
          outSR: "4326",
          maxAllowableOffset: "0.02",
          geometryPrecision: "4",
          resultRecordCount: String(PAGE),
          resultOffset: String(offset),
        });
        const res = await fetch(`${SERVICE}/${layer.id}/query?${params.toString()}`, {
          headers: { Accept: "application/json" },
          next: { revalidate: 0 },
        });
        if (!res.ok) {
          return NextResponse.json(
            { error: "New Brunswick fish layer request failed", status: res.status },
            { status: 502 },
          );
        }
        const data = (await res.json()) as {
          features?: {
            attributes: { OBJECTID?: number; NAME1?: string | null };
            geometry?: { rings?: number[][][] };
          }[];
          exceededTransferLimit?: boolean;
          error?: { message?: string };
        };
        if (data.error) {
          return NextResponse.json(
            { error: data.error.message ?? "New Brunswick fish layer error" },
            { status: 502 },
          );
        }
        const feats = data.features ?? [];
        scanned += feats.length;
        for (const f of feats) {
          const id = f.attributes.OBJECTID;
          const center = ringCenter(f.geometry?.rings?.[0] ?? []);
          if (typeof id !== "number" || !center) continue;
          const name = titleCase(f.attributes.NAME1?.trim() || UNKNOWN_NAME);
          const key = `${name}|${center.lat.toFixed(3)}|${center.lng.toFixed(3)}`;
          const existing = grouped.get(key);
          if (existing) existing.species.add(layer.species);
          else {
            grouped.set(key, {
              id: presenceObjectId(PRESENCE_OBJECT_ID.NB, id),
              name,
              species: new Set([layer.species]),
              lat: center.lat,
              lng: center.lng,
            });
          }
        }
        hasMore = data.exceededTransferLimit === true && feats.length === PAGE;
        offset += PAGE;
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
      { error: "Failed to load New Brunswick fish presence" },
      { status: 502 },
    );
  }
}
