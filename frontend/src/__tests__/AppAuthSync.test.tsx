import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';

const { createBrowserClientMock } = vi.hoisted(() => ({
  createBrowserClientMock: vi.fn(),
}));

vi.mock('@supabase/ssr', () => ({
  createBrowserClient: createBrowserClientMock,
}));

import { App } from '../App';
import { resetAuthConfigCache } from '../api';
import {
  isSupabaseConfigured,
  initSupabaseClient,
  getSupabaseClient,
  resetSupabaseClientForTesting,
} from '../utils/supabase/client';

type AuthCallback = (event: string, session: any) => void | Promise<void>;

interface MockSupabaseControls {
  emit: (event: string, session: any) => Promise<void>;
  trigger: (event: string, session: any) => void;
  onAuthStateChange: ReturnType<typeof vi.fn>;
  getSession: ReturnType<typeof vi.fn>;
  unsubscribe: ReturnType<typeof vi.fn>;
  refreshSession: ReturnType<typeof vi.fn>;
  signOut: ReturnType<typeof vi.fn>;
}

const mockUser = {
  id: 'user-1',
  email: 'engineer@plant.com',
  full_name: 'Plant Engineer',
  role: 'ORG_ADMIN',
  organisation: {
    id: 'org-1',
    name: 'Acme Machining',
    slug: 'acme-machining',
  },
};

function createSupabaseMock(initialSession: any = null, emitInitialSynchronously = false) {
  let registeredCallback: AuthCallback | null = null;
  const unsubscribe = vi.fn();

  const onAuthStateChange = vi.fn((cb: AuthCallback) => {
    registeredCallback = cb;
    if (emitInitialSynchronously) {
      void cb('INITIAL_SESSION', initialSession);
    }
    return {
      data: {
        subscription: { unsubscribe },
      },
    };
  });

  const getSession = vi.fn(async () => ({
    data: { session: initialSession },
    error: null,
  }));

  const refreshSession = vi.fn(async () => ({
    data: { session: initialSession },
    error: null,
  }));

  const signOut = vi.fn(async () => ({ error: null }));

  const controls: MockSupabaseControls = {
    emit: async (event: string, session: any) => {
      await act(async () => {
        if (registeredCallback) {
          await registeredCallback(event, session);
        }
      });
    },
    trigger: (event: string, session: any) => {
      if (registeredCallback) {
        void registeredCallback(event, session);
      }
    },
    onAuthStateChange,
    getSession,
    unsubscribe,
    refreshSession,
    signOut,
  };

  const client = {
    auth: {
      onAuthStateChange,
      getSession,
      refreshSession,
      signOut,
      signInWithPassword: vi.fn(),
      signUp: vi.fn(),
      resetPasswordForEmail: vi.fn(),
      updateUser: vi.fn(),
    },
  };

  return { client, controls };
}

