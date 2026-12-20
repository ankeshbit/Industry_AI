# INDUSTRIA AI — Independent QA & Release Readiness Report

**Audit Role:** Independent QA & Release Engineer  
**Date:** 2026-12-19  
**Release Recommendation:** **HOLD / NO-GO FOR PRODUCTION RELEASE** (Blocked by 2 failing backend tests, unverified Docker build & browser E2E runtime, and unresolved frontend/API integration & UI terminology defects)

---

## 1. All Discovered Bugs

### A. Blocking & Integration Bugs (Backend / Test Suite / API Contracts)
1. **Stale Regression Assertion vs. Updated Model Evaluations (`test_models_endpoint_matches_model_cards`):**
   - **Location:** [backend/tests/test_bugfix_regressions.py](file:///c:/Users/ankes/OneDrive/Desktop/Industry_AI/backend/tests/test_bugfix_regressions.py#L299-L309), [backend/app/seed.py](file:///c:/Users/ankes/OneDrive/Desktop/Industry_AI/backend/app/seed.py#L112-L131)
   - **Details:** `seed.py` seeds Stage 3 v3.0.0 evaluation metrics (`NO_TYPE` PR-AUC `0.7382`, ROC-AUC `0.9716`; `WITH_TYPE` PR-AUC `0.7617`), while `test_models_endpoint_matches_model_cards` asserts old v1.0.0 baseline metrics (`0.7734`, `0.9763`, `0.7753`), failing with `AssertionError: 0.7382 == 0.7734`.
2. **Broken & Unisolated Supabase Provisioning Test (`test_supabase_token_auto_provisioning_and_auth`):**
   - **Location:** [backend/tests/test_supabase_auth.py](file:///c:/Users/ankes/OneDrive/Desktop/Industry_AI/backend/tests/test_supabase_auth.py#L23-L98), [backend/app/api/deps.py](file:///c:/Users/ankes/OneDrive/Desktop/Industry_AI/backend/app/api/deps.py#L120-L126)
   - **Details:** `test_supabase_auth.py` instantiates `TestClient(app)` directly against the `.env` Neon PostgreSQL database instead of the isolated `conftest.py` `client` fixture, and expects HTTP `200` when `MULTI_ORG_ENABLED=False` and organisations already exist. Hardened `deps.py` intentionally enforces `403 MULTI_ORG_DISABLED`, causing the test to fail (`assert 403 == 200`).
3. **`GET /api/v1/machines/{id}/datasets` Omits `machine_id` and `current_version_id`:**
   - **Location:** [backend/app/api/datasets.py](file:///c:/Users/ankes/OneDrive/Desktop/Industry_AI/backend/app/api/datasets.py#L60-L89)
   - **Details:** Returns only `id`, `name`, `description`, `dataset_type`, `versions_count`, and `created_at`.
   - **Downstream Impact:**
     - [frontend/src/components/DatasetsView.tsx](file:///c:/Users/ankes/OneDrive/Desktop/Industry_AI/frontend/src/components/DatasetsView.tsx#L125): Filtering by machine (`ds.machine_id === selectedMachineId`) always yields zero matches because `ds.machine_id` is `undefined`.
     - [frontend/src/components/DatasetsView.tsx](file:///c:/Users/ankes/OneDrive/Desktop/Industry_AI/frontend/src/components/DatasetsView.tsx#L320) & [frontend/src/components/AnalysisView.tsx](file:///c:/Users/ankes/OneDrive/Desktop/Industry_AI/frontend/src/components/AnalysisView.tsx#L131): `ds.current_version_id || ds.id` falls back to passing `dataset.id` instead of a `dataset_version_id` to `/dataset-versions/{vid}/preview` and `/dataset-versions/{vid}/compatibility-checks`, producing HTTP `404 Dataset version not found`.
4. **Incorrect Sample CSV Template Profile ID in Frontend:**
   - **Location:** [frontend/src/components/DashboardView.tsx](file:///c:/Users/ankes/OneDrive/Desktop/Industry_AI/frontend/src/components/DashboardView.tsx#L87), [frontend/src/components/DatasetsView.tsx](file:///c:/Users/ankes/OneDrive/Desktop/Industry_AI/frontend/src/components/DatasetsView.tsx#L94), [backend/app/api/models.py](file:///c:/Users/ankes/OneDrive/Desktop/Industry_AI/backend/app/api/models.py#L69-L74)
   - **Details:** Both views call `api.models.getTemplate('AI4I_2020_PREDICTIVE_MAINTENANCE')`, whereas seeded `PipelineProfile.profile_id` values are `ai4i_failure_no_type` and `ai4i_failure_with_type`, causing HTTP `404 Pipeline profile not found`.
5. **Frontend Does Not Poll Background Jobs When `JOB_EXECUTION_MODE != "inline"`:**
   - **Location:** [frontend/src/components/AnalysisView.tsx](file:///c:/Users/ankes/OneDrive/Desktop/Industry_AI/frontend/src/components/AnalysisView.tsx#L161-L171), [frontend/src/components/CompatibilityModal.tsx](file:///c:/Users/ankes/OneDrive/Desktop/Industry_AI/frontend/src/components/CompatibilityModal.tsx#L38-L43)
   - **Details:** Both components expect `analysis_result_id` synchronously from `POST /api/v1/analyses` (`202 Accepted`) and throw an error when `analysis_result_id` is `null` instead of polling `GET /api/v1/jobs/{id}` via `api.jobs.get()`.
6. **Dataset-to-Analysis Navigation & Matching Bugs:**
   - **Location:** [frontend/src/App.tsx](file:///c:/Users/ankes/OneDrive/Desktop/Industry_AI/frontend/src/App.tsx#L244-L246), [frontend/src/components/DatasetsView.tsx](file:///c:/Users/ankes/OneDrive/Desktop/Industry_AI/frontend/src/components/DatasetsView.tsx#L63-L73)
   - **Details:** `App.tsx` ignores `datasetId` in `onNavigateToAnalysis`; `DatasetsView.tsx` checks `a.provenance?.dataset?.id === ds.id` (where backend returns `dataset_version_id`, not `dataset.id`) and falls back to `|| a.machine_id === m.id`, falsely marking unanalyzed datasets on the same machine as `Analyzed`. `DatasetsView.tsx` also hardcodes the validation status badge as `Compatible` (line 300).
7. **Incomplete Customer-Facing UI Terminology Removal & Formatting Defects:**
   - **Location:**
     - [frontend/src/App.tsx](file:///c:/Users/ankes/OneDrive/Desktop/Industry_AI/frontend/src/App.tsx#L157): `"Initializing INDUSTRIA AI workspace & Neon DB connection..."`
     - [frontend/src/App.tsx](file:///c:/Users/ankes/OneDrive/Desktop/Industry_AI/frontend/src/App.tsx#L277-L279): Footer exposes `"Authoritative PRD v1.2"` and `"Stage 3 Validated • Pure Software Modular Monolith"`.
     - [frontend/src/App.tsx](file:///c:/Users/ankes/OneDrive/Desktop/Industry_AI/frontend/src/App.tsx#L301): Modal exposes `"Active machines only (AC-MM-2)."`.
     - [frontend/src/components/AuthModal.tsx](file:///c:/Users/ankes/OneDrive/Desktop/Industry_AI/frontend/src/components/AuthModal.tsx#L79): Exposes `"(MS1)"` in registration error message.
     - [frontend/src/components/DatasetUploadWizard.tsx](file:///c:/Users/ankes/OneDrive/Desktop/Industry_AI/frontend/src/components/DatasetUploadWizard.tsx#L128-L244): Uses `"AI4I Benchmark Sample Ingestion"`, `"Dataset Ingestion & Client Preview"`, and `"Canonical Schema Alignment"`.
     - [frontend/src/components/AnalysisView.tsx](file:///c:/Users/ankes/OneDrive/Desktop/Industry_AI/frontend/src/components/AnalysisView.tsx#L498): Renders raw LaTeX string `($C_{'FN'}=10, C_{'FP'}=1$)` literally in React HTML.
8. **Hardcoded/Inconsistent Cost Ratio & Threshold Labels in UI:**
   - **Location:** [frontend/src/components/AnalysisView.tsx](file:///c:/Users/ankes/OneDrive/Desktop/Industry_AI/frontend/src/components/AnalysisView.tsx#L468-L498), [frontend/src/components/AnalysisView.tsx](file:///c:/Users/ankes/OneDrive/Desktop/Industry_AI/frontend/src/components/AnalysisView.tsx#L647), [frontend/src/components/ReportsView.tsx](file:///c:/Users/ankes/OneDrive/Desktop/Industry_AI/frontend/src/components/ReportsView.tsx#L80-L111)
   - **Details:** UI and JSON report exports state a `10:1` cost ratio (`CFN=10, CFP=1`), whereas the backend models, `ModelVersion.thresholds`, and `inference_service.py` operate on a `50:1` cost ratio (`cost_fn=10000.0`, `cost_fp=200.0`, `cost_ratio: 50.0`).
9. **AnalysisView Only Displays `top_rows` & Hardcodes Role Text in Settings:**
   - **Location:** [frontend/src/components/AnalysisView.tsx](file:///c:/Users/ankes/OneDrive/Desktop/Industry_AI/frontend/src/components/AnalysisView.tsx#L121), [frontend/src/components/SettingsView.tsx](file:///c:/Users/ankes/OneDrive/Desktop/Industry_AI/frontend/src/components/SettingsView.tsx#L312)
   - **Details:** `AnalysisView` sets `setRows(rowsData.top_rows || [])` instead of paginated `rowsData.rows`; `SettingsView` displays `"Full administrative access"` next to `currentUser.role` even for `VIEWER`, `ANALYST`, or `ENGINEER`.
10. **Model Registry Version & Model Card Checksum Drift:**
    - **Location:** [backend/app/seed.py](file:///c:/Users/ankes/OneDrive/Desktop/Industry_AI/backend/app/seed.py#L238-L293), [docs/model_cards/ai4i_failure_clf_notype.md](file:///c:/Users/ankes/OneDrive/Desktop/Industry_AI/docs/model_cards/ai4i_failure_clf_notype.md#L82), [docs/model_cards/ai4i_failure_clf_typed.md](file:///c:/Users/ankes/OneDrive/Desktop/Industry_AI/docs/model_cards/ai4i_failure_clf_typed.md#L82)
    - **Details:** Neon DB contains `3.0.0 PRODUCTION` rows (missing `artifact_file`/`artifact_sha256` in `thresholds`) alongside `1.0.0 ARCHIVED` rows. `seed.py` queries and updates `version="1.0.0"`, so on an already-migrated DB it updates the `ARCHIVED` rows rather than the active `PRODUCTION` rows. Additionally, the SHA-256 hashes documented in `docs/model_cards/*.md` (`182f3a58...`, `caa17fdb...`) differ from the currently provisioned `.joblib` checksums (`ecc783fd...`, `ea1b1700...`), though `.meta.json` and `.joblib` match 100%.
11. **Supabase Token Verification Drops Confirmation Timestamps & `APP_ENV=production` Allows Dev Outbox:**
    - **Location:** [backend/app/api/deps.py](file:///c:/Users/ankes/OneDrive/Desktop/Industry_AI/backend/app/api/deps.py#L39-L68), [backend/app/services/email_service.py](file:///c:/Users/ankes/OneDrive/Desktop/Industry_AI/backend/app/services/email_service.py#L202-L215)
    - **Details:** `_verify_supabase_token` drops `email_confirmed_at`/`confirmed_at` before passing `sb_user` to `_get_or_create_supabase_user`; `send_password_reset_email` falls back to `_DEV_OUTBOX` and returns `True` even if `APP_ENV == "production"` when `SMTP_HOST` is blank.
12. **Password Reset Modal "Request New Reset Link" Navigates to Login Instead of Forgot Password:**
    - **Location:** [frontend/src/App.tsx](file:///c:/Users/ankes/OneDrive/Desktop/Industry_AI/frontend/src/App.tsx#L185-L187)
    - **Details:** Clicking "Request New Reset Link" clears `resetToken` and lands on `AuthModal` default `'auth'` tab instead of opening `ForgotPasswordModal`.

---

## 2. Bugs Fixed (Verified in Repository & Working Tree)

The following remediations were previously applied and verified during this QA cycle:
1. **Partial Column Mapping Persistence for Diagnostic Compatibility Checks:**
   - [backend/app/services/dataset_service.py](file:///c:/Users/ankes/OneDrive/Desktop/Industry_AI/backend/app/services/dataset_service.py#L796-L808): Moved `missing_required` check after persisting `ColumnMapping` and running validation report so compatibility checks can diagnose `E_MISSING_FEATURE` remedies (`test_milestone1_exit.py` Step 10 now passes).
2. **Alembic Migration Drift & `create_all()` Removal:**
   - [alembic/versions/694cedc4fcaa_add_rate_limit_and_user_token_version.py](file:///c:/Users/ankes/OneDrive/Desktop/Industry_AI/alembic/versions/694cedc4fcaa_add_rate_limit_and_user_token_version.py), [alembic/env.py](file:///c:/Users/ankes/OneDrive/Desktop/Industry_AI/alembic/env.py), [backend/app/main.py](file:///c:/Users/ankes/OneDrive/Desktop/Industry_AI/backend/app/main.py): Reconciled schema (`rate_limit_attempts`, `users.token_version`), removed runtime `create_all()`, verified zero drift via `alembic check` on both SQLite and Neon PostgreSQL.
3. **Production Configuration Validation & Observability:**
   - [backend/app/config.py](file:///c:/Users/ankes/OneDrive/Desktop/Industry_AI/backend/app/config.py), [backend/app/main.py](file:///c:/Users/ankes/OneDrive/Desktop/Industry_AI/backend/app/main.py): Enforces $\ge 32$-char `SECRET_KEY`, non-SQLite DB, non-default DB password, non-wildcard CORS in production; adds `/health/live`, `/health/ready`, `X-Request-ID`, and credential redaction.
4. **Canonical Supabase Client & Password Reset Security:**
   - [frontend/src/utils/supabase/client.ts](file:///c:/Users/ankes/OneDrive/Desktop/Industry_AI/frontend/src/utils/supabase/client.ts), [backend/app/services/auth_service.py](file:///c:/Users/ankes/OneDrive/Desktop/Industry_AI/backend/app/services/auth_service.py): Atomic reset token consumption, `token_version` JWT invalidation, DB-backed rate limiting, trusted proxy IP parsing, and XSS/HTML escaping in emails (`test_auth_security_robustness.py` 10/10 passed, `test_password_reset.py` 12/12 passed).
5. **RBAC & Multi-Tenant IDOR Enforcement:**
   - [backend/app/api/deps.py](file:///c:/Users/ankes/OneDrive/Desktop/Industry_AI/backend/app/api/deps.py): Centralized role enforcement and tenant scoping (`test_rbac_and_multitenancy.py` 11/11 passed).
6. **Dataset Validation, Atomic Job Queue Claiming & Model Artifact Integrity:**
   - [backend/app/services/queue_service.py](file:///c:/Users/ankes/OneDrive/Desktop/Industry_AI/backend/app/services/queue_service.py), [backend/app/services/model_loader.py](file:///c:/Users/ankes/OneDrive/Desktop/Industry_AI/backend/app/services/model_loader.py), [backend/requirements.txt](file:///c:/Users/ankes/OneDrive/Desktop/Industry_AI/backend/requirements.txt): `SKIP LOCKED` / CAS job claiming, heartbeats, backoff retries, SHA-256 verification, and `shap` packaging (`test_job_concurrency_robustness.py` 8/8 passed, `test_data_pipeline_integrity.py` 12/12 passed, `test_model_inference_production.py` 7/7 passed).
7. **Deployment Hardening & CI/CD Workflows:**
   - [Dockerfile.backend](file:///c:/Users/ankes/OneDrive/Desktop/Industry_AI/Dockerfile.backend), [Dockerfile.frontend](file:///c:/Users/ankes/OneDrive/Desktop/Industry_AI/Dockerfile.frontend), [docker-compose.yml](file:///c:/Users/ankes/OneDrive/Desktop/Industry_AI/docker-compose.yml), [.github/workflows/ci.yml](file:///c:/Users/ankes/OneDrive/Desktop/Industry_AI/.github/workflows/ci.yml), [docs/DEPLOYMENT.md](file:///c:/Users/ankes/OneDrive/Desktop/Industry_AI/docs/DEPLOYMENT.md).

---

## 3. Bugs Still Unresolved

All items listed in **Section 1 (Items 1 through 12)** remain unresolved in the repository at the conclusion of this QA verification:
- Failing tests: `test_models_endpoint_matches_model_cards` and `test_supabase_token_auto_provisioning_and_auth`.
- Frontend/API contract mismatches (`GET /machines/{id}/datasets` missing `machine_id` and `current_version_id`; `AI4I_2020_PREDICTIVE_MAINTENANCE` template ID mismatch; missing worker job polling in `AnalysisView` and `CompatibilityModal`).
- Remaining internal UI terminology (`Authoritative PRD v1.2`, `Stage 3 Validated`, `Neon DB`, `AC-MM-2`, `MS1`, `Dataset Ingestion`), literal LaTeX `$C_{'FN'}=10, C_{'FP'}=1$`, `10:1` vs `50:1` cost ratio discrepancy, and hardcoded role/threshold UI strings.
- `seed.py` version `1.0.0` vs Neon `3.0.0 PRODUCTION` alignment & model card SHA-256 update.
- `email_service.py` allowing in-memory `_DEV_OUTBOX` when `APP_ENV=production` and `SMTP_HOST` is blank.
- `deps.py` dropping `email_confirmed_at`/`confirmed_at` in `_verify_supabase_token`.
- `npm audit` vulnerability findings in `frontend` (1 moderate, 1 critical reported during `npm install`).

---

## 4. Files Changed (Current Working Tree)

No new feature code was introduced during this QA verification. Uncommitted changes present in the working tree from the preceding reliability/bugfix cycle:
- Modified: `.env.example`, `Dockerfile.backend`, `Dockerfile.frontend`, `README.md`, `backend/app/main.py`, `backend/app/services/dataset_service.py`, `backend/app/worker.py`, `docker-compose.yml`, `frontend/nginx.conf`
- Untracked: `.github/workflows/ci.yml`, `docs/DEPLOYMENT.md`, `docs/QA_RELEASE_REPORT.md` (this report)

---

## 5. Commands Executed & 6. Actual Test Results

| Phase | Command Executed | Result | Actual Output Summary |
| :--- | :--- | :--- | :--- |
| **Phase 1 (Frontend Deps)** | `npm --prefix frontend install` | **PASS** (with audit warnings) | `up to date, audited 148 packages in 5s`; `2 vulnerabilities (1 moderate, 1 critical)` |
| **Phase 1 (TypeScript)** | `Push-Location frontend; .\node_modules\.bin\tsc.cmd --noEmit; Pop-Location` | **PASS** | Exit code `0`, zero TypeScript compilation errors |
| **Phase 1 (Prod Build)** | `npm --prefix frontend run build` | **PASS** (chunk warning) | `✓ 1572 modules transformed`, built `dist/` in `10.97s` (`index-D-ohZedr.js` `571.63 kB > 500 kB`) |
| **Phase 1 (Frontend Unit Tests)** | `npm --prefix frontend test` | **NOT CONFIGURED** | Exit code `1`: `Missing script: "test"` |
| **Phase 1 (Live Browser UI)** | `chrome_devtools` browser subagent to `http://localhost:3000/` | **BLOCKED** | `ENOENT: DevToolsActivePort` missing; Chrome remote debugging inactive; Playwright/Selenium not installed |
| **Phase 2 (Backend Suite)** | `.venv\Scripts\python -m pytest backend/tests/ -v` | **FAIL (118/120)** | **118 passed, 2 failed, 21 warnings** in `1143.22s` (`test_models_endpoint_matches_model_cards`, `test_supabase_token_auto_provisioning_and_auth`) |
| **Phase 2 (Migrations - PG)** | `.venv\Scripts\alembic check` | **PASS** | `Context impl PostgresqlImpl` — `No new upgrade operations detected.` |
| **Phase 2 (Migrations - Fresh SQLite)** | `$env:DATABASE_URL="sqlite:///..."; alembic upgrade head; alembic current; alembic check` | **PASS** | Upgraded `<base> -> 435228d85a04 -> 947ed7ed0972 -> 694cedc4fcaa (head)`; `No new upgrade operations detected.` |
| **Phase 3 (ML Pytest Suite)** | `.venv\Scripts\python -m pytest ml/tests/ -v` | **PASS (52/52)** | **52 passed, 17 warnings** in `189.83s` |
| **Phase 3 (Production ML Check)** | `test_phase3_ml_verification.py` (scratch script) | **PASS** | SHA-256 verified (`ea1b1700...`, `ecc783fd...`), schemas, `ModelAgnosticCalibrator`, threshold `0.01`, TreeSHAP `(1, 5)`, DB parity |
| **Phase 4 (18-Step E2E & Edge Cases)** | `test_phase4_e2e_and_edge_cases.py` (scratch script) | **PASS** | All 18 API workflow steps + 10 defensive edge cases passed via `TestClient` against Neon PostgreSQL |
| **Docker Check** | `docker --version; docker info --format '{{.ServerVersion}}'` | **BLOCKED** | `Docker version 29.9.2`, daemon not running (`//./pipe/dockerDesktopLinuxEngine` not found) |

---

## 7. Frontend Build Status
- **Compilation & Bundling:** **PASS** (`tsc --noEmit` 0 errors; `vite build` produced `dist/index.html`, `dist/assets/index-CKWDECDs.css`, `dist/assets/index-D-ohZedr.js`).
- **Live Browser & Console Verification:** **BLOCKED / NOT EXECUTED** (Chrome DevTools remote debugging unavailable).
- **Frontend Functional Readiness:** **FAIL** due to unresolved API contract mismatches (`GET /machines/{id}/datasets`, template profile ID, non-inline worker job polling) identified in code inspection.

---

## 8. Backend Test Status
- **Overall:** **FAIL (118 passed, 2 failed, 21 warnings)** across 15 test modules.
- **Verified Passing Areas:**
  - `test_auth_and_tenancy.py` (10/10)
  - `test_auth_security_robustness.py` (10/10)
  - `test_compatibility_and_analyses.py` (6/6)
  - `test_data_pipeline_integrity.py` (12/12)
  - `test_datasets.py` (6/6)
  - `test_job_concurrency_robustness.py` (8/8)
  - `test_jobs.py` (4/4)
  - `test_machines.py` (6/6)
  - `test_milestone1_exit.py` (1/1)
  - `test_model_inference_production.py` (7/7)
  - `test_password_reset.py` (12/12)
  - `test_rbac_and_multitenancy.py` (11/11)
  - `test_bugfix_regressions.py` (21/22 passing; 1 failed)
  - `test_supabase_auth.py` (4/5 passing; 1 failed)

---

## 9. ML Test Status
- **Overall:** **PASS (52/52 in `ml/tests/` + 7/7 in `test_model_inference_production.py`)**.
- Both `WITH_TYPE` (`production_m2_config_a.joblib`, SHA-256 `ea1b170023571ab696fe4b969a053bb1a9d742e073144bba066d24585d738630`) and `NO_TYPE` (`production_m2_config_b.joblib`, SHA-256 `ecc783fdd84a680a734b8ad4cb0945ca66041d86c3d5a75f680f1fd0e1a1e9df`) load, calibrate via `ModelAgnosticCalibrator`, apply `optimal_threshold = 0.01`, classify risk bands (`LOW`/`MEDIUM`/`HIGH`), and compute TreeSHAP attributions within $10^{-5}$ additivity tolerance.

---

## 10. Docker Build Status
- **Status:** **BLOCKED / NOT EXECUTED**.
- `Docker version 29.9.2` CLI is installed, but the Docker engine daemon is not running (`open //./pipe/dockerDesktopLinuxEngine: The system cannot find the file specified`). Container image builds (`Dockerfile.backend`, `Dockerfile.frontend`), `docker compose up`, non-root permission runtime checks, and container DB restart recovery were not executed.

---

## 11. End-to-End Test Status
- **API-Level 18-Step E2E Workflow:** **PASS** (Executed in `test_phase4_e2e_and_edge_cases.py`: org registration, login, machine creation, dataset creation, CSV upload, preview, quality score validation `Q=100.0`, column mapping, compatibility check, warning/limitation acknowledgement, analysis enqueue `202`, job completion `SUCCEEDED`, summary & paginated rows `/rows`, TreeSHAP attributions, CSV export `/export?format=csv`, logout, re-login, and cross-session persistence).
- **Defensive Edge Cases:** **PASS** for API-level checks (expired JWT `401`, invalid JWT `401`, duplicate upload deduplication, empty CSV `422 E_EMPTY`, atomic job claiming, SMTP unconfigured outbox fallback, `VIEWER` role restriction `403 FORBIDDEN`, cross-tenant IDOR `404`, missing model artifact handling, and SQLAlchemy session rollback + `SELECT 1`).
- **Browser-Level UI E2E & Container DB Restart:** **NOT EXECUTED** (blocked by unavailable Chrome DevTools and Docker daemon).

---

## 12. Security Risks Remaining
1. **Unauthenticated Model Catalog Endpoint (`GET /api/v1/models`):** Exposes model algorithm details, artifact filenames, SHA-256 hashes, and thresholds without requiring authentication (`get_current_user`).
2. **Email Outbox Fallback in Production (`email_service.py`):** If deployed with `APP_ENV=production` and empty `SMTP_HOST`, `send_password_reset_email` silently captures reset tokens in an in-memory list and returns `True` instead of failing closed.
3. **Supabase Account Linking Timestamp Loss (`deps.py`):** `_verify_supabase_token` omits `email_confirmed_at`/`confirmed_at`, potentially blocking legitimate verified Supabase users from linking unless `user_metadata.email_verified` is set.
4. **Synchronous Remote Verification Fallback (`deps.py` + `.env`):** `.env` configures `SUPABASE_URL` and `SUPABASE_ANON_KEY` without `SUPABASE_JWT_SECRET`, forcing synchronous outbound HTTPS calls to Supabase GoTrue on every authenticated request.
5. **Frontend `npm` Vulnerabilities:** `npm install` reports 1 critical and 1 moderate vulnerability in frontend dependencies.
6. **Test Suite DB Pollution Risk:** `test_supabase_auth.py` hits the `.env` `DATABASE_URL` directly rather than an isolated test database, inserting test users/orgs into the configured DB when executed.

---

## 13. Deployment Blockers
1. **Failing Backend Test Suite:** `backend/tests/` exits with code `1` (2 failures), which will block CI/CD (`backend-tests` job in `.github/workflows/ci.yml`).
2. **Unverified Docker & Container Stack:** Docker daemon is offline; `Dockerfile.backend`, `Dockerfile.frontend`, `migrator`, `api`, `worker`, and `frontend` Nginx reverse-proxy have not been built or smoke-tested in containers.
3. **Unverified Browser E2E & Broken Frontend Data Flows:** Live browser routing/console checks were blocked; code inspection revealed `404` bugs in `DatasetsView`, `AnalysisView`, and template download, plus missing job polling for async worker execution (`JOB_EXECUTION_MODE != "inline"`).
4. **Unfinished UI Terminology Audit & Metric Consistency:** Internal labels (`PRD v1.2`, `Stage 3`, `Neon DB`, `AC-MM-2`, `MS1`), literal LaTeX, and `10:1` vs `50:1` cost ratio mismatches remain visible to customers.
5. **Production `seed.py` & `ModelVersion` Alignment:** `seed.py` updates `1.0.0` rows instead of `3.0.0 PRODUCTION` rows on existing DBs, leaving active `PRODUCTION` records without `artifact_file`/`artifact_sha256` in `thresholds`.
