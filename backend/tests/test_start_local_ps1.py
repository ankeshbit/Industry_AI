"""
Regression tests for Windows 11 local startup/shutdown launcher (start_local.ps1)
and README.md local development instructions.
"""

import os
import re
import shutil
import socket
import subprocess
import sys
import time
from pathlib import Path

import pytest


REPO_ROOT = Path(__file__).resolve().parents[2]
START_PS1 = REPO_ROOT / "start_local.ps1"
README_MD = REPO_ROOT / "README.md"


def _run_ps(ps_code: str, cwd: Path, env: dict | None = None) -> subprocess.CompletedProcess:
    ps_exe = shutil.which("powershell.exe") or shutil.which("pwsh")
    assert ps_exe is not None, "PowerShell executable not available"
    return subprocess.run(
        [ps_exe, "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", ps_code],
        cwd=cwd,
        env=env,
        capture_output=True,
        text=True,
        timeout=30,
    )


def test_start_local_ps1_contract_and_no_hardcoded_user_paths():
    """Verify start_local.ps1 follows Windows-safe path/secret/cleanup rules and README documents startup/shutdown."""
    script_text = START_PS1.read_text(encoding="utf-8")
    assert "C:\\Users\\" not in script_text
    assert "C:/Users/" not in script_text
    assert "Format-RedactedDatabaseUrl" in script_text
    assert "Assert-PostgresDatabaseUrl" in script_text
    assert "Assert-PortFree" in script_text
    assert "Stop-OwnedProcessTree" in script_text
    assert "ml.src.models.provision_artifacts" in script_text
    assert "alembic" in script_text.lower() and "upgrade" in script_text
    assert "backend.app.seed" in script_text
    assert "backend.app.worker" in script_text
    assert "Wait-HttpEndpointReady" in script_text

    readme_text = README_MD.read_text(encoding="utf-8")
    assert ".\\start_local.ps1" in readme_text
    assert "PreflightOnly" in readme_text
    assert "Clean Shutdown" in readme_text
    assert "Ctrl+C" in readme_text


@pytest.mark.skipif(sys.platform != "win32" or shutil.which("powershell.exe") is None, reason="Windows PowerShell 5.1 only")
def test_start_local_detects_missing_venv_in_path_with_spaces(tmp_path):
    """Paths containing spaces and missing .venv must produce a clear, non-zero error."""
    spaced_repo = tmp_path / "Industry AI Local"
    spaced_repo.mkdir()
    shutil.copy2(START_PS1, spaced_repo / "start_local.ps1")

    env = {k: v for k, v in os.environ.items() if k.upper() != "DATABASE_URL"}
    res = subprocess.run(
        ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(spaced_repo / "start_local.ps1")],
        cwd=spaced_repo,
        env=env,
        capture_output=True,
        text=True,
        timeout=30,
    )
    assert res.returncode != 0
    combined = res.stdout + res.stderr
    assert "Python virtual environment not found" in combined
    assert "python -m venv .venv" in combined


@pytest.mark.skipif(sys.platform != "win32" or shutil.which("powershell.exe") is None, reason="Windows PowerShell 5.1 only")
def test_start_local_missing_env_sqlite_rejection_and_secret_redaction(tmp_path):
    """
    1. Missing .env (without DATABASE_URL) fails clearly.
    2. SQLite DATABASE_URL is rejected without fallback.
    3. Unreachable PostgreSQL fails cleanly and redacts password in output.
    """
    spaced_repo = tmp_path / "My Industry App"
    (spaced_repo / ".venv" / "Scripts").mkdir(parents=True)
    (spaced_repo / ".venv" / "Scripts" / "python.exe").write_text("", encoding="utf-8")
    (spaced_repo / ".venv" / "Scripts" / "alembic.exe").write_text("", encoding="utf-8")
    (spaced_repo / "frontend" / "node_modules" / ".bin").mkdir(parents=True)
    (spaced_repo / "frontend" / "node_modules" / ".bin" / "vite.cmd").write_text("", encoding="utf-8")
    shutil.copy2(START_PS1, spaced_repo / "start_local.ps1")

    clean_env = {k: v for k, v in os.environ.items() if k.upper() != "DATABASE_URL"}

    # Case 1: Missing .env
    res_missing = subprocess.run(
        ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(spaced_repo / "start_local.ps1"), "-PreflightOnly"],
        cwd=spaced_repo,
        env=clean_env,
        capture_output=True,
        text=True,
        timeout=30,
    )
    assert res_missing.returncode != 0
    assert "'.env' was not found" in (res_missing.stdout + res_missing.stderr)

    # Case 2: SQLite rejected
    (spaced_repo / ".env").write_text("DATABASE_URL=sqlite:///./industria_ai.db\n", encoding="utf-8")
    res_sqlite = subprocess.run(
        ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(spaced_repo / "start_local.ps1"), "-PreflightOnly"],
        cwd=spaced_repo,
        env=clean_env,
        capture_output=True,
        text=True,
        timeout=30,
    )
    assert res_sqlite.returncode != 0
    assert "SQLite and in-memory databases are not permitted" in (res_sqlite.stdout + res_sqlite.stderr)

    # Case 3: Secret redaction on PostgreSQL URL formatting and unreachable port check
    secret_pw = "SuperSensitivePgPass987!"
    quoted_start = str(START_PS1).replace("'", "''")
    ps_redact = (
        f". '{quoted_start}' -SkipMain; "
        f"$redacted = Format-RedactedDatabaseUrl 'postgresql+psycopg2://pgadmin:{secret_pw}@127.0.0.1:59998/mydb'; "
        f"Write-Output $redacted"
    )
    res_redact = _run_ps(ps_redact, cwd=REPO_ROOT, env=clean_env)
    assert res_redact.returncode == 0
    assert secret_pw not in res_redact.stdout
    assert "pgadmin:***@127.0.0.1:59998/mydb" in res_redact.stdout


