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
      layout: { visibility: "none", "line-join": "round" },
      paint: {
        "line-color": color,
        "line-width": ["interpolate", ["linear"], ["zoom"],
          11, width * 0.45, 15, width, 18, width * 1.4],
        ...(dash ? { "line-dasharray": dash } : {}),
      },
    };
  }

  return [
    line("unpaved", ["all",
      ["==", ["get", "surface"], "unpaved"],
      ["match", ["get", "class"],
        ["primary", "secondary", "tertiary", "minor", "service"], true, false]
    ], "#a45b26", 3),
    line("track", ["==", ["get", "class"], "track"],
      "#77401d", 2.6, [4, 1.5]),
    line("path", ["all",
      ["==", ["get", "class"], "path"],
      ["match", ["get", "subclass"],
        ["cycleway", "footway", "pedestrian", "steps"], false, true]
    ], "#57534e", 1.8, [2, 1.5]),
    line("footway", ["all",
      ["==", ["get", "class"], "path"],
      ["match", ["get", "subclass"],
        ["footway", "pedestrian", "steps"], true, false]
    ], "#686678", 1.5, [1, 2]),
    line("cycleway", ["all",
      ["==", ["get", "class"], "path"],
      ["==", ["get", "subclass"], "cycleway"]
    ], "#006b70", 2.2, [3, 1.5]),
  ];
}