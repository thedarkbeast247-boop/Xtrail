export class ConnectionUnavailableError extends Error {
  constructor(message = "Your device data has been kept.") {
    super(`Connection unavailable. ${message}`);
    this.name = "ConnectionUnavailableError";
  }
}

// A failed permission check, disabled account or invalid database response is
// not a connection failure and must never activate an offline fallback.
export function isConnectionError(error: unknown): boolean {
  if (error instanceof ConnectionUnavailableError) return true;
  if (!error || typeof error !== "object") return false;
  const value = error as { name?: unknown; message?: unknown; status?: unknown };
  if (value.name === "AuthRetryableFetchError" && value.status === 0) return true;
  return typeof value.message === "string" &&
    /failed to fetch|fetch failed|networkerror|network request failed|network connection|load failed|internet connection|connection unavailable/i.test(value.message);
}

export async function withConnectionTimeout<T>(work: Promise<T>, ms = 7000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ConnectionUnavailableError(
      "The connection timed out. You can continue with data already saved on this device."
    )), ms);
  });
  try { return await Promise.race([work, timeout]); }
  finally { clearTimeout(timer); }
}
