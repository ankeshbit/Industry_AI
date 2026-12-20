"""
Reproducible AI4I 2020 Dataset Provisioning & Verification Module
Downloads the authoritative AI4I 2020 Predictive Maintenance Dataset from UCI,
extracts ai4i2020.csv, verifies SHA-256 checksum integrity, and caches locally.
"""

import argparse
import hashlib
import io
import os
import sys
import tempfile
import time
import urllib.error
import urllib.request
import zipfile
from pathlib import Path
from typing import Optional

import pandas as pd

# Add project root to sys.path when invoked directly or as module
ROOT_DIR = Path(__file__).resolve().parent.parent.parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from ml.src.data.loader import compute_file_checksum
from ml.src.features.schemas import (
    AI4I_SHA256_CHECKSUM,
    CATEGORICAL_FEATURES,
    FAILURE_MODE_TARGETS,
    IDENTIFIER_COLUMNS,
    NUMERICAL_FEATURES,
    PRIMARY_TARGET,
)

# Authoritative source documented in docs/DATASET_NOTES.md (UCI ML Repository Dataset ID: 601)
AI4I_DATASET_URL: str = (
    "https://archive.ics.uci.edu/static/public/601/"
    "ai4i+2020+predictive+maintenance+dataset.zip"
)
AI4I_ARCHIVE_MEMBER: str = "ai4i2020.csv"
DEFAULT_DATASET_PATH: Path = ROOT_DIR / "ml" / "datasets" / "raw" / "ai4i2020.csv"
MAX_ARCHIVE_BYTES: int = 25 * 1024 * 1024  # 25 MB safety limit


def _validate_csv_bytes(csv_bytes: bytes) -> None:
    """Validates that extracted CSV bytes are non-empty, parseable, and have all required columns."""
    if not csv_bytes or not csv_bytes.strip():
        raise ValueError("Downloaded AI4I dataset CSV is empty.")

    try:
        df = pd.read_csv(io.BytesIO(csv_bytes))
    except Exception as exc:
        raise ValueError(f"Downloaded AI4I dataset CSV is malformed: {exc}") from exc

    if df.empty:
        raise ValueError("Downloaded AI4I dataset CSV contains zero data rows.")

    required_cols = (
        IDENTIFIER_COLUMNS
        + CATEGORICAL_FEATURES
        + NUMERICAL_FEATURES
        + [PRIMARY_TARGET]
        + FAILURE_MODE_TARGETS
    )
    missing = [col for col in required_cols if col not in df.columns]
    if missing:
        raise ValueError(f"Downloaded AI4I dataset missing required columns: {missing}")


def extract_and_verify_csv_from_archive(
    archive_bytes: bytes,
    expected_checksum: str = AI4I_SHA256_CHECKSUM,
    member_name: str = AI4I_ARCHIVE_MEMBER,
) -> bytes:
    """Extracts ai4i2020.csv from the authoritative UCI ZIP archive and verifies its SHA-256 checksum."""
    if not archive_bytes:
        raise ValueError("Downloaded AI4I dataset archive is empty.")

    try:
        with zipfile.ZipFile(io.BytesIO(archive_bytes)) as zf:
            names = zf.namelist()
            matched_member = next(
                (n for n in names if Path(n).name.lower() == member_name.lower() and not n.endswith("/")),
                None,
            )
            if not matched_member:
                raise ValueError(
                    f"Archive does not contain '{member_name}'. Found entries: {names}"
                )
            csv_bytes = zf.read(matched_member)
    except zipfile.BadZipFile as exc:
        raise ValueError(f"Downloaded AI4I dataset archive is malformed: {exc}") from exc

    _validate_csv_bytes(csv_bytes)

    actual_hash = hashlib.sha256(csv_bytes).hexdigest()
    if actual_hash != expected_checksum:
        raise ValueError(
            "AI4I dataset SHA-256 checksum mismatch after download.\n"
            f"Expected: {expected_checksum}\n"
            f"Got:      {actual_hash}"
        )

    return csv_bytes


def download_archive_bytes(
    url: str = AI4I_DATASET_URL,
    timeout_seconds: float = 30.0,
    max_retries: int = 3,
    retry_delay_seconds: float = 1.0,
) -> bytes:
    """Downloads the authoritative dataset archive with bounded retries and strict timeouts."""
    if timeout_seconds <= 0:
        raise ValueError("timeout_seconds must be positive.")
    if max_retries < 1:
        raise ValueError("max_retries must be at least 1.")

    last_error: Optional[Exception] = None
    for attempt in range(1, max_retries + 1):
        req = urllib.request.Request(
            url,
            headers={"User-Agent": "INDUSTRIA-AI-Dataset-Provisioner/1.0"},
        )
        try:
            with urllib.request.urlopen(req, timeout=timeout_seconds) as resp:
                status_code = getattr(resp, "status", 200)
                if status_code is not None and int(status_code) >= 400:
                    raise RuntimeError(f"HTTP {status_code} returned by dataset source '{url}'.")
                payload = resp.read(MAX_ARCHIVE_BYTES + 1)
                if len(payload) > MAX_ARCHIVE_BYTES:
                    raise ValueError(
                        f"Downloaded archive exceeds maximum allowed size ({MAX_ARCHIVE_BYTES} bytes)."
                    )
                if not payload:
                    raise ValueError(f"Empty response received from '{url}'.")
                return payload
        except ValueError:
            raise
        except (urllib.error.HTTPError, urllib.error.URLError, TimeoutError, OSError, RuntimeError) as exc:
            last_error = exc
            is_non_retryable_http = (
                isinstance(exc, urllib.error.HTTPError) and 400 <= exc.code < 500 and exc.code != 429
            )
            if is_non_retryable_http or attempt == max_retries:
                break
            time.sleep(retry_delay_seconds * attempt)

    raise RuntimeError(
        f"Failed to download authoritative AI4I dataset from '{url}' after {max_retries} attempt(s): {last_error}"
    ) from last_error


