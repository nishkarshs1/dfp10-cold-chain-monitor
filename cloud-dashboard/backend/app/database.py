"""SQLite persistence layer for DFP-10 telemetry, cryptographic ledger, events & commands."""

from __future__ import annotations

import json
import sqlite3
from contextlib import contextmanager
from typing import Any, Iterator

from .config import DB_PATH, IS_VERCEL


def get_connection(db_path=DB_PATH) -> sqlite3.Connection:
    conn = sqlite3.connect(str(db_path), check_same_thread=False)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute("PRAGMA journal_mode=DELETE;" if IS_VERCEL else "PRAGMA journal_mode=WAL;")
    except sqlite3.OperationalError:
        pass
    conn.execute("PRAGMA foreign_keys=ON;")
    return conn


@contextmanager
def db_session(db_path=DB_PATH) -> Iterator[sqlite3.Connection]:
    conn = get_connection(db_path)
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def init_db(db_path=DB_PATH) -> None:
    with db_session(db_path) as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS pods (
                pod_id TEXT PRIMARY KEY,
                pod_id_int INTEGER NOT NULL,
                pod_label TEXT NOT NULL,
                cargo_profile TEXT NOT NULL,
                gw_id TEXT NOT NULL,
                temp_min_c REAL NOT NULL DEFAULT 2.0,
                temp_max_c REAL NOT NULL DEFAULT 8.0,
                thermos_delta_max_c REAL NOT NULL DEFAULT 4.5,
                voc_max_index INTEGER NOT NULL DEFAULT 180,
                shock_max_mg INTEGER NOT NULL DEFAULT 2500,
                tilt_max_deg REAL NOT NULL DEFAULT 45.0,
                atecc608c_serial_hex TEXT NOT NULL,
                pubkey_xy_hex TEXT NOT NULL,
                sim_privkey_hex TEXT,
                created_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS telemetry_records (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                pod_id TEXT NOT NULL,
                gw_id TEXT NOT NULL,
                seq INTEGER NOT NULL,
                timestamp_s INTEGER NOT NULL,
                received_at INTEGER NOT NULL,
                mode TEXT NOT NULL,
                transport TEXT NOT NULL,
                source TEXT NOT NULL,
                docked INTEGER NOT NULL,
                cradle_wall_open INTEGER NOT NULL,
                buzzer_active INTEGER NOT NULL,
                amb_temp_c REAL NOT NULL,
                amb_rh_pct REAL NOT NULL,
                ir_obj_temp_c REAL NOT NULL,
                ir_die_temp_c REAL NOT NULL,
                voc_index INTEGER NOT NULL,
                voc_raw_sraw INTEGER NOT NULL,
                peak_accel_mg INTEGER NOT NULL,
                tilt_deg REAL NOT NULL,
                vbat_mv INTEGER NOT NULL,
                vdock_mv INTEGER NOT NULL,
                flash_pending INTEGER NOT NULL,
                gps_lat REAL NOT NULL,
                gps_lon REAL NOT NULL,
                gps_alt_m INTEGER NOT NULL,
                gps_sats INTEGER NOT NULL,
                rx_rssi_dbm INTEGER NOT NULL,
                cell_csq INTEGER NOT NULL,
                tamper_flags INTEGER NOT NULL,
                tamper_names_json TEXT NOT NULL,
                prev_hash_hex TEXT NOT NULL,
                record_digest_hex TEXT NOT NULL,
                atca_sig_hex TEXT NOT NULL,
                crc_ok INTEGER NOT NULL,
                sig_verified INTEGER NOT NULL,
                chain_ok INTEGER NOT NULL,
                raw_frame_hex TEXT NOT NULL,
                FOREIGN KEY (pod_id) REFERENCES pods(pod_id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_telemetry_pod_seq
                ON telemetry_records(pod_id, seq DESC);
            CREATE INDEX IF NOT EXISTS idx_telemetry_pod_ts
                ON telemetry_records(pod_id, timestamp_s DESC);

            CREATE TABLE IF NOT EXISTS tamper_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                pod_id TEXT NOT NULL,
                gw_id TEXT NOT NULL,
                seq INTEGER,
                timestamp_s INTEGER NOT NULL,
                severity TEXT NOT NULL,
                event_type TEXT NOT NULL,
                title TEXT NOT NULL,
                details TEXT NOT NULL,
                gps_lat REAL,
                gps_lon REAL,
                acknowledged INTEGER NOT NULL DEFAULT 0,
                acked_at INTEGER,
                FOREIGN KEY (pod_id) REFERENCES pods(pod_id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_events_pod_ts
                ON tamper_events(pod_id, timestamp_s DESC);

            CREATE TABLE IF NOT EXISTS commands (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                pod_id TEXT NOT NULL,
                cmd_type TEXT NOT NULL,
                payload_json TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'DISPATCHED',
                issued_by TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                acked_at INTEGER,
                FOREIGN KEY (pod_id) REFERENCES pods(pod_id) ON DELETE CASCADE
            );
            """
        )


def row_to_dict(row: sqlite3.Row | None) -> dict[str, Any] | None:
    if row is None:
        return None
    d = dict(row)
    if "tamper_names_json" in d:
        d["tamper_names"] = json.loads(d.pop("tamper_names_json"))
    if "payload_json" in d:
        d["payload"] = json.loads(d.pop("payload_json"))
    return d
