import { useCallback, useEffect, useRef, useState } from "react";
import { resolveRideConflict, type RideConflictChoice } from "../lib/accountRideStorage";
import { RideSyncStopped } from "../lib/rideCloudApi";
import { syncAccountRides, type RideSyncConflict } from "../lib/rideSync";

export interface RideCloudState {
  status: "checking" | "syncing" | "offline" | "ready" | "error";
  error: string | null;
  conflicts: RideSyncConflict[];
}
const online = () => typeof navigator === "undefined" || navigator.onLine !== false;

export function useRideCloudSync(userId: string, reload: () => Promise<void>) {
  const [cloud, setCloud] = useState<RideCloudState>({ status: "checking", error: null, conflicts: [] });
  const kick = useRef<() => void>(() => {});
  const active = useRef(false);
  const busy = useRef(false);

  useEffect(() => {
    let alive = true, running = false, again = false;
    active.current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const isActive = () => alive && online();
    async function run() {
      if (!alive) return;
      if (!online()) {
        setCloud(previous => ({ ...previous, status: "offline", error: null })); return;
      }
      if (running || busy.current) { again = true; return; }
      running = true;
      setCloud(previous => ({ ...previous, status: "syncing", error: null }));
      try {
        const result = await syncAccountRides(userId, isActive);
        if (alive) setCloud({ status: result.errors.length ? "error" : "ready",
          error: result.errors.join(" ") || null, conflicts: result.conflicts });
      } catch (error) {
        if (alive) setCloud(previous => ({ ...previous,
          status: online() ? "error" : "offline",
          error: error instanceof RideSyncStopped ? null : error instanceof Error ? error.message : "Ride syncing failed. Retry when connected.",
        }));
      } finally {
        running = false;
        if (alive) {
          await reload();
          if (again) { again = false; schedule(); }
        }
      }
    }
    function schedule() {
      if (!alive) return;
      if (running || busy.current) { again = true; return; }
      clearTimeout(timer); timer = setTimeout(() => void run(), 400);
    }
    kick.current = schedule;
    const changed = (event: Event) => {
      if ((event as CustomEvent<string>).detail === userId) schedule();
    };
    const visible = () => { if (document.visibilityState === "visible") schedule(); };
    window.addEventListener("xtrail-account-rides-changed", changed);
    window.addEventListener("online", schedule);
    window.addEventListener("offline", schedule);
    window.addEventListener("focus", schedule);
    document.addEventListener("visibilitychange", visible);
    // Another browser tab broadcasts its committed changes via the provider.
    window.addEventListener("xtrail-ride-sync-refresh", schedule);
    const poll = setInterval(() => { if (document.visibilityState !== "hidden") schedule(); }, 30000);
    schedule();
    return () => {
      alive = false; active.current = false; kick.current = () => {};
      clearTimeout(timer); clearInterval(poll);
      window.removeEventListener("xtrail-account-rides-changed", changed);
      window.removeEventListener("online", schedule);
      window.removeEventListener("offline", schedule);
      window.removeEventListener("focus", schedule);
      window.removeEventListener("xtrail-ride-sync-refresh", schedule);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [userId, reload]);

  const retrySync = useCallback(() => kick.current(), []);
  async function resolveConflict(conflict: RideSyncConflict, choice: RideConflictChoice) {
    if (!active.current) throw new Error("The ride account changed. Reopen Ride History.");
    if (busy.current) throw new Error("Wait for the previous conflict choice to finish.");
    busy.current = true;
    try {
      await resolveRideConflict(userId, conflict.cloud, conflict.mutationId, choice);
      if (active.current) {
        setCloud(previous => ({ ...previous, conflicts: previous.conflicts.filter(item => item !== conflict) }));
        await reload();
      }
    } finally { busy.current = false; kick.current(); }
  }
  return { cloud, retrySync, resolveConflict };
}
