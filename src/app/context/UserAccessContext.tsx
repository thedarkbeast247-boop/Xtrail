import {
  createContext,
  useContext,
  useEffect,
  useState,
  useRef,
  type ReactNode,
} from "react";
import type { Session } from "@supabase/supabase-js";

import type {
  AppPlan,
  AppRole,
  FreePlanSelections,
  ProAccessEndedReason,
  UserAccessProfile,
} from "../types/access";

import {
  signInWithEmailPassword,
  signInWithGoogle as startGoogleSignIn,
  signOutFromSupabase,
} from "../lib/auth";
import { supabase } from "../lib/supabase";
import { loadUserAccessFromSupabase } from "../lib/userAccessApi";
import { isConnectionError, withConnectionTimeout } from "../lib/connectionState";
import {
  beginDeviceSignIn, deviceAccessLocked, lockOfflineAccess,
  offlineProfile, readOfflineAccess, rememberOnlineAccess,
} from "../lib/offlineAccessStorage";

interface UserAccessContextValue {
  currentUserId: string;
  currentUserAccess: UserAccessProfile;
  users: UserAccessProfile[];

  isAuthenticated: boolean;
  isAuthLoading: boolean;
  isOfflineAccess: boolean;

  signInWithEmail: (
    email: string,
    password: string
  ) => Promise<void>;
  signInWithGoogle: () => Promise<void>;
  signOut: () => Promise<void>;

  switchCurrentUser: (userId: string) => void;
  updateCurrentUserAccess: (
    updates: Partial<UserAccessProfile>
  ) => void;
  updateUserAccess: (
    userId: string,
    updates: Partial<UserAccessProfile>
  ) => void;

  setUserRole: (userId: string, role: AppRole) => void;
  setUserPlan: (userId: string, plan: AppPlan) => void;

  grantManualFullAccess: (
    userId: string,
    reason?: string
  ) => void;
  removeManualFullAccess: (userId: string) => void;

  markProAccessEnded: (
    userId: string,
    reason: ProAccessEndedReason
  ) => void;

  reviewFreePlanSelections: (
    userId: string,
    selections: FreePlanSelections
  ) => void;

  clearProAccessReview: (userId: string) => void;
}

// Compatibility value for screens rendered while signed out.
// This identity has no access and is never saved as a real user.
const signedOutAccess: UserAccessProfile = {
  id: "",
  email: "",
  displayName: "",

  role: "user",
  plan: "free",
  subscriptionStatus: "none",
  accountStatus: "disabled",

  manualFullAccess: false,
  manualFullAccessReason: "",

  contributorStatus: "none",
  contributorAccessActive: false,
  contributorTrailsRequiredPerMonth: 3,
  contributorTrailsSubmittedThisMonth: 0,
  contributorTrailsApprovedThisMonth: 0,

  trustLevel: 0,

  twoFactorEnabled: false,
  twoFactorRequired: false,
  twoFactorRequiredOnFirstLogin: false,
  twoFactorRequiredForNewDevice: false,
  twoFactorRequiredForSensitiveActions: false,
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

  createdAt: "",
  updatedAt: "",
};

interface LoadedAccess {
  userId: string;
  profile: UserAccessProfile | null;
  error: string | null;
  offline: boolean;
}

const PROJECT = import.meta.env.VITE_SUPABASE_URL!.trim();
const UserAccessContext = createContext<UserAccessContextValue | undefined>(undefined);

function backendActionRequired(): never {
  throw new Error("This action is not connected to the backend yet. No changes were made.");
}
function messageFromError(error: unknown): string {
  return error instanceof Error ? error.message : "Unable to load your account.";
}
function needsSignIn(error: unknown): boolean {
  return /jwt expired|invalid jwt|refresh token|session missing|auth session missing/i.test(messageFromError(error));
}

