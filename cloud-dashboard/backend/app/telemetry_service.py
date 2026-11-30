"""
Core domain service: packet ingestion, ATECC608C ECDSA-P256 + SHA-256 chain
verification, cold-chain excursion & anti-tamper analytics, and command dispatch.
"""

from __future__ import annotations

import base64
import csv
import hashlib
import io
import json
import sqlite3
import time
from typing import Any

from .config import DB_PATH, MODE_NAMES, PROTO_VERSION
from .crypto_p256 import generate_keypair, sign_digest, verify_digest
from .database import db_session, row_to_dict
from .models import (
    BinaryIngestRequest,
    CommandCreateRequest,
    JsonTelemetryIngestRequest,
    PodCreateRequest,
    ThresholdUpdateRequest,
)
from .packet_codec import (
    GW_ENV_SIZE,
    POD_FRAME_SIZE,
    build_signed_pod_body,
    decode_gw_envelope,
    decode_pod_frame,
    decode_tamper_flags,
    encode_tamper_flags,
    pack_pod_frame,
)

GENESIS_HASH_HEX = "00" * 32


def _parse_pod_id_int(pod_id: str) -> int:
    try:
        return int(pod_id, 16) if pod_id.lower().startswith("0x") else int(pod_id)
    except ValueError:
        return int.from_bytes(hashlib.sha256(pod_id.encode("utf-8")).digest()[:4], "big")


def register_pod(req: PodCreateRequest, db_path=DB_PATH) -> dict[str, Any]:
    pod_id_int = _parse_pod_id_int(req.pod_id)
    norm_id = f"0x{pod_id_int:08X}" if not req.pod_id.lower().startswith("0x") else req.pod_id.upper().replace("0X", "0x")

    priv_hex = None
    pub_hex = req.pubkey_xy_hex
    if not pub_hex:
        priv_b, pub_b = generate_keypair(f"DFP10-{norm_id}-{req.pod_label}".encode("utf-8"))
        priv_hex = priv_b.hex()
        pub_hex = pub_b.hex()

    serial_hex = req.atecc608c_serial_hex or ("0123" + hashlib.sha256(norm_id.encode()).hexdigest()[:12].upper() + "EE")
    now_s = int(time.time())

    with db_session(db_path) as conn:
        conn.execute(
            """
            INSERT INTO pods (
                pod_id, pod_id_int, pod_label, cargo_profile, gw_id,
                temp_min_c, temp_max_c, thermos_delta_max_c, voc_max_index,
                shock_max_mg, tilt_max_deg, atecc608c_serial_hex, pubkey_xy_hex,
                sim_privkey_hex, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(pod_id) DO UPDATE SET
                pod_label = excluded.pod_label,
                cargo_profile = excluded.cargo_profile,
                gw_id = excluded.gw_id,
                temp_min_c = excluded.temp_min_c,
                temp_max_c = excluded.temp_max_c,
                thermos_delta_max_c = excluded.thermos_delta_max_c,
                voc_max_index = excluded.voc_max_index,
                shock_max_mg = excluded.shock_max_mg,
                tilt_max_deg = excluded.tilt_max_deg,
                pubkey_xy_hex = excluded.pubkey_xy_hex
            """,
            (
                norm_id,
                pod_id_int,
                req.pod_label,
                req.cargo_profile,
                req.gw_id,
                req.temp_min_c,
                req.temp_max_c,
                req.thermos_delta_max_c,
                req.voc_max_index,
                req.shock_max_mg,
                req.tilt_max_deg,
                serial_hex,
                pub_hex,
                priv_hex,
                now_s,
            ),
        )
        row = conn.execute("SELECT * FROM pods WHERE pod_id = ?", (norm_id,)).fetchone()
    res = row_to_dict(row)
    assert res is not None
    res.pop("sim_privkey_hex", None)
    return res