def verify_ai4i_dataset_file(
    filepath: Path,
    expected_checksum: str = AI4I_SHA256_CHECKSUM,
) -> str:
    """Verifies that an existing dataset file exists, is a regular file, and matches SHA-256."""
    if filepath.exists() and filepath.is_dir():
        raise IsADirectoryError(f"Dataset target path '{filepath}' is a directory, expected file.")
    if not filepath.is_file():
        raise FileNotFoundError(f"AI4I dataset not found at '{filepath}'.")

    actual_hash = compute_file_checksum(filepath)
    if actual_hash != expected_checksum:
        raise ValueError(
            f"Checksum mismatch for '{filepath}'.\n"
            f"Expected: {expected_checksum}\n"
            f"Got:      {actual_hash}"
        )
    return actual_hash


def _atomic_write_bytes(target_path: Path, data: bytes) -> None:
    """Atomically writes verified dataset bytes into target_path without leaving partial files."""
    target_path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(
        prefix=".ai4i_tmp_",
        suffix=".csv",
        dir=str(target_path.parent),
    )
    tmp_path = Path(tmp_name)
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp_path, target_path)
    except Exception:
        tmp_path.unlink(missing_ok=True)
        raise


def provision_ai4i_dataset(
    target_path: Optional[Path] = None,
    url: str = AI4I_DATASET_URL,
    expected_checksum: str = AI4I_SHA256_CHECKSUM,
    timeout_seconds: float = 30.0,
    max_retries: int = 3,
    retry_delay_seconds: float = 1.0,
    force: bool = False,
    verify_only: bool = False,
    re_download_on_corrupt: bool = True,
) -> Path:
    """
    Ensures the authoritative AI4I 2020 dataset exists at target_path and passes SHA-256 verification.
    Never overwrites a valid existing dataset unless force=True.
    """
    resolved_path = Path(target_path) if target_path is not None else DEFAULT_DATASET_PATH

    if resolved_path.exists() and resolved_path.is_dir():
        raise IsADirectoryError(f"Dataset target path '{resolved_path}' is a directory, expected file.")

    if resolved_path.is_file() and not force:
        try:
            verified_hash = verify_ai4i_dataset_file(resolved_path, expected_checksum=expected_checksum)
            print(
                f"[Dataset Provisioning] [OK] Verified existing AI4I dataset at '{resolved_path}' "
                f"(sha256: {verified_hash[:12]}...)."
            )
            return resolved_path
        except ValueError as exc:
            if verify_only or not re_download_on_corrupt:
                raise
            print(
                f"[Dataset Provisioning] [WARN] Existing file failed checksum verification; "
                f"re-downloading from authoritative source ({exc})."
            )

    if verify_only:
        verify_ai4i_dataset_file(resolved_path, expected_checksum=expected_checksum)
        return resolved_path

    print(f"[Dataset Provisioning] Downloading authoritative AI4I 2020 dataset from '{url}'...")
    archive_bytes = download_archive_bytes(
        url=url,
        timeout_seconds=timeout_seconds,
        max_retries=max_retries,
        retry_delay_seconds=retry_delay_seconds,
    )
    csv_bytes = extract_and_verify_csv_from_archive(
        archive_bytes,
        expected_checksum=expected_checksum,
    )
    _atomic_write_bytes(resolved_path, csv_bytes)
    verified_hash = verify_ai4i_dataset_file(resolved_path, expected_checksum=expected_checksum)
    print(
        f"[Dataset Provisioning] [SUCCESS] Saved and verified '{resolved_path}' "
        f"({len(csv_bytes)} bytes, sha256: {verified_hash})."
    )
    return resolved_path


def main(argv: Optional[list] = None) -> int:
    parser = argparse.ArgumentParser(
        description="Download and verify the authoritative AI4I 2020 Predictive Maintenance dataset."
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=DEFAULT_DATASET_PATH,
        help="Destination path for ai4i2020.csv (default: ml/datasets/raw/ai4i2020.csv).",
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="Re-download and re-verify the dataset even if a valid local copy already exists.",
    )
    parser.add_argument(
        "--verify-only",
        action="store_true",
        help="Only verify the existing local dataset checksum without downloading.",
    )
    parser.add_argument(
        "--timeout",
        type=float,
        default=30.0,
        help="HTTP request timeout in seconds (default: 30.0).",
    )
    args = parser.parse_args(argv)

    try:
        provision_ai4i_dataset(
            target_path=args.output,
            timeout_seconds=args.timeout,
            force=args.force,
            verify_only=args.verify_only,
        )
        return 0
    except Exception as exc:
        print(f"[Dataset Provisioning] [FAIL] {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
