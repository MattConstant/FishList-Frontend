"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import "leaflet.markercluster/dist/MarkerCluster.css";
import "leaflet.markercluster/dist/MarkerCluster.Default.css";
import "leaflet.markercluster";
import type { FishEntryPayload } from "@/lib/api";
import { waterbodyGroupKey, type WaterbodyGroup } from "@/lib/map/geohub";
import { refineLakePin } from "@/lib/map/lake-geocode";
import { trackUsage } from "@/lib/usage-tracking";
import type { AraMapPoint, AraViewport } from "@/lib/map/ara-fish";
import {
  LIO_BATHYMETRY_FEATURE_LAYER_URL,
  LIO_BATHYMETRY_MIN_ZOOM,
} from "@/lib/map/lio-bathymetry";
import {
  MB_BATHYMETRY_MIN_ZOOM,
  MB_BATHYMETRY_VECTOR_TILE_URL,
} from "@/lib/map/manitoba-bathymetry";
import {
  BC_BATHYMETRY_LAYER_ID,
  BC_BATHYMETRY_MAPSERVER_URL,
  BC_BATHYMETRY_MIN_ZOOM,
} from "@/lib/map/bc-bathymetry";
import {
  NB_BATHYMETRY_LAYER_ID,
  NB_BATHYMETRY_MAPSERVER_URL,
  NB_BATHYMETRY_MIN_ZOOM,
} from "@/lib/map/nb-bathymetry";
import type { FavoriteSpot } from "@/lib/map/map-favorites";
import type { CampSpotResponse } from "@/lib/api";
import type { PublicCatchRegion } from "@/lib/map/public-catch-regions";
import type { ProvinceMapFrame } from "@/lib/map/stocking-provinces";

const ONTARIO_CENTER: [number, number] = [51, -85];
/** SW / NE corners — initial view frames the province on any screen size. */
const ONTARIO_BOUNDS: L.LatLngBoundsExpression = [
  [41.6, -95.2],
  [57.0, -74.0],
];
const DEFAULT_ZOOM = 6;

/** GeoJSON-ish contour feature from esri-leaflet `createfeature` / `removefeature`. */
type BathyContourFeature = {
  id?: number | string;
  properties?: { DEPTH?: number | string; OBJECTID?: number; [k: string]: unknown };
  geometry?: {
    type?: string;
    coordinates?: unknown;
  };
};

function bathyFeatureKey(f: BathyContourFeature): string | number | null {
  if (f.id != null && f.id !== "") return f.id;
  const oid = f.properties?.OBJECTID;
  return oid != null ? oid : null;
}

function bathyLabelLatLng(f: BathyContourFeature): L.LatLng | null {
  const g = f.geometry;
  const coords = g?.coordinates;
  if (!coords || !g?.type) return null;

  if (g.type === "LineString" && Array.isArray(coords)) {
    const c = coords as [number, number][];
    if (c.length === 0) return null;
    const mid = Math.floor(c.length / 2);
    return L.latLng(c[mid][1], c[mid][0]);
  }

  if (g.type === "MultiLineString" && Array.isArray(coords)) {
    const lines = coords as [number, number][][];
    let best: [number, number][] | null = null;
    let bestLen = 0;
    for (const line of lines) {
      if (line.length > bestLen) {
        bestLen = line.length;
        best = line;
      }
    }
    if (!best?.length) return null;
    const mid = Math.floor(best.length / 2);
    return L.latLng(best[mid][1], best[mid][0]);
  }

  if (g.type === "Polygon" && Array.isArray(coords)) {
    const ring = coords[0] as [number, number][] | undefined;
    if (!ring?.length) return null;
    const mid = Math.floor(ring.length / 2);
    return L.latLng(ring[mid][1], ring[mid][0]);
  }

  return null;
}

/** LIO `DEPTH` is in metres; labels show US feet. */
const METERS_TO_FEET = 3.280839895013123;

function bathyDepthLabelText(depth: unknown): string | null {
  const meters =
    typeof depth === "number"
      ? depth
      : typeof depth === "string"
        ? parseFloat(depth)
        : NaN;
  if (!Number.isFinite(meters)) return null;
  const ft = meters * METERS_TO_FEET;
  const rounded = Math.round(ft * 10) / 10;
  const s = Number.isInteger(rounded) ? String(Math.round(rounded)) : rounded.toFixed(1);
  return `${s} ft`;
}

function bathyDepthDivIcon(text: string): L.DivIcon {
  const safe = text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
  return L.divIcon({
    className: "map-page__bathy-depth",
    html: `<span>${safe}</span>`,
    iconSize: [1, 1],
    iconAnchor: [0, 0],
  });
}

/** Same fish silhouette as stocking markers; only {@link bodyFill} changes for catches vs stocking. */
const FISH_BODY_PATH =
  "M12 4C7 4 2 8 1 12c1 4 6 8 11 8 2-1.5 3.5-3 4.5-4.5L21 18l-1-6 1-6-4.5 2.5C15.5 7 14 5.5 12 4z";

function fishMarkerDataUrl(bodyFill: string): string {
  return `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="28" height="28">` +
      `<path fill="${bodyFill}" stroke="#fff" stroke-width="1.2" d="${FISH_BODY_PATH}"/>` +
      `<circle cx="7" cy="11.5" r="1.2" fill="#fff"/>` +
      `</svg>`,
  )}`;
}

/** Stocking lakes - sky blue (original inline asset). */
const FISH_SVG_STOCKING = fishMarkerDataUrl("#0369a1");
/** ARA (species presence) - emerald, distinct from stocking. */
const FISH_SVG_ARA = fishMarkerDataUrl("#059669");

const FAVORITE_HEART_ICON = L.icon({
  iconUrl: `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="28" height="28">` +
      `<path fill="#f43f5e" stroke="#fff" stroke-width="1.2" d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/>` +
      `</svg>`,
  )}`,
  iconSize: [28, 28],
  iconAnchor: [14, 14],
  popupAnchor: [0, -12],
});

function fishIcon(): L.Icon {
  return L.icon({
    iconUrl: FISH_SVG_STOCKING,
    iconSize: [28, 28],
    iconAnchor: [14, 14],
    popupAnchor: [0, -14],
  });
}

function araFishIcon(): L.Icon {
  return L.icon({
    iconUrl: FISH_SVG_ARA,
    iconSize: [24, 24],
    iconAnchor: [12, 12],
    popupAnchor: [0, -10],
  });
}

/**
 * Cluster icon for stocking (blue) / presence (green) so zoomed-out groups
 * stay visually distinct instead of default numbered circles.
 */
function fishClusterDivIcon(
  kind: "stocking" | "presence",
  count: number,
): L.DivIcon {
  const src = kind === "stocking" ? FISH_SVG_STOCKING : FISH_SVG_ARA;
  const size = 24;
  const badge = count > 1 ? `<b>${count > 99 ? "99+" : count}</b>` : "";
  return L.divIcon({
    className: "map-page__fish-cluster-wrap",
    html:
      `<span class="map-page__fish-cluster map-page__fish-cluster--${kind}">` +
      `<img src="${src}" alt=""/>${badge}</span>`,
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
    popupAnchor: [0, -size / 2 - 2],
  });
}

