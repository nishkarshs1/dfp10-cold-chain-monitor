"""
Hardware-accurate 3-Subsystem Scenario & Showcase Simulator for DFP-10.

Simulates authentic Pod (ESP32-S3 + SHT31 + SGP40 + MLX90614 + ADXL345 + ATECC608C + W25Q128),
Docking Cradle (4-Pin Pogo + Omron D2F-01L), and Cab Gateway (ESP32-WROOM-32D + SX1262/SX1278 +
A7672S/SIM7080G + Active GPS + 85 dB Buzzer) behavior into the real cryptographic ingest pipeline.
"""

from __future__ import annotations

import math
import random
import time
from dataclasses import dataclass, field
from typing import Any

from .config import DB_PATH, PROTO_VERSION
from .crypto_p256 import sign_digest
from .database import db_session
from .models import JsonTelemetryIngestRequest, PodCreateRequest
from .packet_codec import build_signed_pod_body, encode_tamper_flags, pack_pod_frame
from .telemetry_service import GENESIS_HASH_HEX, ingest_json_telemetry, register_pod

# Realistic Madhya Pradesh / Central India cold-chain corridor waypoints
CORRIDOR_WAYPOINTS = [
    (23.1765, 79.9864, "Jabalpur Cold Hub (Origin)"),
    (23.1842, 79.6210, "NH-45 Patan Reefer Checkpoint"),
    (23.1120, 79.0950, "Narsinghpur Toll Plaza"),
    (22.9715, 78.3620, "Pipariya Cold Staging"),
    (23.1650, 77.7810, "Raisen Highway Weighbridge"),
    (23.2599, 77.4126, "Bhopal Pharma Distribution Hub"),
    (23.0225, 76.7220, "Ashta Highway Corridor"),
    (22.9676, 76.0534, "Dewas Industrial Logistics"),
    (22.7196, 75.8577, "Indore Vaccine Depot (Destination)"),
]


@dataclass
class PodSimState:
    pod_id: str
    gw_id: str
    seq: int = 0
    route_progress: float = 0.28
    mode: str = "PRODUCT"
    docked: bool = True
    cradle_wall_open: bool = False
    transport: str = "UART_POGO"
    base_temp_c: float = 4.3
    temp_offset_c: float = 0.0
    thermos_offset_c: float = 0.0
    voc_base: int = 104
    voc_spike: int = 0
    shock_mg: int = 1005
    tilt_deg: float = 1.4
    vbat_mv: int = 3590
    offline_buffer: list[dict[str, Any]] = field(default_factory=list)
    scenario_active: str = "NORMAL_TRANSIT"
    last_ts: int = 0


_SIM_STATES: dict[str, PodSimState] = {}


def _interp_route(progress: float, alt_offset: int = 0) -> tuple[float, float, int]:
    p = max(0.0, min(1.0, progress))
    scaled = p * (len(CORRIDOR_WAYPOINTS) - 1)
    idx = min(len(CORRIDOR_WAYPOINTS) - 2, int(scaled))
    frac = scaled - idx
    lat1, lon1, _ = CORRIDOR_WAYPOINTS[idx]
    lat2, lon2, _ = CORRIDOR_WAYPOINTS[idx + 1]
    lat = round(lat1 + (lat2 - lat1) * frac, 6)
    lon = round(lon1 + (lon2 - lon1) * frac, 6)
    alt = 412 + alt_offset + int(40 * math.sin(p * math.pi))
    return lat, lon, alt


