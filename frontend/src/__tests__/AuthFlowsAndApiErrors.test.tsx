import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const { createBrowserClientMock } = vi.hoisted(() => ({
  createBrowserClientMock: vi.fn(),
}));

vi.mock('@supabase/ssr', () => ({
  createBrowserClient: createBrowserClientMock,
}));

import { App } from '../App';
import { AnalysisView } from '../components/AnalysisView';
import { api, resetAuthConfigCache } from '../api';
import { resetSupabaseClientForTesting } from '../utils/supabase/client';

const testUser = {
  id: 'usr-local-1',
  email: 'operator@plant.com',
  full_name: 'Plant Operator',
  role: 'ORG_ADMIN',
  organisation: {
    id: 'org-1',
    name: 'Precision Mill Works',
    slug: 'precision-mill-works',
  },
};

function jsonResponse(body: any, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Login/logout transitions, API error handling, and loading/empty states', () => {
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

  it('shows initialization loading state while fetching auth config, then renders sign-in', async () => {
    let resolveConfig!: (res: Response) => void;
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      if (String(input).endsWith('/auth/config')) {
        return new Promise<Response>((resolve) => {
          resolveConfig = resolve;
        });
      }
      return Promise.resolve(jsonResponse([]));
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<App />);

    expect(screen.getByText(/Initializing INDUSTRIA AI workspace/i)).toBeInTheDocument();

    resolveConfig(
      jsonResponse({
        auth_provider: 'local',
        multi_org_enabled: false,
      })
    );

    await screen.findByRole('button', { name: /Sign In to Workspace/i });
    expect(screen.queryByText(/Initializing INDUSTRIA AI workspace/i)).not.toBeInTheDocument();
  });

  it('handles failed login error cleanly and completes full login -> workspace -> logout transition', async () => {
    const user = userEvent.setup();
    let loginAttempt = 0;
    let logoutCalled = false;

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/auth/config')) {
        return jsonResponse({ auth_provider: 'local', multi_org_enabled: false });
      }
      if (url.endsWith('/auth/login')) {
        loginAttempt += 1;
        if (loginAttempt === 1) {
          return jsonResponse(
            { error: { code: 'UNAUTHENTICATED', message: 'Invalid email or password.' } },
            401
          );
        }
        return jsonResponse({
          access_token: 'local-access-123',
          refresh_token: 'rf-id:raw-secret',
          expires_in: 900,
          user: testUser,
        });
      }
      if (url.endsWith('/auth/logout')) {
        logoutCalled = true;
        expect(init?.method).toBe('POST');
        return jsonResponse({ message: 'Logged out successfully.' });
      }
      return jsonResponse([]);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<App />);

    const emailInput = await screen.findByPlaceholderText('operator@plant.com');
    const passwordInput = screen.getByPlaceholderText('••••••••••••');
    const submitBtn = screen.getByRole('button', { name: /Sign In to Workspace/i });

    // 1. Failed login shows backend error without authenticating
    await user.type(emailInput, 'operator@plant.com');
    await user.type(passwordInput, 'WrongPassword123!');
    await user.click(submitBtn);

    expect(await screen.findByText('Invalid email or password.')).toBeInTheDocument();
    expect(localStorage.getItem('access_token')).toBeNull();

    // 2. Successful login transitions to authenticated workspace
    await user.clear(passwordInput);
    await user.type(passwordInput, 'CorrectPassword123!');
    await user.click(submitBtn);

    await screen.findByText('Plant Operator');
    expect(localStorage.getItem('access_token')).toBe('local-access-123');
    expect(localStorage.getItem('refresh_token')).toBe('rf-id:raw-secret');

    // 3. Clicking Sign Out clears tokens, calls /auth/logout, and returns to Sign In
    const signOutBtn = screen.getByTitle('Sign Out');
    await user.click(signOutBtn);

    await screen.findByRole('button', { name: /Sign In to Workspace/i });
    expect(logoutCalled).toBe(true);
    expect(localStorage.getItem('access_token')).toBeNull();
    expect(localStorage.getItem('refresh_token')).toBeNull();
  });

  it('refreshes expired access token on 401 and propagates structured and non-JSON API errors', async () => {
    localStorage.setItem('access_token', 'expired-jwt');
    localStorage.setItem('refresh_token', 'rf-1:secret');

    let meCalls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/auth/config')) {
        return jsonResponse({ auth_provider: 'local', multi_org_enabled: false });
      }
      if (url.endsWith('/users/me')) {
        meCalls += 1;
        const authHeader = (init?.headers as Record<string, string>)?.Authorization;
        if (authHeader === 'Bearer expired-jwt') {
          return jsonResponse({ error: { code: 'TOKEN_EXPIRED', message: 'Expired' } }, 401);
        }
        return jsonResponse(testUser);
      }
      if (url.endsWith('/auth/refresh')) {
        return jsonResponse({
          access_token: 'fresh-jwt',
          refresh_token: 'rf-2:new-secret',
        });
      }
      if (url.endsWith('/machines')) {
        return jsonResponse(
          { error: { code: 'FORBIDDEN', message: 'Insufficient role permissions.' } },
          403
        );
      }
      if (url.endsWith('/models')) {
        return new Response('Bad Gateway', { status: 502, statusText: 'Bad Gateway' });
      }
      return jsonResponse({});
    });
    vi.stubGlobal('fetch', fetchMock);

    // 1. 401 triggers refresh and transparently retries /users/me
    const profile = await api.auth.getMe();
    expect(profile.email).toBe('operator@plant.com');
    expect(meCalls).toBe(2);
    expect(localStorage.getItem('access_token')).toBe('fresh-jwt');
    expect(localStorage.getItem('refresh_token')).toBe('rf-2:new-secret');

    // 2. Structured JSON API error surfaces code + message
    await expect(api.machines.list()).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: 'Insufficient role permissions.',
    });

    // 3. Non-JSON 502 error falls back cleanly to statusText/status
    await expect(api.models.list()).rejects.toMatchObject({
      message: 'Bad Gateway',
      status: 502,
    });
  });

  it('clears tokens when refresh fails on 401 and surfaces TOKEN_REVOKED notice in App', async () => {
    localStorage.setItem('access_token', 'revoked-jwt');

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/auth/config')) {
        return jsonResponse({ auth_provider: 'local', multi_org_enabled: false });
      }
      if (url.endsWith('/users/me')) {
        return jsonResponse(
          { error: { code: 'TOKEN_REVOKED', message: 'Session has been invalidated.' } },
          401
        );
      }
      return jsonResponse({});
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<App />);

    await screen.findByText(/Your session has been invalidated for security\. Please sign in again\./i);
    expect(screen.getByRole('button', { name: /Sign In to Workspace/i })).toBeInTheDocument();
    expect(localStorage.getItem('access_token')).toBeNull();
  });

  it('renders AnalysisView empty dataset state and handles compatibility check errors safely', async () => {
    const user = userEvent.setup();
    const onOpenUpload = vi.fn();

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/machines')) {
        return jsonResponse([]);
      }
      return jsonResponse([]);
    });
    vi.stubGlobal('fetch', fetchMock);

    const { unmount } = render(<AnalysisView onOpenUpload={onOpenUpload} />);

    // Empty state when no datasets exist
    await screen.findByText(/No Datasets Available/i);
    const uploadBtn = screen.getByRole('button', { name: /Upload Dataset Now/i });
    await user.click(uploadBtn);
    expect(onOpenUpload).toHaveBeenCalledTimes(1);
    unmount();

    // Error state when compatibility checks fail from backend
    const errFetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/machines')) {
        return jsonResponse([
          {
            id: 'm-1',
            asset_tag: 'CNC-01',
            name: 'CNC 01',
            category_code: 'GENERAL_MACHINE_TOOL',
            plant_id: 'p-1',
            created_at: '2026-01-01T00:00:00Z',
          },
        ]);
      }
      if (url.endsWith('/machines/m-1/datasets')) {
        return jsonResponse([
          {
            id: 'ds-1',
            machine_id: 'm-1',
            name: 'Broken Check Dataset',
            dataset_type: 'TABULAR_OPERATING_STATE',
            created_at: '2026-01-01T00:00:00Z',
            current_version_id: 'ver-1',
          },
        ]);
      }
      if (url.includes('/compatibility-checks')) {
        return jsonResponse(
          { error: { code: 'CHECK_FAILED', message: 'Dataset file missing from storage.' } },
          500
        );
      }
      return jsonResponse([]);
    });
    vi.stubGlobal('fetch', errFetchMock);

    render(<AnalysisView />);
    const continueBtn = await screen.findByRole('button', { name: /Continue to Analyze/i });
    await user.click(continueBtn);

    expect(await screen.findByText(/Compatibility Verification Failed/i)).toBeInTheDocument();
    expect(screen.getByText(/Dataset file missing from storage\./i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Start Analysis/i })).toBeDisabled();
  });
});