export function UserAccessProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [sessionReady, setSessionReady] = useState(false);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [loadedAccess, setLoadedAccess] = useState<LoadedAccess | null>(null);
  const [remembered, setRemembered] = useState<UserAccessProfile | null>(() => readOfflineAccess(PROJECT, signedOutAccess));
  const [online, setOnline] = useState(() => typeof navigator === "undefined" || navigator.onLine !== false);
  const [refresh, setRefresh] = useState(0);
  const [cacheWarning, setCacheWarning] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const locked = useRef(deviceAccessLocked(PROJECT));
  const authAttempt = useRef(false);
  const rememberedRef = useRef(remembered);
  rememberedRef.current = remembered;
  const identityRef = useRef(remembered?.id ?? "");
  // Keep an already-open cached account mounted during same-account cloud checks.
  // A cold online opening still waits for server verification.
  const cachedOpenAccount = useRef<string | null>(null);

  const forgetLocalIdentity = () => {
    // The marker contains no ride or Garage data.
    lockOfflineAccess(PROJECT);
    rememberedRef.current = null;
    cachedOpenAccount.current = null;
    setRemembered(null);
  };

  useEffect(() => {
    let active = true;
    let receivedAuthEvent = false;
    let reading = false;
    const accept = (nextSession: Session | null) => {
      if (!active || locked.current) return;
      const prior = rememberedRef.current;
      if (nextSession && prior && nextSession.user.id !== prior.id) {
        // Never leave account A as fallback while account B is being checked.
        try { beginDeviceSignIn(PROJECT); } catch {}
        rememberedRef.current = null;
        cachedOpenAccount.current = null;
        setRemembered(null);
      }
      identityRef.current = nextSession?.user.id ?? rememberedRef.current?.id ?? "";
      setSession(nextSession);
      setSessionError(null);
      setActionError(null);
      setSessionReady(true);
    };
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, nextSession) => {
      if (!active) return;
      receivedAuthEvent = true;
      if (event === "SIGNED_IN" && authAttempt.current) {
        try { beginDeviceSignIn(PROJECT); locked.current = false; }
        catch (error) { setSessionError(messageFromError(error)); return; }
      }
      if (locked.current) { setSessionReady(true); return; }
      // A lost/expired cloud session does not erase an explicitly remembered
      // local account. Cloud writes still need valid Supabase authentication.
      accept(nextSession);
    });

    const readSession = async (initial = false) => {
      if (reading || locked.current) { if (active) setSessionReady(true); return; }
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        if (active) setSessionReady(true);
        return;
      }
      reading = true;
      try {
        const result = await withConnectionTimeout(supabase.auth.getSession());
        if (!active || (initial && receivedAuthEvent)) return;
        if (result.error) throw result.error;
        accept(result.data.session);
        setRefresh(value => value + 1);
      } catch (error) {
        if (active && !(initial && receivedAuthEvent)) {
          setSessionError(messageFromError(error));
          setSessionReady(true);
        }
      } finally { reading = false; }
    };
    const onOnline = () => { setOnline(true); void readSession(); setRefresh(value => value + 1); };
    const onOffline = () => { setOnline(false); };
    const onStorage = (event: StorageEvent) => {
      if (event.key?.startsWith("xtrail:offline-access:v1:") && deviceAccessLocked(PROJECT)) {
        locked.current = true;
        rememberedRef.current = null;
        cachedOpenAccount.current = null;
        setRemembered(null); setSession(null); setLoadedAccess(null); setSessionReady(true);
      }
    };
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    window.addEventListener("storage", onStorage);
    void readSession(true);
    return () => {
      active = false; subscription.unsubscribe();
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const authUser = session?.user ?? null;
  useEffect(() => {
    let cancelled = false;
    if (!authUser || locked.current) { setLoadedAccess(null); return; }
    const userId = authUser.id;
    if (!online) {
      const local = rememberedRef.current;
      setLoadedAccess(local?.id === userId
        ? { userId, profile: local, error: null, offline: true } : null);
      return;
    }
    // Keep a matching existing result while revalidating in the background.
    // On the first online opening, wait for this request before mounting Garage.
    void withConnectionTimeout(loadUserAccessFromSupabase(authUser)).then(profile => {
      if (cancelled || locked.current || identityRef.current !== userId) return;
      if (profile.id !== userId || profile.accountStatus !== "active") {
        throw new Error("This account is not active.");
      }
      try {
        rememberOnlineAccess(PROJECT, profile);
        const cached = offlineProfile(profile);
        rememberedRef.current = cached; setRemembered(cached); setCacheWarning(null);
      } catch {
        setCacheWarning("Account access works online, but this browser could not remember it for offline use.");
      }
      setLoadedAccess({ userId, profile, error: null, offline: false });
    }).catch((error: unknown) => {
      if (cancelled || locked.current || identityRef.current !== userId) return;
      const cached = rememberedRef.current;
      if ((isConnectionError(error) || needsSignIn(error)) && cached?.id === userId) {
        setLoadedAccess({ userId, profile: cached, error: null, offline: true });
        return;
      }
      if (!isConnectionError(error) && !needsSignIn(error)) {
        // An explicit server denial/disabled account must not become offline access.
        try { forgetLocalIdentity(); } catch {}
        rememberedRef.current = null;
        cachedOpenAccount.current = null;
        setRemembered(null);
      }
      setLoadedAccess({ userId, profile: null, error: messageFromError(error), offline: false });
    });
    return () => { cancelled = true; };
  }, [authUser?.id, session?.access_token, online, refresh]);

  const allowCached = !online || Boolean(sessionError) ||
    (sessionReady && !authUser) || loadedAccess?.offline === true ||
    (remembered !== null && cachedOpenAccount.current === remembered.id);
  const cached = !locked.current && allowCached && remembered && (!authUser || authUser.id === remembered.id)
    ? remembered : null;
  const loaded = authUser && loadedAccess?.userId === authUser.id ? loadedAccess : null;
  const current = loaded ?? (cached ? { userId: cached.id, profile: cached, error: null, offline: true } : null);
  const isAuthLoading = !current && (!sessionReady || Boolean(authUser && !loaded));
  const accountError = loaded?.error ?? (!current ? sessionError : null);
  const isOfflineAccess = Boolean(current?.profile && (current.offline || !online || !session));
  const currentUserAccess = current?.profile
    ? (isOfflineAccess ? offlineProfile(current.profile) : current.profile) : signedOutAccess;
  const isAuthenticated = Boolean(!locked.current && current?.profile && !accountError);

  useEffect(() => {
    if (isAuthenticated && isOfflineAccess && !locked.current &&
        identityRef.current === currentUserAccess.id) {
      cachedOpenAccount.current = currentUserAccess.id;
    }
  }, [isAuthenticated, isOfflineAccess, currentUserAccess.id]);

  const signOut = async () => {
    // A durable sign-out marker prevents an expired SDK session from silently
    // reopening cached access on restart. It does not remove pending rides.
    forgetLocalIdentity();
    locked.current = true;
    identityRef.current = "";
    setSession(null); setLoadedAccess(null); setSessionError(null); setSessionReady(true);
    try { await signOutFromSupabase(); }
    catch { /* Local access is locked even when remote sign-out is unreachable. */ }
  };
  const signInWithEmail = async (email: string, password: string) => {
    authAttempt.current = true;
    try {
      await signInWithEmailPassword(email, password);
      beginDeviceSignIn(PROJECT); locked.current = false;
      const result = await withConnectionTimeout(supabase.auth.getSession());
      if (result.error) throw result.error;
      identityRef.current = result.data.session?.user.id ?? "";
      setSession(result.data.session); setSessionError(null); setSessionReady(true); setRefresh(v => v + 1);
    } finally { authAttempt.current = false; }
  };
  const signInWithGoogle = async () => {
    // OAuth returns through a full-page redirect; an explicit new attempt may
    // unlock local sign-out, but no account is remembered until server checks pass.
    beginDeviceSignIn(PROJECT); locked.current = false; authAttempt.current = true;
    try { await startGoogleSignIn(); }
    finally { authAttempt.current = false; }
  };

  const value: UserAccessContextValue = {
    currentUserId: isAuthenticated ? currentUserAccess.id : "",
    currentUserAccess, users: isAuthenticated ? [currentUserAccess] : [],
    isAuthenticated, isAuthLoading, isOfflineAccess,
    signInWithEmail, signInWithGoogle, signOut,
    switchCurrentUser: backendActionRequired, updateCurrentUserAccess: backendActionRequired,
    updateUserAccess: backendActionRequired, setUserRole: backendActionRequired,
    setUserPlan: backendActionRequired, grantManualFullAccess: backendActionRequired,
    removeManualFullAccess: backendActionRequired, markProAccessEnded: backendActionRequired,
    reviewFreePlanSelections: backendActionRequired, clearProAccessReview: backendActionRequired,
  };
  if (isAuthLoading) return <div role="status" className="min-h-screen bg-neutral-950 p-6 text-white">Loading your account…</div>;
  if (accountError) return <div className="min-h-screen bg-neutral-950 p-6 text-white"><div className="mx-auto max-w-md space-y-4">
    <h1 className="text-xl font-semibold">Could not load your account</h1>
    <p>{accountError}</p>{actionError && <p role="alert">{actionError}</p>}
    <button className="block rounded-xl bg-red-600 px-4 py-3" onClick={() => window.location.reload()}>Try again</button>
    <button className="block rounded-xl border border-neutral-700 px-4 py-3" onClick={() => { void signOut().catch(e => setActionError(messageFromError(e))); }}>Sign out</button>
  </div></div>;
  return <UserAccessContext.Provider value={value}>
    {isOfflineAccess && <div role="status" className="bg-amber-950 p-2 text-center text-xs text-amber-100">
      Using this account’s saved device data. Cloud access will be checked when a connection returns.
      <a className="ml-3 underline" href="/login">Sign in to sync</a>
      <button className="ml-3 underline" onClick={() => { void signOut().catch(e => setActionError(messageFromError(e))); }}>Sign out</button>
    </div>}
    {cacheWarning && <div role="alert" className="bg-amber-950 p-2 text-center text-xs text-amber-100">{cacheWarning}</div>}
    {actionError && <div role="alert" className="bg-red-950 p-2 text-center text-xs text-red-100">{actionError}</div>}
    {children}
  </UserAccessContext.Provider>;
}

export function useUserAccess() {
  const context = useContext(UserAccessContext);
  if (!context) throw new Error("useUserAccess must be used inside UserAccessProvider");
  return context;
}