def _build_req_from_state(st: PodSimState, ts: int, source: str = "LIVE", override_buf: dict[str, Any] | None = None) -> JsonTelemetryIngestRequest:
    st.seq += 1
    st.last_ts = ts
    st.route_progress = (st.route_progress + 0.015) % 0.98

    if override_buf is not None:
        return JsonTelemetryIngestRequest(**override_buf)

    lat, lon, alt = _interp_route(st.route_progress)
    jitter = random.uniform(-0.14, 0.14)
    amb_t = round(st.base_temp_c + st.temp_offset_c + jitter, 2)
    ir_obj_t = round(amb_t + 0.25 + st.thermos_offset_c + random.uniform(-0.08, 0.08), 2)
    rh = round(max(35.0, min(92.0, 61.5 - st.temp_offset_c * 0.9 + random.uniform(-1.2, 1.2))), 2)
    voc = max(1, min(500, int(st.voc_base + st.voc_spike + random.randint(-3, 5))))
    sraw = max(12000, min(60000, 30500 - (voc - 100) * 48))

    # Adaptive mode escalation mirroring Pod firmware state machine
    if st.temp_offset_c >= 4.5 or st.temp_offset_c <= -3.5 or st.voc_spike >= 85 or st.shock_mg >= 2500 or st.cradle_wall_open:
        st.mode = "FAST"

    if st.docked:
        st.transport = "UART_POGO"
        vdock_mv = 5010
        rssi = 0
    else:
        st.transport = "BLE_GATT" if random.random() > 0.35 else "ESP_NOW"
        vdock_mv = st.vbat_mv
        rssi = random.randint(-78, -58)
        st.vbat_mv = max(3250, st.vbat_mv - 1)

    req = JsonTelemetryIngestRequest(
        pod_id=st.pod_id,
        gw_id=st.gw_id,
        seq=st.seq,
        timestamp_s=ts,
        mode=st.mode,
        transport=st.transport,
        source=source,
        amb_temp_c=amb_t,
        amb_rh_pct=rh,
        ir_obj_temp_c=ir_obj_t,
        ir_die_temp_c=round(amb_t + 0.35, 2),
        voc_index=voc,
        voc_raw_sraw=sraw,
        peak_accel_mg=st.shock_mg,
        tilt_deg=st.tilt_deg,
        vbat_mv=st.vbat_mv,
        vdock_mv=vdock_mv,
        docked=st.docked,
        cradle_wall_open=st.cradle_wall_open,
        flash_pending=len(st.offline_buffer),
        gps_lat=lat,
        gps_lon=lon,
        gps_alt_m=alt,
        gps_sats=random.randint(8, 12),
        rx_rssi_dbm=rssi,
        cell_csq=random.randint(18, 26),
    )

    # One-shot shock resets toward road vibration floor
    if st.shock_mg > 1500:
        st.shock_mg = 1020
        st.tilt_deg = 1.8

    return req


def sync_sim_states_from_db(db_path=DB_PATH) -> None:
    with db_session(db_path) as conn:
        pods = conn.execute("SELECT * FROM pods").fetchall()
        for p in pods:
            pid = p["pod_id"]
            latest = conn.execute(
                "SELECT * FROM telemetry_records WHERE pod_id = ? ORDER BY seq DESC LIMIT 1",
                (pid,),
            ).fetchone()
            if pid not in _SIM_STATES:
                base_t = 4.4 if p["temp_min_c"] >= 0 else -19.2
                _SIM_STATES[pid] = PodSimState(
                    pod_id=pid,
                    gw_id=p["gw_id"],
                    seq=latest["seq"] if latest else 0,
                    route_progress=0.42 if pid == "0x10DF0001" else 0.72,
                    mode=latest["mode"] if latest else "PRODUCT",
                    docked=bool(latest["docked"]) if latest else True,
                    cradle_wall_open=bool(latest["cradle_wall_open"]) if latest else False,
                    base_temp_c=base_t,
                    last_ts=latest["timestamp_s"] if latest else int(time.time()),
                )


def seed_demo_data_if_empty(db_path=DB_PATH) -> bool:
    with db_session(db_path) as conn:
        cnt = conn.execute("SELECT COUNT(*) FROM pods").fetchone()[0]
        if cnt > 0:
            sync_sim_states_from_db(db_path)
            return False

    # Register two realistic DFP-10 Pods with real NIST P-256 keys
    register_pod(
        PodCreateRequest(
            pod_id="0x10DF0001",
            pod_label="POD-PHARMA-01",
            cargo_profile="Vaccines & Insulin (2.0°C – 8.0°C)",
            gw_id="0x20DF0001",
            temp_min_c=2.0,
            temp_max_c=8.0,
            thermos_delta_max_c=4.5,
            voc_max_index=180,
            shock_max_mg=2500,
            tilt_max_deg=45.0,
        ),
        db_path=db_path,
    )
    register_pod(
        PodCreateRequest(
            pod_id="0x10DF0002",
            pod_label="POD-FROZEN-02",
            cargo_profile="Biologics Cryo (-25.0°C – -15.0°C)",
            gw_id="0x20DF0002",
            temp_min_c=-25.0,
            temp_max_c=-15.0,
            thermos_delta_max_c=5.0,
            voc_max_index=200,
            shock_max_mg=2800,
            tilt_max_deg=45.0,
        ),
        db_path=db_path,
    )

    now = int(time.time())
    start_ts = now - 26 * 180

    # Pod 1: 24 chronological records showing normal transit -> brief door warm excursion -> recovery + W25Q128 replay
    st1 = PodSimState(pod_id="0x10DF0001", gw_id="0x20DF0001", route_progress=0.05, base_temp_c=4.3)
    for i in range(24):
        ts = start_ts + i * 180
        source = "LIVE"
        if i in (9, 10):
            # Temporary loading dock undock + W25Q128 flash replay catch-up
            st1.docked = False
            st1.mode = "PRODUCT"
        elif i == 11:
            st1.docked = True
            source = "W25Q128_REPLAY"
        elif i in (15, 16):
            # Brief reefer compressor lag -> FAST mode escalation
            st1.temp_offset_c = 4.6
        else:
            st1.temp_offset_c = 0.0
            st1.mode = "PRODUCT"
        req = _build_req_from_state(st1, ts, source=source)
        ingest_json_telemetry(req, db_path=db_path)

    # Pod 2: 14 chronological records in deep-freeze transit
    st2 = PodSimState(pod_id="0x10DF0002", gw_id="0x20DF0002", route_progress=0.45, base_temp_c=-19.4)
    for i in range(14):
        ts = start_ts + (i + 10) * 180
        if i == 8:
            st2.voc_spike = 25
        else:
            st2.voc_spike = 0
        req = _build_req_from_state(st2, ts, source="LIVE")
        ingest_json_telemetry(req, db_path=db_path)

    _SIM_STATES["0x10DF0001"] = st1
    _SIM_STATES["0x10DF0002"] = st2
    return True


