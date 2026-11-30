"""
Binary wire packet codec matching DFP-10 142-byte `cc_pod_frame_t` and
184-byte `cc_gw_envelope_t` layouts + CRC-16-CCITT & tamper flag helpers.
"""

from __future__ import annotations

import hashlib
import struct
from dataclasses import dataclass
from typing import Any

from .config import MODE_NAMES, PROTO_MAGIC, PROTO_VERSION, TAMPER_FLAGS, TRANSPORT_NAMES

# Little-endian packed struct formats matching C layout exactly:
# Header: magic(H), ver_flags(B), msg_type(B), pod_id(I), seq(I), timestamp_s(I) -> 16 B
_HDR_FMT = "<HBBIII"
# Payload: mode(B), power_bits(B), tamper_flags(H), amb_t(h), amb_rh(H),
#          ir_obj(h), ir_die(h), voc_idx(H), voc_sraw(H), peak_mg(H),
#          tilt_x10(h), vbat_mv(H), vdock_mv(H), flash_pending(I) -> 28 B
_PAYLOAD_FMT = "<BBHhHhhHHHhHHI"
# Full Pod frame: hdr(16) + payload(28) + prev_hash(32s) + atca_sig(64s) + crc16(H) -> 142 B
_POD_FRAME_FMT = "<HBBIIIBBHhHhhHHHhHHI32s64sH"
# Gateway envelope prefix (40 B) + pod_frame(142 B) + env_crc16(H) -> 184 B
_GW_PREFIX_FMT = "<HBBIIIiihBBbBHhBBI"
_GW_ENV_FMT = _GW_PREFIX_FMT + "142sH"

POD_FRAME_SIZE = struct.calcsize(_POD_FRAME_FMT)
GW_ENV_SIZE = struct.calcsize(_GW_ENV_FMT)
POD_SIGNED_BODY_LEN = 76  # bytes [0..75] = hdr(16) + payload(28) + prev_hash(32)

assert POD_FRAME_SIZE == 142, f"Expected 142B pod frame, got {POD_FRAME_SIZE}"
assert GW_ENV_SIZE == 184, f"Expected 184B gw envelope, got {GW_ENV_SIZE}"


def crc16_ccitt(data: bytes) -> int:
    crc = 0xFFFF
    for byte in data:
        crc ^= byte << 8
        for _ in range(8):
            if crc & 0x8000:
                crc = ((crc << 1) ^ 0x1021) & 0xFFFF
            else:
                crc = (crc << 1) & 0xFFFF
    return crc


def decode_tamper_flags(mask: int) -> list[str]:
    return [name for bit, name in TAMPER_FLAGS.items() if mask & (1 << bit)]


def encode_tamper_flags(names: list[str]) -> int:
    inv = {name: bit for bit, name in TAMPER_FLAGS.items()}
    mask = 0
    for name in names:
        if name in inv:
            mask |= 1 << inv[name]
    return mask


@dataclass
class DecodedPodFrame:
    magic: int
    version: int
    proto_flags: int
    msg_type: int
    pod_id: str
    pod_id_int: int
    seq: int
    timestamp_s: int
    mode: int
    mode_name: str
    power_bits: int
    tamper_flags: int
    tamper_names: list[str]
    amb_temp_c: float
    amb_rh_pct: float
    ir_obj_temp_c: float
    ir_die_temp_c: float
    voc_index: int
    voc_raw_sraw: int
    peak_accel_mg: int
    tilt_deg: float
    vbat_mv: int
    vdock_mv: int
    flash_pending: int
    prev_hash_hex: str
    atca_sig_hex: str
    crc16: int
    crc_ok: bool
    signed_body: bytes
    record_digest_hex: str
    raw_bytes: bytes


