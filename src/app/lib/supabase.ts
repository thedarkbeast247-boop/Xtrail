import { createClient } from "@supabase/supabase-js";

const supabaseUrl =
  import.meta.env.VITE_SUPABASE_URL?.trim();

const supabasePublishableKey =
  import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim();

if (!supabaseUrl || !supabasePublishableKey) {
  throw new Error(
    "Missing Supabase configuration. Check .env.local."
  );
}

const projectUrl = new URL(supabaseUrl);

if (
  projectUrl.protocol !== "https:" ||
  !projectUrl.hostname.endsWith(".supabase.co") ||
  projectUrl.pathname !== "/"
) {
  throw new Error(
    "VITE_SUPABASE_URL must be your https://PROJECT.supabase.co project URL."
  );
}

if (!supabasePublishableKey.startsWith("sb_publishable_")) {
  throw new Error(
    "Use the Supabase publishable key in .env.local."
  );
}

export const supabase = createClient(
  supabaseUrl,
  supabasePublishableKey,
  {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
    },
  }
);