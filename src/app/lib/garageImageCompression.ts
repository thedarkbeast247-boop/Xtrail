export const GARAGE_IMAGE_MAX_BYTES = 1048576;

// Aim below the upload limit to conserve free storage.
const TARGET_BYTES = 250 * 1024;
const MAX_DIMENSION = 1600;

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();

    image.onload = () => resolve(image);

    image.onerror = () => {
      reject(new Error("This image could not be opened."));
    };

    image.src = url;
  });
}

function encodeCanvas(
  canvas: HTMLCanvasElement,
  quality: number
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error("This image could not be compressed."));
          return;
        }

        resolve(blob);
      },
      "image/webp",
      quality
    );
  });
}

export async function compressGarageImage(
  source: Blob
): Promise<Blob> {
  if (!source.type.startsWith("image/")) {
    throw new Error("Please choose an image file.");
  }

  if (source.size === 0) {
    throw new Error("The selected image is empty.");
  }

  if (source.size > 20 * 1024 * 1024) {
    throw new Error(
      "Please choose an original image smaller than 20 MiB."
    );
  }

  const objectUrl = URL.createObjectURL(source);

  try {
    const image = await loadImage(objectUrl);

    const originalWidth = image.naturalWidth;
    const originalHeight = image.naturalHeight;

    if (!originalWidth || !originalHeight) {
      throw new Error("This image has invalid dimensions.");
    }

    const scale = Math.min(
      1,
      MAX_DIMENSION / Math.max(originalWidth, originalHeight)
    );

    let width = Math.max(1, Math.round(originalWidth * scale));
    let height = Math.max(1, Math.round(originalHeight * scale));

    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");

    if (!context) {
      throw new Error(
        "Image compression is unavailable on this device."
      );
    }

    let smallest: Blob | null = null;

    for (let attempt = 0; attempt < 7; attempt += 1) {
      canvas.width = width;
      canvas.height = height;

      context.clearRect(0, 0, width, height);
      context.drawImage(image, 0, 0, width, height);

      const quality = Math.max(0.5, 0.84 - attempt * 0.06);
      const compressed = await encodeCanvas(canvas, quality);

      if (
        compressed.type !== "image/webp" &&
        compressed.type !== "image/png"
      ) {
        throw new Error(
          "This device returned an unsupported image format."
        );
      }

      if (!smallest || compressed.size < smallest.size) {
        smallest = compressed;
      }

      if (compressed.size <= TARGET_BYTES) {
        return compressed;
      }

      width = Math.max(1, Math.round(width * 0.8));
      height = Math.max(1, Math.round(height * 0.8));
    }

    if (smallest && smallest.size <= GARAGE_IMAGE_MAX_BYTES) {
      return smallest;
    }

    throw new Error(
      "The image could not be reduced below 1 MiB. Please choose a smaller image."
    );
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}