import { offRoadLayers } from "./offRoadLayers";
import { useEffect, useRef, useState } from "react";
import {
  Map as MapLibreMap, LngLatBounds, NavigationControl, setWorkerUrl,
} from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { useUserAccess } from "../context/UserAccessContext";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import { Check, Layers, LocateFixed, Mountain, Navigation, Route, X } from "lucide-react";
import {
  discoveryTestTrail as trail,
  discoveryTestRouteGeoJSON,
} from "../data/discoveryTestTrail";

setWorkerUrl(workerUrl);

const styles = {
  Standard: "https://tiles.openfreemap.org/styles/liberty",
  Dark: "https://tiles.openfreemap.org/styles/dark",
};
type View = keyof typeof styles | "Off-Road";
type Style = ReturnType<MapLibreMap["getStyle"]>;
const SOURCE = "xtrail-route-source";
const OUTLINE = "xtrail-route-outline";
const LINE = "xtrail-route-line";
const TOUCH = "xtrail-route-touch";

function fitTrail(map: MapLibreMap, duration = 500) {
  const bounds = new LngLatBounds();
  trail.routePoints.forEach(({ lng, lat }) => bounds.extend([lng, lat]));
  map.fitBounds(bounds, {
    padding: { top: 65, bottom: 65, left: 45, right: 65 },
    maxZoom: 16, duration,
  });
}

function addTrail(map: MapLibreMap) {
  map.addSource(SOURCE, { type: "geojson", data: discoveryTestRouteGeoJSON });
  const layout = { "line-cap": "round", "line-join": "round" } as const;
  map.addLayer({
    id: OUTLINE, type: "line", source: SOURCE, layout,
    paint: { "line-color": "#171717", "line-width": 8, "line-opacity": 0.9 },
  });
  map.addLayer({
    id: LINE, type: "line", source: SOURCE, layout,
    paint: { "line-color": "#ef1b24", "line-width": 5 },
  });
  map.addLayer({
    id: TOUCH, type: "line", source: SOURCE, layout,
    paint: { "line-width": 30, "line-opacity": 0 },
  });
}

function paintTrail(map: MapLibreMap, selected: boolean, view: View) {
  if (!map.getLayer(LINE)) return;
  map.setPaintProperty(LINE, "line-color", selected ? "#facc15" : "#ef1b24");
  map.setPaintProperty(LINE, "line-width", selected ? 7 : 5);
  map.setPaintProperty(OUTLINE, "line-width", selected ? 11 : 8);
  map.setPaintProperty(OUTLINE, "line-color",
    view === "Dark" && !selected ? "#ffddd8" : "#171717");
}

// The two OpenFreeMap styles share tile sources, fonts and sprites.
// Only add background layers. The camera and XTrail source stay in place.
function addDarkLayers(map: MapLibreMap, dark: Style) {
  const base = map.getStyle();
  const spriteUrl = (sprite: Style["sprite"]) =>
    Array.isArray(sprite) ? sprite.find(entry => entry.id === "default")?.url : sprite;
  if (dark.version !== 8 || !dark.layers?.length ||
      spriteUrl(dark.sprite) !== spriteUrl(base.sprite) || dark.glyphs !== base.glyphs ||
      dark.layers[0].type !== "background") {
    throw new Error("Unexpected Dark style");
  }
  for (const [id, source] of Object.entries(dark.sources)) {
    const existing = base.sources[id];
    if (!existing || existing.type !== source.type ||
        ("url" in source && (!("url" in existing) || existing.url !== source.url))) {
      throw new Error("Incompatible background source");
    }
  }
  const added: string[] = [];
  try {
    // Some styles put symbols before roads. Draw the base geometry first,
    // then the contrast lines, then all labels in their original order.
    const geometry = dark.layers.filter(layer => layer.type !== "symbol");
    const labels = dark.layers.filter(layer => layer.type === "symbol");
    for (const layer of [...geometry, ...labels]) {
      if (layer.layout?.visibility === "none") continue;
      const id = "xt-dark-" + layer.id;
      map.addLayer({ ...layer, id }, OUTLINE);
      if (!map.getLayer(id)) throw new Error("Dark layer unavailable");
      added.push(id);
    }

    // Dark only. Keep the original style and place detail below labels and XTrail.
    const road = dark.layers.find(l => l.type === "line" &&
      l["source-layer"] === "transportation" && l.layout?.visibility !== "none");
    if (road?.type === "line" && typeof road.source === "string") {
      const label = labels.find(l => l.layout?.visibility !== "none");
      const before = label ? "xt-dark-" + label.id : OUTLINE;
      // Give through roads a quiet outline at overview zoom without lighting up every street.
      const details = [
        { name: "main", classes: ["motorway", "trunk", "primary", "secondary", "tertiary"], color: "#798796", width: 2.3, dash: undefined },
        { name: "local", classes: ["minor", "service"], color: "#647384", width: 1.6, dash: undefined },
        { name: "track", classes: ["track"], color: "#c49668", width: 2.4, dash: [4.5, 2] },
        { name: "path", classes: ["path"], color: "#98acba", width: 2.0, dash: [2, 1.6] },
      ];
      for (const detail of details) {
        const id = "xt-dark-detail-" + detail.name;
        map.addLayer({
          id, type: "line", source: road.source, "source-layer": "transportation",
          minzoom: detail.name === "main" ? 8 : 11,
          filter: ["all", ["==", ["geometry-type"], "LineString"],
            ["match", ["get", "class"], detail.classes, true, false]],
          layout: { "line-cap": "butt", "line-join": "round" },
          paint: {
            "line-color": detail.color,
            "line-width": ["interpolate", ["linear"], ["zoom"],
              8, 0.65, 11, detail.width * 0.45, 15, detail.width, 18, detail.width * 1.25],
            ...(detail.dash ? { "line-dasharray": detail.dash } : {}),
          },
        }, before);
        if (!map.getLayer(id)) throw new Error("Missing " + id);
        added.push(id);
      }
    }
    return added;
  } catch (error) {
    for (const id of added.reverse()) map.removeLayer(id);
    throw error;
  }
}

