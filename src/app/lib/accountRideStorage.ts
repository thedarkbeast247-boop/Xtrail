import type { SavedRide } from "../utils/rideStats";
import { requireRideAccount, requireRideId, validateLocalRide } from "./rideValidation";

// A separate database: the existing shared ride/image stores are never modified.
const DATABASE = "xtrail-account-rides";
const STORE = "rides";
let opening: Promise<IDBDatabase> | undefined;

export interface PendingRideWrite {
  userId: string;
  rideId: string;
  mutationId: string;
  expectedRevision: number;
  deleted: boolean;
  ride: SavedRide;
}

export interface LocalRideRecord {
  format: 1;
  userId: string;
  rideId: string;
  revision: number;
  deleted: boolean;
  ride: SavedRide;
  pending: { mutationId: string } | null;
}

function openDatabase(): Promise<IDBDatabase> {
  if (opening) return opening;
  const attempt = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("Ride storage is unavailable on this device."));
      return;
    }
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore(STORE, { keyPath: ["userId", "rideId"] });
      store.createIndex("account", "userId");
    };
    request.onerror = () => reject(request.error ?? new Error("Could not open ride storage."));
    request.onblocked = () => {
      reject(new Error("Another XTrail tab is blocking ride storage. Close that tab and retry."));
    };
    request.onsuccess = () => {
      const db = request.result;
      // An earlier blocked attempt may have been rejected. It must not leak a
      // late database connection or replace a later retry's cached promise.
      if (opening !== attempt) { db.close(); return; }
      db.onversionchange = () => {
        db.close();
        if (opening === attempt) opening = undefined;
      };
      db.onclose = () => { if (opening === attempt) opening = undefined; };
      resolve(db);
    };
  });
  opening = attempt;
  void attempt.catch(() => { if (opening === attempt) opening = undefined; });
  return attempt;
}

function validateRecord(value: unknown, userId: string): LocalRideRecord {
  const row = value as LocalRideRecord | undefined;
  if (!row || row.format !== 1 || row.userId !== userId ||
      !Number.isSafeInteger(row.revision) || row.revision < 0 ||
      typeof row.deleted !== "boolean" ||
      !(row.pending === null || (typeof row.pending === "object" && row.pending !== null &&
        typeof row.pending.mutationId === "string"))) {
    throw new Error("Stored ride data is invalid. Its existing copy has been left untouched.");
  }
  requireRideId(row.rideId);
  if (row.pending) requireRideId(row.pending.mutationId);
  validateLocalRide(row.ride);
  if (row.ride.id !== row.rideId) throw new Error("Stored ride IDs do not match.");
  return row;
}

// Resolve ONLY after transaction commit, not merely after a successful put.
// Saving the ride, its local photos, and its pending operation is one write.
async function changeRecord<T>(
  userId: string,
  rideId: string,
  change: (existing: LocalRideRecord | undefined) => { row?: LocalRideRecord; result: T },
): Promise<T> {
  requireRideAccount(userId);
  requireRideId(rideId);
  const db = await openDatabase();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    const store = tx.objectStore(STORE);
    let result: T;
    let failure: unknown;
    const request = store.get([userId, rideId]);
    request.onsuccess = () => {
      try {
        const existing = request.result === undefined ? undefined : validateRecord(request.result, userId);
        const changed = change(existing);
        result = changed.result;
        if (changed.row) store.put(validateRecord(changed.row, userId));
      } catch (error) {
        failure = error;
        tx.abort();
      }
    };
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => { failure ??= tx.error; };
    tx.onabort = () => reject(failure ?? tx.error ?? new Error("Ride saving was interrupted. Please retry."));
  });
}

async function listRecords(userId: string): Promise<LocalRideRecord[]> {
  requireRideAccount(userId);
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readonly");
    const request = tx.objectStore(STORE).index("account").getAll(IDBKeyRange.only(userId));
    let rows: LocalRideRecord[] = [];
    let failure: unknown;
    request.onsuccess = () => {
      try { rows = (request.result as unknown[]).map(value => validateRecord(value, userId)); }
      catch (error) { failure = error; tx.abort(); }
    };
    tx.oncomplete = () => resolve(rows);
    tx.onerror = () => { failure ??= tx.error; };
    tx.onabort = () => reject(failure ?? tx.error ?? new Error("Could not read your saved rides."));
  });
}

export async function listLocalRides(userId: string): Promise<SavedRide[]> {
  const rows = await listRecords(userId);
  return rows.filter(row => !row.deleted).map(row => row.ride)
    .sort((a, b) => Date.parse(b.finishedAt) - Date.parse(a.finishedAt));
}

export async function saveLocalRide(userId: string, ride: SavedRide): Promise<void> {
  // Capture data before the first await so callers cannot mutate an in-flight save.
  const captured = structuredClone(ride);
  validateLocalRide(captured);
  await changeRecord(userId, captured.id, existing => {
    if (existing?.deleted) throw new Error("This ride was deleted. Save a new ride with a new ID.");
    return {
      row: {
        format: 1, userId, rideId: captured.id,
        revision: existing?.revision ?? 0, deleted: false, ride: captured,
        pending: { mutationId: crypto.randomUUID() },
      },
      result: undefined,
    };
  });
}

export async function deleteLocalRide(userId: string, rideId: string): Promise<void> {
  await changeRecord(userId, rideId, existing => {
    if (!existing || existing.deleted) return { result: undefined };
    // Keep a deletion marker until the cloud acknowledges it. Otherwise an
    // old cloud copy could make a deleted ride reappear after reconnecting.
    return {
      row: { ...existing, deleted: true, pending: { mutationId: crypto.randomUUID() } },
      result: undefined,
    };
  });
}

export async function getPendingRideWrites(userId: string): Promise<PendingRideWrite[]> {
  return (await listRecords(userId)).filter(row => row.pending !== null).map(row => ({
    userId, rideId: row.rideId, mutationId: row.pending!.mutationId,
    expectedRevision: row.revision, deleted: row.deleted, ride: row.ride,
  }));
}

export async function acknowledgeRideWrite(
  userId: string, sent: PendingRideWrite, cloudRevision: number,
): Promise<void> {
  // This is called ONLY by the future sync adapter after server confirmation.
  if (sent.userId !== userId) throw new Error("The ride save belongs to another account.");
  requireRideId(sent.mutationId);
  if (!Number.isSafeInteger(sent.expectedRevision) || sent.expectedRevision < 0 ||
      !Number.isSafeInteger(cloudRevision) || cloudRevision !== sent.expectedRevision + 1) {
    throw new Error("The ride save returned an unexpected cloud version.");
  }
  await changeRecord(userId, sent.rideId, existing => {
    if (!existing) throw new Error("The local ride is missing. Its save could not be acknowledged.");
    if (existing.revision >= cloudRevision) return { result: undefined };
    if (existing.revision !== sent.expectedRevision) {
      throw new Error("The local ride version changed. Reload it before syncing again.");
    }
    return {
      row: {
        ...existing, revision: cloudRevision,
        // A newer local edit/deletion may have arrived while this request was
        // in flight. Advance its base version but leave that newer write queued.
        pending: existing.pending?.mutationId === sent.mutationId ? null : existing.pending,
      },
      result: undefined,
    };
  });
}
