from __future__ import annotations

import base64
import hashlib
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

import app.config as cfg
import app.database as db_mod
import app.main as main_mod
import app.simulator as sim_mod
from app.crypto_p256 import _N, generate_keypair, public_key_from_private, sign_digest, verify_digest
from app.packet_codec import (
    GW_ENV_SIZE,
    POD_FRAME_SIZE,
    build_signed_pod_body,
    decode_gw_envelope,
    decode_pod_frame,
    pack_gw_envelope,
    pack_pod_frame,
)


@pytest.fixture()
def test_client(tmp_path, monkeypatch):
    test_db = tmp_path / "test_coldchain.db"
    monkeypatch.setattr(cfg, "DB_PATH", test_db)
    monkeypatch.setattr(db_mod, "DB_PATH", test_db)
    monkeypatch.setattr(main_mod, "DB_PATH", test_db)
    monkeypatch.setattr(sim_mod, "DB_PATH", test_db)
    import app.telemetry_service as svc_mod
    monkeypatch.setattr(svc_mod, "DB_PATH", test_db)

    sim_mod._SIM_STATES.clear()
    with TestClient(main_mod.app) as client:
        yield client


def test_p256_rfc6979_vector_and_tamper_rejection():
    priv = bytes.fromhex("C9AFA9D845BA75166B5C215767B1D6934E50C3DB36E89B127B8A622B120F6721")
    pub = public_key_from_private(priv)
    assert pub[:32].hex().upper() == "60FED4BA255A9D31C961EB74C6356D68C049B8923B61FA6CE669622E60F29FB6"
    assert pub[32:].hex().upper() == "7903FE1008B8BC99A41AE9E95628BC64F2F1B20C2D7E9F5177A3C294D4462299"

    digest = hashlib.sha256(b"sample").digest()
    sig = sign_digest(priv, digest)
    assert sig[:32].hex().upper() == "EFD48B2AACB6A8FD1140DD9CD45E81D69D2C877B56AAF991C34D0EA84EAF3716"
    expected_s_low = _N - int("F7CB1C942D657C41D436C7A1B6E29F65F3E900DBB9AFF4064DC4AB2F843ACDA8", 16)
    assert int.from_bytes(sig[32:], "big") == expected_s_low
    assert verify_digest(pub, digest, sig)
    assert not verify_digest(pub, hashlib.sha256(b"tampered").digest(), sig)


def test_binary_pod_and_gateway_codec_roundtrip():
    priv, pub = generate_keypair(b"codec-test-seed")
    prev_hash = b"\x00" * 32
    body = build_signed_pod_body(
        pod_id_int=0x10DF0099,
        seq=7,
        timestamp_s=1796000000,
        msg_type=0x01,
        ver_flags=0x11,
        mode=2,
        power_bits=0x13,
        tamper_flags=0,
        amb_temp_c=4.25,
        amb_rh_pct=61.50,
        ir_obj_temp_c=4.45,
        ir_die_temp_c=4.70,
        voc_index=105,
        voc_raw_sraw=29800,
        peak_accel_mg=1015,
        tilt_deg=1.5,
        vbat_mv=3590,
        vdock_mv=5010,
        flash_pending=0,
        prev_hash=prev_hash,
    )
    sig = sign_digest(priv, hashlib.sha256(body).digest())
    pod_raw = pack_pod_frame(body, sig)
    assert len(pod_raw) == POD_FRAME_SIZE == 142

    env_raw = pack_gw_envelope(
        gw_id_int=0x20DF0099,
        gw_seq=12,
        gw_timestamp_s=1796000001,
        gps_lat=23.1765,
        gps_lon=79.9864,
        gps_alt_m=412,
        gps_fix_type=2,
        gps_sats=10,
        rx_transport=4,
        rx_rssi_dbm=-82,
        gw_status_bits=0x2E,
        gw_tamper_flags=0,
        lora_snr_db=7.5,
        cell_csq=22,
        pod_frame_bytes=pod_raw,
    )
    assert len(env_raw) == GW_ENV_SIZE == 184

    decoded = decode_gw_envelope(env_raw)
    assert decoded["env_crc_ok"] is True
    assert decoded["rx_transport"] == "LORA_433"
    assert decoded["pod"].crc_ok is True
    assert decoded["pod"].amb_temp_c == 4.25
    assert verify_digest(pub, hashlib.sha256(decoded["pod"].signed_body).digest(), bytes.fromhex(decoded["pod"].atca_sig_hex))


