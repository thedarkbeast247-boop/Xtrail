import { requireRideAccount, requireRideId } from "./rideValidation";

// The checkpoint already durably stores startedAt and vehicleId. Derive the
// completed ride ID from those fields so a crash between saving the ride and
// clearing the checkpoint cannot turn a retry into a duplicate ride.
export async function recordingRideId(userId: string, startedAt: string | undefined, vehicleId: string): Promise<string> {
  requireRideAccount(userId);
  requireRideId(vehicleId);
  if (!startedAt || !Number.isFinite(Date.parse(startedAt))) {
    throw new Error("This recording has no valid start time. Its checkpoint was kept.");
  }
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(
    JSON.stringify(["xtrail-demo-recording-v1", userId, startedAt, vehicleId]),
  ))).slice(0, 16);
  bytes[6] = (bytes[6] & 15) | 80;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
