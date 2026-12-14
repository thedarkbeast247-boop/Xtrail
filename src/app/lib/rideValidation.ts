import type { RideImage, SavedRide } from "../utils/rideStats";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function requireRideAccount(userId: string): void {
  if (!UUID.test(userId)) throw new Error("A valid ride account is required.");
}

export function requireRideId(id: string): void {
  if (!UUID.test(id)) throw new Error("A valid ride ID is required.");
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonNegative(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function date(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "" && Number.isFinite(Date.parse(value));
}

function imageSource(value: unknown): value is string {
  // Blob URLs expire when their page closes, so never persist them as images.
  // Data URLs are local image bytes; cloud upload paths will be resolved by
  // the later cloud-image adapter before being passed to this local store.
  return typeof value === "string" && (
    value === "" || /^https:\/\//i.test(value) ||
    /^data:image\/(png|jpeg|webp|gif|avif);base64,[a-z0-9+/=\r\n]+$/i.test(value)
  );
}

function validateImage(value: unknown): asserts value is RideImage {
  if (!record(value) || typeof value.id !== "string" || !UUID.test(value.id) ||
      !imageSource(value.url) || value.url === "" || !date(value.uploadedAt) ||
      (value.thumbnailUrl !== undefined && !imageSource(value.thumbnailUrl)) ||
      (value.fileName !== undefined && typeof value.fileName !== "string")) {
    throw new Error("A ride photo is invalid or cannot survive an app restart.");
  }
}

export function validateLocalRide(value: unknown): asserts value is SavedRide {
  if (!record(value) || typeof value.id !== "string" || !UUID.test(value.id) ||
      typeof value.trailName !== "string" || value.trailName.trim() === "" ||
      !nonNegative(value.durationSeconds) || !nonNegative(value.distanceKm) ||
      !nonNegative(value.avgSpeedKmh) || !date(value.finishedAt)) {
    throw new Error("The ride has invalid details. Its existing stored copy has not been replaced.");
  }
  if (value.recordingEngine !== undefined && !["demo", "gps"].includes(value.recordingEngine as string)) {
    throw new Error("The ride recording engine is invalid.");
  }
  for (const key of ["trailId", "vehicleName", "vehicleType", "routePathData"] as const) {
    if (value[key] !== undefined && typeof value[key] !== "string") {
      throw new Error(`The ride field ${key} is invalid.`);
    }
  }
  if (value.vehicleId !== undefined &&
      (typeof value.vehicleId !== "string" || !UUID.test(value.vehicleId))) {
    throw new Error("The ride vehicle ID is invalid.");
  }
  for (const key of ["trailImageUrl", "coverImageUrl"] as const) {
    if (value[key] !== undefined && !imageSource(value[key])) {
      throw new Error(`The ride field ${key} is not a permanent image reference.`);
    }
  }
  if (value.galleryImages !== undefined) {
    if (!Array.isArray(value.galleryImages) || value.galleryImages.length > 5) {
      throw new Error("A ride can contain at most five gallery photos.");
    }
    const ids = new Set<string>();
    for (const item of value.galleryImages) {
      validateImage(item);
      if (ids.has(item.id)) throw new Error("The ride contains duplicate photo IDs.");
      ids.add(item.id);
    }
  }
}
