import {
  createContext, useContext, useEffect, useRef, useState,
  useSyncExternalStore, type ReactNode,
} from "react";
import { useUserAccess } from "./UserAccessContext";
import { loadGarageCache, saveGarageCache } from "../lib/accountGarageCache";
import { isConnectionError, withConnectionTimeout } from "../lib/connectionState";
import {
  ACCOUNT_STORAGE_PREFIX, loadAccountVehicles, loadAccountServices,
  loadAccountActiveVehicleId, saveAccountActiveVehicleId,
} from "../lib/accountGarageStorage";
import { durableGetItem, durableSetItem, durableRemoveItem } from "../lib/durableStorage";
import { loadCloudGarage, saveCloudGarage, GarageConflictError } from "../lib/garageCloudApi";
import { createGarageImageSession } from "../lib/garageCloudImages";
import {
  GarageSyncController, type GarageData, type GarageDraft,
} from "../lib/garageSyncController";

interface GarageContextValue {
  data: GarageData;
  change: (update: (data: GarageData) => GarageData) => void;
  selectVehicle: (id: string) => void;
}

const EMPTY: GarageData = { vehicles: [], services: [], activeVehicleId: null };
const GarageContext = createContext<GarageContextValue | undefined>(undefined);
const draftWrites = new Map<string, Promise<void>>();
const closingAccounts = new Map<string, Promise<void>>();

function writeDraft(key: string, draft: GarageDraft): Promise<void> {
  const raw = JSON.stringify(draft);
  const next = (draftWrites.get(key) ?? Promise.resolve())
    .catch(() => {})
    .then(() => durableSetItem(key, raw));
  draftWrites.set(key, next);
  const clear = () => { if (draftWrites.get(key) === next) draftWrites.delete(key); };
  void next.then(clear, clear);
  return next;
}

function readDraft(raw: string, userId: string): GarageDraft {
  const value = JSON.parse(raw) as Partial<GarageDraft> | null;
  if (
    !value || value.format !== 1 || value.userId !== userId ||
    typeof value.baseRevision !== "number" ||
    !Number.isSafeInteger(value.baseRevision) || value.baseRevision < 0 ||
    typeof value.pending !== "boolean" || !value.data ||
    !Array.isArray(value.data.vehicles) || !Array.isArray(value.data.services) ||
    !(value.data.activeVehicleId === null || typeof value.data.activeVehicleId === "string")
  ) throw new Error("The saved device draft is invalid. Its stored copy has been left untouched.");
  return value as GarageDraft;
}