def build_signed_pod_body(
    *,
    pod_id_int: int,
    seq: int,
    timestamp_s: int,
    msg_type: int,
    ver_flags: int,
    mode: int,
    power_bits: int,
    tamper_flags: int,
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
    prev_hash: bytes,
) -> bytes:
    if len(prev_hash) != 32:
        raise ValueError("prev_hash must be 32 bytes")
    hdr = struct.pack(
        _HDR_FMT,
        PROTO_MAGIC,
        ver_flags & 0xFF,
        msg_type & 0xFF,
        pod_id_int & 0xFFFFFFFF,
        seq & 0xFFFFFFFF,
        timestamp_s & 0xFFFFFFFF,
    )
    payload = struct.pack(
        _PAYLOAD_FMT,
        mode & 0xFF,
        power_bits & 0xFF,
        tamper_flags & 0xFFFF,
        int(round(amb_temp_c * 100)),
        max(0, min(10000, int(round(amb_rh_pct * 100)))),
        int(round(ir_obj_temp_c * 100)),
        int(round(ir_die_temp_c * 100)),
        max(0, min(500, int(voc_index))),
        max(0, min(65535, int(voc_raw_sraw))),
        max(0, min(65535, int(peak_accel_mg))),
        int(round(tilt_deg * 10)),
        max(0, min(65535, int(vbat_mv))),
        max(0, min(65535, int(vdock_mv))),
        max(0, int(flash_pending)),
    )
    body = hdr + payload + prev_hash
    assert len(body) == POD_SIGNED_BODY_LEN
    return body


def pack_pod_frame(signed_body_76b: bytes, atca_sig_64b: bytes) -> bytes:
    if len(signed_body_76b) != POD_SIGNED_BODY_LEN:
        raise ValueError("signed_body must be 76 bytes")
    if len(atca_sig_64b) != 64:
        raise ValueError("atca_sig must be 64 bytes")
    without_crc = signed_body_76b + atca_sig_64b
    crc = crc16_ccitt(without_crc)
    return without_crc + struct.pack("<H", crc)


def pack_gw_envelope(
    *,
    gw_id_int: int,
    gw_seq: int,
    gw_timestamp_s: int,
    gps_lat: float,
    gps_lon: float,
    gps_alt_m: int,
    gps_fix_type: int,
    gps_sats: int,
    rx_transport: int,
    rx_rssi_dbm: int,
    gw_status_bits: int,
    gw_tamper_flags: int,
    lora_snr_db: float,
    cell_csq: int,
    pod_frame_bytes: bytes,
) -> bytes:
    if len(pod_frame_bytes) != POD_FRAME_SIZE:
        raise ValueError("pod_frame_bytes must be 142 bytes")
    sats_fix = ((gps_fix_type & 0x03) << 6) | (gps_sats & 0x3F)
    prefix = struct.pack(
        _GW_PREFIX_FMT,
        PROTO_MAGIC,
        (PROTO_VERSION << 4) | 0x01,
        0x10,
        gw_id_int & 0xFFFFFFFF,
        gw_seq & 0xFFFFFFFF,
        gw_timestamp_s & 0xFFFFFFFF,
        int(round(gps_lat * 1e7)),
        int(round(gps_lon * 1e7)),
        int(gps_alt_m),
        sats_fix,
        rx_transport & 0xFF,
        max(-128, min(127, int(rx_rssi_dbm))),
        gw_status_bits & 0xFF,
        gw_tamper_flags & 0xFFFF,
        int(round(lora_snr_db * 10)),
        cell_csq & 0xFF,
        0,
        0x00000001,
    )
    body = prefix + pod_frame_bytes
    crc = crc16_ccitt(body)
    return body + struct.pack("<H", crc)