/** {@link /public/catch.png} - raw image, centered on the coordinates. */
function catchPinIcon(): L.Icon {
  return L.icon({
    iconUrl: "/catch.png",
    iconSize: [26, 26],
    iconAnchor: [13, 13],
    popupAnchor: [0, -12],
  });
}

/**
 * Catch icon with an optional count badge for the anonymous (logged-out) catch regions layer.
 * Also used as the cluster icon with the summed count when zoomed out.
 */
function anonCatchDivIcon(count: number, cluster: boolean): L.DivIcon {
  const size = cluster ? 34 : 26;
  const badge = count > 1 ? `<b>${count > 99 ? "99+" : count}</b>` : "";
  return L.divIcon({
    className: "map-page__anon-catch-wrap",
    html:
      `<span class="map-page__anon-catch${cluster ? " map-page__anon-catch--cluster" : ""}">` +
      `<img src="/catch.png" alt=""/>${badge}</span>`,
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
    popupAnchor: [0, -size / 2 - 2],
  });
}

/** {@link /public/camp.png} - raw image, centered on the coordinates. */
function campPinIcon(): L.Icon {
  return L.icon({
    iconUrl: "/camp.png",
    iconSize: [30, 30],
    iconAnchor: [15, 15],
    popupAnchor: [0, -14],
  });
}

