import type { SavedRide } from "../utils/rideStats";
import { validateLocalRide } from "./rideValidation";
import { RIDE_PHOTO_BUCKET, requireRidePhotoPath, withRideTimeout, type RideCloudClient } from "./rideCloudApi";

const LIMIT = 1048576;
async function digest(blob: Blob) {
  const hash = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
  return Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, "0")).join("");
}
function dataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("Ride photo could not be read."));
    reader.onerror = () => reject(new Error("Ride photo could not be read."));
    reader.readAsDataURL(blob);
  });
}

export function createRideImageSession(client: RideCloudClient, userId: string, check: () => void) {
  const uploaded = new Map<string, string>();
  async function download(rideId: string, path: string) {
    requireRidePhotoPath(userId, rideId, path); check();
    const { data, error } = await withRideTimeout(client.storage.from(RIDE_PHOTO_BUCKET).download(path));
    check();
    if (error || !data) throw new Error(`Ride photo download failed: ${error?.message ?? "empty file"}`);
    if (data.size > LIMIT || await digest(data) !== path.split("/")[2].split(".")[0]) {
      throw new Error("A downloaded ride photo failed its integrity check.");
    }
    const extension = path.split(".").pop();
    return new Blob([data], { type: `image/${extension}` });
  }
  async function upload(rideId: string, source: string, remoteAllowed: boolean): Promise<string> {
    if (!source) return source;
    if (remoteAllowed && /^https:\/\//i.test(source)) return source;
    const known = uploaded.get(`${rideId}:${source}`);
    if (known) return known;
    if (!/^data:image\/(png|jpeg|webp|gif|avif);base64,/i.test(source)) {
      throw new Error("A ride photo must be saved from this device before it can sync.");
    }
    check();
    // Fetch only embedded local bytes. Never fetch arbitrary image URLs with credentials.
    const response = await fetch(source);
    const blob = await response.blob();
    if (blob.size > LIMIT || blob.size === 0) throw new Error("A ride photo exceeds the 1 MiB cloud limit or is empty.");
    const extension = blob.type.split("/")[1].toLowerCase();
    const hash = await digest(blob);
    const path = `${userId}/${rideId}/${hash}.${extension}`;
    requireRidePhotoPath(userId, rideId, path); check();
    const { error } = await withRideTimeout(client.storage.from(RIDE_PHOTO_BUCKET).upload(path, blob, {
      contentType: blob.type, upsert: false, cacheControl: "3600",
    }));
    check();
    if (error) {
      // A previous interrupted request or another tab may have uploaded it.
      // Only accept an existing object after checking its exact byte hash.
      try { await download(rideId, path); }
      catch { throw new Error(`Ride photo upload failed: ${error.message}`); }
    }
    uploaded.set(`${rideId}:${source}`, path);
    return path;
  }
  async function map(ride: SavedRide, direction: "upload" | "download") {
    const copy = structuredClone(ride);
    async function source(value: string | undefined, remoteAllowed: boolean) {
      if (!value) return value;
      if (direction === "upload") return upload(ride.id, value, remoteAllowed);
      if (remoteAllowed && /^https:\/\//i.test(value)) return value;
      return dataUrl(await download(ride.id, value));
    }
    copy.trailImageUrl = await source(copy.trailImageUrl, true);
    copy.coverImageUrl = await source(copy.coverImageUrl, true);
    for (const photo of copy.galleryImages ?? []) {
      photo.url = (await source(photo.url, false))!;
      photo.thumbnailUrl = await source(photo.thumbnailUrl, false);
    }
    if (direction === "download") validateLocalRide(copy);
    return copy;
  }
  return {
    prepare: (ride: SavedRide) => map(ride, "upload"),
    hydrate: (ride: SavedRide) => map(ride, "download"),
  };
}