def decode_pod_frame(raw: bytes) -> DecodedPodFrame:
    if len(raw) != POD_FRAME_SIZE:
        raise ValueError(f"Invalid Pod frame size: {len(raw)} (expected {POD_FRAME_SIZE})")

    vals = struct.unpack(_POD_FRAME_FMT, raw)
    (
        magic,
        ver_flags,
        msg_type,
        pod_id_int,
        seq,
        timestamp_s,
        mode,
        power_bits,
        tamper_flags,
        amb_t_x100,
        amb_rh_x100,
        ir_obj_x100,
        ir_die_x100,
        voc_index,
        voc_sraw,
        peak_mg,
        tilt_x10,
        vbat_mv,
        vdock_mv,
        flash_pending,
        prev_hash,
        atca_sig,
        crc16,
    ) = vals

    if magic != PROTO_MAGIC:
        raise ValueError(f"Invalid magic 0x{magic:04X}")

    calc_crc = crc16_ccitt(raw[:140])
    signed_body = raw[:POD_SIGNED_BODY_LEN]
    digest = hashlib.sha256(signed_body).hexdigest()

    return DecodedPodFrame(
        magic=magic,
        version=(ver_flags >> 4) & 0x0F,
        proto_flags=ver_flags & 0x0F,
        msg_type=msg_type,
        pod_id=f"0x{pod_id_int:08X}",
        pod_id_int=pod_id_int,
        seq=seq,
        timestamp_s=timestamp_s,
        mode=mode,
        mode_name=MODE_NAMES.get(mode, f"UNKNOWN({mode})"),
        power_bits=power_bits,
        tamper_flags=tamper_flags,
        tamper_names=decode_tamper_flags(tamper_flags),
        amb_temp_c=round(amb_t_x100 / 100.0, 2),
        amb_rh_pct=round(amb_rh_x100 / 100.0, 2),
        ir_obj_temp_c=round(ir_obj_x100 / 100.0, 2),
        ir_die_temp_c=round(ir_die_x100 / 100.0, 2),
        voc_index=voc_index,
        voc_raw_sraw=voc_sraw,
        peak_accel_mg=peak_mg,
        tilt_deg=round(tilt_x10 / 10.0, 1),
        vbat_mv=vbat_mv,
        vdock_mv=vdock_mv,
        flash_pending=flash_pending,
        prev_hash_hex=prev_hash.hex(),
        atca_sig_hex=atca_sig.hex(),
        crc16=crc16,
        crc_ok=(calc_crc == crc16),
        signed_body=signed_body,
        record_digest_hex=digest,
        raw_bytes=raw,
    )


def decode_gw_envelope(raw: bytes) -> dict[str, Any]:
    if len(raw) != GW_ENV_SIZE:
        raise ValueError(f"Invalid Gateway envelope size: {len(raw)} (expected {GW_ENV_SIZE})")

    vals = struct.unpack(_GW_ENV_FMT, raw)
    (
        magic,
        ver_flags,
        msg_type,
        gw_id_int,
        gw_seq,
        gw_ts,
        lat_e7,
        lon_e7,
        alt_m,
        sats_fix,
        rx_transport,
        rx_rssi_dbm,
        gw_status_bits,
        gw_tamper_flags,
        lora_snr_x10,
        cell_csq,
        _reserved,
        env_flags,
        pod_bytes,
        env_crc16,
    ) = vals

    if magic != PROTO_MAGIC or msg_type != 0x10:
        raise ValueError("Invalid Gateway envelope header")

    calc_crc = crc16_ccitt(raw[:182])
    pod_decoded = decode_pod_frame(pod_bytes)

    return {
        "gw_id": f"0x{gw_id_int:08X}",
        "gw_seq": gw_seq,
        "gw_timestamp_s": gw_ts,
        "gps_lat": round(lat_e7 / 1e7, 6),
        "gps_lon": round(lon_e7 / 1e7, 6),
        "gps_alt_m": alt_m,
        "gps_fix_type": (sats_fix >> 6) & 0x03,
        "gps_sats": sats_fix & 0x3F,
        "rx_transport": TRANSPORT_NAMES.get(rx_transport, "NONE"),
        "rx_rssi_dbm": rx_rssi_dbm,
        "gw_status_bits": gw_status_bits,
        "gw_tamper_flags": gw_tamper_flags,
        "gw_tamper_names": decode_tamper_flags(gw_tamper_flags),
        "lora_snr_db": round(lora_snr_x10 / 10.0, 1),
        "cell_csq": cell_csq,
        "env_flags": env_flags,
        "env_crc_ok": (calc_crc == env_crc16),
        "pod": pod_decoded,
    }
