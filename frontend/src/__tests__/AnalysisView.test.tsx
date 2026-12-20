import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AnalysisView } from '../components/AnalysisView';
import { api, CompatibilityCheck, AnalysisResult, Machine, DatasetItem } from '../api';

vi.mock('../api', () => ({
  api: {
    machines: {
      list: vi.fn(),
    },
    datasets: {
      listForMachine: vi.fn(),
    },
    compatibility: {
      runChecks: vi.fn(),
    },
    analyses: {
      run: vi.fn(),
      get: vi.fn(),
      getRows: vi.fn(),
    },
    jobs: {
      pollUntilComplete: vi.fn(),
    },
  },
}));

const mockedMachines: Machine[] = [
  {
    id: 'm-1',
    asset_tag: 'CNC-01',
    name: 'CNC Mill 01',
    category_code: 'GENERAL_MACHINE_TOOL',
    plant_id: 'plant-1',
    created_at: '2026-01-01T00:00:00Z',
  },
  {
    id: 'm-2',
    asset_tag: 'LATHE-02',
    name: 'Lathe 02',
    category_code: 'GENERAL_MACHINE_TOOL',
    plant_id: 'plant-1',
    created_at: '2026-01-02T00:00:00Z',
  },
];

const datasetsByMachine: Record<string, DatasetItem[]> = {
  'm-1': [
    {
      id: 'ds-1',
      machine_id: 'm-1',
      name: 'CNC Batch A',
      dataset_type: 'TABULAR_OPERATING_STATE',
      created_at: '2026-01-10T00:00:00Z',
      current_version_id: 'ver-1',
      latest_status: 'VALIDATED',
      latest_row_count: 100,
    },
  ],
  'm-2': [
    {
      id: 'ds-2',
      machine_id: 'm-2',
      name: 'Lathe Batch B',
      dataset_type: 'TABULAR_OPERATING_STATE',
      created_at: '2026-01-11T00:00:00Z',
      current_version_id: 'ver-2',
      latest_status: 'VALIDATED',
      latest_row_count: 250,
    },
  ],
};

function makeCheck(overrides: Partial<CompatibilityCheck> = {}): CompatibilityCheck {
  return {
    id: 'chk-with-type',
    dataset_version_id: 'ver-1',
    machine_id: 'm-1',
    profile: {
      id: 'prof-1',
      profile_id: 'ai4i_failure_with_type',
      version: '1.0.0',
      pipeline: 'A',
      configuration: 'WITH_TYPE',
    },
    compatibility: {
      status: 'COMPATIBLE_WITH_WARNINGS',
      reasons: [
        {
          code: 'W_TYPE_SEMANTICS_ASSERTED',
          severity: 'WARNING',
          message: 'User asserted that column represents AI4I-style quality variant semantics (L/M/H).',
          remedy: 'Verify product type meanings correspond to manufacturing variants.',
        },
        {
          code: 'W_OOD',
          severity: 'WARNING',
          observed: '8.0% rows outside reference range',
          message: 'A fraction of rows lie outside the training reference distribution.',
          remedy: 'Acknowledge the out-of-distribution warning before running analysis.',
        },
      ],
    },
    applicability: {
      level: 'PARTLY_OUTSIDE_REFERENCE_RANGE',
      flagged_row_fraction: 0.08,
      per_feature: { torque: 0.08 },
      domain_note: 'Model trained on AI4I 2020 synthetic data; your machine and operating conditions may differ.',
      disclaimer: 'This level is a warning mechanism, not evidence that predictions are reliable or unreliable.',
    },
    reliability: {
      tier: 'REFERENCE_ONLY',
      statement: 'Reference-dataset-trained model; not validated on your equipment.',
    },
    requires_acknowledgement: ['W_TYPE_SEMANTICS_ASSERTED', 'W_OOD'],
    requires_limitation_acknowledgement: true,
    created_at: '2026-01-10T00:00:00Z',
    ...overrides,
  };
}