def test_seeded_dashboard_and_end_to_end_flows(test_client: TestClient):
    # 1. Health & overview check
    r_health = test_client.get("/api/health")
    assert r_health.status_code == 200
    assert r_health.json()["pods_registered"] == 2

    r_over = test_client.get("/api/overview")
    assert r_over.status_code == 200
    over = r_over.json()
    assert over["kpis"]["crypto_integrity_pct"] == 100.0

    # 2. Verify initial seeded hash-chain is 100% intact
    r_ver = test_client.post("/api/pods/0x10DF0001/verify-chain")
    assert r_ver.status_code == 200
    assert r_ver.json()["ledger_status"] == "VERIFIED"

    # 3. Trigger Undock -> W25Q128 Buffer -> Re-Dock Replay; chain must stay VERIFIED
    r_undock = test_client.post("/api/sim/scenario", json={"pod_id": "0x10DF0001", "scenario": "POD_UNDOCK_BUFFER"})
    assert r_undock.status_code == 200
    assert r_undock.json()["record"]["docked"] == 0

    r_redock = test_client.post("/api/sim/scenario", json={"pod_id": "0x10DF0001", "scenario": "REDOCK_FLASH_REPLAY"})
    assert r_redock.status_code == 200
    assert r_redock.json()["replayed_count"] >= 2

    r_ver2 = test_client.post("/api/pods/0x10DF0001/verify-chain")
    assert r_ver2.json()["ledger_status"] == "VERIFIED"

    # 4. Trigger Thermos Fraud & Cradle D2F-01L Wall Pry
    r_thermos = test_client.post("/api/sim/scenario", json={"pod_id": "0x10DF0001", "scenario": "THERMOS_FRAUD"})
    assert "THERMOS_ANOMALY" in r_thermos.json()["record"]["tamper_names"]

    r_pry = test_client.post("/api/sim/scenario", json={"pod_id": "0x10DF0001", "scenario": "CRADLE_WALL_PRY"})
    assert r_pry.json()["record"]["cradle_wall_open"] == 1
    assert r_pry.json()["record"]["buzzer_active"] == 1

    # 5. Remote mode switch command
    r_cmd = test_client.post("/api/pods/0x10DF0001/commands", json={"cmd_type": "SET_MODE", "mode": "CHECK"})
    assert r_cmd.status_code == 200
    assert r_cmd.json()["status"] == "ACKED"

    # 6. Binary 184B Gateway Envelope ingest for custom Pod
    priv, pub = generate_keypair(b"custom-pod-03")
    r_reg = test_client.post(
        "/api/pods",
        json={
            "pod_id": "0x10DF0003",
            "pod_label": "POD-BINARY-03",
            "cargo_profile": "Diagnostics",
            "pubkey_xy_hex": pub.hex(),
        },
    )
    assert r_reg.status_code == 201
    body = build_signed_pod_body(
        pod_id_int=0x10DF0003,
        seq=1,
        timestamp_s=1796000500,
        msg_type=0x01,
        ver_flags=0x11,
        mode=2,
        power_bits=0x13,
        tamper_flags=0,
        amb_temp_c=4.0,
        amb_rh_pct=58.0,
        ir_obj_temp_c=4.2,
        ir_die_temp_c=4.5,
        voc_index=101,
        voc_raw_sraw=30000,
        peak_accel_mg=1002,
        tilt_deg=0.5,
        vbat_mv=3600,
        vdock_mv=5000,
        flash_pending=0,
        prev_hash=b"\x00" * 32,
    )
    sig = sign_digest(priv, hashlib.sha256(body).digest())
    env_raw = pack_gw_envelope(
        gw_id_int=0x20DF0003,
        gw_seq=1,
        gw_timestamp_s=1796000501,
        gps_lat=23.25,
        gps_lon=77.41,
        gps_alt_m=480,
        gps_fix_type=2,
        gps_sats=11,
        rx_transport=1,
        rx_rssi_dbm=0,
        gw_status_bits=0x2E,
        gw_tamper_flags=0,
        lora_snr_db=0.0,
        cell_csq=25,
        pod_frame_bytes=pack_pod_frame(body, sig),
    )
    r_bin = test_client.post(
        "/api/ingest/binary",
        json={"payload_format": "base64", "frame_kind": "gw_envelope", "payload": base64.b64encode(env_raw).decode("ascii")},
    )
    assert r_bin.status_code == 200
    assert r_bin.json()["record"]["sig_verified"] == 1
    assert r_bin.json()["record"]["chain_ok"] == 1

    # 7. Forged packet attack MUST fail verification & generate CRITICAL event
    r_forg = test_client.post("/api/sim/scenario", json={"pod_id": "0x10DF0001", "scenario": "FORGED_PACKET_ATTACK"})
    assert r_forg.status_code == 200
    assert r_forg.json()["record"]["sig_verified"] == 0
    assert any(e["event_type"] == "CRYPTO_FORGERY_BLOCKED" for e in r_forg.json()["events"])

    r_ver3 = test_client.post("/api/pods/0x10DF0001/verify-chain")
    assert r_ver3.json()["ledger_status"] == "TAMPER_DETECTED"

    # 8. CSV export & HTML frontend serve
    r_csv = test_client.get("/api/export/0x10DF0001.csv")
    assert r_csv.status_code == 200
    assert "record_digest_hex" in r_csv.text

    r_ui = test_client.get("/")
    assert r_ui.status_code == 200
    assert "Cold Chain Guard" in r_ui.text
