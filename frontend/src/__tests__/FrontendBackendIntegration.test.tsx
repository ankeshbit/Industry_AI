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
import { api, resolveApiBaseUrl, resetAuthConfigCache } from '../api';
import { DashboardView } from '../components/DashboardView';
import { DatasetsView } from '../components/DatasetsView';
import { PipelineView } from '../components/PipelineView';
import { ReportsView } from '../components/ReportsView';
import { AnalysisView } from '../components/AnalysisView';
import { DatasetUploadWizard } from '../components/DatasetUploadWizard';
import { SettingsView } from '../components/SettingsView';
import { resetSupabaseClientForTesting } from '../utils/supabase/client';

function jsonResponse(body: any, status = 200, statusText = '') {
  return new Response(JSON.stringify(body), {
    status,
    statusText,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Frontend-Backend API integration, timeouts, error surfacing, and session expiration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetAuthConfigCache();
    resetSupabaseClientForTesting();
    localStorage.clear();
    sessionStorage.clear();
    window.history.replaceState({}, '', '/');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('normalizes VITE_API_BASE_URL and preserves default /api/v1 proxy path', () => {
    expect(resolveApiBaseUrl(undefined)).toBe('/api/v1');
    expect(resolveApiBaseUrl('')).toBe('/api/v1');
    expect(resolveApiBaseUrl('   ')).toBe('/api/v1');
    expect(resolveApiBaseUrl('http://127.0.0.1:8000/api/v1/')).toBe('http://127.0.0.1:8000/api/v1');
    expect(resolveApiBaseUrl('http://localhost:8000/api/v1///')).toBe('http://localhost:8000/api/v1');
  });

  it('attaches Authorization header and extracts FastAPI detail, validation arrays, and network failures', async () => {
    localStorage.setItem('access_token', 'jwt-abc-123');

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = init?.headers as Record<string, string>;
      expect(headers.Authorization).toBe('Bearer jwt-abc-123');

      if (url.endsWith('/machines/missing')) {
        return jsonResponse({ detail: 'Machine not found.' }, 404, 'Not Found');
      }
      if (url.endsWith('/machines')) {
        return jsonResponse({ detail: [{ msg: 'Field asset_tag is required' }] }, 422, 'Unprocessable Entity');
      }
      if (url.endsWith('/analyses/res-1/export?format=csv')) {
        return jsonResponse({ error: { code: 'FORBIDDEN', message: 'Export not permitted.' } }, 403, 'Forbidden');
      }
      throw new TypeError('Failed to fetch');
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(api.machines.get('missing')).rejects.toMatchObject({
      message: 'Machine not found.',
      status: 404,
    });

    await expect(
      api.machines.create({ asset_tag: '', name: 'Lathe', category_code: 'GENERAL_MACHINE_TOOL' })
    ).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      message: 'Field asset_tag is required',
      status: 422,
    });

    await expect(api.analyses.exportPredictions('res-1', 'csv')).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: 'Export not permitted.',
      status: 403,
    });

    await expect(api.models.list()).rejects.toMatchObject({
      code: 'NETWORK_ERROR',
    });
  });

  it('aborts hung requests via timeout and surfaces REQUEST_TIMEOUT without stalling UI', async () => {
    vi.useFakeTimers();

    const fetchMock = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const abortErr = new Error('The operation was aborted.');
          abortErr.name = 'AbortError';
          reject(abortErr);
        });
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const pending = api.models.list().catch((err) => err);
    await vi.advanceTimersByTimeAsync(31000);
    const err = await pending;
    expect(err).toMatchObject({
      code: 'REQUEST_TIMEOUT',
      message: expect.stringMatching(/timed out/i),
    });
  });

  it('returns user to sign-in with notice when mid-session token refresh fails on 401', async () => {
    localStorage.setItem('access_token', 'valid-initial-jwt');
    localStorage.setItem('refresh_token', 'refresh-token-1');

    let machinesAttempt = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/auth/config')) {
        return jsonResponse({ auth_provider: 'local', multi_org_enabled: false });
      }
      if (url.endsWith('/users/me')) {
        return jsonResponse({
          id: 'u-1',
          email: 'eng@plant.com',
          full_name: 'Elena Engineer',
          role: 'ENGINEER',
          organisation: { id: 'org-1', name: 'Plant Org', slug: 'plant-org' },
        });
      }
      if (url.endsWith('/machines')) {
        machinesAttempt += 1;
        // Simulate token revoked mid-session once user enters dashboard
        return jsonResponse({ error: { code: 'TOKEN_REVOKED', message: 'Expired' } }, 401);
      }
      if (url.endsWith('/auth/refresh')) {
        return jsonResponse({ error: { code: 'INVALID_REFRESH', message: 'Revoked' } }, 401);
      }
      return jsonResponse([]);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<App />);

    // First settles into workspace, then DashboardView triggers /machines -> 401 + failed /auth/refresh
    await screen.findByText(
      /Your session expired or was revoked\. Please sign in again\./i,
      {},
      { timeout: 4000 }
    );
    expect(machinesAttempt).toBeGreaterThanOrEqual(1);
    expect(screen.getByRole('button', { name: /Sign In to Workspace/i })).toBeInTheDocument();
    expect(localStorage.getItem('access_token')).toBeNull();
    expect(localStorage.getItem('refresh_token')).toBeNull();
  });

  it('surfaces backend failures in DashboardView, DatasetsView, ReportsView, PipelineView, and AnalysisView instead of faking empty states', async () => {
    const user = userEvent.setup();
    let recoverDashboard = false;

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/machines')) {
        if (recoverDashboard) {
          return jsonResponse([]);
        }
        return jsonResponse({ error: { message: 'Database connection unavailable.' } }, 503);
      }
      if (url.endsWith('/jobs')) {
        return jsonResponse({ error: { message: 'Queue query failed.' } }, 500);
      }
      if (url.endsWith('/models')) {
        return jsonResponse({ error: { message: 'Model registry offline.' } }, 500);
      }
      return jsonResponse([]);
    });
    vi.stubGlobal('fetch', fetchMock);

    // 1. DashboardView displays error and Retry recovers cleanly
    const dash = render(
      <DashboardView
        onNavigate={vi.fn()}
        onOpenUpload={vi.fn()}
        onOpenMachineModal={vi.fn()}
        onSelectAnalysis={vi.fn()}
      />
    );
    const dashAlert = await dash.findByRole('alert');
    expect(dashAlert).toHaveTextContent('Database connection unavailable.');

    recoverDashboard = true;
    await user.click(dash.getByRole('button', { name: 'Retry' }));
    await waitFor(() => {
      expect(dash.queryByRole('alert')).not.toBeInTheDocument();
    });
    dash.unmount();

    recoverDashboard = false;

    // 2. DatasetsView displays error alert instead of silent empty table
    const dsView = render(<DatasetsView onStartUpload={vi.fn()} />);
    expect(await dsView.findByRole('alert')).toHaveTextContent('Database connection unavailable.');
    dsView.unmount();

    // 3. ReportsView displays error alert
    const repView = render(<ReportsView />);
    expect(await repView.findByRole('alert')).toHaveTextContent('Database connection unavailable.');
    repView.unmount();

    // 4. PipelineView displays error alert for failed /jobs and /models
    const pipeView = render(<PipelineView onNavigateToPredictions={vi.fn()} />);
    const pipeAlert = await pipeView.findByRole('alert');
    expect(pipeAlert).toHaveTextContent('Queue query failed.');
    expect(pipeAlert).toHaveTextContent('Model registry offline.');
    pipeView.unmount();

    // 5. AnalysisView displays error alert and does NOT lie with "No Datasets Available"
    const anaView = render(<AnalysisView onOpenUpload={vi.fn()} />);
    expect(await anaView.findByRole('alert')).toHaveTextContent('Database connection unavailable.');
    expect(anaView.queryByText(/No Datasets Available/i)).not.toBeInTheDocument();
    anaView.unmount();
  });

  it('DatasetUploadWizard rolls back newly created dataset on failed CSV upload and uses updated name on retry', async () => {
    const user = userEvent.setup();
    const calls: Array<{ method: string; url: string; body?: any }> = [];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method || 'GET').toUpperCase();
      calls.push({ method, url, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });

      if (url.endsWith('/machines/m-1/datasets') && method === 'POST') {
        const parsed = JSON.parse(String(init?.body));
        const dsId = parsed.name === 'Retry Batch' ? 'ds-retry' : 'ds-orphan';
        return jsonResponse({ id: dsId, name: parsed.name }, 201);
      }
      if (url.endsWith('/datasets/ds-orphan/versions/upload') && method === 'POST') {
        return jsonResponse({ error: { message: 'Dataset contains no rows or columns.' } }, 422);
      }
      if (url.endsWith('/datasets/ds-orphan') && method === 'DELETE') {
        return jsonResponse({ status: 'deleted', id: 'ds-orphan' }, 200);
      }
      if (url.endsWith('/datasets/ds-retry/versions/upload') && method === 'POST') {
        return jsonResponse({ dataset_version_id: 'dv-1', quality_score: 100 }, 201);
      }
      if (url.endsWith('/dataset-versions/dv-1')) {
        return jsonResponse({ columns: [{ name: 'Air temperature [K]' }] });
      }
      if (url.includes('/mappings/ai4i_failure_with_type/suggestions')) {
        return jsonResponse({ suggestions: {} });
      }
      return jsonResponse({});
    });
    vi.stubGlobal('fetch', fetchMock);

    const { container } = render(
      <DatasetUploadWizard machineId="m-1" onComplete={vi.fn()} onCancel={vi.fn()} />
    );

    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    const badFile = new File(['col1\n'], 'bad.csv', { type: 'text/csv' });
    await user.upload(fileInput, badFile);
    await user.click(screen.getByRole('button', { name: /Ingest & Scan Schema/i }));

    expect(await screen.findByText('Dataset contains no rows or columns.')).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'DELETE' && c.url.endsWith('/datasets/ds-orphan'))).toBe(true);

    // Retry with updated batch name and valid CSV — should create ds-retry (not reuse ds-orphan)
    const nameInput = screen.getByPlaceholderText(/Milling Line/i);
    await user.clear(nameInput);
    await user.type(nameInput, 'Retry Batch');
    const goodFile = new File(['Air temperature [K]\n298.1\n'], 'good.csv', { type: 'text/csv' });
    await user.upload(fileInput, goodFile);
    await user.click(screen.getByRole('button', { name: /Ingest & Scan Schema/i }));

    expect(await screen.findByText('Map Sensor Columns')).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/datasets/ds-retry/versions/upload'))).toBe(true);
  });

  it('logout clears tokens immediately and awaits /auth/logout before returning to Sign In', async () => {
    const user = userEvent.setup();
    localStorage.setItem('access_token', 'active-jwt');
    localStorage.setItem('refresh_token', 'rf-logout-test');

    let resolveLogout!: () => void;
    const logoutPromise = new Promise<void>((resolve) => {
      resolveLogout = resolve;
    });
    let sawKeepalive = false;

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/auth/config')) {
        return jsonResponse({ auth_provider: 'local', multi_org_enabled: false });
      }
      if (url.endsWith('/users/me')) {
        return jsonResponse({
          id: 'u-1',
          email: 'eng@plant.com',
          full_name: 'Elena Engineer',
          role: 'ENGINEER',
          organisation: { id: 'org-1', name: 'Plant Org', slug: 'plant-org' },
        });
      }
      if (url.endsWith('/auth/logout')) {
        sawKeepalive = init?.keepalive === true;
        await logoutPromise;
        return jsonResponse({ message: 'Logged out successfully.' });
      }
      return jsonResponse([]);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<App />);
    const signOutBtn = await screen.findByTitle('Sign Out');
    await user.click(signOutBtn);

    // Tokens cleared immediately while /auth/logout is still in-flight, and Sign In waits until revocation completes
    await waitFor(() => {
      expect(localStorage.getItem('access_token')).toBeNull();
      expect(localStorage.getItem('refresh_token')).toBeNull();
      expect(fetchMock.mock.calls.some(([u]) => String(u).endsWith('/auth/logout'))).toBe(true);
    });
    expect(screen.queryByRole('button', { name: /Sign In to Workspace/i })).not.toBeInTheDocument();

    resolveLogout();
    expect(await screen.findByRole('button', { name: /Sign In to Workspace/i })).toBeInTheDocument();
    expect(sawKeepalive).toBe(true);
  });

  it('SettingsView preserves user organisation edits while initial loadData resolves and syncs Sidebar immediately', async () => {
    const user = userEvent.setup();
    let resolveOrgFetch!: (res: Response) => void;
    const orgFetchPromise = new Promise<Response>((resolve) => {
      resolveOrgFetch = resolve;
    });

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method || 'GET').toUpperCase();
      if (url.endsWith('/machines') || url.endsWith('/machine-categories') || url.endsWith('/users')) {
        return jsonResponse([]);
      }
      if (url.endsWith('/organisation') && method === 'GET') {
        return orgFetchPromise;
      }
      if (url.endsWith('/organisation') && method === 'PATCH') {
        const body = JSON.parse(String(init?.body));
        return jsonResponse({
          message: 'Organisation settings updated successfully.',
          organisation: { id: 'org-1', name: body.name, slug: 'plant-org', status: 'ACTIVE', timezone: body.timezone, settings: {} },
        });
      }
      return jsonResponse({});
    });
    vi.stubGlobal('fetch', fetchMock);

    const onOrganisationUpdated = vi.fn();
    render(
      <SettingsView
        currentUser={{
          id: 'u-1',
          email: 'admin@plant.com',
          full_name: 'Admin User',
          role: 'ORG_ADMIN',
          organisation: { id: 'org-1', name: 'Initial Org', slug: 'plant-org' },
        }}
        onOrganisationUpdated={onOrganisationUpdated}
      />
    );

    await user.click(screen.getByRole('button', { name: /Tenant & Users/i }));
    const orgInput = screen.getByDisplayValue('Initial Org');
    await user.clear(orgInput);
    await user.type(orgInput, 'Edited Before Fetch Resolved');

    // Now late initial GET /organisation finishes; must NOT clobber dirty user input
    resolveOrgFetch(jsonResponse({ id: 'org-1', name: 'Initial Org', slug: 'plant-org', timezone: 'UTC' }));
    await waitFor(() => expect(screen.getByDisplayValue('Edited Before Fetch Resolved')).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: 'Save Organisation Settings' }));
    expect(await screen.findByText('Organisation settings saved.')).toBeInTheDocument();
    expect(onOrganisationUpdated).toHaveBeenCalledWith({
      id: 'org-1',
      name: 'Edited Before Fetch Resolved',
      slug: 'plant-org',
    });
  });
});
