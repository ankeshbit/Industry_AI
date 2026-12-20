import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  api,
  Machine,
  DatasetItem,
  AnalysisResult,
  CompatibilityCheck,
} from '../api';
import {
  Activity,
  CheckCircle2,
  AlertTriangle,
  Play,
  UploadCloud,
  ChevronRight,
  ChevronDown,
  ChevronUp,
  FileText,
  Search,
  Filter,
  Download,
  Info,
  Shield,
  ShieldCheck,
  XCircle,
  RefreshCw,
  Layers,
  ArrowRight,
  Sparkles,
  BarChart2,
  TrendingUp,
  X,
} from 'lucide-react';
import { NavSection } from './Sidebar';

interface AnalysisViewProps {
  initialResultId?: string | null;
  initialDatasetId?: string | null;
  onOpenUpload?: (machineId?: string) => void;
  onNavigateToReports?: () => void;
}

export const AnalysisView: React.FC<AnalysisViewProps> = ({
  initialResultId,
  initialDatasetId,
  onOpenUpload,
  onNavigateToReports,
}) => {
  // Navigation Stage: 1. Prepare, 2. Analyze, 3. Results
  const [activeStage, setActiveStage] = useState<'prepare' | 'analyze' | 'results'>('prepare');

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [machines, setMachines] = useState<Machine[]>([]);
  const [datasets, setDatasets] = useState<Array<DatasetItem & { machine_name?: string }>>([]);
  const [selectedMachineId, setSelectedMachineId] = useState<string>('');
  const [selectedDatasetId, setSelectedDatasetId] = useState<string>(initialDatasetId || '');
  const [selectedAnalysisId, setSelectedAnalysisId] = useState<string>(initialResultId || '');
  const [currentResult, setCurrentResult] = useState<AnalysisResult | null>(null);
  const [rows, setRows] = useState<any[]>([]);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [totalRowCount, setTotalRowCount] = useState(0);

  // Pre-Execution Compatibility & Explicit Acknowledgement State
  const [compatibilityChecks, setCompatibilityChecks] = useState<CompatibilityCheck[]>([]);
  const [selectedCheckId, setSelectedCheckId] = useState<string>('');
  const [isCheckingCompatibility, setIsCheckingCompatibility] = useState<boolean>(false);
  const [compatibilityError, setCompatibilityError] = useState<string | null>(null);
  const [acknowledgedWarnings, setAcknowledgedWarnings] = useState<string[]>([]);
  const [limitationAcknowledged, setLimitationAcknowledged] = useState<boolean>(false);
  const checkRequestCounterRef = useRef<number>(0);

  // Execution & Progress State
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [analysisProgress, setAnalysisProgress] = useState(0);
  const [analysisStepText, setAnalysisStepText] = useState('');
  const [analysisError, setAnalysisError] = useState<string | null>(null);

  // Progressive Disclosure: Technical Details
  const [showTechnicalDetails, setShowTechnicalDetails] = useState(false);

  // Filter & Inspection State in Results
  const [searchQuery, setSearchQuery] = useState('');
  const [riskFilter, setRiskFilter] = useState<'ALL' | 'HIGH' | 'MEDIUM' | 'LOW'>('ALL');
  const [selectedRowForFactors, setSelectedRowForFactors] = useState<any | null>(null);

  // 1. Initial Load: Fetch machines and datasets
  useEffect(() => {
    async function loadInitial() {
      setLoading(true);
      setLoadError(null);
      try {
        const machs = await api.machines.list();
        setMachines(machs);

        const allDatasets: Array<DatasetItem & { machine_name?: string }> = [];
        let partialFailure: string | null = null;
        for (const m of machs) {
          try {
            const mDs = await api.datasets.listForMachine(m.id);
            mDs.forEach((ds) => allDatasets.push({ ...ds, machine_name: m.name }));
          } catch (err: any) {
            if (!partialFailure) {
              partialFailure = err?.message || 'Unable to load datasets for one or more machines.';
            }
          }
        }
        setDatasets(allDatasets);
        if (partialFailure) {
          setLoadError(partialFailure);
        }

        // Pre-select dataset (and matching machine filter if applicable)
        if (initialDatasetId && allDatasets.some((d) => d.id === initialDatasetId)) {
          setSelectedDatasetId(initialDatasetId);
        } else if (allDatasets.length > 0 && !selectedDatasetId) {
          setSelectedDatasetId(allDatasets[0].id);
        }

        // If an initial analysis ID was passed, jump straight to Results
        if (initialResultId) {
          loadAnalysisResult(initialResultId);
          setActiveStage('results');
        }
      } catch (err: any) {
        console.error('Failed to load analysis workspace data:', err);
        setLoadError(err?.message || 'Unable to load datasets from the backend server.');
      } finally {
        setLoading(false);
      }
    }
    loadInitial();
  }, [initialResultId, initialDatasetId]);

  // Load Analysis Result Details & Prediction Rows
  const loadAnalysisResult = async (resId: string, pageNum = 1) => {
    try {
      const [resData, rowsData] = await Promise.all([
        api.analyses.get(resId),
        api.analyses.getRows(resId, { page: pageNum, page_size: 50 }),
      ]);
      setCurrentResult(resData);
      const topByIndex = new Map<number, any>(
        (rowsData.top_rows || []).map((tr: any) => [tr.row_index, tr])
      );
      const mergedRows = (rowsData.rows && rowsData.rows.length > 0 ? rowsData.rows : rowsData.top_rows || []).map(
        (r: any) => {
          const topMatch = topByIndex.get(r.row_index);
          return topMatch && !r.feature_attributions
            ? { ...r, feature_attributions: topMatch.feature_attributions }
            : r;
        }
      );
      setRows(mergedRows);
      setPage(rowsData.page || pageNum);
      setTotalPages(rowsData.total_pages || 1);
      setTotalRowCount(rowsData.total_rows || mergedRows.length);
      setSelectedAnalysisId(resId);
    } catch (err) {
      console.error('Failed to load analysis result:', err);
    }
  };

  const visibleDatasets = selectedMachineId
    ? datasets.filter((d) => d.machine_id === selectedMachineId)
    : datasets;

  const selectedDataset = datasets.find((d) => d.id === selectedDatasetId);
  const activeVersionId = selectedDataset?.current_version_id || null;

  const resetAcknowledgementState = useCallback(() => {
    setAcknowledgedWarnings([]);
    setLimitationAcknowledged(false);
  }, []);

  const evaluateCompatibility = useCallback(async (versionId: string) => {
    const requestId = ++checkRequestCounterRef.current;
    setAcknowledgedWarnings([]);
    setLimitationAcknowledged(false);
    setCompatibilityChecks([]);
    setSelectedCheckId('');
    setCompatibilityError(null);
    setAnalysisError(null);
    setIsCheckingCompatibility(true);

    try {
      const checks = await api.compatibility.runChecks(versionId);
      if (checkRequestCounterRef.current !== requestId) return;

      const list = Array.isArray(checks) ? checks : [];
      const isEligible = (c: CompatibilityCheck) =>
        (c.compatibility.status === 'COMPATIBLE' ||
          c.compatibility.status === 'COMPATIBLE_WITH_WARNINGS') &&
        c.applicability.level !== 'MOSTLY_OUTSIDE_REFERENCE_RANGE';

      const defaultCheck =
        list.find((c) => isEligible(c) && c.profile?.configuration === 'WITH_TYPE') ||
        list.find((c) => isEligible(c)) ||
        list[0];

      setCompatibilityChecks(list);
      setSelectedCheckId(defaultCheck?.id || '');
      setAcknowledgedWarnings([]);
      setLimitationAcknowledged(false);
    } catch (err: any) {
      if (checkRequestCounterRef.current !== requestId) return;
      setCompatibilityChecks([]);
      setSelectedCheckId('');
      setCompatibilityError(
        err?.message || 'Unable to verify dataset compatibility and warnings.'
      );
    } finally {
      if (checkRequestCounterRef.current === requestId) {
        setIsCheckingCompatibility(false);
      }
    }
  }, []);

  // Re-evaluate compatibility & reset acknowledgements whenever selected dataset version changes
  useEffect(() => {
    if (!activeVersionId) {
      checkRequestCounterRef.current += 1;
      setAcknowledgedWarnings([]);
      setLimitationAcknowledged(false);
      setCompatibilityChecks([]);
      setSelectedCheckId('');
      setCompatibilityError(null);
      setIsCheckingCompatibility(false);
      return;
    }
    evaluateCompatibility(activeVersionId);
  }, [activeVersionId, evaluateCompatibility]);

  const handleMachineChange = (newMachineId: string) => {
    setSelectedMachineId(newMachineId);
    resetAcknowledgementState();
    setCompatibilityChecks([]);
    setSelectedCheckId('');
    setCompatibilityError(null);
    setAnalysisError(null);

    const matchingDatasets = newMachineId
      ? datasets.filter((d) => d.machine_id === newMachineId)
      : datasets;
    setSelectedDatasetId(matchingDatasets[0]?.id || '');
  };

  const handleDatasetChange = (newDatasetId: string) => {
    setSelectedDatasetId(newDatasetId);
    resetAcknowledgementState();
    setCompatibilityChecks([]);
    setSelectedCheckId('');
    setCompatibilityError(null);
    setAnalysisError(null);
  };

  const handleCheckConfigChange = (newCheckId: string) => {
    setSelectedCheckId(newCheckId);
    resetAcknowledgementState();
    setAnalysisError(null);
  };

  const selectedCheck = compatibilityChecks.find((c) => c.id === selectedCheckId) || null;

  const isBlocked = Boolean(
    selectedCheck &&
      (selectedCheck.compatibility.status === 'INCOMPATIBLE' ||
        selectedCheck.compatibility.status === 'UNSUPPORTED_FORMAT' ||
        selectedCheck.compatibility.status === 'INSUFFICIENT_DATA' ||
        selectedCheck.applicability.level === 'MOSTLY_OUTSIDE_REFERENCE_RANGE')
  );

  const requiredWarningCodes: string[] = selectedCheck?.requires_acknowledgement ?? [];
  const missingWarningCodes = requiredWarningCodes.filter(
    (code) => !acknowledgedWarnings.includes(code)
  );
  const allWarningsAcknowledged = missingWarningCodes.length === 0;

  const limitationRequired = selectedCheck
    ? selectedCheck.requires_limitation_acknowledgement !== false
    : true;
  const limitationSatisfied = !limitationRequired || limitationAcknowledged;

  const canStartAnalysis = Boolean(
    selectedDataset &&
      activeVersionId &&
      selectedCheck &&
      !isCheckingCompatibility &&
      !compatibilityError &&
      !isBlocked &&
      allWarningsAcknowledged &&
      limitationSatisfied &&
      !isAnalyzing
  );

  const toggleWarningAcknowledgement = (code: string) => {
    setAnalysisError(null);
    setAcknowledgedWarnings((prev) =>
      prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code]
    );
  };

  const formatProfileLabel = (check: CompatibilityCheck) => {
    const cfg = check.profile?.configuration;
    const base =
      cfg === 'WITH_TYPE'
        ? 'Failure Prediction Model (With Product Type L/M/H)'
        : cfg === 'NO_TYPE'
        ? 'Failure Prediction Model (Without Product Type)'
        : `Prediction Model (${cfg || check.profile?.profile_id || 'Standard'})`;
    const statusLabel = check.compatibility.status.replace(/_/g, ' ');
    return `${base} — ${statusLabel}`;
  };

  // Run Analysis Execution Workflow
  const handleRunAnalysis = async () => {
    if (!selectedDataset || !activeVersionId) {
      setAnalysisError('Please select a dataset that has at least one uploaded CSV version.');
      return;
    }

    if (!selectedCheck) {
      setAnalysisError('Compatibility verification must complete before starting analysis.');
      return;
    }

    if (isBlocked) {
      const firstReason = selectedCheck.compatibility.reasons?.[0];
      setAnalysisError(
        firstReason
          ? `${firstReason.message}${firstReason.remedy ? ` Remedy: ${firstReason.remedy}` : ''}`
          : `Dataset compatibility check returned ${selectedCheck.compatibility.status}. Please map columns via the upload wizard.`
      );
      return;
    }

    if (!allWarningsAcknowledged || !limitationSatisfied) {
      const missingParts: string[] = [];
      if (missingWarningCodes.length > 0) {
        missingParts.push(`acknowledge required warning(s): ${missingWarningCodes.join(', ')}`);
      }
      if (!limitationSatisfied) {
        missingParts.push('acknowledge the model limitation statement');
      }
      setAnalysisError(`Cannot start analysis until you ${missingParts.join(' and ')}.`);
      return;
    }

    const userSelectedWarnings = requiredWarningCodes.filter((code) =>
      acknowledgedWarnings.includes(code)
    );

    setIsAnalyzing(true);
    setAnalysisError(null);
    setAnalysisProgress(35);
    setAnalysisStepText('Executing calibrated predictive model...');

    try {
      const runRes = await api.analyses.run(
        selectedCheck.id,
        userSelectedWarnings,
        limitationAcknowledged
      );

      let resultId = runRes.analysis_result_id;
      if (!resultId && runRes.job_id) {
        setAnalysisProgress(60);
        setAnalysisStepText('Waiting for background analysis worker...');
        const completedJob = await api.jobs.pollUntilComplete(runRes.job_id, (job) => {
          if (job.progress_percent) {
            setAnalysisProgress(Math.max(45, Math.min(90, job.progress_percent)));
          }
          if (job.status === 'RETRY_WAIT') {
            setAnalysisStepText(job.user_message || 'Temporary processing delay; waiting for automatic retry...');
          } else if (job.status === 'QUEUED') {
            setAnalysisStepText('Analysis job queued for background worker...');
          } else if (job.current_step) {
            setAnalysisStepText(`Processing analysis (${job.current_step})...`);
          }
        });
        resultId = completedJob.analysis_result_id;
      }

      setAnalysisProgress(85);
      setAnalysisStepText('Loading prediction results and contributing factors...');

      if (resultId) {
        await loadAnalysisResult(resultId, 1);
        setAnalysisProgress(100);
        setAnalysisStepText('Analysis complete!');
        setTimeout(() => {
          setIsAnalyzing(false);
          setActiveStage('results');
        }, 400);
      } else {
        throw new Error('Analysis job completed without producing a result ID.');
      }
    } catch (err: any) {
      console.error('Analysis execution error:', err);
      setAnalysisError(err?.message || 'Analysis failed. Please ensure columns are mapped and values are valid.');
      setIsAnalyzing(false);
    }
  };

  // Extract factor contributions in plain English
  const getContributingFactors = (row: any) => {
    if (!row || !row.feature_attributions) return [];
    const f = row.features || {};
    return Object.entries(row.feature_attributions)
      .map(([featureName, shapVal]) => {
        const val = Number(shapVal);
        const rawVal = f[featureName] !== undefined ? `${f[featureName]}` : '—';
        return {
          name: featureName,
          value: rawVal,
          impact: val,
          increasesRisk: val > 0,
        };
      })
      .sort((a, b) => Math.abs(b.impact) - Math.abs(a.impact));
  };

  // Filter rows for the results table
  const filteredRows = rows.filter((r) => {
    const matchesRisk =
      riskFilter === 'ALL' ||
      (riskFilter === 'HIGH' && r.risk_class === 'HIGH') ||
      (riskFilter === 'MEDIUM' && r.risk_class === 'MEDIUM') ||
      (riskFilter === 'LOW' && r.risk_class === 'LOW');

    const matchesSearch =
      !searchQuery ||
      String(r.row_index).includes(searchQuery) ||
      (r.features && Object.values(r.features).some((v: any) => String(v).includes(searchQuery)));

    return matchesRisk && matchesSearch;
  });

  return (
    <div className="space-y-6 max-w-6xl mx-auto">
      {/* 1. Header with 3 Stage Stepper */}
      <div className="bg-white border border-slate-200/90 rounded-2xl p-6 shadow-xs space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-100 pb-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Activity className="w-5 h-5 text-sky-600" />
              <h1 className="text-xl font-bold text-slate-900 tracking-tight">Predictive Maintenance Analysis</h1>
            </div>
            <p className="text-xs text-slate-500">
              Run calibrated equipment failure predictions and inspect primary contributing factors.
            </p>
          </div>

          {currentResult && (
            <button
              onClick={() => onNavigateToReports && onNavigateToReports()}
              className="border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 font-semibold px-3.5 py-1.5 rounded-xl text-xs transition-colors flex items-center gap-1.5 shrink-0"
            >
              <FileText className="w-3.5 h-3.5 text-slate-500" />
              View Reports
            </button>
          )}
        </div>

        {/* 3 Clear Stepper Buttons */}
        <div className="grid grid-cols-3 gap-2 sm:gap-4">
          <button
            onClick={() => setActiveStage('prepare')}
            className={`p-3 rounded-xl border text-left transition-all ${
              activeStage === 'prepare'
                ? 'bg-sky-50 border-sky-400 text-sky-900 shadow-xs'
                : 'bg-slate-50/70 border-slate-200 text-slate-600 hover:bg-slate-100'
            }`}
          >
            <span className="text-[10px] uppercase font-bold tracking-wider text-slate-400 block">Step 1</span>
            <div className="text-xs font-bold mt-0.5">1. Prepare Dataset</div>
          </button>

          <button
            onClick={() => setActiveStage('analyze')}
            className={`p-3 rounded-xl border text-left transition-all ${
              activeStage === 'analyze'
                ? 'bg-sky-50 border-sky-400 text-sky-900 shadow-xs'
                : 'bg-slate-50/70 border-slate-200 text-slate-600 hover:bg-slate-100'
            }`}
          >
            <span className="text-[10px] uppercase font-bold tracking-wider text-slate-400 block">Step 2</span>
            <div className="text-xs font-bold mt-0.5">2. Run Analysis</div>
          </button>

          <button
            onClick={() => {
              if (currentResult) setActiveStage('results');
            }}
            disabled={!currentResult}
            className={`p-3 rounded-xl border text-left transition-all ${
              activeStage === 'results'
                ? 'bg-sky-50 border-sky-400 text-sky-900 shadow-xs'
                : currentResult
                ? 'bg-slate-50/70 border-slate-200 text-slate-600 hover:bg-slate-100'
                : 'bg-slate-50/40 border-slate-100 text-slate-300 cursor-not-allowed'
            }`}
          >
            <span className="text-[10px] uppercase font-bold tracking-wider text-slate-400 block">Step 3</span>
            <div className="text-xs font-bold mt-0.5">3. Results & Insights</div>
          </button>
        </div>
      </div>

      {/* 2. STEP 1: PREPARE */}
      {activeStage === 'prepare' && (
        <div className="bg-white border border-slate-200/90 rounded-2xl p-6 shadow-xs space-y-6">
          <div className="border-b border-slate-100 pb-3">
            <h2 className="text-base font-bold text-slate-900">Step 1: Select Dataset to Analyze</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Choose the machine operating dataset you wish to evaluate.
            </p>
          </div>

          {loadError && (
            <div role="alert" className="bg-rose-50 border border-rose-200 rounded-xl px-4 py-3 text-xs text-rose-800 font-medium">
              {loadError}
            </div>
          )}

          {loading ? (
            <div className="py-10 text-center text-xs text-slate-500">Loading datasets...</div>
          ) : datasets.length === 0 && !loadError ? (
            <div className="py-10 text-center space-y-3">
              <div className="w-12 h-12 rounded-xl bg-sky-50 border border-sky-100 flex items-center justify-center text-sky-600 mx-auto">
                <UploadCloud className="w-6 h-6" />
              </div>
              <h3 className="text-sm font-bold text-slate-900">No Datasets Available</h3>
              <p className="text-xs text-slate-500 max-w-sm mx-auto">
                You need to upload at least one machine operating dataset before running analysis.
              </p>
              <button
                onClick={() => onOpenUpload && onOpenUpload()}
                className="bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold px-4 py-2 rounded-xl transition-colors shadow-xs"
              >
                Upload Dataset Now
              </button>
            </div>
          ) : datasets.length === 0 ? null : (
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="analysis-machine-select" className="block text-xs font-bold text-slate-700 mb-1.5">
                    Select Machine Asset
                  </label>
                  <select
                    id="analysis-machine-select"
                    aria-label="Select Machine Asset"
                    value={selectedMachineId}
                    onChange={(e) => handleMachineChange(e.target.value)}
                    className="w-full bg-slate-50 border border-slate-300 rounded-xl px-3.5 py-2.5 text-xs text-slate-900 font-medium focus:outline-none focus:border-sky-500 focus:bg-white"
                  >
                    <option value="">All Machines</option>
                    {machines.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name} ({m.asset_tag})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="analysis-dataset-select" className="block text-xs font-bold text-slate-700 mb-1.5">
                    Select Operating Dataset
                  </label>
                  <select
                    id="analysis-dataset-select"
                    aria-label="Select Operating Dataset"
                    value={selectedDatasetId}
                    onChange={(e) => handleDatasetChange(e.target.value)}
                    className="w-full bg-slate-50 border border-slate-300 rounded-xl px-3.5 py-2.5 text-xs text-slate-900 font-medium focus:outline-none focus:border-sky-500 focus:bg-white"
                  >
                    {visibleDatasets.length === 0 ? (
                      <option value="">No datasets for selected machine</option>
                    ) : (
                      visibleDatasets.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name} {d.machine_name ? `— Machine: ${d.machine_name}` : ''} ({new Date(d.created_at).toLocaleDateString()})
                        </option>
                      ))
                    )}
                  </select>
                </div>
              </div>

              {selectedDataset && (
                <div className="p-4 bg-slate-50 border border-slate-200/90 rounded-xl space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      {!activeVersionId || isBlocked || compatibilityError ? (
                        <AlertTriangle className="w-4 h-4 text-amber-600" />
                      ) : (
                        <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                      )}
                      <span className="text-xs font-bold text-slate-900">Dataset Validation Summary</span>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                        !activeVersionId || compatibilityError || isBlocked
                          ? 'bg-rose-50 text-rose-700 border-rose-200'
                          : isCheckingCompatibility
                          ? 'bg-slate-100 text-slate-600 border-slate-200'
                          : selectedCheck?.compatibility.status === 'COMPATIBLE_WITH_WARNINGS'
                          ? 'bg-amber-50 text-amber-800 border-amber-200'
                          : 'bg-emerald-50 text-emerald-700 border-emerald-200'
                      }`}
                    >
                      {!activeVersionId
                        ? 'No CSV Uploaded'
                        : isCheckingCompatibility
                        ? 'Checking Compatibility...'
                        : compatibilityError
                        ? 'Check Failed'
                        : isBlocked
                        ? 'Action Required'
                        : selectedCheck?.compatibility.status === 'COMPATIBLE_WITH_WARNINGS'
                        ? 'Warnings Require Review'
                        : selectedCheck
                        ? 'Compatible'
                        : 'Pending Check'}
                    </span>
                  </div>

                  <p className="text-xs text-slate-600 leading-relaxed">
                    Operating records for <span className="font-semibold text-slate-800">{selectedDataset.machine_name || 'Machine Asset'}</span>. Warnings and model limitations must be reviewed and acknowledged before starting analysis.
                  </p>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1 text-[11px]">
                    <div className="bg-white p-2.5 rounded-lg border border-slate-200">
                      <span className="text-slate-400 block text-[10px]">Dataset Name</span>
                      <span className="font-semibold text-slate-800 truncate block">{selectedDataset.name}</span>
                    </div>
                    <div className="bg-white p-2.5 rounded-lg border border-slate-200">
                      <span className="text-slate-400 block text-[10px]">Compatibility</span>
                      <span className="font-semibold text-slate-800 block">
                        {isCheckingCompatibility
                          ? 'Checking...'
                          : selectedCheck?.compatibility.status || (activeVersionId ? 'Pending' : 'No Upload')}
                      </span>
                    </div>
                    <div className="bg-white p-2.5 rounded-lg border border-slate-200">
                      <span className="text-slate-400 block text-[10px]">Records</span>
                      <span className="font-semibold text-slate-800 block">
                        {selectedDataset.latest_row_count !== undefined
                          ? `${selectedDataset.latest_row_count.toLocaleString()} rows`
                          : '6 Core Parameters'}
                      </span>
                    </div>
                    <div className="bg-white p-2.5 rounded-lg border border-slate-200">
                      <span className="text-slate-400 block text-[10px]">Model Readiness</span>
                      <span className="font-semibold text-sky-700 block">
                        {selectedCheck?.profile?.configuration === 'WITH_TYPE'
                          ? 'With Product Type'
                          : selectedCheck?.profile?.configuration === 'NO_TYPE'
                          ? 'Without Product Type'
                          : 'Calibrated Model Active'}
                      </span>
                    </div>
                  </div>
                </div>
              )}

              <div className="flex justify-end pt-2">
                <button
                  onClick={() => setActiveStage('analyze')}
                  disabled={!selectedDataset}
                  className="bg-sky-600 hover:bg-sky-700 disabled:opacity-40 disabled:cursor-not-allowed text-white font-semibold px-5 py-2.5 rounded-xl text-xs transition-colors flex items-center gap-2 shadow-xs"
                >
                  Continue to Analyze <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* 3. STEP 2: ANALYZE */}
      {activeStage === 'analyze' && (
        <div className="bg-white border border-slate-200/90 rounded-2xl p-6 shadow-xs space-y-6">
          <div className="border-b border-slate-100 pb-3">
            <h2 className="text-base font-bold text-slate-900">Step 2: Run Predictive Analysis</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Execute calibrated failure risk calculations on your selected dataset.
            </p>
          </div>

          {analysisError && (
            <div className="p-3.5 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-700 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-500 shrink-0 mt-0.5" />
              <span>{analysisError}</span>
            </div>
          )}

          {isAnalyzing ? (
            /* Running Progress State */
            <div className="py-10 px-4 text-center space-y-5 max-w-md mx-auto">
              <div className="w-12 h-12 rounded-2xl bg-sky-50 border border-sky-200 flex items-center justify-center text-sky-600 mx-auto animate-pulse">
                <Activity className="w-6 h-6 animate-spin" />
              </div>
              <div className="space-y-1">
                <h3 className="text-sm font-bold text-slate-900">Evaluating Operating Records</h3>
                <p className="text-xs text-slate-500">{analysisStepText}</p>
              </div>
              <div className="w-full bg-slate-100 rounded-full h-2 overflow-hidden">
                <div
                  className="bg-sky-600 h-full rounded-full transition-all duration-300"
                  style={{ width: `${analysisProgress}%` }}
                />
              </div>
              <span className="text-[11px] font-mono text-slate-400 block">{analysisProgress}% Complete</span>
            </div>
          ) : (
            /* Pre-Execution Review, Explicit Acknowledgements, and Start Control */
            <div className="space-y-5 max-w-3xl mx-auto">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 bg-slate-50 border border-slate-200 rounded-xl">
                <div>
                  <div className="text-xs font-bold text-slate-900">
                    Dataset: {selectedDataset?.name || 'No dataset selected'}
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    Machine: {selectedDataset?.machine_name || 'Unassigned'}
                  </div>
                </div>
                {activeVersionId && (
                  <button
                    type="button"
                    onClick={() => evaluateCompatibility(activeVersionId)}
                    disabled={isCheckingCompatibility}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-50 text-xs font-semibold text-slate-700 transition-colors"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isCheckingCompatibility ? 'animate-spin' : ''}`} />
                    {isCheckingCompatibility ? 'Checking Compatibility...' : 'Re-check Compatibility'}
                  </button>
                )}
              </div>

              {!activeVersionId && (
                <div className="p-4 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900 flex items-start gap-2.5">
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-bold">No CSV Version Uploaded</div>
                    <p className="mt-0.5">
                      Please upload and map a CSV dataset version before running analysis.
                    </p>
                  </div>
                </div>
              )}

              {compatibilityError && (
                <div className="p-4 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 flex items-start gap-2.5">
                  <XCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-bold">Compatibility Verification Failed</div>
                    <p className="mt-0.5">{compatibilityError}</p>
                  </div>
                </div>
              )}

              {isCheckingCompatibility && (
                <div className="p-6 bg-slate-50 border border-slate-200 rounded-xl text-center space-y-2">
                  <Activity className="w-5 h-5 text-sky-600 animate-spin mx-auto" />
                  <p className="text-xs font-medium text-slate-600">
                    Evaluating dataset compatibility, operational range applicability, and warnings...
                  </p>
                </div>
              )}

              {!isCheckingCompatibility && selectedCheck && (
                <>
                  {/* Analysis Configuration / Model Selector */}
                  <div>
                    <label htmlFor="analysis-config-select" className="block text-xs font-bold text-slate-700 mb-1.5">
                      Model & Analysis Configuration
                    </label>
                    <select
                      id="analysis-config-select"
                      aria-label="Model & Analysis Configuration"
                      value={selectedCheck.id}
                      onChange={(e) => handleCheckConfigChange(e.target.value)}
                      className="w-full bg-slate-50 border border-slate-300 rounded-xl px-3.5 py-2.5 text-xs text-slate-900 font-medium focus:outline-none focus:border-sky-500 focus:bg-white"
                    >
                      {compatibilityChecks.map((chk) => (
                        <option key={chk.id} value={chk.id}>
                          {formatProfileLabel(chk)}
                        </option>
                      ))}
                    </select>
                  </div>

                  {/* Compatibility & Operational Range Highlights */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    <div className="bg-slate-50 p-3.5 rounded-xl border border-slate-200">
                      <span className="text-slate-500 uppercase font-semibold text-[10px] tracking-wider">
                        Format & Column Compatibility
                      </span>
                      <div className="text-sm font-bold text-slate-900 mt-1 flex items-center gap-1.5">
                        {selectedCheck.compatibility.status === 'COMPATIBLE' ||
                        selectedCheck.compatibility.status === 'COMPATIBLE_WITH_WARNINGS' ? (
                          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                        ) : (
                          <XCircle className="w-4 h-4 text-rose-600 shrink-0" />
                        )}
                        <span>{selectedCheck.compatibility.status}</span>
                      </div>
                    </div>

                    <div className="bg-slate-50 p-3.5 rounded-xl border border-slate-200">
                      <span className="text-slate-500 uppercase font-semibold text-[10px] tracking-wider">
                        Operational Range Applicability
                      </span>
                      <div className="text-sm font-bold text-slate-900 mt-1">
                        {selectedCheck.applicability.level}
                      </div>
                      {typeof selectedCheck.applicability.flagged_row_fraction === 'number' &&
                        selectedCheck.applicability.flagged_row_fraction > 0 && (
                          <span className="text-[11px] text-amber-700 mt-0.5 block">
                            {(selectedCheck.applicability.flagged_row_fraction * 100).toFixed(1)}% of rows lie outside the reference range
                          </span>
                        )}
                    </div>
                  </div>

                  {/* Compatibility Findings & Remedies */}
                  {selectedCheck.compatibility.reasons &&
                    selectedCheck.compatibility.reasons.length > 0 && (
                      <div className="space-y-2">
                        <h3 className="text-xs font-bold text-slate-800 uppercase tracking-wider">
                          Compatibility Findings & Warnings
                        </h3>
                        <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
                          {selectedCheck.compatibility.reasons.map((r, i) => (
                            <div
                              key={`${r.code}-${i}`}
                              className={`p-3 rounded-lg border text-xs space-y-1 ${
                                r.severity === 'ERROR'
                                  ? 'bg-rose-50 border-rose-200 text-rose-800'
                                  : 'bg-amber-50 border-amber-200 text-amber-900'
                              }`}
                            >
                              <div className="font-semibold flex items-center justify-between gap-2">
                                <span>
                                  [{r.code}] {r.message}
                                </span>
                                <span className="font-mono text-[10px] uppercase px-1.5 py-0.5 rounded bg-white border border-current font-bold shrink-0">
                                  {r.severity}
                                </span>
                              </div>
                              {r.remedy && (
                                <div className="text-slate-700 text-[11px]">
                                  <strong className="text-slate-900">Remedy:</strong> {r.remedy}
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                  {isBlocked && (
                    <div className="p-4 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 flex items-start gap-2.5">
                      <XCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                      <div>
                        <div className="font-bold">Analysis Blocked by Compatibility Gate</div>
                        <p className="mt-0.5">
                          Resolve the compatibility or operating-range issues listed above (or select another eligible configuration) before starting analysis.
                        </p>
                      </div>
                    </div>
                  )}

                  {/* Explicit Required Warning Acknowledgements */}
                  {!isBlocked && requiredWarningCodes.length > 0 && (
                    <div className="p-4 bg-amber-50/70 border border-amber-200 rounded-xl space-y-2.5">
                      <div className="text-xs font-bold text-amber-900 uppercase tracking-wider flex items-center gap-1.5">
                        <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                        <span>Required Warning Acknowledgements</span>
                      </div>
                      <div className="space-y-2">
                        {requiredWarningCodes.map((code) => {
                          const matchingReason = selectedCheck.compatibility.reasons?.find(
                            (r) => r.code === code
                          );
                          const isChecked = acknowledgedWarnings.includes(code);
                          return (
                            <label
                              key={code}
                              className="flex items-start gap-2.5 text-xs text-slate-800 cursor-pointer p-2 rounded-lg bg-white/80 border border-amber-200/80 hover:border-amber-400"
                            >
                              <input
                                type="checkbox"
                                checked={isChecked}
                                onChange={() => toggleWarningAcknowledgement(code)}
                                aria-label={`Acknowledge warning ${code}`}
                                className="mt-0.5 rounded border-slate-300 text-sky-600 focus:ring-sky-500"
                              />
                              <div className="space-y-0.5">
                                <span className="font-semibold text-slate-900 block">
                                  I acknowledge warning <span className="font-mono">{code}</span> and accept its operational implications.
                                </span>
                                {matchingReason?.message && (
                                  <span className="text-[11px] text-slate-600 block">
                                    {matchingReason.message}
                                  </span>
                                )}
                              </div>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Explicit Model Limitations Acknowledgement */}
                  {!isBlocked && (
                    <div className="p-4 bg-amber-50 border border-amber-200 rounded-xl space-y-2.5">
                      <div className="text-xs font-bold text-amber-900 uppercase tracking-wider flex items-center gap-1.5">
                        <ShieldCheck className="w-4 h-4 text-amber-700 shrink-0" />
                        <span>Mandatory Model Limitations & Scope Disclosure</span>
                      </div>
                      <p className="text-xs text-amber-900 leading-relaxed font-medium">
                        {selectedCheck.reliability?.statement ||
                          'Reference-dataset-trained model; not validated on your equipment.'}{' '}
                        This is a reference-dataset-trained model. It has not been validated on your equipment. Results are advisory.
                      </p>
                      {(selectedCheck.applicability?.domain_note ||
                        selectedCheck.applicability?.disclaimer) && (
                        <p className="text-[11px] text-amber-800 leading-relaxed">
                          {[selectedCheck.applicability?.domain_note, selectedCheck.applicability?.disclaimer]
                            .filter(Boolean)
                            .join(' ')}
                        </p>
                      )}
                      {limitationRequired && (
                        <label className="flex items-start gap-2.5 text-xs text-slate-800 cursor-pointer pt-1">
                          <input
                            type="checkbox"
                            checked={limitationAcknowledged}
                            onChange={(e) => {
                              setAnalysisError(null);
                              setLimitationAcknowledged(e.target.checked);
                            }}
                            aria-label="Acknowledge model limitations"
                            className="mt-0.5 rounded border-slate-300 text-sky-600 focus:ring-sky-500"
                          />
                          <span className="font-semibold text-amber-950">
                            I have read, understand, and explicitly acknowledge these model limitations.
                          </span>
                        </label>
                      )}
                    </div>
                  )}

                  {/* Validation Status Message for Pending Acknowledgements */}
                  {!isBlocked && (!allWarningsAcknowledged || !limitationSatisfied) && (
                    <div
                      role="status"
                      data-testid="acknowledgement-validation-message"
                      className="p-3.5 bg-amber-50/90 border border-amber-300 rounded-xl text-xs text-amber-950 space-y-1"
                    >
                      <div className="font-bold">
                        Complete all required acknowledgements before starting analysis:
                      </div>
                      <ul className="list-disc pl-5 space-y-0.5 text-[11px]">
                        {missingWarningCodes.map((code) => (
                          <li key={code}>
                            Pending warning acknowledgement: <span className="font-mono font-semibold">{code}</span>
                          </li>
                        ))}
                        {!limitationSatisfied && (
                          <li>Pending acknowledgement: Model limitations disclosure</li>
                        )}
                      </ul>
                    </div>
                  )}

                  {!isBlocked && allWarningsAcknowledged && limitationSatisfied && (
                    <div
                      role="status"
                      className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-xs text-emerald-800 flex items-center gap-2 font-medium"
                    >
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                      <span>All required warnings and model limitations acknowledged. Ready to start analysis.</span>
                    </div>
                  )}
                </>
              )}

              {/* Execution Action Footer */}
              <div className="p-5 bg-slate-50/70 border border-slate-200 rounded-2xl flex flex-col sm:flex-row items-center justify-between gap-4">
                <div className="text-left space-y-0.5">
                  <h3 className="text-sm font-bold text-slate-900">
                    {selectedDataset?.name || 'Dataset'}
                  </h3>
                  <p className="text-xs text-slate-500">
                    Computes calibrated failure risk estimates and primary contributing factors across all rows.
                  </p>
                </div>

                <div className="flex items-center gap-3 w-full sm:w-auto justify-end">
                  {currentResult && (
                    <button
                      type="button"
                      onClick={() => setActiveStage('results')}
                      className="text-xs font-semibold text-slate-600 hover:text-slate-900 flex items-center gap-1"
                    >
                      View Previous Results <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleRunAnalysis}
                    disabled={!canStartAnalysis}
                    className="bg-sky-600 hover:bg-sky-700 disabled:bg-slate-300 disabled:text-slate-500 disabled:cursor-not-allowed text-white font-semibold px-6 py-2.5 rounded-xl text-xs transition-all shadow-sm flex items-center justify-center gap-2"
                  >
                    <Play className="w-4 h-4 fill-current" />
                    Start Analysis
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* 4. STEP 3: RESULTS */}
      {activeStage === 'results' && currentResult && (() => {
        const tau = currentResult.summary?.threshold_used ?? 0.01;
        const highPct = (tau * 100).toFixed(1);
        const medPct = (tau * 50).toFixed(1);
        return (
        <div className="space-y-6">
          {/* Executive Risk Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
            <div className="bg-white border border-slate-200/90 rounded-2xl p-5 shadow-xs">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">Evaluated Records</span>
              <div className="text-2xl font-bold text-slate-900 mt-1">
                {(currentResult.summary?.total_rows ?? 0).toLocaleString()}
              </div>
              <span className="text-[11px] text-slate-500 mt-0.5 block">Total operating points</span>
            </div>

            <div className="bg-white border border-rose-200/90 rounded-2xl p-5 shadow-xs bg-rose-50/20">
              <span className="text-[10px] font-bold uppercase tracking-wider text-rose-600 block">High Risk (p ≥ {highPct}%)</span>
              <div className="text-2xl font-bold text-rose-700 mt-1">
                {(currentResult.summary?.risk_distribution?.HIGH ?? 0).toLocaleString()}
              </div>
              <span className="text-[11px] text-rose-600 mt-0.5 block">Requires inspection</span>
            </div>

            <div className="bg-white border border-amber-200/90 rounded-2xl p-5 shadow-xs bg-amber-50/20">
              <span className="text-[10px] font-bold uppercase tracking-wider text-amber-700 block">Medium Risk ({medPct}% - {highPct}%)</span>
              <div className="text-2xl font-bold text-amber-800 mt-1">
                {(currentResult.summary?.risk_distribution?.MEDIUM ?? 0).toLocaleString()}
              </div>
              <span className="text-[11px] text-amber-600 mt-0.5 block">Elevated monitoring</span>
            </div>

            <div className="bg-white border border-emerald-200/90 rounded-2xl p-5 shadow-xs bg-emerald-50/20">
              <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-700 block">Low Risk (&lt; {medPct}%)</span>
              <div className="text-2xl font-bold text-emerald-800 mt-1">
                {(currentResult.summary?.risk_distribution?.LOW ?? 0).toLocaleString()}
              </div>
              <span className="text-[11px] text-emerald-600 mt-0.5 block">Normal operation</span>
            </div>
          </div>

          {/* Operational Decision Guidance Disclaimer */}
          <div className="bg-sky-50 border border-sky-100 rounded-2xl p-4 text-xs text-sky-900 flex items-start gap-3">
            <Info className="w-4 h-4 text-sky-600 shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              <span className="font-bold">Operational Guidance:</span>
              <p className="text-sky-800 leading-relaxed">
                Risk categories reflect cost-optimized decision threshold bands calibrated to an asymmetric 50:1 missed-failure to false-alarm cost ratio. Estimated probabilities are advisory indicators with no implied time horizon.
              </p>
            </div>
          </div>

          {/* Machine Operating Records Table */}
          <div className="bg-white border border-slate-200/90 rounded-2xl shadow-xs overflow-hidden">
            <div className="p-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-0.5">
                <h3 className="text-sm font-bold text-slate-900">Machine Operating Records & Predictions</h3>
                <p className="text-xs text-slate-500">
                  Showing evaluated records with estimated failure risk and primary contributing factors.
                </p>
              </div>

              {/* Filters */}
              <div className="flex items-center gap-2">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2" />
                  <input
                    type="text"
                    placeholder="Search records..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className="bg-slate-50 border border-slate-200 rounded-lg pl-8 pr-2.5 py-1 text-xs text-slate-800 placeholder-slate-400 focus:outline-none focus:border-sky-500"
                  />
                </div>

                <select
                  value={riskFilter}
                  onChange={(e: any) => setRiskFilter(e.target.value)}
                  className="bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1 text-xs text-slate-800 font-medium focus:outline-none focus:border-sky-500"
                >
                  <option value="ALL">All Risk Bands</option>
                  <option value="HIGH">High Risk (≥ {highPct}%)</option>
                  <option value="MEDIUM">Medium Risk ({medPct}%-{highPct}%)</option>
                  <option value="LOW">Low Risk (&lt; {medPct}%)</option>
                </select>
              </div>
            </div>

            <div className="overflow-x-auto max-h-96">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50/75 border-b border-slate-200 text-slate-600 font-semibold text-[11px]">
                    <th className="py-2.5 px-4">Record ID</th>
                    <th className="py-2.5 px-4">Estimated Risk</th>
                    <th className="py-2.5 px-4">Risk Category</th>
                    <th className="py-2.5 px-4">Primary Contributing Factor</th>
                    <th className="py-2.5 px-4 text-right">Factors</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-mono text-[11px]">
                  {filteredRows.slice(0, 50).map((r) => {
                    const factors = getContributingFactors(r);
                    const topFactor = factors[0];
                    const probPercent = (r.failure_probability * 100).toFixed(2);

                    return (
                      <tr key={r.row_index} className="hover:bg-slate-50/50">
                        <td className="py-2.5 px-4 font-bold text-slate-800">
                          #{r.row_index}
                        </td>

                        <td className="py-2.5 px-4 font-bold">
                          {r.risk_class === 'HIGH' ? (
                            <span className="text-rose-700">{probPercent}%</span>
                          ) : r.risk_class === 'MEDIUM' ? (
                            <span className="text-amber-700">{probPercent}%</span>
                          ) : (
                            <span className="text-emerald-700">{probPercent}%</span>
                          )}
                        </td>

                        <td className="py-2.5 px-4">
                          {r.risk_class === 'HIGH' ? (
                            <span className="px-2 py-0.5 rounded-full font-semibold text-[10px] bg-rose-50 text-rose-700 border border-rose-200">
                              HIGH RISK
                            </span>
                          ) : r.risk_class === 'MEDIUM' ? (
                            <span className="px-2 py-0.5 rounded-full font-semibold text-[10px] bg-amber-50 text-amber-800 border border-amber-200">
                              MEDIUM RISK
                            </span>
                          ) : (
                            <span className="px-2 py-0.5 rounded-full font-semibold text-[10px] bg-emerald-50 text-emerald-700 border border-emerald-200">
                              LOW RISK
                            </span>
                          )}
                        </td>

                        <td className="py-2.5 px-4 font-sans text-slate-700">
                          {topFactor ? (
                            <span className="inline-flex items-center gap-1 text-slate-800 font-medium">
                              {topFactor.name} ({topFactor.value})
                            </span>
                          ) : (
                            'Normal readings'
                          )}
                        </td>

                        <td className="py-2.5 px-4 text-right">
                          <button
                            onClick={() => setSelectedRowForFactors(r)}
                            className="px-2.5 py-1 rounded-lg border border-slate-200 hover:border-sky-500 hover:bg-sky-50 text-sky-700 font-sans text-[11px] font-semibold transition-colors"
                          >
                            Inspect Factors
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="flex items-center justify-between px-4 py-3 border-t border-slate-100 bg-slate-50/50 text-xs text-slate-600">
              <span>
                Page {page} of {totalPages} ({totalRowCount.toLocaleString()} total records)
              </span>
              <div className="flex items-center gap-2">
                <button
                  disabled={page <= 1}
                  onClick={() => selectedAnalysisId && loadAnalysisResult(selectedAnalysisId, page - 1)}
                  className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 text-xs font-medium"
                >
                  Previous
                </button>
                <button
                  disabled={page >= totalPages}
                  onClick={() => selectedAnalysisId && loadAnalysisResult(selectedAnalysisId, page + 1)}
                  className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 text-xs font-medium"
                >
                  Next
                </button>
              </div>
            </div>
          </div>

          {/* 5. Progressive Disclosure: Expandable "Technical Details" */}
          <div className="bg-white border border-slate-200/90 rounded-2xl shadow-xs overflow-hidden">
            <button
              onClick={() => setShowTechnicalDetails(!showTechnicalDetails)}
              className="w-full p-4 flex items-center justify-between text-left hover:bg-slate-50/60 transition-colors"
            >
              <div className="flex items-center gap-2">
                <Shield className="w-4 h-4 text-sky-600" />
                <span className="text-xs font-bold text-slate-900">
                  Technical Details & Model Governance
                </span>
                <span className="text-[10px] bg-slate-100 text-slate-600 px-2 py-0.5 rounded-full font-medium">
                  Production Model • Calibrated Ensemble
                </span>
              </div>
              <div className="flex items-center gap-1 text-xs font-medium text-slate-500">
                <span>{showTechnicalDetails ? 'Collapse Details' : 'Expand Details'}</span>
                {showTechnicalDetails ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
              </div>
            </button>

            {showTechnicalDetails && (
              <div className="p-5 border-t border-slate-100 bg-slate-50/50 space-y-4 text-xs">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="p-3.5 bg-white rounded-xl border border-slate-200">
                    <span className="text-[10px] uppercase font-bold text-slate-400 block">Model Validation Results</span>
                    <div className="font-bold text-slate-900 mt-1">Average Precision: 76.2%</div>
                    <span className="text-[11px] text-slate-500">Stratified Cross-Validation Benchmark (N=8,000)</span>
                  </div>

                  <div className="p-3.5 bg-white rounded-xl border border-slate-200">
                    <span className="text-[10px] uppercase font-bold text-slate-400 block">Calibrated Decision Threshold</span>
                    <div className="font-bold text-slate-900 mt-1">High Risk: ≥ {highPct}% Probability</div>
                    <span className="text-[11px] text-slate-500">Optimized for 50:1 false-negative cost balance</span>
                  </div>

                  <div className="p-3.5 bg-white rounded-xl border border-slate-200">
                    <span className="text-[10px] uppercase font-bold text-slate-400 block">Explanation Method</span>
                    <div className="font-bold text-slate-900 mt-1">Additive Factor Attribution</div>
                    <span className="text-[11px] text-slate-500">Per-record contributing factor breakdown</span>
                  </div>
                </div>

                <div className="text-[11px] text-slate-500 leading-relaxed">
                  Prediction Model: <span className="font-medium text-slate-700">Calibrated Production Classifier</span> • Monitored Machine Asset: <span className="font-mono text-slate-700">{machines.find((m) => m.id === currentResult.machine_id)?.name || currentResult.machine_id}</span>
                </div>
              </div>
            )}
          </div>
        </div>
        );
      })()}

      {/* 6. Factor Inspection Modal */}
      {selectedRowForFactors && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4 z-50 overflow-y-auto">
          <div className="bg-white border border-slate-200 rounded-2xl max-w-lg w-full p-6 shadow-2xl space-y-4 my-8">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-sky-600" />
                  Factors Influencing Prediction (Record #{selectedRowForFactors.row_index})
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Failure probability: <span className="font-bold text-slate-800">{(selectedRowForFactors.failure_probability * 100).toFixed(2)}%</span> ({selectedRowForFactors.risk_class} RISK)
                </p>
              </div>
              <button
                onClick={() => setSelectedRowForFactors(null)}
                className="p-1 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-2.5">
              <span className="text-xs font-bold text-slate-700 block">Top Contributing Factors</span>
              {getContributingFactors(selectedRowForFactors).map((factor, idx) => {
                const impactWidth = Math.min(Math.abs(factor.impact) * 80 + 10, 100);
                return (
                  <div key={idx} className="p-3 bg-slate-50 rounded-xl border border-slate-200/80 space-y-1.5 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-slate-900">{factor.name}</span>
                      <span className="font-mono font-semibold text-slate-700">{factor.value}</span>
                    </div>

                    <div className="flex items-center gap-2">
                      <div className="flex-1 bg-slate-200 rounded-full h-1.5 overflow-hidden">
                        <div
                          className={`h-full rounded-full ${factor.increasesRisk ? 'bg-rose-500' : 'bg-emerald-500'}`}
                          style={{ width: `${impactWidth}%` }}
                        />
                      </div>
                      <span className={`text-[10px] font-semibold shrink-0 ${factor.increasesRisk ? 'text-rose-700' : 'text-emerald-700'}`}>
                        {factor.increasesRisk ? '+ Risk Factor' : '- Normal'}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="flex justify-end pt-2 border-t border-slate-100">
              <button
                onClick={() => setSelectedRowForFactors(null)}
                className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold transition-colors"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default AnalysisView;
