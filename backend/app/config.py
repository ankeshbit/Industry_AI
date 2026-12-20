"""
Application Configuration Module for INDUSTRIA AI (PRD v1.2)
Loads environment settings with strict validation and safe defaults.
"""

import json
import os
from pathlib import Path
from typing import List, Optional
from urllib.parse import urlparse

_DEFAULT_SECRET_KEY = "industria-ai-dev-secret-key-change-in-production-1234567890"
_INSECURE_SECRETS = {
    _DEFAULT_SECRET_KEY,
    "change-this-to-a-secure-random-secret-in-production",
    "secret",
    "password",
    "admin",
    "industria",
}
# Load .env file from project root if available
try:
    from dotenv import load_dotenv
    _env_path = Path(__file__).resolve().parent.parent.parent / ".env"
    if _env_path.exists():
        load_dotenv(dotenv_path=_env_path, override=False)
except ImportError:
    pass


def normalize_database_url(raw_url: str) -> str:
    """Normalizes postgres:// and postgresql:// URLs to use the psycopg2 driver."""
    url = (raw_url or "").strip()
    if not url:
        return ""
    if url.startswith("postgres://"):
        return url.replace("postgres://", "postgresql+psycopg2://", 1)
    if url.startswith("postgresql://") and not url.startswith("postgresql+"):
        return url.replace("postgresql://", "postgresql+psycopg2://", 1)
    return url


def resolve_database_url(raw_url: Optional[str] = None, *, allow_empty: bool = False) -> str:
    """
    Resolves and normalizes DATABASE_URL without falling back to SQLite or in-memory databases.
    Raises RuntimeError when missing/blank (unless allow_empty=True) or when :memory: is used.
    """
    raw = raw_url if raw_url is not None else os.getenv("DATABASE_URL", "")
    normalized = normalize_database_url(raw)
    if not normalized:
        if allow_empty:
            return ""
        raise RuntimeError(
            "CRITICAL CONFIGURATION ERROR: DATABASE_URL is not configured. "
            "Configure PostgreSQL via DATABASE_URL (silent SQLite and in-memory fallbacks are disabled)."
        )
    if ":memory:" in normalized.lower():
        raise RuntimeError(
            "CRITICAL CONFIGURATION ERROR: In-memory databases are not permitted. "
            "Configure a persistent PostgreSQL database via DATABASE_URL."
        )
    return normalized

def parse_cors_origins(
    raw_cors: str = "",
    app_env: str = "development",
    frontend_url: str = "http://localhost:3000",
) -> List[str]:
    """
    Parses CORS_ORIGINS from comma-separated string or JSON array.
    Strips trailing slashes, deduplicates preserving order, and defaults to explicit
    Vite/Docker local origins in development (never wildcard '*').
    """
    raw = (raw_cors or "").strip()
    parsed: List[str] = []

    if raw:
        if raw.startswith("["):
            try:
                loaded = json.loads(raw)
                if not isinstance(loaded, list):
                    raise ValueError("CORS_ORIGINS JSON must be a list of origin strings.")
                candidates = [str(item) for item in loaded]
            except json.JSONDecodeError as exc:
                raise RuntimeError(f"Invalid JSON in CORS_ORIGINS: {exc}") from exc
        else:
            candidates = raw.split(",")

        for item in candidates:
            cleaned = item.strip().rstrip("/")
            if cleaned and cleaned not in parsed:
                parsed.append(cleaned)
        return parsed

    normalized_frontend = (frontend_url or "http://localhost:3000").strip().rstrip("/")
    if (app_env or "development").lower() == "production":
        return [normalized_frontend] if normalized_frontend else []

    defaults = [
        "http://localhost:3000",
        "http://127.0.0.1:3000",
        "http://localhost:5173",
        "http://127.0.0.1:5173",
    ]
    if normalized_frontend and normalized_frontend not in defaults:
        defaults.append(normalized_frontend)
    return defaults


