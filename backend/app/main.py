"""
Main FastAPI Application for INDUSTRIA AI (PRD v1.2)
Modular monolith SaaS for industrial predictive maintenance.
Pure software implementation: strictly no IoT, MQTT, device code, or hardware streaming.
"""

import time
import uuid
import logging
from datetime import datetime, timedelta
from contextlib import asynccontextmanager
from fastapi import FastAPI, Request, Response, status
from fastapi.responses import JSONResponse
from fastapi.middleware.cors import CORSMiddleware
from fastapi.exceptions import RequestValidationError
from starlette.exceptions import HTTPException
from sqlalchemy import text

import backend.app.models  # noqa: F401  (registers all SQLAlchemy models on Base.metadata)
from backend.app.config import settings
from backend.app.database import engine, SessionLocal, check_database_connection
from backend.app.migrations import ensure_database_schema, verify_database_schema
from backend.app.seed import seed_database
from backend.app.api.auth import router as auth_router, users_router
from backend.app.api.machines import router as machines_router
from backend.app.api.datasets import router as datasets_router
from backend.app.api.compatibility import router as compatibility_router
from backend.app.api.analyses import router as analyses_router
from backend.app.api.jobs import router as jobs_router
from backend.app.api.models import router as models_router

# Configure structured application logger
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s"
)
logger = logging.getLogger("industria_ai")

@asynccontextmanager
async def lifespan(app: FastAPI):
    # Ensure configuration & storage directory are valid before connecting
    settings.validate_configuration()

    try:
        # Verify primary database connectivity before applying/checking schema
        check_database_connection(engine)

        # Ensure authoritative Alembic schema migrations are applied/verified before accepting traffic
        ensure_database_schema(engine)

        # Seed deterministic reference data (categories, profiles, production model registry)
        db = SessionLocal()
        try:
            seed_database(db)
        except Exception:
            db.rollback()
            raise
        finally:
            db.close()

        yield
    finally:
        # Cleanly close all pooled database connections on FastAPI shutdown
        engine.dispose()

app = FastAPI(
    title="INDUSTRIA AI",
    description="PRD v1.2 Compliant Predictive Maintenance Modular Monolith SaaS",
    version="1.2.0",
    lifespan=lifespan
)

# CORS Middleware (PRD v1.2 §11.1, SEC-05)
_allow_wildcard_cors = any(origin == "*" for origin in settings.CORS_ORIGINS)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.CORS_ORIGINS,
    allow_credentials=not _allow_wildcard_cors,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"],
    allow_headers=[
        "Authorization",
        "Content-Type",
        "Accept",
        "Origin",
        "X-Requested-With",
        "Idempotency-Key",
        "X-Request-ID",
    ],
    expose_headers=["X-Request-ID", "Content-Disposition"],
)

# Request ID & Observability Middleware
@app.middleware("http")
async def request_id_and_logging_middleware(request: Request, call_next):
    request_id = request.headers.get("X-Request-ID") or str(uuid.uuid4())
    request.state.request_id = request_id
    start_time = time.time()

    response = await call_next(request)

    duration_ms = round((time.time() - start_time) * 1000, 2)
    response.headers["X-Request-ID"] = request_id

    # Avoid logging internal health checks at INFO level to reduce noise
    if not request.url.path.startswith("/health"):
        logger.info(
            f"{request.method} {request.url.path} - {response.status_code} ({duration_ms}ms) [request_id={request_id}]"
        )
    return response

# Standardized Error Handling (PRD v1.2 §13.1)
@app.exception_handler(HTTPException)
async def custom_http_exception_handler(request: Request, exc: HTTPException):
    request_id = getattr(request.state, "request_id", None) or str(uuid.uuid4())[:8]
    if isinstance(exc.detail, dict) and "error" in exc.detail:
        error_payload = exc.detail["error"]
        error_payload["request_id"] = request_id
        return JSONResponse(status_code=exc.status_code, content={"error": error_payload})

    message = exc.detail if isinstance(exc.detail, str) else "An error occurred."
    code = "HTTP_ERROR"
    if exc.status_code == 401:
        code = "UNAUTHENTICATED"
    elif exc.status_code == 403:
        code = "FORBIDDEN"
    elif exc.status_code == 404:
        code = "NOT_FOUND"
    elif exc.status_code == 409:
        code = "CONFLICT"
    elif exc.status_code == 413:
        code = "PAYLOAD_TOO_LARGE"
    elif exc.status_code == 415:
        code = "UNSUPPORTED_FORMAT"
    elif exc.status_code == 422:
        code = "VALIDATION_ERROR"
    elif exc.status_code == 423:
        code = "ACCOUNT_LOCKED"

    return JSONResponse(
        status_code=exc.status_code,
        content={
            "error": {
                "code": code,
                "message": message,
                "request_id": request_id
            }
        }
    )

