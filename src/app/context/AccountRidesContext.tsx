import {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState,
  type ReactNode,
} from "react";
import { useUserAccess } from "./UserAccessContext";
import {
  appendLocalRidePhotos, deleteLocalRide, listRideRecords,
  saveRecordedRideOnce,
} from "../lib/accountRideStorage";
import type { RideImage, SavedRide } from "../utils/rideStats";
import { useRideCloudSync, type RideCloudState } from "./useRideCloudSync";
import type { RideSyncConflict } from "../lib/rideSync";
import type { RideConflictChoice } from "../lib/accountRideStorage";
import type { CompletedTrail } from "../types/completedTrail";

interface AccountRides {
  rides: SavedRide[];
  completedTrails: CompletedTrail[];
  loading: boolean;
  error: string | null;
  pendingCount: number;
  backedUpIds: Set<string>;
  cloud: RideCloudState;
  retrySync: () => void;
  resolveConflict: (conflict: RideSyncConflict, choice: RideConflictChoice) => Promise<void>;
  reload: () => Promise<void>;
  saveRecording: (ride: SavedRide) => Promise<void>;
  addPhotos: (rideId: string, photos: RideImage[]) => Promise<void>;
  removeRide: (rideId: string) => Promise<void>;
}
const Context = createContext<AccountRides | null>(null);
const unavailable = async () => { throw new Error("Sign in before saving rides."); };
const empty: AccountRides = {
  rides: [], completedTrails: [], loading: false, error: null, pendingCount: 0,
  backedUpIds: new Set(), cloud: { status: "checking", error: null, conflicts: [] }, retrySync: () => {}, resolveConflict: unavailable,
  reload: async () => {}, saveRecording: unavailable, addPhotos: unavailable, removeRide: unavailable,
};
const errorMessage = (error: unknown) => error instanceof Error ? error.message : "Ride storage could not be opened.";

export function AccountRidesProvider({ children }: { children: ReactNode }) {
  const { currentUserId, isAuthenticated } = useUserAccess();
  return isAuthenticated && currentUserId
    ? <AccountRides key={currentUserId} userId={currentUserId}>{children}</AccountRides>
    : <Context.Provider value={empty}>{children}</Context.Provider>;
}

function AccountRides({ userId, children }: { userId: string; children: ReactNode }) {
  const [rides, setRides] = useState<SavedRide[]>([]);
  const [pendingCount, setPendingCount] = useState(0);
  const [backedUpIds, setBackedUpIds] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(false);
  const generation = useRef(0);
  const channel = useRef<BroadcastChannel | null>(null);

  const reload = useCallback(async () => {
    const request = ++generation.current;
    try {
      const rows = await listRideRecords(userId);
      const next = rows.filter(row => !row.deleted).map(row => row.ride)
        .sort((a, b) => Date.parse(b.finishedAt) - Date.parse(a.finishedAt));
      const pending = rows.filter(row => row.pending);
      const backedUp = new Set(rows.filter(row => !row.pending && row.revision > 0 && !row.deleted).map(row => row.rideId));
      if (!mounted.current || request !== generation.current) return;
      setBackedUpIds(backedUp); setRides(next); setPendingCount(pending.length); setError(null); setLoading(false);
    } catch (error) {
      if (!mounted.current || request !== generation.current) return;
      // Keep the last successfully loaded list and expose the failure.
      setError(errorMessage(error)); setLoading(false);
    }
  }, [userId]);

  const { cloud, retrySync, resolveConflict } = useRideCloudSync(userId, reload);

  useEffect(() => {
    mounted.current = true;
    void reload();
    const changed = (event: Event) => {
      if ((event as CustomEvent<string>).detail === userId) void reload();
    };
    const focused = () => { void reload(); };
    window.addEventListener("xtrail-account-rides-changed", changed);
    window.addEventListener("focus", focused);
    try {
      channel.current = new BroadcastChannel(`xtrail-account-rides:${userId}`);
      channel.current.onmessage = () => { void reload(); window.dispatchEvent(new Event("xtrail-ride-sync-refresh")); };
    } catch { /* Focus still refreshes environments without BroadcastChannel. */ }
    return () => {
      mounted.current = false; generation.current += 1;
      window.removeEventListener("xtrail-account-rides-changed", changed);
      window.removeEventListener("focus", focused);
      channel.current?.close(); channel.current = null;
    };
  }, [reload, userId]);

  async function write(action: () => Promise<void>) {
    if (!mounted.current) throw new Error("The ride account changed. Reopen Ride History.");
    if (loading || error) throw new Error(error ?? "Wait for ride storage to finish opening.");
    await action();
    // A committed write is successful even if a subsequent list refresh fails.
    // Never ask the caller to create a second ride after a successful commit.
    try { channel.current?.postMessage("changed"); } catch {}
    await reload();
  }

  const completedTrails = useMemo<CompletedTrail[]>(() => rides.flatMap(ride => ride.trailId ? [{
    id: ride.id, rideId: ride.id, trailId: ride.trailId,
    trailName: ride.trailName, completedAt: ride.finishedAt,
  }] : []), [rides]);

  return <Context.Provider value={{
    rides, completedTrails, loading, error, pendingCount, reload, backedUpIds, cloud, retrySync, resolveConflict,
    saveRecording: ride => write(() => saveRecordedRideOnce(userId, ride)),
    addPhotos: (rideId, photos) => write(() => appendLocalRidePhotos(userId, rideId, photos)),
    removeRide: rideId => write(() => deleteLocalRide(userId, rideId)),
  }}>{children}</Context.Provider>;
}

export function useAccountRides(): AccountRides {
  const context = useContext(Context);
  if (!context) throw new Error("useAccountRides must be used inside AccountRidesProvider");
  return context;
}

export function RideStorageNotice() {
  const { isAuthenticated } = useUserAccess();
  const { loading, error, reload } = useAccountRides();
  if (!isAuthenticated) return null;
  if (error) return <div role="alert" className="border-b border-red-500/30 bg-red-950 p-3 text-sm text-white">
    <p>Saved rides could not be refreshed: {error}</p>
    <p>Your stored copies have been left untouched. Do not clear app data.</p>
    <button className="mt-2 underline" onClick={() => void reload()}>Retry loading rides</button>
  </div>;
  return loading ? <div role="status" className="bg-neutral-900 p-2 text-center text-xs text-neutral-300">Opening this account’s saved rides…</div> : null;
}
