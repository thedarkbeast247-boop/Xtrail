import { requireRideAccount, requireRideId } from "./rideValidation";

export type RidePathPoint = { x: number; y: number };
export type RideRecordingStatus = "idle" | "recording" | "paused" | "stopped";
export type RideRecordingSession = {
  status: RideRecordingStatus;
  vehicleId?: string;
  trailId?: string;
  durationSeconds: number;
  distanceKm: number;
  currentSpeedKmh: number;
  elevationGainM: number;
  pathPoints: RidePathPoint[];
  startedAt?: string;
  finishedAt?: string;
  updatedAt?: string;
};

export function emptyRideSession(): RideRecordingSession {
  return {
    status: "idle", durationSeconds: 0, distanceKm: 0,
    currentSpeedKmh: 0, elevationGainM: 0, pathPoints: [],
  };
}

function key(userId: string): string {
  requireRideAccount(userId);
  return `xtrail-account:${userId}:recording-demo-v1`;
}

function validate(value: unknown): asserts value is RideRecordingSession {
  const session = value as RideRecordingSession | null;
  if (!session || typeof session !== "object" || Array.isArray(session) ||
      !["idle", "recording", "paused", "stopped"].includes(session.status)) {
    throw new Error("The saved recording is invalid. Its stored copy has been left untouched.");
  }
  for (const field of ["durationSeconds", "distanceKm", "currentSpeedKmh", "elevationGainM"] as const) {
    if (typeof session[field] !== "number" || !Number.isFinite(session[field]) || session[field] < 0) {
      throw new Error("The saved recording contains invalid ride measurements.");
    }
  }
  if (!Number.isSafeInteger(session.durationSeconds)) {
    throw new Error("The recording duration is invalid.");
  }
  if (session.status !== "idle") {
    requireRideId(session.vehicleId ?? "");
    if (!session.startedAt) throw new Error("The recording start time is missing.");
  }
  if (session.trailId !== undefined && typeof session.trailId !== "string") {
    throw new Error("The recording trail is invalid.");
  }
  for (const field of ["startedAt", "finishedAt", "updatedAt"] as const) {
    if (session[field] !== undefined &&
        (typeof session[field] !== "string" || !Number.isFinite(Date.parse(session[field])))) {
      throw new Error("The recording contains an invalid timestamp.");
    }
  }
  if (!Array.isArray(session.pathPoints) || session.pathPoints.some(point =>
    !point || typeof point !== "object" ||
    !Number.isFinite(point.x) || !Number.isFinite(point.y) ||
    point.x < 0 || point.x > 100 || point.y < 0 || point.y > 100
  )) throw new Error("The saved demo recording contains invalid path points.");
}

export interface RideCheckpoint {
  session: RideRecordingSession;
  revision: number;
}

type StoredCheckpoint = RideCheckpoint & { format: 1; userId: string; engine: "demo" };
let opening: Promise<IDBDatabase> | undefined;

function openDatabase(): Promise<IDBDatabase> {
  if (opening) return opening;
  const attempt = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("Recording storage is unavailable on this device."));
      return;
    }
    const request = indexedDB.open("xtrail-account-recordings", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("checkpoints");
    request.onerror = () => reject(request.error ?? new Error("Recording storage could not open."));
    request.onblocked = () => reject(new Error("Another tab is blocking recording storage. Close it and retry."));
    request.onsuccess = () => {
      const db = request.result;
      if (opening !== attempt) { db.close(); return; }
      db.onversionchange = () => { db.close(); if (opening === attempt) opening = undefined; };
      db.onclose = () => { if (opening === attempt) opening = undefined; };
      resolve(db);
    };
  });
  opening = attempt;
  void attempt.catch(() => { if (opening === attempt) opening = undefined; });
  return attempt;
}

function parseCheckpoint(value: unknown, userId: string): StoredCheckpoint {
  const row = value as StoredCheckpoint | null;
  if (!row || row.format !== 1 || row.userId !== userId || row.engine !== "demo" ||
      !Number.isSafeInteger(row.revision) || row.revision < 1) {
    throw new Error("The recording checkpoint has invalid account, engine or version data.");
  }
  validate(row.session);
  return row;
}

export async function saveAccountRideSession(
  userId: string, session: RideRecordingSession, expectedRevision: number,
): Promise<number> {
  const storageKey = key(userId);
  const captured = structuredClone(session);
  validate(captured);
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 ||
      !Number.isSafeInteger(expectedRevision + 1)) throw new Error("The checkpoint version is invalid.");
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("checkpoints", "readwrite");
    const store = tx.objectStore("checkpoints");
    let failure: unknown;
    const get = store.get(storageKey);
    get.onsuccess = () => {
      try {
        const existing = get.result === undefined ? null : parseCheckpoint(get.result, userId);
        if ((existing?.revision ?? 0) !== expectedRevision) {
          throw new Error("This recording changed in another tab. Download this tab’s recording before reloading.");
        }
        // Idle is a versioned tombstone, never a physical removal. An older
        // tab cannot bring back a recording after it has been discarded/saved.
        const row: StoredCheckpoint = {
          format: 1, userId, engine: "demo", session: captured, revision: expectedRevision + 1,
        };
        store.put(row, storageKey);
      } catch (error) { failure = error; tx.abort(); }
    };
    tx.oncomplete = () => resolve(expectedRevision + 1);
    tx.onerror = () => { failure ??= tx.error; };
    tx.onabort = () => reject(failure ?? tx.error ?? new Error("Recording checkpoint saving was interrupted."));
  });
}

export async function loadAccountRideSession(userId: string): Promise<RideCheckpoint> {
  const storageKey = key(userId);
  const db = await openDatabase();
  const row = await new Promise<StoredCheckpoint | null>((resolve, reject) => {
    const tx = db.transaction("checkpoints", "readonly");
    const get = tx.objectStore("checkpoints").get(storageKey);
    let value: StoredCheckpoint | null = null;
    let failure: unknown;
    get.onsuccess = () => {
      try { value = get.result === undefined ? null : parseCheckpoint(get.result, userId); }
      catch (error) { failure = error; tx.abort(); }
    };
    tx.oncomplete = () => resolve(value);
    tx.onerror = () => { failure ??= tx.error; };
    tx.onabort = () => reject(failure ?? tx.error ?? new Error("The checkpoint could not be read."));
  });
  if (!row) return { session: emptyRideSession(), revision: 0 };
  const restored = structuredClone(row.session);
  // Never simulate movement while closed. Reopening does not itself write a
  // checkpoint or interrupt an active recording in a different tab.
  if (restored.status === "recording") restored.status = "paused";
  restored.currentSpeedKmh = 0;
  return { session: restored, revision: row.revision };
}
