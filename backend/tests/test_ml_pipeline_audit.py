"""
Regression tests for the complete INDUSTRIA AI ML inference & prediction pipeline:
- Config A (WITH_TYPE) and Config B (NO_TYPE) loading, feature ordering, determinism, and calibration
- Unit conversion accuracy and invalid-input rejections (422)
- Corrupted metadata & DB registry checksum mismatch rejections (500)
- Artifact provisioning idempotency (zero retraining when valid artifacts already exist)
"""

import io
import json
from pathlib import Path
from unittest.mock import patch

import numpy as np
import pandas as pd
import pytest
from fastapi import HTTPException

from backend.app.config import settings
from backend.app.models.compatibility import CompatibilityCheck, PipelineProfile
from backend.app.models.dataset import ColumnMapping, DatasetVersion
from backend.app.models.model import ModelVersion
from backend.app.services.compatibility_service import evaluate_compatibility
from backend.app.services.inference_service import execute_analysis
from backend.app.services.model_loader import (
    clear_model_cache,
    resolve_and_load_model,
    validate_model_bundle_structure,
)
from ml.src.features.schemas import CONFIG_A_FEATURES, CONFIG_B_FEATURES
from ml.src.models.provision_artifacts import provision_artifacts


def test_provisioning_is_idempotent_and_skips_retraining_when_valid():
    """provision_artifacts(force_retrain=False) must verify artifacts cleanly without retraining."""
    with patch("ml.src.models.train_production_model.train_and_package_production_model") as mock_train:
        rc = provision_artifacts(force_retrain=False)
        assert rc == 0
        mock_train.assert_not_called()


def test_feature_order_parity_and_reordered_bundle_rejected(db_session):
    """Loaded Config A and Config B bundles must exactly match ml.src.features.schemas feature ordering."""
    clear_model_cache()
    p_a = db_session.query(PipelineProfile).filter(PipelineProfile.configuration == "WITH_TYPE").first()
    p_b = db_session.query(PipelineProfile).filter(PipelineProfile.configuration == "NO_TYPE").first()

    b_a = resolve_and_load_model(db_session, p_a)
    b_b = resolve_and_load_model(db_session, p_b)
    assert b_a.feature_names == CONFIG_A_FEATURES
    assert b_b.feature_names == CONFIG_B_FEATURES

    # Mutated feature order in bundle must fail structural validation cleanly
    bad_bundle = {
        "pipeline": b_b.pipeline,
        "calibrator": b_b.calibrator,
        "optimal_threshold": b_b.optimal_threshold,
        "feature_names": list(reversed(CONFIG_B_FEATURES)),
        "configuration": "NO_TYPE",
    }
    with pytest.raises(HTTPException) as exc_info:
        validate_model_bundle_structure(bad_bundle, "NO_TYPE")
    assert exc_info.value.status_code == 500
    assert exc_info.value.detail["error"]["code"] == "FEATURE_SCHEMA_MISMATCH"


def test_corrupted_metadata_json_and_registry_mismatch_fail_loudly(db_session, monkeypatch, tmp_path):
    """Corrupted _metadata.json or DB registry checksum mismatch must raise HTTP 500, never pass silently."""
    clear_model_cache()
    profile = db_session.query(PipelineProfile).filter(PipelineProfile.configuration == "NO_TYPE").first()

    # Copy valid Config B joblib so file hash is valid, then write malformed metadata JSON
    real_joblib = settings.BASE_DIR / "ml" / "artifacts" / "models" / "production_m2_config_b.joblib"
    tmp_joblib = tmp_path / "production_m2_config_b.joblib"
    tmp_joblib.write_bytes(real_joblib.read_bytes())
    tmp_meta = tmp_path / "production_m2_config_b_metadata.json"
    tmp_meta.write_text("{broken-json", encoding="utf-8")

    monkeypatch.setattr(
        "backend.app.services.model_loader.resolve_expected_artifact",
        lambda _cfg: ("production_m2_config_b.joblib", tmp_joblib, tmp_meta),
    )

    with pytest.raises(HTTPException) as exc_meta:
        resolve_and_load_model(db_session, profile)
    assert exc_meta.value.status_code == 500
    assert exc_meta.value.detail["error"]["code"] == "MODEL_METADATA_CORRUPTED"

    # Now fix metadata to valid matching hash, but tamper DB registry expected hash
    tmp_meta.unlink()
    model_rec = db_session.query(ModelVersion).filter(
        ModelVersion.profile_uuid == profile.id, ModelVersion.stage == "PRODUCTION"
    ).first()
    orig_thresholds = dict(model_rec.thresholds)
    try:
        model_rec.thresholds = {**orig_thresholds, "artifact_sha256": "0" * 64}
        db_session.commit()

        with pytest.raises(HTTPException) as exc_reg:
            resolve_and_load_model(db_session, profile)
        assert exc_reg.value.status_code == 500
        assert exc_reg.value.detail["error"]["code"] == "MODEL_REGISTRY_MISMATCH"
    finally:
        model_rec.thresholds = orig_thresholds
        db_session.commit()