// Insert above the Liberty roads and below labels and the selectable XTrail route.
function addOffRoad(map: MapLibreMap): string[] {
  const style = map.getStyle();
  const road = style.layers.find(layer =>
    layer.type === "line" && layer["source-layer"] === "transportation"
  );
  if (!road || road.type !== "line" || typeof road.source !== "string" ||
      style.sources[road.source]?.type !== "vector") {
    throw new Error("Liberty transportation source unavailable");
  }
  const before = style.layers.find(layer => layer.type === "symbol")?.id ?? OUTLINE;
  const added: string[] = [];
  try {
    // Off-Road only. Keep water, roads, labels and XTrail routes above the tint.
    const anchor = style.layers.find(layer =>
      layer.id === road.id || layer.type === "symbol" ||
      ((layer.type === "fill" || layer.type === "line") &&
        (layer["source-layer"] === "water" || layer["source-layer"] === "waterway"))
    )?.id ?? road.id;

    // Parks are mapped independently of wood, grass and other land cover.
    const parkId = "xt-offroad-park";
    map.addLayer({
      id: parkId, type: "fill", source: road.source, "source-layer": "park",
      layout: { visibility: "none" },
      paint: {
        "fill-color": "#70aa83",
        "fill-opacity": ["interpolate", ["linear"], ["zoom"],
          7, 0.16, 12, 0.38, 16, 0.45],
        "fill-antialias": false,
      },
    }, anchor);
    if (map.getLayer(parkId)) added.push(parkId);

    // Place individual vegetation types above the broad reserve tint.
    {
      const id = "xt-offroad-landcover";
      map.addLayer({
        id, type: "fill", source: road.source, "source-layer": "landcover",
        layout: { visibility: "none" },
        paint: {
          "fill-color": ["case",
            ["match", ["get", "subclass"], ["scrub", "shrubbery", "heath"], true, false],
            "#94ac68",
            ["match", ["get", "class"],
              "wood", "#55966c",
              "grass", "#b6d981",
              "farmland", "#e7ce8e",
              "wetland", "#76bdb0",
              "rock", "#b6ada2",
              "sand", "#e3bf81",
              "rgba(0,0,0,0)"]
          ],
          "fill-opacity": ["interpolate", ["linear"], ["zoom"],
            7, 0.25, 12, 0.55, 16, 0.65],
          "fill-antialias": false,
        },
      }, anchor);
      if (map.getLayer(id)) added.push(id);
    }
    // Reuse Liberty's water filters, zoom limits and drawing order.
    // Only show these stronger colours while Off-Road is active.
    for (const [index, base] of style.layers.entries()) {
      if (base.id.startsWith("xt-dark-") ||
          (base.type !== "fill" && base.type !== "line") ||
          base.source !== road.source || base.layout?.visibility === "none") continue;

      const id = "xt-offroad-hydro-" + base.id;
      const nextId = style.layers[index + 1]?.id ?? OUTLINE;
      if (base.type === "fill" && base["source-layer"] === "water") {
        map.addLayer({
          ...base, id,
          layout: { ...base.layout, visibility: "none" },
          paint: {
            ...base.paint,
            "fill-color": ["case", ["==", ["get", "intermittent"], 1],
              "#91c9de", "#52add6"],
          },
        }, nextId);
      } else if (base.type === "line" && base["source-layer"] === "waterway") {
        map.addLayer({
          ...base, id,
          layout: { ...base.layout, visibility: "none" },
          paint: {
            ...base.paint,
            "line-color": ["case", ["==", ["get", "intermittent"], 1],
              "#539dc0", "#197daf"],
            "line-width": ["interpolate", ["linear"], ["zoom"],
              8, 0.65,
              13, ["case", ["==", ["get", "class"], "river"], 2.1, 1.25],
              17, ["case", ["==", ["get", "class"], "river"], 4.5, 2.2]],
          },
        }, nextId);
      } else {
        continue;
      }
      if (map.getLayer(id)) added.push(id);
    }

    for (const layer of offRoadLayers(road.source)) {
      map.addLayer(layer, before);
      if (!map.getLayer(layer.id)) throw new Error("Missing " + layer.id);
      added.push(layer.id);
    }
    return added;
  } catch (cause) {
    for (const id of added.reverse()) map.removeLayer(id);
    throw cause;
  }
}

