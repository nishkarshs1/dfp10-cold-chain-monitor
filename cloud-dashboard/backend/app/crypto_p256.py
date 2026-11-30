"""
Pure-Python NIST P-256 (secp256r1) ECDSA & SHA-256 verification engine.

Matches Microchip ATECC608C hardware signatures (raw 64-byte r || s) and
64-byte uncompressed X || Y public keys with zero external C-extension dependencies.
"""

from __future__ import annotations

import hashlib
import hmac
import secrets
from typing import Tuple

# NIST P-256 (secp256r1) domain parameters
_P = 0xFFFFFFFF00000001000000000000000000000000FFFFFFFFFFFFFFFFFFFFFFFF
_A = _P - 3
_B = 0x5AC635D8AA3A93E7B3EBBD55769886BC651D06B0CC53B0F63BCE3C3E27D2604B
_N = 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551
_GX = 0x6B17D1F2E12C4247F8BCE6E563A440F277037D812DEB33A0F4A13945D898C296
_GY = 0x4FE342E2FE1A7F9B8EE7EB4A7C0F9E162BCE33576B315ECECBB6406837BF51F5

Point = Tuple[int, int]
JPoint = Tuple[int, int, int]  # Jacobian (X, Y, Z), infinity is (0, 1, 0)


def _j_double(pt: JPoint) -> JPoint:
    x1, y1, z1 = pt
    if z1 == 0 or y1 == 0:
        return (0, 1, 0)
    z1_sq = (z1 * z1) % _P
    m = (3 * ((x1 - z1_sq) * (x1 + z1_sq))) % _P  # a = -3 optimization
    y1_sq = (y1 * y1) % _P
    s = (4 * x1 * y1_sq) % _P
    x3 = (m * m - 2 * s) % _P
    y3 = (m * (s - x3) - 8 * y1_sq * y1_sq) % _P
    z3 = (2 * y1 * z1) % _P
    return (x3, y3, z3)


def _j_add(p1: JPoint, p2: JPoint) -> JPoint:
    x1, y1, z1 = p1
    x2, y2, z2 = p2
    if z1 == 0:
        return p2
    if z2 == 0:
        return p1

    z1_sq = (z1 * z1) % _P
    z2_sq = (z2 * z2) % _P
    u1 = (x1 * z2_sq) % _P
    u2 = (x2 * z1_sq) % _P
    s1 = (y1 * z2 * z2_sq) % _P
    s2 = (y2 * z1 * z1_sq) % _P

    if u1 == u2:
        if s1 != s2:
            return (0, 1, 0)
        return _j_double(p1)

    h = (u2 - u1) % _P
    r = (s2 - s1) % _P
    h_sq = (h * h) % _P
    h_cu = (h * h_sq) % _P
    v = (u1 * h_sq) % _P

    x3 = (r * r - h_cu - 2 * v) % _P
    y3 = (r * (v - x3) - s1 * h_cu) % _P
    z3 = (h * z1 * z2) % _P
    return (x3, y3, z3)


def _to_affine(pt: JPoint) -> Point | None:
    x, y, z = pt
    if z == 0:
        return None
    z_inv = pow(z, -1, _P)
    z2 = (z_inv * z_inv) % _P
    z3 = (z2 * z_inv) % _P
    return ((x * z2) % _P, (y * z3) % _P)


def _scalar_mult(k: int, pt: Point) -> Point | None:
    k = k % _N
    if k == 0:
        return None
    acc: JPoint = (0, 1, 0)
    addend: JPoint = (pt[0], pt[1], 1)
    while k > 0:
        if k & 1:
            acc = _j_add(acc, addend)
        addend = _j_double(addend)
        k >>= 1
    return _to_affine(acc)


def is_on_curve(pt: Point) -> bool:
    x, y = pt
    if not (0 <= x < _P and 0 <= y < _P):
        return False
    return (y * y - (x * x * x + _A * x + _B)) % _P == 0


def generate_keypair(seed_bytes: bytes | None = None) -> tuple[bytes, bytes]:
    """Return (priv_key_32b, pubkey_xy_64b)."""
    if seed_bytes is not None:
        h = hashlib.sha256(seed_bytes).digest()
        d = (int.from_bytes(h, "big") % (_N - 1)) + 1
    else:
        d = secrets.randbelow(_N - 1) + 1
    pub = _scalar_mult(d, (_GX, _GY))
    if pub is None:
        raise RuntimeError("Invalid P-256 key generation")
    priv_b = d.to_bytes(32, "big")
    pub_b = pub[0].to_bytes(32, "big") + pub[1].to_bytes(32, "big")
    return priv_b, pub_b


def public_key_from_private(priv_key_32b: bytes) -> bytes:
    d = int.from_bytes(priv_key_32b, "big")
    if not (1 <= d < _N):
        raise ValueError("Private key out of range")
    pub = _scalar_mult(d, (_GX, _GY))
    if pub is None:
        raise ValueError("Point at infinity")
    return pub[0].to_bytes(32, "big") + pub[1].to_bytes(32, "big")


