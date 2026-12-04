import type { Vehicle } from "../types/vehicle";
import type { Service } from "../types/service";

export interface GarageData {
  vehicles: Vehicle[];
  services: Service[];
  activeVehicleId: string | null;
}

export interface GarageDraft {
  format: 1;
  userId: string;
  baseRevision: number;
  pending: boolean;
  data: GarageData;
}

interface Dependencies {
  userId: string;
  revision: number;
  data: GarageData;
  prepareImages: (vehicles: Vehicle[]) => Promise<Vehicle[]>;
  save: (revision: number, vehicles: Vehicle[], services: Service[]) => Promise<number>;
  backup: (draft: GarageDraft) => Promise<void>;
  saveActive: (id: string | null) => void;
  isConflict: (error: unknown) => boolean;
}

export interface GarageSyncView {
  data: GarageData;
  saving: boolean;
  dirty: boolean;
  error: string | null;
  conflict: boolean;
}

// All vehicle and service edits use this single serial save queue.
export class GarageSyncController {
  private deps: Dependencies;
  private data: GarageData;
  private revision: number;
  private edited = 0;
  private saved = 0;
  private running = false;
  private stopped = false;
  private closed = false;
  private error: string | null = null;
  private conflict = false;
  private listeners = new Set<() => void>();
  private view: GarageSyncView;
  private task: Promise<void> = Promise.resolve();

  constructor(deps: Dependencies) {
    this.deps = deps;
    this.data = structuredClone(deps.data);
    this.revision = deps.revision;
    this.view = this.makeView();
  }

  private makeView(): GarageSyncView {
    return {
      data: this.data,
      saving: this.running,
      dirty: this.edited > this.saved,
      error: this.error,
      conflict: this.conflict,
    };
  }

  private notify(): void {
    this.view = this.makeView();
    if (!this.closed) this.listeners.forEach((listener) => listener());
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  getSnapshot = (): GarageSyncView => this.view;

  change = (update: (data: GarageData) => GarageData): void => {
    if (this.closed || this.stopped) {
      throw new Error("Resolve the Garage save error before making more changes.");
    }

    const next = update(structuredClone(this.data));
    const ids = new Set(next.vehicles.map((vehicle) => vehicle.id));

    if (next.services.some((service) => !ids.has(service.vehicleId))) {
      throw new Error("A service references a vehicle outside this Garage.");
    }

    next.activeVehicleId = next.vehicles.some(
      (vehicle) => vehicle.id === next.activeVehicleId
    ) ? next.activeVehicleId : next.vehicles[0]?.id ?? null;

    if (JSON.stringify(next) === JSON.stringify(this.data)) return;
    this.data = next;
    this.edited += 1;
    this.notify();
    this.start();
  };

  selectVehicle = (id: string): void => {
    if (this.closed || this.stopped) return;
    if (!this.data.vehicles.some((vehicle) => vehicle.id === id)) return;
    this.data = { ...this.data, activeVehicleId: id };
    try { this.deps.saveActive(id); } catch (error) {
      console.warn("Could not save the active vehicle preference:", error);
    }
    this.notify();
  };

  private backup(): Promise<void> {
    return this.deps.backup({
      format: 1,
      userId: this.deps.userId,
      baseRevision: this.revision,
      pending: this.edited > this.saved,
      data: structuredClone(this.data),
    });
  }

  private start(): void {
    if (!this.running && !this.closed && !this.stopped) {
      this.task = this.run();
    }
  }

  private async run(): Promise<void> {
    if (this.running || this.closed || this.stopped) return;
    this.running = true;
    this.notify();

    try {
      while (!this.closed && this.saved < this.edited) {
        const version = this.edited;
        const captured = structuredClone(this.data);
        await this.backup();
        const vehicles = await this.deps.prepareImages(captured.vehicles);
        if (this.closed) break;

        const nextRevision = await this.deps.save(
          this.revision, vehicles, captured.services
        );
        this.revision = nextRevision;
        this.saved = version;

        // If more edits arrived during the request, preserve them as pending.
        // Do not mark those later changes as saved by this earlier request.
        await this.backup();
        try { this.deps.saveActive(this.data.activeVehicleId); } catch (error) {
          console.warn("Could not save the active vehicle preference:", error);
        }
      }
    } catch (error) {
      this.stopped = true;
      this.conflict = this.deps.isConflict(error);
      this.error = error instanceof Error ? error.message : "Your Garage could not be saved.";
      try { await this.backup(); } catch {
        this.error += " A device backup could not be written. Download your changes before leaving this page.";
      }
    } finally {
      this.running = false;
      this.notify();
    }
  }

  retry = (): void => {
    if (this.closed || this.running || this.conflict) return;
    this.stopped = false;
    this.error = null;
    // Also retry an interrupted backup acknowledgement after a successful save.
    if (this.saved === this.edited) this.edited += 1;
    this.start();
  };

  close = (): Promise<void> => {
    this.closed = true;
    this.listeners.clear();
    const pendingBackup = this.saved < this.edited
      ? this.backup().catch((error) => {
        console.error("Could not preserve pending Garage changes:", error);
      })
      : Promise.resolve();
    return Promise.all([this.task, pendingBackup]).then(() => undefined);
  };
}
