import React, { useState, useEffect, useRef } from 'react';
import { api, User, CompatibilityCheck, AnalysisResult, Machine } from './api';
import { getSupabaseClient, initSupabaseClient, isSupabaseConfigured } from './utils/supabase/client';
import { AuthModal } from './components/AuthModal';
import { Sidebar, NavSection } from './components/Sidebar';
import { Header } from './components/Header';
import { DashboardView } from './components/DashboardView';
import { DatasetsView } from './components/DatasetsView';
import { AnalysisView } from './components/AnalysisView';
import { ReportsView } from './components/ReportsView';
import { SettingsView } from './components/SettingsView';
import { DatasetUploadWizard } from './components/DatasetUploadWizard';
import { CompatibilityModal } from './components/CompatibilityModal';
import { HowItWorksModal } from './components/HowItWorksModal';
import { ResetPasswordModal } from './components/ResetPasswordModal';
import { Cpu, UploadCloud, Plus, X, ArrowRight } from 'lucide-react';

export function App() {
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const authGenerationRef = useRef(0);
  const lastSyncedTokenRef = useRef<string | null>(null);
  const hasSyncedUserRef = useRef(false);

  // Password Reset URL Token state
  const [resetToken, setResetToken] = useState<string | null>(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      const searchToken = params.get('reset_token') || params.get('token');
      if (searchToken) return searchToken;
      // Also detect Supabase recovery in hash fragments or query
      if (
        window.location.hash.includes('type=recovery') ||
        params.get('type') === 'recovery' ||
        (window.location.hash.includes('access_token=') && window.location.hash.includes('recovery'))
      ) {
        return 'supabase';
      }
    }
    return null;
  });

  // Navigation & Shell State
  const [currentSection, setCurrentSection] = useState<NavSection>('overview');
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  const [isMobileNavOpen, setIsMobileNavOpen] = useState(false);
  const [showHowItWorksModal, setShowHowItWorksModal] = useState(false);

  // Workflow & Interactive Inter-View State
  const [authInitialView, setAuthInitialView] = useState<'auth' | 'forgot_password'>('auth');
  const [sessionNotice, setSessionNotice] = useState<string | null>(null);
  const [activeMachineForUpload, setActiveMachineForUpload] = useState<string | null>(null);
  const [activeCheck, setActiveCheck] = useState<CompatibilityCheck | null>(null);
  const [targetAnalysisId, setTargetAnalysisId] = useState<string | null>(null);
  const [selectedDatasetIdForAnalysis, setSelectedDatasetIdForAnalysis] = useState<string | null>(null);
  const [selectedExplainabilityRow, setSelectedExplainabilityRow] = useState<any | null>(null);

  // Quick Ingest Target Picker Modal
  const [showMachinePickerModal, setShowMachinePickerModal] = useState(false);
  const [availableMachines, setAvailableMachines] = useState<Machine[]>([]);
  const [loadingMachines, setLoadingMachines] = useState(false);

  useEffect(() => {
    let isActive = true;
    let subscription: { unsubscribe: () => void } | null = null;
    let listenerRegistered = false;
    let initialSessionHandledByListener = false;
    let pendingMe: { token: string; promise: Promise<void> } | null = null;

    const bumpGeneration = () => {
      authGenerationRef.current += 1;
      return authGenerationRef.current;
    };

    const syncTokenToStorage = (accessToken: string, refreshToken?: string | null) => {
      localStorage.setItem('access_token', accessToken);
      if (refreshToken) {
        localStorage.setItem('refresh_token', refreshToken);
      } else {
        localStorage.removeItem('refresh_token');
      }
    };

    const clearSessionStorage = () => {
      localStorage.removeItem('access_token');
      localStorage.removeItem('refresh_token');
      lastSyncedTokenRef.current = null;
      hasSyncedUserRef.current = false;
    };

    const syncUserWithBackend = async (token: string, expectedGen: number) => {
      if (!isActive || expectedGen !== authGenerationRef.current) return;
      if (hasSyncedUserRef.current && lastSyncedTokenRef.current === token) {
        return;
      }
      if (pendingMe && pendingMe.token === token) {
        return pendingMe.promise;
      }

      const promise = (async () => {
        try {
          const user = await api.auth.getMe();
          if (!isActive || expectedGen !== authGenerationRef.current) {
            return;
          }
          lastSyncedTokenRef.current = token;
          hasSyncedUserRef.current = true;
          setCurrentUser(user);
        } catch (e: any) {
          if (!isActive || expectedGen !== authGenerationRef.current) {
            return;
          }
          clearSessionStorage();
          setCurrentUser(null);
          if (e?.code === 'TOKEN_REVOKED') {
            const msg = 'Your session has been invalidated for security. Please sign in again.';
            sessionStorage.setItem('session_invalidated_notice', msg);
            setSessionNotice(msg);
          }
        } finally {
          if (pendingMe?.token === token) {
            pendingMe = null;
          }
        }
      })();

      pendingMe = { token, promise };
      return promise;
    };

    async function initializeAuth() {
      const startGen = authGenerationRef.current;

      // 1. Load backend auth config FIRST so dynamic Supabase credentials are initialized before attaching listeners
      let useSupabase = false;
      try {
        const cfg = await api.auth.getConfig();
        if (!isActive || startGen !== authGenerationRef.current) return;
        if (cfg?.auth_provider === 'supabase') {
          if (!isSupabaseConfigured() && cfg.supabase_url && cfg.supabase_anon_key) {
            initSupabaseClient(cfg.supabase_url, cfg.supabase_anon_key);
          }
          useSupabase = isSupabaseConfigured() && Boolean(getSupabaseClient());
        } else {
          useSupabase = false;
        }
      } catch {
        if (!isActive || startGen !== authGenerationRef.current) return;
        useSupabase = isSupabaseConfigured() && Boolean(getSupabaseClient());
      }

      const sbClient = useSupabase ? getSupabaseClient() : null;

      // 2. Register Supabase auth state listener exactly once after config is ready
      if (sbClient && !listenerRegistered) {
        listenerRegistered = true;
        const { data } = sbClient.auth.onAuthStateChange(async (event, session) => {
          if (!isActive) return;

          if (event === 'INITIAL_SESSION') {
            initialSessionHandledByListener = true;
            const gen = authGenerationRef.current;
            if (session?.access_token) {
              syncTokenToStorage(session.access_token, session.refresh_token);
              await syncUserWithBackend(session.access_token, gen);
            } else {
              clearSessionStorage();
              setCurrentUser(null);
            }
            if (isActive) setAuthChecked(true);
            return;
          }

          if (event === 'PASSWORD_RECOVERY') {
            if (session?.access_token) {
              syncTokenToStorage(session.access_token, session.refresh_token);
            }
            setResetToken('supabase');
            if (isActive) setAuthChecked(true);
            return;
          }

          if (event === 'SIGNED_IN' && session?.access_token) {
            const gen =
              lastSyncedTokenRef.current === session.access_token
                ? authGenerationRef.current
                : bumpGeneration();
            syncTokenToStorage(session.access_token, session.refresh_token);
            await syncUserWithBackend(session.access_token, gen);
            if (isActive) setAuthChecked(true);
            return;
          }

          if ((event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED') && session?.access_token) {
            const tokenChanged = lastSyncedTokenRef.current !== session.access_token;
            const gen = tokenChanged ? bumpGeneration() : authGenerationRef.current;
            syncTokenToStorage(session.access_token, session.refresh_token);
            if (!hasSyncedUserRef.current) {
              await syncUserWithBackend(session.access_token, gen);
            } else {
              lastSyncedTokenRef.current = session.access_token;
            }
            return;
          }

          if (event === 'SIGNED_OUT') {
            bumpGeneration();
            pendingMe = null;
            clearSessionStorage();
            setCurrentUser(null);
            if (isActive) setAuthChecked(true);
          }
        });
        subscription = data?.subscription ?? null;
      }

      if (!isActive) {
        subscription?.unsubscribe();
        subscription = null;
        return;
      }

      // 3. Restore session cleanly without duplicating listener INITIAL_SESSION work
      if (sbClient) {
        if (!initialSessionHandledByListener) {
          const restoreGen = authGenerationRef.current;
          try {
            const { data: { session } } = await sbClient.auth.getSession();
            if (!isActive || restoreGen !== authGenerationRef.current) return;
            if (!initialSessionHandledByListener) {
              if (session?.access_token) {
                syncTokenToStorage(session.access_token, session.refresh_token);
                await syncUserWithBackend(session.access_token, restoreGen);
              } else {
                clearSessionStorage();
              }
            }
          } catch {
            // ignore getSession errors; authChecked will still complete
          }
        }
      } else {
        // Native local authentication session restoration
        const token = localStorage.getItem('access_token');
        if (token) {
          await syncUserWithBackend(token, authGenerationRef.current);
        }
      }

      if (isActive) {
        setAuthChecked(true);
      }
    }

    initializeAuth();

    const handleAuthExpired = () => {
      if (!isActive || !hasSyncedUserRef.current) return;
      bumpGeneration();
      pendingMe = null;
      clearSessionStorage();
      const msg = 'Your session expired or was revoked. Please sign in again.';
      sessionStorage.setItem('session_invalidated_notice', msg);
      setSessionNotice(msg);
      setCurrentUser(null);
      setAuthChecked(true);
    };

    window.addEventListener('industria:auth-expired', handleAuthExpired);

    return () => {
      isActive = false;
      window.removeEventListener('industria:auth-expired', handleAuthExpired);
      subscription?.unsubscribe();
      subscription = null;
    };
  }, []);

  const handleLogout = async () => {
    authGenerationRef.current += 1;
    lastSyncedTokenRef.current = null;
    hasSyncedUserRef.current = false;
    try {
      await api.auth.logout();
    } finally {
      setCurrentUser(null);
      setAuthInitialView('auth');
      setCurrentSection('overview');
      setActiveCheck(null);
      setActiveMachineForUpload(null);
      setTargetAnalysisId(null);
      setSelectedDatasetIdForAnalysis(null);
      setSelectedExplainabilityRow(null);
    }
  };

  // Open Quick Upload
  const handleOpenQuickUpload = async (preselectedMachineId?: string) => {
    if (preselectedMachineId) {
      setActiveMachineForUpload(preselectedMachineId);
      return;
    }

    try {
      setLoadingMachines(true);
      setShowMachinePickerModal(true);
      const machs = await api.machines.list();
      setAvailableMachines(machs.filter((m) => !m.archived_at));
    } catch (err) {
      console.error('Failed to load machines for quick upload:', err);
    } finally {
      setLoadingMachines(false);
    }
  };

  if (!authChecked) {
    return (
      <div className="min-h-screen bg-slate-50 flex flex-col items-center justify-center text-slate-500 text-sm font-medium">
        <div className="w-8 h-8 border-3 border-sky-600 border-t-transparent rounded-full animate-spin mb-3"></div>
        Initializing INDUSTRIA AI workspace...
      </div>
    );
  }

  const handleClearResetToken = () => {
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.delete('reset_token');
      url.searchParams.delete('token');
      url.searchParams.delete('code');
      url.searchParams.delete('type');
      url.hash = '';
      window.history.replaceState({}, document.title, url.pathname + (url.search ? url.search : ''));
    }
    setResetToken(null);
  };

  if (resetToken) {
    return (
      <ResetPasswordModal
        token={resetToken}
        onSuccess={() => {
          handleClearResetToken();
          if (currentUser) {
            handleLogout();
          }
        }}
        onRequestNewLink={() => {
          handleClearResetToken();
          setAuthInitialView('forgot_password');
        }}
        onCancel={() => {
          handleClearResetToken();
          setAuthInitialView('auth');
        }}
      />
    );
  }

  if (!currentUser) {
    return (
      <AuthModal
        initialView={authInitialView}
        initialNotice={sessionNotice}
        onClearNotice={() => setSessionNotice(null)}
        onSuccess={(user) => {
          authGenerationRef.current += 1;
          lastSyncedTokenRef.current = localStorage.getItem('access_token');
          hasSyncedUserRef.current = true;
          setSessionNotice(null);
          setAuthInitialView('auth');
          setCurrentUser(user);
        }}
      />
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex antialiased">
      {/* Collapsible Left Sidebar */}
      <Sidebar
        activeSection={currentSection}
        onSelectSection={(sec) => {
          setCurrentSection(sec);
          setIsMobileNavOpen(false);
        }}
        currentUser={currentUser}
        onLogout={handleLogout}
        isCollapsed={isSidebarCollapsed}
        onToggleCollapse={() => setIsSidebarCollapsed(!isSidebarCollapsed)}
        isMobileOpen={isMobileNavOpen}
        onCloseMobile={() => setIsMobileNavOpen(false)}
      />

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0 min-h-screen">
        {/* Sticky Header with Dynamic Breadcrumbs */}
        <Header
          activeSection={currentSection}
          onOpenMobile={() => setIsMobileNavOpen(true)}
          onQuickUpload={() => handleOpenQuickUpload()}
          onOpenHowItWorks={() => setShowHowItWorksModal(true)}
        />

        {/* Viewport Content */}
        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-7xl w-full mx-auto">
          {(currentSection === 'overview' || currentSection === 'dashboard') && (
            <DashboardView
              onNavigate={(sec) => setCurrentSection(sec)}
              onOpenUpload={(mId) => handleOpenQuickUpload(mId)}
              onOpenMachineModal={() => setCurrentSection('settings')}
              onSelectAnalysis={(resId) => {
                setTargetAnalysisId(resId);
                setCurrentSection('analysis');
              }}
              onOpenHowItWorks={() => setShowHowItWorksModal(true)}
            />
          )}

          {currentSection === 'datasets' && (
            <DatasetsView
              onStartUpload={(mId) => handleOpenQuickUpload(mId)}
              onNavigateToAnalysis={(datasetId) => {
                setSelectedDatasetIdForAnalysis(datasetId || null);
                setTargetAnalysisId(null);
                setCurrentSection('analysis');
              }}
            />
          )}

          {(currentSection === 'analysis' ||
            currentSection === 'pipeline' ||
            currentSection === 'predictions' ||
            currentSection === 'explainability') && (
            <AnalysisView
              initialResultId={targetAnalysisId}
              initialDatasetId={selectedDatasetIdForAnalysis}
              onOpenUpload={(mId) => handleOpenQuickUpload(mId)}
              onNavigateToReports={() => setCurrentSection('reports')}
            />
          )}

          {currentSection === 'reports' && (
            <ReportsView />
          )}

          {currentSection === 'settings' && (
            <SettingsView
              currentUser={currentUser}
              onSelectMachineForUpload={(mId) => handleOpenQuickUpload(mId)}
              onOrganisationUpdated={(updatedOrg) =>
                setCurrentUser((prev) => (prev ? { ...prev, organisation: updatedOrg } : prev))
              }
            />
          )}
        </main>

        {/* Minimal Footer */}
        <footer className="border-t border-slate-200/80 bg-white/60 py-3.5 px-6 text-center sm:text-left flex flex-col sm:flex-row items-center justify-between text-xs text-slate-500 font-mono">
          <div className="flex items-center gap-2">
            <img src="/logo.png" alt="Industry AI" className="w-4 h-4 object-contain" />
            <span>INDUSTRIA AI • Predictive Maintenance Platform</span>
          </div>
          <span className="mt-1 sm:mt-0 text-[11px] text-slate-400">Calibrated Predictive Analytics</span>
        </footer>
      </div>

      {/* MODAL 1: Target Machine Picker for Quick Upload */}
      {showMachinePickerModal && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4 z-50">
          <div className="bg-white border border-slate-200 rounded-2xl max-w-md w-full p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <img src="/logo.png" alt="Industry AI" className="w-5 h-5 object-contain" />
                Select Destination Machinery Asset
              </h3>
              <button
                onClick={() => setShowMachinePickerModal(false)}
                className="text-slate-400 hover:text-slate-600"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <p className="text-xs text-slate-600">
              Choose the physical machine tool that produced this sensor dataset. Active machines only.
            </p>

            {loadingMachines ? (
              <div className="py-8 text-center text-xs text-slate-500">
                Loading machinery catalog...
              </div>
            ) : availableMachines.length === 0 ? (
              <div className="py-6 text-center space-y-3">
                <p className="text-xs text-slate-500">No active machines found in your plant organization.</p>
                <button
                  onClick={() => {
                    setShowMachinePickerModal(false);
                    setCurrentSection('settings');
                  }}
                  className="bg-sky-600 text-white text-xs px-3 py-1.5 rounded-lg font-medium inline-flex items-center gap-1.5"
                >
                  <Plus className="w-3.5 h-3.5" /> Register a Machine First
                </button>
              </div>
            ) : (
              <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
                {availableMachines.map((m) => (
                  <button
                    key={m.id}
                    onClick={() => {
                      setShowMachinePickerModal(false);
                      setActiveMachineForUpload(m.id);
                    }}
                    className="w-full text-left p-3 rounded-xl border border-slate-200 hover:border-sky-500 hover:bg-sky-50/50 transition-all flex items-center justify-between group"
                  >
                    <div>
                      <div className="font-mono text-xs font-bold text-sky-700">{m.asset_tag}</div>
                      <div className="text-xs font-semibold text-slate-900">{m.name}</div>
                      <div className="text-[11px] text-slate-500">{m.category_code}</div>
                    </div>
                    <ArrowRight className="w-4 h-4 text-slate-400 group-hover:text-sky-600 group-hover:translate-x-0.5 transition-all" />
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* MODAL 2: Dataset Upload & Schema Wizard */}
      {activeMachineForUpload && (
        <DatasetUploadWizard
          machineId={activeMachineForUpload}
          onCancel={() => setActiveMachineForUpload(null)}
          onComplete={(check) => {
            setActiveMachineForUpload(null);
            setActiveCheck(check);
          }}
        />
      )}

      {/* MODAL 3: Pre-Execution Compatibility & Gate Verification */}
      {activeCheck && (
        <CompatibilityModal
          check={activeCheck}
          onClose={() => setActiveCheck(null)}
          onAnalysisStarted={(result) => {
            setActiveCheck(null);
            setTargetAnalysisId(result.id);
            setCurrentSection('analysis');
          }}
        />
      )}

      {/* MODAL 4: How It Works Educational Walkthrough */}
      <HowItWorksModal
        isOpen={showHowItWorksModal}
        onClose={() => setShowHowItWorksModal(false)}
        onStartUpload={() => handleOpenQuickUpload()}
      />
    </div>
  );
}

export default App;