// Small schematic previews avoid starting two extra WebGL maps on Android.
function Preview({ view }: { view: View }) {
  const dark = view === "Dark";
  return (
    <svg aria-hidden="true" viewBox="0 0 150 68"
      className="block h-16 w-full rounded-lg" preserveAspectRatio="xMidYMid slice">
      <rect width="150" height="68" fill={view === "Off-Road" ? "#eee7d2" : dark ? "#13181d" : "#f8f4f0"} />
      <path d="M0 0H102L80 15 83 39 50 57 22 43 0 60Z" fill={dark ? "#21392f" : "#c2dfb1"} />
      <path d="M120 -5Q87 18 114 34T98 75H165V-5Z" fill={dark ? "#164563" : "#89c9ee"} />
      <g fill="none" strokeLinecap="round" strokeLinejoin="round">
        <path d="M0 28L32 25 57 0M11 70L38 34 85 18 130 24M49 69L83 39 101 54 149 53"
          stroke={dark ? "#63737f" : "#fff"} strokeWidth="3" />
        <path d="M-4 64L25 51 51 43 69 28 101 7 113 -4" stroke={dark ? "#95a1aa" : "#e6af62"} strokeWidth="4" />
        {view === "Off-Road" && <>
          <path d="M0 20L27 32 45 10 81 28 131 8" stroke="#77401d" strokeDasharray="7 4" strokeWidth="3" />
          <path d="M57 70L80 51 124 42 150 20" stroke="#006b70" strokeDasharray="5 3" strokeWidth="3" />
        </>}
        <path d="M32 42L45 20 64 17 83 30 72 49 52 39Z" stroke="#211a19" strokeWidth="5" />
        <path d="M32 42L45 20 64 17 83 30 72 49 52 39Z" stroke="#ff4747" strokeWidth="3" />
      </g>
    </svg>
  );
}

function readView(key: string): View {
  try {
    const saved = window.localStorage.getItem(key);
    return saved === "Dark" || saved === "Off-Road" ? saved : "Standard";
  } catch {
    return "Standard";
  }
}

function saveView(key: string, view: View) {
  try {
    window.localStorage.setItem(key, view);
  } catch {
    console.warn("XTrail could not save the map preference on this device.");
  }
}

export default function DiscoveryMap() {
  const { currentUserId } = useUserAccess();
  const preferenceKey = "xtrail:discovery:view:v1:" +
    (currentUserId ? "user:" + currentUserId : "guest");
  return <AccountMap key={preferenceKey} preferenceKey={preferenceKey} />;
}

