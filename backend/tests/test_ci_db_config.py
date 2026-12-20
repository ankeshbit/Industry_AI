"""
Regression tests for CI PostgreSQL service health-check configuration
and backend test database isolation.
"""

import os
import re
from pathlib import Path

from backend.app.config import settings


def _extract_backend_tests_block(ci_text: str) -> str:
    match = re.search(
        r"^  backend-tests:\s*\n(?P<body>.*?)(?=^  \S|\Z)",
        ci_text,
        flags=re.MULTILINE | re.DOTALL,
    )
    assert match is not None, "backend-tests job not found in .github/workflows/ci.yml"
    return match.group("body")


def test_ci_postgres_healthcheck_uses_configured_role_and_database():
    """CI postgres health check must pass configured POSTGRES_USER and POSTGRES_DB (never default 'root')."""
    repo_root = Path(__file__).resolve().parents[2]
    ci_text = (repo_root / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8")
    backend_job = _extract_backend_tests_block(ci_text)

    user_match = re.search(r"POSTGRES_USER:\s*(\S+)", backend_job)
    db_match = re.search(r"POSTGRES_DB:\s*(\S+)", backend_job)
    pass_match = re.search(r"POSTGRES_PASSWORD:\s*(\S+)", backend_job)
    assert user_match and db_match and pass_match

    pg_user = user_match.group(1)
    pg_db = db_match.group(1)
    pg_pass = pass_match.group(1)

    options_match = re.search(
        r"options:\s*>-\s*\n(?P<opts>(?:\s+.*\n)+)",
        backend_job,
    )
    assert options_match is not None, "postgres service options block missing"
    options = " ".join(line.strip() for line in options_match.group("opts").splitlines())

    assert f"-U {pg_user}" in options
    assert f"-d {pg_db}" in options
    assert "-h 127.0.0.1" in options
    assert "--health-cmd pg_isready --health-interval" not in options

    expected_url = f"postgresql://{pg_user}:{pg_pass}@localhost:5432/{pg_db}"
    for step_name in (
        "Verify PostgreSQL test database connectivity",
        "Run Alembic migrations against PostgreSQL",
        "Seed database",
        "Run pytest test suite",
    ):
        step_match = re.search(
            rf"- name: {re.escape(step_name)}\s*\n(?P<step>.*?)(?=\n      - name:|\Z)",
            backend_job,
            flags=re.DOTALL,
        )
        assert step_match is not None, f"Missing CI step: {step_name}"
        assert f"DATABASE_URL: {expected_url}" in step_match.group("step")


def test_backend_tests_do_not_connect_to_unintended_external_database():
    """Backend test suite must use either explicit test DATABASE_URL or isolated temp SQLite, never .env production/Neon."""
    explicit_url = os.environ.get("DATABASE_URL")
    if explicit_url:
        assert "neon.tech" not in settings.DATABASE_URL.lower()
    else:
        assert settings.DATABASE_URL.startswith("sqlite:///")
        assert "test_lifespan.db" in settings.DATABASE_URL
