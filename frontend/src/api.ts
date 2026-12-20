/**
 * API Client for INDUSTRIA AI Backend
 */

import { supabase, isSupabaseConfigured, initSupabaseClient, getSupabaseClient } from './utils/supabase/client';

// Normalize VITE_API_BASE_URL without trailing slash; default preserves Vite dev proxy & Nginx /api/ routing
export function resolveApiBaseUrl(rawUrl?: string): string {
  const trimmed = (rawUrl ?? '').trim().replace(/\/+$/, '');
  return trimmed || '/api/v1';
}

const BASE_URL: string = resolveApiBaseUrl(import.meta.env.VITE_API_BASE_URL as string | undefined);
const DEFAULT_REQUEST_TIMEOUT_MS = 30000;
const UPLOAD_TIMEOUT_MS = 120000;
const AUTH_TIMEOUT_MS = 10000;

export interface ApiErrorShape {
  code?: string;
  message: string;
  status?: number;
  details?: any;
}

async function extractApiError(res: Response): Promise<ApiErrorShape> {
  const fallbackMessage = res.statusText || `HTTP ${res.status}`;
  const body = await res.json().catch(() => null);
  if (body && typeof body === 'object') {
    if (body.error && typeof body.error === 'object') {
      return {
        ...body.error,
        message: body.error.message || fallbackMessage,
        status: res.status,
      };
    }
    if (typeof body.detail === 'string') {
      return { message: body.detail, status: res.status };
    }
    if (Array.isArray(body.detail) && body.detail.length > 0) {
      const firstMsg = body.detail[0]?.msg || JSON.stringify(body.detail[0]);
      return { code: 'VALIDATION_ERROR', message: firstMsg, status: res.status, details: body.detail };
    }
    if (body.detail && typeof body.detail === 'object' && body.detail.error) {
      return {
        ...body.detail.error,
        message: body.detail.error.message || fallbackMessage,
        status: res.status,
      };
    }
  }
  return { message: fallbackMessage, status: res.status };
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS
): Promise<Response> {
  const canAbort = typeof AbortController !== 'undefined';
  const controller = canAbort ? new AbortController() : null;
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  if (controller) {
    if (init.signal) {
      if (init.signal.aborted) {
        controller.abort();
      } else {
        init.signal.addEventListener('abort', () => controller.abort(), { once: true });
      }
    }
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
  }

  try {
    return await fetch(url, controller ? { ...init, signal: controller.signal } : init);
  } catch (err: any) {
    if (timedOut) {
      throw {
        code: 'REQUEST_TIMEOUT',
        message: 'Request timed out while waiting for the backend server.',
      };
    }
    if (err?.name === 'AbortError') {
      throw { code: 'REQUEST_ABORTED', message: 'Request was cancelled.' };
    }
    throw {
      code: 'NETWORK_ERROR',
      message: 'Unable to reach the backend server. Please verify the API service is running.',
    };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export interface User {
  id: string;
  email: string;
  full_name: string;
  role: string;
  organisation: {
    id: string;
    name: string;
    slug: string;
  };
}

export interface AuthModeConfig {
  auth_provider: 'supabase' | 'local';
  supabase_url?: string | null;
  supabase_anon_key?: string | null;
  multi_org_enabled: boolean;
}

export interface Job {
  id: string;
  job_type: string;
  status: 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'RETRY_WAIT' | 'CANCELLED';
  progress_percent: number;
  current_step: string;
  attempt?: number;
  error_code?: string;
  user_message?: string;
  analysis_result_id?: string | null;
  created_at: string;
  finished_at?: string;
}

export interface OrgUser {
  id: string;
  email: string;
  full_name: string;
  role: 'ORG_ADMIN' | 'ENGINEER' | 'ANALYST' | 'VIEWER' | string;
  is_active: boolean;
  created_at: string;
}

export interface OrganisationDetails {
  id: string;
  name: string;
  slug: string;
  status: string;
  timezone: string;
  settings: Record<string, any>;
  created_at?: string;
}

export interface ModelEvaluationItem {
  split: string;
  metric_name: string;
  metric_value: number;
  ci_low?: number;
  ci_high?: number;
  n_samples?: number;
}

export interface ModelInfo {
  id: string;
  registry_name: string;
  version: string;
  pipeline: string;
  configuration: string;
  algorithm: string;
  stage: string;
  training_domain: string;
  optimal_threshold?: number;
  cost_ratio?: number;
  reference_evaluations: ModelEvaluationItem[];
  customer_specific_validation: any;
  model_card_uri?: string;
}

export interface DatasetItem {
  id: string;
  machine_id: string;
  name: string;
  dataset_type: string;
  created_at: string;
  versions_count?: number;
  current_version_id?: string | null;
  latest_status?: string;
  latest_row_count?: number;
}

export interface Machine {
  id: string;
  asset_tag: string;
  name: string;
  category_code: string;
  plant_id: string;
  manufacturer?: string;
  model_number?: string;
  serial_number?: string;
  install_date?: string;
  archived_at?: string;
  created_at: string;
}

export interface CompatibilityCheck {
  id: string;
  dataset_version_id: string;
  machine_id: string;
  profile: {
    id: string;
    profile_id: string;
    version: string;
    pipeline: string;
    configuration: string;
  };
  compatibility: {
    status: 'COMPATIBLE' | 'COMPATIBLE_WITH_WARNINGS' | 'INCOMPATIBLE' | 'INSUFFICIENT_DATA' | 'UNSUPPORTED_FORMAT';
    reasons: Array<{
      code: string;
      severity: string;
      feature?: string;
      observed?: any;
      expected?: any;
      message: string;
      remedy?: string;
    }>;
  };
  applicability: {
    level: 'IN_REFERENCE_RANGE' | 'PARTLY_OUTSIDE_REFERENCE_RANGE' | 'MOSTLY_OUTSIDE_REFERENCE_RANGE' | 'NOT_ASSESSED';
    flagged_row_fraction: number;
    per_feature: Record<string, number>;
    domain_note: string;
    disclaimer: string;
  };
  reliability: {
    tier: 'REFERENCE_ONLY' | 'CUSTOMER_VALIDATED' | 'NOT_APPLICABLE';
    statement: string;
  };
  requires_acknowledgement: string[];
  requires_limitation_acknowledgement: boolean;
  created_at: string;
}

export interface AnalysisResult {
  id: string;
  machine_id: string;
  pipeline: string;
  configuration: string;
  result_version: number;
  is_latest: boolean;
  provenance: {
    dataset: { id: string; name: string; version: number; provenance: string };
    profile: string;
    model: { registry_name: string; version: string; training_domain: string; trained_on: string };
    computed_at: string;
  };
  trust: {
    compatibility: string;
    applicability: string;
    reliability_tier: string;
    label: string;
  };
  semantics: string;
  evaluation_sections: {
    reference_dataset_evaluation: { model_card_uri: string | null };
    customer_specific_validation: null;
  };
  summary: {
    total_rows: number;
    predicted_failures: number;
    failure_rate: number;
    mean_failure_probability: number;
    threshold_used: number;
    risk_distribution: { LOW: number; MEDIUM: number; HIGH: number };
  };
  ood_summary: {
    total_rows: number;
    flagged_rows: number;
    flagged_fraction: number;
    per_feature: Record<string, number>;
  };
  limitations: string[];
  explanation_disclaimer: string;
  advisory_notice?: string;
  created_at: string;
}

function getAuthHeader(): Record<string, string> {
  const token = localStorage.getItem('access_token');
  return token ? { Authorization: `Bearer ${token}` } : {};
}

// Authentication Provider Coordination
let activeAuthProvider: 'supabase' | 'local' | null = null;
let cachedAuthConfig: AuthModeConfig | null = null;
let authConfigInFlight: Promise<AuthModeConfig> | null = null;

function applyAuthConfig(cfg: AuthModeConfig): 'supabase' | 'local' {
  if (cfg.auth_provider === 'supabase') {
    if (!isSupabaseConfigured() && cfg.supabase_url && cfg.supabase_anon_key) {
      initSupabaseClient(cfg.supabase_url, cfg.supabase_anon_key);
    }
    if (isSupabaseConfigured() && getSupabaseClient()) {
      activeAuthProvider = 'supabase';
    } else {
      console.warn(
        'INDUSTRIA AI Auth: Backend requested Supabase auth, but valid Supabase client credentials were not found. Falling back to local auth.'
      );
      activeAuthProvider = 'local';
    }
  } else {
    activeAuthProvider = 'local';
  }
  return activeAuthProvider;
}

export function resetAuthConfigCache(): void {
  activeAuthProvider = null;
  cachedAuthConfig = null;
  authConfigInFlight = null;
}

async function fetchAuthConfigOnce(forceRefresh = false): Promise<AuthModeConfig> {
  if (!forceRefresh && cachedAuthConfig) {
    return cachedAuthConfig;
  }
  if (!authConfigInFlight) {
    authConfigInFlight = (async () => {
      const res = await fetchWithTimeout(`${BASE_URL}/auth/config`, {}, AUTH_TIMEOUT_MS);
      if (!res.ok) {
        throw await extractApiError(res);
      }
      const cfg: AuthModeConfig = await res.json();
      applyAuthConfig(cfg);
      cachedAuthConfig = cfg;
      return cfg;
    })().finally(() => {
      authConfigInFlight = null;
    });
  }
  return authConfigInFlight;
}

export async function getEffectiveAuthProvider(): Promise<'supabase' | 'local'> {
  if (activeAuthProvider !== null) {
    return activeAuthProvider;
  }
  try {
    await fetchAuthConfigOnce();
    return activeAuthProvider || (isSupabaseConfigured() ? 'supabase' : 'local');
  } catch (e) {
    console.warn('Could not reach backend /auth/config, falling back to local/env auth detection:', e);
    activeAuthProvider = isSupabaseConfigured() ? 'supabase' : 'local';
    return activeAuthProvider;
  }
}

// Access tokens live 15 minutes (backend ACCESS_TOKEN_EXPIRE_MINUTES). Share one in-flight refresh.
let refreshInFlight: Promise<boolean> | null = null;

async function refreshAccessToken(): Promise<boolean> {
  if (!refreshInFlight) {
    refreshInFlight = (async () => {
      try {
        const provider = await getEffectiveAuthProvider();
        const sb = getSupabaseClient();
        if (provider === 'supabase' && sb) {
          const { data, error } = await sb.auth.refreshSession();
          if (error || !data.session) {
            localStorage.removeItem('access_token');
            localStorage.removeItem('refresh_token');
            return false;
          }
          localStorage.setItem('access_token', data.session.access_token);
          localStorage.setItem('refresh_token', data.session.refresh_token);
          return true;
        }

        const refreshToken = localStorage.getItem('refresh_token');
        if (!refreshToken) return false;

        const res = await fetchWithTimeout(
          `${BASE_URL}/auth/refresh`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ refresh_token: refreshToken }),
          },
          AUTH_TIMEOUT_MS
        );
        if (!res.ok) {
          localStorage.removeItem('access_token');
          localStorage.removeItem('refresh_token');
          return false;
        }
        const data = await res.json();
        localStorage.setItem('access_token', data.access_token);
        localStorage.setItem('refresh_token', data.refresh_token);
        return true;
      } catch {
        return false;
      } finally {
        refreshInFlight = null;
      }
    })();
  }
  return refreshInFlight;
}

