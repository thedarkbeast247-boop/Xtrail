import type { RideImage, SavedRide } from "../utils/rideStats";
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
  // Durable immutable request: retry it first even if another edit arrives.
  sending?: PendingRideWrite;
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
  if (row.sending) {
    const sent = row.sending;
    if (sent.userId !== userId || sent.rideId !== row.rideId ||
        !Number.isSafeInteger(sent.expectedRevision) || sent.expectedRevision < 0 ||
        typeof sent.deleted !== "boolean") throw new Error("The queued ride request is invalid.");
    requireRideId(sent.mutationId);
    validateLocalRide(sent.ride);
    if (sent.ride.id !== row.rideId) throw new Error("The queued ride ID is invalid.");
  }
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
    let changedRow = false;
    let failure: unknown;
    const request = store.get([userId, rideId]);
    request.onsuccess = () => {
      try {
        const existing = request.result === undefined ? undefined : validateRecord(request.result, userId);
        const changed = change(existing);
        result = changed.result;
        if (changed.row) { store.put(validateRecord(changed.row, userId)); changedRow = true; }
      } catch (error) {
        failure = error;
        tx.abort();
      }
    };
    tx.oncomplete = () => {
      if (changedRow) window.dispatchEvent(new CustomEvent("xtrail-account-rides-changed", { detail: userId }));
      resolve(result);
    };
    tx.onerror = () => { failure ??= tx.error; };
    tx.onabort = () => reject(failure ?? tx.error ?? new Error("Ride saving was interrupted. Please retry."));
  });
}

export async function listRideRecords(userId: string): Promise<LocalRideRecord[]> {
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
  const rows = await listRideRecords(userId);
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
        ...existing, format: 1, userId, rideId: captured.id,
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
  return (await listRideRecords(userId)).filter(row => row.pending !== null).map(row => ({
    userId, rideId: row.rideId, mutationId: row.pending!.mutationId,
    expectedRevision: row.revision, deleted: row.deleted, ride: row.ride,
  }));
}

export async function acknowledgeRideWrite(
  userId: string, sent: PendingRideWrite, cloudRevision: number,
): Promise<void> {
  // Confirm only a server-committed, matching immutable request.
  if (sent.userId !== userId) throw new Error("The ride save belongs to another account.");
  requireRideId(sent.mutationId);
  if (!Number.isSafeInteger(sent.expectedRevision) || sent.expectedRevision < 0 ||
      !Number.isSafeInteger(cloudRevision) || cloudRevision !== sent.expectedRevision + 1) {
    throw new Error("The ride save returned an unexpected cloud version.");
  }
  await changeRecord(userId, sent.rideId, existing => {
    if (!existing) throw new Error("The local ride is missing. Its save could not be acknowledged.");
    if (existing.revision >= cloudRevision) return existing.sending?.mutationId === sent.mutationId
      ? { row: { ...existing, sending: undefined }, result: undefined }
      : { result: undefined };
    if (existing.revision !== sent.expectedRevision) {
      throw new Error("The local ride version changed. Reload it before syncing again.");
    }
    return {
      row: {
        ...existing, revision: cloudRevision, sending: undefined,
        // A newer local edit/deletion may have arrived while this request was
        // in flight. Advance its base version but leave that newer write queued.
        pending: existing.pending?.mutationId === sent.mutationId ? null : existing.pending,
      },
      result: undefined,
    };
  });
}

// First-save only. A stopped checkpoint can survive a successful ride commit
// if the app closes before its reset commits. Retrying must not overwrite an
// already-saved ride, its photos, or a deletion marker.
export async function saveRecordedRideOnce(userId: string, ride: SavedRide): Promise<void> {
  const captured = structuredClone(ride);
  validateLocalRide(captured);
  await changeRecord(userId, captured.id, existing => {
    if (existing?.deleted) throw new Error("This recording was already saved and deleted. Discard its remaining checkpoint.");
    if (existing) {
      if (existing.ride.finishedAt !== captured.finishedAt || existing.ride.vehicleId !== captured.vehicleId) {
        throw new Error("This recording ID belongs to another ride. Its saved copy was kept.");
      }
      return { result: undefined };
    }
    return { row: {
      format: 1, userId, rideId: captured.id, revision: 0,
      deleted: false, ride: captured, pending: { mutationId: crypto.randomUUID() },
    }, result: undefined };
  });
}