def update_pod_thresholds(pod_id: str, req: ThresholdUpdateRequest, db_path=DB_PATH) -> dict[str, Any] | None:
    with db_session(db_path) as conn:
        cur = conn.execute(
            """
            UPDATE pods SET
                temp_min_c = ?, temp_max_c = ?, thermos_delta_max_c = ?,
                voc_max_index = ?, shock_max_mg = ?, tilt_max_deg = ?
            WHERE pod_id = ?
            """,
            (
                req.temp_min_c,
                req.temp_max_c,
                req.thermos_delta_max_c,
                req.voc_max_index,
                req.shock_max_mg,
                req.tilt_max_deg,
                pod_id,
            ),
        )
        if cur.rowcount == 0:
            return None
        row = conn.execute("SELECT * FROM pods WHERE pod_id = ?", (pod_id,)).fetchone()
    res = row_to_dict(row)
    if res:
        res.pop("sim_privkey_hex", None)
    return res


def _record_tamper_event(
    conn: sqlite3.Connection,
    *,
    pod_id: str,
    gw_id: str,
    seq: int | None,
    timestamp_s: int,
    severity: str,
    event_type: str,
    title: str,
    details: str,
    gps_lat: float,
    gps_lon: float,
) -> dict[str, Any]:
    cur = conn.execute(
        """
        INSERT INTO tamper_events (
            pod_id, gw_id, seq, timestamp_s, severity, event_type,
            title, details, gps_lat, gps_lon, acknowledged
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
        """,
        (pod_id, gw_id, seq, timestamp_s, severity, event_type, title, details, gps_lat, gps_lon),
    )
    row = conn.execute("SELECT * FROM tamper_events WHERE id = ?", (cur.lastrowid,)).fetchone()
    return dict(row)