const FORECAST_PIN_SVG =
  `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 36" width="32" height="38">` +
    `<path d="M12 0C5.4 0 0 5.2 0 11.6 0 20.4 12 36 12 36s12-15.6 12-24.4C24 5.2 18.6 0 12 0z" fill="#0ea5e9" stroke="#fff" stroke-width="1.5"/>` +
    `<circle cx="12" cy="11.5" r="4.5" fill="#fff"/>` +
    `</svg>`,
  )}`;

function forecastPinIcon(): L.Icon {
  return L.icon({
    iconUrl: FORECAST_PIN_SVG,
    iconSize: [32, 38],
    iconAnchor: [16, 38],
    popupAnchor: [0, -36],
  });
}

const SEARCH_PIN_SVG =
  `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 36" width="32" height="38">` +
    `<path d="M12 0C5.4 0 0 5.2 0 11.6 0 20.4 12 36 12 36s12-15.6 12-24.4C24 5.2 18.6 0 12 0z" fill="#7c3aed" stroke="#fff" stroke-width="1.5"/>` +
    `<circle cx="12" cy="11.5" r="4.5" fill="#fff"/>` +
    `</svg>`,
  )}`;

function searchPinIcon(): L.Icon {
  return L.icon({
    iconUrl: SEARCH_PIN_SVG,
    iconSize: [32, 38],
    iconAnchor: [16, 38],
    popupAnchor: [0, -36],
  });
}

const AI_SPOT_PIN_SVG =
  `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 36" width="32" height="38">` +
    `<path d="M12 0C5.4 0 0 5.2 0 11.6 0 20.4 12 36 12 36s12-15.6 12-24.4C24 5.2 18.6 0 12 0z" fill="#d97706" stroke="#fff" stroke-width="1.5"/>` +
    `<circle cx="12" cy="11.5" r="4.5" fill="#fff"/>` +
    `</svg>`,
  )}`;

function aiSpotPinIcon(): L.Icon {
  return L.icon({
    iconUrl: AI_SPOT_PIN_SVG,
    iconSize: [30, 36],
    iconAnchor: [15, 36],
    popupAnchor: [0, -34],
  });
}

function areaCornerHandleIcon(): L.DivIcon {
  return L.divIcon({
    className: "map-page__area-handle-wrap",
    html: `<span class="map-page__area-handle"></span>`,
    iconSize: [22, 22],
    iconAnchor: [11, 11],
  });
}

function areaBoundsFromTap(
  map: L.Map,
  center: L.LatLng,
  previous: AraViewport | null,
): AraViewport {
  if (previous) {
    const latHalf = Math.max(0.004, (previous.north - previous.south) / 2);
    const lngHalf = Math.max(0.004, (previous.east - previous.west) / 2);
    return {
      south: center.lat - latHalf,
      north: center.lat + latHalf,
      west: center.lng - lngHalf,
      east: center.lng + lngHalf,
    };
  }
  // Compact default on phones (~12% of the visible map).
  const view = map.getBounds();
  const latHalf = Math.max(
    0.003,
    Math.min((view.getNorth() - view.getSouth()) * 0.06, 0.045),
  );
  const lngHalf = Math.max(
    0.004,
    Math.min((view.getEast() - view.getWest()) * 0.06, 0.055),
  );
  return {
    south: center.lat - latHalf,
    north: center.lat + latHalf,
    west: center.lng - lngHalf,
    east: center.lng + lngHalf,
  };
}

/** AI fishing structure: outline path + optional midpoint for labeling. */
export type AiSpotMarker = {
  label: string;
  /** Structure outline (preferred). */
  path: { lat: number; lng: number }[];
  /** Midpoint / label anchor. */
  lat: number;
  lng: number;
};

export type CatchMapMarker = {
  lat: number;
  lng: number;
  accountId: number;
  username: string;
  locationName: string;
  catches: {
    species: string;
    quantity?: number;
    imageUrl?: string;
    fishDetails?: FishEntryPayload[];
  }[];
};

/** Localized strings for the anonymous catch pins; "{{n}}" is replaced with the catch count. */
export type AnonCatchLabels = {
  tooltipOne: string;
  tooltipMany: string;
  popupTitle: string;
  popupBodyOne: string;
  popupBody: string;
  popupCta: string;
};

const DEFAULT_ANON_CATCH_LABELS: AnonCatchLabels = {
  tooltipOne: "A catch was logged in this area",
  tooltipMany: "{{n}} catches logged in this area",
  popupTitle: "Anglers caught fish around here!",
  popupBodyOne: "A catch has been logged in this area.",
  popupBody: "{{n}} catches have been logged in this area.",
  popupCta: "Log in to view catches",
};

type AnonCatchMarkerOptions = L.MarkerOptions & { catchCount?: number };

type StockingMapProps = {
  groups: WaterbodyGroup[];
  activeSpecies: Set<string>;
  onMapClick?: (lat: number, lng: number) => void;
  placing?: boolean;
  /** Forecast pin (click-to-forecast); details render in the parent bottom sheet. */
  forecastPin?: { lat: number; lng: number } | null;
  catchMarkers?: CatchMapMarker[];
  catchScope?: "all" | "friends" | "mine";
  friendIds?: Set<number>;
  currentUserId?: number;
  /** Anonymized public catch regions for logged-out visitors (clustered when zoomed out). */
  anonCatchRegions?: PublicCatchRegion[];
  anonCatchLabels?: AnonCatchLabels;
  /** Stocking marker clicked - open lake detail in parent UI (no Leaflet popup). */
  onStockingLakeClick?: (payload: {
    group: WaterbodyGroup;
    lat: number;
    lng: number;
  }) => void;
  /** ARA (MNRF aquatic resource) species presence - not stocking events. */
  araMarkers?: AraMapPoint[];
  /** Species-presence (green fish) marker clicked - open presence detail in parent UI. */
  onAraMarkerClick?: (payload: AraMapPoint) => void;
  /** Fires when the map is ready or the user stops panning/zooming (for viewport loading). */
  onViewportChange?: (bounds: AraViewport) => void;
  /** Aerial (Esri World Imagery) vs default street map. */
  satelliteImagery?: boolean;
  /** User-searched waterbody pin (independent from stocking layers). */
  searchPin?: { lat: number; lng: number; label?: string } | null;
  /** Depth contours; appears when zoomed in. */
  bathymetryEnabled?: boolean;
  bathymetryOntario?: boolean;
  bathymetryManitoba?: boolean;
  bathymetryBc?: boolean;
  bathymetryNewBrunswick?: boolean;
  /** Locally saved favorite spots (heart on map at rounded coords). */
  favoriteSpots?: FavoriteSpot[];
  /** Heart marker clicked - open the same detail flow as a lake/forecast tap at this spot. */
  onFavoriteSpotClick?: (spot: FavoriteSpot) => void;
  /** Camp spots to render as their own map layer. */
  campSpots?: CampSpotResponse[];
  campVisible?: boolean;
  /** Camp marker clicked - open details in the parent UI (no Leaflet popup). */
  onCampMarkerClick?: (camp: CampSpotResponse, lat: number, lng: number) => void;
  /** Draw / resize a selection box for AI area fishing spots. */
  areaSelectMode?: boolean;
  /**
   * When true (or while holding Shift), the next drag draws a box.
   * Otherwise the map pans normally. On phones, tap also places a box.
   */
  areaDrawArmed?: boolean;
  onAreaDrawArmedChange?: (armed: boolean) => void;
  areaBounds?: AraViewport | null;
  onAreaBoundsChange?: (bounds: AraViewport | null) => void;
  /** AI-suggested fishing spots highlighted on the map. */
  aiSpots?: AiSpotMarker[];
  /**
   * When revision bumps (province toggle), fit the map to that province’s
   * frame — or the union of frames when several provinces are enabled.
   */
  viewFrame?: { frame: ProvinceMapFrame; revision: number } | null;
};

export default function StockingMap({
  groups,
  activeSpecies,
  onMapClick,
  placing,
  forecastPin = null,
  catchMarkers = [],
  catchScope = "all",
  friendIds = new Set<number>(),
  currentUserId,
  anonCatchRegions = [],
  anonCatchLabels,
  onStockingLakeClick,
  araMarkers = [],
  onAraMarkerClick,
  onViewportChange,
  satelliteImagery = false,
  searchPin = null,
  bathymetryEnabled = false,
  bathymetryOntario = false,
  bathymetryManitoba = false,
  bathymetryBc = false,
  bathymetryNewBrunswick = false,
  favoriteSpots = [],
  onFavoriteSpotClick,
  campSpots = [],
  campVisible = true,
  onCampMarkerClick,
  areaSelectMode = false,
  areaDrawArmed = false,
  onAreaDrawArmedChange,
  areaBounds = null,
  onAreaBoundsChange,
  aiSpots = [],
  viewFrame = null,
}: StockingMapProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const osmTileRef = useRef<L.TileLayer | null>(null);
  const satTileRef = useRef<L.TileLayer | null>(null);
  const forecastMarkerRef = useRef<L.Marker | null>(null);
  const searchMarkerRef = useRef<L.Marker | null>(null);
  const clusterRef = useRef<L.MarkerClusterGroup | null>(null);
  const araLayerRef = useRef<L.MarkerClusterGroup | null>(null);
  const favoriteLayerRef = useRef<L.LayerGroup | null>(null);
  const campLayerRef = useRef<L.LayerGroup | null>(null);
  const anonLayerRef = useRef<L.MarkerClusterGroup | null>(null);
  const onCampMarkerClickRef = useRef(onCampMarkerClick);
  onCampMarkerClickRef.current = onCampMarkerClick;
  const onViewportChangeRef = useRef(onViewportChange);
  onViewportChangeRef.current = onViewportChange;
  /** Stocking markers by lake key - updated in place when geocode refines coords (avoids rebuilding cluster). */
  const stockingMarkerByKeyRef = useRef<Map<string, L.Marker>>(new Map());
  const userLayerRef = useRef<L.MarkerClusterGroup | null>(null);
  const onStockingLakeClickRef = useRef(onStockingLakeClick);
  onStockingLakeClickRef.current = onStockingLakeClick;
  const onAraMarkerClickRef = useRef(onAraMarkerClick);
  onAraMarkerClickRef.current = onAraMarkerClick;
  const onFavoriteSpotClickRef = useRef(onFavoriteSpotClick);
  onFavoriteSpotClickRef.current = onFavoriteSpotClick;
  const onAreaBoundsChangeRef = useRef(onAreaBoundsChange);
  onAreaBoundsChangeRef.current = onAreaBoundsChange;
  const onAreaDrawArmedChangeRef = useRef(onAreaDrawArmedChange);
  onAreaDrawArmedChangeRef.current = onAreaDrawArmedChange;
  const areaDrawArmedRef = useRef(areaDrawArmed);
  areaDrawArmedRef.current = areaDrawArmed;
  const areaBoundsRef = useRef(areaBounds);
  areaBoundsRef.current = areaBounds;
  const areaLayerRef = useRef<L.LayerGroup | null>(null);
  const aiSpotsLayerRef = useRef<L.LayerGroup | null>(null);
  const areaDrawingRef = useRef(false);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = L.map(containerRef.current, {
      center: ONTARIO_CENTER,
      zoom: DEFAULT_ZOOM,
      scrollWheelZoom: true,
      closePopupOnClick: true,
    });
    map.fitBounds(ONTARIO_BOUNDS, { padding: [28, 28], maxZoom: 7 });

    function onResize() {
      map.invalidateSize();
    }
    window.addEventListener("resize", onResize);

    function onEscapeKey(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      map.closePopup();
    }
    window.addEventListener("keydown", onEscapeKey);

    const osm = L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 18,
      attribution:
        '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    });
    const sat = L.tileLayer(
      "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
      {
        maxZoom: 19,
        attribution:
          'Tiles &copy; <a href="https://www.esri.com/">Esri</a>, ' +
            "Source: Esri, Maxar, Earthstar Geographics, and the GIS User Community",
      },
    );
    osmTileRef.current = osm;
    satTileRef.current = sat;
    if (satelliteImagery) {
      sat.addTo(map);
    } else {
      osm.addTo(map);
    }

    mapRef.current = map;

    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("keydown", onEscapeKey);
      osmTileRef.current = null;
      satTileRef.current = null;
      map.remove();
      mapRef.current = null;
      clusterRef.current = null;
      araLayerRef.current = null;
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- only initial basemap; toggles use effect below
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    const osm = osmTileRef.current;
    const sat = satTileRef.current;
    if (!map || !osm || !sat) return;
    if (satelliteImagery) {
      if (map.hasLayer(osm)) map.removeLayer(osm);
      if (!map.hasLayer(sat)) map.addLayer(sat);
    } else {
      if (map.hasLayer(sat)) map.removeLayer(sat);
      if (!map.hasLayer(osm)) map.addLayer(osm);
    }
  }, [satelliteImagery]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !viewFrame) return;
    const { frame } = viewFrame;
    map.fitBounds(frame.bounds, {
      padding: [28, 28],
      maxZoom: frame.maxZoom,
      animate: true,
    });
  }, [viewFrame]);

  const bathyLayerRef = useRef<L.Layer | null>(null);
  const bathyZoomHandlerRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    function detachBathymetry() {
      const m = mapRef.current;
      const lyr = bathyLayerRef.current;
      if (lyr && m?.hasLayer(lyr)) m.removeLayer(lyr);
      bathyLayerRef.current = null;
    }

    function clearBathyZoomHandlers() {
      const m = mapRef.current;
      const h = bathyZoomHandlerRef.current;
      if (h && m) {
        m.off("zoomend", h);
        m.off("zoom", h);
      }
      bathyZoomHandlerRef.current = null;
    }

    if (!bathymetryEnabled) {
      clearBathyZoomHandlers();
      detachBathymetry();
      return;
    }

    const showOntario = bathymetryOntario;
    const showManitoba = bathymetryManitoba;
    const showBc = bathymetryBc;
    const showNb = bathymetryNewBrunswick;
    let cancelled = false;

    void (async () => {
      const esri = await import("esri-leaflet");
      if (cancelled || !mapRef.current) return;

      const parts: L.Layer[] = [];
      const labelById = new Map<string | number, L.Marker>();
      const labelsLayer = L.layerGroup();

      function attachContours(
        url: string,
        fields: string[],
        depthProp: "DEPTH" | "CONTOUR_DEPTH_M",
      ) {
        const featureLayer = esri.featureLayer({
          url,
          fields,
          style() {
            return { color: "#ffaa00", weight: 1, opacity: 0.85, fill: false };
          },
        });

        featureLayer.on("createfeature", (e: L.LeafletEvent) => {
          if (cancelled) return;
          const f = (e as unknown as { feature: BathyContourFeature }).feature;
          const key = `${url}:${bathyFeatureKey(f)}`;
          const pos = bathyLabelLatLng(f);
          const text = bathyDepthLabelText(f.properties?.[depthProp]);
          if (pos == null || text == null) return;
          if (labelById.has(key)) return;

          const marker = L.marker(pos, {
            icon: bathyDepthDivIcon(text),
            interactive: false,
            zIndexOffset: 800,
          });
          marker.addTo(labelsLayer);
          labelById.set(key, marker);
        });

        featureLayer.on("removefeature", (e: L.LeafletEvent) => {
          const f = (e as unknown as { feature: BathyContourFeature }).feature;
          const key = `${url}:${bathyFeatureKey(f)}`;
          const marker = labelById.get(key);
          if (marker) {
            labelsLayer.removeLayer(marker);
            labelById.delete(key);
          }
        });

        parts.push(featureLayer);
      }

      if (showOntario) {
        attachContours(LIO_BATHYMETRY_FEATURE_LAYER_URL, ["OBJECTID", "DEPTH"], "DEPTH");
        parts.push(labelsLayer);
      }
      if (showBc) {
        const bcLayer = esri.dynamicMapLayer({
          url: BC_BATHYMETRY_MAPSERVER_URL,
          layers: [BC_BATHYMETRY_LAYER_ID],
          opacity: 0.9,
          f: "image",
        });
        parts.push(bcLayer);
      }
      if (showNb) {
        const nbLayer = esri.dynamicMapLayer({
          url: NB_BATHYMETRY_MAPSERVER_URL,
          layers: [NB_BATHYMETRY_LAYER_ID],
          opacity: 0.9,
          f: "image",
        });
        parts.push(nbLayer);
      }

      if (showManitoba) {
        await import("maplibre-gl/dist/maplibre-gl.css");
        const maplibre = await import("maplibre-gl");
        maplibre.setWorkerUrl("/maplibre-gl-worker.mjs");
        const vector = await import("esri-leaflet-vector");
        if (cancelled || !mapRef.current) return;
        const mbLayer = vector.vectorTileLayer(MB_BATHYMETRY_VECTOR_TILE_URL, {
          minZoom: MB_BATHYMETRY_MIN_ZOOM,
        });
        parts.push(mbLayer as unknown as L.Layer);
      }

      if (cancelled || !mapRef.current || parts.length === 0) return;

      const group = L.layerGroup(parts);
      bathyLayerRef.current = group;

      const minZoom = Math.min(
        showOntario ? LIO_BATHYMETRY_MIN_ZOOM : 99,
        showManitoba ? MB_BATHYMETRY_MIN_ZOOM : 99,
        showBc ? BC_BATHYMETRY_MIN_ZOOM : 99,
        showNb ? NB_BATHYMETRY_MIN_ZOOM : 99,
      );

      const syncZoom = () => {
        const m = mapRef.current;
        const lyr = bathyLayerRef.current;
        if (!m || !lyr) return;
        if (m.getZoom() >= minZoom) {
          if (!m.hasLayer(lyr)) lyr.addTo(m);
        } else if (m.hasLayer(lyr)) {
          m.removeLayer(lyr);
        }
      };

      bathyZoomHandlerRef.current = syncZoom;
      map.on("zoomend", syncZoom);
      map.on("zoom", syncZoom);
      syncZoom();
    })();

    return () => {
      cancelled = true;
      clearBathyZoomHandlers();
      detachBathymetry();
    };
  }, [bathymetryEnabled, bathymetryOntario, bathymetryManitoba, bathymetryBc, bathymetryNewBrunswick]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    function handleClick(e: L.LeafletMouseEvent) {
      // Area selection owns pointer events while active.
      if (areaSelectMode) return;
      onMapClick?.(e.latlng.lat, e.latlng.lng);
    }

    map.on("click", handleClick);
    return () => {
      map.off("click", handleClick);
    };
  }, [onMapClick, areaSelectMode]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (!onViewportChange) return;

    let t: ReturnType<typeof setTimeout> | undefined;
    function fire() {
      const inst = mapRef.current;
      if (!inst) return;
      const b = inst.getBounds();
      onViewportChangeRef.current?.({
        south: b.getSouth(),
        west: b.getWest(),
        north: b.getNorth(),
        east: b.getEast(),
      });
    }
    function debounced() {
      clearTimeout(t);
      t = setTimeout(fire, 420);
    }
    map.on("moveend", debounced);
    map.on("zoomend", debounced);
    queueMicrotask(fire);
    return () => {
      map.off("moveend", debounced);
      map.off("zoomend", debounced);
      clearTimeout(t);
    };
  }, [onViewportChange]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    if (placing) {
      container.style.cursor = "crosshair";
    } else if (areaSelectMode && areaDrawArmed) {
      container.style.cursor = "crosshair";
    } else {
      container.style.cursor = "";
    }
  }, [placing, areaSelectMode, areaDrawArmed]);

  // Draw / resize selection rectangle for AI area spots.
  // Pan stays enabled unless Shift is held or "Draw box" is armed.
  // On phones, a tap also places an adjustable box.
  useEffect(() => {
    const mapInstance = mapRef.current;
    if (!mapInstance) return;
    const leafletMap: L.Map = mapInstance;

    if (areaLayerRef.current) {
      leafletMap.removeLayer(areaLayerRef.current);
      areaLayerRef.current = null;
    }

    if (!areaSelectMode && !areaBounds) return;

    const layer = L.layerGroup().addTo(leafletMap);
    areaLayerRef.current = layer;

    let draftRect: L.Rectangle | null = null;
    let startLatLng: L.LatLng | null = null;
    let shiftHeld = false;

    function boundsFromCorners(a: L.LatLng, b: L.LatLng): L.LatLngBounds {
      return L.latLngBounds(a, b);
    }

    function emitBounds(b: AraViewport) {
      onAreaBoundsChangeRef.current?.(b);
    }

    function syncDrawCursor() {
      if (!areaSelectMode) return;
      const container = leafletMap.getContainer();
      if (areaDrawArmedRef.current || shiftHeld || areaDrawingRef.current) {
        container.classList.add("map-page__map--area-draw");
        container.style.cursor = "crosshair";
      } else {
        container.classList.remove("map-page__map--area-draw");
        container.style.cursor = "";
      }
    }

    function paintCommitted(bounds: AraViewport) {
      layer.clearLayers();
      const llb = L.latLngBounds(
        [bounds.south, bounds.west],
        [bounds.north, bounds.east],
      );
      const rect = L.rectangle(llb, {
        color: "#d97706",
        weight: 2,
        fillColor: "#f59e0b",
        fillOpacity: 0.12,
        interactive: false,
      });
      layer.addLayer(rect);

      if (!areaSelectMode) return;

      type Corner = "nw" | "ne" | "sw" | "se";
      const cornerDefs: { key: Corner; lat: number; lng: number }[] = [
        { key: "nw", lat: bounds.north, lng: bounds.west },
        { key: "ne", lat: bounds.north, lng: bounds.east },
        { key: "sw", lat: bounds.south, lng: bounds.west },
        { key: "se", lat: bounds.south, lng: bounds.east },
      ];
      const handleIcon = areaCornerHandleIcon();
      const markers = new Map<Corner, L.Marker>();

      function normalize(south: number, west: number, north: number, east: number): AraViewport {
        return {
          south: Math.min(south, north),
          north: Math.max(south, north),
          west: Math.min(west, east),
          east: Math.max(west, east),
        };
      }

      function boundsFromDrag(key: Corner, pos: L.LatLng): AraViewport {
        if (key === "nw") {
          const se = markers.get("se")!.getLatLng();
          return normalize(se.lat, pos.lng, pos.lat, se.lng);
        }
        if (key === "ne") {
          const sw = markers.get("sw")!.getLatLng();
          return normalize(sw.lat, sw.lng, pos.lat, pos.lng);
        }
        if (key === "sw") {
          const ne = markers.get("ne")!.getLatLng();
          return normalize(pos.lat, pos.lng, ne.lat, ne.lng);
        }
        const nw = markers.get("nw")!.getLatLng();
        return normalize(pos.lat, nw.lng, nw.lat, pos.lng);
      }

      function syncSiblingHandles(key: Corner, next: AraViewport) {
        if (key !== "nw") markers.get("nw")?.setLatLng([next.north, next.west]);
        if (key !== "ne") markers.get("ne")?.setLatLng([next.north, next.east]);
        if (key !== "sw") markers.get("sw")?.setLatLng([next.south, next.west]);
        if (key !== "se") markers.get("se")?.setLatLng([next.south, next.east]);
      }

      for (const c of cornerDefs) {
        const marker = L.marker([c.lat, c.lng], {
          icon: handleIcon,
          draggable: true,
          zIndexOffset: 2000,
        });
        markers.set(c.key, marker);
        marker.on("drag", () => {
          const next = boundsFromDrag(c.key, marker.getLatLng());
          rect.setBounds(
            L.latLngBounds([next.south, next.west], [next.north, next.east]),
          );
          syncSiblingHandles(c.key, next);
        });
        marker.on("dragend", () => {
          emitBounds(boundsFromDrag(c.key, marker.getLatLng()));
        });
        layer.addLayer(marker);
      }
    }

    if (areaBounds) {
      paintCommitted(areaBounds);
    }

    function canStartDraw(oe: MouseEvent): boolean {
      return areaDrawArmedRef.current || oe.shiftKey;
    }

    function onMouseDown(e: L.LeafletMouseEvent) {
      if (!areaSelectMode) return;
      const oe = e.originalEvent;
      const t = oe.target as HTMLElement | null;
      if (t?.closest?.(".map-page__area-handle-wrap")) return;
      if (!canStartDraw(oe)) return;

      areaDrawingRef.current = true;
      startLatLng = e.latlng;
      leafletMap.dragging.disable();
      L.DomEvent.stop(oe);
      syncDrawCursor();
      if (draftRect) {
        layer.removeLayer(draftRect);
        draftRect = null;
      }
      draftRect = L.rectangle(boundsFromCorners(e.latlng, e.latlng), {
        color: "#d97706",
        weight: 2,
        dashArray: "6 4",
        fillColor: "#f59e0b",
        fillOpacity: 0.1,
        interactive: false,
      });
      layer.addLayer(draftRect);
    }

    function onMouseMove(e: L.LeafletMouseEvent) {
      if (!areaDrawingRef.current || !startLatLng || !draftRect) return;
      draftRect.setBounds(boundsFromCorners(startLatLng, e.latlng));
    }

    function onMouseUp(e: L.LeafletMouseEvent) {
      if (!areaDrawingRef.current || !startLatLng) return;
      areaDrawingRef.current = false;
      leafletMap.dragging.enable();
      const b = boundsFromCorners(startLatLng, e.latlng);
      startLatLng = null;
      if (draftRect) {
        layer.removeLayer(draftRect);
        draftRect = null;
      }
      if (
        Math.abs(b.getNorth() - b.getSouth()) < 0.0008 ||
        Math.abs(b.getEast() - b.getWest()) < 0.0008
      ) {
        syncDrawCursor();
        return;
      }
      emitBounds({
        south: b.getSouth(),
        west: b.getWest(),
        north: b.getNorth(),
        east: b.getEast(),
      });
      onAreaDrawArmedChangeRef.current?.(false);
      syncDrawCursor();
    }

    function onKeyDown(ev: KeyboardEvent) {
      if (ev.key === "Shift") {
        shiftHeld = true;
        syncDrawCursor();
      }
    }
    function onKeyUp(ev: KeyboardEvent) {
      if (ev.key === "Shift") {
        shiftHeld = false;
        syncDrawCursor();
      }
    }

    // Phone tap-to-place: use pointer events (not Leaflet click — markers eat those).
    // Mouse PCs are ignored so desktop stays Draw box / Shift-drag only.
    const TAP_MAX_MOVE_PX = 14;
    const TAP_MAX_MS = 700;
    let tapOrigin: { id: number; x: number; y: number; t: number } | null = null;
    const mapEl = leafletMap.getContainer();

    function isUiChrome(target: EventTarget | null): boolean {
      const el = target as HTMLElement | null;
      if (!el?.closest) return false;
      return Boolean(
        el.closest(".map-page__area-handle-wrap") ||
          el.closest(".leaflet-control") ||
          el.closest(".map-page__ai-spots-panel") ||
          el.closest(".map-page__layers-panel") ||
          el.closest(".map-page__login-float"),
      );
    }

    function onPhonePointerDown(ev: PointerEvent) {
      if (!areaSelectMode) return;
      if (ev.pointerType === "mouse") return;
      if (areaDrawArmedRef.current || areaDrawingRef.current) return;
      if (isUiChrome(ev.target)) {
        tapOrigin = null;
        return;
      }
      tapOrigin = {
        id: ev.pointerId,
        x: ev.clientX,
        y: ev.clientY,
        t: Date.now(),
      };
    }

    function onPhonePointerUp(ev: PointerEvent) {
      if (!tapOrigin || ev.pointerId !== tapOrigin.id) return;
      const origin = tapOrigin;
      tapOrigin = null;
      if (!areaSelectMode) return;
      if (ev.pointerType === "mouse") return;
      if (areaDrawArmedRef.current || areaDrawingRef.current) return;
      if (isUiChrome(ev.target)) return;
      if (Date.now() - origin.t > TAP_MAX_MS) return;
      const dx = ev.clientX - origin.x;
      const dy = ev.clientY - origin.y;
      if (dx * dx + dy * dy > TAP_MAX_MOVE_PX * TAP_MAX_MOVE_PX) return;

      const latlng = leafletMap.mouseEventToLatLng(ev as unknown as MouseEvent);
      emitBounds(areaBoundsFromTap(leafletMap, latlng, areaBoundsRef.current));
    }

    function onPhonePointerCancel(ev: PointerEvent) {
      if (tapOrigin && ev.pointerId === tapOrigin.id) tapOrigin = null;
    }

    if (areaSelectMode) {
      leafletMap.on("mousedown", onMouseDown);
      leafletMap.on("mousemove", onMouseMove);
      leafletMap.on("mouseup", onMouseUp);
      mapEl.addEventListener("pointerdown", onPhonePointerDown, { capture: true });
      mapEl.addEventListener("pointerup", onPhonePointerUp, { capture: true });
      mapEl.addEventListener("pointercancel", onPhonePointerCancel, { capture: true });
      window.addEventListener("keydown", onKeyDown);
      window.addEventListener("keyup", onKeyUp);
      syncDrawCursor();
    }

    return () => {
      leafletMap.off("mousedown", onMouseDown);
      leafletMap.off("mousemove", onMouseMove);
      leafletMap.off("mouseup", onMouseUp);
      mapEl.removeEventListener("pointerdown", onPhonePointerDown, true);
      mapEl.removeEventListener("pointerup", onPhonePointerUp, true);
      mapEl.removeEventListener("pointercancel", onPhonePointerCancel, true);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      leafletMap.dragging.enable();
      areaDrawingRef.current = false;
      leafletMap.getContainer().classList.remove("map-page__map--area-draw");
      if (areaLayerRef.current) {
        leafletMap.removeLayer(areaLayerRef.current);
        areaLayerRef.current = null;
      }
    };
  }, [areaSelectMode, areaBounds, areaDrawArmed]);

  // AI-suggested fishing spots (markers only).
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (aiSpotsLayerRef.current) {
      map.removeLayer(aiSpotsLayerRef.current);
      aiSpotsLayerRef.current = null;
    }
    if (aiSpots.length === 0) return;

    const layer = L.layerGroup();
    const icon = aiSpotPinIcon();
    for (const spot of aiSpots) {
      const path = (spot.path ?? []).filter(
        (p) => Number.isFinite(p.lat) && Number.isFinite(p.lng),
      );
      const lat = Number.isFinite(spot.lat)
        ? spot.lat
        : path[Math.floor(path.length / 2)]?.lat;
      const lng = Number.isFinite(spot.lng)
        ? spot.lng
        : path[Math.floor(path.length / 2)]?.lng;
      if (lat == null || lng == null || !Number.isFinite(lat) || !Number.isFinite(lng)) {
        continue;
      }

      const safeLabel = (spot.label || "Suggested structure")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");

      const m = L.marker([lat, lng], { icon, zIndexOffset: 1500 });
      m.bindTooltip(spot.label || "Suggested structure", {
        direction: "top",
        offset: L.point(0, -28),
        opacity: 1,
        className: "map-page__stocking-tooltip",
      });
      m.bindPopup(
        `<div class="map-page__ai-spot-popup"><strong>${safeLabel}</strong>` +
          `<p>AI-suggested structure on this waterbody</p></div>`,
        { maxWidth: 240 },
      );
      layer.addLayer(m);
    }
    map.addLayer(layer);
    aiSpotsLayerRef.current = layer;
  }, [aiSpots]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const lat = forecastPin?.lat;
    const lng = forecastPin?.lng;

    if (
      forecastPin == null ||
      lat == null ||
      lng == null ||
      !Number.isFinite(lat) ||
      !Number.isFinite(lng)
    ) {
      if (forecastMarkerRef.current) {
        map.removeLayer(forecastMarkerRef.current);
        forecastMarkerRef.current = null;
      }
      return;
    }

    if (forecastMarkerRef.current) {
      map.removeLayer(forecastMarkerRef.current);
      forecastMarkerRef.current = null;
    }

    const marker = L.marker([lat, lng], {
      icon: forecastPinIcon(),
      zIndexOffset: 1200,
    });
    marker.addTo(map);
    forecastMarkerRef.current = marker;

    return () => {
      if (forecastMarkerRef.current) {
        map.removeLayer(forecastMarkerRef.current);
        forecastMarkerRef.current = null;
      }
    };
  }, [forecastPin]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const lat = searchPin?.lat;
    const lng = searchPin?.lng;

    if (
      searchPin == null ||
      lat == null ||
      lng == null ||
      !Number.isFinite(lat) ||
      !Number.isFinite(lng)
    ) {
      if (searchMarkerRef.current) {
        map.removeLayer(searchMarkerRef.current);
        searchMarkerRef.current = null;
      }
      return;
    }

    if (searchMarkerRef.current) {
      map.removeLayer(searchMarkerRef.current);
      searchMarkerRef.current = null;
    }

    const marker = L.marker([lat, lng], {
      icon: searchPinIcon(),
      zIndexOffset: 1250,
    });
    marker.bindTooltip(searchPin.label || "Search result", {
      direction: "top",
      offset: L.point(0, -12),
      opacity: 1,
      className: "map-page__stocking-tooltip",
    });
    marker.addTo(map);
    searchMarkerRef.current = marker;
    map.flyTo([lat, lng], Math.max(map.getZoom(), 9), { animate: true, duration: 0.7 });

    return () => {
      if (searchMarkerRef.current) {
        map.removeLayer(searchMarkerRef.current);
        searchMarkerRef.current = null;
      }
    };
  }, [searchPin]);

  const filteredGroups = useMemo(() => {
    if (activeSpecies.size === 0) return [];
    return groups.filter((g) => {
      for (const s of g.speciesSet) {
        if (activeSpecies.has(s)) return true;
      }
      return false;
    });
  }, [groups, activeSpecies]);

  const [positionOverrides, setPositionOverrides] = useState<
    Record<string, { lat: number; lng: number }>
  >({});
  const overridesRef = useRef(positionOverrides);
  overridesRef.current = positionOverrides;

  const hintsByKey = useMemo(() => {
    const m = new Map<
      string,
      { lat: number; lng: number; waterbody: string }
    >();
    for (const g of filteredGroups) {
      m.set(waterbodyGroupKey(g), {
        lat: g.lat,
        lng: g.lng,
        waterbody: g.waterbody,
      });
    }
    return m;
  }, [filteredGroups]);

  const filteredGroupsRef = useRef(filteredGroups);
  filteredGroupsRef.current = filteredGroups;

  const geocodeQueueRef = useRef<
    { key: string; waterbody: string; hintLat: number; hintLng: number }[]
  >([]);
  const geocodeProcessingRef = useRef(false);

  const runGeocodeQueue = useCallback(async () => {
    if (geocodeProcessingRef.current) return;
    geocodeProcessingRef.current = true;
    try {
      while (geocodeQueueRef.current.length > 0) {
        const job = geocodeQueueRef.current.shift()!;
        if (overridesRef.current[job.key]) continue;
        const r = await refineLakePin(
          job.key,
          job.waterbody,
          job.hintLat,
          job.hintLng,
        );
        if (r) {
          setPositionOverrides((prev) => ({ ...prev, [job.key]: r }));
        }
        await new Promise<void>((res) => {
          setTimeout(res, 1500);
        });
      }
    } finally {
      geocodeProcessingRef.current = false;
      if (geocodeQueueRef.current.length > 0) {
        void runGeocodeQueue();
      }
    }
  }, []);

  const enqueueGeocode = useCallback(
    (key: string, waterbody: string, hintLat: number, hintLng: number) => {
      if (overridesRef.current[key]) return;
      if (geocodeQueueRef.current.some((j) => j.key === key)) return;
      geocodeQueueRef.current.push({ key, waterbody, hintLat, hintLng });
      void runGeocodeQueue();
    },
    [runGeocodeQueue],
  );

  const filteredCatchMarkers = useMemo(() => {
    if (catchScope === "mine") {
      return catchMarkers.filter((c) => c.accountId === currentUserId);
    }
    if (catchScope === "friends") {
      return catchMarkers.filter(
        (c) => c.accountId === currentUserId || friendIds.has(c.accountId),
      );
    }
    return catchMarkers;
  }, [catchMarkers, catchScope, currentUserId, friendIds]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (clusterRef.current) {
      map.removeLayer(clusterRef.current);
      clusterRef.current = null;
    }
    stockingMarkerByKeyRef.current.clear();

    const cluster = L.markerClusterGroup({
      chunkedLoading: true,
      maxClusterRadius: 45,
      spiderfyOnMaxZoom: true,
      showCoverageOnHover: false,
      iconCreateFunction: (c) => fishClusterDivIcon("stocking", c.getChildCount()),
    });

    const icon = fishIcon();

    for (const g of filteredGroups) {
      const key = waterbodyGroupKey(g);
      // Curated YT/QC coords — never apply Ontario-biased Nominatim overrides.
      const o = g.province === "ON" ? overridesRef.current[key] : undefined;
      const lat = o?.lat ?? g.lat;
      const lng = o?.lng ?? g.lng;
      const gPopup: WaterbodyGroup = o ? { ...g, lat: o.lat, lng: o.lng } : g;

      const marker = L.marker([lat, lng], { icon });
      marker.bindTooltip(g.waterbody, {
        direction: "top",
        offset: L.point(0, -10),
        opacity: 1,
        className: "map-page__stocking-tooltip",
      });
      marker.on("click", () => {
        if (g.province === "ON") {
          const hint = hintsByKey.get(key);
          if (hint) {
            enqueueGeocode(key, hint.waterbody, hint.lat, hint.lng);
          }
        }
        onStockingLakeClickRef.current?.({
          group: gPopup,
          lat,
          lng,
        });
      });
      cluster.addLayer(marker);
      stockingMarkerByKeyRef.current.set(key, marker);
    }

    map.addLayer(cluster);
    clusterRef.current = cluster;
  }, [filteredGroups, hintsByKey, enqueueGeocode]);

  useEffect(() => {
    for (const [key, pos] of Object.entries(positionOverrides)) {
      const marker = stockingMarkerByKeyRef.current.get(key);
      if (marker) {
        marker.setLatLng([pos.lat, pos.lng]);
      }
    }
  }, [positionOverrides]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (araLayerRef.current) {
      map.removeLayer(araLayerRef.current);
      araLayerRef.current = null;
    }

    if (araMarkers.length === 0) return;

    // Cluster more aggressively than stocking — ARA density is much higher.
    const layer = L.markerClusterGroup({
      chunkedLoading: true,
      maxClusterRadius: 90,
      spiderfyOnMaxZoom: true,
      showCoverageOnHover: false,
      disableClusteringAtZoom: 14,
      iconCreateFunction: (c) => fishClusterDivIcon("presence", c.getChildCount()),
    });
    const icon = araFishIcon();
    for (const a of araMarkers) {
      const m = L.marker([a.lat, a.lng], { icon, zIndexOffset: -200 });
      m.bindTooltip(a.name || "Waterbody", {
        direction: "top",
        offset: L.point(0, -8),
        opacity: 1,
        className: "map-page__stocking-tooltip",
      });
      m.on("click", () => {
        onAraMarkerClickRef.current?.(a);
      });
      layer.addLayer(m);
    }
    map.addLayer(layer);
    araLayerRef.current = layer;
  }, [araMarkers]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (favoriteLayerRef.current) {
      map.removeLayer(favoriteLayerRef.current);
      favoriteLayerRef.current = null;
    }
    if (favoriteSpots.length === 0) return;

    const layer = L.layerGroup();
    for (const f of favoriteSpots) {
      const m = L.marker([f.lat, f.lng], {
        icon: FAVORITE_HEART_ICON,
        zIndexOffset: 2000,
        bubblingMouseEvents: false,
      });
      m.bindTooltip(f.label, {
        direction: "top",
        offset: L.point(0, -12),
        opacity: 1,
        className: "map-page__stocking-tooltip",
      });
      m.on("click", (e: L.LeafletMouseEvent) => {
        L.DomEvent.stop(e);
        onFavoriteSpotClickRef.current?.(f);
      });
      layer.addLayer(m);
    }
    layer.addTo(map);
    favoriteLayerRef.current = layer;
  }, [favoriteSpots]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (campLayerRef.current) {
      map.removeLayer(campLayerRef.current);
      campLayerRef.current = null;
    }
    if (!campVisible) return;
    if (campSpots.length === 0) return;

    const layer = L.layerGroup();
    const icon = campPinIcon();
    for (const c of campSpots) {
      const lat = parseFloat(c.latitude);
      const lng = parseFloat(c.longitude);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
      const marker = L.marker([lat, lng], { icon, zIndexOffset: 1500 });
      marker.bindTooltip(c.name || "Camp", {
        direction: "top",
        offset: L.point(0, -10),
        opacity: 1,
        className: "map-page__stocking-tooltip",
      });
      marker.on("click", () => {
        onCampMarkerClickRef.current?.(c, lat, lng);
      });
      layer.addLayer(marker);
    }

    layer.addTo(map);
    campLayerRef.current = layer;
  }, [campSpots, campVisible]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    let t: ReturnType<typeof setTimeout>;
    function schedule() {
      clearTimeout(t);
      t = setTimeout(() => {
        const m = mapRef.current;
        if (!m) return;
        const b = m.getBounds();
        const fg = filteredGroupsRef.current;
        let added = 0;
        for (const g of fg) {
          if (added >= 15) break;
          // Only refine live GeoHub (Ontario) pins — YT/QC use curated coords.
          if (g.province !== "ON") continue;
          const k = waterbodyGroupKey(g);
          if (overridesRef.current[k]) continue;
          if (!b.contains(L.latLng(g.lat, g.lng))) continue;
          if (geocodeQueueRef.current.some((j) => j.key === k)) continue;
          geocodeQueueRef.current.push({
            key: k,
            waterbody: g.waterbody,
            hintLat: g.lat,
            hintLng: g.lng,
          });
          added++;
        }
        if (added > 0) void runGeocodeQueue();
      }, 700);
    }
    map.on("moveend", schedule);
    map.on("zoomend", schedule);
    schedule();
    return () => {
      clearTimeout(t);
      map.off("moveend", schedule);
      map.off("zoomend", schedule);
    };
  }, [runGeocodeQueue, filteredGroups.length]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (userLayerRef.current) {
      map.removeLayer(userLayerRef.current);
      userLayerRef.current = null;
    }

    if (filteredCatchMarkers.length === 0) return;

    const layer = L.markerClusterGroup({
      chunkedLoading: true,
      maxClusterRadius: 64,
      spiderfyOnMaxZoom: true,
      showCoverageOnHover: false,
      iconCreateFunction: (c) => anonCatchDivIcon(c.getChildCount(), true),
    });
    const catchIcon = catchPinIcon();

    function formatCatchText(c: CatchMapMarker["catches"][number]): string {
      if (c.fishDetails && c.fishDetails.length > 0) {
        return c.fishDetails
          .map((f) => {
            const bits = [
              f.species,
              f.lengthCm != null ? `${f.lengthCm} cm` : null,
              f.weightKg != null ? `${f.weightKg} kg` : null,
            ].filter(Boolean);
            return bits.join(" · ");
          })
          .join("<br/>");
      }
      return `${c.species}${c.quantity && c.quantity > 1 ? ` x${c.quantity}` : ""}`;
    }

    for (const markerData of filteredCatchMarkers) {
      const isMine = markerData.accountId === currentUserId;
      const catchLines = markerData.catches.map((c) => formatCatchText(c)).join("<br/>");
      const seenImageUrls = new Set<string>();
      const images = markerData.catches
        .filter((c) => {
          if (!c.imageUrl || seenImageUrls.has(c.imageUrl)) return false;
          seenImageUrls.add(c.imageUrl);
          return true;
        })
        .map(
          (c) =>
            `<img src="${c.imageUrl}" alt="${c.species}" style="width:100%;max-height:160px;object-fit:cover;border-radius:6px;margin-top:6px"/>`,
        )
        .join("");
      const badge = isMine
        ? `<span style="display:inline-block;margin-left:6px;font-size:10px;padding:1px 6px;border-radius:9px;background:#dc2626;color:#fff;vertical-align:middle">My catch</span>`
        : `<span style="display:inline-block;margin-left:6px;font-size:10px;padding:1px 6px;border-radius:9px;background:#0284c7;color:#fff;vertical-align:middle">@${markerData.username}</span>`;
      const html =
        `<div style="font-size:13px;line-height:1.4;max-width:280px">` +
        `<strong style="font-size:14px">${markerData.locationName}</strong>` +
        badge +
        `<br/>${catchLines}${images}</div>`;
      const marker = L.marker([markerData.lat, markerData.lng], {
        icon: catchIcon,
      });
      marker.bindPopup(html, { maxWidth: 320 });
      layer.addLayer(marker);
    }

    map.addLayer(layer);
    userLayerRef.current = layer;
  }, [filteredCatchMarkers, currentUserId]);

  // Anonymous catch regions (logged-out): clustered pins with a login CTA, no account info.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (anonLayerRef.current) {
      map.removeLayer(anonLayerRef.current);
      anonLayerRef.current = null;
    }
    if (anonCatchRegions.length === 0) return;

    const labels = { ...DEFAULT_ANON_CATCH_LABELS, ...anonCatchLabels };
    const fill = (tpl: string, n: number) => tpl.replace("{{n}}", String(n));

    const cluster = L.markerClusterGroup({
      chunkedLoading: true,
      maxClusterRadius: 64,
      spiderfyOnMaxZoom: false,
      zoomToBoundsOnClick: true,
      showCoverageOnHover: false,
      disableClusteringAtZoom: 12,
      iconCreateFunction: (c) => {
        let total = 0;
        for (const m of c.getAllChildMarkers()) {
          total += (m.options as AnonCatchMarkerOptions).catchCount ?? 1;
        }
        return anonCatchDivIcon(total, true);
      },
    });

    for (const region of anonCatchRegions) {
      if (!Number.isFinite(region.latitude) || !Number.isFinite(region.longitude)) continue;
      const options: AnonCatchMarkerOptions = {
        icon: anonCatchDivIcon(region.catchCount, false),
        catchCount: region.catchCount,
      };
      const marker = L.marker([region.latitude, region.longitude], options);
      marker.on("click", () => trackUsage("map_anon_pin", String(region.catchCount)));
      marker.bindTooltip(
        region.catchCount === 1 ? labels.tooltipOne : fill(labels.tooltipMany, region.catchCount),
        {
          direction: "top",
          offset: L.point(0, -12),
          opacity: 1,
          className: "map-page__stocking-tooltip",
        },
      );
      const body =
        region.catchCount === 1 ? labels.popupBodyOne : fill(labels.popupBody, region.catchCount);
      marker.bindPopup(
        `<div class="map-page__anon-popup">` +
          `<strong>${labels.popupTitle}</strong>` +
          `<p>${body}</p>` +
          `<a href="/login">${labels.popupCta}</a>` +
          `</div>`,
        { maxWidth: 260 },
      );
      cluster.addLayer(marker);
    }

    map.addLayer(cluster);
    anonLayerRef.current = cluster;
  }, [anonCatchRegions, anonCatchLabels]);

  return (
    <div
      ref={containerRef}
      className="absolute inset-0"
    />
  );
}