// Merge against the latest committed row, inside the same transaction, so a
// second tab cannot overwrite photos added while its file picker was open.
export async function appendLocalRidePhotos(userId: string, rideId: string, images: RideImage[]): Promise<void> {
  const captured = structuredClone(images);
  await changeRecord(userId, rideId, existing => {
    if (!existing || existing.deleted) throw new Error("This ride is no longer available.");
    const galleryImages = [...(existing.ride.galleryImages ?? []), ...captured];
    const ride = { ...existing.ride, galleryImages };
    validateLocalRide(ride);
    return { row: { ...existing, ride, pending: { mutationId: crypto.randomUUID() } }, result: undefined };
  });
}


export interface CloudRideCopy {
  userId: string;
  rideId: string;
  revision: number;
  deleted: boolean;
  ride: SavedRide | null;
}

function validateCloudCopy(copy: CloudRideCopy, userId: string) {
  if (copy.userId !== userId || !Number.isSafeInteger(copy.revision) || copy.revision < 1 ||
      typeof copy.deleted !== "boolean") throw new Error("The cloud ride version is invalid.");
  requireRideId(copy.rideId);
  if (!copy.deleted) {
    validateLocalRide(copy.ride);
    if (copy.ride.id !== copy.rideId) throw new Error("The cloud ride IDs do not match.");
  } else if (copy.ride !== null) throw new Error("The cloud deletion is invalid.");
}

// Persist the exact request BEFORE any network work. Photos/edits/deletes may
// continue locally while this request is sent or awaiting a lost response.
export async function prepareRideWrite(userId: string, rideId: string): Promise<PendingRideWrite | null> {
  return changeRecord(userId, rideId, existing => {
    if (!existing?.pending) return { result: null };
    if (existing.sending) return { result: existing.sending };
    const sent: PendingRideWrite = {
      userId, rideId, mutationId: existing.pending.mutationId,
      expectedRevision: existing.revision, deleted: existing.deleted, ride: existing.ride,
    };
    return { row: { ...existing, sending: sent }, result: sent };
  });
}

// Never overwrite any unsent local work or roll a newer cached version back.
export async function mergeCloudRide(userId: string, copy: CloudRideCopy): Promise<void> {
  const captured = structuredClone(copy);
  validateCloudCopy(captured, userId);
  await changeRecord(userId, captured.rideId, existing => {
    if (existing?.pending || existing?.sending || (existing && existing.revision >= captured.revision)) {
      return { result: undefined };
    }
    if (captured.deleted && !existing) return { result: undefined };
    return { row: {
      format: 1, userId, rideId: captured.rideId, revision: captured.revision,
      deleted: captured.deleted, ride: captured.ride ?? existing!.ride, pending: null,
    }, result: undefined };
  });
}

export type RideConflictChoice = "cloud" | "keep-both" | "delete";

// Explicit conflict decisions are atomic with the preserved device copy.
export async function resolveRideConflict(
  userId: string, copy: CloudRideCopy, mutationId: string, choice: RideConflictChoice,
): Promise<void> {
  const captured = structuredClone(copy);
  validateCloudCopy(captured, userId);
  requireRideId(mutationId);
  requireRideAccount(userId);
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    const store = tx.objectStore(STORE);
    let failure: unknown;
    const get = store.get([userId, captured.rideId]);
    get.onsuccess = () => {
      try {
        const row = validateRecord(get.result, userId);
        if (row.pending?.mutationId !== mutationId || row.revision >= captured.revision) {
          throw new Error("This ride changed while you reviewed it. Refresh sync before choosing again.");
        }
        if (choice === "keep-both") {
          if (row.deleted) throw new Error("A deleted ride cannot be copied. Choose whether to keep the deletion.");
          const id = crypto.randomUUID();
          store.add(validateRecord({ format: 1, userId, rideId: id, revision: 0, deleted: false,
            ride: { ...row.ride, id, trailName: `${row.ride.trailName} (device copy)` },
            pending: { mutationId: crypto.randomUUID() } }, userId));
        }
        if (choice === "delete") {
          if (!row.deleted) throw new Error("Only a pending deletion can be confirmed here.");
          store.put({ ...row, revision: captured.revision, sending: undefined,
            pending: { mutationId: crypto.randomUUID() } });
        } else {
          store.put(validateRecord({ ...row, revision: captured.revision, deleted: captured.deleted,
            ride: captured.ride ?? row.ride, pending: null, sending: undefined }, userId));
        }
      } catch (error) { failure = error; tx.abort(); }
    };
    tx.oncomplete = () => {
      window.dispatchEvent(new CustomEvent("xtrail-account-rides-changed", { detail: userId })); resolve();
    };
    tx.onerror = () => { failure ??= tx.error; };
    tx.onabort = () => reject(failure ?? tx.error ?? new Error("The conflict choice could not be saved."));
  });
}