function jsonResponse(body: any, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('App Supabase initialization and authentication synchronization', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetAuthConfigCache();
    resetSupabaseClientForTesting();
    localStorage.clear();
    sessionStorage.clear();
    window.history.replaceState({}, '', '/');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('registers listener once when Supabase is configured at startup and cleans up on unmount', async () => {
    const session = { access_token: 'sb-tok-startup', refresh_token: 'sb-ref-startup' };
    const { client, controls } = createSupabaseMock(session, true);
    createBrowserClientMock.mockReturnValue(client);

    // Pre-configure client before App mounts (simulating startup env configuration)
    resetSupabaseClientForTesting('https://startup-proj.supabase.co', 'startup-anon-key-123');
    expect(createBrowserClientMock).toHaveBeenCalledTimes(1);

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/auth/config')) {
        return jsonResponse({
          auth_provider: 'supabase',
          supabase_url: 'https://startup-proj.supabase.co',
          supabase_anon_key: 'startup-anon-key-123',
          multi_org_enabled: false,
        });
      }
      if (url.endsWith('/users/me')) {
        return jsonResponse(mockUser);
      }
      return jsonResponse([]);
    });
    vi.stubGlobal('fetch', fetchMock);

    const { unmount } = render(<App />);

    await screen.findByText(/Plant Engineer/i);

    expect(createBrowserClientMock).toHaveBeenCalledTimes(1);
    expect(controls.onAuthStateChange).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('access_token')).toBe('sb-tok-startup');
    expect(localStorage.getItem('refresh_token')).toBe('sb-ref-startup');

    const usersMeCalls = fetchMock.mock.calls.filter(([u]) => String(u).endsWith('/users/me'));
    expect(usersMeCalls).toHaveLength(1);

    unmount();
    expect(controls.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('initializes Supabase from backend config BEFORE registering listener once', async () => {
    const { client, controls } = createSupabaseMock(null, false);
    createBrowserClientMock.mockReturnValue(client);

    // Initially unconfigured before backend /auth/config completes
    expect(isSupabaseConfigured()).toBe(false);
    expect(getSupabaseClient()).toBeNull();

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/auth/config')) {
        return jsonResponse({
          auth_provider: 'supabase',
          supabase_url: 'https://backend-config.supabase.co',
          supabase_anon_key: 'backend-anon-key-456',
          multi_org_enabled: false,
        });
      }
      if (url.endsWith('/users/me')) {
        return jsonResponse(mockUser);
      }
      return jsonResponse([]);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<App />);

    await screen.findByRole('button', { name: /Sign In to Workspace/i });

    expect(isSupabaseConfigured()).toBe(true);
    expect(createBrowserClientMock).toHaveBeenCalledTimes(1);
    expect(createBrowserClientMock).toHaveBeenCalledWith(
      'https://backend-config.supabase.co',
      'backend-anon-key-456',
      expect.any(Object)
    );
    expect(controls.onAuthStateChange).toHaveBeenCalledTimes(1);

    // Calling initSupabaseClient again with identical credentials stays idempotent (no duplicate client)
    initSupabaseClient('https://backend-config.supabase.co', 'backend-anon-key-456');
    expect(createBrowserClientMock).toHaveBeenCalledTimes(1);

    // Dynamically-registered listener must receive subsequent auth events (e.g., PASSWORD_RECOVERY)
    await controls.emit('PASSWORD_RECOVERY', null);
    expect(await screen.findByText(/Set new password/i)).toBeInTheDocument();
  });

  it('handles SIGNED_IN, TOKEN_REFRESHED, and SIGNED_OUT events and keeps backend token synchronized', async () => {
    const { client, controls } = createSupabaseMock(null, true);
    createBrowserClientMock.mockReturnValue(client);

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/auth/config')) {
        return jsonResponse({
          auth_provider: 'supabase',
          supabase_url: 'https://events-test.supabase.co',
          supabase_anon_key: 'events-anon-key',
          multi_org_enabled: false,
        });
      }
      if (url.endsWith('/users/me')) {
        return jsonResponse(mockUser);
      }
      return jsonResponse([]);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<App />);

    await screen.findByRole('button', { name: /Sign In to Workspace/i });

    // 1. SIGNED_IN -> updates storage and loads user from backend
    await controls.emit('SIGNED_IN', {
      access_token: 'tok-signed-in',
      refresh_token: 'ref-signed-in',
    });

    await screen.findByText(/Plant Engineer/i);
    expect(localStorage.getItem('access_token')).toBe('tok-signed-in');
    expect(localStorage.getItem('refresh_token')).toBe('ref-signed-in');

    // 2. TOKEN_REFRESHED -> updates backend token in storage without logging out or redundant /users/me calls
    const meCountBeforeRefresh = fetchMock.mock.calls.filter(([u]) => String(u).endsWith('/users/me')).length;
    await controls.emit('TOKEN_REFRESHED', {
      access_token: 'tok-refreshed-2',
      refresh_token: 'ref-refreshed-2',
    });
    expect(localStorage.getItem('access_token')).toBe('tok-refreshed-2');
    expect(localStorage.getItem('refresh_token')).toBe('ref-refreshed-2');
    expect(screen.getByText(/Plant Engineer/i)).toBeInTheDocument();
    const meCountAfterRefresh = fetchMock.mock.calls.filter(([u]) => String(u).endsWith('/users/me')).length;
    expect(meCountAfterRefresh).toBe(meCountBeforeRefresh);

    // 3. SIGNED_OUT -> clears tokens and returns to sign-in view
    await controls.emit('SIGNED_OUT', null);
    await screen.findByRole('button', { name: /Sign In to Workspace/i });
    expect(localStorage.getItem('access_token')).toBeNull();
    expect(localStorage.getItem('refresh_token')).toBeNull();
  });

  it('prevents duplicate /users/me calls and prevents stale async responses from overwriting SIGNED_OUT', async () => {
    const session = { access_token: 'tok-race', refresh_token: 'ref-race' };
    // Listener does NOT fire INITIAL_SESSION synchronously; we trigger it while getSession() is also active
    const { client, controls } = createSupabaseMock(session, false);
    createBrowserClientMock.mockReturnValue(client);

    let resolveSlowMe!: (res: Response) => void;
    let meCalls = 0;

    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/auth/config')) {
        return Promise.resolve(
          jsonResponse({
            auth_provider: 'supabase',
            supabase_url: 'https://race-test.supabase.co',
            supabase_anon_key: 'race-anon-key',
            multi_org_enabled: false,
          })
        );
      }
      if (url.endsWith('/users/me')) {
        meCalls += 1;
        return new Promise<Response>((resolve) => {
          resolveSlowMe = resolve;
        });
      }
      return Promise.resolve(jsonResponse([]));
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<App />);

    // Wait for listener registration and first in-flight /users/me from getSession
    await waitFor(() => {
      expect(controls.onAuthStateChange).toHaveBeenCalledTimes(1);
      expect(meCalls).toBe(1);
    });

    // Simultaneously emit INITIAL_SESSION and SIGNED_IN with the same token while /users/me is in-flight
    // (use trigger without awaiting, because handlers intentionally await the in-flight /users/me promise)
    await act(async () => {
      controls.trigger('INITIAL_SESSION', session);
      controls.trigger('SIGNED_IN', session);
      await Promise.resolve();
    });

    // Deduplication: still only 1 /users/me request sent!
    expect(meCalls).toBe(1);

    // Now SIGNED_OUT occurs BEFORE the slow /users/me request resolves
    await controls.emit('SIGNED_OUT', null);
    await screen.findByRole('button', { name: /Sign In to Workspace/i });

    // Resolve the stale in-flight /users/me response
    await act(async () => {
      resolveSlowMe(jsonResponse(mockUser));
      await Promise.resolve();
      await Promise.resolve();
    });

    // Stale response MUST NOT overwrite the newer SIGNED_OUT state
    expect(screen.getByRole('button', { name: /Sign In to Workspace/i })).toBeInTheDocument();
    expect(screen.queryByText(/Plant Engineer/i)).not.toBeInTheDocument();
    expect(localStorage.getItem('access_token')).toBeNull();
  });

  it('falls back gracefully to native local authentication when Supabase config is missing or invalid', async () => {
    // Attempt invalid startup initialization
    initSupabaseClient('not-a-valid-url', 'your-supabase-anon-key');
    expect(isSupabaseConfigured()).toBe(false);

    // Existing native local access token in storage
    localStorage.setItem('access_token', 'local-jwt-token');

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/auth/config')) {
        return jsonResponse({
          auth_provider: 'supabase',
          supabase_url: 'invalid-url',
          supabase_anon_key: 'your-supabase-anon-key',
          multi_org_enabled: false,
        });
      }
      if (url.endsWith('/users/me')) {
        return jsonResponse(mockUser);
      }
      return jsonResponse([]);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<App />);

    await screen.findByText(/Plant Engineer/i);

    expect(isSupabaseConfigured()).toBe(false);
    expect(getSupabaseClient()).toBeNull();
    expect(createBrowserClientMock).not.toHaveBeenCalled();
  });

  it('does not register duplicate listeners under React StrictMode remounts', async () => {
    const { client, controls } = createSupabaseMock(null, false);
    createBrowserClientMock.mockReturnValue(client);

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/auth/config')) {
        return jsonResponse({
          auth_provider: 'supabase',
          supabase_url: 'https://strict-mode.supabase.co',
          supabase_anon_key: 'strict-mode-key',
          multi_org_enabled: false,
        });
      }
      return jsonResponse([]);
    });
    vi.stubGlobal('fetch', fetchMock);

    const { unmount } = render(
      <React.StrictMode>
        <App />
      </React.StrictMode>
    );

    await screen.findByRole('button', { name: /Sign In to Workspace/i });

    const registeredCount = controls.onAuthStateChange.mock.calls.length;
    const unsubscribedDuringMount = controls.unsubscribe.mock.calls.length;
    expect(registeredCount - unsubscribedDuringMount).toBe(1);

    unmount();
    expect(controls.unsubscribe).toHaveBeenCalledTimes(registeredCount);
  });
});