const mockAnalysisResult: AnalysisResult = {
  id: 'res-1',
  machine_id: 'm-1',
  pipeline: 'A',
  configuration: 'WITH_TYPE',
  result_version: 1,
  is_latest: true,
  provenance: {
    dataset: { id: 'ver-1', name: 'CNC Batch A', version: 1, provenance: 'CUSTOMER' },
    profile: 'ai4i_failure_with_type@1.0.0',
    model: {
      registry_name: 'ai4i_failure_clf_typed',
      version: '3.0.0',
      training_domain: 'REFERENCE_DATASET',
      trained_on: 'AI4I 2020 (synthetic)',
    },
    computed_at: '2026-01-10T00:05:00Z',
  },
  trust: {
    compatibility: 'COMPATIBLE_WITH_WARNINGS',
    applicability: 'PARTLY_OUTSIDE_REFERENCE_RANGE',
    reliability_tier: 'REFERENCE_ONLY',
    label: 'Reference-dataset-trained model – not validated on your equipment',
  },
  semantics: 'Reference-calibrated failure probability for the supplied operating state; no time horizon is implied.',
  evaluation_sections: {
    reference_dataset_evaluation: { model_card_uri: 'docs/model_cards/ai4i_failure_clf_typed.md' },
    customer_specific_validation: null,
  },
  summary: {
    total_rows: 100,
    predicted_failures: 3,
    failure_rate: 0.03,
    mean_failure_probability: 0.015,
    threshold_used: 0.01,
    risk_distribution: { LOW: 90, MEDIUM: 7, HIGH: 3 },
  },
  ood_summary: {
    total_rows: 100,
    flagged_rows: 8,
    flagged_fraction: 0.08,
    per_feature: { torque: 0.08 },
  },
  limitations: ['Reference model only.'],
  explanation_disclaimer: 'Feature attributions describe model behaviour, not physical causation.',
  created_at: '2026-01-10T00:05:00Z',
};