def test_config_a_and_b_deterministic_inference_and_invalid_input_handling(client, db_session, tenant_fixture):
    """
    1. Config A (WITH_TYPE) and Config B (NO_TYPE) produce deterministic calibrated predictions and TreeSHAP additivity.
    2. Unit-converted inputs (degC/rad_s) produce identical predictions to equivalent canonical K/rpm inputs.
    3. Empty CSV, non-numeric values, and invalid units fail cleanly with HTTP 422.
    """
    org_id = tenant_fixture["org"].id
    headers = tenant_fixture["headers"]

    m_resp = client.post(
        "/api/v1/machines",
        json={"asset_tag": "ML-AUDIT-01", "name": "Audit CNC", "category_code": "GENERAL_MACHINE_TOOL"},
        headers=headers,
    )
    machine_id = m_resp.json()["id"]
    ds_id = client.post(
        f"/api/v1/machines/{machine_id}/datasets",
        json={"name": "Config AB Audit DS"},
        headers=headers,
    ).json()["id"]

    # Equivalent rows in canonical units (K, rpm) vs alternate units (degC, rad_s)
    # 298.15 K == 25.0 degC, 308.15 K == 35.0 degC, 1500 rpm == 1500 * 2*pi / 60 rad_s
    rad_s_val = round(1500.0 * (2.0 * np.pi / 60.0), 8)
    csv_canonical = (
        "Type,Air temperature [K],Process temperature [K],Rotational speed [rpm],Torque [Nm],Tool wear [min]\n"
        "L,298.15,308.15,1500,42.8,10\n"
        "M,300.15,310.15,1500,65.2,210\n"
        "H,299.15,309.15,1500,35.0,5\n"
    )
    csv_converted = (
        "Type,AirTempC,ProcTempC,SpeedRadS,Torque,Tool wear [min]\n"
        f"l,25.0,35.0,{rad_s_val},42.8,10\n"
        f"m,27.0,37.0,{rad_s_val},65.2,210\n"
        f"h,26.0,36.0,{rad_s_val},35.0,5\n"
    )

    vid_canon = client.post(
        f"/api/v1/datasets/{ds_id}/versions/upload",
        files={"file": ("canon.csv", io.BytesIO(csv_canonical.encode()), "text/csv")},
        headers=headers,
    ).json()["dataset_version_id"]
    vid_alt = client.post(
        f"/api/v1/datasets/{ds_id}/versions/upload",
        files={"file": ("alt.csv", io.BytesIO(csv_converted.encode()), "text/csv")},
        headers=headers,
    ).json()["dataset_version_id"]

    # Map & run Config B (NO_TYPE) and Config A (WITH_TYPE)
    map_a_canon = {
        "product_type": {"column": "Type", "asserted_equivalence": True},
        "air_temperature": {"column": "Air temperature [K]", "unit": "K"},
        "process_temperature": {"column": "Process temperature [K]", "unit": "K"},
        "rotational_speed": {"column": "Rotational speed [rpm]", "unit": "rpm"},
        "torque": {"column": "Torque [Nm]", "unit": "Nm"},
        "tool_wear": {"column": "Tool wear [min]", "unit": "min"},
    }
    map_b_canon = {k: v for k, v in map_a_canon.items() if k != "product_type"}
    map_b_alt = {
        "air_temperature": {"column": "AirTempC", "unit": "degC"},
        "process_temperature": {"column": "ProcTempC", "unit": "degC"},
        "rotational_speed": {"column": "SpeedRadS", "unit": "rad_s"},
        "torque": {"column": "Torque", "unit": "Nm"},
        "tool_wear": {"column": "Tool wear [min]", "unit": "min"},
    }

    assert client.put(f"/api/v1/dataset-versions/{vid_canon}/mappings/ai4i_failure_with_type", json={"mappings": map_a_canon}, headers=headers).status_code == 200
    assert client.put(f"/api/v1/dataset-versions/{vid_canon}/mappings/ai4i_failure_no_type", json={"mappings": map_b_canon}, headers=headers).status_code == 200
    assert client.put(f"/api/v1/dataset-versions/{vid_alt}/mappings/ai4i_failure_no_type", json={"mappings": map_b_alt}, headers=headers).status_code == 200

    chk_a = evaluate_compatibility(db_session, org_id, vid_canon, "ai4i_failure_with_type")
    chk_b1 = evaluate_compatibility(db_session, org_id, vid_canon, "ai4i_failure_no_type")
    chk_b2 = evaluate_compatibility(db_session, org_id, vid_alt, "ai4i_failure_no_type")

    # Deterministic Config A execution
    res_a1 = execute_analysis(db_session, org_id, chk_a.id)
    res_a2 = execute_analysis(db_session, org_id, chk_a.id)
    assert res_a1.configuration == "WITH_TYPE"
    assert res_a1.summary["threshold_used"] == 0.01
    assert res_a1.summary["mean_failure_probability"] == res_a2.summary["mean_failure_probability"]
    assert res_a1.explanation_meta["additivity_verified"] is True

    # Deterministic Config B execution & unit-conversion equivalence
    res_b1 = execute_analysis(db_session, org_id, chk_b1.id)
    res_b2 = execute_analysis(db_session, org_id, chk_b2.id)
    assert res_b1.configuration == "NO_TYPE"
    assert res_b1.summary["threshold_used"] == 0.01
    assert res_b1.summary["mean_failure_probability"] == pytest.approx(res_b2.summary["mean_failure_probability"], abs=1e-4)
    assert res_b1.explanation_meta["additivity_verified"] is True

    # Verify API response structure exposes expected predictions, explanations, and thresholds
    api_res = client.get(f"/api/v1/analyses/{res_a1.id}", headers=headers)
    assert api_res.status_code == 200
    body = api_res.json()
    assert body["summary"]["threshold_used"] == 0.01
    assert "advisory_notice" in body
    assert body["provenance"]["model"]["version"] == "3.0.0"

    rows_res = client.get(f"/api/v1/analyses/{res_a1.id}/rows", headers=headers)
    assert rows_res.status_code == 200
    assert rows_res.json()["total_rows"] == 3
    assert len(rows_res.json()["top_rows"]) == 3

    # Invalid unit must return 422 cleanly at inference
    bad_mapping = db_session.query(ColumnMapping).filter(
        ColumnMapping.dataset_version_id == vid_canon,
        ColumnMapping.profile_id == "ai4i_failure_no_type",
    ).first()
    orig_mappings = dict(bad_mapping.mappings)
    try:
        bad_mapping.mappings = {**orig_mappings, "torque": {"column": "Torque [Nm]", "unit": "psi_invalid"}}
        db_session.commit()
        with pytest.raises(HTTPException) as exc_unit:
            execute_analysis(db_session, org_id, chk_b1.id)
        assert exc_unit.value.status_code == 422
        assert exc_unit.value.detail["error"]["code"] == "INVALID_UNIT"
    finally:
        bad_mapping.mappings = orig_mappings
        db_session.commit()

    # Non-numeric string values reached at inference must fail cleanly with 422
    dv_canon = db_session.query(DatasetVersion).filter(DatasetVersion.id == vid_canon).first()
    csv_path = (settings.STORAGE_DIR / dv_canon.storage_key).resolve()
    orig_csv_bytes = csv_path.read_bytes()
    try:
        csv_path.write_text(csv_canonical.replace("42.8", "NOT_A_NUMBER"), encoding="utf-8")
        with pytest.raises(HTTPException) as exc_num:
            execute_analysis(db_session, org_id, chk_b1.id)
        assert exc_num.value.status_code == 422
        assert exc_num.value.detail["error"]["code"] == "E_NON_NUMERIC_VALUE"

        # Empty data rows (header only) fails cleanly with 422
        csv_path.write_text(csv_canonical.splitlines()[0] + "\n", encoding="utf-8")
        with pytest.raises(HTTPException) as exc_empty:
            execute_analysis(db_session, org_id, chk_b1.id)
        assert exc_empty.value.status_code == 422
        assert exc_empty.value.detail["error"]["code"] == "E_EMPTY_DATASET"
    finally:
        csv_path.write_bytes(orig_csv_bytes)


