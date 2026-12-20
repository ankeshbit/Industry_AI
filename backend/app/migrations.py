"""
Authoritative Alembic Schema Migration & Verification Utilities for INDUSTRIA AI.

Replaces ad-hoc Base.metadata.create_all() calls and silent DDL fallbacks with:
1. Locked Alembic migration execution (preventing multi-instance race conditions).
2. Strict startup verification of alembic_version heads and required tables.
3. Clear, non-silent diagnostic error reporting on schema mismatch or migration failure.
"""

import logging
import threading
from pathlib import Path
from typing import Any, Dict, Optional, Set

from alembic import command
from alembic.config import Config
from alembic.runtime.migration import MigrationContext
from alembic.script import ScriptDirectory
from sqlalchemy import inspect as sa_inspect, text
from sqlalchemy.engine import Engine

import backend.app.models  # noqa: F401  (registers all SQLAlchemy models on Base.metadata)
from backend.app.config import settings
from backend.app.database import Base, build_connect_args, normalize_database_url

logger = logging.getLogger("industria_ai.migrations")

_MIGRATION_THREAD_LOCK = threading.Lock()
_POSTGRES_MIGRATION_ADVISORY_LOCK_ID = 728391045


def _redact_url(raw_url: str) -> str:
    if "@" in raw_url and "://" in raw_url:
        scheme, rest = raw_url.split("://", 1)
        auth, host = rest.split("@", 1)
        if ":" in auth:
            user, _ = auth.split(":", 1)
            return f"{scheme}://{user}:***@{host}"
        return f"{scheme}://***@{host}"
    return raw_url


def build_alembic_config(database_url: Optional[str] = None) -> Config:
    """Builds an Alembic Config anchored to the repository alembic.ini and script directory."""
    ini_path = settings.BASE_DIR / "alembic.ini"
    script_dir = settings.BASE_DIR / "alembic"
    if not ini_path.exists():
        raise RuntimeError(f"Alembic configuration file missing at {ini_path}")
    if not script_dir.exists():
        raise RuntimeError(f"Alembic migrations directory missing at {script_dir}")

    cfg = Config(str(ini_path))
    cfg.set_main_option("script_location", str(script_dir))

    if database_url:
        normalized = normalize_database_url(database_url)
        cfg.set_main_option("sqlalchemy.url", normalized.replace("%", "%%"))
    return cfg


def get_expected_head_revisions(cfg: Optional[Config] = None) -> Set[str]:
    """Returns the authoritative Alembic head revision IDs from alembic/versions/."""
    alembic_cfg = cfg or build_alembic_config()
    script = ScriptDirectory.from_config(alembic_cfg)
    heads = set(script.get_heads())
    if not heads:
        raise RuntimeError("No Alembic migration heads found in alembic/versions/.")
    return heads


def verify_database_schema(db_engine: Engine) -> Dict[str, Any]:
    """
    Verifies database connectivity, Alembic head revision status, and required SQLAlchemy tables.
    Raises RuntimeError with clear remediation guidance if anything is missing or behind head.
    """
    redacted_url = db_engine.url.render_as_string(hide_password=True)
    expected_heads = get_expected_head_revisions()
    expected_tables = set(Base.metadata.tables.keys())

    try:
        with db_engine.connect() as conn:
            conn.execute(text("SELECT 1"))
            context = MigrationContext.configure(conn)
            current_heads = set(context.get_current_heads())
            existing_tables = set(sa_inspect(conn).get_table_names())
    except Exception as exc:
        logger.error("Database connectivity/schema inspection failed (%s): %s", redacted_url, exc)
        raise RuntimeError(
            f"Database connectivity or schema inspection failed for {redacted_url}: {exc}"
        ) from exc

    missing_tables = sorted(expected_tables - existing_tables)
    if current_heads != expected_heads or missing_tables:
        msg = (
            f"Database schema is not ready or not migrated to Alembic head ({redacted_url}). "
            f"Current Alembic revision(s): {sorted(current_heads) or 'none'}; "
            f"Expected head(s): {sorted(expected_heads)}; "
            f"Missing tables: {missing_tables or 'none'}. "
            "Run 'alembic upgrade head' (or the migrator service) before starting API/worker processes."
        )
        logger.error(msg)
        raise RuntimeError(msg)

    return {
        "status": "at_head",
        "current_heads": sorted(current_heads),
        "expected_heads": sorted(expected_heads),
    }


def run_alembic_migrations(db_engine: Engine) -> None:
    """
    Applies pending Alembic migrations up to 'head' under lock protection.
    Never swallows exceptions; raises RuntimeError with full diagnostic details on failure.
    """
    raw_url = db_engine.url.render_as_string(hide_password=False)
    redacted_url = db_engine.url.render_as_string(hide_password=True)
    cfg = build_alembic_config(database_url=raw_url)

    with _MIGRATION_THREAD_LOCK:
        logger.info("Applying Alembic migrations (upgrade head) for %s ...", redacted_url)
        try:
            if db_engine.dialect.name == "postgresql":
                # Serialize concurrent migration attempts across multiple containers/processes
                with db_engine.connect().execution_options(isolation_level="AUTOCOMMIT") as lock_conn:
                    lock_conn.execute(
                        text("SELECT pg_advisory_lock(:lock_id)"),
                        {"lock_id": _POSTGRES_MIGRATION_ADVISORY_LOCK_ID},
                    )
                    try:
                        command.upgrade(cfg, "head")
                    finally:
                        lock_conn.execute(
                            text("SELECT pg_advisory_unlock(:lock_id)"),
                            {"lock_id": _POSTGRES_MIGRATION_ADVISORY_LOCK_ID},
                        )
            else:
                command.upgrade(cfg, "head")
        except Exception as exc:
            logger.error("Alembic migration failed for %s: %s", redacted_url, exc, exc_info=True)
            raise RuntimeError(f"Alembic migration failed for {redacted_url}: {exc}") from exc

        logger.info("Alembic migrations completed cleanly for %s.", redacted_url)


def ensure_database_schema(
    db_engine: Engine,
    allow_auto_migrate: Optional[bool] = None,
) -> Dict[str, Any]:
    """
    Ensures the target database schema is at the authoritative Alembic head before service startup.
    - If schema is already at head, returns verification metadata immediately.
    - In production (or when RUN_MIGRATIONS_ON_STARTUP=false), fails fast without attempting DDL
      so multiple API/worker instances never race to migrate.
    - In standalone development mode (when allow_auto_migrate is enabled), acquires the migration
      lock, executes Alembic upgrade head, and re-verifies schema state.
    """
    try:
        return verify_database_schema(db_engine)
    except RuntimeError:
        should_auto_migrate = (
            settings.RUN_MIGRATIONS_ON_STARTUP
            if allow_auto_migrate is None
            else allow_auto_migrate
        )
        if settings.APP_ENV == "production" or not should_auto_migrate:
            raise

        run_alembic_migrations(db_engine)
        return verify_database_schema(db_engine)
