import type { Vehicle } from "../types/vehicle";
import { uploadGarageImage, downloadGarageImage } from "./garageImageStorage";

function blobDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => typeof reader.result === "string"
      ? resolve(reader.result)
      : reject(new Error("The Garage image could not be read."));
    reader.onerror = () => reject(new Error("The Garage image could not be read."));
    reader.readAsDataURL(blob);
  });
}

export function createGarageImageSession(userId: string) {
  const references = new Map<string, string>();
  const displays = new Map<string, Promise<string>>();
  const key = (vehicleId: string, source: string) => `${vehicleId}:${source}`;

  async function display(vehicleId: string, path: string): Promise<string> {
    if (!path) return "";
    let pending = displays.get(path);
    if (!pending) {
      pending = downloadGarageImage(userId, path).then(blobDataUrl);
      displays.set(path, pending);
      void pending.catch(() => { displays.delete(path); });
    }
    const source = await pending;
    references.set(key(vehicleId, source), path);
    return source;
  }

  async function prepare(vehicleId: string, source: string): Promise<string> {
    if (!source) return "";
    const known = references.get(key(vehicleId, source));
    if (known) return known;

    if (
      source.startsWith(`${userId}/${vehicleId}/`) &&
      /^[0-9a-f-]+\.(webp|png)$/i.test(source.split("/")[2] ?? "") &&
      source.split("/").length === 3
    ) return source;

    const url = new URL(source, window.location.href);
    const localImage = source.startsWith("data:image/") || url.protocol === "blob:";
    const sameSite = url.origin === window.location.origin &&
      (url.protocol === "http:" || url.protocol === "https:");

    if (!localImage && !sameSite) {
      throw new Error("Please upload this vehicle photo from your device before syncing it.");
    }

    const response = await fetch(url.href, {
      credentials: "omit",
      redirect: "error",
    });
    if (!response.ok) throw new Error("A vehicle image could not be opened for upload.");
    const path = await uploadGarageImage(userId, vehicleId, await response.blob());
    references.set(key(vehicleId, source), path);
    return path;
  }

  return {
    async displayVehicles(vehicles: Vehicle[]): Promise<Vehicle[]> {
      const result: Vehicle[] = [];
      for (const vehicle of vehicles) {
        result.push({
          ...vehicle,
          image: await display(vehicle.id, vehicle.image ?? ""),
          bannerImage: await display(vehicle.id, vehicle.bannerImage ?? ""),
        });
      }
      return result;
    },
    async prepareVehicles(vehicles: Vehicle[]): Promise<Vehicle[]> {
      const result: Vehicle[] = [];
      for (const vehicle of vehicles) {
        result.push({
          ...vehicle,
          image: await prepare(vehicle.id, vehicle.image ?? ""),
          bannerImage: await prepare(vehicle.id, vehicle.bannerImage ?? ""),
        });
      }
      return result;
    },
  };
}
