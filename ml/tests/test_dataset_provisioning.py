"""
Regression tests for reproducible AI4I 2020 dataset provisioning and CI integration.
Uses temporary directories and mocked network responses so tests require no internet access.
"""

import hashlib
import io
import os
import urllib.error
import urllib.request
import zipfile
from pathlib import Path

import pytest
import yaml

from ml.src.data import provision_dataset
from ml.src.features.schemas import (
    CATEGORICAL_FEATURES,
    FAILURE_MODE_TARGETS,
    IDENTIFIER_COLUMNS,
    NUMERICAL_FEATURES,
    PRIMARY_TARGET,
)


def _make_valid_csv_bytes() -> bytes:
    cols = (
        IDENTIFIER_COLUMNS
        + CATEGORICAL_FEATURES
        + NUMERICAL_FEATURES
        + [PRIMARY_TARGET]
        + FAILURE_MODE_TARGETS
    )
    header = ",".join(cols)
    row = "1,M14860,M,298.1,308.6,1551,42.8,0,0,0,0,0,0,0"
    return f"{header}\n{row}\n".encode("utf-8")


def _zip_bytes(entries: dict[str, bytes]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for name, data in entries.items():
            zf.writestr(name, data)
    return buf.getvalue()


class _FakeHTTPResponse:
    def __init__(self, payload: bytes, status: int = 200):
        self._payload = payload
        self.status = status

    def read(self, amt: int = -1) -> bytes:
        return self._payload if amt < 0 else self._payload[:amt]

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc_val, exc_tb):
        return False


def test_existing_valid_dataset_skips_download_and_is_not_overwritten(monkeypatch, tmp_path):
    csv_bytes = _make_valid_csv_bytes()
    expected_sha = hashlib.sha256(csv_bytes).hexdigest()
    target = tmp_path / "raw" / "ai4i2020.csv"
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(csv_bytes)

    old_ns = 1_700_000_000_000_000_000
    os.utime(target, ns=(old_ns, old_ns))
    before_stat = target.stat()

    def fail_if_called(*args, **kwargs):
        raise AssertionError("Network download should not be called when dataset is already valid.")

    monkeypatch.setattr(urllib.request, "urlopen", fail_if_called)

    out = provision_dataset.provision_ai4i_dataset(
        target_path=target,
        expected_checksum=expected_sha,
    )
    after_stat = target.stat()

    assert out == target
    assert target.read_bytes() == csv_bytes
    assert after_stat.st_mtime_ns == before_stat.st_mtime_ns


def test_missing_dataset_and_missing_directory_successfully_downloaded(monkeypatch, tmp_path):
    csv_bytes = _make_valid_csv_bytes()
    expected_sha = hashlib.sha256(csv_bytes).hexdigest()
    archive = _zip_bytes({"ai4i2020.csv": csv_bytes})

    target = tmp_path / "nonexistent" / "datasets" / "raw" / "ai4i2020.csv"
    assert not target.parent.exists()

    monkeypatch.setattr(
        urllib.request,
        "urlopen",
        lambda req, timeout=30.0: _FakeHTTPResponse(archive, status=200),
    )

    out = provision_dataset.provision_ai4i_dataset(
        target_path=target,
        expected_checksum=expected_sha,
    )

    assert out == target
    assert target.is_file()
    assert target.read_bytes() == csv_bytes


def test_invalid_downloaded_checksum_fails_and_does_not_write_file(monkeypatch, tmp_path):
    csv_bytes = _make_valid_csv_bytes()
    archive = _zip_bytes({"ai4i2020.csv": csv_bytes})
    target = tmp_path / "raw" / "ai4i2020.csv"

    monkeypatch.setattr(
        urllib.request,
        "urlopen",
        lambda req, timeout=30.0: _FakeHTTPResponse(archive, status=200),
    )

    with pytest.raises(ValueError, match="SHA-256 checksum mismatch"):
        provision_dataset.provision_ai4i_dataset(
            target_path=target,
            expected_checksum="0" * 64,
        )

    assert not target.exists()


def test_corrupt_existing_file_rejected_in_verify_only_mode(tmp_path):
    target = tmp_path / "raw" / "ai4i2020.csv"
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(b"corrupt-data")

    with pytest.raises(ValueError, match="Checksum mismatch"):
        provision_dataset.provision_ai4i_dataset(
            target_path=target,
            expected_checksum="f" * 64,
            verify_only=True,
        )


def test_download_source_unavailable_raises_runtime_error(monkeypatch, tmp_path):
    target = tmp_path / "raw" / "ai4i2020.csv"
    attempts = {"count": 0}

    def fail_urlopen(req, timeout=30.0):
        attempts["count"] += 1
        raise urllib.error.URLError("Connection timed out")

    monkeypatch.setattr(urllib.request, "urlopen", fail_urlopen)

    with pytest.raises(RuntimeError, match="Failed to download authoritative AI4I dataset"):
        provision_dataset.provision_ai4i_dataset(
            target_path=target,
            max_retries=2,
            retry_delay_seconds=0.0,
        )

    assert attempts["count"] == 2
    assert not target.exists()


@pytest.mark.parametrize(
    "payload,expected_msg",
    [
        (b"", "Empty response received"),
        (b"not-a-zip-file", "archive is malformed"),
        (_zip_bytes({"readme.txt": b"no csv here"}), "does not contain 'ai4i2020.csv'"),
        (_zip_bytes({"ai4i2020.csv": b""}), "CSV is empty"),
        (_zip_bytes({"ai4i2020.csv": b"col_a,col_b\n1,2\n"}), "missing required columns"),
    ],
)
def test_empty_or_malformed_downloads_fail_cleanly(monkeypatch, tmp_path, payload, expected_msg):
    target = tmp_path / "raw" / "ai4i2020.csv"

    monkeypatch.setattr(
        urllib.request,
        "urlopen",
        lambda req, timeout=30.0: _FakeHTTPResponse(payload, status=200),
    )

    with pytest.raises(ValueError, match=expected_msg):
        provision_dataset.provision_ai4i_dataset(
            target_path=target,
            max_retries=1,
        )

    assert not target.exists()


def test_ci_workflow_provisions_dataset_before_model_artifacts():
    repo_root = Path(__file__).resolve().parents[2]
    ci_data = yaml.safe_load((repo_root / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8"))

    for job_name in ("backend-tests", "ml-tests"):
        steps = ci_data["jobs"][job_name]["steps"]
        runs = [s.get("run", "") for s in steps]
        ds_idx = next(i for i, r in enumerate(runs) if "ml.src.data.provision_dataset" in r)
        art_idx = next(i for i, r in enumerate(runs) if "ml.src.models.provision_artifacts" in r)
        assert ds_idx < art_idx, f"{job_name}: dataset provisioning must precede artifact provisioning"

    dockerfile_text = (repo_root / "Dockerfile.backend").read_text(encoding="utf-8")
    assert "ml.src.data.provision_dataset" in dockerfile_text
    assert dockerfile_text.index("ml.src.data.provision_dataset") < dockerfile_text.index(
        "ml.src.models.provision_artifacts"
    )