function AccountMap({ preferenceKey }: { preferenceKey: string }) {
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const standardIds = useRef<string[]>([]);
  const offRoadIds = useRef<string[]>([]);
  const darkIds = useRef<string[]>([]);
  const request = useRef<AbortController | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const [view, setView] = useState<View>("Standard");
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [attempt, setAttempt] = useState(0);

  function dismiss() {
    request.current?.abort();
    request.current = null;
    setBusy(false);
    setOpen(false);
    setNotice("");
    trigger.current?.focus({ preventScroll: true });
  }

  useEffect(() => {
    if (open) close.current?.focus({ preventScroll: true });
  }, [open]);

  useEffect(() => {
    if (!container.current) return;
    let map: MapLibreMap;
    setLoading(true);
    setError("");
    setSelected(false);
    setView("Standard");
    standardIds.current = [];
    darkIds.current = [];
    offRoadIds.current = [];
    try {
      map = new MapLibreMap({
        container: container.current, style: styles.Standard,
        center: [28.128, -25.809], zoom: 13, pitch: 0, bearing: 0,
        maxPitch: 0, dragRotate: false, touchPitch: false,
        attributionControl: { compact: false },
      });
    } catch (cause) {
      console.error("XTrail map startup", cause);
      setLoading(false);
      setError("Could not start the map on this device.");
      return;
    }
    mapRef.current = map;
    map.touchZoomRotate.disableRotation();
    map.addControl(new NavigationControl({ showCompass: false, showZoom: true }), "top-right");
    const timer = window.setTimeout(() => {
      setLoading(false);
      setError("Map loading timed out. Check your connection.");
    }, 20000);

    map.on("error", (event) => {
      // A single missing tile should not block an otherwise usable map.
      console.warn("XTrail map", event.error);
    });
    map.once("load", async () => {
      window.clearTimeout(timer);
      try {
        standardIds.current = map.getStyle().layers
          .filter(layer => layer.layout?.visibility !== "none")
          .map(layer => layer.id);
        addTrail(map);
        fitTrail(map, 0);
        map.on("click", (event) => {
          const hits = map.queryRenderedFeatures(event.point, { layers: [TOUCH] });
          setSelected(hits.length > 0);
        });
        map.on("mouseenter", TOUCH, () => { map.getCanvas().style.cursor = "pointer"; });
        map.on("mouseleave", TOUCH, () => { map.getCanvas().style.cursor = ""; });
        setError("");
        // Keep the loading cover in place until the saved view is ready.
        const saved = readView(preferenceKey);
        if (saved !== "Standard") {
          await choose(saved, true);
          if (mapRef.current !== map) return;
        }
      } catch (cause) {
        console.error("XTrail route", cause);
        setError("Unable to display the test trail.");
      }
      setLoading(false);
    });
    const observer = new ResizeObserver(() => map.resize());
    observer.observe(container.current);
    return () => {
      window.clearTimeout(timer);
      request.current?.abort();
      request.current = null;
      observer.disconnect();
      mapRef.current = null;
      map.remove();
    };
  }, [attempt, preferenceKey]);

  useEffect(() => {
    if (mapRef.current && !loading && !error) paintTrail(mapRef.current, selected, view);
  }, [view, selected, loading, error]);

  async function choose(next: View, restoring = false) {
    const map = mapRef.current;
    if (!map || request.current) return;
    if (!restoring && next === view) {
      saveView(preferenceKey, next);
      return dismiss();
    }
    setNotice("");
    if (next === "Off-Road" && !offRoadIds.current.length) {
      try {
        offRoadIds.current = addOffRoad(map);
      } catch (cause) {
        console.warn("XTrail Off-Road layers", cause);
        setNotice("Off-Road could not load. Tap Off-Road to retry.");
        return;
      }
    }
    if (next === "Dark" && !darkIds.current.length) {
      const controller = new AbortController();
      request.current = controller;
      setBusy(true);
      const timer = window.setTimeout(() => controller.abort(), 12000);
      try {
        const response = await fetch(styles.Dark, { signal: controller.signal });
        if (!response.ok) throw new Error("HTTP " + response.status);
        const style: Style = await response.json();
        if (mapRef.current !== map || request.current !== controller) return;
        darkIds.current = addDarkLayers(map, style);
      } catch (cause) {
        if (request.current === controller) {
          console.warn("XTrail Dark style", cause);
          setNotice("Dark could not load. Tap Dark to retry.");
        }
        return;
      } finally {
        window.clearTimeout(timer);
        if (request.current === controller) {
          request.current = null;
          setBusy(false);
        }
      }
    }
    for (const id of standardIds.current) {
      map.setLayoutProperty(id, "visibility", next === "Dark" ? "none" : "visible");
    }
    for (const id of darkIds.current) {
      map.setLayoutProperty(id, "visibility", next === "Dark" ? "visible" : "none");
    }
    for (const id of offRoadIds.current) {
      map.setLayoutProperty(id, "visibility", next === "Off-Road" ? "visible" : "none");
    }
    setView(next);
    if (!restoring) {
      saveView(preferenceKey, next);
      dismiss();
    }
  }

  const control = "absolute right-2.5 z-10 flex h-11 w-11 items-center justify-center rounded-xl bg-white text-neutral-900 shadow-lg";
  return (
    <div className="relative isolate h-[55vh] min-h-[400px] w-full overflow-hidden bg-neutral-900">
      <div ref={container} style={{ position: "absolute", inset: 0, width: "100%", height: "100%", touchAction: "none" }} />
      <div className="pointer-events-none absolute left-3 top-3 z-10 rounded-full bg-black/85 px-3 py-1.5 text-xs font-medium text-white">
        Private test route
      </div>
      {!loading && !error && <>
        <button type="button" className={control + " top-20"} aria-label="Show entire trail"
          onClick={() => mapRef.current && fitTrail(mapRef.current)}>
          <LocateFixed size={20} />
        </button>
        <button ref={trigger} type="button" className={control + " top-32"}
          aria-expanded={open} aria-label="Map settings" onClick={() => setOpen(true)}>
          <Layers size={21} />
        </button>
      </>}
      {loading && <div role="status" className="absolute inset-0 z-20 grid place-items-center bg-neutral-950 text-sm text-white">
        Loading XTrail map…
      </div>}
      {error && <div role="alert" className="absolute inset-x-4 top-32 z-20 rounded-2xl bg-neutral-950 p-4 text-center text-white">
        <p>{error}</p>
        <button type="button" className="mt-3 rounded-xl bg-red-600 px-5 py-2" onClick={() => setAttempt(n => n + 1)}>Retry</button>
      </div>}
      {selected && !open && !error && (
        <section aria-label="Selected trail" className="absolute inset-x-3 bottom-14 z-20 mx-auto max-h-[42%] max-w-md overflow-auto rounded-2xl border border-neutral-700 bg-neutral-950/95 p-3 text-white shadow-xl">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-xs uppercase tracking-wider text-yellow-400">Test trail</p>
              <h3 className="text-lg font-bold">{trail.name}</h3>
            </div>
            <button type="button" aria-label="Close trail details" onClick={() => setSelected(false)}
              className="rounded-full bg-neutral-800 p-3"><X size={17} /></button>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-3 text-sm">
            <span className="flex items-center gap-1"><Route size={16} className="text-red-500" />{trail.lengthKm.toFixed(2)} km</span>
            <span className="flex items-center gap-1"><Mountain size={16} className="text-orange-400" />{trail.difficulty}</span>
          </div>
          <div aria-label="Permitted vehicles" className="mt-2 flex flex-wrap gap-2">
            {trail.vehicleClass.map(vehicle => <span key={vehicle} className="rounded-full bg-neutral-800 px-3 py-1 text-xs">{vehicle}</span>)}
          </div>
          <button type="button" disabled className="mt-2 flex w-full items-center justify-center gap-2 rounded-xl bg-neutral-800 py-2 text-xs text-neutral-400">
            <Navigation size={14} /> Directions unavailable — entrance unverified
          </button>
        </section>
      )}
      {open && (
        <div className="absolute inset-x-0 top-0 bottom-14 z-30" onKeyDown={e => { if (e.key === "Escape") dismiss(); }}>
          <button type="button" tabIndex={-1} aria-label="Dismiss settings" className="absolute inset-0 h-full w-full bg-black/20" onClick={dismiss} />
          <section role="dialog" aria-label="Map settings" className="absolute inset-x-3 bottom-0 mx-auto max-h-full max-w-md overflow-auto rounded-3xl border border-white/15 bg-neutral-950 p-4 text-white shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold">Map settings</h3>
              <button ref={close} type="button" aria-label="Close map settings" onClick={dismiss} className="rounded-full bg-neutral-800 p-3"><X size={17} /></button>
            </div>
            <p className="mb-2 text-xs font-semibold uppercase tracking-widest text-neutral-400">Map type</p>
            <div className="grid grid-cols-3 gap-2">
              {(["Standard", "Dark", "Off-Road"] as const).map(item => (
                <button key={item} type="button" aria-pressed={view === item} disabled={busy}
                  className={"min-w-0 rounded-xl border-2 p-1 text-xs font-semibold " + (view === item ? "border-red-500 bg-red-500/10" : "border-neutral-700 bg-neutral-900")}
                  onClick={() => void choose(item)}>
                  <Preview view={item} />
                  <span className="mt-1 flex flex-wrap items-center justify-center gap-1">
                    {item}{view === item && <Check size={16} className="text-red-400" />}
                  </span>
                </button>
              ))}
            </div>
            <p role="status" className="mt-3 text-xs text-neutral-300">{busy ? "Loading Dark…" : notice || (view === "Off-Road" ? "Brown marks unpaved roads and tracks, grey marks paths and teal marks cycleways. Check access before riding." : "Your trail stays selected when you change views.")}</p>
          </section>
        </div>
      )}
    </div>
  );
}