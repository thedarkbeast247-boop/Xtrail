import { createClient } from "@supabase/supabase-js";
import { supabase } from "./supabase";
import { requireRideAccount, requireRideId, validateLocalRide } from "./rideValidation";
import type { CloudRideCopy, PendingRideWrite } from "./accountRideStorage";
import type { SavedRide } from "../utils/rideStats";

export type RideCloudClient = Awaited<ReturnType<typeof createRideCloudClient>>;
export const RIDE_PHOTO_BUCKET = "ride-images";
export class RideConflictError extends Error {
  constructor() { super("This ride also changed on another device."); this.name = "RideConflictError"; }
}
export class RideSyncStopped extends Error {}

export function withRideTimeout<T>(promise: PromiseLike<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("The ride connection timed out. Your device copy is safe; retry when connected.")), 25000);
    Promise.resolve(promise).then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

// Every request uses this captured identity, including photo requests. A switch
// in the shared auth client cannot redirect an upload to a different account.
export async function createRideCloudClient(userId: string) {
  requireRideAccount(userId);
  const { data: { session }, error } = await withRideTimeout(supabase.auth.getSession());
  if (error || !session || session.user.id !== userId) throw new Error("Sign in again before syncing rides.");
  const token = session.access_token;
  const { data: { user }, error: userError } = await withRideTimeout(supabase.auth.getUser(token));
  if (userError || !user || user.id !== userId) throw new Error("Could not verify this ride account. Reconnect or sign in again.");
  const url = import.meta.env.VITE_SUPABASE_URL?.trim();
  const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim();
  if (!url || !key) throw new Error("Supabase configuration is missing.");
  return createClient(url, key, {
    accessToken: async () => token,
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: async (input, init) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 25000);
      try { return await fetch(input, { ...init, signal: controller.signal }); }
      finally { clearTimeout(timer); }
    } },
  });
}

export function requireRidePhotoPath(userId: string, rideId: string, path: string) {
  const parts = path.split("/");
  if (parts.length !== 3 || parts[0] !== userId || parts[1] !== rideId ||
      !/^[a-f0-9]{64}\.(png|webp|jpeg|gif|avif)$/.test(parts[2])) {
    throw new Error("The cloud ride contains an invalid private photo reference.");
  }
}

export function validateCloudRide(userId: string, rideId: string, value: unknown): asserts value is SavedRide {
  if (!value || typeof value !== "object") throw new Error("The cloud ride details are invalid.");
  const ride = value as SavedRide;
  const localShape = structuredClone(ride);
  for (const key of ["trailImageUrl", "coverImageUrl"] as const) {
    const source = ride[key];
    if (source && !/^https:\/\//i.test(source)) {
      requireRidePhotoPath(userId, rideId, source); localShape[key] = "";
    }
    if (source?.startsWith("data:")) throw new Error("Cloud rides cannot contain embedded images.");
  }
  localShape.galleryImages = ride.galleryImages?.map(photo => {
    requireRidePhotoPath(userId, rideId, photo.url);
    if (photo.thumbnailUrl) requireRidePhotoPath(userId, rideId, photo.thumbnailUrl);
    return { ...photo, url: "data:image/png;base64,AAAA", thumbnailUrl: undefined };
  });
  validateLocalRide(localShape);
  if (ride.id !== rideId) throw new Error("The cloud ride IDs do not match.");
}

export function parseCloudRide(userId: string, value: unknown): CloudRideCopy {
  const row = value as { user_id?: unknown; id?: unknown; revision?: unknown; deleted?: unknown; data?: unknown } | null;
  if (!row || row.user_id !== userId || typeof row.id !== "string" ||
      typeof row.revision !== "number" || !Number.isSafeInteger(row.revision) || row.revision < 1 ||
      typeof row.deleted !== "boolean") throw new Error("The cloud ride response is invalid.");
  requireRideId(row.id);
  if (row.deleted) {
    if (row.data !== null) throw new Error("The cloud ride deletion is invalid.");
  } else validateCloudRide(userId, row.id, row.data);
  return { userId, rideId: row.id, revision: row.revision, deleted: row.deleted, ride: row.data as SavedRide | null };
}

export async function loadCloudRidePage(client: RideCloudClient, userId: string, after: string | null) {
  let query = client.from("account_rides").select("user_id,id,revision,deleted,data")
    .eq("user_id", userId).order("id").limit(100);
  if (after) query = query.gt("id", after);
  const { data, error } = await withRideTimeout(query);
  if (error) {
    if (error.code === "42P01" || error.code === "PGRST205") throw new Error("Ride cloud setup is not installed yet. Your rides remain saved on this device.");
    throw new Error(`Ride cloud could not be read: ${error.message}`);
  }
  if (!Array.isArray(data)) throw new Error("The cloud ride list is invalid.");
  return data.map(row => parseCloudRide(userId, row));
}

export async function saveCloudRide(client: RideCloudClient, sent: PendingRideWrite, ride: SavedRide | null): Promise<number> {
  if (!sent.deleted) validateCloudRide(sent.userId, sent.rideId, ride);
  const { data, error } = await withRideTimeout(client.rpc("xtrail_save_ride", {
    p_ride_id: sent.rideId, p_mutation_id: sent.mutationId,
    p_expected_revision: sent.expectedRevision, p_deleted: sent.deleted, p_data: ride,
  }));
  if (error) {
    if (error.code === "PGRST202") throw new Error("Ride cloud setup is not installed yet. Your rides remain saved on this device.");
    if (error.code === "P0001" && error.message.includes("RIDE_CONFLICT")) throw new RideConflictError();
    throw new Error(`Ride cloud save failed: ${error.message}`);
  }
  if (!Number.isSafeInteger(data) || data !== sent.expectedRevision + 1) throw new Error("The ride cloud returned an unexpected version. Retry to confirm the saved copy.");
  return data as number;
}
