import { useEffect, useRef, useState } from "react";

import {
  Map as MapLibreMap,
  LngLatBounds,
  NavigationControl,
  setWorkerUrl,
} from "maplibre-gl";

import "maplibre-gl/dist/maplibre-gl.css";

import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";

setWorkerUrl(workerUrl);

import {
  X,
  Route,
  Mountain,
  Navigation,
  LocateFixed,
} from "lucide-react";

import {
  discoveryTestTrail,
  discoveryTestRouteGeoJSON,
} from "../data/discoveryTestTrail";

const MAP_STYLE =
  "https://tiles.openfreemap.org/styles/liberty";

const ROUTE_SOURCE = "xtrail-route-source";
const ROUTE_OUTLINE = "xtrail-route-outline";
const ROUTE_LINE = "xtrail-route-line";
const ROUTE_TOUCH = "xtrail-route-touch";

export default function DiscoveryMap() {
  const containerRef = useRef<HTMLDivElement>(null);

  const mapRef = useRef<MapLibreMap | null>(null);

  const [selected, setSelected] = useState(false);
  const [loading, setLoading] = useState(true);
  const [mapError, setMapError] =
  useState<string | null>(null);

  function fitTrail(map: MapLibreMap, duration = 600) {
    const bounds = new LngLatBounds();

    discoveryTestTrail.routePoints.forEach((point) => {
      bounds.extend([point.lng, point.lat]);
    });

    map.fitBounds(bounds, {
      padding: {
        top: 65,
        bottom: 65,
        left: 45,
        right: 65,
      },
      maxZoom: 16,
      duration,
    });
  }

  function updateSelection(
    map: MapLibreMap,
    isSelected: boolean
  ) {
    if (!map.getLayer(ROUTE_LINE)) return;

    map.setPaintProperty(
      ROUTE_LINE,
      "line-color",
      isSelected ? "#facc15" : "#ef1b24"
    );

    map.setPaintProperty(
      ROUTE_LINE,
      "line-width",
      isSelected ? 7 : 5
    );

    map.setPaintProperty(
      ROUTE_OUTLINE,
      "line-width",
      isSelected ? 11 : 8
    );

    setSelected(isSelected);
  }

  useEffect(() => {
    if (!containerRef.current || mapRef.current) {
      return;
    }

    let map: MapLibreMap;

    try {
      map = new MapLibreMap({
        container: containerRef.current,
        style: MAP_STYLE,

        center: [28.128, -25.809],
        zoom: 13,

        pitch: 0,
        bearing: 0,
        maxPitch: 0,

        dragRotate: false,
        touchPitch: false,

        attributionControl: {
          compact: false,
        },
      });
        } catch (error) {
      console.error("MapLibre startup error:", error);

      setLoading(false);

      setMapError(
        error instanceof Error
          ? error.message
          : String(error)
      );

      return;
    }

    mapRef.current = map;

    map.touchZoomRotate.disableRotation();

    map.addControl(
      new NavigationControl({
        showCompass: false,
        showZoom: true,
      }),
      "top-right"
    );

    const loadingTimeout = window.setTimeout(() => {
      setLoading(false);

      setMapError(
        (previous) =>
          previous ?? "Map loading timed out after 20 seconds."
      );
    }, 20000);

    map.on("load", () => {
      window.clearTimeout(loadingTimeout);

      // XTrail's own route data.

      map.addSource(ROUTE_SOURCE, {
        type: "geojson",
        data: discoveryTestRouteGeoJSON,
      });

      // Dark outline for visibility.

      map.addLayer({
        id: ROUTE_OUTLINE,
        type: "line",
        source: ROUTE_SOURCE,

        layout: {
          "line-cap": "round",
          "line-join": "round",
        },

        paint: {
          "line-color": "#171717",
          "line-width": 8,
          "line-opacity": 0.85,
        },
      });

      // Visible XTrail route.

      map.addLayer({
        id: ROUTE_LINE,
        type: "line",
        source: ROUTE_SOURCE,

        layout: {
          "line-cap": "round",
          "line-join": "round",
        },

        paint: {
          "line-color": "#ef1b24",
          "line-width": 5,
        },
      });

      // Wider invisible touch area for mobile users.

      map.addLayer({
        id: ROUTE_TOUCH,
        type: "line",
        source: ROUTE_SOURCE,

        layout: {
          "line-cap": "round",
          "line-join": "round",
        },

        paint: {
          "line-width": 30,
          "line-opacity": 0,
        },
      });

      // Select only XTrail's own route.

      map.on("click", (event) => {
        const matches = map.queryRenderedFeatures(
          event.point,
          {
            layers: [ROUTE_TOUCH],
          }
        );

        updateSelection(map, matches.length > 0);
      });

      map.on("mouseenter", ROUTE_TOUCH, () => {
        map.getCanvas().style.cursor = "pointer";
      });

      map.on("mouseleave", ROUTE_TOUCH, () => {
        map.getCanvas().style.cursor = "";
      });

      fitTrail(map, 0);

      setLoading(false);
      setMapError(null);    
    });

    map.on("error", (event) => {
      console.error("XTrail map error:", event.error);

      setLoading(false);

      setMapError(
        event.error?.message ||
        "Unknown MapLibre error"
      );
    });

    const resizeObserver = new ResizeObserver(() => {
      map.resize();
    });

    resizeObserver.observe(containerRef.current);

    return () => {
      window.clearTimeout(loadingTimeout);
      resizeObserver.disconnect();

      map.remove();
      mapRef.current = null;
    };
  }, []);

  return (
    <div className="relative h-[55vh] min-h-[400px] w-full overflow-hidden bg-neutral-900">

        {/* Interactive map */}

      <div
        ref={containerRef}
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          width: "100%",
          height: "100%",
          touchAction: "none",
        }}
      />

      {/* Private development indicator */}

      <div className="pointer-events-none absolute left-3 top-3 z-10 rounded-full bg-black/85 px-3 py-1.5 text-xs font-medium text-white">
        Private test route
      </div>

      {/* Reset map position */}

      <button
        type="button"
        aria-label="Show entire trail"
        onClick={() => {
          if (mapRef.current) {
            fitTrail(mapRef.current);
          }
        }}
        className="absolute right-2.5 top-20 z-10 flex h-10 w-10 items-center justify-center rounded-xl bg-white text-neutral-900 shadow-lg"
      >
        <LocateFixed size={20} />
      </button>

      {/* Loading state */}

      {loading && (
        <div className="absolute inset-0 z-20 flex items-center justify-center bg-neutral-950">
          <div className="text-center">
            <div className="mx-auto mb-3 h-8 w-8 animate-spin rounded-full border-4 border-neutral-700 border-t-red-600" />

            <p className="text-sm text-neutral-300">
              Loading XTrail map...
            </p>
          </div>
        </div>
      )}

      {/* Map loading error */}

      {mapError && (
        <div className="absolute inset-x-4 top-32 z-20 rounded-2xl border border-red-900 bg-neutral-950 p-4 text-center">
          <p className="font-medium text-white">
            Map unavailable
          </p>

            <p className="mt-2 break-words text-sm text-red-400">
                {mapError}
            </p>
        </div>
      )}

      {/* Selected trail information */}

      {selected && (
        <div className="absolute bottom-14 left-3 right-3 z-20 rounded-2xl border border-neutral-700 bg-neutral-950/95 p-4 text-white shadow-2xl">

          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-xs font-medium uppercase tracking-wider text-yellow-400">
                Test trail
              </p>

              <h3 className="mt-1 text-lg font-bold">
                {discoveryTestTrail.name}
              </h3>
            </div>

            <button
              type="button"
              aria-label="Close trail details"
              onClick={() => {
                if (mapRef.current) {
                  updateSelection(mapRef.current, false);
                }
              }}
              className="rounded-full bg-neutral-800 p-2"
            >
              <X size={18} />
            </button>
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-4 text-sm">
            <div className="flex items-center gap-2">
              <Route size={16} className="text-red-500" />

              {discoveryTestTrail.lengthKm.toFixed(2)} km
            </div>

            <div className="flex items-center gap-2">
              <Mountain
                size={16}
                className="text-orange-400"
              />

              {discoveryTestTrail.difficulty}
            </div>
          </div>

          <div className="mt-3 flex flex-wrap gap-2">
            {discoveryTestTrail.vehicleClass.map(
              (vehicle) => (
                <span
                  key={vehicle}
                  className="rounded-full bg-neutral-800 px-3 py-1 text-xs text-neutral-200"
                >
                  {vehicle}
                </span>
              )
            )}
          </div>

          <button
            type="button"
            disabled
            className="mt-3 flex w-full cursor-not-allowed items-center justify-center gap-2 rounded-xl bg-neutral-800 py-2 text-xs text-neutral-400"
          >
            <Navigation size={15} />

            Directions unavailable — entrance unverified
          </button>

        </div>
      )}
    </div>
  );
}