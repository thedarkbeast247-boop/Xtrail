import type { Vehicle } from "../types/vehicle";
import type { Service } from "../types/service";

import { createGarageAccountClient } from "./garageAccountClient";

export interface CloudGarageSnapshot {
  revision: number;
  vehicles: Vehicle[];
  services: Service[];
}

export class GarageConflictError extends Error {
  constructor() {
    super(
      "Your Garage changed in another session. Your latest changes have not been saved to the cloud."
    );

    this.name = "GarageConflictError";
  }
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const VEHICLE_TYPES = new Set([
  "dirt-bike",
  "adventure-bike",
  "quad",
  "sxs",
  "4x4",
  "other",
]);

function isRecord(
  value: unknown
): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value)
  );
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function hasStrings(
  value: Record<string, unknown>,
  keys: string[]
): boolean {
  return keys.every((key) => typeof value[key] === "string");
}

function validateImageReference(
  value: unknown,
  userId: string,
  vehicleId: string
): void {
  if (value === undefined || value === "") {
    return;
  }

  if (typeof value !== "string") {
    throw new Error("A Garage image reference is invalid.");
  }

  const parts = value.split("/");

  if (
    parts.length !== 3 ||
    parts[0] !== userId ||
    parts[1] !== vehicleId ||
    !/^[0-9a-f-]+\.(webp|png)$/i.test(parts[2])
  ) {
    throw new Error(
      "Garage images must be uploaded before saving the cloud record."
    );
  }
}

function parseSnapshot(
  value: unknown,
  userId: string
): CloudGarageSnapshot {
  if (
    !isRecord(value) ||
    typeof value.revision !== "number" ||
    !Number.isSafeInteger(value.revision) ||
    value.revision < 0 ||
    !Array.isArray(value.vehicles) ||
    !Array.isArray(value.services)
  ) {
    throw new Error("The cloud Garage response is invalid.");
  }

  const vehicleIds = new Set<string>();

  for (const vehicle of value.vehicles) {
    if (
      !isRecord(vehicle) ||
      typeof vehicle.id !== "string" ||
      !UUID_PATTERN.test(vehicle.id) ||
      vehicleIds.has(vehicle.id) ||
      !hasStrings(vehicle, [
        "name",
        "brand",
        "model",
        "createdAt",
        "updatedAt",
      ]) ||
      typeof vehicle.type !== "string" ||
      !VEHICLE_TYPES.has(vehicle.type) ||
      !isFiniteNumber(vehicle.year) ||
      !isFiniteNumber(vehicle.hours) ||
      !isFiniteNumber(vehicle.mileage)
    ) {
      throw new Error("The cloud Garage contains invalid vehicle data.");
    }

    validateImageReference(vehicle.image, userId, vehicle.id);
    validateImageReference(vehicle.bannerImage, userId, vehicle.id);

    vehicleIds.add(vehicle.id);
  }

  const serviceIds = new Set<string>();

  for (const service of value.services) {
    if (
      !isRecord(service) ||
      typeof service.id !== "string" ||
      !UUID_PATTERN.test(service.id) ||
      serviceIds.has(service.id) ||
      typeof service.vehicleId !== "string" ||
      !vehicleIds.has(service.vehicleId) ||
      !hasStrings(service, [
        "title",
        "date",
        "createdAt",
        "updatedAt",
      ]) ||
      (service.cost !== undefined &&
        !isFiniteNumber(service.cost)) ||
      (service.hours !== undefined &&
        !isFiniteNumber(service.hours)) ||
      (service.mileage !== undefined &&
        !isFiniteNumber(service.mileage))
    ) {
      throw new Error("The cloud Garage contains invalid service data.");
    }

    serviceIds.add(service.id);
  }

  return {
    revision: value.revision,
    vehicles: value.vehicles as Vehicle[],
    services: value.services as Service[],
  };
}

export async function loadCloudGarage(
  userId: string
): Promise<CloudGarageSnapshot> {
  const client = await createGarageAccountClient(userId);

  const { data, error } = await client.rpc(
    "xtrail_load_garage"
  );

  if (error) {
    throw new Error(
      `Your cloud Garage could not be loaded: ${error.message}`
    );
  }

  return parseSnapshot(data, userId);
}

export async function saveCloudGarage(
  userId: string,
  snapshot: CloudGarageSnapshot
): Promise<number> {
  // Validate and capture the complete submitted state before
  // waiting for authentication or starting a network request.
  const captured = parseSnapshot(
    JSON.parse(JSON.stringify(snapshot)) as unknown,
    userId
  );

  const client = await createGarageAccountClient(userId);

  const { data, error } = await client.rpc(
    "xtrail_save_garage",
    {
      p_expected_revision: captured.revision,
      p_vehicles: captured.vehicles,
      p_services: captured.services,
    }
  );

  if (error) {
    if (
      error.code === "P0001" &&
      error.message.includes("GARAGE_CONFLICT")
    ) {
      throw new GarageConflictError();
    }

    throw new Error(
      `Your Garage could not be saved to the cloud: ${error.message}`
    );
  }

  if (
    typeof data !== "number" ||
    !Number.isSafeInteger(data) ||
    data !== captured.revision + 1
  ) {
    throw new Error(
      "The cloud save returned an unexpected version. Reload to check the saved Garage before retrying."
    );
  }

  return data;
}