/** fetch() that retries once with a refreshed access token on 401 (skipped for auth endpoints). */
async function authedFetch(
  url: string,
  init: RequestInit = {},
  timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS
): Promise<Response> {
  const build = (): RequestInit => ({
    ...init,
    headers: { ...(init.headers as Record<string, string>), ...getAuthHeader() },
  });
  const hadAccessToken = Boolean(localStorage.getItem('access_token'));
  let res = await fetchWithTimeout(url, build(), timeoutMs);
  if (res.status === 401 && !url.includes('/auth/')) {
    const refreshed = await refreshAccessToken();
    if (refreshed) {
      res = await fetchWithTimeout(url, build(), timeoutMs);
    } else if (hadAccessToken && typeof window !== 'undefined') {
      localStorage.removeItem('access_token');
      localStorage.removeItem('refresh_token');
      window.dispatchEvent(new CustomEvent('industria:auth-expired', { detail: { status: 401 } }));
    }
  }
  return res;
}

export async function request<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
  const url = `${BASE_URL}${endpoint}`;
  const headers = {
    'Content-Type': 'application/json',
    ...(options.headers as Record<string, string>),
  };

  const res = await authedFetch(url, { ...options, headers });
  if (!res.ok) {
    throw await extractApiError(res);
  }
  return res.json();
}

