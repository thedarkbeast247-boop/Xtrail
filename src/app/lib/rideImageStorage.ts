import type { RideImage } from "../utils/rideStats";

import {
  durableGetItem,
  durableRemoveItem,
  durableSetItem,
} from "./durableStorage";

export const RIDE_IMAGES_KEY =
  "xtrail_ride_images";

type RideImageStore = Record<
  string,
  RideImage[]
>;

function parseRideImageStore(
  raw: string
): RideImageStore {
  const parsed: unknown =
    JSON.parse(raw);

  if (
    !parsed ||
    typeof parsed !== "object" ||
    Array.isArray(parsed)
  ) {
    throw new Error(
      "Stored ride image data is not valid."
    );
  }

  for (
    const images of Object.values(
      parsed
    )
  ) {
    if (!Array.isArray(images)) {
      throw new Error(
        "Stored ride image data is not valid."
      );
    }
  }

  return parsed as RideImageStore;
}

export function validateRideImagesExportValue(
  raw: string
): void {
  parseRideImageStore(raw);
}

export async function getRideImagesExportValue(): Promise<string> {
  const raw =
    await durableGetItem(
      RIDE_IMAGES_KEY
    );

  return raw ?? "{}";
}

export async function replaceRideImagesFromExport(
  raw: string
): Promise<void> {
  const store =
    parseRideImageStore(raw);

  if (
    Object.keys(store).length === 0
  ) {
    await durableRemoveItem(
      RIDE_IMAGES_KEY
    );

    return;
  }

  await durableSetItem(
    RIDE_IMAGES_KEY,
    JSON.stringify(store)
  );
}

export async function clearAllRideImagesDurable(): Promise<void> {
  await durableRemoveItem(
    RIDE_IMAGES_KEY
  );
}

async function loadRideImageStore(): Promise<RideImageStore> {
  const raw =
    await durableGetItem(
      RIDE_IMAGES_KEY
    );

  if (!raw) {
    return {};
  }

  return parseRideImageStore(raw);
}

export async function loadRideImagesDurable(
  rideId: string
): Promise<RideImage[]> {
  try {
    const store =
      await loadRideImageStore();

    return store[rideId] ?? [];
  } catch (error) {
    console.error(
      "Failed to load durable ride images:",
      error
    );

    return [];
  }
}

export async function saveRideImagesDurable(
  rideId: string,
  images: RideImage[]
): Promise<void> {
  const store =
    await loadRideImageStore();

  store[rideId] = images;

  await durableSetItem(
    RIDE_IMAGES_KEY,
    JSON.stringify(store)
  );
}

export async function clearRideImagesDurable(
  rideId: string
): Promise<void> {
  const store =
    await loadRideImageStore();

  delete store[rideId];

  if (
    Object.keys(store).length === 0
  ) {
    await durableRemoveItem(
      RIDE_IMAGES_KEY
    );

    return;
  }

  await durableSetItem(
    RIDE_IMAGES_KEY,
    JSON.stringify(store)
  );
}

export function readImageFileAsDataUrl(
  file: File
): Promise<string> {
  return new Promise(
    (resolve, reject) => {
      const reader =
        new FileReader();

      reader.onload = () => {
        if (
          typeof reader.result ===
          "string"
        ) {
          resolve(reader.result);
          return;
        }

        reject(
          new Error(
            "Could not read image file."
          )
        );
      };

      reader.onerror = () => {
        reject(
          reader.error ??
            new Error(
              "Could not read image file."
            )
        );
      };

      reader.readAsDataURL(file);
    }
  );
}