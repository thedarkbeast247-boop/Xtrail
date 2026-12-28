import type { LineLayerSpecification } from "maplibre-gl";

// Background features only. XTrail route selection stays on its own layer.
export function offRoadLayers(source: string): LineLayerSpecification[] {
  function line(
    name: string,
    filter: import("maplibre-gl").ExpressionSpecification,
    color: string,
    width: number,
    dash?: number[]
  ): LineLayerSpecification {
    return {
      id: "xt-offroad-" + name,
      type: "line",
      source,
      "source-layer": "transportation",
      minzoom: 11,
      filter: ["all", ["==", ["geometry-type"], "LineString"], filter],
      layout: {
        visibility: "none",
        "line-join": "round",
        "line-cap": name === "footway" ? "round" : "butt",
      },
      paint: {
        "line-color": color,
        "line-width": ["interpolate", ["linear"], ["zoom"],
          11, width * 0.45, 15, width, 18, width * 1.4],
        ...(dash ? { "line-dasharray": dash } : {}),
      },
    };
  }

  // A thin light edge keeps the gaps visible over the underlying Liberty road.
  const track = line("track", ["==", ["get", "class"], "track"],
    "#663819", 2.9, [4.5, 2]);
  const trackEdge: LineLayerSpecification = {
    ...track,
    id: "xt-offroad-track-edge",
    paint: {
      "line-color": "#fff4de",
      "line-opacity": 0.85,
      "line-width": ["interpolate", ["linear"], ["zoom"],
        11, 2, 15, 4.4, 18, 5.8],
    },
  };

  // Cover the competing white dashes under general paths at close zoom.
  const path = line("path", ["all",
      ["==", ["get", "class"], "path"],
      ["match", ["get", "subclass"],
        ["cycleway", "footway", "pedestrian", "steps"], false, true]
    ], "#47433f", 2.1, [2, 1.6]);
  const pathEdge: LineLayerSpecification = {
    ...path,
    id: "xt-offroad-path-edge",
    paint: {
      "line-color": "#fffdf6",
      "line-width": ["interpolate", ["linear"], ["zoom"],
        11, 1.6, 15, 3.6, 18, 5.6, 20, 8],
    },
  };

  return [
    line("unpaved", ["all",
      ["==", ["get", "surface"], "unpaved"],
      ["match", ["get", "class"],
        ["primary", "secondary", "tertiary", "minor", "service"], true, false]
    ], "#a45b26", 2.5),
    trackEdge,
    track,
    pathEdge,
    path,
    line("footway", ["all",
      ["==", ["get", "class"], "path"],
      ["match", ["get", "subclass"],
        ["footway", "pedestrian", "steps"], true, false]
    ], "#575567", 1.9, [0.15, 2.2]),
    line("cycleway", ["all",
      ["==", ["get", "class"], "path"],
      ["==", ["get", "subclass"], "cycleway"]
    ], "#00655b", 2.5, [3, 1.6]),
  ];
}