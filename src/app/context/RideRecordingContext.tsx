import {
  createContext, useContext, useEffect, useRef, useState, type ReactNode,
} from "react";
import { useUserAccess } from "./UserAccessContext";
import {
  emptyRideSession, loadAccountRideSession, saveAccountRideSession,
  type RideRecordingSession,
} from "../lib/accountRideSessionStorage";

// Preserve the imports used by the existing RecordRide page.
export type {
  RidePathPoint, RideRecordingStatus, RideRecordingSession,
} from "../lib/accountRideSessionStorage";

type RideRecordingContextValue = {
  session: RideRecordingSession;
  isRecording: boolean;
  isPaused: boolean;
  isStopped: boolean;
  hasRideSession: boolean;
  averageSpeedKmh: number;
  startRide: (options: { vehicleId: string; trailId?: string }) => void;
  pauseRide: () => void;
  resumeRide: () => void;
  stopRide: () => void;
  resetRide: () => void;
};

const Context = createContext<RideRecordingContextValue | null>(null);
const now = () => new Date().toISOString();
const message = (error: unknown) => error instanceof Error ? error.message : "The recording could not be stored.";

export function RideRecordingProvider({ children }: { children: ReactNode }) {
  const { currentUserId, isAuthenticated } = useUserAccess();
  const accountId = isAuthenticated ? currentUserId : "";
  // Remount on account changes so the previous account's state, timers and
  // pending callbacks can never become the next account's recording.
  if (!accountId) return <Context.Provider value={{
    session: emptyRideSession(), isRecording: false, isPaused: false,
    isStopped: false, hasRideSession: false, averageSpeedKmh: 0,
    startRide: () => { throw new Error("Sign in before recording a ride."); },
    pauseRide: () => {}, resumeRide: () => {}, stopRide: () => {}, resetRide: () => {},
  }}>{children}</Context.Provider>;
  return <AccountRecording key={accountId} userId={accountId}>{children}</AccountRecording>;
}

