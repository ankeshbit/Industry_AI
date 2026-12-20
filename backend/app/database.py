"""
Database Engine and Session Configuration for INDUSTRIA AI (PRD v1.2 §12)
Supports PostgreSQL for production with SQLite fallback for local test execution.
Enforces foreign key checks and provides TenantContext binding.
"""

import sqlite3
from contextvars import ContextVar
from typing import Generator, Optional
import uuid
from urllib.parse import urlparse
from sqlalchemy import create_engine, event
from sqlalchemy.orm import declarative_base, sessionmaker, Session
from sqlalchemy.engine import Engine
from backend.app.config import settings

# Thread-local / ContextVar for tenant isolation (PRD v1.2 §8.1)
current_tenant_id: ContextVar[Optional[uuid.UUID]] = ContextVar("current_tenant_id", default=None)


def normalize_database_url(raw_url: str) -> str:
    """Normalizes postgres:// and postgresql:// URLs to use psycopg2."""
    if raw_url.startswith("postgres://"):
        return raw_url.replace("postgres://", "postgresql+psycopg2://", 1)
    if raw_url.startswith("postgresql://") and not raw_url.startswith("postgresql+"):
        return raw_url.replace("postgresql://", "postgresql+psycopg2://", 1)
    return raw_url


def build_connect_args(database_url: str) -> dict:
    """Builds dialect-appropriate connection arguments for SQLite, local Postgres, and cloud Postgres."""
    if database_url.startswith("sqlite"):
        return {"check_same_thread": False}

    args: dict = {}
    if "sslmode=" not in database_url.lower():
        parsed = urlparse(database_url)
        host = (parsed.hostname or "").lower()
        is_local_host = host in ("localhost", "127.0.0.1", "::1", "db", "postgres")
        if "neon.tech" in host or (settings.APP_ENV == "production" and not is_local_host):
            args["sslmode"] = "require"
        elif not is_local_host:
            args["sslmode"] = "prefer"
    return args


# Engine setup
connect_args = build_connect_args(settings.DATABASE_URL)
engine_kwargs = {
    "pool_pre_ping": True,
    "echo": False,
}

if not settings.DATABASE_URL.startswith("sqlite"):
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

engine = create_engine(
    settings.DATABASE_URL,
    connect_args=connect_args,
    **engine_kwargs
)

# Enable SQLite foreign key support
@event.listens_for(Engine, "connect")
def set_sqlite_pragma(dbapi_connection, connection_record):
    # Decide from the actual DBAPI connection: other engines (e.g. test engines) must also get FK enforcement,
    # and a PostgreSQL connection must never receive a SQLite PRAGMA.
    if isinstance(dbapi_connection, sqlite3.Connection):
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()

SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
Base = declarative_base()

def get_db() -> Generator[Session, None, None]:
    """Dependency that yields a database session and handles rollback/close."""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()

