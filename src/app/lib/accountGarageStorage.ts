import type { Vehicle } from "../types/vehicle";
import type { Service } from "../types/service";

import {
  durableGetItem,
  durableSetItem,
} from "./durableStorage";

export const ACCOUNT_STORAGE_PREFIX = "xtrail:account:";

function accountKey(userId: string, item: string): string {
  const validUserId =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  if (!validUserId.test(userId)) {
    throw new Error(
      "A signed-in account is required for Garage storage."
    );
  }

  return `${ACCOUNT_STORAGE_PREFIX}${userId}:${item}`;
}

function parseArray<T>(raw: string | null, label: string): T[] {
  if (raw === null) {
    return [];
  }

  const parsed: unknown = JSON.parse(raw);

  if (!Array.isArray(parsed)) {
    throw new Error(`Stored account ${label} data is not valid.`);
  }

  return parsed as T[];
}

// Keep writes ordered for each account and data collection.
const pendingWrites = new Map<string, Promise<void>>();

function saveArray(
  key: string,
  items: unknown[]
): Promise<void> {
  const raw = JSON.stringify(items);
  const previous = pendingWrites.get(key) ?? Promise.resolve();

  const next = previous
    .catch(() => {
      // A failed earlier save must not block a later retry.
    })
    .then(() => durableSetItem(key, raw));

  pendingWrites.set(key, next);

  const cleanup = () => {
    if (pendingWrites.get(key) === next) {
      pendingWrites.delete(key);
    }
  };

  void next.then(cleanup, cleanup);

  return next;
}

export async function loadAccountVehicles(
  userId: string
): Promise<Vehicle[]> {
  const raw = await durableGetItem(
    accountKey(userId, "vehicles")
  );

  return parseArray<Vehicle>(raw, "vehicle");
}

export function saveAccountVehicles(
  userId: string,
  vehicles: Vehicle[]
): Promise<void> {
  return saveArray(
    accountKey(userId, "vehicles"),
    vehicles
  );
}

export async function loadAccountServices(
  userId: string
): Promise<Service[]> {
  const raw = await durableGetItem(
    accountKey(userId, "services")
  );

  return parseArray<Service>(raw, "service");
}

export function saveAccountServices(
  userId: string,
  services: Service[]
): Promise<void> {
  return saveArray(
    accountKey(userId, "services"),
    services
  );
}

export function loadAccountActiveVehicleId(
  userId: string
): string | null {
  return localStorage.getItem(
    accountKey(userId, "active-vehicle-id")
  );
}

export function saveAccountActiveVehicleId(
  userId: string,
  vehicleId: string | null
): void {
  const key = accountKey(userId, "active-vehicle-id");

  if (vehicleId === null) {
    localStorage.removeItem(key);
    return;
  }

  localStorage.setItem(key, vehicleId);
}