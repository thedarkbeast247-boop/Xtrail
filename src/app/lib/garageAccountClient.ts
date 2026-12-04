import { createClient } from "@supabase/supabase-js";
import { supabase } from "./supabase";
import { ConnectionUnavailableError, isConnectionError } from "./connectionState";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function createGarageAccountClient(
  userId: string
) {
  if (!UUID_PATTERN.test(userId)) {
    throw new Error("A valid signed-in account is required.");
  }

  const {
    data: { session },
    error: sessionError,
  } = await supabase.auth.getSession();

  if (sessionError) {
    throw new Error(
      `Could not read your session: ${sessionError.message}`
    );
  }

  if (!session) {
    throw new Error("Please sign in before opening your Garage.");
  }

  // Capture this request's token so an account switch cannot
  // silently change which account the operation runs under.
  const token = session.access_token;

  const {
    data: { user },
    error: userError,
  } = await supabase.auth.getUser(token);

  if (userError && isConnectionError(userError)) {
    throw new ConnectionUnavailableError("Your Garage could not connect. Your device changes have been kept; reconnect and retry.");
  }

  if (userError || !user || user.id !== userId) {
    throw new Error(
      "Your signed-in account changed or expired. Please reopen your Garage."
    );
  }

  const url = import.meta.env.VITE_SUPABASE_URL?.trim();
  const key =
    import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim();

  if (!url || !key) {
    throw new Error("Supabase configuration is missing.");
  }

  return createClient(url, key, {
    accessToken: async () => token,
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}