def _rfc6979_k(priv_int: int, digest_32b: bytes) -> int:
    """Deterministic RFC 6979 nonce for reproducible ATECC-style signing."""
    v = b"\x01" * 32
    k = b"\x00" * 32
    x_bytes = priv_int.to_bytes(32, "big")
    h1 = (int.from_bytes(digest_32b, "big") % _N).to_bytes(32, "big")

    k = hmac.new(k, v + b"\x00" + x_bytes + h1, hashlib.sha256).digest()
    v = hmac.new(k, v, hashlib.sha256).digest()
    k = hmac.new(k, v + b"\x01" + x_bytes + h1, hashlib.sha256).digest()
    v = hmac.new(k, v, hashlib.sha256).digest()

    while True:
        v = hmac.new(k, v, hashlib.sha256).digest()
        candidate = int.from_bytes(v, "big")
        if 1 <= candidate < _N:
            return candidate
        k = hmac.new(k, v + b"\x00", hashlib.sha256).digest()
        v = hmac.new(k, v, hashlib.sha256).digest()


def sign_digest(priv_key_32b: bytes, digest_32b: bytes) -> bytes:
    """Sign a 32-byte SHA-256 digest and return ATECC608C raw 64-byte r||s signature."""
    if len(priv_key_32b) != 32 or len(digest_32b) != 32:
        raise ValueError("Expected 32-byte private key and 32-byte digest")
    d = int.from_bytes(priv_key_32b, "big")
    if not (1 <= d < _N):
        raise ValueError("Invalid private key")

    z = int.from_bytes(digest_32b, "big") % _N
    k = _rfc6979_k(d, digest_32b)
    pt = _scalar_mult(k, (_GX, _GY))
    if pt is None:
        raise RuntimeError("R point at infinity")
    r = pt[0] % _N
    if r == 0:
        raise RuntimeError("r == 0")
    s = (pow(k, -1, _N) * (z + r * d)) % _N
    if s == 0:
        raise RuntimeError("s == 0")
    if s > _N // 2:
        s = _N - s  # Low-S canonical form
    return r.to_bytes(32, "big") + s.to_bytes(32, "big")


def verify_digest(pubkey_xy_64b: bytes, digest_32b: bytes, sig_rs_64b: bytes) -> bool:
    """Verify ATECC608C raw 64-byte r||s ECDSA P-256 signature over 32-byte SHA-256 digest."""
    if len(pubkey_xy_64b) != 64 or len(digest_32b) != 32 or len(sig_rs_64b) != 64:
        return False

    qx = int.from_bytes(pubkey_xy_64b[:32], "big")
    qy = int.from_bytes(pubkey_xy_64b[32:], "big")
    if not is_on_curve((qx, qy)):
        return False

    r = int.from_bytes(sig_rs_64b[:32], "big")
    s = int.from_bytes(sig_rs_64b[32:], "big")
    if not (1 <= r < _N and 1 <= s < _N):
        return False

    z = int.from_bytes(digest_32b, "big") % _N
    w = pow(s, -1, _N)
    u1 = (z * w) % _N
    u2 = (r * w) % _N

    p1 = _scalar_mult(u1, (_GX, _GY))
    p2 = _scalar_mult(u2, (qx, qy))
    if p1 is None and p2 is None:
        return False
    if p1 is None:
        res = p2
    elif p2 is None:
        res = p1
    else:
        res = _to_affine(_j_add((p1[0], p1[1], 1), (p2[0], p2[1], 1)))

    if res is None:
        return False
    return (res[0] % _N) == r


def pubkey_to_spki_pem(pubkey_xy_64b: bytes) -> str:
    """Encode 64-byte X||Y uncompressed P-256 key as SubjectPublicKeyInfo PEM (OpenSSL compatible)."""
    import base64

    if len(pubkey_xy_64b) != 64:
        raise ValueError("Expected 64-byte X||Y public key")
    # ASN.1 header for EC P-256 SPKI (26 bytes) + 0x04 + X(32) + Y(32)
    spki_prefix = bytes.fromhex("3059301306072a8648ce3d020106082a8648ce3d03010703420004")
    der = spki_prefix + pubkey_xy_64b
    b64 = base64.encodebytes(der).decode("ascii").strip()
    return f"-----BEGIN PUBLIC KEY-----\n{b64}\n-----END PUBLIC KEY-----\n"


def sig_rs_to_der(sig_rs_64b: bytes) -> bytes:
    """Encode raw 64-byte r||s signature into ASN.1 DER SEQUENCE { INTEGER r, INTEGER s }."""
    if len(sig_rs_64b) != 64:
        raise ValueError("Expected 64-byte signature")

    def _enc_int(raw32: bytes) -> bytes:
        stripped = raw32.lstrip(b"\x00") or b"\x00"
        if stripped[0] & 0x80:
            stripped = b"\x00" + stripped
        return bytes([0x02, len(stripped)]) + stripped

    body = _enc_int(sig_rs_64b[:32]) + _enc_int(sig_rs_64b[32:])
    return bytes([0x30, len(body)]) + body
