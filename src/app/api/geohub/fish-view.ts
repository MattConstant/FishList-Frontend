import { NextRequest, NextResponse } from "next/server";

/** Wider than this and a query would pull a random slice of a whole province. */
export const FISH_VIEW_MAX_SPAN_DEG = 2.25;

export type FishBounds = {
  south: number;
  west: number;
  north: number;
  east: number;
};

export function readFishBounds(req: NextRequest): FishBounds {
  const p = req.nextUrl.searchParams;
  return {
    south: Number.parseFloat(p.get("south") ?? ""),
    west: Number.parseFloat(p.get("west") ?? ""),
    north: Number.parseFloat(p.get("north") ?? ""),
    east: Number.parseFloat(p.get("east") ?? ""),
  };
}

/** Null when the box is usable. */
export function rejectFishView(box: FishBounds): NextResponse | null {
  const { south, west, north, east } = box;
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
  if (Math.max(north - south, east - west) > FISH_VIEW_MAX_SPAN_DEG) {
    return NextResponse.json({
      features: [],
      tooWide: true,
      maxSpanDeg: FISH_VIEW_MAX_SPAN_DEG,
    });
  }
  return null;
}

export function fishEnvelope(box: FishBounds): string {
  return JSON.stringify({
    xmin: box.west,
    ymin: box.south,
    xmax: box.east,
    ymax: box.north,
    spatialReference: { wkid: 4326 },
  });
}
