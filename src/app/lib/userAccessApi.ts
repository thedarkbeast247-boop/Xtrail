import type { User } from "@supabase/supabase-js";
import type { UserAccessProfile } from "../types/access";
import { supabase } from "./supabase";
import { ConnectionUnavailableError, isConnectionError } from "./connectionState";

export async function loadUserAccessFromSupabase(
  authUser: User
): Promise<UserAccessProfile> {
  const [profileResult, accessResult] = await Promise.all([
    supabase
      .from("profiles")
      .select("id, display_name, created_at, updated_at")
      .eq("id", authUser.id)
      .single(),

    supabase
      .from("user_access")
      .select(
        `
        user_id,
        role,
        plan,
        subscription_status,
        account_status,
        manual_full_access,
        manual_full_access_reason,
        contributor_status,
        contributor_access_active,
        contributor_trails_required_per_month,
        contributor_trails_submitted_this_month,
        contributor_trails_approved_this_month,
        trust_level,
        created_at,
        updated_at
        `
      )
      .eq("user_id", authUser.id)
      .single(),
  ]);

  if (profileResult.error) {
    if (isConnectionError(profileResult.error) || profileResult.status >= 500) {
      throw new ConnectionUnavailableError(`Your profile could not be reached: ${profileResult.error.message}`);
    }
    throw new Error(
      `Could not load your profile: ${profileResult.error.message}`
    );
  }

  if (accessResult.error) {
    if (isConnectionError(accessResult.error) || accessResult.status >= 500) {
      throw new ConnectionUnavailableError(`Your access settings could not be reached: ${accessResult.error.message}`);
    }
    throw new Error(
      `Could not load your access settings: ${accessResult.error.message}`
    );
  }

  const profile = profileResult.data;
  const access = accessResult.data;

  if (!profile || !access) {
    throw new Error("Your account setup is incomplete.");
  }

  const requiresTwoFactor =
    access.role === "global_admin" || access.role === "admin";

  const hasVerifiedFactor =
    authUser.factors?.some(
      (factor) => factor.status === "verified"
    ) ?? false;

  return {
    id: authUser.id,
    email: authUser.email ?? "",
    displayName: profile.display_name || "XTrail Rider",

    role: access.role as UserAccessProfile["role"],
    plan: access.plan as UserAccessProfile["plan"],
    subscriptionStatus:
      access.subscription_status as UserAccessProfile["subscriptionStatus"],
    accountStatus:
      access.account_status as UserAccessProfile["accountStatus"],

    manualFullAccess: access.manual_full_access,
    manualFullAccessReason: access.manual_full_access_reason,

    contributorStatus:
      access.contributor_status as UserAccessProfile["contributorStatus"],
    contributorAccessActive: access.contributor_access_active,
    contributorTrailsRequiredPerMonth:
      access.contributor_trails_required_per_month,
    contributorTrailsSubmittedThisMonth:
      access.contributor_trails_submitted_this_month,
    contributorTrailsApprovedThisMonth:
      access.contributor_trails_approved_this_month,

    trustLevel: access.trust_level,

    twoFactorEnabled: hasVerifiedFactor,
    twoFactorRequired: requiresTwoFactor,
    twoFactorRequiredOnFirstLogin: requiresTwoFactor,
    twoFactorRequiredForNewDevice: requiresTwoFactor,
    twoFactorRequiredForSensitiveActions:
      requiresTwoFactor || access.role === "contributor",

    trustedDeviceIds: [],
    lastTwoFactorVerifiedAt: "",

    proAccessEndedReason: null,
    proAccessEndedAt: null,
    proAccessDataDeleteAfter: null,
    proAccessReviewStatus: "not_required",
    proAccessReviewedAt: null,

    freePlanSelections: {
      vehicleIds: [],
      savedTrailIds: [],
      rideIds: [],
      completedTrailIds: [],
    },

    createdAt: profile.created_at,
    updatedAt: access.updated_at,
  };
}