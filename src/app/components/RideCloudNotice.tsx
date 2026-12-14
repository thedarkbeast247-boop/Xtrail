import { useState } from "react";
import { useAccountRides } from "../context/AccountRidesContext";
import type { RideSyncConflict } from "../lib/rideSync";
import type { RideConflictChoice } from "../lib/accountRideStorage";

export function RideCloudNotice() {
  const { cloud, pendingCount, retrySync, resolveConflict } = useAccountRides();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const label = cloud.status === "offline" ? "Offline — rides and photos stay saved on this device."
    : cloud.status === "syncing" || cloud.status === "checking" ? "Checking ride cloud backup…"
    : cloud.status === "error" ? "Ride cloud backup needs attention. Your device copies are kept."
    : pendingCount ? "Ride changes are waiting to sync."
    : "Saved rides and photos are backed up to this account.";
  async function choose(conflict: RideSyncConflict, choice: RideConflictChoice) {
    const prompt = choice === "keep-both"
      ? "Keep your device ride as a separate new ride, and use the cloud change for the original? Both versions will be kept."
      : choice === "delete" ? "Apply your deletion to the latest cloud ride? This removes the ride from this account on other devices when they sync."
      : "Use the cloud change for this ride? Your pending device changes to this ride will be discarded.";
    if (busy || !window.confirm(prompt)) return;
    setBusy(true); setError(null);
    try { await resolveConflict(conflict, choice); }
    catch (error) { setError(error instanceof Error ? error.message : "The choice could not be saved."); }
    finally { setBusy(false); }
  }
  return <div className="space-y-3 rounded-xl border border-neutral-700 bg-neutral-900 p-3 text-sm text-neutral-200">
    <p role="status">{label}</p>
    {pendingCount > 0 && <p className="text-xs text-neutral-400">{pendingCount} pending ride change(s), including any deletions. Keep this device copy until backup is confirmed.</p>}
    {cloud.error && <p role="alert" className="text-amber-300">{cloud.error}</p>}
    <button type="button" disabled={busy || cloud.status === "syncing"} onClick={retrySync} className="underline disabled:opacity-50">Sync now</button>
    {cloud.conflicts.map(conflict => <div key={conflict.cloud.rideId} className="space-y-2 rounded-lg border border-amber-600/40 p-3">
      <p className="font-medium text-amber-300">Review changes: {conflict.deviceRide.trailName}</p>
      <p>Your device {conflict.deviceDeleted ? "deleted this ride" : "has unsynced changes"}; another session {conflict.cloud.deleted ? "deleted it" : "saved a newer version"}. Choose what to keep.</p>
      <div className="flex flex-wrap gap-3">
        {!conflict.deviceDeleted && <button type="button" disabled={busy} onClick={() => void choose(conflict, "keep-both")} className="underline">Keep both versions</button>}
        {conflict.deviceDeleted && <button type="button" disabled={busy} onClick={() => void choose(conflict, "delete")} className="underline">Keep my deletion</button>}
        <button type="button" disabled={busy} onClick={() => void choose(conflict, "cloud")} className="underline">Use cloud change</button>
      </div>
    </div>)}
    {error && <p role="alert" className="text-red-300">{error}</p>}
    <p className="text-xs text-neutral-400">Sync runs while XTrail is open and connected. Reopen it after reconnecting if it was closed.</p>
  </div>;
}
