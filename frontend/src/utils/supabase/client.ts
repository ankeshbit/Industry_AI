import { createBrowserClient } from '@supabase/ssr';
import type { SupabaseClient } from '@supabase/supabase-js';

function isValidHttpUrl(str?: string): boolean {
  if (!str) return false;
  try {
    const url = new URL(str);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

function isValidKey(key?: string): boolean {
  if (!key) return false;
  const trimmed = key.trim();
  const lower = trimmed.toLowerCase();
  if (
    trimmed === '' ||
    lower === 'null' ||
    lower === 'undefined' ||
    lower === 'placeholder' ||
    lower === 'your-supabase-anon-public-key' ||
    lower === 'your-supabase-anon-key' ||
    lower.startsWith('your-')
  ) {
    return false;
  }
  return true;
}

const envUrl = (
  (import.meta.env.VITE_SUPABASE_URL as string | undefined) ||
  (import.meta.env.NEXT_PUBLIC_SUPABASE_URL as string | undefined) ||
  ((globalThis as any)?.process?.env?.NEXT_PUBLIC_SUPABASE_URL as string | undefined) ||
  ''
).trim();

const envKey = (
  (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined) ||
  (import.meta.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY as string | undefined) ||
  (import.meta.env.NEXT_PUBLIC_SUPABASE_ANON_KEY as string | undefined) ||
  ((globalThis as any)?.process?.env?.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY as string | undefined) ||
  ''
).trim();

let activeUrl: string = isValidHttpUrl(envUrl) ? envUrl : '';
let activeKey: string = isValidKey(envKey) ? envKey : '';

let browserClient: SupabaseClient | null =
  activeUrl && activeKey
    ? createBrowserClient(activeUrl, activeKey, {
        auth: {
          persistSession: true,
          autoRefreshToken: true,
          detectSessionInUrl: true,
        },
      })
    : null;

/**
 * Returns true if both Supabase URL and Publishable/Anon Key are valid and configured.
 */
export const isSupabaseConfigured = (): boolean => {
  return Boolean(activeUrl && activeKey && isValidHttpUrl(activeUrl) && isValidKey(activeKey));
};

/**
 * Initializes or updates the browser Supabase client with runtime credentials (e.g. from backend /auth/config).
 * Idempotent when called repeatedly with identical valid credentials.
 */
export const initSupabaseClient = (url?: string | null, key?: string | null): SupabaseClient | null => {
  const trimmedUrl = url?.trim() || '';
  const trimmedKey = key?.trim() || '';

  if (isValidHttpUrl(trimmedUrl) && isValidKey(trimmedKey)) {
    if (browserClient && activeUrl === trimmedUrl && activeKey === trimmedKey) {
      supabase = browserClient;
      return browserClient;
    }
    activeUrl = trimmedUrl;
    activeKey = trimmedKey;
    browserClient = createBrowserClient(activeUrl, activeKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    });
    supabase = browserClient;
    return browserClient;
  }
  if ((trimmedUrl || trimmedKey) && !browserClient) {
    console.warn('INDUSTRIA AI Auth: Ignoring invalid Supabase client configuration.');
  }
  return browserClient;
};

/**
 * Canonical singleton Supabase browser client instance.
 * null if Supabase credentials are not configured.
 */
export let supabase: SupabaseClient | null = browserClient;

/**
 * Getter for current Supabase client instance.
 */
export const getSupabaseClient = (): SupabaseClient | null => {
  return browserClient;
};

/**
 * Resets the singleton Supabase client for automated testing.
 */
export const resetSupabaseClientForTesting = (url = '', key = ''): void => {
  const trimmedUrl = url.trim();
  const trimmedKey = key.trim();
  if (isValidHttpUrl(trimmedUrl) && isValidKey(trimmedKey)) {
    activeUrl = trimmedUrl;
    activeKey = trimmedKey;
    browserClient = createBrowserClient(activeUrl, activeKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    });
  } else {
    activeUrl = '';
    activeKey = '';
    browserClient = null;
  }
  supabase = browserClient;
};

/**
 * Returns the singleton browser client or throws if configuration is missing.
 */
export const createClient = (): SupabaseClient => {
  if (!browserClient) {
    if (activeUrl && activeKey) {
      browserClient = createBrowserClient(activeUrl, activeKey, {
        auth: {
          persistSession: true,
          autoRefreshToken: true,
          detectSessionInUrl: true,
        },
      });
      supabase = browserClient;
    } else {
      throw new Error(
        'Supabase client cannot be created: VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY are missing or invalid.'
      );
    }
  }
  return browserClient;
};
