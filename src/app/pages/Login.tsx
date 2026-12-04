import { useState, type FormEvent } from "react";
import { Link, Navigate, useLocation } from "react-router";
import {
  Fingerprint,
  LockKeyhole,
  Mail,
  Mountain,
} from "lucide-react";

import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import { useNotification } from "../context/NotificationContext";
import { useUserAccess } from "../context/UserAccessContext";

function getReturnPath(state: unknown): string {
  const candidate = (state as { from?: unknown } | null)?.from;

  if (
    typeof candidate !== "string" ||
    !candidate.startsWith("/") ||
    candidate.startsWith("//") ||
    candidate.includes("\\") ||
    /[\u0000-\u0020]/.test(candidate)
  ) {
    return "/";
  }

  const pathname = candidate.split(/[?#]/)[0];

  if (
    pathname === "/login" ||
    pathname === "/register" ||
    pathname === "/forgot-password"
  ) {
    return "/";
  }

  return candidate;
}

export function Login() {
  const {
    isAuthenticated,
    isOfflineAccess,
    isAuthLoading,
    signInWithEmail,
    signInWithGoogle,
  } = useUserAccess();

  const { showNotification } = useNotification();
  const location = useLocation();
  const from = getReturnPath(location.state);

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState<
    "email" | "google" | null
  >(null);

  if (isAuthLoading) {
    return (
      <div
        className="flex min-h-screen items-center justify-center bg-neutral-950 p-6 text-white"
        role="status"
      >
        Loading your account…
      </div>
    );
  }

  // Cached device access must not prevent signing in again for cloud sync.
  // Redirect only when online account verification has succeeded.
  if (isAuthenticated && !isOfflineAccess) {
    return <Navigate to={from} replace />;
  }

  const showLoginError = (error: unknown) => {
    showNotification({
      title: "Sign-in failed",
      message:
        error instanceof Error
          ? error.message
          : "Unable to sign in. Please try again.",
      variant: "error",
    });
  };

  const handleEmailLogin = async (
    event: FormEvent<HTMLFormElement>
  ) => {
    event.preventDefault();

    if (pending) return;

    setPending("email");

    try {
      await signInWithEmail(email, password);
    } catch (error) {
      showLoginError(error);
    } finally {
      setPending(null);
    }
  };

  const handleGoogleLogin = async () => {
    if (pending) return;

    setPending("google");

    try {
      await signInWithGoogle();
    } catch (error) {
      showLoginError(error);
    } finally {
      setPending(null);
    }
  };

  const handlePasskeyLogin = () => {
    showNotification({
      title: "Passkey sign-in coming soon",
      message:
        "Please use Google or email and password while passkey sign-in is being connected.",
      variant: "info",
    });
  };

  return (
    <div className="min-h-full bg-neutral-950 px-5 py-8 text-white">
      <div className="mx-auto flex min-h-full max-w-md flex-col justify-center">
        <div className="mb-8 text-center">
          <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-3xl bg-red-500/10 text-red-500">
            <Mountain className="h-8 w-8" />
          </div>

          <h1 className="text-3xl font-bold">
            Welcome to XTrail
          </h1>

          <p className="mt-2 text-sm text-neutral-400">
            Sign in to discover trails, record rides and manage
            your garage.
          </p>
        </div>

        <div className="rounded-3xl border border-neutral-800 bg-neutral-900 p-5">
          <div className="mb-5 flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-red-500/10 text-red-500">
              <LockKeyhole className="h-5 w-5" />
            </div>

            <div>
              <h2 className="font-semibold">Sign in</h2>
              <p className="text-xs text-neutral-400">
                Continue with Google or use your email.
              </p>
            </div>
          </div>

          <Button
            type="button"
            variant="outline"
            disabled={pending !== null}
            onClick={() => void handleGoogleLogin()}
            className="w-full border-neutral-700 text-neutral-300 hover:bg-neutral-800"
          >
            {pending === "google"
              ? "Opening Google…"
              : "Continue with Google"}
          </Button>

          <div className="my-5 flex items-center gap-3">
            <div className="h-px flex-1 bg-neutral-800" />
            <span className="text-xs text-neutral-500">or</span>
            <div className="h-px flex-1 bg-neutral-800" />
          </div>

          <form
            className="space-y-4"
            onSubmit={handleEmailLogin}
          >
            <div>
              <Label
                htmlFor="login-email"
                className="text-neutral-300"
              >
                Email address
              </Label>

              <div className="relative mt-1">
                <Mail className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-neutral-500" />

                <Input
                  id="login-email"
                  name="email"
                  type="email"
                  autoComplete="username"
                  required
                  disabled={pending !== null}
                  value={email}
                  onChange={(event) =>
                    setEmail(event.target.value)
                  }
                  placeholder="you@example.com"
                  className="border-neutral-700 bg-neutral-800 pl-10 text-white placeholder:text-neutral-500"
                />
              </div>
            </div>

            <div>
              <Label
                htmlFor="login-password"
                className="text-neutral-300"
              >
                Password
              </Label>

              <Input
                id="login-password"
                name="password"
                type="password"
                autoComplete="current-password"
                required
                disabled={pending !== null}
                value={password}
                onChange={(event) =>
                  setPassword(event.target.value)
                }
                placeholder="Enter password"
                className="mt-1 border-neutral-700 bg-neutral-800 text-white placeholder:text-neutral-500"
              />
            </div>

            <Button
              type="submit"
              disabled={pending !== null}
              className="w-full bg-red-600 hover:bg-red-700"
            >
              {pending === "email" ? "Signing in…" : "Sign In"}
            </Button>
          </form>

          <Button
            type="button"
            variant="outline"
            disabled={pending !== null}
            onClick={handlePasskeyLogin}
            className="mt-4 w-full border-neutral-700 text-neutral-300 hover:bg-neutral-800"
          >
            <Fingerprint className="mr-2 h-4 w-4" />
            Use Face ID / Fingerprint
          </Button>

          <div className="mt-5 flex items-center justify-between text-xs">
            <Link
              to="/forgot-password"
              className="text-neutral-400 hover:text-white"
            >
              Forgot password?
            </Link>

            <Link
              to="/register"
              className="font-semibold text-red-400 hover:text-red-300"
            >
              Create account
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}