def test_seed_database_syncs_provisioned_metadata_checksum(db_session, monkeypatch, tmp_path):
    """seed_database must sync ModelVersion artifact_sha256 from provisioned _metadata.json across platforms."""
    from backend.app.seed import seed_database

    fake_base = tmp_path / "repo"
    models_dir = fake_base / "ml" / "artifacts" / "models"
    models_dir.mkdir(parents=True)
    linux_hash_a = "a" * 64
    linux_hash_b = "b" * 64
    (models_dir / "production_m2_config_a_metadata.json").write_text(
        json.dumps({"artifact_sha256": linux_hash_a}), encoding="utf-8"
    )
    (models_dir / "production_m2_config_b_metadata.json").write_text(
        json.dumps({"artifact_sha256": linux_hash_b}), encoding="utf-8"
    )

    monkeypatch.setattr(settings, "BASE_DIR", fake_base)
    seed_database(db_session)

    m_a = db_session.query(ModelVersion).filter(ModelVersion.configuration == "WITH_TYPE", ModelVersion.stage == "PRODUCTION").first()
    m_b = db_session.query(ModelVersion).filter(ModelVersion.configuration == "NO_TYPE", ModelVersion.stage == "PRODUCTION").first()
    assert m_a.thresholds["artifact_sha256"] == linux_hash_a
    assert m_b.thresholds["artifact_sha256"] == linux_hash_b
