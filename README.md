# INDUSTRIA AI — Industrial Predictive-Maintenance SaaS Platform

[![Python 3.10+](https://img.shields.io/badge/Python-3.10%2B-blue.svg)](https://www.python.org/)
[![Frontend-React 18 + Vite](https://img.shields.io/badge/Frontend-React%2018%20%2B%20Vite-61dafb.svg)](https://vitejs.dev/)
[![Architecture-Modular Monolith](https://img.shields.io/badge/Architecture-Modular%20Monolith-orange.svg)]()

---

## 1. Overview & Project Architecture

**INDUSTRIA AI** is a dataset-driven industrial predictive-maintenance application designed to evaluate machine tool operating telemetry, estimate equipment failure probabilities, surface primary contributing factors, and generate maintenance reports.

### System Architecture (Localhost Runtime)

```text
Browser (http://localhost:3000)
   │
   ▼  Vite Dev Server (proxies /api/* and /health/* -> http://127.0.0.1:8000)
FastAPI REST API (http://127.0.0.1:8000)
   ├── Authentication & Tenant RBAC (Argon2id + JWT rotation, optional Supabase JWT verification)
   ├── Dataset Ingestion & Quality Validation (CSV/TSV, SHA-256 deduplication, local STORAGE_DIR)
   ├── Compatibility & Applicability Gate (unit conversion, OOD checks, explicit acknowledgements)
   ├── PostgreSQL Database (SQLAlchemy 2.0 + Alembic migrations + persistent job queue)
   └── Independent Async Worker (python -m backend.app.worker)
          └── Local ML Inference (Config A WITH_TYPE & Config B NO_TYPE XGBoost + Platt + TreeSHAP)
```

- **Reference-Only Reliability Tier:** Production models (`ai4i_failure_clf_typed` / `WITH_TYPE` and `ai4i_failure_clf_notype` / `NO_TYPE`) are trained on the synthetic AI4I 2020 reference dataset, calibrated via Platt scaling to an operational decision threshold of `0.01` (`1.0%` at an illustrative 50:1 cost ratio), and operate under the `REFERENCE_ONLY` tier with mandatory limitation acknowledgements and standing advisory notices.
- **Multi-Tenant Isolation:** Every tenant-owned record enforces `organisation_id` scoping and role-based access control (`ORG_ADMIN`, `ENGINEER`, `ANALYST`, `VIEWER`). Single-organisation mode is enabled by default (`MULTI_ORG_ENABLED=false`).

### Repository Structure

```text
Industry_AI/
├── start_local.ps1           # Hardened Windows 11 preflight, startup, and Ctrl+C shutdown launcher
├── start_local.bat           # Double-clickable Windows wrapper for start_local.ps1
├── .env.example              # Environment configuration template
├── alembic.ini               # Alembic configuration
├── alembic/                  # Authoritative PostgreSQL schema migrations
├── backend/
│   ├── app/
│   │   ├── api/              # FastAPI routers (auth, machines, datasets, compatibility, analyses, jobs, models)
│   │   ├── models/           # SQLAlchemy 2.0 models (auth, machine, dataset, compatibility, model, analysis, job)
│   │   ├── services/         # Domain logic (auth, dataset, compatibility, model_loader, inference, queue)
│   │   ├── config.py         # Settings validation, PostgreSQL URL resolution, STORAGE_DIR, CORS
│   │   ├── database.py       # Pooled SQLAlchemy engine & fail-loud connectivity checks
│   │   ├── migrations.py     # Locked Alembic startup verification & migration runner
│   │   ├── seed.py           # Idempotent seeding (categories, profiles, model registry metadata)
│   │   ├── worker.py         # Asynchronous background job worker process
│   │   └── main.py           # FastAPI application entrypoint, middleware, health probes
│   ├── requirements.txt      # Backend + ML runtime dependencies
│   └── tests/                # Pytest backend, worker, DB, auth, ML-loader, and launcher suites
├── frontend/
│   ├── src/
│   │   ├── components/       # UI views & modals (Auth, Overview, Datasets, Upload Wizard, Analysis, Reports, Settings)
│   │   ├── utils/supabase/   # Canonical @supabase/ssr client
│   │   ├── __tests__/        # Vitest + React Testing Library integration tests
│   │   ├── api.ts            # Typed REST client with token refresh, timeouts, and error extraction
│   │   └── App.tsx           # Application shell & auth state synchronization
│   ├── package.json
│   └── vite.config.ts        # Vite server (port 3000) & backend proxy rules
├── ml/
│   ├── artifacts/models/     # Provisioned Config A & Config B .joblib bundles and _metadata.json files
│   ├── datasets/raw/         # Downloaded & SHA-256 verified AI4I 2020 raw CSV (gitignored)
│   ├── src/                  # Dataset provisioning, features, evaluation, model training/provisioning
│   └── tests/                # ML pipeline, nested CV, provisioning, and artifact integrity suites
├── docs/                     # Model cards, dataset notes, PRD, audit & operations documentation
├── samples/                  # Sample operating CSV datasets for testing uploads
├── docker-compose.yml        # Optional container composition (Postgres, migrator, API, worker, frontend)
├── Dockerfile.backend        # Python 3.10 backend/worker image
└── Dockerfile.frontend       # Node build + Nginx SPA reverse proxy image
```

---

## 2. Required Software (Windows 11 Localhost)

1. **Python 3.10** (used for `.venv` to match `scikit-learn==1.5.2` serialization compatibility).
2. **Node.js 20+ & npm** (for Vite, TypeScript compilation, Vitest, and the React SPA).
3. **PostgreSQL 14+** running locally on Windows 11 (or reachable over TCP/SSL).
4. *(Optional)* **Docker Desktop** only if you want to run Option B (`docker compose up --build`). The default Windows 11 localhost workflow does **not** require Docker Desktop.

---

## 3. Environment Setup (Windows 11)

### 3.1 Python Virtual Environment Setup
Create and populate the repository `.venv` from the project root:

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install --upgrade pip
.\.venv\Scripts\python.exe -m pip install -r backend/requirements.txt
```

If you also intend to run the full standalone ML research/test dependencies specified at the root:
```powershell
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
```

### 3.2 PostgreSQL Setup
Ensure PostgreSQL is running locally on `127.0.0.1:5432` and create the target database:

```sql
CREATE DATABASE industria_ai;
```

> **Important:** Silent SQLite and in-memory database fallbacks are disabled for server startup. FastAPI, Alembic, the background worker, and `start_local.ps1` all require a reachable PostgreSQL `DATABASE_URL`.

### 3.3 Environment Variable Configuration (`.env`)
Copy `.env.example` to `.env` at the repository root and configure your values:

```powershell
Copy-Item .env.example .env
```

Key environment variables loaded by [backend/app/config.py](file:///c:/Users/ankes/OneDrive/Desktop/Industry_AI/backend/app/config.py):

| Variable | Local Default / Example | Purpose |
| :--- | :--- | :--- |
| `APP_ENV` | `development` | Runtime mode (`development`, `testing`, `production`) |
| `DATABASE_URL` | `postgresql+psycopg2://postgres:postgres@127.0.0.1:5432/industria_ai` | Primary PostgreSQL connection string (**required**) |
| `SECRET_KEY` | Strong 32+ char string | JWT signing secret (must be strong in `production`) |
| `JOB_EXECUTION_MODE` | `async` (set by `start_local.ps1`) | `async` enqueues jobs for `backend.app.worker`; `inline` runs inside API |
| `RUN_MIGRATIONS_ON_STARTUP` | `true` (dev) / `false` (worker) | Set `false` on worker to avoid concurrent migration races |
| `STORAGE_DIR` | `storage` | Local directory for uploaded CSVs and full prediction outputs |
| `CORS_ORIGINS` | `http://localhost:3000,http://127.0.0.1:3000` | Explicit browser origin allowlist |
| `MULTI_ORG_ENABLED` | `false` | Restricts registration to a single organisation when `false` |
| `VITE_API_BASE_URL` | `/api/v1` | Frontend API base path (Vite dev proxy handles `/api/v1` -> `127.0.0.1:8000`) |
| `SUPABASE_URL` / `SUPABASE_ANON_KEY` / `SUPABASE_JWT_SECRET` | *(blank for local DB auth)* | Optional external Supabase Auth integration |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_USER` / `SMTP_PASSWORD` | *(blank in local dev)* | Optional SMTP configuration for password reset emails |

---

## 4. Dataset, ML Artifact & Database Provisioning

All three steps below run automatically when using `.\start_local.ps1`, or can be executed manually inside `.venv`:

1. **Provision and SHA-256 verify the raw AI4I 2020 dataset** (`ml/datasets/raw/ai4i2020.csv`; skipped automatically if already present and valid):
   ```powershell
   .\.venv\Scripts\python.exe -m ml.src.data.provision_dataset
   ```
2. **Verify and provision Config A (`WITH_TYPE`) & Config B (`NO_TYPE`) production artifacts** (`ml/artifacts/models/production_m2_config_{a,b}.joblib` and `_metadata.json`; skipped if checksums and structure are already valid):
   ```powershell
   .\.venv\Scripts\python.exe -m ml.src.models.provision_artifacts
   ```
3. **Apply Alembic database migrations and seed reference data:**
   ```powershell
   .\.venv\Scripts\alembic.exe upgrade head
   .\.venv\Scripts\alembic.exe check
   .\.venv\Scripts\python.exe -m backend.app.seed
   ```

---

## 5. Starting & Stopping the Application (Windows 11)

### Option A: Single-Command Launcher (Recommended)

Double-click `start_local.bat` or run from a PowerShell terminal at the repository root:

```powershell
.\start_local.ps1
```

To validate prerequisites (`.venv`, Node/npm, `.env`, free ports `8000`/`3000`, PostgreSQL connectivity, ML artifacts, Alembic migrations, and seeding) without launching servers:

```powershell
.\start_local.ps1 -PreflightOnly
```

When started, the platform serves:
- **Frontend SPA:** `http://localhost:3000`
- **Backend API & Docs:** `http://127.0.0.1:8000/docs`
- **Liveness / Readiness Probes:** `http://127.0.0.1:8000/health/live` and `http://127.0.0.1:8000/health/ready`

#### Clean Shutdown (Stopping the Application)
Press **`Ctrl+C`** in the terminal running `.\start_local.ps1`.  
The launcher cleanly shuts down **only** the FastAPI, background worker, and Vite process trees it started, releasing ports `8000` and `3000` while leaving PostgreSQL and any unrelated processes untouched. Partial startup failures also clean up already-started child processes automatically.

### Option B: Manual Three-Terminal Startup & Shutdown

1. **Terminal 1 — FastAPI Backend:**
   ```powershell
   .\.venv\Scripts\Activate.ps1
   $env:JOB_EXECUTION_MODE = "async"
   uvicorn backend.app.main:app --reload --port 8000
   ```
2. **Terminal 2 — Asynchronous Background Worker:**
   ```powershell
   .\.venv\Scripts\Activate.ps1
   $env:JOB_EXECUTION_MODE = "async"
   $env:RUN_MIGRATIONS_ON_STARTUP = "false"
   python -m backend.app.worker
   ```
3. **Terminal 3 — React + Vite Frontend:**
   ```powershell
   cd frontend
   npm ci
   npm run dev
   ```

Press **`Ctrl+C`** in each terminal to stop the manual processes cleanly.

### Option C: Docker Compose (Optional Local Container Stack)

If Docker Desktop is running, you can also run the containerized stack (PostgreSQL, migrator, FastAPI API, worker, and Nginx frontend):

```bash
docker compose up --build
```

For environment hardening and operational details, see [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

---

## 6. Running Automated Tests & Builds

Always invoke Python tests with `.venv\Scripts\python.exe` so `scikit-learn==1.5.2` and project dependencies match the serialized production models:

```powershell
# Complete Backend & Integration Test Suite (including DB, Worker, Auth, RBAC, ML Loader, Startup Script)
.\.venv\Scripts\python.exe -m pytest backend/tests/ -v

# Complete Machine Learning Pipeline, Calibration & Feature Engineering Test Suite
.\.venv\Scripts\python.exe -m pytest ml/tests/ -v

# Windows 11 Startup Launcher Tests Only
.\.venv\Scripts\python.exe -m pytest backend/tests/test_start_local_ps1.py -v
```

Frontend unit/integration tests (Vitest + React Testing Library), TypeScript type checking, and production bundle verification:

```powershell
npm --prefix frontend test
.\frontend\node_modules\.bin\tsc.cmd -p frontend/tsconfig.json --noEmit
npm --prefix frontend run build
```

---

## 7. Troubleshooting Common Local Errors

| Symptom | Root Cause | Resolution |
| :--- | :--- | :--- |
| `Python virtual environment not found at ...\.venv\Scripts\python.exe` | `.venv` has not been created yet | Run `python -m venv .venv` and `.\.venv\Scripts\python.exe -m pip install -r backend/requirements.txt`. |
| Model load error / `InconsistentVersionWarning` or pickle mismatch | Running global Python instead of `.venv` (`scikit-learn==1.5.2` mismatch) | Always run Python commands via `.\.venv\Scripts\python.exe` or activate `.venv`. |
| `'.env' was not found` or `DATABASE_URL is not configured` | Missing `.env` file or empty `DATABASE_URL` | Run `Copy-Item .env.example .env` and set `DATABASE_URL` to your PostgreSQL instance. |
| `SQLite and in-memory databases are not permitted` | `DATABASE_URL` points to `sqlite://` or `:memory:` | Update `DATABASE_URL` in `.env` to `postgresql+psycopg2://...`. |
| `PostgreSQL is unavailable or rejected the connection` | PostgreSQL service stopped, wrong port, or invalid DB credentials | Start PostgreSQL (`127.0.0.1:5432`), verify the target database exists, and verify `.env` credentials. |
| `Port 8000 (or 3000) is already in use (PID ...)` | An existing process is bound to port `8000` or `3000` | Stop the existing process occupying the reported port (`Stop-Process -Id <PID>`) or pass `-ApiPort` / `-FrontendPort`. |
| Analysis jobs stay `QUEUED` indefinitely | `JOB_EXECUTION_MODE=async` is set without a running worker | Start `.\.venv\Scripts\python.exe -m backend.app.worker` (or use `.\start_local.ps1`). |
| Second organisation sign-up blocked (`MULTI_ORG_ENABLED`) | Default single-organisation mode is active | Sign in with the existing organisation admin, add team members under **Settings → Tenant & Users**, or set `MULTI_ORG_ENABLED=true` in `.env`. |
| Login screen attempts Supabase auth when testing purely locally | `SUPABASE_URL` / `SUPABASE_ANON_KEY` are populated in `.env` | Clear `SUPABASE_*` and `VITE_SUPABASE_*` variables in `.env` for local PostgreSQL authentication. |

---

## 8. Trust & Transparency Framework

Every prediction result returned by the API and rendered in the UI carries the standing advisory notice:

> **Reference Model Standing Advisory**  
> "This analysis was produced using a reference model trained on the AI4I 2020 Predictive Maintenance Dataset. It reflects machine tool operating patterns from that reference dataset and has not been validated on your specific equipment or operating conditions. Predictions must be treated as advisory inputs to human maintenance decisions, not as definitive health assessments. The operator assumes full responsibility for maintenance decisions."
