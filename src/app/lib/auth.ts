import { Capacitor } from "@capacitor/core";
import { supabase } from "./supabase";

export async function signInWithEmailPassword(
  email: string,
  password: string
): Promise<void> {
  const normalizedEmail = email.trim();

  if (!normalizedEmail) {
    throw new Error("Email is required.");
  }

  if (!password) {
    throw new Error("Password is required.");
  }

  const { data, error } =
    await supabase.auth.signInWithPassword({
      email: normalizedEmail,
      password,
    });

  if (error) {
    throw error;
  }

  if (!data.session) {
    throw new Error("Sign-in did not create a session.");
  }
}

export async function signInWithGoogle(): Promise<void> {
  if (Capacitor.isNativePlatform()) {
    throw new Error(
      "Google sign-in on Android is not connected yet. Please use email and password."
    );
  }

  const { error } = await supabase.auth.signInWithOAuth({
    provider: "google",
    options: {
      redirectTo: `${window.location.origin}/`,
      queryParams: {
        prompt: "select_account",
      },
    },
  });

  if (error) {
    throw error;
  }
}

export async function signOutFromSupabase(): Promise<void> {
  const { error } = await supabase.auth.signOut({
    scope: "local",
  });

  if (error) {
    throw error;
  }
}

export async function registerWithEmailPassword(
  displayName: string,
  email: string,
  password: string
): Promise<{ needsEmailConfirmation: boolean }> {
  const normalizedName = displayName.trim();
  const normalizedEmail = email.trim();

  if (!normalizedName || normalizedName.length > 160) {
    throw new Error("Enter a name between 1 and 160 characters.");
  }

  if (!normalizedEmail) {
    throw new Error("Email is required.");
  }

  if (password.length < 12) {
    throw new Error("Use a password with at least 12 characters.");
  }

  if (Capacitor.isNativePlatform()) {
    throw new Error(
      "Email registration on Android is not connected yet. Please register using the browser version for now."
    );
  }

  const { data, error } = await supabase.auth.signUp({
    email: normalizedEmail,
    password,
    options: {
      emailRedirectTo: `${window.location.origin}/`,
      data: {
        display_name: normalizedName,
      },
    },
  });

  if (error) {
    throw error;
  }

  if (!data.user) {
    throw new Error("Unable to submit your registration.");
  }

  return {
    needsEmailConfirmation: !data.session,
  };
}