def step_simulation(pod_id: str, db_path=DB_PATH) -> dict[str, Any]:
    sync_sim_states_from_db(db_path)
    st = _SIM_STATES.get(pod_id)
    if st is None:
        raise ValueError(f"Pod {pod_id} not registered")
    ts = max(int(time.time()), st.last_ts + 5)

    # If Pod is undocked in buffer-only demo, send BLE telemetry while noting buffered slots
    if st.scenario_active == "POD_UNDOCK_BUFFER":
        req = _build_req_from_state(st, ts, source="LIVE")
        req.flash_pending = len(st.offline_buffer)
        return ingest_json_telemetry(req, db_path=db_path)

    req = _build_req_from_state(st, ts, source="LIVE")
    return ingest_json_telemetry(req, db_path=db_path)


def run_scenario(pod_id: str, scenario: str, db_path=DB_PATH) -> dict[str, Any]:
    sync_sim_states_from_db(db_path)
    st = _SIM_STATES.get(pod_id)
    if st is None:
        raise ValueError(f"Pod {pod_id} not registered")

    ts = max(int(time.time()), st.last_ts + 5)
    st.scenario_active = scenario

    if scenario == "NORMAL_TRANSIT" or scenario == "RECOVER_NORMAL":
        st.docked = True
        st.cradle_wall_open = False
        st.mode = "PRODUCT"
        st.temp_offset_c = 0.0
        st.thermos_offset_c = 0.0
        st.voc_spike = 0
        st.shock_mg = 1010
        st.tilt_deg = 1.1
        st.offline_buffer.clear()
        return ingest_json_telemetry(_build_req_from_state(st, ts), db_path=db_path)

    if scenario == "THERMAL_EXCURSION":
        st.docked = True
        st.temp_offset_c = 5.9 if st.base_temp_c >= 0 else 7.5
        st.thermos_offset_c = 0.2
        st.mode = "FAST"
        return ingest_json_telemetry(_build_req_from_state(st, ts), db_path=db_path)

    if scenario == "THERMOS_FRAUD":
        # Classic fraud: Pod placed in ice thermos so SHT31 ambient stays 2.8°C while MLX90614 sees 16.5°C room/cargo mismatch
        st.docked = False
        st.temp_offset_c = -1.4 if st.base_temp_c >= 0 else 0.0
        st.thermos_offset_c = 13.5
        st.mode = "FAST"
        return ingest_json_telemetry(_build_req_from_state(st, ts), db_path=db_path)

    if scenario == "VOC_SPOILAGE":
        st.docked = True
        st.voc_spike = 185
        st.mode = "FAST"
        return ingest_json_telemetry(_build_req_from_state(st, ts), db_path=db_path)

    if scenario == "SHOCK_IMPACT":
        st.shock_mg = 4150
        st.tilt_deg = 52.4
        st.mode = "FAST"
        return ingest_json_telemetry(_build_req_from_state(st, ts), db_path=db_path)

    if scenario == "POD_UNDOCK_BUFFER":
        st.docked = False
        st.cradle_wall_open = False
        lat, lon, alt = _interp_route(st.route_progress)
        # Queue 2 offline sensor snapshots in W25Q128 buffer (without consuming future seq yet)
        st.offline_buffer.extend([
            {"ts_offset": -4, "lat": lat, "lon": lon, "alt": alt},
            {"ts_offset": -2, "lat": lat, "lon": lon, "alt": alt},
        ])
        req = _build_req_from_state(st, ts)
        req.flash_pending = len(st.offline_buffer)
        return ingest_json_telemetry(req, db_path=db_path)

    if scenario == "REDOCK_FLASH_REPLAY":
        st.docked = True
        st.cradle_wall_open = False
        st.mode = "PRODUCT"
        replayed = []
        if not st.offline_buffer:
            lat, lon, alt = _interp_route(st.route_progress)
            st.offline_buffer.extend([
                {"ts_offset": -4, "lat": lat, "lon": lon, "alt": alt},
                {"ts_offset": -2, "lat": lat, "lon": lon, "alt": alt},
            ])

        while st.offline_buffer:
            snap = st.offline_buffer.pop(0)
            buf_req = _build_req_from_state(st, ts + int(snap["ts_offset"]), source="W25Q128_REPLAY")
            buf_req.docked = False
            buf_req.transport = "BLE_GATT"
            buf_req.flash_pending = len(st.offline_buffer)
            replayed.append(ingest_json_telemetry(buf_req, db_path=db_path))

        live_res = ingest_json_telemetry(_build_req_from_state(st, ts + 2, source="LIVE"), db_path=db_path)
        live_res["replayed_count"] = len(replayed)
        return live_res

    if scenario == "CRADLE_WALL_PRY":
        st.cradle_wall_open = True
        st.mode = "FAST"
        return ingest_json_telemetry(_build_req_from_state(st, ts), db_path=db_path)

    if scenario == "FORGED_PACKET_ATTACK":
        # Construct a real 142B packet signed cleanly, THEN tamper with ambient temp byte without re-signing!
        with db_session(db_path) as conn:
            pod_row = conn.execute("SELECT * FROM pods WHERE pod_id = ?", (pod_id,)).fetchone()
            prev_row = conn.execute(
                "SELECT record_digest_hex FROM telemetry_records WHERE pod_id = ? AND sig_verified = 1 AND chain_ok = 1 ORDER BY seq DESC LIMIT 1",
                (pod_id,),
            ).fetchone()
        assert pod_row is not None
        prev_hex = prev_row["record_digest_hex"] if prev_row else GENESIS_HASH_HEX
        st.seq += 1
        signed_body = build_signed_pod_body(
            pod_id_int=pod_row["pod_id_int"],
            seq=st.seq,
            timestamp_s=ts,
            msg_type=0x01,
            ver_flags=(PROTO_VERSION << 4) | 0x01,
            mode=2,
            power_bits=0x13,
            tamper_flags=0,
            amb_temp_c=14.2,  # Attacker tries to falsify temperature
            amb_rh_pct=65.0,
            ir_obj_temp_c=4.5,
            ir_die_temp_c=4.8,
            voc_index=110,
            voc_raw_sraw=29500,
            peak_accel_mg=1000,
            tilt_deg=1.2,
            vbat_mv=3580,
            vdock_mv=5000,
            flash_pending=0,
            prev_hash=bytes.fromhex(prev_hex),
        )
        # Deliberately sign WRONG payload / invalid signature to simulate MITM forgery
        import hashlib

        forged_sig = sign_digest(
            bytes.fromhex(pod_row["sim_privkey_hex"]),
            hashlib.sha256(b"attacker-fake-digest").digest(),
        )
        raw_forged = pack_pod_frame(signed_body, forged_sig)
        lat, lon, alt = _interp_route(st.route_progress)
        return ingest_json_telemetry(
            JsonTelemetryIngestRequest(
                pod_id=pod_id,
                gw_id=st.gw_id,
                seq=st.seq,
                timestamp_s=ts,
                mode="PRODUCT",
                transport="UART_POGO",
                source="LIVE",
                amb_temp_c=14.2,
                amb_rh_pct=65.0,
                ir_obj_temp_c=4.5,
                voc_index=110,
                gps_lat=lat,
                gps_lon=lon,
                gps_alt_m=alt,
                raw_frame_hex=raw_forged.hex(),
            ),
            db_path=db_path,
        )

    raise ValueError(f"Unknown scenario: {scenario}")


def set_sim_mode(pod_id: str, mode: str) -> None:
    if pod_id in _SIM_STATES:
        _SIM_STATES[pod_id].mode = mode
        if mode == "PRODUCT":
            _SIM_STATES[pod_id].temp_offset_c = 0.0
            _SIM_STATES[pod_id].voc_spike = 0
            _SIM_STATES[pod_id].cradle_wall_open = False
