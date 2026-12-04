import { createContext, useContext, type ReactNode } from "react";
import type { Service } from "../types/service";
import { useGarageCloud } from "./GarageCloudContext";

interface CreateServiceInput {
  vehicleId: string;
  title: string;
  description?: string;
  cost?: number;
  partsUsed?: string;
  date: string;
  hours?: number;
  mileage?: number;
}

interface UpdateServiceInput {
  title?: string;
  description?: string;
  cost?: number;
  partsUsed?: string;
  date?: string;
  hours?: number;
  mileage?: number;
}

interface ServiceContextValue {
  services: Service[];
  addService: (input: CreateServiceInput) => void;
  updateService: (id: string, updates: UpdateServiceInput) => void;
  deleteService: (id: string) => void;
  getServicesForVehicle: (vehicleId: string) => Service[];
}

const ServiceContext = createContext<ServiceContextValue | undefined>(undefined);

function createService(input: CreateServiceInput): Service {
  const now = new Date().toISOString();
  return {
    id: crypto.randomUUID(),
    vehicleId: input.vehicleId,
    title: input.title,
    description: input.description ?? "",
    cost: input.cost ?? 0,
    partsUsed: input.partsUsed ?? "",
    date: input.date,
    hours: input.hours ?? 0,
    mileage: input.mileage ?? 0,
    createdAt: now,
    updatedAt: now,
  };
}

export function ServiceProvider({ children }: { children: ReactNode }) {
  const { data, change } = useGarageCloud();

  const addService = (input: CreateServiceInput) => {
    const service = createService(input);
    change((previous) => {
      if (!previous.vehicles.some((vehicle) => vehicle.id === input.vehicleId)) {
        throw new Error("The selected vehicle does not belong to this account's Garage.");
      }
      return { ...previous, services: [...previous.services, service] };
    });
  };

  const updateService = (id: string, updates: UpdateServiceInput) => {
    change((previous) => {
      if (!previous.services.some((service) => service.id === id)) return previous;
      return {
        ...previous,
        services: previous.services.map((service) => service.id === id
          ? { ...service, ...updates, updatedAt: new Date().toISOString() }
          : service),
      };
    });
  };

  const deleteService = (id: string) => {
    change((previous) => ({
      ...previous,
      services: previous.services.filter((service) => service.id !== id),
    }));
  };

  const getServicesForVehicle = (vehicleId: string) => data.services
    .filter((service) => service.vehicleId === vehicleId)
    .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

  return <ServiceContext.Provider value={{
    services: data.services, addService, updateService, deleteService, getServicesForVehicle,
  }}>{children}</ServiceContext.Provider>;
}

export function useServices() {
  const context = useContext(ServiceContext);
  if (!context) throw new Error("useServices must be used inside ServiceProvider");
  return context;
}