@app.exception_handler(RequestValidationError)
async def validation_exception_handler(request: Request, exc: RequestValidationError):
    request_id = getattr(request.state, "request_id", None) or str(uuid.uuid4())[:8]
    return JSONResponse(
        status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
        content={
            "error": {
                "code": "VALIDATION_ERROR",
                "message": "Request validation failed.",
                "details": exc.errors(),
                "request_id": request_id
            }
        }
    )

# Include Routers under /api/v1
app.include_router(auth_router, prefix=settings.API_V1_PREFIX)
app.include_router(users_router, prefix=settings.API_V1_PREFIX)
app.include_router(machines_router, prefix=settings.API_V1_PREFIX)
app.include_router(datasets_router, prefix=settings.API_V1_PREFIX)
app.include_router(compatibility_router, prefix=settings.API_V1_PREFIX)
app.include_router(analyses_router, prefix=settings.API_V1_PREFIX)
app.include_router(jobs_router, prefix=settings.API_V1_PREFIX)
app.include_router(models_router, prefix=settings.API_V1_PREFIX)

# Observability Endpoints (PRD v1.2 §11.1)

@app.get("/health/live", status_code=status.HTTP_200_OK)
def liveness_check():
    """Liveness probe: returns HTTP 200 if the process is responsive."""
    return {
        "status": "alive",
        "service": "INDUSTRIA AI",
        "version": "1.2.0"
    }

@app.get("/health/ready", status_code=status.HTTP_200_OK)
def readiness_check(response: Response):
    """
    Readiness probe: checks database connectivity, model artifact presence,
    and worker health. Returns HTTP 503 if critical dependencies are unavailable.
    """
    is_ready = True
    db_status = "connected"
    schema_status = "at_head"
    models_status = "ready"
    worker_status = "idle"

    # 1. Database Connectivity & Authoritative Alembic Schema Check
    try:
        check_database_connection(engine)
    except Exception as e:
        is_ready = False
        db_status = f"disconnected: {str(e)}"
        schema_status = "unavailable"

    if is_ready:
        try:
            verify_database_schema(engine)
        except Exception as e:
            is_ready = False
            schema_status = f"not_ready: {str(e)}"

    # 2. Model Artifacts Check
    model_a = settings.BASE_DIR / "ml" / "artifacts" / "models" / "production_m2_config_a.joblib"
    model_b = settings.BASE_DIR / "ml" / "artifacts" / "models" / "production_m2_config_b.joblib"
    if not model_a.exists() or not model_b.exists():
        models_status = "missing_artifacts"

    # 3. Worker Status Check
    if is_ready:
        try:
            from backend.app.models.job import Job
            db = SessionLocal()
            try:
                cutoff = datetime.utcnow() - timedelta(seconds=settings.JOB_STALE_TIMEOUT_SECONDS)
                active_jobs = db.query(Job).filter(Job.status == "RUNNING", Job.heartbeat_at >= cutoff).count()
                worker_status = f"active ({active_jobs} running jobs)" if active_jobs > 0 else "available"
            finally:
                db.close()
        except Exception as e:
            logger.warning("Readiness worker status check failed: %s", e)
            worker_status = "unknown"
    else:
        worker_status = "unavailable"

    if not is_ready:
        response.status_code = status.HTTP_503_SERVICE_UNAVAILABLE
        return {
            "status": "not_ready",
            "service": "INDUSTRIA AI",
            "version": "1.2.0",
            "environment": settings.APP_ENV,
            "database": db_status,
            "schema": schema_status,
            "models": models_status,
            "worker": worker_status
        }

    return {
        "status": "ready",
        "service": "INDUSTRIA AI",
        "version": "1.2.0",
        "environment": settings.APP_ENV,
        "database": db_status,
        "schema": schema_status,
        "models": models_status,
        "worker": worker_status
    }

@app.get("/health", status_code=status.HTTP_200_OK)
def health_check(response: Response):
    """Summary health check endpoint for monitoring dashboards."""
    return readiness_check(response)
