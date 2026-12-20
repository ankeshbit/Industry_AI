"""
Database Engine and Session Configuration for INDUSTRIA AI (PRD v1.2 §12)
Uses PostgreSQL as the primary database with connection pooling, SSL, and connect timeouts.
Enforces foreign key constraints, session rollback on error, and explicit connection checks.
"""

import logging
import sqlite3
from contextvars import ContextVar
from typing import Any, Dict, Generator, Optional
import uuid
from urllib.parse import urlparse
from sqlalchemy import create_engine, event, text
from sqlalchemy.orm import declarative_base, sessionmaker, Session
from sqlalchemy.engine import Engine
from backend.app.config import normalize_database_url, resolve_database_url, settings

logger = logging.getLogger("backend.database")

# Thread-local / ContextVar for tenant isolation (PRD v1.2 §8.1)
current_tenant_id: ContextVar[Optional[uuid.UUID]] = ContextVar("current_tenant_id", default=None)


def build_connect_args(database_url: str) -> dict:
    """Builds dialect-appropriate connection arguments for SQLite, local Postgres, and cloud Postgres."""
    if not (database_url or "").strip():
        raise RuntimeError(
            "CRITICAL CONFIGURATION ERROR: DATABASE_URL must be configured before creating a database engine."
        )
    if database_url.startswith("sqlite"):
        return {"check_same_thread": False}

    args: dict = {}
    lower_url = database_url.lower()
    if "sslmode=" not in lower_url:
        parsed = urlparse(database_url)
        host = (parsed.hostname or "").lower()
        is_local_host = host in ("localhost", "127.0.0.1", "::1", "db", "postgres")
        if "neon.tech" in host or (settings.APP_ENV == "production" and not is_local_host):
            args["sslmode"] = "require"
        elif not is_local_host:
            args["sslmode"] = "prefer"
    return args


def create_configured_engine(database_url: str) -> Engine:
    """Creates a SQLAlchemy engine for the configured database URL without silent fallbacks."""
    resolved_url = resolve_database_url(database_url)
    connect_args = build_connect_args(resolved_url)
    engine_kwargs: Dict[str, Any] = {
        "pool_pre_ping": True,
        "echo": False,
    }

    if not resolved_url.startswith("sqlite"):
        if "connect_timeout=" not in resolved_url.lower():
            connect_args.setdefault("connect_timeout", 5)
        # PostgreSQL configuration with pooling & SSL support (PRD v1.2 §12)
        # - pool_pre_ping: validates connections on checkout (handles cold-starts and compute resumes)
        # - pool_recycle: proactively recycles idle connections before PgBouncer timeouts
        # - pool_size / max_overflow: bounds client connections for serverless compute limits
        engine_kwargs.update({
            "pool_size": 10,
            "max_overflow": 20,
            "pool_recycle": 300,
            "pool_timeout": 30,
        })

    return create_engine(
        resolved_url,
        connect_args=connect_args,
        **engine_kwargs,
    )


# Engine setup (fails loudly if DATABASE_URL is missing or uses :memory:)
_effective_database_url = resolve_database_url(settings.DATABASE_URL)
engine = create_configured_engine(_effective_database_url)


# Enable SQLite foreign key support when SQLite is explicitly used in isolated tests
@event.listens_for(Engine, "connect")
def set_sqlite_pragma(dbapi_connection, connection_record):
    # Decide from the actual DBAPI connection: other engines (e.g. test engines) must also get FK enforcement,
    # and a PostgreSQL connection must never receive a SQLite PRAGMA.
    if isinstance(dbapi_connection, sqlite3.Connection):
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()


def check_database_connection(db_engine: Optional[Engine] = None) -> Dict[str, Any]:
    """
    Verifies database connectivity by executing SELECT 1.
    Logs and raises a clear RuntimeError with redacted connection details on failure.
    """
    target_engine = db_engine or engine
    redacted_url = settings.get_redacted_database_url()
    try:
        with target_engine.connect() as conn:
            conn.execute(text("SELECT 1"))
        return {
            "connected": True,
            "dialect": target_engine.dialect.name,
            "url": redacted_url,
        }
    except Exception as exc:
        logger.error("Database connectivity check failed (%s): %s", redacted_url, exc)
        raise RuntimeError(
            f"Database connectivity check failed ({redacted_url}): {exc}"
        ) from exc


SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
Base = declarative_base()


def get_db() -> Generator[Session, None, None]:
    """Dependency that yields a database session, rolls back on exception, and always closes it."""
    db = SessionLocal()
    try:
        yield db
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()