function AccountRecording({ userId, children }: { userId: string; children: ReactNode }) {
  const [session, setSession] = useState<RideRecordingSession>(emptyRideSession);
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [retry, setRetry] = useState(0);
  const revision = useRef(0);
  const writes = useRef<Promise<void>>(Promise.resolve());
  const loadedSession = useRef<RideRecordingSession | null>(null);
  const latest = useRef(session);
  latest.current = session;

  useEffect(() => {
    let cancelled = false;
    void loadAccountRideSession(userId).then(stored => {
      if (!cancelled) {
        revision.current = stored.revision;
        loadedSession.current = stored.session;
        setSession(stored.session); setReady(true);
      }
    }).catch((error: unknown) => { if (!cancelled) setLoadError(message(error)); });
    return () => { cancelled = true; };
  }, [userId]);

  useEffect(() => {
    if (!ready || (session === loadedSession.current && retry === 0)) return;
    let cancelled = false;
    setSaving(true);
    // Capture the account and full checkpoint before waiting on IndexedDB.
    const captured = structuredClone(session);
    const write = writes.current.then(async () => {
      revision.current = await saveAccountRideSession(userId, captured, revision.current);
    });
    writes.current = write;
    void write.then(() => {
      if (!cancelled) { setSaveError(null); setSaving(false); }
    }).catch((error: unknown) => {
      if (!cancelled) { setSaveError(message(error)); setSaving(false); }
    });
    return () => { cancelled = true; };
  }, [userId, session, ready, retry]);

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (saving || saveError) { event.preventDefault(); event.returnValue = ""; }
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [saving, saveError]);

  // This remains the existing DEMO engine. No GPS or offline-map claims are
  // made here; simulated checkpoints are explicitly tagged engine: demo.
  useEffect(() => {
    if (!ready || saveError || session.status !== "recording") return;
    const timer = window.setInterval(() => {
      setSession(previous => {
        if (previous.status !== "recording") return previous;
        const speed = Math.random() * 40 + 15;
        const point = previous.pathPoints[previous.pathPoints.length - 1] ?? { x: 50, y: 50 };
        return {
          ...previous, durationSeconds: previous.durationSeconds + 1,
          distanceKm: previous.distanceKm + speed / 3600,
          currentSpeedKmh: speed,
          elevationGainM: previous.elevationGainM + Math.random() * 0.6,
          pathPoints: [...previous.pathPoints, {
            x: Math.min(95, Math.max(5, point.x + (Math.random() - 0.5) * 5)),
            y: Math.min(95, Math.max(5, point.y + (Math.random() - 0.5) * 5)),
          }], updatedAt: now(),
        };
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [ready, saveError, session.status]);

  const download = () => {
    const blob = new Blob([JSON.stringify({
      format: 1, userId, engine: "demo", session: latest.current,
      exportedAt: now(),
    }, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = `XTrail-Recording-${userId}-${Date.now()}.json`;
    document.body.appendChild(a); a.click(); a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  if (loadError || saveError) return <div className="min-h-screen bg-neutral-950 p-6 text-white">
    <div className="mx-auto max-w-lg space-y-4">
      <h1 className="text-xl font-semibold">{loadError ? "Recording could not be restored" : "Recording checkpoint could not be saved"}</h1>
      <p role="alert">{loadError ?? saveError}</p>
      <p>{loadError
        ? "The stored checkpoint has been left untouched. Do not clear app data."
        : "Recording updates are paused. Download the current recording before leaving this page."}</p>
      {!loadError && <button className="block rounded-xl bg-red-600 px-4 py-3" onClick={download}>Download current recording</button>}
      <button className="block rounded-xl border border-neutral-700 px-4 py-3" onClick={() => {
        if (loadError) window.location.reload();
        else { writes.current = writes.current.catch(() => {}); setRetry(value => value + 1); }
      }}>Retry checkpoint</button>
      {!loadError && <button className="block rounded-xl border border-neutral-700 px-4 py-3" onClick={() => window.location.reload()}>Reload saved recording</button>}
    </div>
  </div>;

  if (!ready) return <div role="status" className="min-h-screen bg-neutral-950 p-6 text-white">Restoring this account’s recording…</div>;

  const value: RideRecordingContextValue = {
    session,
    isRecording: session.status === "recording",
    isPaused: session.status === "paused",
    isStopped: session.status === "stopped",
    hasRideSession: session.status !== "idle",
    averageSpeedKmh: session.durationSeconds > 0 ? session.distanceKm / (session.durationSeconds / 3600) : 0,
    startRide: ({ vehicleId, trailId }) => setSession(previous => previous.status !== "idle" ? previous : {
      ...emptyRideSession(), status: "recording", vehicleId, trailId,
      pathPoints: [{ x: 50, y: 50 }], startedAt: now(), updatedAt: now(),
    }),
    pauseRide: () => setSession(previous => previous.status !== "recording" ? previous : {
      ...previous, status: "paused", currentSpeedKmh: 0, updatedAt: now(),
    }),
    resumeRide: () => setSession(previous => previous.status !== "paused" ? previous : {
      ...previous, status: "recording", finishedAt: undefined, updatedAt: now(),
    }),
    stopRide: () => setSession(previous => !["recording", "paused"].includes(previous.status) ? previous : {
      ...previous, status: "stopped", currentSpeedKmh: 0, finishedAt: now(), updatedAt: now(),
    }),
    resetRide: () => setSession(emptyRideSession()),
  };

  return <Context.Provider value={value}>
    {saving && <div role="status" className="bg-neutral-900 p-1 text-center text-xs text-neutral-300">Saving recording checkpoint on this device…</div>}
    {children}
  </Context.Provider>;
}

export function useRideRecording(): RideRecordingContextValue {
  const context = useContext(Context);
  if (!context) throw new Error("useRideRecording must be used inside RideRecordingProvider");
  return context;
}
