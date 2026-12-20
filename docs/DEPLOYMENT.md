# INDUSTRIA AI — Production Deployment & Operations Guide

## 1. Overview & Architecture

INDUSTRIA AI is engineered as a secure, reproducible modular monolith designed for industrial predictive maintenance. The deployment architecture consists of four primary runtime components:

```
[ Internet / Clients ]
         │
         ▼
[ Ingress / Nginx (Port 80/3000) ]
   ├── Static SPA Bundle (/index.html, /assets/*)
   ├── Reverse Proxy API -> http://api:8000/api/
   └── Reverse Proxy Health -> http://api:8000/health
         │
         ▼
[ FastAPI Backend API (Port 8000) ] ◄───► [ Persistent Volume /app/storage ]
   ├── Stateless REST Endpoints               │
   ├── Request-ID & Structured Logging        │
   └── Liveness & Readiness Probes            │
         │                                    │
         ▼                                    ▼
[ PostgreSQL 16 / Neon Tech ] ◄───► [ Background Worker ]
   (Shared Schema + Org Tenancy)        (Queue Polling & Model Inference)
         ▲
         │
[ Migrator Container (One-shot) ]
   (Alembic upgrade head + seed)
```

---

## 2. Containerized Deployment (Docker Compose)

### 2.1 Services Definition
The platform is orchestrated via `docker-compose.yml` with the following service dependencies:
1. `db`: PostgreSQL 16 container with persistent volume (`pgdata`).
2. `migrator`: One-shot container running `alembic upgrade head && python -m backend.app.seed`. Ensures migrations run **once** before API or worker start.
3. `api`: FastAPI application running under non-root user `industria` (UID 10001). Depends on `migrator` succeeding.
4. `worker`: Asynchronous background worker polling database queue. Depends on `migrator` succeeding.
5. `frontend`: Nginx container serving compiled React SPA and proxying `/api/` and `/health/`.

### 2.2 Quick Start (Development)
```bash
# 1. Copy environment template
cp .env.example .env

# 2. Build and launch all services
docker compose up --build -d

# 3. Inspect container statuses
docker compose ps

# 4. View logs
docker compose logs -f api
```

Endpoints:
- Web Application: `http://localhost:3000`
- API Documentation: `http://localhost:8000/docs`
- Health Probe: `http://localhost:8000/health/ready`

---

## 3. Production Deployment Hardening

### 3.1 Secrets Management
In production (`APP_ENV=production`), the application enforces strict configuration validation during startup. The application **will refuse to boot** if:
- `SECRET_KEY` is shorter than 32 characters or uses known development defaults.
- `DATABASE_URL` uses SQLite or contains insecure development passwords (`industria_dev_password`, `postgres`, `admin`, etc.).
- `CORS_ORIGINS` contains wildcard `*`.

Generate a cryptographically secure 64-character secret key:
```bash
python -c "import secrets; print(secrets.token_urlsafe(48))"
```

### 3.2 Non-Root User & File Permissions
Both `api` and `worker` containers run under non-root system user `industria` (UID 10001, GID 10001).
Storage directories are mounted using the Docker named volume `storage_data`, avoiding host permission and file ownership mismatches.

### 3.3 Strict CORS Origin Allowlist
Set explicit origins in your production `.env`:
```env
CORS_ORIGINS=https://app.industria-ai.com,https://api.industria-ai.com
```

---

## 4. Database Migrations Runbook

### 4.1 Migration Architecture
Schema migrations are managed authoritatively with **Alembic**. Manual `Base.metadata.create_all()` is strictly prohibited in production to prevent schema drift and data corruption.

### 4.2 Migration Procedures
#### Automated (Recommended):
In Docker Compose, the `migrator` service runs automatically on every `docker compose up`. The API and Worker containers wait for `migrator` to complete with exit code 0 before starting.

#### Manual (Cloud / Bare Metal):
When deploying to cloud providers (e.g. AWS ECS, Render, Railway, Kubernetes) with external databases (e.g. Neon Cloud PostgreSQL):

```bash
# Verify current migration status
alembic current

# Run migrations to latest revision
alembic upgrade head

# Verify zero schema drift against models
alembic check

# Seed required lookup tables and reference models (idempotent)
python -m backend.app.seed
```

### 4.3 Rollback Plan
If a migration fails or must be rolled back:
```bash
# Roll back exactly one migration revision
alembic downgrade -1

# Roll back to a specific revision
alembic downgrade <revision_id>
```
> **Data Integrity Warning:** Downgrades that drop columns or tables will permanently delete tenant data. Always take a snapshot or backup prior to running migrations in production.

---

## 5. Model Artifact Provisioning

INDUSTRIA AI requires two calibrated reference model artifacts:
1. `production_m2_config_a.joblib` (WITH_TYPE: XGBoost + Isotonic Calibrator)
2. `production_m2_config_b.joblib` (NO_TYPE: XGBoost + Isotonic Calibrator)

### Automatic Provisioning in Docker:
`Dockerfile.backend` executes `python -m ml.src.models.provision_artifacts` during container build. The generated models and their SHA-256 integrity checksums are baked directly into the image.

### Manual Provisioning:
```bash
python -m ml.src.models.provision_artifacts
```
Verify artifacts:
```bash
ls -l ml/artifacts/models/production_m2_config_*.joblib
```

---

## 6. Observability & Health Probes

### 6.1 Health Endpoints

| Endpoint | Purpose | Checks Performed | HTTP Response |
| :--- | :--- | :--- | :--- |
| `/health/live` | **Liveness Probe** | Process responsiveness | `200 OK` `{"status": "alive"}` |
| `/health/ready` | **Readiness Probe** | DB connectivity (`SELECT 1`), model artifacts integrity, worker responsiveness | `200 OK` (all pass) / `503 Service Unavailable` |
| `/health` | **Summary Check** | Aggregated health status | `200 OK` `{"status": "healthy"}` |

Example readiness response:
```json
{
  "status": "ready",
  "app_env": "production",
  "checks": {
    "database": { "status": "connected" },
    "models": {
      "status": "loaded",
      "artifacts": {
        "production_m2_config_a.joblib": true,
        "production_m2_config_b.joblib": true
      }
    },
    "worker": { "status": "operational", "active_jobs": 0 }
  }
}
```

### 6.2 Request Tracing & Structured Logging
- Every incoming HTTP request is assigned a unique `X-Request-ID` header (retained from client header if supplied).
- Logs are emitted in structured format with timestamp, log level, request method, path, status code, and latency.
- Database credentials and secrets are automatically redacted in startup logs: `postgresql://***:***@ep-name...`.

---

## 7. Backup and Disaster Recovery

### 7.1 PostgreSQL Snapshot Backup
```bash
# Local container backup
docker exec -t industria_db pg_dump -U industria_app industria_ai | gzip > backup_$(date +%Y%m%d_%H%M%S).sql.gz

# Restore backup
gunzip < backup_20261125.sql.gz | docker exec -i industria_db psql -U industria_app -d industria_ai
```

### 7.2 Storage Backup
The `/app/storage` volume contains uploaded raw and canonical dataset versions.
Sync this directory to AWS S3, Google Cloud Storage, or enterprise NAS on a scheduled cron job:
```bash
aws s3 sync /var/lib/docker/volumes/industria_storage_data/_data s3://industria-backups/storage/
```