describe('AnalysisView explicit warning and limitation acknowledgements', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.machines.list).mockResolvedValue(mockedMachines);
    vi.mocked(api.datasets.listForMachine).mockImplementation(async (mId: string) => datasetsByMachine[mId] || []);
    vi.mocked(api.analyses.get).mockResolvedValue(mockAnalysisResult);
    vi.mocked(api.analyses.getRows).mockResolvedValue({
      analysis_id: 'res-1',
      total_rows: 100,
      filtered_rows: 100,
      page: 1,
      page_size: 50,
      total_pages: 2,
      rows: [
        {
          row_index: 1,
          failure_probability: 0.42,
          risk_class: 'HIGH',
          ood_warning: false,
          features: { torque: 68.4 },
          feature_attributions: { torque: 0.35 },
        },
      ],
      top_rows: [],
    });
  });

  async function renderAndGoToAnalyzeStage(user: ReturnType<typeof userEvent.setup>) {
    render(<AnalysisView />);
    const continueBtn = await screen.findByRole('button', { name: /continue to analyze/i });
    await user.click(continueBtn);
    await screen.findByRole('button', { name: /start analysis/i });
  }

  it('displays warnings and limitations, keeps Start Analysis disabled, and lists missing acknowledgements', async () => {
    const user = userEvent.setup();
    vi.mocked(api.compatibility.runChecks).mockResolvedValue([makeCheck()]);

    await renderAndGoToAnalyzeStage(user);

    const startBtn = screen.getByRole('button', { name: /start analysis/i });
    expect(startBtn).toBeDisabled();

    // Verify all warnings & limitations are shown before execution
    expect(screen.getByText(/Required Warning Acknowledgements/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Acknowledge warning W_TYPE_SEMANTICS_ASSERTED/i)).not.toBeChecked();
    expect(screen.getByLabelText(/Acknowledge warning W_OOD/i)).not.toBeChecked();
    expect(screen.getByLabelText(/Acknowledge model limitations/i)).not.toBeChecked();
    expect(screen.getByText(/Reference-dataset-trained model; not validated on your equipment/i)).toBeInTheDocument();

    // Verify validation message explicitly explains everything still missing
    const validationBox = screen.getByTestId('acknowledgement-validation-message');
    expect(within(validationBox).getByText(/W_TYPE_SEMANTICS_ASSERTED/)).toBeInTheDocument();
    expect(within(validationBox).getByText(/W_OOD/)).toBeInTheDocument();
    expect(within(validationBox).getByText(/Model limitations disclosure/i)).toBeInTheDocument();

    // Check only one warning -> request still blocked and remaining items stay listed
    await user.click(screen.getByLabelText(/Acknowledge warning W_TYPE_SEMANTICS_ASSERTED/i));
    expect(startBtn).toBeDisabled();
    expect(within(screen.getByTestId('acknowledgement-validation-message')).queryByText(/W_TYPE_SEMANTICS_ASSERTED/)).not.toBeInTheDocument();
    expect(within(screen.getByTestId('acknowledgement-validation-message')).getByText(/W_OOD/)).toBeInTheDocument();
    expect(within(screen.getByTestId('acknowledgement-validation-message')).getByText(/Model limitations disclosure/i)).toBeInTheDocument();

    // Clicking disabled button must NOT send analysis request
    await user.click(startBtn);
    expect(api.analyses.run).not.toHaveBeenCalled();
  });

  it('does not send analysis request if only warnings are checked without model limitations', async () => {
    const user = userEvent.setup();
    vi.mocked(api.compatibility.runChecks).mockResolvedValue([makeCheck()]);

    await renderAndGoToAnalyzeStage(user);

    await user.click(screen.getByLabelText(/Acknowledge warning W_TYPE_SEMANTICS_ASSERTED/i));
    await user.click(screen.getByLabelText(/Acknowledge warning W_OOD/i));

    const startBtn = screen.getByRole('button', { name: /start analysis/i });
    expect(startBtn).toBeDisabled();
    expect(screen.getByTestId('acknowledgement-validation-message')).toHaveTextContent(/Model limitations disclosure/i);

    await user.click(startBtn);
    expect(api.analyses.run).not.toHaveBeenCalled();
  });

  it('sends only user-selected acknowledgements and displays results on completion', async () => {
    const user = userEvent.setup();
    vi.mocked(api.compatibility.runChecks).mockResolvedValue([makeCheck()]);
    vi.mocked(api.analyses.run).mockResolvedValue({
      job_id: 'job-1',
      status: 'QUEUED',
      analysis_result_id: undefined,
    });
    vi.mocked(api.jobs.pollUntilComplete).mockResolvedValue({
      id: 'job-1',
      job_type: 'RUN_ANALYSIS',
      status: 'SUCCEEDED',
      progress_percent: 100,
      current_step: 'Complete',
      analysis_result_id: 'res-1',
      created_at: '2026-01-10T00:01:00Z',
    });

    await renderAndGoToAnalyzeStage(user);

    await user.click(screen.getByLabelText(/Acknowledge warning W_TYPE_SEMANTICS_ASSERTED/i));
    await user.click(screen.getByLabelText(/Acknowledge warning W_OOD/i));
    await user.click(screen.getByLabelText(/Acknowledge model limitations/i));

    const startBtn = screen.getByRole('button', { name: /start analysis/i });
    expect(startBtn).toBeEnabled();

    await user.click(startBtn);

    await waitFor(() => {
      expect(api.analyses.run).toHaveBeenCalledTimes(1);
    });
    expect(api.analyses.run).toHaveBeenCalledWith(
      'chk-with-type',
      ['W_TYPE_SEMANTICS_ASSERTED', 'W_OOD'],
      true
    );

    // Wait for polling and transition to Results stage
    await screen.findByText(/Machine Operating Records & Predictions/i, {}, { timeout: 2500 });
    expect(screen.getByText(/42\.00%/)).toBeInTheDocument();
  });

  it('resets acknowledgements when changing model configuration or dataset or machine', async () => {
    const user = userEvent.setup();

    const withTypeCheck = makeCheck();
    const noTypeCheck = makeCheck({
      id: 'chk-no-type',
      profile: {
        id: 'prof-2',
        profile_id: 'ai4i_failure_no_type',
        version: '1.0.0',
        pipeline: 'A',
        configuration: 'NO_TYPE',
      },
      compatibility: {
        status: 'COMPATIBLE_WITH_WARNINGS',
        reasons: [
          {
            code: 'W_OOD',
            severity: 'WARNING',
            message: 'A fraction of rows lie outside the training reference distribution.',
          },
        ],
      },
      requires_acknowledgement: ['W_OOD'],
    });

    const machine2Check = makeCheck({
      id: 'chk-ver2',
      dataset_version_id: 'ver-2',
      machine_id: 'm-2',
      compatibility: { status: 'COMPATIBLE', reasons: [] },
      applicability: {
        level: 'IN_REFERENCE_RANGE',
        flagged_row_fraction: 0,
        per_feature: {},
        domain_note: 'Reference note',
        disclaimer: 'Reference disclaimer',
      },
      requires_acknowledgement: [],
    });

    vi.mocked(api.compatibility.runChecks).mockImplementation(async (vid: string) => {
      if (vid === 'ver-1') return [withTypeCheck, noTypeCheck];
      return [machine2Check];
    });

    await renderAndGoToAnalyzeStage(user);

    // Complete all acknowledgements for WITH_TYPE
    await user.click(screen.getByLabelText(/Acknowledge warning W_TYPE_SEMANTICS_ASSERTED/i));
    await user.click(screen.getByLabelText(/Acknowledge warning W_OOD/i));
    await user.click(screen.getByLabelText(/Acknowledge model limitations/i));
    expect(screen.getByRole('button', { name: /start analysis/i })).toBeEnabled();

    // 1. Switch model/analysis configuration -> acknowledgements must reset
    const configSelect = screen.getByLabelText(/Model & Analysis Configuration/i);
    await user.selectOptions(configSelect, 'chk-no-type');

    expect(screen.getByLabelText(/Acknowledge warning W_OOD/i)).not.toBeChecked();
    expect(screen.getByLabelText(/Acknowledge model limitations/i)).not.toBeChecked();
    expect(screen.getByRole('button', { name: /start analysis/i })).toBeDisabled();

    // Re-check for NO_TYPE
    await user.click(screen.getByLabelText(/Acknowledge warning W_OOD/i));
    await user.click(screen.getByLabelText(/Acknowledge model limitations/i));
    expect(screen.getByRole('button', { name: /start analysis/i })).toBeEnabled();

    // 2. Switch machine / dataset in Step 1 -> acknowledgements must reset
    await user.click(screen.getByRole('button', { name: /1\. Prepare Dataset/i }));
    const machineSelect = screen.getByLabelText(/Select Machine Asset/i);
    await user.selectOptions(machineSelect, 'm-2');

    await user.click(screen.getByRole('button', { name: /Continue to Analyze/i }));
    await screen.findByText(/chk-ver2|IN_REFERENCE_RANGE/i);

    const limCheckbox = screen.getByLabelText(/Acknowledge model limitations/i);
    expect(limCheckbox).not.toBeChecked();
    expect(screen.getByRole('button', { name: /start analysis/i })).toBeDisabled();
  });

  it('keeps Start Analysis disabled for incompatible datasets and surfaces backend rejection cleanly', async () => {
    const user = userEvent.setup();
    vi.mocked(api.compatibility.runChecks).mockResolvedValue([
      makeCheck({
        id: 'chk-blocked',
        compatibility: {
          status: 'INCOMPATIBLE',
          reasons: [
            {
              code: 'E_MISSING_FEATURE',
              severity: 'ERROR',
              message: "Required feature 'torque' is not mapped.",
              remedy: 'Map a dataset column to torque.',
            },
          ],
        },
        requires_acknowledgement: [],
      }),
    ]);

    await renderAndGoToAnalyzeStage(user);

    expect(screen.getByText(/Analysis Blocked by Compatibility Gate/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /start analysis/i })).toBeDisabled();
    expect(api.analyses.run).not.toHaveBeenCalled();

    // Also verify backend 422 rejection is displayed clearly if triggered on a valid check
    vi.mocked(api.compatibility.runChecks).mockResolvedValue([
      makeCheck({
        id: 'chk-backend-reject',
        compatibility: { status: 'COMPATIBLE', reasons: [] },
        applicability: {
          level: 'IN_REFERENCE_RANGE',
          flagged_row_fraction: 0,
          per_feature: {},
          domain_note: 'Note',
          disclaimer: 'Disclaimer',
        },
        requires_acknowledgement: [],
      }),
    ]);
    vi.mocked(api.analyses.run).mockRejectedValue({
      code: 'LIMITATIONS_NOT_ACKNOWLEDGED',
      message: 'Reference model limitation must be explicitly acknowledged.',
    });

    await user.click(screen.getByRole('button', { name: /Re-check Compatibility/i }));
    await user.click(await screen.findByLabelText(/Acknowledge model limitations/i));
    await user.click(screen.getByRole('button', { name: /start analysis/i }));

    expect(
      await screen.findByText(/Reference model limitation must be explicitly acknowledged\./i)
    ).toBeInTheDocument();
  });
});