def _evaluate_and_store_telemetry(
    *,
    pod_row: sqlite3.Row,
    conn: sqlite3.Connection,
    gw_id: str,
    seq: int,
    timestamp_s: int,
    mode: str,
    transport: str,
    source: str,
    docked: bool,
    cradle_wall_open: bool,
    amb_temp_c: float,
    amb_rh_pct: float,
    ir_obj_temp_c: float,
    ir_die_temp_c: float,
    voc_index: int,
    voc_raw_sraw: int,
    peak_accel_mg: int,
    tilt_deg: float,
    vbat_mv: int,
    vdock_mv: int,
    flash_pending: int,
    gps_lat: float,
    gps_lon: float,
    gps_alt_m: int,
    gps_sats: int,
    rx_rssi_dbm: int,
    cell_csq: int,
    tamper_flags: int,
    prev_hash_hex: str,
    record_digest_hex: str,
    atca_sig_hex: str,
    crc_ok: bool,
    signed_body: bytes,
    raw_frame_hex: str,
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    pod_id = pod_row["pod_id"]

    # 1. Verify ATECC608C ECDSA-P256 signature against registered public key
    pub_bytes = bytes.fromhex(pod_row["pubkey_xy_hex"])
    sig_bytes = bytes.fromhex(atca_sig_hex)
    digest_bytes = hashlib.sha256(signed_body).digest()
    sig_verified = bool(crc_ok and verify_digest(pub_bytes, digest_bytes, sig_bytes))

    # 2. Verify tamper-evident SHA-256 hash chain continuity
    prev_row = conn.execute(
        """
        SELECT seq, record_digest_hex FROM telemetry_records
        WHERE pod_id = ? AND sig_verified = 1 AND chain_ok = 1
        ORDER BY seq DESC LIMIT 1
        """,
        (pod_id,),
    ).fetchone()

    if prev_row is None:
        chain_ok = prev_hash_hex == GENESIS_HASH_HEX
    else:
        chain_ok = (prev_hash_hex == prev_row["record_digest_hex"]) and (seq > prev_row["seq"])

    # 3. Evaluate cold-chain thresholds & physical tamper rules
    computed_flags = tamper_flags
    events_created: list[dict[str, Any]] = []

    if not docked:
        computed_flags |= encode_tamper_flags(["POD_UNDOCKED"])
    if cradle_wall_open:
        computed_flags |= encode_tamper_flags(["CRADLE_WALL_PRY"])
    if amb_temp_c > pod_row["temp_max_c"] or ir_obj_temp_c > pod_row["temp_max_c"]:
        computed_flags |= encode_tamper_flags(["TEMP_HIGH"])
    if amb_temp_c < pod_row["temp_min_c"] or ir_obj_temp_c < pod_row["temp_min_c"]:
        computed_flags |= encode_tamper_flags(["TEMP_LOW"])
    if abs(amb_temp_c - ir_obj_temp_c) > pod_row["thermos_delta_max_c"]:
        computed_flags |= encode_tamper_flags(["THERMOS_ANOMALY"])
    if voc_index >= pod_row["voc_max_index"]:
        computed_flags |= encode_tamper_flags(["VOC_SPIKE"])
    if peak_accel_mg >= pod_row["shock_max_mg"]:
        computed_flags |= encode_tamper_flags(["SHOCK_IMPACT"])
    if abs(tilt_deg) >= pod_row["tilt_max_deg"]:
        computed_flags |= encode_tamper_flags(["TILT_DROP"])
    if transport in ("BLE_GATT", "ESP_NOW"):
        computed_flags |= encode_tamper_flags(["WIRELESS_LINK"])

    tamper_names = decode_tamper_flags(computed_flags)
    buzzer_active = bool(
        cradle_wall_open
        or (not docked)
        or (not sig_verified)
        or (not chain_ok)
        or any(
            n in tamper_names
            for n in ("TEMP_HIGH", "TEMP_LOW", "THERMOS_ANOMALY", "VOC_SPIKE", "SHOCK_IMPACT")
        )
    )

    now_s = int(time.time())
    cur = conn.execute(
        """
        INSERT INTO telemetry_records (
            pod_id, gw_id, seq, timestamp_s, received_at, mode, transport, source,
            docked, cradle_wall_open, buzzer_active,
            amb_temp_c, amb_rh_pct, ir_obj_temp_c, ir_die_temp_c,
            voc_index, voc_raw_sraw, peak_accel_mg, tilt_deg,
            vbat_mv, vdock_mv, flash_pending,
            gps_lat, gps_lon, gps_alt_m, gps_sats, rx_rssi_dbm, cell_csq,
            tamper_flags, tamper_names_json,
            prev_hash_hex, record_digest_hex, atca_sig_hex,
            crc_ok, sig_verified, chain_ok, raw_frame_hex
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            pod_id,
            gw_id,
            seq,
            timestamp_s,
            now_s,
            mode,
            transport,
            source,
            1 if docked else 0,
            1 if cradle_wall_open else 0,
            1 if buzzer_active else 0,
            amb_temp_c,
            amb_rh_pct,
            ir_obj_temp_c,
            ir_die_temp_c,
            voc_index,
            voc_raw_sraw,
            peak_accel_mg,
            tilt_deg,
            vbat_mv,
            vdock_mv,
            flash_pending,
            gps_lat,
            gps_lon,
            gps_alt_m,
            gps_sats,
            rx_rssi_dbm,
            cell_csq,
            computed_flags,
            json.dumps(tamper_names),
            prev_hash_hex,
            record_digest_hex,
            atca_sig_hex,
            1 if crc_ok else 0,
            1 if sig_verified else 0,
            1 if chain_ok else 0,
            raw_frame_hex,
        ),
    )
    record_row = conn.execute("SELECT * FROM telemetry_records WHERE id = ?", (cur.lastrowid,)).fetchone()

    # 4. Generate Forensic Tamper / Excursion Events
    if not sig_verified or not chain_ok:
        reason = []
        if not crc_ok:
            reason.append("CRC-16 mismatch")
        if not sig_verified:
            reason.append("ATECC608C ECDSA P-256 signature verification failed")
        if not chain_ok:
            reason.append("SHA-256 prev_hash ledger break")
        events_created.append(
            _record_tamper_event(
                conn,
                pod_id=pod_id,
                gw_id=gw_id,
                seq=seq,
                timestamp_s=timestamp_s,
                severity="CRITICAL",
                event_type="CRYPTO_FORGERY_BLOCKED",
                title="Cryptographic Tamper / Forgery Detected",
                details=f"Seq #{seq} failed verification: {'; '.join(reason)}.",
                gps_lat=gps_lat,
                gps_lon=gps_lon,
            )
        )

    if cradle_wall_open:
        events_created.append(
            _record_tamper_event(
                conn,
                pod_id=pod_id,
                gw_id=gw_id,
                seq=seq,
                timestamp_s=timestamp_s,
                severity="CRITICAL",
                event_type="CRADLE_WALL_PRY",
                title="Cradle Wall-Contact Plunger Opened (Omron D2F-01L)",
                details="Cradle pried >1.5 mm off trailer wall; 85 dB cab piezo alarm triggered.",
                gps_lat=gps_lat,
                gps_lon=gps_lon,
            )
        )

    if not docked and "POD_UNDOCKED" in tamper_names:
        events_created.append(
            _record_tamper_event(
                conn,
                pod_id=pod_id,
                gw_id=gw_id,
                seq=seq,
                timestamp_s=timestamp_s,
                severity="WARNING",
                event_type="POD_UNDOCKED",
                title="Pod Undocked from Pogo Cradle",
                details=f"Passive +5 V dock rail lost; Pod operating on ER14505 battery ({vbat_mv} mV) via {transport} & W25Q128 buffer.",
                gps_lat=gps_lat,
                gps_lon=gps_lon,
            )
        )

    if "THERMOS_ANOMALY" in tamper_names:
        delta = round(abs(amb_temp_c - ir_obj_temp_c), 2)
        events_created.append(
            _record_tamper_event(
                conn,
                pod_id=pod_id,
                gw_id=gw_id,
                seq=seq,
                timestamp_s=timestamp_s,
                severity="CRITICAL",
                event_type="THERMOS_ANOMALY",
                title="Sensor Spoofing / Thermos Isolation Anomaly",
                details=f"SHT31 ambient ({amb_temp_c:.2f} °C) diverges by {delta:.2f} °C from MLX90614 cargo IR surface ({ir_obj_temp_c:.2f} °C).",
                gps_lat=gps_lat,
                gps_lon=gps_lon,
            )
        )

    if "TEMP_HIGH" in tamper_names or "TEMP_LOW" in tamper_names:
        kind = "TEMP_HIGH" if "TEMP_HIGH" in tamper_names else "TEMP_LOW"
        events_created.append(
            _record_tamper_event(
                conn,
                pod_id=pod_id,
                gw_id=gw_id,
                seq=seq,
                timestamp_s=timestamp_s,
                severity="CRITICAL",
                event_type=kind,
                title=f"Cold-Chain Thermal Excursion ({'Warm' if kind == 'TEMP_HIGH' else 'Freeze'})",
                details=f"Ambient {amb_temp_c:.2f} °C / Cargo IR {ir_obj_temp_c:.2f} °C outside [{pod_row['temp_min_c']:.1f}, {pod_row['temp_max_c']:.1f}] °C. Mode escalated to FAST.",
                gps_lat=gps_lat,
                gps_lon=gps_lon,
            )
        )

    if "VOC_SPIKE" in tamper_names:
        events_created.append(
            _record_tamper_event(
                conn,
                pod_id=pod_id,
                gw_id=gw_id,
                seq=seq,
                timestamp_s=timestamp_s,
                severity="WARNING",
                event_type="VOC_SPIKE",
                title="SGP40 Spoilage / Ethylene / Refrigerant VOC Spike",
                details=f"SGP40 Gas Index reached {voc_index} (limit {pod_row['voc_max_index']}); SRAW={voc_raw_sraw}.",
                gps_lat=gps_lat,
                gps_lon=gps_lon,
            )
        )

    if "SHOCK_IMPACT" in tamper_names:
        events_created.append(
            _record_tamper_event(
                conn,
                pod_id=pod_id,
                gw_id=gw_id,
                seq=seq,
                timestamp_s=timestamp_s,
                severity="WARNING",
                event_type="SHOCK_IMPACT",
                title="High-G Cargo Impact Detected (ADXL345)",
                details=f"Peak acceleration {peak_accel_mg} mg, tilt {tilt_deg:.1f}° exceeded shock threshold ({pod_row['shock_max_mg']} mg).",
                gps_lat=gps_lat,
                gps_lon=gps_lon,
            )
        )

    if source == "W25Q128_REPLAY":
        events_created.append(
            _record_tamper_event(
                conn,
                pod_id=pod_id,
                gw_id=gw_id,
                seq=seq,
                timestamp_s=timestamp_s,
                severity="INFO",
                event_type="W25Q128_REPLAY_SYNCED",
                title="W25Q128 Offline Audit Record Replayed",
                details=f"Seq #{seq} recovered from 16 MB SPI NOR ring buffer and verified against ATECC608C chain.",
                gps_lat=gps_lat,
                gps_lon=gps_lon,
            )
        )

    rec_dict = row_to_dict(record_row)
    assert rec_dict is not None
    return rec_dict, events_created


def ingest_binary_frame(req: BinaryIngestRequest, db_path=DB_PATH) -> dict[str, Any]:
    raw = base64.b64decode(req.payload) if req.payload_format == "base64" else bytes.fromhex(req.payload.strip())

    if req.frame_kind == "gw_envelope" or len(raw) == GW_ENV_SIZE:
        env = decode_gw_envelope(raw)
        pod = env["pod"]
        gw_id = req.gw_id or env["gw_id"]
        transport = req.rx_transport or env["rx_transport"]
        gps_lat, gps_lon, gps_alt, gps_sats = env["gps_lat"], env["gps_lon"], env["gps_alt_m"], env["gps_sats"]
        rssi, csq = env["rx_rssi_dbm"], env["cell_csq"]
        cradle_wall_open = bool(env["gw_status_bits"] & 0x01) or ("CRADLE_WALL_PRY" in env["gw_tamper_names"])
        crc_ok = bool(env["env_crc_ok"] and pod.crc_ok)
    else:
        pod = decode_pod_frame(raw)
        gw_id = req.gw_id or "0x20DF0001"
        transport = req.rx_transport or ("UART_POGO" if (pod.power_bits & 0x02) else "LORA_433")
        gps_lat, gps_lon, gps_alt, gps_sats = 23.1765, 79.9864, 412, 8
        rssi, csq = 0, 20
        cradle_wall_open = "CRADLE_WALL_PRY" in pod.tamper_names
        crc_ok = pod.crc_ok

    with db_session(db_path) as conn:
        pod_row = conn.execute("SELECT * FROM pods WHERE pod_id = ?", (pod.pod_id,)).fetchone()
        if pod_row is None:
            raise ValueError(f"Unknown Pod ID {pod.pod_id}. Register Pod public key first.")

        docked = bool(pod.power_bits & 0x01) or (transport == "UART_POGO")
        source = "W25Q128_REPLAY" if (pod.proto_flags & 0x02 or pod.msg_type == 0x06) else "LIVE"
        rec, events = _evaluate_and_store_telemetry(
            pod_row=pod_row,
            conn=conn,
            gw_id=gw_id,
            seq=pod.seq,
            timestamp_s=pod.timestamp_s,
            mode=pod.mode_name,
            transport=transport,
            source=source,
            docked=docked,
            cradle_wall_open=cradle_wall_open,
            amb_temp_c=pod.amb_temp_c,
            amb_rh_pct=pod.amb_rh_pct,
            ir_obj_temp_c=pod.ir_obj_temp_c,
            ir_die_temp_c=pod.ir_die_temp_c,
            voc_index=pod.voc_index,
            voc_raw_sraw=pod.voc_raw_sraw,
            peak_accel_mg=pod.peak_accel_mg,
            tilt_deg=pod.tilt_deg,
            vbat_mv=pod.vbat_mv,
            vdock_mv=pod.vdock_mv,
            flash_pending=pod.flash_pending,
            gps_lat=gps_lat,
            gps_lon=gps_lon,
            gps_alt_m=gps_alt,
            gps_sats=gps_sats,
            rx_rssi_dbm=rssi,
            cell_csq=csq,
            tamper_flags=pod.tamper_flags,
            prev_hash_hex=pod.prev_hash_hex,
            record_digest_hex=pod.record_digest_hex,
            atca_sig_hex=pod.atca_sig_hex,
            crc_ok=crc_ok,
            signed_body=pod.signed_body,
            raw_frame_hex=pod.raw_bytes.hex(),
        )
    return {"record": rec, "events": events}


def ingest_json_telemetry(req: JsonTelemetryIngestRequest, db_path=DB_PATH) -> dict[str, Any]:
    mode_inv = {v: k for k, v in MODE_NAMES.items()}
    mode_num = mode_inv.get(req.mode, 2)

    with db_session(db_path) as conn:
        pod_row = conn.execute("SELECT * FROM pods WHERE pod_id = ?", (req.pod_id,)).fetchone()
        if pod_row is None:
            raise ValueError(f"Unknown Pod ID {req.pod_id}")

        if req.raw_frame_hex:
            raw = bytes.fromhex(req.raw_frame_hex)
            decoded = decode_pod_frame(raw)
            prev_hash_hex = decoded.prev_hash_hex
            sig_hex = decoded.atca_sig_hex
            signed_body = decoded.signed_body
            digest_hex = decoded.record_digest_hex
            crc_ok = decoded.crc_ok
            raw_hex = raw.hex()
            flags_int = decoded.tamper_flags
        else:
            prev_row = conn.execute(
                """
                SELECT record_digest_hex FROM telemetry_records
                WHERE pod_id = ? AND sig_verified = 1 AND chain_ok = 1
                ORDER BY seq DESC LIMIT 1
                """,
                (req.pod_id,),
            ).fetchone()
            prev_hash_hex = req.prev_hash_hex or (prev_row["record_digest_hex"] if prev_row else GENESIS_HASH_HEX)
            prev_hash_b = bytes.fromhex(prev_hash_hex)

            power_bits = (0x01 if req.docked else 0) | (0x02 if req.transport == "UART_POGO" else 0) | 0x10 | 0x40
            flags_int = 0
            if not req.docked:
                flags_int |= encode_tamper_flags(["POD_UNDOCKED"])
            if req.cradle_wall_open:
                flags_int |= encode_tamper_flags(["CRADLE_WALL_PRY"])
            ver_flags = ((PROTO_VERSION & 0x0F) << 4) | 0x01 | (0x02 if req.source == "W25Q128_REPLAY" else 0)
            msg_type = 0x06 if req.source == "W25Q128_REPLAY" else 0x01

            signed_body = build_signed_pod_body(
                pod_id_int=pod_row["pod_id_int"],
                seq=req.seq,
                timestamp_s=req.timestamp_s,
                msg_type=msg_type,
                ver_flags=ver_flags,
                mode=mode_num,
                power_bits=power_bits,
                tamper_flags=flags_int,
                amb_temp_c=req.amb_temp_c,
                amb_rh_pct=req.amb_rh_pct,
                ir_obj_temp_c=req.ir_obj_temp_c,
                ir_die_temp_c=req.ir_die_temp_c if req.ir_die_temp_c is not None else req.amb_temp_c + 0.3,
                voc_index=req.voc_index,
                voc_raw_sraw=req.voc_raw_sraw,
                peak_accel_mg=req.peak_accel_mg,
                tilt_deg=req.tilt_deg,
                vbat_mv=req.vbat_mv,
                vdock_mv=req.vdock_mv,
                flash_pending=req.flash_pending,
                prev_hash=prev_hash_b,
            )
            digest_b = hashlib.sha256(signed_body).digest()
            digest_hex = digest_b.hex()

            if req.atca_sig_hex:
                sig_hex = req.atca_sig_hex
            elif pod_row["sim_privkey_hex"]:
                sig_hex = sign_digest(bytes.fromhex(pod_row["sim_privkey_hex"]), digest_b).hex()
            else:
                sig_hex = "00" * 64

            raw_bytes = pack_pod_frame(signed_body, bytes.fromhex(sig_hex))
            raw_hex = raw_bytes.hex()
            crc_ok = True

        rec, events = _evaluate_and_store_telemetry(
            pod_row=pod_row,
            conn=conn,
            gw_id=req.gw_id,
            seq=req.seq,
            timestamp_s=req.timestamp_s,
            mode=req.mode,
            transport=req.transport,
            source=req.source,
            docked=req.docked,
            cradle_wall_open=req.cradle_wall_open,
            amb_temp_c=req.amb_temp_c,
            amb_rh_pct=req.amb_rh_pct,
            ir_obj_temp_c=req.ir_obj_temp_c,
            ir_die_temp_c=req.ir_die_temp_c if req.ir_die_temp_c is not None else round(req.amb_temp_c + 0.3, 2),
            voc_index=req.voc_index,
            voc_raw_sraw=req.voc_raw_sraw,
            peak_accel_mg=req.peak_accel_mg,
            tilt_deg=req.tilt_deg,
            vbat_mv=req.vbat_mv,
            vdock_mv=req.vdock_mv,
            flash_pending=req.flash_pending,
            gps_lat=req.gps_lat,
            gps_lon=req.gps_lon,
            gps_alt_m=req.gps_alt_m,
            gps_sats=req.gps_sats,
            rx_rssi_dbm=req.rx_rssi_dbm,
            cell_csq=req.cell_csq,
            tamper_flags=flags_int,
            prev_hash_hex=prev_hash_hex,
            record_digest_hex=digest_hex,
            atca_sig_hex=sig_hex,
            crc_ok=crc_ok,
            signed_body=signed_body,
            raw_frame_hex=raw_hex,
        )
    return {"record": rec, "events": events}


def verify_pod_ledger(pod_id: str, db_path=DB_PATH) -> dict[str, Any]:
    with db_session(db_path) as conn:
        pod_row = conn.execute("SELECT * FROM pods WHERE pod_id = ?", (pod_id,)).fetchone()
        if pod_row is None:
            raise ValueError(f"Pod {pod_id} not found")
        pub_b = bytes.fromhex(pod_row["pubkey_xy_hex"])
        rows = conn.execute(
            "SELECT * FROM telemetry_records WHERE pod_id = ? ORDER BY seq ASC, id ASC",
            (pod_id,),
        ).fetchall()

    total = len(rows)
    valid_sigs = 0
    broken_sigs = 0
    broken_chain = 0
    expected_prev = GENESIS_HASH_HEX
    anomalies = []

    for r in rows:
        raw = bytes.fromhex(r["raw_frame_hex"])
        decoded = decode_pod_frame(raw)
        digest_b = hashlib.sha256(decoded.signed_body).digest()
        sig_ok = decoded.crc_ok and verify_digest(pub_b, digest_b, bytes.fromhex(decoded.atca_sig_hex))
        chain_ok = decoded.prev_hash_hex == expected_prev

        if sig_ok:
            valid_sigs += 1
        else:
            broken_sigs += 1

        if not chain_ok:
            broken_chain += 1

        if sig_ok and chain_ok:
            expected_prev = decoded.record_digest_hex
        else:
            anomalies.append(
                {
                    "id": r["id"],
                    "seq": r["seq"],
                    "sig_ok": sig_ok,
                    "chain_ok": chain_ok,
                    "crc_ok": decoded.crc_ok,
                }
            )

    return {
        "pod_id": pod_id,
        "total_records": total,
        "valid_signatures": valid_sigs,
        "broken_signatures": broken_sigs,
        "broken_chain_links": broken_chain,
        "ledger_status": "VERIFIED" if (broken_sigs == 0 and broken_chain == 0) else "TAMPER_DETECTED",
        "anomalies": anomalies,
    }


def issue_command(pod_id: str, req: CommandCreateRequest, db_path=DB_PATH) -> dict[str, Any]:
    now_s = int(time.time())
    payload = req.model_dump(exclude={"issued_by", "cmd_type"}, exclude_none=True)

    with db_session(db_path) as conn:
        pod_row = conn.execute("SELECT * FROM pods WHERE pod_id = ?", (pod_id,)).fetchone()
        if pod_row is None:
            raise ValueError(f"Pod {pod_id} not found")

        if req.cmd_type == "SET_THRESHOLDS" and req.thresholds is not None:
            conn.execute(
                """
                UPDATE pods SET
                    temp_min_c = ?, temp_max_c = ?, thermos_delta_max_c = ?,
                    voc_max_index = ?, shock_max_mg = ?, tilt_max_deg = ?
                WHERE pod_id = ?
                """,
                (
                    req.thresholds.temp_min_c,
                    req.thresholds.temp_max_c,
                    req.thresholds.thermos_delta_max_c,
                    req.thresholds.voc_max_index,
                    req.thresholds.shock_max_mg,
                    req.thresholds.tilt_max_deg,
                    pod_id,
                ),
            )

        cur = conn.execute(
            """
            INSERT INTO commands (pod_id, cmd_type, payload_json, status, issued_by, created_at, acked_at)
            VALUES (?, ?, ?, 'ACKED', ?, ?, ?)
            """,
            (pod_id, req.cmd_type, json.dumps(payload), req.issued_by, now_s, now_s),
        )
        row = conn.execute("SELECT * FROM commands WHERE id = ?", (cur.lastrowid,)).fetchone()

    res = row_to_dict(row)
    assert res is not None
    return res


def export_pod_csv(pod_id: str, db_path=DB_PATH) -> str:
    with db_session(db_path) as conn:
        rows = conn.execute(
            "SELECT * FROM telemetry_records WHERE pod_id = ? ORDER BY seq ASC, id ASC",
            (pod_id,),
        ).fetchall()

    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(
        [
            "seq",
            "timestamp_s",
            "mode",
            "transport",
            "source",
            "docked",
            "cradle_wall_open",
            "amb_temp_c",
            "amb_rh_pct",
            "ir_obj_temp_c",
            "voc_index",
            "peak_accel_mg",
            "tilt_deg",
            "vbat_mv",
            "vdock_mv",
            "flash_pending",
            "gps_lat",
            "gps_lon",
            "tamper_names",
            "sig_verified",
            "chain_ok",
            "record_digest_hex",
            "prev_hash_hex",
        ]
    )
    for r in rows:
        writer.writerow(
            [
                r["seq"],
                r["timestamp_s"],
                r["mode"],
                r["transport"],
                r["source"],
                bool(r["docked"]),
                bool(r["cradle_wall_open"]),
                r["amb_temp_c"],
                r["amb_rh_pct"],
                r["ir_obj_temp_c"],
                r["voc_index"],
                r["peak_accel_mg"],
                r["tilt_deg"],
                r["vbat_mv"],
                r["vdock_mv"],
                r["flash_pending"],
                r["gps_lat"],
                r["gps_lon"],
                r["tamper_names_json"],
                bool(r["sig_verified"]),
                bool(r["chain_ok"]),
                r["record_digest_hex"],
                r["prev_hash_hex"],
            ]
        )
    return buf.getvalue()