def validate_cors_origins(origins: List[str], app_env: str) -> None:
    """Validates parsed CORS origins and enforces production / wildcard restrictions."""
    if not origins:
        raise RuntimeError(
            "CRITICAL CONFIGURATION ERROR: CORS_ORIGINS resolved to an empty list."
        )

    env_lower = (app_env or "development").lower()
    if "*" in origins and env_lower == "production":
        raise RuntimeError(
            "CRITICAL SECURITY CONFIGURATION ERROR: Wildcard '*' CORS origin is strictly forbidden in production. "
            "Configure specific allowed frontend origins via CORS_ORIGINS."
        )

    for origin in origins:
        if origin == "*":
            continue
        parsed = urlparse(origin)
        if parsed.scheme not in ("http", "https") or not parsed.netloc or parsed.path or parsed.query or parsed.fragment:
            raise RuntimeError(
                f"CRITICAL CONFIGURATION ERROR: Invalid CORS origin '{origin}'. "
                "Each origin must be an exact http(s)://host[:port] origin without path or query."
            )


def resolve_storage_dir(
    raw_storage: str = "",
    base_dir: Optional[Path] = None,
) -> Path:
    """
    Resolves STORAGE_DIR from environment configuration.
    Preserves BASE_DIR / 'storage' when STORAGE_DIR is unset or blank, and resolves
    relative paths against BASE_DIR so local and Docker runs remain deterministic.
    """
    effective_base = (
        base_dir if base_dir is not None else Path(__file__).resolve().parent.parent.parent
    )
    cleaned = (raw_storage or "").strip()
    if not cleaned:
        return effective_base / "storage"

    candidate = Path(cleaned).expanduser()
    if candidate.is_absolute():
        return candidate
    return (effective_base / candidate).resolve()


