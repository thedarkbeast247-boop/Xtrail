import type { Track } from "../types/track";

type DiscoveryTestTrail = Pick<
  Track,
  | "id"
  | "name"
  | "difficulty"
  | "vehicleClass"
  | "routePoints"
  | "publicationStatus"
> & {
  lengthKm: number;
  visitorEntrance: {
    lat: number;
    lng: number;
    verified: boolean;
  } | null;
};

// Fictional development route.
// Never use this route for real-world navigation.

export const discoveryTestTrail: DiscoveryTestTrail = {
  id: "xtrail-private-test-001",

  name: "XTrail Ridge Loop",

  difficulty: "Intermediate",

  lengthKm: 3.17,

  vehicleClass: [
    "Motocross",
    "ATV",
    "Dual-Sport",
  ],

  publicationStatus: "draft",

  // No verified visitor entrance yet.
  visitorEntrance: null,

  // Same coordinate structure as the Track Editor.
  routePoints: [
    { lat: -25.812, lng: 28.123 },
    { lat: -25.809, lng: 28.124 },
    { lat: -25.808, lng: 28.128 },
    { lat: -25.805, lng: 28.130 },
    { lat: -25.807, lng: 28.134 },
    { lat: -25.811, lng: 28.132 },
    { lat: -25.813, lng: 28.129 },
    { lat: -25.811, lng: 28.126 },
    { lat: -25.812, lng: 28.123 },
  ],
};

// Convert XTrail coordinates to GeoJSON format.

export const discoveryTestRouteGeoJSON = {
  type: "Feature" as const,

  id: discoveryTestTrail.id,

  properties: {
    trailId: discoveryTestTrail.id,
    name: discoveryTestTrail.name,
    difficulty: discoveryTestTrail.difficulty,
    distanceKm: discoveryTestTrail.lengthKm,
  },

  geometry: {
    type: "LineString" as const,

    coordinates: discoveryTestTrail.routePoints.map(
      ({ lat, lng, elevation }) =>
        elevation !== undefined
          ? [lng, lat, elevation]
          : [lng, lat]
    ),
  },
};