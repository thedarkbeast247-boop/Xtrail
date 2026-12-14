import {
  acknowledgeRideWrite, listRideRecords, mergeCloudRide, prepareRideWrite,
  type CloudRideCopy, type PendingRideWrite,
} from "./accountRideStorage";
import {
  createRideCloudClient, loadCloudRidePage, RideConflictError, RideSyncStopped, saveCloudRide,
} from "./rideCloudApi";
import { createRideImageSession } from "./rideCloudImages";
import type { SavedRide } from "../utils/rideStats";

export interface RideSyncConflict {
  cloud: CloudRideCopy;
  mutationId: string;
  deviceRide: SavedRide;
  deviceDeleted: boolean;
}
export interface RideSyncResult { conflicts: RideSyncConflict[]; errors: string[] }
const message = (error: unknown) => error instanceof Error ? error.message : "Ride syncing failed. Retry when connected.";

// Dependency boundary lets tests interrupt real storage transactions/network
// acknowledgements without replacing the sync algorithm or local database.
export interface RideSyncTransport {
  prepare: (ride: SavedRide) => Promise<SavedRide>;
  hydrate: (ride: SavedRide) => Promise<SavedRide>;
  save: (sent: PendingRideWrite, ride: SavedRide | null) => Promise<number>;
  page: (after: string | null) => Promise<CloudRideCopy[]>;
}
async function transport(userId: string, check: () => void): Promise<RideSyncTransport> {
  const client = await createRideCloudClient(userId); check();
  const images = createRideImageSession(client, userId, check);
  return { ...images, save: (sent, ride) => saveCloudRide(client, sent, ride),
    page: after => loadCloudRidePage(client, userId, after) };
}

export async function syncAccountRides(
  userId: string, active: () => boolean,
  connect: (userId: string, check: () => void) => Promise<RideSyncTransport> = transport,
): Promise<RideSyncResult> {
  const check = () => { if (!active()) throw new RideSyncStopped(); };
  check();
  const remote = await connect(userId, check); check();
  const errors: string[] = [];
  const conflicts: RideSyncConflict[] = [];
  const confirmedConflicts = new Set<string>();
  const initial = await listRideRecords(userId); check();
  for (const row of initial) {
    // Drain newer edits that arrived while a prior request was in flight.
    // Bound a continuously edited ride so it cannot starve other rides.
    for (let attempt = 0; attempt < 10; attempt++) {
      check();
      const sent = await prepareRideWrite(userId, row.rideId); check();
      if (!sent) break;
      try {
        const data = sent.deleted ? null : await remote.prepare(sent.ride); check();
        const revision = await remote.save(sent, data); check();
        await acknowledgeRideWrite(userId, sent, revision); check();
      } catch (error) {
        check();
        if (error instanceof RideConflictError) confirmedConflicts.add(row.rideId);
        else errors.push(message(error));
        break;
      }
    }
  }
  // Keyset pagination avoids Supabase's row cap and offset shifts. A cloud
  // write arriving behind the cursor is picked up on the next refresh.
  let after: string | null = null;
  for (;;) {
    check();
    const page = await remote.page(after); check();
    if (!page.length) break;
    const rows = new Map((await listRideRecords(userId)).map(row => [row.rideId, row])); check();
    for (const copy of page) {
      const local = rows.get(copy.rideId);
      if (copy.userId !== userId) throw new Error("The cloud returned a ride from another account.");
      if (local && local.revision >= copy.revision) continue;
      if (local?.pending && !confirmedConflicts.has(copy.rideId)) continue;
      try {
        const hydrated = { ...copy, ride: copy.ride ? await remote.hydrate(copy.ride) : null }; check();
        if (local?.pending) {
          conflicts.push({ cloud: hydrated, mutationId: local.pending.mutationId,
            deviceRide: local.ride, deviceDeleted: local.deleted });
        } else {
          await mergeCloudRide(userId, hydrated); check();
        }
      } catch (error) { check(); errors.push(message(error)); }
    }
    const next = page[page.length - 1].rideId;
    if (after !== null && next <= after) throw new Error("The cloud ride page did not advance.");
    after = next;
    // Always request until an empty page, even if a server config caps below 100.
  }
  return { conflicts, errors: [...new Set(errors)] };
}