@pytest.mark.skipif(sys.platform != "win32" or shutil.which("powershell.exe") is None, reason="Windows PowerShell 5.1 only")
def test_start_local_detects_occupied_port_without_killing_unrelated_process():
    """Assert-PortFree must fail loudly when a TCP port is already occupied and never kill the unrelated listener."""
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.bind(("127.0.0.1", 0))
    sock.listen(1)
    bound_port = sock.getsockname()[1]
    try:
        quoted_start = str(START_PS1).replace("'", "''")
        ps_code = (
            f". '{quoted_start}' -SkipMain; "
            f"try {{ Assert-PortFree -Port {bound_port} -ServiceName 'FastAPI Backend'; exit 0 }} "
            f"catch {{ Write-Output $_.Exception.Message; exit 2 }}"
        )
        res = _run_ps(ps_code, cwd=REPO_ROOT)
        assert res.returncode == 2
        assert f"Port {bound_port} required by FastAPI Backend is already in use" in res.stdout
    finally:
        sock.close()


@pytest.mark.skipif(sys.platform != "win32" or shutil.which("powershell.exe") is None, reason="Windows PowerShell 5.1 only")
def test_stop_owned_process_tree_only_stops_owned_processes():
    """Stop-OwnedProcessTree must terminate the tracked child PID without affecting unrelated processes."""
    owned = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])
    unrelated = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])
    try:
        quoted_start = str(START_PS1).replace("'", "''")
        ps_code = (
            f". '{quoted_start}' -SkipMain; "
            f"$p = Get-Process -Id {owned.pid}; "
            f"Stop-OwnedProcessTree -Process $p -Label 'Owned Child'"
        )
        res = _run_ps(ps_code, cwd=REPO_ROOT)
        assert res.returncode == 0, res.stderr
        owned.wait(timeout=5)
        assert owned.poll() is not None, "Owned process should have been terminated"
        assert unrelated.poll() is None, "Unrelated process must remain running untouched"
    finally:
        if owned.poll() is None:
            owned.kill()
        if unrelated.poll() is None:
            unrelated.kill()
        unrelated.wait(timeout=5)


@pytest.mark.skipif(sys.platform != "win32" or shutil.which("powershell.exe") is None, reason="Windows PowerShell 5.1 only")
def test_start_local_unreachable_postgres_gives_clear_error(tmp_path):
    """If PostgreSQL is offline, start_local.ps1 reports a clear PostgreSQL error without password leakage."""
    secret_pw = "OfflinePgSecret42!"
    env = {
        **os.environ,
        "DATABASE_URL": f"postgresql+psycopg2://postgres:{secret_pw}@127.0.0.1:59997/nonexistent",
        "APP_ENV": "development",
    }
    res = subprocess.run(
        [
            "powershell.exe",
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            str(START_PS1),
            "-ApiPort",
            "18991",
            "-FrontendPort",
            "13991",
            "-PreflightOnly",
        ],
        cwd=REPO_ROOT,
        env=env,
        capture_output=True,
        text=True,
        timeout=30,
    )
    assert res.returncode != 0
    combined = res.stdout + res.stderr
    assert "PostgreSQL is unavailable or rejected the connection" in combined
    assert secret_pw not in combined
    assert "postgres:***@127.0.0.1:59997/nonexistent" in combined