class Settings:
    PROJECT_NAME: str = "INDUSTRIA AI"
    API_V1_PREFIX: str = "/api/v1"
    
    # Tenancy Settings (PRD v1.2 §8.1, §18.4)
    # In MS1-MS2, multi-organisation access is strictly disabled by default
    MULTI_ORG_ENABLED: bool = os.getenv("MULTI_ORG_ENABLED", "false").lower() in ("true", "1")
    
    # Security & Tokens (PRD v1.2 §15, SEC-01..SEC-05)
    APP_ENV: str = os.getenv("APP_ENV", "development").lower()
    _default_auto_migrate: str = "false" if os.getenv("APP_ENV", "development").lower() == "production" else "true"
    RUN_MIGRATIONS_ON_STARTUP: bool = os.getenv("RUN_MIGRATIONS_ON_STARTUP", _default_auto_migrate).lower() in ("true", "1", "yes")
    SECRET_KEY: str = os.getenv("SECRET_KEY", _DEFAULT_SECRET_KEY)
    ALGORITHM: str = "HS256"
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 15
    REFRESH_TOKEN_EXPIRE_DAYS: int = 7
    MAX_FAILED_LOGIN_ATTEMPTS: int = 5
    LOCKOUT_DURATION_MINUTES: int = 15

    # Rate Limiting & Reverse Proxy Security Settings
    TRUSTED_PROXIES: list = [
        p.strip() for p in os.getenv("TRUSTED_PROXIES", "127.0.0.1,::1,localhost,testclient").split(",") if p.strip()
    ]
    RATE_LIMIT_RESET_IP_MAX: int = int(os.getenv("RATE_LIMIT_RESET_IP_MAX", "5"))
    RATE_LIMIT_RESET_IP_WINDOW_SECONDS: int = int(os.getenv("RATE_LIMIT_RESET_IP_WINDOW_SECONDS", "900"))  # 15 min
    RATE_LIMIT_RESET_EMAIL_MAX: int = int(os.getenv("RATE_LIMIT_RESET_EMAIL_MAX", "3"))
    RATE_LIMIT_RESET_EMAIL_WINDOW_SECONDS: int = int(os.getenv("RATE_LIMIT_RESET_EMAIL_WINDOW_SECONDS", "900"))  # 15 min

    # Password Reset & Email Settings
    PASSWORD_RESET_TOKEN_EXPIRE_MINUTES: int = 20
    FRONTEND_URL: str = os.getenv("FRONTEND_URL", "http://localhost:3000").rstrip("/")
    SMTP_HOST: str = os.getenv("SMTP_HOST", "")
    SMTP_PORT: int = int(os.getenv("SMTP_PORT", "587"))
    SMTP_USER: str = os.getenv("SMTP_USER", "")
    SMTP_PASSWORD: str = os.getenv("SMTP_PASSWORD", "")
    SMTP_FROM_EMAIL: str = os.getenv("SMTP_FROM_EMAIL", "noreply@industria-ai.com")
    SMTP_FROM_NAME: str = os.getenv("SMTP_FROM_NAME", "INDUSTRIA AI")
    SMTP_TLS: bool = os.getenv("SMTP_TLS", "true").lower() in ("true", "1")
    SMTP_SSL: bool = os.getenv("SMTP_SSL", "false").lower() in ("true", "1")
    
    # Supabase Authentication Settings (Hybrid Auth)
    SUPABASE_URL: str = os.getenv("SUPABASE_URL", "").rstrip("/")
    SUPABASE_ANON_KEY: str = os.getenv("SUPABASE_ANON_KEY", "")
    SUPABASE_JWT_SECRET: str = os.getenv("SUPABASE_JWT_SECRET", "")
    
    @property
    def is_supabase_enabled(self) -> bool:
        return bool(self.SUPABASE_URL and (self.SUPABASE_JWT_SECRET or self.SUPABASE_ANON_KEY))
    
    # Database (PRD v1.2 §12)
    # PostgreSQL primary database (no silent SQLite fallback)
    DATABASE_URL: str = resolve_database_url(os.getenv("DATABASE_URL", ""), allow_empty=True)
    
    # Job Queue & Execution Settings (PRD v1.2 §8.5)
    JOB_EXECUTION_MODE: str = os.getenv("JOB_EXECUTION_MODE", "inline").lower()  # "inline" or "async"
    JOB_HEARTBEAT_INTERVAL_SECONDS: float = float(os.getenv("JOB_HEARTBEAT_INTERVAL_SECONDS", "2.0"))
    JOB_STALE_TIMEOUT_SECONDS: int = int(os.getenv("JOB_STALE_TIMEOUT_SECONDS", "60"))
    JOB_MAX_ATTEMPTS: int = int(os.getenv("JOB_MAX_ATTEMPTS", "3"))

    # CORS Origins (PRD v1.2 §11.1, SEC-05)
    _raw_cors: str = os.getenv("CORS_ORIGINS", "")
    CORS_ORIGINS: List[str] = parse_cors_origins(
        raw_cors=_raw_cors,
        app_env=os.getenv("APP_ENV", "development").lower(),
        frontend_url=os.getenv("FRONTEND_URL", "http://localhost:3000"),
    )

    # Storage (PRD v1.2 §12.3)
    # Keys always follow org/{organisation_id}/datasets/{id}/v{n}/{uuid}.csv
    BASE_DIR: Path = Path(__file__).resolve().parent.parent.parent
    STORAGE_DIR: Path = resolve_storage_dir(os.getenv("STORAGE_DIR", ""), base_dir=BASE_DIR)
    MAX_UPLOAD_SIZE_BYTES: int = 50 * 1024 * 1024  # 50 MB
    MAX_CSV_ROWS: int = 500000
    MAX_CSV_COLUMNS: int = int(os.getenv("MAX_CSV_COLUMNS", "200"))

    def __init__(self) -> None:
        self.APP_ENV = os.getenv("APP_ENV", "development").lower()
        self.SECRET_KEY = os.getenv("SECRET_KEY", _DEFAULT_SECRET_KEY)
        self.DATABASE_URL = resolve_database_url(os.getenv("DATABASE_URL", ""), allow_empty=True)
        self.STORAGE_DIR = resolve_storage_dir(
            os.getenv("STORAGE_DIR", ""),
            base_dir=self.BASE_DIR,
        )

    def ensure_storage_dir(self) -> Path:
        """Creates STORAGE_DIR safely if missing and validates that it is a directory."""
        if self.STORAGE_DIR.exists() and not self.STORAGE_DIR.is_dir():
            raise RuntimeError(
                f"CRITICAL CONFIGURATION ERROR: STORAGE_DIR '{self.STORAGE_DIR}' "
                "exists and is not a directory."
            )
        self.STORAGE_DIR.mkdir(parents=True, exist_ok=True)
        return self.STORAGE_DIR

    def get_redacted_database_url(self) -> str:
        """Returns DATABASE_URL with user credentials redacted for safe logging and telemetry."""
        url = self.DATABASE_URL
        if "@" in url and "://" in url:
            scheme, rest = url.split("://", 1)
            auth, host = rest.split("@", 1)
            if ":" in auth:
                user, _ = auth.split(":", 1)
                return f"{scheme}://{user}:***@{host}"
            return f"{scheme}://***@{host}"
        return url

    def validate_configuration(self) -> None:
        """
        Validates required environment variables and production security thresholds.
        Fails fast at startup if insecure settings or default credentials are used in production.
        """
        # Validate CORS origins format in all environments and forbid wildcards in production
        validate_cors_origins(self.CORS_ORIGINS, self.APP_ENV)

        # Validate storage path and ensure local storage directory exists
        self.ensure_storage_dir()

        if self.APP_ENV == "production":
            # 1. Enforce strong, non-default SECRET_KEY (minimum 32 characters)
            if not self.SECRET_KEY or self.SECRET_KEY in _INSECURE_SECRETS:
                raise RuntimeError(
                    "CRITICAL SECURITY CONFIGURATION ERROR: SECRET_KEY must be set to a strong, "
                    "unique secret in production. Default development keys are strictly forbidden."
                )
            if len(self.SECRET_KEY) < 32:
                raise RuntimeError(
                    f"CRITICAL SECURITY CONFIGURATION ERROR: Production SECRET_KEY length ({len(self.SECRET_KEY)}) "
                    "is below minimum required length of 32 characters."
                )

            # 2. Database validation
            if not self.DATABASE_URL:
                raise RuntimeError(
                    "CRITICAL CONFIGURATION ERROR: DATABASE_URL must be configured in production. "
                    "Configure a resilient PostgreSQL instance with SSL enabled via DATABASE_URL."
                )
            if ":memory:" in self.DATABASE_URL.lower():
                raise RuntimeError(
                    "CRITICAL CONFIGURATION ERROR: In-memory databases are not permitted. "
                    "Configure a resilient PostgreSQL instance with SSL enabled via DATABASE_URL."
                )
            if "sqlite" in self.DATABASE_URL.lower():
                raise RuntimeError(
                    "CRITICAL CONFIGURATION ERROR: SQLite database is not permitted in production. "
                    "Configure a resilient PostgreSQL instance with SSL enabled via DATABASE_URL."
                )
            if "industria_dev_password" in self.DATABASE_URL:
                raise RuntimeError(
                    "CRITICAL SECURITY CONFIGURATION ERROR: Default development password detected in production DATABASE_URL. "
                    "Set a secure, unique password in your production environment."
                )

            # 3. CORS validation
            if "*" in self.CORS_ORIGINS:
                raise RuntimeError(
                    "CRITICAL SECURITY CONFIGURATION ERROR: Wildcard '*' CORS origin is strictly forbidden in production. "
                    "Configure specific allowed frontend origins via CORS_ORIGINS."
                )

            # 4. Supabase validation if enabled
            if self.is_supabase_enabled:
                if not self.SUPABASE_JWT_SECRET and not self.SUPABASE_ANON_KEY:
                    raise RuntimeError(
                        "CRITICAL SECURITY CONFIGURATION ERROR: Supabase authentication enabled in production but missing "
                        "SUPABASE_JWT_SECRET."
                    )
        else:
            if ":memory:" in (self.DATABASE_URL or "").lower():
                raise RuntimeError(
                    "CRITICAL CONFIGURATION ERROR: In-memory databases are not permitted. "
                    "Configure a persistent database via DATABASE_URL."
                )
            if not (self.DATABASE_URL or "").strip() and self.APP_ENV != "testing":
                raise RuntimeError(
                    "CRITICAL CONFIGURATION ERROR: DATABASE_URL must be configured. "
                    "Set DATABASE_URL to your PostgreSQL connection string "
                    "(silent SQLite and in-memory database fallbacks are disabled)."
                )

settings = Settings()

# Validate configuration and ensure configured storage directory exists on import
settings.validate_configuration()
