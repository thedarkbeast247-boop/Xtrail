import type { GarageData } from "./garageSyncController";
import { ACCOUNT_STORAGE_PREFIX } from "./accountGarageStorage";
import { durableGetItem, durableSetItem } from "./durableStorage";
import { requireRideAccount, requireRideId } from "./rideValidation";

export interface OfflineGarageCache {
  format: 1;
  userId: string;
  revision: number;
  cachedAt: string;
  data: GarageData;
}

const writes = new Map<string, Promise<void>>();
const cacheKey = (userId: string) => {
  requireRideAccount(userId);
  return `${ACCOUNT_STORAGE_PREFIX}${userId}:offline-garage-v1`;
};

function validate(row: OfflineGarageCache, userId: string): void {
  if (!row || row.format !== 1 || row.userId !== userId ||
      !Number.isSafeInteger(row.revision) || row.revision < 0 ||
      !Number.isFinite(Date.parse(row.cachedAt)) || !row.data ||
      !Array.isArray(row.data.vehicles) || !Array.isArray(row.data.services) ||
      !(row.data.activeVehicleId === null || typeof row.data.activeVehicleId === "string")) {
    throw new Error("The saved Garage cache is invalid. Its stored copy has been left untouched.");
  }
  const ids = new Set<string>();
  for (const vehicle of row.data.vehicles) {
    if (!vehicle || typeof vehicle.id !== "string") throw new Error("The cached vehicle is invalid.");
    requireRideId(vehicle.id);
    if (ids.has(vehicle.id)) throw new Error("Duplicate vehicles in the Garage cache.");
    ids.add(vehicle.id);
    for (const field of ["name", "brand", "model", "createdAt", "updatedAt"] as const) {
      if (typeof vehicle[field] !== "string") throw new Error("The cached vehicle details are invalid.");
    }
    if (!["dirt-bike", "adventure-bike", "quad", "sxs", "4x4", "other"].includes(vehicle.type) ||
        ![vehicle.year, vehicle.hours, vehicle.mileage].every(n => typeof n === "number" && Number.isFinite(n))) {
      throw new Error("The cached vehicle measurements are invalid.");
    }
    for (const image of [vehicle.image, vehicle.bannerImage]) {
      // Require embedded image bytes, never signed URLs, blob URLs or paths
      // which would need a network request when reopening offline.
      if (image !== undefined && image !== "" &&
          (typeof image !== "string" || !/^data:image\//i.test(image))) {
        throw new Error("This Garage photo is not ready for offline use. Open Garage online first.");
      }
    }
  }
  const serviceIds = new Set<string>();
  for (const service of row.data.services) {
    if (!service || typeof service.id !== "string") throw new Error("The cached service is invalid.");
    requireRideId(service.id);
    if (serviceIds.has(service.id) || !ids.has(service.vehicleId)) throw new Error("The cached service relationship is invalid.");
    serviceIds.add(service.id);
    for (const field of ["title", "date", "createdAt", "updatedAt"] as const) {
      if (typeof service[field] !== "string") throw new Error("The cached service details are invalid.");
    }
    for (const n of [service.cost, service.hours, service.mileage]) {
      if (n !== undefined && (typeof n !== "number" || !Number.isFinite(n))) throw new Error("The cached service measurements are invalid.");
    }
  }
}

export async function saveGarageCache(userId: string, revision: number, data: GarageData): Promise<void> {
  const key = cacheKey(userId);
  const row: OfflineGarageCache = {
    format: 1, userId, revision, cachedAt: new Date().toISOString(), data: structuredClone(data),
  };
  validate(row, userId);
  const raw = JSON.stringify(row);
  const next = (writes.get(key) ?? Promise.resolve()).catch(() => {}).then(async () => {
    const priorRaw = await durableGetItem(key);
    if (priorRaw !== null) {
      try {
        const prior = JSON.parse(priorRaw) as OfflineGarageCache;
        validate(prior, userId);
        // A delayed load from an earlier provider instance must not replace
        // a newer confirmed snapshot written by this app instance.
        if (prior.revision > revision) return;
      } catch { /* A fresh validated online snapshot can repair a derived cache. */ }
    }
    await durableSetItem(key, raw);
  });
  writes.set(key, next);
  const clear = () => { if (writes.get(key) === next) writes.delete(key); };
  void next.then(clear, clear);
  await next;
}

export async function loadGarageCache(userId: string): Promise<OfflineGarageCache | null> {
  const key = cacheKey(userId);
  await writes.get(key);
  const raw = await durableGetItem(key);
  if (raw === null) return null;
  const row = JSON.parse(raw) as OfflineGarageCache;
  validate(row, userId);
  return row;
}
