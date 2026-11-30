"""Pydantic models for DFP-10 Cloud Ingest, Commands, Simulator, and Dashboard API."""

from __future__ import annotations

from typing import Literal, Optional
from pydantic import BaseModel, Field


class PodCreateRequest(BaseModel):
    pod_id: str = Field(..., examples=["0x10DF0001"])
    pod_label: str = Field(..., min_length=2, max_length=64)
    cargo_profile: str = Field(..., min_length=2, max_length=80)
    gw_id: str = Field(default="0x20DF0001")
    temp_min_c: float = Field(default=2.0, ge=-55.0, le=50.0)
    temp_max_c: float = Field(default=8.0, ge=-50.0, le=85.0)
    thermos_delta_max_c: float = Field(default=4.5, ge=0.5, le=40.0)
    voc_max_index: int = Field(default=180, ge=50, le=500)
    shock_max_mg: int = Field(default=2500, ge=500, le=16000)
    tilt_max_deg: float = Field(default=45.0, ge=5.0, le=90.0)
    atecc608c_serial_hex: Optional[str] = None
    pubkey_xy_hex: Optional[str] = None


class ThresholdUpdateRequest(BaseModel):
    temp_min_c: float = Field(..., ge=-55.0, le=50.0)
    temp_max_c: float = Field(..., ge=-50.0, le=85.0)
    thermos_delta_max_c: float = Field(default=4.5, ge=0.5, le=40.0)
    voc_max_index: int = Field(..., ge=50, le=500)
    shock_max_mg: int = Field(default=2500, ge=500, le=16000)
    tilt_max_deg: float = Field(default=45.0, ge=5.0, le=90.0)


class BinaryIngestRequest(BaseModel):
    """Ingest raw 184B cc_gw_envelope_t or 142B cc_pod_frame_t in base64 or hex."""
    payload_format: Literal["base64", "hex"] = "hex"
    frame_kind: Literal["gw_envelope", "pod_frame"] = "gw_envelope"
    payload: str
    gw_id: Optional[str] = None
    rx_transport: Optional[str] = None


class JsonTelemetryIngestRequest(BaseModel):
    """Structured telemetry ingest matching Gateway HTTPS/MQTT JSON uplink."""
    pod_id: str
    gw_id: str = "0x20DF0001"
    seq: int = Field(..., ge=1)
    timestamp_s: int = Field(..., ge=0)
    mode: Literal["INIT", "FAST", "PRODUCT", "CHECK", "STANDBY"] = "PRODUCT"
    transport: Literal["UART_POGO", "BLE_GATT", "ESP_NOW", "LORA_433"] = "UART_POGO"
    source: Literal["LIVE", "W25Q128_REPLAY"] = "LIVE"
    amb_temp_c: float
    amb_rh_pct: float = Field(..., ge=0.0, le=100.0)
    ir_obj_temp_c: float
    ir_die_temp_c: Optional[float] = None
    voc_index: int = Field(..., ge=0, le=500)
    voc_raw_sraw: int = Field(default=29500, ge=0, le=65535)
    peak_accel_mg: int = Field(default=1000, ge=0, le=32000)
    tilt_deg: float = Field(default=1.2, ge=-180.0, le=180.0)
    vbat_mv: int = Field(default=3580, ge=0, le=6000)
    vdock_mv: int = Field(default=5000, ge=0, le=6000)
    docked: bool = True
    cradle_wall_open: bool = False
    flash_pending: int = Field(default=0, ge=0)
    gps_lat: float = 23.1765
    gps_lon: float = 79.9864
    gps_alt_m: int = 412
    gps_sats: int = 9
    rx_rssi_dbm: int = 0
    cell_csq: int = 21
    prev_hash_hex: Optional[str] = None
    atca_sig_hex: Optional[str] = None
    raw_frame_hex: Optional[str] = None


class CommandCreateRequest(BaseModel):
    cmd_type: Literal["SET_MODE", "REQ_FLASH_REPLAY", "LED_IDENTIFY", "SET_THRESHOLDS", "CLEAR_ALERTS"]
    mode: Optional[Literal["FAST", "PRODUCT", "CHECK", "STANDBY"]] = None
    replay_count: Optional[int] = Field(default=16, ge=1, le=256)
    blink_seconds: Optional[int] = Field(default=5, ge=1, le=30)
    thresholds: Optional[ThresholdUpdateRequest] = None
    issued_by: str = "Fleet Operator"


class SimScenarioRequest(BaseModel):
    pod_id: str = "0x10DF0001"
    scenario: Literal[
        "NORMAL_TRANSIT",
        "THERMAL_EXCURSION",
        "THERMOS_FRAUD",
        "VOC_SPOILAGE",
        "SHOCK_IMPACT",
        "POD_UNDOCK_BUFFER",
        "REDOCK_FLASH_REPLAY",
        "CRADLE_WALL_PRY",
        "FORGED_PACKET_ATTACK",
        "RECOVER_NORMAL",
    ]