function downloadBackup(userId: string, data: GarageData): void {
  const blob = new Blob([JSON.stringify({
    format: "xtrail-account-garage-backup-v1", userId,
    exportedAt: new Date().toISOString(), ...data,
  }, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `XTrail-Garage-${userId}-${Date.now()}.json`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const BUTTON = "mt-3 rounded-xl bg-red-600 px-4 py-3 text-sm text-white disabled:opacity-50";

function Panel({ children }: { children: ReactNode }) {
  return <div className="min-h-screen bg-neutral-950 p-6 text-white"><div className="mx-auto max-w-lg space-y-3">{children}</div></div>;
}

interface RecoveryChoice {
  kind: "draft" | "local";
  data: GarageData;
  raw: string;
  canRestore: boolean;
}

export function GarageCloudProvider({ children }: { children: ReactNode }) {
  const { currentUserId, isAuthenticated, isOfflineAccess } = useUserAccess();
  const userId = isAuthenticated ? currentUserId : null;
  if (!userId) {
    return <GarageContext.Provider value={{
      data: EMPTY,
      change: () => { throw new Error("Sign in before changing your Garage."); },
      selectVehicle: () => {},
    }}>{children}</GarageContext.Provider>;
  }
  return <AccountGarage key={userId} userId={userId} offlineAtOpen={isOfflineAccess}>{children}</AccountGarage>;
}

function AccountGarage({ userId, children, offlineAtOpen }: { userId: string; children: ReactNode; offlineAtOpen: boolean }) {
  // Keep the selected mode stable for this opening. Reconnecting must not
  // remount a running recorder or replace its vehicle while it is in use.
  const openOffline = useRef(offlineAtOpen || navigator.onLine === false);
  const [cachedData, setCachedData] = useState<GarageData | null>(null);
  const [cacheNotice, setCacheNotice] = useState<string | null>(null);
  const [cacheWarning, setCacheWarning] = useState<string | null>(null);
  const [controller, setController] = useState<GarageSyncController | null>(null);
  const [choice, setChoice] = useState<RecoveryChoice | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [choiceError, setChoiceError] = useState<string | null>(null);
  const [choosing, setChoosing] = useState(false);
  const live = useRef(false);
  const draftKey = `${ACCOUNT_STORAGE_PREFIX}${userId}:cloud-draft`;
  const choiceKey = `${ACCOUNT_STORAGE_PREFIX}${userId}:cloud-only-choice`;

  useEffect(() => {
    live.current = true;
    let cancelled = false;
    let active: GarageSyncController | null = null;

    const load = async () => {
      await closingAccounts.get(userId);
      if (cancelled) return;
      if (openOffline.current) {
        const cached = await loadGarageCache(userId);
        await draftWrites.get(draftKey);
        const rawDraft = await durableGetItem(draftKey);
        const draft = rawDraft ? readDraft(rawDraft, userId) : null;
        if (cancelled) return;
        // Pending data is available to recording but remains untouched until
        // the online conflict/recovery flow checks it against the server.
        setCachedData(draft?.pending ? draft.data : cached?.data ?? structuredClone(EMPTY));
        setCacheNotice(draft?.pending
          ? "Using this account’s device Garage draft. Its cloud save is still pending."
          : cached ? `Using Garage saved on this device (${new Date(cached.cachedAt).toLocaleString()}).`
          : "No Garage has been saved for offline use on this device. Open Garage online before leaving coverage.");
        return;
      }
      const images = createGarageImageSession(userId);
      const cloud = await withConnectionTimeout(loadCloudGarage(userId));
      const vehicles = await withConnectionTimeout(images.displayVehicles(cloud.vehicles));
      let storedActive: string | null = null;
      try { storedActive = loadAccountActiveVehicleId(userId); } catch {}
      const data: GarageData = {
        vehicles, services: cloud.services,
        activeVehicleId: vehicles.some((vehicle) => vehicle.id === storedActive)
          ? storedActive : vehicles[0]?.id ?? null,
      };

      try { await saveGarageCache(userId, cloud.revision, data); }
      catch { if (!cancelled) setCacheWarning("Garage loaded online, but its offline copy could not be saved. Keep a connection until this is resolved."); }

      await draftWrites.get(draftKey);
      const raw = await durableGetItem(draftKey);
      let recovery: RecoveryChoice | null = null;
      if (raw) {
        const draft = readDraft(raw, userId);
        if (draft.pending) recovery = {
          kind: "draft", raw, data: draft.data,
          canRestore: draft.baseRevision === cloud.revision,
        };
      }

      if (
        !recovery && cloud.revision === 0 &&
        cloud.vehicles.length === 0 && cloud.services.length === 0 &&
        !(await durableGetItem(choiceKey))
      ) {
        const localVehicles = await loadAccountVehicles(userId);
        const localServices = await loadAccountServices(userId);
        if (localVehicles.length || localServices.length) {
          const local: GarageData = {
            vehicles: localVehicles, services: localServices,
            activeVehicleId: localVehicles.some((vehicle) => vehicle.id === storedActive)
              ? storedActive : localVehicles[0]?.id ?? null,
          };
          recovery = { kind: "local", raw: JSON.stringify(local), data: local, canRestore: true };
        }
      }

      if (cancelled) return;
      active = new GarageSyncController({
        userId, revision: cloud.revision, data,
        prepareImages: images.prepareVehicles,
        save: (revision, preparedVehicles, services) => saveCloudGarage(userId, {
          revision, vehicles: preparedVehicles, services,
        }),
        backup: async (draft) => {
          await writeDraft(draftKey, draft);
          if (!draft.pending) {
            try { await saveGarageCache(userId, draft.baseRevision, draft.data); if (!cancelled) setCacheWarning(null); }
            catch { if (!cancelled) setCacheWarning("Your cloud save finished, but the offline Garage copy could not be updated."); }
          }
        },
        saveActive: (id) => saveAccountActiveVehicleId(userId, id),
        isConflict: (error) => error instanceof GarageConflictError,
      });
      setChoice(recovery);
      setController(active);
    };

    void load().catch(async (error: unknown) => {
      if (cancelled) return;
      if (isConnectionError(error)) {
        try {
          const cached = await loadGarageCache(userId);
          await draftWrites.get(draftKey);
          const raw = await durableGetItem(draftKey);
          const draft = raw ? readDraft(raw, userId) : null;
          if (cancelled) return;
          if (cached || draft?.pending) {
            setCachedData(draft?.pending ? draft.data : cached!.data);
            setCacheNotice("The cloud connection is unavailable. Using this account’s saved device Garage.");
            return;
          }
        } catch (cacheError) {
          if (!cancelled) setLoadError(cacheError instanceof Error ? cacheError.message : "The Garage cache could not be read.");
          return;
        }
      }
      if (!cancelled) setLoadError(error instanceof Error ? error.message : "Your Garage could not be loaded.");
    });

    return () => {
      cancelled = true;
      live.current = false;
      if (active) {
        const closing = active.close();
        closingAccounts.set(userId, closing);
        void closing.then(() => {
          if (closingAccounts.get(userId) === closing) closingAccounts.delete(userId);
        });
      }
    };
  }, [userId, draftKey, choiceKey]);

  const choose = async (restore: boolean) => {
    if (!choice || !controller || choosing || (restore && !choice.canRestore)) return;
    setChoosing(true);
    setChoiceError(null);
    try {
      // Keep a separate copy before dismissing or restoring this source.
      await durableSetItem(`${draftKey}:archive:${crypto.randomUUID()}`, choice.raw);
      if (!live.current) return;
      if (restore) {
        controller.change(() => structuredClone(choice.data));
      } else {
        await draftWrites.get(draftKey);
        if (!live.current) return;
        await durableRemoveItem(draftKey);
        await durableSetItem(choiceKey, "cloud-only");
      }
      if (live.current) setChoice(null);
    } catch (error) {
      if (live.current) setChoiceError(error instanceof Error ? error.message : "The choice could not be saved.");
    } finally {
      if (live.current) setChoosing(false);
    }
  };

  if (loadError) return <Panel>
    <h1 className="text-xl font-semibold">Could not load your Garage</h1>
    <p>{loadError}</p><p>No empty replacement has been saved.</p>
    <button className={BUTTON} onClick={() => window.location.reload()}>Try again</button>
  </Panel>;

  if (cachedData) return <CachedGarage userId={userId} initialData={cachedData} notice={cacheNotice ?? "Using saved Garage data."}>{children}</CachedGarage>;

  if (!controller) return <Panel><p role="status">Loading your cloud Garage…</p></Panel>;

  if (choice) return <Panel>
    <h1 className="text-xl font-semibold">{choice.kind === "local" ? "Move this account’s Garage to the cloud?" : "Unsaved Garage changes found"}</h1>
    <p>{choice.data.vehicles.length} vehicles and {choice.data.services.length} services are stored on this device.</p>
    <p>{choice.canRestore
      ? "You can save these records to this account’s cloud Garage. A device backup will be kept."
      : "Your cloud Garage changed in another session. These older device changes cannot automatically replace it. Download a backup before opening the cloud version."}</p>
    <div><button className={BUTTON} disabled={choosing} onClick={() => downloadBackup(userId, choice.data)}>Download device backup</button></div>
    {choice.canRestore && <div><button className={BUTTON} disabled={choosing} onClick={() => { void choose(true); }}>{choice.kind === "local" ? "Import this Garage" : "Restore unsaved changes"}</button></div>}
    <div><button className={BUTTON} disabled={choosing} onClick={() => { void choose(false); }}>Use cloud Garage</button></div>
    {choiceError && <p role="alert">{choiceError}</p>}
  </Panel>;

  return <ConnectedGarage controller={controller} userId={userId} cacheWarning={cacheWarning}>{children}</ConnectedGarage>;
}

function ConnectedGarage({ controller, userId, children, cacheWarning }: {
  controller: GarageSyncController; userId: string; children: ReactNode; cacheWarning: string | null;
}) {
  const view = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);

  useEffect(() => {
    const beforeLeave = (event: BeforeUnloadEvent) => {
      const latest = controller.getSnapshot();
      if (latest.dirty || latest.saving || latest.error) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", beforeLeave);
    return () => window.removeEventListener("beforeunload", beforeLeave);
  }, [controller]);

  const connectionFailed = view.error && !view.conflict && isConnectionError(new Error(view.error));
  if (view.error && !connectionFailed) return <Panel>
    <h1 className="text-xl font-semibold">{view.conflict ? "Your Garage changed elsewhere" : "Garage save could not finish"}</h1>
    <p role="alert">{view.error}</p>
    <p>Download your current changes before reloading. Reloading opens the saved cloud version and checks for a device draft.</p>
    <div><button className={BUTTON} onClick={() => downloadBackup(userId, view.data)}>Download current changes</button></div>
    {!view.conflict && <div><button className={BUTTON} onClick={controller.retry}>Retry save</button></div>}
    <div><button className={BUTTON} onClick={() => window.location.reload()}>Reload cloud Garage</button></div>
  </Panel>;

  return <GarageContext.Provider value={{ data: view.data, change: controller.change, selectVehicle: controller.selectVehicle }}>
    {cacheWarning
      ? <div role="alert" className="bg-amber-950 p-2 text-center text-xs text-amber-100">{cacheWarning}</div>
      : <div role="status" className="bg-neutral-900 p-1 text-center text-xs text-neutral-300">Garage available offline on this device.</div>}
    {connectionFailed && <div role="alert" className="bg-amber-950 p-2 text-center text-xs text-amber-100">
      Garage changes remain on this device. Reconnect before retrying; recording is still available.
      <button className="ml-3 underline" onClick={controller.retry}>Retry Garage save</button>
      <button className="ml-3 underline" onClick={() => downloadBackup(userId, view.data)}>Download changes</button>
    </div>}
    {view.saving && <div role="status" className="bg-neutral-900 p-2 text-center text-xs text-neutral-300">Saving Garage to the cloud…</div>}
    {children}
  </GarageContext.Provider>;
}

function CachedGarage({ userId, initialData, notice, children }: {
  userId: string; initialData: GarageData; notice: string; children: ReactNode;
}) {
  const [data, setData] = useState(() => {
    const copy = structuredClone(initialData);
    let preferred: string | null = null;
    try { preferred = loadAccountActiveVehicleId(userId); } catch {}
    copy.activeVehicleId = copy.vehicles.some(v => v.id === preferred)
      ? preferred : copy.vehicles.some(v => v.id === copy.activeVehicleId)
        ? copy.activeVehicleId : copy.vehicles[0]?.id ?? null;
    return copy;
  });
  const [blockedAction, setBlockedAction] = useState<string | null>(null);
  return <GarageContext.Provider value={{
    data,
    change: () => {
      const message = "Garage editing needs an online Garage load. Your cached vehicles and recording are unchanged.";
      setBlockedAction(message);
      throw new Error(message);
    },
    selectVehicle: id => {
      if (!data.vehicles.some(v => v.id === id)) return;
      setData(previous => ({ ...previous, activeVehicleId: id }));
      try { saveAccountActiveVehicleId(userId, id); } catch {}
    },
  }}>
    <div role="status" className="bg-amber-950 p-2 text-center text-xs text-amber-100">
      {notice} Garage viewing and vehicle selection are available; editing needs a connection.
      <button className="ml-3 underline" onClick={() => window.location.reload()}>Refresh Garage after reconnecting</button>
    </div>
    {blockedAction && <div role="alert" className="bg-red-950 p-2 text-center text-sm text-red-100">{blockedAction}</div>}
    {children}
  </GarageContext.Provider>;
}

export function useGarageCloud(): GarageContextValue {
  const context = useContext(GarageContext);
  if (!context) throw new Error("useGarageCloud must be used inside GarageCloudProvider.");
  return context;
}
