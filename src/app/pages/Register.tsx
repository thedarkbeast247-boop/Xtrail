import { useState, type FormEvent } from "react";
import { Link, Navigate } from "react-router";
import { ArrowLeft, Mountain, UserPlus } from "lucide-react";

import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import { useUserAccess } from "../context/UserAccessContext";
import { useNotification } from "../context/NotificationContext";
import { registerWithEmailPassword } from "../lib/auth";

export function Register() {
  const {
    isAuthenticated,
    isAuthLoading,
    signInWithGoogle,
  } = useUserAccess();

  const { showNotification } = useNotification();

  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [confirmationEmail, setConfirmationEmail] =
    useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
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

  if (isAuthenticated) {
    return <Navigate to="/" replace />;
  }

  const handleCreateAccount = async (
    event: FormEvent<HTMLFormElement>
  ) => {
    event.preventDefault();

    if (pending) return;

    setFormError(null);

    if (password !== confirmPassword) {
      setFormError("Your passwords do not match.");
      return;
    }

    setPending("email");

    try {
      const result = await registerWithEmailPassword(
        name,
        email,
        password
      );

      setPassword("");
      setConfirmPassword("");

      if (result.needsEmailConfirmation) {
        setConfirmationEmail(email.trim());
      }
    } catch (error) {
      setFormError(
        error instanceof Error
          ? error.message
          : "Unable to register. Please try again."
      );
    } finally {
      setPending(null);
    }
  };

  const handleGoogleSignup = async () => {
    if (pending) return;

    setFormError(null);
    setPending("google");

    try {
      await signInWithGoogle();
    } catch (error) {
      showNotification({
        title: "Google sign-in failed",
        message:
          error instanceof Error
            ? error.message
            : "Unable to continue with Google.",
        variant: "error",
      });
    } finally {
      setPending(null);
    }
  };

  return (
    <div className="min-h-full bg-neutral-950 px-5 py-8 text-white">
      <div className="mx-auto flex min-h-full max-w-md flex-col justify-center">
        <Link
          to="/login"
          className="mb-6 inline-flex items-center text-sm text-neutral-400 hover:text-white"
        >
          <ArrowLeft className="mr-2 h-4 w-4" />
          Back to login
        </Link>

        <div className="mb-8 text-center">
          <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-3xl bg-red-500/10 text-red-500">
            <Mountain className="h-8 w-8" />
          </div>

          <h1 className="text-3xl font-bold">
            Create your XTrail account
          </h1>

          <p className="mt-2 text-sm text-neutral-400">
            Start tracking rides, saving trails and building
            your garage.
          </p>
        </div>

        {confirmationEmail ? (
          <div
            className="space-y-4 rounded-3xl border border-neutral-800 bg-neutral-900 p-5"
            role="status"
          >
            <h2 className="text-xl font-semibold">
              Check your email
            </h2>

            <p className="break-words text-sm text-neutral-300">
              If {confirmationEmail} is eligible for registration,
              you’ll receive an email with a confirmation link.
              Check your inbox and spam folder.
            </p>

            <p className="text-sm text-neutral-400">
              Already have an account? Sign in using your
              existing method, or use Forgot password.
            </p>

            <Link to="/login" className="block">
              <Button className="w-full bg-red-600 hover:bg-red-700">
                Back to login
              </Button>
            </Link>

            <Button
              type="button"
              variant="outline"
              className="w-full border-neutral-700 text-neutral-300"
              onClick={() => {
                setConfirmationEmail(null);
                setFormError(null);
              }}
            >
              Use a different email
            </Button>
          </div>
        ) : (
          <div className="rounded-3xl border border-neutral-800 bg-neutral-900 p-5">
            <div className="mb-5 flex items-center gap-3">
              <UserPlus className="h-5 w-5 text-red-500" />

              <div>
                <h2 className="font-semibold">Sign up</h2>
                <p className="text-xs text-neutral-400">
                  Continue with Google or register with email.
                </p>
              </div>
            </div>

            <Button
              type="button"
              variant="outline"
              disabled={pending !== null}
              onClick={() => void handleGoogleSignup()}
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
              onSubmit={handleCreateAccount}
            >
              <div>
                <Label htmlFor="register-name">Name</Label>
                <Input
                  id="register-name"
                  name="name"
                  autoComplete="name"
                  required
                  maxLength={160}
                  disabled={pending !== null}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="Your name"
                  className="mt-1 border-neutral-700 bg-neutral-800 text-white"
                />
              </div>

              <div>
                <Label htmlFor="register-email">Email</Label>
                <Input
                  id="register-email"
                  name="email"
                  type="email"
                  autoComplete="email"
                  required
                  disabled={pending !== null}
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  placeholder="you@example.com"
                  className="mt-1 border-neutral-700 bg-neutral-800 text-white"
                />
              </div>

              <div>
                <Label htmlFor="register-password">
                  Password
                </Label>
                <Input
                  id="register-password"
                  name="password"
                  type="password"
                  autoComplete="new-password"
                  required
                  minLength={12}
                  disabled={pending !== null}
                  value={password}
                  onChange={(event) =>
                    setPassword(event.target.value)
                  }
                  placeholder="At least 12 characters"
                  className="mt-1 border-neutral-700 bg-neutral-800 text-white"
                />
              </div>

              <div>
                <Label htmlFor="register-confirm-password">
                  Confirm password
                </Label>
                <Input
                  id="register-confirm-password"
                  name="confirmPassword"
                  type="password"
                  autoComplete="new-password"
                  required
                  minLength={12}
                  disabled={pending !== null}
                  value={confirmPassword}
                  onChange={(event) =>
                    setConfirmPassword(event.target.value)
                  }
                  placeholder="Enter your password again"
                  className="mt-1 border-neutral-700 bg-neutral-800 text-white"
                />
              </div>

              {formError && (
                <p
                  className="text-sm text-red-400"
                  role="alert"
                >
                  {formError}
                </p>
              )}

              <Button
                type="submit"
                disabled={pending !== null}
                className="w-full bg-red-600 hover:bg-red-700"
              >
                {pending === "email"
                  ? "Creating account…"
                  : "Create Account"}
              </Button>
            </form>
          </div>
        )}
      </div>
    </div>
  );
}