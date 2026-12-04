import { createContext, useContext, type ReactNode } from "react";
import type { Vehicle, VehicleSetupProfile } from "../types/vehicle";
import { useUserAccess } from "./UserAccessContext";
import { GarageCloudProvider, useGarageCloud } from "./GarageCloudContext";

interface CreateVehicleInput {
  name: string;
  type: Vehicle["type"];
  brand: string;
  model: string;
  year: number;
  hours?: number;
  hoursAtPurchase?: number;
  manualAddedHours?: number;
  mileage?: number;
  notes?: string;
  image?: string;
  bannerImage?: string;
  setupProfile?: VehicleSetupProfile;
  color?: string;
}

interface UpdateVehicleInput {
  name?: string;
  type?: Vehicle["type"];
  brand?: string;
  model?: string;
  year?: number;
  hours?: number;
  hoursAtPurchase?: number;
  manualAddedHours?: number;
  mileage?: number;
  notes?: string;
  image?: string;
  bannerImage?: string;
  setupProfile?: VehicleSetupProfile;
  color?: string;
}

interface VehicleContextValue {
  vehicles: Vehicle[];
  activeVehicleId: string | null;
  activeVehicle: Vehicle | null;
  addVehicle: (input: CreateVehicleInput) => void;
  updateVehicle: (id: string, updates: UpdateVehicleInput) => void;
  deleteVehicle: (id: string) => void;
  setActiveVehicleId: (id: string) => void;
}

const VehicleContext = createContext<VehicleContextValue | undefined>(undefined);

function createVehicle(input: CreateVehicleInput): Vehicle {
  const now = new Date().toISOString();
  return {
    id: crypto.randomUUID(),
    name: input.name,
    type: input.type,
    brand: input.brand,
    model: input.model,
    year: input.year,
    hours: input.hoursAtPurchase ?? input.hours ?? 0,
    hoursAtPurchase: input.hoursAtPurchase ?? input.hours ?? 0,
    manualAddedHours: input.manualAddedHours ?? 0,
    mileage: input.mileage ?? 0,
    notes: input.notes ?? "",
    image: input.image ?? "",
    bannerImage: input.bannerImage ?? "",
    color: input.color ?? "#ef4444",
    setupProfile: input.setupProfile ?? {},
    createdAt: now,
    updatedAt: now,
  };
}

export function VehicleProvider({ children }: { children: ReactNode }) {
  return <GarageCloudProvider><VehicleAdapter>{children}</VehicleAdapter></GarageCloudProvider>;
}

function VehicleAdapter({ children }: { children: ReactNode }) {
  const { currentUserId } = useUserAccess();
  const { data, change, selectVehicle } = useGarageCloud();

  const addVehicle = (input: CreateVehicleInput) => {
    const vehicle = createVehicle(input);
    change((previous) => ({
      ...previous,
      vehicles: [...previous.vehicles, vehicle],
      activeVehicleId: vehicle.id,
    }));
  };

  const updateVehicle = (id: string, updates: UpdateVehicleInput) => {
    change((previous) => {
      if (!previous.vehicles.some((vehicle) => vehicle.id === id)) return previous;
      return {
        ...previous,
        vehicles: previous.vehicles.map((vehicle) => vehicle.id === id
          ? { ...vehicle, ...updates, updatedAt: new Date().toISOString() }
          : vehicle),
      };
    });
  };

  const deleteVehicle = (id: string) => {
    if (!data.vehicles.some((vehicle) => vehicle.id === id)) return;
    change((previous) => {
      const vehicles = previous.vehicles.filter((vehicle) => vehicle.id !== id);
      return {
        vehicles,
        services: previous.services.filter((service) => service.vehicleId !== id),
        activeVehicleId: previous.activeVehicleId === id
          ? vehicles[0]?.id ?? null : previous.activeVehicleId,
      };
    });
    window.dispatchEvent(new CustomEvent("xtrail:vehicle-deleted", {
      detail: { vehicleId: id, userId: currentUserId },
    }));
  };

  return <VehicleContext.Provider value={{
    vehicles: data.vehicles,
    activeVehicleId: data.activeVehicleId,
    activeVehicle: data.vehicles.find((vehicle) => vehicle.id === data.activeVehicleId) ?? null,
    addVehicle, updateVehicle, deleteVehicle, setActiveVehicleId: selectVehicle,
  }}>{children}</VehicleContext.Provider>;
}

export function useVehicles() {
  const context = useContext(VehicleContext);
  if (!context) throw new Error("useVehicles must be used inside VehicleProvider");
  return context;
}