// Authentication API
export const api = {
  auth: {
    getConfig: async (forceRefresh = false) => {
      return fetchAuthConfigOnce(forceRefresh);
    },
    getProvider: () => activeAuthProvider || (isSupabaseConfigured() ? 'supabase' : 'local'),
    register: async (data: { organisation_name: string; email: string; full_name: string; password: string }): Promise<{ message?: string; user?: any }> => {
      const provider = await getEffectiveAuthProvider();
      const sb = getSupabaseClient();
      if (provider === 'supabase' && sb) {
        const { data: sbData, error: sbError } = await sb.auth.signUp({
          email: data.email,
          password: data.password,
          options: {
            data: {
              full_name: data.full_name,
              organisation_name: data.organisation_name,
            },
          },
        });
        if (sbError) {
          throw { message: sbError.message };
        }
        if (sbData.session) {
          localStorage.setItem('access_token', sbData.session.access_token);
          localStorage.setItem('refresh_token', sbData.session.refresh_token);
        }
        return {
          message: sbData.session
            ? 'Account registered successfully.'
            : 'Registration submitted! Please verify your email via the confirmation link sent to your inbox.',
          user: sbData.user,
        };
      }
      return request<{ message?: string; user?: any }>('/auth/register', { method: 'POST', body: JSON.stringify(data) });
    },
    login: async (credentials: { email: string; password: string }) => {
      const provider = await getEffectiveAuthProvider();
      const sb = getSupabaseClient();
      if (provider === 'supabase' && sb) {
        const { data: sbData, error: sbError } = await sb.auth.signInWithPassword({
          email: credentials.email,
          password: credentials.password,
        });
        if (sbError || !sbData.session) {
          throw { message: sbError?.message || 'Supabase authentication failed. Please check credentials.' };
        }
        localStorage.setItem('access_token', sbData.session.access_token);
        localStorage.setItem('refresh_token', sbData.session.refresh_token);
        const user = await api.auth.getMe();
        return { access_token: sbData.session.access_token, refresh_token: sbData.session.refresh_token, user };
      }
      const data = await request<{ access_token: string; refresh_token: string; user: User }>('/auth/login', {
        method: 'POST',
        body: JSON.stringify(credentials),
      });
      localStorage.setItem('access_token', data.access_token);
      localStorage.setItem('refresh_token', data.refresh_token);
      return data;
    },
    getMe: () => request<User>('/users/me'),
    logout: async () => {
      const refreshToken = localStorage.getItem('refresh_token');
      localStorage.removeItem('access_token');
      localStorage.removeItem('refresh_token');
      const provider = await getEffectiveAuthProvider().catch(() => 'local' as const);
      const sb = getSupabaseClient();
      if (provider === 'supabase' && sb) {
        await sb.auth.signOut().catch(() => undefined);
      }
      if (refreshToken && provider === 'local') {
        await fetchWithTimeout(
          `${BASE_URL}/auth/logout`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ refresh_token: refreshToken }),
            keepalive: true,
          },
          5000
        ).catch(() => undefined);
      }
    },
    forgotPassword: async (email: string) => {
      const provider = await getEffectiveAuthProvider();
      const sb = getSupabaseClient();
      if (provider === 'supabase' && sb) {
        const redirectTo = `${window.location.origin}/?reset_token=supabase`;
        const { error } = await sb.auth.resetPasswordForEmail(email, {
          redirectTo,
        });
        if (error) {
          // If rate limit error, propagate with standard code
          const isRateLimit =
            error.status === 429 ||
            error.message.toLowerCase().includes('rate limit') ||
            error.message.toLowerCase().includes('too many requests') ||
            error.message.toLowerCase().includes('over_email_send_rate_limit');
          if (isRateLimit) {
            throw {
              code: 'RATE_LIMIT_EXCEEDED',
              message: 'Too many password reset requests. Please wait a few minutes before trying again.',
            };
          }
          // Preserve email enumeration protection: do not reveal whether an unregistered account exists
          const isUserNotFound =
            error.message.toLowerCase().includes('user not found') ||
            error.message.toLowerCase().includes('invalid user') ||
            error.message.toLowerCase().includes('not registered');
          if (isUserNotFound) {
            return {
              message: 'If that email address is registered, a password reset link has been sent.',
              status: 'SENT',
            };
          }
          // For any other unexpected errors (e.g. invalid email format, network error, misconfigured project)
          // do NOT silently swallow: throw so the UI / user is aware of the failure
          throw {
            message: error.message || 'Unable to request password reset via Supabase.',
          };
        }
        return {
          message: 'If that email address is registered, a password reset link has been sent.',
          status: 'SENT',
        };
      }
      return request<{ message: string; status: string }>('/auth/forgot-password', {
        method: 'POST',
        body: JSON.stringify({ email }),
      });
    },
    verifyResetToken: (token: string) =>
      request<{ valid: boolean; message?: string }>(`/auth/verify-reset-token?token=${encodeURIComponent(token)}`),
    resetPassword: async (token: string, newPassword: string) => {
      const provider = await getEffectiveAuthProvider();
      const sb = getSupabaseClient();
      if (provider === 'supabase' && sb && token === 'supabase') {
        const { error } = await sb.auth.updateUser({ password: newPassword });
        if (error) {
          throw { message: error.message };
        }
        return {
          message: 'Password has been reset successfully. You may now sign in with your new password.',
          status: 'SUCCESS',
        };
      }
      return request<{ message: string; status: string }>('/auth/reset-password', {
        method: 'POST',
        body: JSON.stringify({ token, new_password: newPassword }),
      });
    },
  },

  machines: {
    list: () => request<Machine[]>('/machines'),
    get: (id: string) => request<Machine>(`/machines/${id}`),
    create: (data: { asset_tag: string; name: string; category_code: string; manufacturer?: string; model_number?: string }) =>
      request<Machine>('/machines', { method: 'POST', body: JSON.stringify(data) }),
    archive: (id: string) => request(`/machines/${id}/archive`, { method: 'POST' }),
    categories: () => request<Array<{ code: string; name: string }>>('/machine-categories'),
  },

  datasets: {
    listForMachine: (machineId: string) =>
      request<DatasetItem[]>(`/machines/${machineId}/datasets`),
    createForMachine: (machineId: string, data: { name: string; dataset_type?: string }) =>
      request<{ id: string; name: string }>(`/machines/${machineId}/datasets`, { method: 'POST', body: JSON.stringify(data) }),
    delete: (datasetId: string) =>
      request<{ status: string; id: string }>(`/datasets/${datasetId}`, { method: 'DELETE' }),
    upload: async (datasetId: string, file: File) => {
      const formData = new FormData();
      formData.append('file', file);
      const res = await authedFetch(
        `${BASE_URL}/datasets/${datasetId}/versions/upload`,
        {
          method: 'POST',
          body: formData,
        },
        UPLOAD_TIMEOUT_MS
      );
      if (!res.ok) {
        throw await extractApiError(res);
      }
      return res.json();
    },
    getVersion: (vid: string) => request<any>(`/dataset-versions/${vid}`),
    getPreview: (vid: string) => request<{ preview: any[] }>(`/dataset-versions/${vid}/preview`),
    getSuggestions: (vid: string, profileId: string) =>
      request<{ suggestions: Record<string, any> }>(`/dataset-versions/${vid}/mappings/${profileId}/suggestions`),
    saveMapping: (vid: string, profileId: string, mappings: any) =>
      request(`/dataset-versions/${vid}/mappings/${profileId}`, { method: 'PUT', body: JSON.stringify({ mappings }) }),
    getValidationReport: (vid: string) => request<any>(`/dataset-versions/${vid}/validation-reports`),
  },

  compatibility: {
    runChecks: (vid: string, profileId?: string) =>
      request<CompatibilityCheck[]>(`/dataset-versions/${vid}/compatibility-checks`, {
        method: 'POST',
        body: JSON.stringify({ profile_id: profileId }),
      }),
    acknowledgeWarnings: (checkId: string, reasonCodes: string[]) =>
      request(`/compatibility-checks/${checkId}/acknowledge-warnings`, {
        method: 'POST',
        body: JSON.stringify({ reason_codes: reasonCodes }),
      }),
    acknowledgeLimitation: (machineId: string, profileUuid: string) =>
      request('/limitations/acknowledge', {
        method: 'POST',
        body: JSON.stringify({ machine_id: machineId, profile_uuid: profileUuid }),
      }),
  },

  analyses: {
    run: (checkId: string, acknowledgedWarnings: string[], limitationAcknowledged: boolean) =>
      request<{ job_id: string; status: string; analysis_result_id?: string }>('/analyses', {
        method: 'POST',
        body: JSON.stringify({
          compatibility_check_id: checkId,
          acknowledged_reason_codes: acknowledgedWarnings,
          limitation_acknowledged: limitationAcknowledged,
        }),
      }),
    get: (resultId: string) => request<AnalysisResult>(`/analyses/${resultId}`),
    getRows: (
      resultId: string,
      params?: { page?: number; page_size?: number; risk_class?: string; ood_only?: boolean }
    ) => {
      const q = new URLSearchParams();
      if (params?.page) q.append('page', params.page.toString());
      if (params?.page_size) q.append('page_size', params.page_size.toString());
      if (params?.risk_class) q.append('risk_class', params.risk_class);
      if (params?.ood_only) q.append('ood_only', 'true');
      const queryStr = q.toString() ? `?${q.toString()}` : '';
      return request<{
        analysis_id: string;
        total_rows: number;
        filtered_rows?: number;
        page?: number;
        page_size?: number;
        total_pages?: number;
        rows?: any[];
        top_rows: any[];
      }>(`/analyses/${resultId}/rows${queryStr}`);
    },
    exportUrl: (resultId: string, format: 'csv' | 'json' = 'csv') =>
      `${BASE_URL}/analyses/${resultId}/export?format=${format}`,
    exportPredictions: async (resultId: string, format: 'csv' | 'json' = 'csv') => {
      const res = await authedFetch(
        `${BASE_URL}/analyses/${resultId}/export?format=${format}`,
        {},
        UPLOAD_TIMEOUT_MS
      );
      if (!res.ok) throw await extractApiError(res);
      return res.blob();
    },
    getMachineAnalyses: (machineId: string) => request<AnalysisResult[]>(`/machines/${machineId}/analyses`),
  },

  models: {
    list: () => request<ModelInfo[]>('/models'),
    getTemplate: async (profileId: string) => {
      const res = await authedFetch(`${BASE_URL}/pipeline-profiles/${profileId}/template`, { method: 'GET' });
      if (!res.ok) throw await extractApiError(res);
      return res.text();
    },
  },

  jobs: {
    list: () => request<Job[]>('/jobs'),
    get: (id: string) => request<Job>(`/jobs/${id}`),
    pollUntilComplete: async (
      id: string,
      onProgress?: (job: Job) => void,
      timeoutMs = 120000,
      intervalMs = 1000
    ): Promise<Job> => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const job = await request<Job>(`/jobs/${id}`);
        if (onProgress) onProgress(job);
        if (job.status === 'SUCCEEDED') return job;
        if (job.status === 'FAILED' || job.status === 'CANCELLED') {
          throw {
            code: job.error_code || 'JOB_FAILED',
            message: job.user_message || `Analysis job failed (${job.status}).`,
          };
        }
        await new Promise((resolve) => setTimeout(resolve, intervalMs));
      }
      throw { code: 'JOB_TIMEOUT', message: 'Analysis job timed out while waiting for background worker.' };
    },
  },

  users: {
    list: () => request<OrgUser[]>('/users'),
    create: (data: { email: string; full_name: string; role: string; password?: string }) =>
      request<OrgUser>('/users', { method: 'POST', body: JSON.stringify(data) }),
    update: (id: string, data: { role?: string; is_active?: boolean }) =>
      request<{ message: string; user: OrgUser }>(`/users/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(data),
      }),
    getOrganisation: () => request<OrganisationDetails>('/organisation'),
    updateOrganisation: (data: { name?: string; timezone?: string; settings?: Record<string, any> }) =>
      request<{ message: string; organisation: OrganisationDetails }>('/organisation', {
        method: 'PATCH',
        body: JSON.stringify(data),
      }),
  },
};

