import type { UserAccessProfile } from "../types/access";
import { requireRideAccount } from "./rideValidation";

// No passwords, access tokens or refresh tokens are copied here. This marker
// permits local cached use only; all cloud access still requires Supabase auth.
function key(project: string): string {
  if (!/^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/i.test(project)) {
    throw new Error("Offline access needs a valid Supabase project URL.");
  }
  return `xtrail:offline-access:v1:${project.replace(/\/$/, "")}`;
}

export function deviceAccessLocked(project: string): boolean {
  try {
    const raw = localStorage.getItem(key(project));
    return raw !== null && (JSON.parse(raw) as { signedOut?: unknown })?.signedOut === true;
  } catch { return true; }
}

export function lockOfflineAccess(project: string): void {
  // Persist before announcing sign-out, including when SDK sign-out cannot
  // contact the server. Existing drafts/caches are not deleted.
  localStorage.setItem(key(project), JSON.stringify({ format: 1, signedOut: true }));
}

export function beginDeviceSignIn(project: string): void {
  localStorage.removeItem(key(project));
}

export function rememberOnlineAccess(project: string, profile: UserAccessProfile): void {
  requireRideAccount(profile.id);
  if (profile.accountStatus !== "active") throw new Error("Only an active account can be remembered.");
  localStorage.setItem(key(project), JSON.stringify({
    format: 1, signedOut: false, profile, verifiedAt: new Date().toISOString(),
  }));
}

export function offlineProfile(profile: UserAccessProfile): UserAccessProfile {
  return {
    ...profile,
    // Cached identity never enables an administrative route or manual grant.
    role: "user", manualFullAccess: false, manualFullAccessReason: "",
    trustedDeviceIds: [], lastTwoFactorVerifiedAt: "",
  };
}

export function readOfflineAccess(project: string, baseline: UserAccessProfile): UserAccessProfile | null {
  try {
    const raw = localStorage.getItem(key(project));
    if (raw === null) return null;
    const row = JSON.parse(raw) as { format?: unknown; signedOut?: unknown; profile?: UserAccessProfile; verifiedAt?: unknown } | null;
    const p = row?.profile;
    if (!row || row.format !== 1 || row.signedOut !== false || !p ||
        typeof row.verifiedAt !== "string" || !Number.isFinite(Date.parse(row.verifiedAt)) ||
        p.accountStatus !== "active" || typeof p.id !== "string" ||
        typeof p.email !== "string" || typeof p.displayName !== "string" ||
        !["free", "paid"].includes(p.plan) ||
        !["none", "trial", "active", "past_due", "cancelled"].includes(p.subscriptionStatus) ||
        !["none", "pending", "active", "warning", "suspended", "revoked"].includes(p.contributorStatus) ||
        typeof p.contributorAccessActive !== "boolean" || !p.freePlanSelections) return null;
    requireRideAccount(p.id);
    for (const list of ["vehicleIds", "savedTrailIds", "rideIds", "completedTrailIds"] as const) {
      if (!Array.isArray(p.freePlanSelections[list]) || p.freePlanSelections[list].some(id => typeof id !== "string")) return null;
    }
    // Rebuild from safe defaults, not arbitrary cached object properties.
    return offlineProfile({
      ...baseline, id: p.id, email: p.email, displayName: p.displayName,
      accountStatus: "active", plan: p.plan, subscriptionStatus: p.subscriptionStatus,
      contributorStatus: p.contributorStatus, contributorAccessActive: p.contributorAccessActive,
      freePlanSelections: structuredClone(p.freePlanSelections),
      createdAt: typeof p.createdAt === "string" ? p.createdAt : "",
      updatedAt: typeof p.updatedAt === "string" ? p.updatedAt : "",
    });
  } catch { return null; }
}
