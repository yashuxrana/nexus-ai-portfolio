import { createClient } from '@supabase/supabase-js';

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const publishableKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

function required(name: string, value: string | undefined) {
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

/** Browser-safe client; it intentionally uses only the publishable/anon key. */
export function getSupabaseBrowserClient() { return createClient(required('NEXT_PUBLIC_SUPABASE_URL', url), required('NEXT_PUBLIC_SUPABASE_ANON_KEY', publishableKey)); }

/** Server-only client for route handlers and agent persistence. Never import into client components. */
export function getSupabaseServiceClient() { return createClient(required('NEXT_PUBLIC_SUPABASE_URL', url), required('SUPABASE_SERVICE_ROLE_KEY', process.env.SUPABASE_SERVICE_ROLE_KEY), { auth: { autoRefreshToken: false, persistSession: false } }); }
