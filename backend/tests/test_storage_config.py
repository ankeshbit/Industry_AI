"""
Regression tests for STORAGE_DIR environment variable handling, directory creation,
and end-to-end upload/retrieval storage operations.
"""

import io
import os
import subprocess
import sys
from pathlib import Path

import pytest

from backend.app.config import Settings, resolve_storage_dir, settings
from backend.app.models.dataset import DatasetVersion


SAMPLE_CSV = (
    "Air temperature [K],Process temperature [K],Rotational speed [rpm],Torque [Nm],Tool wear [min]\n"
    "298.1,308.6,1551,42.8,0\n"
    "298.2,308.7,1408,46.3,3\n"
    "298.1,308.5,1498,49.4,5\n"
)


def test_storage_dir_defaults_to_base_dir_storage_when_absent_or_blank(monkeypatch, tmp_path):
    """When STORAGE_DIR is unset or blank, BASE_DIR / 'storage' must be preserved."""
    monkeypatch.delenv("STORAGE_DIR", raising=False)
    fresh_settings = Settings()
    assert fresh_settings.STORAGE_DIR == fresh_settings.BASE_DIR / "storage"

    assert resolve_storage_dir("", base_dir=tmp_path) == tmp_path / "storage"
    assert resolve_storage_dir("   ", base_dir=tmp_path) == tmp_path / "storage"

    monkeypatch.setenv("STORAGE_DIR", "   ")
    blank_settings = Settings()
    assert blank_settings.STORAGE_DIR == blank_settings.BASE_DIR / "storage"


def test_storage_dir_uses_exact_configured_directory_and_creates_it(monkeypatch, tmp_path):
    """When STORAGE_DIR is set, Settings uses that exact path and creates it if missing."""
    target_dir = tmp_path / "nested" / "custom_storage"
    assert not target_dir.exists()

    monkeypatch.setenv("STORAGE_DIR", str(target_dir))
    configured = Settings()
    assert configured.STORAGE_DIR == target_dir

    configured.validate_configuration()
    assert target_dir.exists() and target_dir.is_dir()


def test_storage_dir_relative_path_resolves_against_base_dir(tmp_path):
    """Relative STORAGE_DIR values (like .env.example's STORAGE_DIR=storage) resolve from BASE_DIR."""
    resolved = resolve_storage_dir("custom_rel/storage", base_dir=tmp_path)
    assert resolved == (tmp_path / "custom_rel" / "storage").resolve()


def test_storage_dir_posix_container_path_resolution():
    """Docker Compose supplies STORAGE_DIR=/app/storage; verify exact resolution on POSIX path semantics."""
    # On POSIX, Path('/app/storage').is_absolute() is True; on Windows test resolve_storage_dir logic via PurePosix check
    if os.name == "posix":
        assert resolve_storage_dir("/app/storage") == Path("/app/storage")
    else:
        drive_abs = Path(Path.cwd().anchor) / "app" / "storage"
        assert resolve_storage_dir(str(drive_abs)) == drive_abs


def test_storage_dir_subprocess_import_honors_env_and_creates_directory(tmp_path):
    """Fresh backend.app.config import uses STORAGE_DIR from environment and creates missing directory."""
    repo_root = Path(__file__).resolve().parents[2]
    custom_dir = tmp_path / "boot_storage"
    assert not custom_dir.exists()

    env = {
        **os.environ,
        "APP_ENV": "testing",
        "STORAGE_DIR": str(custom_dir),
    }
    result = subprocess.run(
        [
            sys.executable,
            "-c",
            "from backend.app.config import settings; print(settings.STORAGE_DIR)",
        ],
        cwd=repo_root,
        env=env,
        capture_output=True,
        text=True,
    )
    assert result.returncode == 0, result.stderr
    assert Path(result.stdout.strip()) == custom_dir
    assert custom_dir.exists() and custom_dir.is_dir()


def test_storage_dir_rejects_existing_regular_file(monkeypatch, tmp_path):
    """If STORAGE_DIR points to an existing regular file, validation raises a clear RuntimeError."""
    file_path = tmp_path / "not_a_directory"
    file_path.write_text("occupied", encoding="utf-8")

    monkeypatch.setenv("STORAGE_DIR", str(file_path))
    bad_settings = Settings()
    with pytest.raises(RuntimeError, match="not a directory"):
        bad_settings.ensure_storage_dir()


def test_file_upload_and_retrieval_use_configured_storage_dir(
    client, tenant_fixture, db_session, monkeypatch, tmp_path
):
    """Upload, preview retrieval, and validation must read/write exclusively inside configured STORAGE_DIR."""
    custom_storage = tmp_path / "isolated_storage"
    monkeypatch.setattr(settings, "STORAGE_DIR", custom_storage)
    settings.ensure_storage_dir()

    m_resp = client.post(
        "/api/v1/machines",
        json={
            "asset_tag": "STRG-01",
            "name": "Storage Test Spindle",
            "category_code": "GENERAL_MACHINE_TOOL",
        },
        headers=tenant_fixture["headers"],
    )
    assert m_resp.status_code == 201, m_resp.text
    machine_id = m_resp.json()["id"]

    ds_resp = client.post(
        f"/api/v1/machines/{machine_id}/datasets",
        json={"name": "Custom Storage Dataset"},
        headers=tenant_fixture["headers"],
    )
    assert ds_resp.status_code == 201, ds_resp.text
    dataset_id = ds_resp.json()["id"]

    files = {"file": ("readings.csv", io.BytesIO(SAMPLE_CSV.encode("utf-8")), "text/csv")}
    up_resp = client.post(
        f"/api/v1/datasets/{dataset_id}/versions/upload",
        files=files,
        headers=tenant_fixture["headers"],
    )
    assert up_resp.status_code == 201, up_resp.text
    vid = up_resp.json()["dataset_version_id"]

    dv = db_session.query(DatasetVersion).filter(DatasetVersion.id == vid).first()
    assert dv is not None
    expected_file = (custom_storage / dv.storage_key).resolve()
    assert expected_file.exists()
    assert expected_file.is_relative_to(custom_storage.resolve())

    # Retrieve version metadata & preview from the configured storage path
    details_resp = client.get(f"/api/v1/dataset-versions/{vid}", headers=tenant_fixture["headers"])
    assert details_resp.status_code == 200, details_resp.text
    assert details_resp.json()["row_count"] == 3

    # Clear precomputed preview or delete old ValidationReport to prove preview re-reads from custom_storage
    from backend.app.models.dataset import ValidationReport

    db_session.query(ValidationReport).filter(
        ValidationReport.dataset_version_id == vid
    ).delete()
    db_session.commit()

    preview_resp = client.get(
        f"/api/v1/dataset-versions/{vid}/preview",
        headers=tenant_fixture["headers"],
    )
    assert preview_resp.status_code == 200, preview_resp.text
    preview_data = preview_resp.json()
    assert len(preview_data["preview"]) == 3
