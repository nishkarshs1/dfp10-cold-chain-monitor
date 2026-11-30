# -*- coding: utf-8 -*-
"""
generate_cad_models.py
Parametric 3D CAD Assembly & Mesh Generator for DFP-10 (Finalized Hardware).

Generates:
  1. Watertight STL & OBJ+MTL dummy CAD prototypes in `project-showcase/cad-models/`:
     - DFP10_Complete_Assembly.obj / .mtl / .stl
     - Subsystem1_Sensor_Pod.obj / .stl
     - Subsystem2_Docking_Cradle.obj / .stl
     - Subsystem3_InCab_Gateway.obj / .stl
     - Sensor_Pod_PCB_RevG.obj / .stl
  2. `project-showcase/cad-models/cad_parts_manifest.json`
  3. `project-showcase/js/cad_parts_data.js` (zero-CORS embedded Float32 base64 meshes
     + full engineering metadata for the interactive WebGL2 3D CAD Explorer).

Strictly aligned to the finalized DFP-10 hardware BOM (zero removed parts).
"""

from __future__ import annotations

import base64
import json
import math
from pathlib import Path
import struct
from typing import Any

import numpy as np

BASE_DIR = Path(__file__).resolve().parent
CAD_DIR = BASE_DIR / "cad-models"
JS_DIR = BASE_DIR / "js"
CAD_DIR.mkdir(parents=True, exist_ok=True)
JS_DIR.mkdir(parents=True, exist_ok=True)


# ---------------------------------------------------------------------------
# Low-level watertight triangle mesh builders (returns Nx3x3 float32 triangles)
# ---------------------------------------------------------------------------

def _tri_list_to_array(tris: list[tuple[tuple[float, float, float], ...]]) -> np.ndarray:
    if not tris:
        return np.zeros((0, 3, 3), dtype=np.float32)
    return np.asarray(tris, dtype=np.float32)


def _quad(tris: list, p0, p1, p2, p3) -> None:
    """Append CCW quad (p0->p1->p2->p3) as two triangles."""
    tris.append((p0, p1, p2))
    tris.append((p0, p2, p3))


def make_box(cx: float, cy: float, cz: float, sx: float, sy: float, sz: float) -> np.ndarray:
    hx, hy, hz = sx * 0.5, sy * 0.5, sz * 0.5
    x0, x1 = cx - hx, cx + hx
    y0, y1 = cy - hy, cy + hy
    z0, z1 = cz - hz, cz + hz
    tris: list = []
    _quad(tris, (x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1))  # +Z
    _quad(tris, (x1, y0, z0), (x0, y0, z0), (x0, y1, z0), (x1, y1, z0))  # -Z
    _quad(tris, (x1, y0, z1), (x1, y0, z0), (x1, y1, z0), (x1, y1, z1))  # +X
    _quad(tris, (x0, y0, z0), (x0, y0, z1), (x0, y1, z1), (x0, y1, z0))  # -X
    _quad(tris, (x0, y1, z1), (x1, y1, z1), (x1, y1, z0), (x0, y1, z0))  # +Y
    _quad(tris, (x0, y0, z0), (x1, y0, z0), (x1, y0, z1), (x0, y0, z1))  # -Y
    return _tri_list_to_array(tris)


def make_chamfered_box(
    cx: float, cy: float, cz: float, sx: float, sy: float, sz: float, bevel: float = 1.2
) -> np.ndarray:
    """Watertight chamfered octagonal prism extruded along Z with front/back Z bevels."""
    b = min(bevel, sx * 0.22, sy * 0.22, sz * 0.32)
    hx, hy, hz = sx * 0.5, sy * 0.5, sz * 0.5
    ix, iy = hx - b, hy - b
    outer = [
        (cx - ix, cy - hy),
        (cx + ix, cy - hy),
        (cx + hx, cy - iy),
        (cx + hx, cy + iy),
        (cx + ix, cy + hy),
        (cx - ix, cy + hy),
        (cx - hx, cy + iy),
        (cx - hx, cy - iy),
    ]
    ix2, iy2 = max(0.2, ix - b * 0.35), max(0.2, iy - b * 0.35)
    hx2, hy2 = max(0.2, hx - b * 0.65), max(0.2, hy - b * 0.65)
    cap = [
        (cx - ix2, cy - hy2),
        (cx + ix2, cy - hy2),
        (cx + hx2, cy - iy2),
        (cx + hx2, cy + iy2),
        (cx + ix2, cy + hy2),
        (cx - ix2, cy + hy2),
        (cx - hx2, cy + iy2),
        (cx - hx2, cy - iy2),
    ]

    z_f = cz + hz
    z_fb = cz + hz - b * 0.65
    z_bb = cz - hz + b * 0.65
    z_b = cz - hz
    tris: list = []
    n = len(outer)

    cf = (cx, cy, z_f)
    cb = (cx, cy, z_b)
    for i in range(n):
        j = (i + 1) % n
        p0 = (cap[i][0], cap[i][1], z_f)
        p1 = (cap[j][0], cap[j][1], z_f)
        tris.append((cf, p0, p1))
        q0 = (outer[i][0], outer[i][1], z_fb)
        q1 = (outer[j][0], outer[j][1], z_fb)
        _quad(tris, q0, q1, p1, p0)
        r0 = (outer[i][0], outer[i][1], z_bb)
        r1 = (outer[j][0], outer[j][1], z_bb)
        _quad(tris, r0, r1, q1, q0)
        s0 = (cap[i][0], cap[i][1], z_b)
        s1 = (cap[j][0], cap[j][1], z_b)
        _quad(tris, s0, s1, r1, r0)
        tris.append((cb, s1, s0))

    return _tri_list_to_array(tris)


def make_hollow_tray(
    cx: float, cy: float, z0: float, z1: float, sx: float, sy: float, wall: float = 2.6, floor_thick: float = 2.6, floor_at_z0: bool = True
) -> np.ndarray:
    """Watertight hollow rectangular enclosure tray (floor + 4 side walls)."""
    parts = []
    height = abs(z1 - z0)
    z_mid = 0.5 * (z0 + z1)
    if floor_at_z0:
        fz = z0 + floor_thick * 0.5
        wall_z0 = z0 + floor_thick
        wall_h = max(0.5, z1 - wall_z0)
        wall_zc = 0.5 * (wall_z0 + z1)
    else:
        fz = z1 - floor_thick * 0.5
        wall_z1 = z1 - floor_thick
        wall_h = max(0.5, wall_z1 - z0)
        wall_zc = 0.5 * (z0 + wall_z1)

    parts.append(make_chamfered_box(cx, cy, fz, sx, sy, floor_thick, bevel=1.2))
    # 4 perimeter walls
    parts.append(make_box(cx, cy + sy * 0.5 - wall * 0.5, wall_zc, sx, wall, wall_h))
    parts.append(make_box(cx, cy - sy * 0.5 + wall * 0.5, wall_zc, sx, wall, wall_h))
    inner_h = max(1.0, sy - 2 * wall)
    parts.append(make_box(cx - sx * 0.5 + wall * 0.5, cy, wall_zc, wall, inner_h, wall_h))
    parts.append(make_box(cx + sx * 0.5 - wall * 0.5, cy, wall_zc, wall, inner_h, wall_h))
    return combine_meshes(*parts)


def make_frustum(
    p0: tuple[float, float, float],
    p1: tuple[float, float, float],
    r0: float,
    r1: float,
    segs: int = 24,
) -> np.ndarray:
    a = np.asarray(p0, dtype=np.float64)
    b = np.asarray(p1, dtype=np.float64)
    axis = b - a
    length = float(np.linalg.norm(axis))
    if length < 1e-6:
        return np.zeros((0, 3, 3), dtype=np.float32)
    z_dir = axis / length
    ref = np.array([0.0, 1.0, 0.0]) if abs(z_dir[1]) < 0.9 else np.array([1.0, 0.0, 0.0])
    x_dir = np.cross(ref, z_dir)
    x_dir /= np.linalg.norm(x_dir)
    y_dir = np.cross(z_dir, x_dir)

    ring0 = []
    ring1 = []
    for i in range(segs):
        ang = 2.0 * math.pi * i / segs
        ca, sa = math.cos(ang), math.sin(ang)
        u = ca * x_dir + sa * y_dir
        ring0.append(tuple((a + r0 * u).tolist()))
        ring1.append(tuple((b + r1 * u).tolist()))

    pa = tuple(a.tolist())
    pb = tuple(b.tolist())
    tris: list = []
    for i in range(segs):
        j = (i + 1) % segs
        if r0 > 1e-5:
            tris.append((pa, ring0[j], ring0[i]))
        if r1 > 1e-5:
            tris.append((pb, ring1[i], ring1[j]))
        if r0 > 1e-5 and r1 > 1e-5:
            _quad(tris, ring0[i], ring0[j], ring1[j], ring1[i])
        elif r0 > 1e-5:
            tris.append((ring0[i], ring0[j], pb))
        elif r1 > 1e-5:
            tris.append((pa, ring1[j], ring1[i]))
    return _tri_list_to_array(tris)


def make_cylinder(
    p0: tuple[float, float, float],
    p1: tuple[float, float, float],
    r: float,
    segs: int = 24,
) -> np.ndarray:
    return make_frustum(p0, p1, r, r, segs=segs)


def make_annular_ring(
    p0: tuple[float, float, float],
    p1: tuple[float, float, float],
    r_inner: float,
    r_outer: float,
    segs: int = 24,
) -> np.ndarray:
    """Watertight hollow cylinder / eyelet ring between p0 and p1."""
    a = np.asarray(p0, dtype=np.float64)
    b = np.asarray(p1, dtype=np.float64)
    axis = b - a
    length = float(np.linalg.norm(axis))
    if length < 1e-6:
        return np.zeros((0, 3, 3), dtype=np.float32)
    z_dir = axis / length
    ref = np.array([0.0, 1.0, 0.0]) if abs(z_dir[1]) < 0.9 else np.array([1.0, 0.0, 0.0])
    x_dir = np.cross(ref, z_dir)
    x_dir /= np.linalg.norm(x_dir)
    y_dir = np.cross(z_dir, x_dir)

    o0, o1, i0, i1 = [], [], [], []
    for k in range(segs):
        ang = 2.0 * math.pi * k / segs
        u = math.cos(ang) * x_dir + math.sin(ang) * y_dir
        o0.append(tuple((a + r_outer * u).tolist()))
        o1.append(tuple((b + r_outer * u).tolist()))
        i0.append(tuple((a + r_inner * u).tolist()))
        i1.append(tuple((b + r_inner * u).tolist()))

    tris: list = []
    for k in range(segs):
        n = (k + 1) % segs
        _quad(tris, o0[k], o0[n], o1[n], o1[k])
        _quad(tris, i0[n], i0[k], i1[k], i1[n])
        _quad(tris, i0[k], i0[n], o0[n], o0[k])
        _quad(tris, o1[k], o1[n], i1[n], i1[k])
    return _tri_list_to_array(tris)


def make_tube_curve(points: list[tuple[float, float, float]], r: float, segs: int = 10) -> np.ndarray:
    """Swept watertight tube along polyline points."""
    pts = [np.asarray(p, dtype=np.float64) for p in points]
    if len(pts) < 2:
        return np.zeros((0, 3, 3), dtype=np.float32)

    rings: list[list[tuple[float, float, float]]] = []
    prev_n = None
    for idx, p in enumerate(pts):
        if idx == 0:
            t = pts[1] - pts[0]
        elif idx == len(pts) - 1:
            t = pts[-1] - pts[-2]
        else:
            t = pts[idx + 1] - pts[idx - 1]
        t_norm = np.linalg.norm(t)
        t = t / t_norm if t_norm > 1e-6 else np.array([1.0, 0.0, 0.0])

        if prev_n is None:
            ref = np.array([0.0, 1.0, 0.0]) if abs(t[1]) < 0.9 else np.array([1.0, 0.0, 0.0])
            n_vec = np.cross(ref, t)
            n_vec /= np.linalg.norm(n_vec)
        else:
            n_vec = prev_n - np.dot(prev_n, t) * t
            nn = np.linalg.norm(n_vec)
            if nn < 1e-6:
                ref = np.array([0.0, 1.0, 0.0]) if abs(t[1]) < 0.9 else np.array([1.0, 0.0, 0.0])
                n_vec = np.cross(ref, t)
                nn = np.linalg.norm(n_vec)
            n_vec /= nn
        prev_n = n_vec
        b_vec = np.cross(t, n_vec)

        ring = []
        for s in range(segs):
            ang = 2.0 * math.pi * s / segs
            v = p + r * (math.cos(ang) * n_vec + math.sin(ang) * b_vec)
            ring.append(tuple(v.tolist()))
        rings.append(ring)

    tris: list = []
    p_start = tuple(pts[0].tolist())
    p_end = tuple(pts[-1].tolist())
    for s in range(segs):
        ns = (s + 1) % segs
        tris.append((p_start, rings[0][ns], rings[0][s]))
        tris.append((p_end, rings[-1][s], rings[-1][ns]))
    for idx in range(len(rings) - 1):
        r0, r1 = rings[idx], rings[idx + 1]
        for s in range(segs):
            ns = (s + 1) % segs
            _quad(tris, r0[s], r0[ns], r1[ns], r1[s])
    return _tri_list_to_array(tris)


def make_wedge_x(
    x0: float, x1: float, y0: float, y1: float, z0: float, z1: float, slope_dir: int = 1
) -> np.ndarray:
    """Right-triangular prism chamfered along X (for lead-in rail chamfers)."""
    tris: list = []
    if slope_dir > 0:
        _quad(tris, (x0, y0, z0), (x1, y0, z0), (x1, y0, z1), (x0, y0, z1))
        _quad(tris, (x0, y0, z1), (x0, y1, z1), (x0, y1, z0), (x0, y0, z0))
        _quad(tris, (x1, y0, z1), (x1, y0, z0), (x0, y1, z0), (x0, y1, z1))
        tris.append(((x0, y0, z1), (x1, y0, z1), (x0, y1, z1)))
        tris.append(((x0, y0, z0), (x0, y1, z0), (x1, y0, z0)))
    else:
        _quad(tris, (x0, y0, z0), (x1, y0, z0), (x1, y0, z1), (x0, y0, z1))
        _quad(tris, (x1, y0, z0), (x1, y1, z0), (x1, y1, z1), (x1, y0, z1))
        _quad(tris, (x0, y0, z0), (x0, y0, z1), (x1, y1, z1), (x1, y1, z0))
        tris.append(((x0, y0, z1), (x1, y0, z1), (x1, y1, z1)))
        tris.append(((x0, y0, z0), (x1, y1, z0), (x1, y0, z0)))
    return _tri_list_to_array(tris)


def combine_meshes(*meshes: np.ndarray) -> np.ndarray:
    valid = [m for m in meshes if m is not None and len(m) > 0]
    if not valid:
        return np.zeros((0, 3, 3), dtype=np.float32)
    return np.concatenate(valid, axis=0)


def compute_normals(tris: np.ndarray) -> np.ndarray:
    """Compute per-triangle flat normals expanded per vertex (Nx3x3)."""
    if len(tris) == 0:
        return np.zeros((0, 3, 3), dtype=np.float32)
    v0 = tris[:, 0, :]
    v1 = tris[:, 1, :]
    v2 = tris[:, 2, :]
    n = np.cross(v1 - v0, v2 - v0)
    lens = np.linalg.norm(n, axis=1, keepdims=True)
    lens = np.where(lens < 1e-8, 1.0, lens)
    n = (n / lens).astype(np.float32)
    return np.repeat(n[:, None, :], 3, axis=1)


# ---------------------------------------------------------------------------
# Parametric Assembly Construction (Real-World Coordinates in mm)
# ---------------------------------------------------------------------------

POD_X = -95.0
POD_Y = 0.0
GW_X = 95.0
GW_Y = -4.0


def build_all_parts() -> list[dict[str, Any]]:
    parts: list[dict[str, Any]] = []

    def add_part(
        *,
        part_id: str,
        name: str,
        subsystem: str,
        subsystem_num: int,
        category: str,
        dimensions_mm: str,
        material: str,
        interface: str,
        working_role: str,
        failure_prevented: str,
        color_hex: str,
        opacity: float,
        metallic: float,
        roughness: float,
        explode_vec: list[float],
        callout_anchor: list[float],
        mesh: np.ndarray,
        dynamic_role: str = "static",
        pivot: list[float] | None = None,
        emissive_hex: str = "#000000",
    ) -> None:
        parts.append(
            {
                "id": part_id,
                "name": name,
                "subsystem": subsystem,
                "subsystem_num": subsystem_num,
                "category": category,
                "dimensions_mm": dimensions_mm,
                "material": material,
                "interface": interface,
                "working_role": working_role,
                "failure_prevented": failure_prevented,
                "color_hex": color_hex,
                "emissive_hex": emissive_hex,
                "opacity": opacity,
                "metallic": metallic,
                "roughness": roughness,
                "explode_vec": explode_vec,
                "callout_anchor": callout_anchor,
                "dynamic_role": dynamic_role,
                "pivot": pivot,
                "mesh": mesh,
            }
        )

    # =========================================================================
    # SUBSYSTEM 1: DETACHABLE SENSOR POD (ESP32-S3-WROOM-1-N8, IP66)
    # =========================================================================

    # 1. Solid Sealed IP66 Front Lid (hollow front cover: Z=[+11.5..+20.0])
    lid_cover = make_hollow_tray(POD_X, POD_Y, 11.5, 20.0, 102.0, 66.0, wall=2.8, floor_thick=2.6, floor_at_z0=False)
    # Raised perimeter IP66 silicone gasket seal ring
    seal_top = make_box(POD_X, POD_Y + 30.8, 11.2, 97.0, 2.0, 1.0)
    seal_bot = make_box(POD_X, POD_Y - 30.8, 11.2, 97.0, 2.0, 1.0)
    seal_lft = make_box(POD_X - 48.5, POD_Y, 11.2, 2.0, 59.6, 1.0)
    seal_rgt = make_box(POD_X + 48.5, POD_Y, 11.2, 2.0, 59.6, 1.0)
    screws = []
    for sx in (-45.5, 45.5):
        for sy in (-27.5, 27.5):
            screws.append(make_cylinder((POD_X + sx, POD_Y + sy, 18.2), (POD_X + sx, POD_Y + sy, 20.4), 1.9, 14))
    # Embossed solid sealed front name rib (zero e-paper / zero NFC cutout!)
    front_badge = make_chamfered_box(POD_X - 18.0, POD_Y - 4.0, 20.2, 42.0, 14.0, 0.9, bevel=0.4)
    add_part(
        part_id="POD-LID",
        name="Solid Sealed IP66 Front Lid",
        subsystem="Subsystem 1 · Detachable Sensor Pod",
        subsystem_num=1,
        category="Enclosure",
        dimensions_mm="102.0 × 66.0 × 8.5 mm (Solid Face, No Display)",
        material="Polycarbonate (PC) + Silicone IP66 O-Ring",
        interface="4× M3 Captive Stainless Screws + Perimeter Gasket",
        working_role="Hermetically seals the front of the Pod against washdown, condensation, and ice ingress. Completely solid (no display or NFC cutout) with strictly 4 sealed apertures for the optical light pipes.",
        failure_prevented="Eliminates fragile e-ink screen impact breakage, bezel moisture leaks, and NFC coil damage.",
        color_hex="#1e293b",
        opacity=1.0,
        metallic=0.12,
        roughness=0.42,
        explode_vec=[0.0, 0.0, 58.0],
        callout_anchor=[POD_X - 24.0, POD_Y + 14.0, 20.5],
        mesh=combine_meshes(lid_cover, seal_top, seal_bot, seal_lft, seal_rgt, front_badge, *screws),
        dynamic_role="pod_shell",
    )

    # 2–5. 4 Individual Status LEDs + Clear Light Pipes (D1 FAST, D2 PRODUCT, D3 CHECK, D4 POWER)
    pipe_defs = [
        ("POD-LED-D1", "D1 FAST Light Pipe (Red)", POD_X + 14.0, "#ef4444", "#b91c1c", "Indicates FAST mode (high-frequency excursion sampling triggered locally or remotely)."),
        ("POD-LED-D2", "D2 PRODUCT Light Pipe (Green)", POD_X + 22.5, "#22c55e", "#15803d", "Indicates PRODUCT mode (normal compliant cold-chain monitoring interval)."),
        ("POD-LED-D3", "D3 CHECK Light Pipe (Amber)", POD_X + 31.0, "#f59e0b", "#b45309", "Indicates CHECK mode (inspection, BLE diagnostic, or threshold warning alert)."),
        ("POD-LED-D4", "D4 POWER Light Pipe (Blue)", POD_X + 39.5, "#38bdf8", "#0284c7", "Indicates power state: steady blue on +5 V Cradle dock rail, pulse blue on ER14505 battery."),
    ]
    for pid, pname, px, col_h, em_h, role_txt in pipe_defs:
        rod = make_cylinder((px, POD_Y + 20.5, 5.2), (px, POD_Y + 20.5, 20.4), 1.9, 16)
        collar = make_cylinder((px, POD_Y + 20.5, 19.8), (px, POD_Y + 20.5, 20.7), 2.5, 16)
        smd_led = make_box(px, POD_Y + 20.5, 5.4, 3.2, 2.0, 1.0)
        add_part(
            part_id=pid,
            name=pname,
            subsystem="Subsystem 1 · Detachable Sensor Pod",
            subsystem_num=1,
            category="Visual Indicator",
            dimensions_mm="Ø3.8 × 15.2 mm Clear Acrylic Light Pipe + SMD LED",
            material="Optical Polycarbonate Light Pipe + High-Bright SMD LED",
            interface="ESP32-S3 GPIO Indicator",
            working_role=role_txt,
            failure_prevented="Provides clear dock-side diagnostic status through a hermetically sealed front lid.",
            color_hex=col_h,
            emissive_hex=em_h,
            opacity=0.95,
            metallic=0.05,
            roughness=0.18,
            explode_vec=[0.0, 0.0, 40.0],
            callout_anchor=[px, POD_Y + 20.5, 20.8],
            mesh=combine_meshes(rod, collar, smd_led),
            dynamic_role="pod_leds",
        )

    # 6. Rear Polycarbonate Shell with Side Keyed Rail Flanges & Bottom Apertures
    rear_back = make_box(POD_X, POD_Y, -9.2, 98.0, 62.0, 2.2)
    wall_top = make_box(POD_X, POD_Y + 31.2, 1.0, 102.0, 3.6, 20.4)
    wall_bot_l = make_box(POD_X - 24.5, POD_Y - 31.2, 1.0, 53.0, 3.6, 20.4)
    wall_bot_m = make_box(POD_X + 19.5, POD_Y - 31.2, 1.0, 5.0, 3.6, 20.4)
    wall_bot_r = make_box(POD_X + 43.0, POD_Y - 31.2, 1.0, 16.0, 3.6, 20.4)
    eptfe_ring = make_annular_ring(
        (POD_X + 29.0, POD_Y - 33.2, 2.0),
        (POD_X + 29.0, POD_Y - 29.4, 2.0),
        4.2,
        6.8,
        20,
    )
    ir_baffle = make_annular_ring(
        (POD_X + 9.0, POD_Y - 33.4, 2.0),
        (POD_X + 9.0, POD_Y - 29.2, 2.0),
        4.5,
        6.8,
        20,
    )
    wall_lft_a = make_box(POD_X - 49.2, POD_Y + 14.0, 1.0, 3.6, 32.0, 20.4)
    wall_lft_b = make_box(POD_X - 49.2, POD_Y - 14.0, 1.0, 3.6, 32.0, 20.4)
    wall_lft_det = make_box(POD_X - 48.3, POD_Y, 1.0, 1.8, 8.0, 20.4)
    wall_rgt_a = make_box(POD_X + 49.2, POD_Y + 14.0, 1.0, 3.6, 32.0, 20.4)
    wall_rgt_b = make_box(POD_X + 49.2, POD_Y - 14.0, 1.0, 3.6, 32.0, 20.4)
    wall_rgt_det = make_box(POD_X + 48.3, POD_Y, 1.0, 1.8, 8.0, 20.4)
    # Side sliding keyed rail tongues (Z: -4.0..+4.0) engaging Cradle C-channels
    rail_rib_l = make_box(POD_X - 52.2, POD_Y, 0.0, 2.6, 54.0, 7.5)
    rail_rib_r = make_box(POD_X + 52.2, POD_Y, 0.0, 2.6, 54.0, 7.5)
    add_part(
        part_id="POD-SHELL",
        name="Rear Polycarbonate Shell & Bottom Sensor Ports",
        subsystem="Subsystem 1 · Detachable Sensor Pod",
        subsystem_num=1,
        category="Enclosure",
        dimensions_mm="102.0 × 66.0 × 21.5 mm (IP66 + 0.2 µm ePTFE Vent)",
        material="High-Impact Polycarbonate + Hydrophobic ePTFE Membrane",
        interface="Side Keyed Sliding Rails + Passive Detent Notches + Bottom Ports",
        working_role="Houses the PCB and ER14505 batteries, engages the Cradle's passive rail detents, exposes a waterproof ePTFE gas/air membrane to SHT31/SGP40, and provides an unobstructed downward 35° IR aperture for MLX90614.",
        failure_prevented="Prevents liquid/condensate ingress into electronics while letting VOC gas and IR radiation reach bottom-ported sensors cleanly.",
        color_hex="#334155",
        opacity=1.0,
        metallic=0.12,
        roughness=0.5,
        explode_vec=[0.0, 0.0, -28.0],
        callout_anchor=[POD_X - 52.0, POD_Y - 14.0, 0.0],
        mesh=combine_meshes(
            rear_back,
            wall_top,
            wall_bot_l,
            wall_bot_m,
            wall_bot_r,
            eptfe_ring,
            ir_baffle,
            wall_lft_a,
            wall_lft_b,
            wall_lft_det,
            wall_rgt_a,
            wall_rgt_b,
            wall_rgt_det,
            rail_rib_l,
            rail_rib_r,
        ),
        dynamic_role="pod_shell",
    )

    # 7. Rear 4-Pin Gold Pogo Contact Pads (2.54 mm pitch: +5V, GND, UART_TX, UART_RX)
    pad_meshes = [make_box(POD_X, POD_Y - 8.0, -10.3, 14.0, 5.2, 0.7)]
    for i in range(4):
        px = POD_X + (i - 1.5) * 2.54
        pad_meshes.append(make_cylinder((px, POD_Y - 8.0, -10.8), (px, POD_Y - 8.0, -10.1), 0.95, 16))
    add_part(
        part_id="POD-POGO-PADS",
        name="Rear 4-Pin Gold Pogo Contact Pads",
        subsystem="Subsystem 1 · Detachable Sensor Pod",
        subsystem_num=1,
        category="Electrical Interface",
        dimensions_mm="4-Pin @ 2.54 mm Pitch (ENIG Gold Contact Pads)",
        material="ENIG Gold-Plated Copper Pads on Rear Sub-PCB",
        interface="Pin 1: +5V | Pin 2: GND | Pin 3: UART_TX | Pin 4: UART_RX",
        working_role="Flush rear contact array mating with the Cradle's spring pogo pins for +5 V dock power, wired UART telemetry, and instant dock/undock presence detection.",
        failure_prevented="Eliminates exposed USB connectors that corrode or freeze in condensing sub-zero reefer environments.",
        color_hex="#facc15",
        metallic=0.9,
        roughness=0.2,
        opacity=1.0,
        explode_vec=[0.0, 0.0, -34.0],
        callout_anchor=[POD_X, POD_Y - 8.0, -11.0],
        mesh=combine_meshes(*pad_meshes),
        dynamic_role="pod_core",
    )

    # 8. Custom Rev G 2-Layer PCB (85 x 50 x 1.6 mm) with 1.5 mm Milled Thermal Isolation Slot
    pcb_left = make_box(POD_X - 10.5, POD_Y, 4.2, 64.0, 50.0, 1.6)
    pcb_top_r = make_box(POD_X + 32.0, POD_Y + 10.75, 4.2, 21.0, 28.5, 1.6)
    pcb_far_r = make_box(POD_X + 40.5, POD_Y - 14.25, 4.2, 4.0, 21.5, 1.6)
    pcb_island = make_box(POD_X + 30.0, POD_Y - 13.0, 4.2, 14.0, 16.0, 1.6)
    pcb_neck = make_box(POD_X + 30.0, POD_Y - 23.0, 4.2, 4.5, 4.0, 1.6)
    standoffs = []
    for sx in (-38.5, 38.5):
        for sy in (-21.0, 21.0):
            standoffs.append(make_annular_ring((POD_X + sx, POD_Y + sy, 3.3), (POD_X + sx, POD_Y + sy, 5.1), 1.25, 2.3, 14))
    add_part(
        part_id="POD-PCB",
        name="Custom Rev G PCB + 1.5 mm Thermal Slot",
        subsystem="Subsystem 1 · Detachable Sensor Pod",
        subsystem_num=1,
        category="Electronics / PCB",
        dimensions_mm="85.0 × 50.0 × 1.6 mm FR4 (1.5 mm Milled Air Gap)",
        material="2-Layer FR4 Solder-Mask Green + ENIG Gold Finish",
        interface="I2C Bus + SPI Bus + UART + Power Routing",
        working_role="Carries all Pod sensing, compute, crypto, and memory ICs. Features a precision 1.5 mm routed air-gap slot severing thermal conduction between the 350 °C SGP40 hotplate island and SHT31 ambient sensor.",
        failure_prevented="Prevents +1.2 °C SGP40 hotplate thermal bleed into SHT31 ambient temperature measurements (< 0.05 W/m·K effective conductivity across slot).",
        color_hex="#0f766e",
        opacity=1.0,
        metallic=0.25,
        roughness=0.45,
        explode_vec=[0.0, 0.0, 12.0],
        callout_anchor=[POD_X + 22.0, POD_Y - 4.0, 5.2],
        mesh=combine_meshes(pcb_left, pcb_top_r, pcb_far_r, pcb_island, pcb_neck, *standoffs),
        dynamic_role="pod_core",
    )

    # 9. ESP32-S3-WROOM-1-N8 MCU
    mcu_base = make_box(POD_X - 8.0, POD_Y + 10.5, 5.4, 18.0, 25.5, 0.8)
    mcu_can = make_chamfered_box(POD_X - 8.0, POD_Y + 7.5, 7.0, 16.5, 17.5, 2.8, bevel=0.35)
    mcu_ant = make_box(POD_X - 8.0, POD_Y + 19.5, 5.9, 15.0, 5.5, 0.35)
    add_part(
        part_id="POD-MCU",
        name="ESP32-S3-WROOM-1-N8 Host MCU",
        subsystem="Subsystem 1 · Detachable Sensor Pod",
        subsystem_num=1,
        category="Compute & Wireless",
        dimensions_mm="18.0 × 25.5 × 3.2 mm (16 MB Flash + 8 MB PSRAM)",
        material="RF Shielded Module + PCB Trace Antenna",
        interface="Native Wi-Fi / BLE / ESP-NOW + I2C + SPI + UART",
        working_role="Runs the cold-chain sampling scheduler, Sensirion VOC Gas Index compensation, adaptive FAST/PRODUCT/CHECK mode state machine, ATECC608C signing, W25Q128 ring-buffer logging, and dual UART/BLE transport.",
        failure_prevented="Handles deep-sleep power optimization and seamless untethered BLE/ESP-NOW fallback whenever the Pod is lifted out of its docking cradle.",
        color_hex="#94a3b8",
        opacity=1.0,
        metallic=0.82,
        roughness=0.25,
        explode_vec=[0.0, 0.0, 24.0],
        callout_anchor=[POD_X - 8.0, POD_Y + 10.5, 8.6],
        mesh=combine_meshes(mcu_base, mcu_can, mcu_ant),
        dynamic_role="pod_core",
    )

    # 10. SHT31 Ambient Temp & RH Sensor
    sht_pkg = make_box(POD_X + 16.5, POD_Y - 14.0, 2.8, 3.8, 3.8, 1.3)
    sht_cap = make_cylinder((POD_X + 16.5, POD_Y - 14.0, 1.4), (POD_X + 16.5, POD_Y - 14.0, 2.2), 1.5, 14)
    add_part(
        part_id="POD-SHT31",
        name="SHT31 Ambient Temp & Humidity Sensor",
        subsystem="Subsystem 1 · Detachable Sensor Pod",
        subsystem_num=1,
        category="Environmental Sensor",
        dimensions_mm="2.5 × 2.5 mm DFN (Bottom-Ported, I2C 0x44)",
        material="Sensirion CMOSens + PTFE Filter Cap",
        interface="I2C Bus (0x44) · -40..+125 °C, ±0.2 °C, ±2% RH",
        working_role="Measures ambient cargo air temperature and relative humidity through the bottom ePTFE membrane, feeding live T/RH compensation into the SGP40 VOC Gas Index algorithm.",
        failure_prevented="Detects evaporator freeze-outs or cooling shutdowns while remaining shielded from SGP40 self-heating by the 1.5 mm PCB slot.",
        color_hex="#38bdf8",
        opacity=1.0,
        metallic=0.35,
        roughness=0.35,
        explode_vec=[0.0, -8.0, 14.0],
        callout_anchor=[POD_X + 16.5, POD_Y - 14.0, 2.0],
        mesh=combine_meshes(sht_pkg, sht_cap),
        dynamic_role="pod_core",
    )

    # 11. SGP40 MOx VOC Gas Sensor
    sgp_pkg = make_box(POD_X + 30.0, POD_Y - 13.0, 2.8, 4.4, 4.4, 1.4)
    sgp_window = make_box(POD_X + 30.0, POD_Y - 13.0, 1.9, 2.4, 2.4, 0.5)
    add_part(
        part_id="POD-SGP40",
        name="SGP40 MOx VOC Gas Sensor",
        subsystem="Subsystem 1 · Detachable Sensor Pod",
        subsystem_num=1,
        category="Spoilage / Leak Sensor",
        dimensions_mm="2.44 × 2.44 mm DFN (Thermally Isolated Island)",
        material="Sensirion MOx Micro-Hotplate + Gas Permeable Cavity",
        interface="I2C Bus (0x59) · Sensirion VOC Gas Index (1–500)",
        working_role="Detects ethylene ripening, bacterial amine rot, and refrigerant leaks using pulsed micro-hotplate MOx sensing compensated in real time with live SHT31 temperature and humidity.",
        failure_prevented="Catches biological spoilage and chemical refrigerant leaks days before visible cargo damage, and detects flatlined thermos-flask submersion.",
        color_hex="#fb923c",
        opacity=1.0,
        metallic=0.3,
        roughness=0.35,
        explode_vec=[0.0, -8.0, 14.0],
        callout_anchor=[POD_X + 30.0, POD_Y - 13.0, 2.0],
        mesh=combine_meshes(sgp_pkg, sgp_window),
        dynamic_role="pod_core",
    )

    # 12. MLX90614ESF Downward-Facing 35-deg FOV IR Pyrometer
    mlx_flange = make_cylinder((POD_X + 9.0, POD_Y - 19.5, 2.8), (POD_X + 9.0, POD_Y - 21.5, 2.8), 4.6, 20)
    mlx_can = make_cylinder((POD_X + 9.0, POD_Y - 21.5, 2.8), (POD_X + 9.0, POD_Y - 26.5, 2.8), 4.1, 20)
    mlx_lens = make_cylinder((POD_X + 9.0, POD_Y - 26.5, 2.8), (POD_X + 9.0, POD_Y - 27.6, 2.8), 2.5, 18)
    add_part(
        part_id="POD-MLX90614",
        name="MLX90614ESF Downward 35° IR Sensor",
        subsystem="Subsystem 1 · Detachable Sensor Pod",
        subsystem_num=1,
        category="Anti-Fraud IR Pyrometer",
        dimensions_mm="TO-39 Metal Can (Ø9.2 mm, 35° FOV Downward)",
        material="Melexis Nickel TO-39 Can + Silicon IR Window",
        interface="I2C / SMBus (0x5A) · Cargo Packaging Surface Temp",
        working_role="Looks straight downward (-Y) out of the bottom Pod aperture at a narrow 35° FOV onto top cargo/pallet surfaces to verify true cargo thermal inertia alongside air temperature.",
        failure_prevented="Defeats ice-thermos cheating (detects ΔT = |T_air − T_surface| anomaly immediately) and suppresses transient door-open air-spike false alarms.",
        color_hex="#cbd5e1",
        opacity=1.0,
        metallic=0.92,
        roughness=0.18,
        explode_vec=[0.0, -14.0, 14.0],
        callout_anchor=[POD_X + 9.0, POD_Y - 27.0, 2.8],
        mesh=combine_meshes(mlx_flange, mlx_can, mlx_lens),
        dynamic_role="pod_core",
    )

    # 13. 35-deg IR Optical Cone helper
    ir_cone = make_frustum(
        (POD_X + 9.0, POD_Y - 27.6, 2.8),
        (POD_X + 9.0, POD_Y - 68.0, 2.8),
        2.5,
        15.2,
        segs=24,
    )
    add_part(
        part_id="POD-IR-FOV",
        name="35° Narrow-FOV IR Sensing Cone (Visual)",
        subsystem="Subsystem 1 · Detachable Sensor Pod",
        subsystem_num=1,
        category="Visual Aid",
        dimensions_mm="35° Cone Projected Downward onto Cargo Pallet",
        material="Optical Field-of-View Envelope",
        interface="MLX90614ESF Optical Cone",
        working_role="Visualizes the unobstructed 35° downward optical path cleared by the open-bottom Cradle geometry so the sensor reads cargo packaging rather than Cradle plastic.",
        failure_prevented="Ensures cradle rails never occlude the IR pyrometer field of view.",
        color_hex="#f43f5e",
        opacity=0.22,
        metallic=0.0,
        roughness=0.8,
        explode_vec=[0.0, -20.0, 14.0],
        callout_anchor=[POD_X + 9.0, POD_Y - 52.0, 2.8],
        mesh=ir_cone,
        dynamic_role="ir_cone",
    )

    # 14. ADXL345 3-Axis Accelerometer
    adxl_body = make_box(POD_X - 24.0, POD_Y + 6.0, 5.7, 5.0, 3.2, 1.3)
    add_part(
        part_id="POD-ADXL345",
        name="ADXL345 3-Axis Shock & Tilt Accelerometer",
        subsystem="Subsystem 1 · Detachable Sensor Pod",
        subsystem_num=1,
        category="Inertial / Tamper Sensor",
        dimensions_mm="3.0 × 5.0 × 1.0 mm LGA-14",
        material="Analog Devices MEMS IC",
        interface="I2C / SPI + Hardware Wake Interrupt (INT1/INT2)",
        working_role="Detects cargo impacts/drops (> 2.5 g), enclosure tilt/inversion (> 45°), and road-vibration wake events during transit while sipping microamps in deep sleep.",
        failure_prevented="Records pallet mishandling, drops, or physical tampering attempts while asleep.",
        color_hex="#1e293b",
        opacity=1.0,
        metallic=0.2,
        roughness=0.5,
        explode_vec=[0.0, 0.0, 24.0],
        callout_anchor=[POD_X - 24.0, POD_Y + 6.0, 6.5],
        mesh=adxl_body,
        dynamic_role="pod_core",
    )

    # 15. ATECC608C Hardware Crypto Element
    atecc_body = make_box(POD_X - 24.0, POD_Y - 4.0, 5.8, 5.0, 4.0, 1.5)
    add_part(
        part_id="POD-ATECC608C",
        name="ATECC608C Hardware Crypto Element",
        subsystem="Subsystem 1 · Detachable Sensor Pod",
        subsystem_num=1,
        category="Hardware Security",
        dimensions_mm="4.9 × 3.9 mm SOIC-8 (I2C 0x60)",
        material="Microchip Secure Element IC",
        interface="I2C (0x60) · NIST P-256 ECDSA + SHA-256 Hardware Keystore",
        working_role="Stores non-extractable ECDSA P-256 private keys inside tamper-resistant silicon, signing every 76-byte telemetry & hash-chained audit record with a 64-byte hardware r||s signature.",
        failure_prevented="Stops spoofed packets, sensor log alteration, or man-in-the-middle telemetry replay attacks.",
        color_hex="#a855f7",
        opacity=1.0,
        metallic=0.25,
        roughness=0.4,
        explode_vec=[0.0, 0.0, 24.0],
        callout_anchor=[POD_X - 24.0, POD_Y - 4.0, 6.7],
        mesh=atecc_body,
        dynamic_role="pod_core",
    )

    # 16. W25Q128 16 MB SPI NOR Flash Ring Buffer
    flash_body = make_box(POD_X - 11.0, POD_Y - 10.0, 5.9, 6.0, 5.2, 1.7)
    add_part(
        part_id="POD-W25Q128",
        name="W25Q128 16 MB SPI NOR Flash Ring Buffer",
        subsystem="Subsystem 1 · Detachable Sensor Pod",
        subsystem_num=1,
        category="Non-Volatile Storage",
        dimensions_mm="5.2 × 6.0 mm SOIC-8 (128 Mbit / 16 MB)",
        material="Winbond SPI NOR Flash IC",
        interface="High-Speed SPI Bus (65,504 × 256 B Ring Slots)",
        working_role="Acts as an immutable circular ring buffer storing signed sensor records and tamper events during RF outages or untethered detached transport until re-synced to the Gateway.",
        failure_prevented="Zero telemetry gaps when trucks enter Faraday tunnels, dead cellular zones, or during temporary Pod removal.",
        color_hex="#3b82f6",
        opacity=1.0,
        metallic=0.25,
        roughness=0.4,
        explode_vec=[0.0, 0.0, 24.0],
        callout_anchor=[POD_X - 11.0, POD_Y - 10.0, 6.8],
        mesh=flash_body,
        dynamic_role="pod_core",
    )

    # 17. Dual ER14505 Cells + TPS63020 PMIC + 5.5 V Supercapacitor Pulse Buffer
    bat1 = make_cylinder((POD_X - 38.0, POD_Y - 14.0, -1.5), (POD_X + 12.0, POD_Y - 14.0, -1.5), 7.2, 22)
    bat2 = make_cylinder((POD_X - 38.0, POD_Y + 14.0, -1.5), (POD_X + 12.0, POD_Y + 14.0, -1.5), 7.2, 22)
    cap1 = make_cylinder((POD_X + 12.0, POD_Y - 14.0, -1.5), (POD_X + 13.4, POD_Y - 14.0, -1.5), 3.0, 16)
    cap2 = make_cylinder((POD_X + 12.0, POD_Y + 14.0, -1.5), (POD_X + 13.4, POD_Y + 14.0, -1.5), 3.0, 16)
    supercap = make_cylinder((POD_X + 27.0, POD_Y + 12.0, -4.0), (POD_X + 27.0, POD_Y + 12.0, 2.5), 6.2, 22)
    pmic = make_box(POD_X - 33.0, POD_Y - 14.0, 5.8, 3.8, 3.8, 1.3)
    inductor = make_box(POD_X - 33.0, POD_Y - 7.5, 6.1, 4.2, 4.2, 2.0)
    add_part(
        part_id="POD-PWR",
        name="Dual ER14505 Cells + TPS63020 + 5.5 V Supercap",
        subsystem="Subsystem 1 · Detachable Sensor Pod",
        subsystem_num=1,
        category="Sub-Zero Power System",
        dimensions_mm="2× AA (Ø14.5×50.5 mm) + 5.5 V Supercap + TPS63020",
        material="Li-SOCl2 (-55..+85 °C) + EDLC Supercap + Buck-Boost PMIC",
        interface="Auto-Switchover w/ +5 V Cradle Pogo Power Rail",
        working_role="Powers standalone untethered Pod operation down to -55 °C, buffers peak RF/MOx current pulses via the 5.5 V supercap, and seamlessly offloads battery draw whenever Cradle +5 V is docked.",
        failure_prevented="Prevents standard Li-ion electrolyte freezing at -18 °C and eliminates cold-passivation voltage sag resets during BLE/ESP-NOW bursts.",
        color_hex="#10b981",
        opacity=1.0,
        metallic=0.45,
        roughness=0.35,
        explode_vec=[0.0, 0.0, -12.0],
        callout_anchor=[POD_X - 10.0, POD_Y + 14.0, -1.5],
        mesh=combine_meshes(bat1, bat2, cap1, cap2, supercap, pmic, inductor),
        dynamic_role="pod_core",
    )

    # =========================================================================
    # SUBSYSTEM 2: STATIONARY UNIVERSAL DOCKING CRADLE
    # =========================================================================

    # 18. Open-Frame Polycarbonate Cradle Chassis + Side Keyed Rails + Passive Detents
    crd_back_top = make_box(POD_X, POD_Y + 33.0, -17.0, 118.0, 22.0, 6.5)
    crd_back_l = make_box(POD_X - 47.0, POD_Y, -17.0, 24.0, 56.0, 6.5)
    crd_back_r = make_box(POD_X + 47.0, POD_Y, -17.0, 24.0, 56.0, 6.5)
    crd_back_mid = make_box(POD_X, POD_Y - 12.0, -17.0, 70.0, 24.0, 6.5)
    crd_bot_l = make_box(POD_X - 45.0, POD_Y - 37.5, -5.0, 28.0, 7.0, 28.0)
    crd_bot_r = make_box(POD_X + 50.0, POD_Y - 37.5, -5.0, 18.0, 7.0, 28.0)
    # Keyed outer C-channels cleanly outside Pod's 102 mm width, wrapping the +/-52.2 mm ribs!
    rail_l_back = make_box(POD_X - 56.8, POD_Y, -5.5, 4.6, 76.0, 28.0)
    rail_l_front = make_box(POD_X - 53.6, POD_Y - 2.0, 7.0, 7.5, 68.0, 3.0)
    rail_l_chamfer = make_wedge_x(POD_X - 59.0, POD_X - 54.5, POD_Y + 34.0, POD_Y + 42.0, -19.5, 8.5, slope_dir=-1)
    rail_r_back = make_box(POD_X + 56.8, POD_Y, -5.5, 4.6, 76.0, 28.0)
    rail_r_front = make_box(POD_X + 53.6, POD_Y - 2.0, 7.0, 7.5, 68.0, 3.0)
    rail_r_chamfer = make_wedge_x(POD_X + 54.5, POD_X + 59.0, POD_Y + 34.0, POD_Y + 42.0, -19.5, 8.5, slope_dir=1)
    detent_l = make_cylinder((POD_X - 53.8, POD_Y, -4.0), (POD_X - 53.8, POD_Y, 3.5), 1.4, 12)
    detent_r = make_cylinder((POD_X + 53.8, POD_Y, -4.0), (POD_X + 53.8, POD_Y, 3.5), 1.4, 12)
    hinge_ear_l = make_cylinder((POD_X - 36.0, POD_Y + 43.0, -14.0), (POD_X - 28.0, POD_Y + 43.0, -14.0), 4.5, 16)
    hinge_ear_r = make_cylinder((POD_X + 28.0, POD_Y + 43.0, -14.0), (POD_X + 36.0, POD_Y + 43.0, -14.0), 4.5, 16)
    # Zip-tie security anchor arm extending cleanly from right top cradle corner to front eyelet
    eyelet_arm = make_box(POD_X + 54.0, POD_Y + 33.0, 2.0, 5.5, 8.0, 44.0)
    eyelet_cross = make_box(POD_X + 31.0, POD_Y + 31.0, 22.8, 50.0, 5.5, 4.5)
    front_eyelet_ear = make_annular_ring((POD_X + 4.0, POD_Y + 31.0, 22.8), (POD_X + 10.0, POD_Y + 31.0, 22.8), 2.3, 4.8, 16)
    add_part(
        part_id="CRD-CHASSIS",
        name="Open-Frame Cradle Chassis & Keyed Rails",
        subsystem="Subsystem 2 · Universal Docking Cradle",
        subsystem_num=2,
        category="Mechanical Chassis",
        dimensions_mm="118.0 × 88.0 × 40.0 mm (Open-Bottom Design)",
        material="Flame-Retardant Polycarbonate (UL94 V-0)",
        interface="Side Keyed Rails + Passive Detents + Open Bottom IR/Gas Cutout",
        working_role="Permanently mounts to the trailer wall, guides the Pod cleanly into 4-pin pogo alignment via side keyed rails and passive detents, and keeps the bottom MLX90614 35° IR FOV and SHT31/SGP40 vent completely unobstructed.",
        failure_prevented="Replaces complex motorized locking latches with high-reliability passive mechanical guidance that never jams in sub-zero frost.",
        color_hex="#475569",
        opacity=1.0,
        metallic=0.12,
        roughness=0.52,
        explode_vec=[0.0, 0.0, -45.0],
        callout_anchor=[POD_X - 56.8, POD_Y + 24.0, 6.0],
        mesh=combine_meshes(
            crd_back_top,
            crd_back_l,
            crd_back_r,
            crd_back_mid,
            crd_bot_l,
            crd_bot_r,
            rail_l_back,
            rail_l_front,
            rail_l_chamfer,
            rail_r_back,
            rail_r_front,
            rail_r_chamfer,
            detent_l,
            detent_r,
            hinge_ear_l,
            hinge_ear_r,
            eyelet_arm,
            eyelet_cross,
            front_eyelet_ear,
        ),
        dynamic_role="cradle_body",
    )

    # 19. Hinged Top Retaining Flap (0 deg Closed / 105 deg Open) + Zip-Tie Security Eyelet
    flap_arm = make_chamfered_box(POD_X, POD_Y + 42.5, 4.5, 62.0, 5.5, 39.0, bevel=1.0)
    flap_front_lip = make_box(POD_X, POD_Y + 37.0, 22.8, 56.0, 10.5, 4.4)
    flap_pin = make_cylinder((POD_X - 38.0, POD_Y + 43.0, -14.0), (POD_X + 38.0, POD_Y + 43.0, -14.0), 1.8, 14)
    flap_eyelet_bridge = make_box(POD_X - 7.0, POD_Y + 33.0, 22.8, 8.0, 5.5, 4.4)
    flap_eyelet = make_annular_ring((POD_X - 10.0, POD_Y + 31.0, 22.8), (POD_X - 4.0, POD_Y + 31.0, 22.8), 2.3, 4.8, 16)
    add_part(
        part_id="CRD-FLAP",
        name="Hinged Top Retaining Flap (0°/105°) + Zip-Tie Eyelet",
        subsystem="Subsystem 2 · Universal Docking Cradle",
        subsystem_num=2,
        category="Passive Retention",
        dimensions_mm="62.0 × 39.0 mm Flap · 0° Closed / 105° Open + Ø4.5 mm Eyelet",
        material="Polycarbonate + Stainless Steel Hinge Pin (Zero Electronics)",
        interface="Purely Mechanical Retention + Tamper-Evident Zip-Tie Loop",
        working_role="Swings open to 105° for tool-free Pod insertion/removal and closes to 0° over the Pod top edge, locking against highway shock alongside a physical zip-tie security seal eyelet.",
        failure_prevented="Eliminates solenoid/servo freeze failures while preventing vibration ejection on rough roads and providing physical seal evidence.",
        color_hex="#0ea5e9",
        opacity=1.0,
        metallic=0.15,
        roughness=0.4,
        explode_vec=[0.0, 28.0, -25.0],
        callout_anchor=[POD_X, POD_Y + 44.5, 16.0],
        mesh=combine_meshes(flap_arm, flap_front_lip, flap_pin, flap_eyelet_bridge, flap_eyelet),
        dynamic_role="cradle_flap",
        pivot=[POD_X, POD_Y + 43.0, -14.0],
    )

    # 20. 3M VHB Sub-Zero Acrylic Foam Tape Pads
    vhb_top = make_box(POD_X, POD_Y + 33.0, -21.0, 110.0, 16.0, 1.5)
    vhb_bot = make_box(POD_X, POD_Y - 22.0, -21.0, 110.0, 16.0, 1.5)
    add_part(
        part_id="CRD-VHB",
        name="3M VHB Sub-Zero Mounting Tape Pad",
        subsystem="Subsystem 2 · Universal Docking Cradle",
        subsystem_num=2,
        category="Zero-Drill Mount",
        dimensions_mm="2× 110.0 × 16.0 × 1.5 mm Acrylic Foam",
        material="3M VHB 4950 / 5952 Sub-Zero Acrylic Foam (-40..+90 °C)",
        interface="Adheres Cradle Backplate Flush to FRP/Steel Cargo Wall",
        working_role="Bonds the Stationary Cradle directly to smooth refrigerated trailer walls without drilling a single hole through insulated polyurethane panels.",
        failure_prevented="Preserves trailer thermal insulation warranty and prevents moisture infiltration from drill holes.",
        color_hex="#dc2626",
        opacity=1.0,
        metallic=0.05,
        roughness=0.7,
        explode_vec=[0.0, 0.0, -68.0],
        callout_anchor=[POD_X + 35.0, POD_Y + 33.0, -21.5],
        mesh=combine_meshes(vhb_top, vhb_bot),
        dynamic_role="cradle_body",
    )

    # 21. Heavy-Duty Spring-Steel E-Track Mounting Clips
    etrack_l = make_box(POD_X - 61.5, POD_Y + 4.0, -18.5, 7.5, 28.0, 4.5)
    etrack_l_hook = make_box(POD_X - 63.5, POD_Y + 12.0, -21.5, 4.0, 10.0, 3.0)
    etrack_r = make_box(POD_X + 61.5, POD_Y + 4.0, -18.5, 7.5, 28.0, 4.5)
    etrack_r_hook = make_box(POD_X + 63.5, POD_Y + 12.0, -21.5, 4.0, 10.0, 3.0)
    add_part(
        part_id="CRD-ETRACK",
        name="Spring-Steel E-Track Cargo Clips",
        subsystem="Subsystem 2 · Universal Docking Cradle",
        subsystem_num=2,
        category="Zero-Drill Mount",
        dimensions_mm="2× 28.0 × 7.5 mm Zinc-Plated Spring Steel",
        material="Zinc-Dichromate Plated Spring Steel",
        interface="Snap-In Series-E/F Horizontal & Vertical Cargo Rails",
        working_role="Alternative tool-free snap-in mounting clips for corrugated or rail-equipped freight trailers where adhesive bonding isn't preferred.",
        failure_prevented="Guarantees universal fleet compatibility across both smooth FRP walls and corrugated E-Track trailers.",
        color_hex="#cbd5e1",
        opacity=1.0,
        metallic=0.88,
        roughness=0.28,
        explode_vec=[0.0, 0.0, -62.0],
        callout_anchor=[POD_X + 63.0, POD_Y + 4.0, -19.0],
        mesh=combine_meshes(etrack_l, etrack_l_hook, etrack_r, etrack_r_hook),
        dynamic_role="cradle_body",
    )

    # 22. Omron D2F-01L Rear Wall-Contact Anti-Tamper Switch
    d2f_body = make_box(POD_X - 18.0, POD_Y + 8.0, -17.0, 13.0, 6.8, 6.2)
    d2f_plunger = make_cylinder((POD_X - 18.0, POD_Y + 8.0, -20.0), (POD_X - 18.0, POD_Y + 8.0, -23.3), 1.6, 16)
    add_part(
        part_id="CRD-D2F01L",
        name="Omron D2F-01L Wall-Contact Tamper Switch",
        subsystem="Subsystem 2 · Universal Docking Cradle",
        subsystem_num=2,
        category="Detect-Only Anti-Tamper",
        dimensions_mm="12.8 × 5.8 × 6.5 mm · Plunger Protrudes 1.5 mm Behind VHB",
        material="Omron SPDT Subminiature Microswitch + Stainless Lever",
        interface="Wired GPIO Tamper Loop -> In-Cab Gateway (Interrupt)",
        working_role="Mounted in the Cradle backplate with its plunger projecting 1.5 mm behind the 3M VHB plane. Pressing against the trailer wall keeps it armed/closed; prying the Cradle off immediately triggers a wall-tamper interrupt.",
        failure_prevented="Stops adversaries from peeling the entire docked assembly off the truck wall to tamper with or thermally isolate it.",
        color_hex="#f43f5e",
        emissive_hex="#9f1239",
        opacity=1.0,
        metallic=0.3,
        roughness=0.35,
        explode_vec=[0.0, 0.0, -76.0],
        callout_anchor=[POD_X - 18.0, POD_Y + 8.0, -23.5],
        mesh=combine_meshes(d2f_body, d2f_plunger),
        dynamic_role="tamper_plunger",
    )

    # 23. 4-Pin Gold Pogo Pin Header + Wired Dock Harness Cable
    pogo_blk = make_box(POD_X, POD_Y - 8.0, -14.2, 13.5, 4.8, 4.5)
    pogo_pins = []
    for i in range(4):
        px = POD_X + (i - 1.5) * 2.54
        pogo_pins.append(make_cylinder((px, POD_Y - 8.0, -12.0), (px, POD_Y - 8.0, -9.8), 0.75, 14))
        pogo_pins.append(make_cylinder((px, POD_Y - 8.0, -9.8), (px, POD_Y - 8.0, -8.4), 0.48, 12))
    harness_pts = [
        (POD_X, POD_Y - 12.0, -20.0),
        (POD_X + 12.0, POD_Y - 28.0, -23.0),
        (POD_X + 35.0, POD_Y - 39.0, -21.0),
        (-20.0, -42.0, -15.0),
        (20.0, -37.0, -10.0),
        (GW_X - 55.0, GW_Y - 18.0, -2.0),
    ]
    harness_cable = make_tube_curve(harness_pts, 2.0, segs=12)
    add_part(
        part_id="CRD-POGO-PINS",
        name="4-Pin Gold Pogo Header & Wired Dock Harness",
        subsystem="Subsystem 2 · Universal Docking Cradle",
        subsystem_num=2,
        category="Power & UART Bridge",
        dimensions_mm="4-Pin @ 2.54 mm Pitch + Shielded 5-Wire Harness",
        material="Gold-Plated Brass Spring Pins + Low-Temp Silicone Cable",
        interface="+5V | GND | UART_TX | UART_RX | D2F-01L Tamper Line",
        working_role="Delivers +5 V vehicle power from the Gateway to the docked Pod, carries primary wired UART telemetry packets, provides instant dock/undock detection, and routes the D2F-01L tamper loop.",
        failure_prevented="Eliminates RF Faraday attenuation through steel trailer walls while docked and preserves ER14505 battery capacity.",
        color_hex="#eab308",
        opacity=1.0,
        metallic=0.78,
        roughness=0.25,
        explode_vec=[0.0, 0.0, -52.0],
        callout_anchor=[POD_X, POD_Y - 8.0, -10.5],
        mesh=combine_meshes(pogo_blk, *pogo_pins, harness_cable),
        dynamic_role="cradle_body",
    )

    # =========================================================================
    # SUBSYSTEM 3: IN-CAB TELEMATICS GATEWAY (ESP32-WROOM-32D, ABS Enclosure)
    # =========================================================================

    # 24. Hollow ABS Gateway Enclosure Base (Z=[-16.0..+4.0])
    gw_base = make_hollow_tray(GW_X, GW_Y, -16.0, 4.0, 110.0, 74.0, wall=3.0, floor_thick=3.0, floor_at_z0=True)
    gw_flange_l = make_box(GW_X - 60.0, GW_Y, -13.5, 12.0, 38.0, 4.0)
    gw_flange_r = make_box(GW_X + 60.0, GW_Y, -13.5, 12.0, 38.0, 4.0)
    add_part(
        part_id="GW-CASE-BASE",
        name="Gateway ABS Enclosure Base & Mount Flanges",
        subsystem="Subsystem 3 · In-Cab Telematics Gateway",
        subsystem_num=3,
        category="Enclosure",
        dimensions_mm="110.0 × 74.0 × 32.0 mm Overall ABS Housing",
        material="Rugged Matte Dark ABS Plastic",
        interface="Dashboard / Cab Wall Mounting Flanges",
        working_role="Protects the Gateway telematics PCB inside the driver cabin where cellular and GPS signals have clear sky/tower visibility outside the steel cargo box.",
        failure_prevented="Isolates high-power cellular/GPS electronics from sub-zero condensation inside the cargo compartment.",
        color_hex="#1e293b",
        opacity=1.0,
        metallic=0.1,
        roughness=0.55,
        explode_vec=[0.0, 0.0, -26.0],
        callout_anchor=[GW_X + 55.0, GW_Y - 22.0, -9.0],
        mesh=combine_meshes(gw_base, gw_flange_l, gw_flange_r),
        dynamic_role="gw_shell",
    )

    # 25. Hollow Gateway ABS Front Cover Lid (Z=[+4.2..+16.0])
    gw_lid = make_hollow_tray(GW_X, GW_Y, 4.2, 16.0, 110.0, 74.0, wall=3.0, floor_thick=2.6, floor_at_z0=False)
    add_part(
        part_id="GW-CASE-LID",
        name="Gateway ABS Front Cover Lid",
        subsystem="Subsystem 3 · In-Cab Telematics Gateway",
        subsystem_num=3,
        category="Enclosure",
        dimensions_mm="110.0 × 74.0 × 11.8 mm Removably Fastened Cover",
        material="Matte Dark ABS Plastic + Acoustic Buzzer Vent",
        interface="Light-Pipe Diffuser + 85 dB Piezo Acoustic Port",
        working_role="Encloses the Gateway mainboard while exposing the cab RGB status LED lens, 85 dB buzzer sound vent, and perimeter antenna/harness ports.",
        failure_prevented="Protects internal SIM/RF boards from cabin dust and vibration.",
        color_hex="#273449",
        opacity=1.0,
        metallic=0.1,
        roughness=0.5,
        explode_vec=[0.0, 0.0, 52.0],
        callout_anchor=[GW_X - 24.0, GW_Y + 18.0, 16.5],
        mesh=gw_lid,
        dynamic_role="gw_shell",
    )

    # 26. Gateway Main PCB + ESP32-WROOM-32D MCU
    gw_pcb = make_box(GW_X, GW_Y, -3.5, 98.0, 62.0, 1.6)
    gw_mcu_base = make_box(GW_X - 26.0, GW_Y + 11.0, -2.3, 18.0, 25.5, 0.8)
    gw_mcu_can = make_chamfered_box(GW_X - 26.0, GW_Y + 8.0, -0.6, 16.5, 17.5, 2.8, bevel=0.35)
    add_part(
        part_id="GW-MCU",
        name="Gateway Main PCB + ESP32-WROOM-32D MCU",
        subsystem="Subsystem 3 · In-Cab Telematics Gateway",
        subsystem_num=3,
        category="Compute & Wireless",
        dimensions_mm="98.0 × 62.0 mm PCB · ESP32-WROOM-32D (18×25.5 mm)",
        material="FR4 PCB + Espressif Dual-Core Wi-Fi/BLE/ESP-NOW Module",
        interface="UART Pod Bridge + BLE/ESP-NOW + SPI LoRa + Modem AT UART",
        working_role="Acts as the in-cab telemetry hub: bridges wired Cradle UART packets, falls back to BLE/ESP-NOW when the Pod is undocked, monitors the D2F-01L tamper loop, drives cab alerts, and feeds the cellular uplink.",
        failure_prevented="Ensures real-time alerting and time-sync bridging even if wired dock comms drop or Pod is temporarily removed.",
        color_hex="#0d9488",
        opacity=1.0,
        metallic=0.4,
        roughness=0.4,
        explode_vec=[0.0, 0.0, 10.0],
        callout_anchor=[GW_X - 26.0, GW_Y + 11.0, 1.2],
        mesh=combine_meshes(gw_pcb, gw_mcu_base, gw_mcu_can),
        dynamic_role="gw_core",
    )

    # 27. SX1262 / SX1278 433 MHz LoRa Transceiver + External SMA Whip Antenna
    lora_mod = make_box(GW_X - 30.0, GW_Y - 14.0, -1.2, 16.0, 16.0, 3.0)
    sma_nut_l = make_cylinder((GW_X - 36.0, GW_Y + 36.5, 0.0), (GW_X - 36.0, GW_Y + 43.0, 0.0), 4.0, 6)
    whip_base = make_cylinder((GW_X - 36.0, GW_Y + 43.0, 0.0), (GW_X - 36.0, GW_Y + 56.0, 0.0), 4.2, 16)
    whip_rod = make_frustum((GW_X - 36.0, GW_Y + 56.0, 0.0), (GW_X - 36.0, GW_Y + 106.0, 0.0), 2.8, 1.5, 16)
    add_part(
        part_id="GW-LORA",
        name="SX1262/78 433 MHz LoRa + External SMA Whip",
        subsystem="Subsystem 3 · In-Cab Telematics Gateway",
        subsystem_num=3,
        category="Sub-GHz Radio",
        dimensions_mm="16×16 mm LoRa SPI Module + 70 mm External SMA Whip",
        material="Semtech RF Shield + Brass SMA + Rubber Duck Whip Antenna",
        interface="SPI Bus + GPIO IRQ (433 MHz ISM Sub-GHz Link)",
        working_role="Provides long-range sub-GHz LoRa reception and mesh-relay readiness using an external 433 MHz SMA whip antenna capable of diffracting around reefer door gaskets.",
        failure_prevented="Overcomes 40–50 dB 2.4 GHz attenuation across steel cargo walls when long-range/sub-GHz wireless telemetry is needed.",
        color_hex="#6366f1",
        opacity=1.0,
        metallic=0.45,
        roughness=0.35,
        explode_vec=[0.0, 16.0, 16.0],
        callout_anchor=[GW_X - 36.0, GW_Y + 86.0, 0.0],
        mesh=combine_meshes(lora_mod, sma_nut_l, whip_base, whip_rod),
        dynamic_role="gw_core",
    )

    # 28. A7672S / SIM7080G Cellular Modem
    cell_mod = make_chamfered_box(GW_X + 6.0, GW_Y + 10.0, -0.8, 24.0, 24.0, 3.6, bevel=0.35)
    sim_tray = make_box(GW_X + 6.0, GW_Y - 7.0, -1.6, 15.0, 12.0, 1.8)
    add_part(
        part_id="GW-CELL",
        name="A7672S / SIM7080G Cellular Modem",
        subsystem="Subsystem 3 · In-Cab Telematics Gateway",
        subsystem_num=3,
        category="Cloud Uplink",
        dimensions_mm="24.0 × 24.0 × 3.2 mm LGA + Nano-SIM Slot",
        material="SIMCom LTE Cat-1 / NB-IoT / GNSS RF Module",
        interface="UART AT-Commands · Encrypted MQTT / HTTPS + SNTP Time Sync",
        working_role="Uploads signed 142-byte Pod telemetry, batch W25Q128 flash replays, and immediate priority tamper alerts to the cloud backend while providing cellular/SNTP clock synchronization.",
        failure_prevented="Eliminates the need for an external DS3231 RTC on the Pod and avoids dead cellular zones inside the cargo hold.",
        color_hex="#0284c7",
        opacity=1.0,
        metallic=0.6,
        roughness=0.3,
        explode_vec=[0.0, 0.0, 22.0],
        callout_anchor=[GW_X + 6.0, GW_Y + 10.0, 1.5],
        mesh=combine_meshes(cell_mod, sim_tray),
        dynamic_role="gw_core",
    )

    # 29. Active GPS Ceramic Patch Antenna (25 x 25 mm, SMA)
    sma_nut_g = make_cylinder((GW_X + 33.0, GW_Y + 36.5, 0.0), (GW_X + 33.0, GW_Y + 41.5, 0.0), 3.6, 6)
    gps_base = make_box(GW_X + 33.0, GW_Y + 45.0, 0.0, 27.0, 4.0, 27.0)
    gps_ceramic = make_box(GW_X + 33.0, GW_Y + 49.0, 0.0, 25.0, 4.5, 25.0)
    gps_dot = make_cylinder((GW_X + 33.0, GW_Y + 51.0, 0.0), (GW_X + 33.0, GW_Y + 51.8, 0.0), 1.8, 14)
    add_part(
        part_id="GW-GPS",
        name="Active GPS Ceramic Patch Antenna (25×25 mm)",
        subsystem="Subsystem 3 · In-Cab Telematics Gateway",
        subsystem_num=3,
        category="GNSS Positioning",
        dimensions_mm="25.0 × 25.0 × 4.5 mm Active Ceramic Patch (SMA)",
        material="High-Dielectric Ceramic Patch + Ground Plane + SMA Bulkhead",
        interface="SMA Coax -> Cellular/GNSS Receiver (NMEA + PPS Time)",
        working_role="Acquires continuous truck latitude, longitude, altitude, and precision UTC timestamps in the driver cabin, stamping every uploaded telemetry envelope and tamper event.",
        failure_prevented="Tags every cold-chain excursion or pry-tamper incident with an exact highway GPS location.",
        color_hex="#f5e6c8",
        opacity=1.0,
        metallic=0.2,
        roughness=0.35,
        explode_vec=[0.0, 22.0, 16.0],
        callout_anchor=[GW_X + 33.0, GW_Y + 51.5, 0.0],
        mesh=combine_meshes(sma_nut_g, gps_base, gps_ceramic, gps_dot),
        dynamic_role="gw_core",
    )

    # 30. MP1584 9-36 V DC-DC Buck Converter + 2-Pin 5.08 mm Screw Terminal
    buck_board = make_box(GW_X + 32.0, GW_Y - 12.0, -1.4, 20.0, 17.0, 2.5)
    buck_ind = make_box(GW_X + 30.0, GW_Y - 10.0, 1.0, 7.0, 7.0, 3.2)
    term_blk = make_box(GW_X + 48.0, GW_Y - 16.0, 0.2, 11.0, 11.5, 8.5)
    add_part(
        part_id="GW-BUCK",
        name="MP1584 (9–36 V) Buck + 5.08 mm Screw Terminal",
        subsystem="Subsystem 3 · In-Cab Telematics Gateway",
        subsystem_num=3,
        category="Vehicle Power Stage",
        dimensions_mm="20×17 mm Buck + 2-Pin 5.08 mm Terminal (9–36 V In)",
        material="MP1584 Regulator + Green Phoenix 5.08 mm Screw Terminal",
        interface="12 V / 24 V Truck Supply -> Regulated +5 V Dock & Cab Bus",
        working_role="Steps noisy 12 V passenger van or 24 V heavy truck ignition power (9–36 V wide range) down to clean +5 V to power the Gateway and feed the Cradle pogo rail.",
        failure_prevented="Protects sensitive 3.3 V MCUs and cellular modems from 24 V alternator load-dump spikes.",
        color_hex="#22c55e",
        opacity=1.0,
        metallic=0.35,
        roughness=0.45,
        explode_vec=[24.0, 0.0, 16.0],
        callout_anchor=[GW_X + 48.0, GW_Y - 16.0, 4.5],
        mesh=combine_meshes(buck_board, buck_ind, term_blk),
        dynamic_role="gw_core",
    )

    # 31. 85 dB Piezo Alert Buzzer
    buz_body = make_cylinder((GW_X - 10.0, GW_Y - 17.0, -2.7), (GW_X - 10.0, GW_Y - 17.0, 3.8), 6.5, 24)
    buz_hole = make_annular_ring((GW_X - 10.0, GW_Y - 17.0, 3.8), (GW_X - 10.0, GW_Y - 17.0, 16.4), 1.8, 3.4, 18)
    add_part(
        part_id="GW-BUZZER",
        name="85 dB Piezo Cab Alert Buzzer",
        subsystem="Subsystem 3 · In-Cab Telematics Gateway",
        subsystem_num=3,
        category="Driver Alert UI",
        dimensions_mm="Ø13.0 × 6.5 mm Acoustic Transducer (85 dB @ 10 cm)",
        material="Piezo Resonator Housing + Acoustic Port",
        interface="ESP32-WROOM-32D PWM Tone Driver",
        working_role="Sounds an immediate 85 dB audible alarm in the driver cab on temperature excursion, VOC spoilage spike, unauthorized Pod undock, or Omron D2F-01L wall pry.",
        failure_prevented="Alerts the driver in real time to restart failing truck refrigeration before cargo spoils.",
        color_hex="#f97316",
        opacity=1.0,
        metallic=0.25,
        roughness=0.45,
        explode_vec=[0.0, 0.0, 26.0],
        callout_anchor=[GW_X - 10.0, GW_Y - 17.0, 16.6],
        mesh=combine_meshes(buz_body, buz_hole),
        dynamic_role="gw_buzzer",
    )

    # 32. Cab RGB Status LED Diffuser
    rgb_lens = make_cylinder((GW_X + 14.0, GW_Y - 21.0, -1.5), (GW_X + 14.0, GW_Y - 21.0, 16.6), 3.0, 20)
    add_part(
        part_id="GW-RGB",
        name="Cab RGB Status LED Indicator",
        subsystem="Subsystem 3 · In-Cab Telematics Gateway",
        subsystem_num=3,
        category="Driver Alert UI",
        dimensions_mm="Ø6.0 mm Tricolor Light-Pipe Diffuser",
        material="Diffused Polycarbonate Lens + SMD RGB LED",
        interface="ESP32-WROOM-32D 3-Channel GPIO",
        working_role="Displays green (compliant & cellular locked), amber (BLE untethered / warning), or flashing red (wall pry / excursion alarm) at a glance from the driver seat.",
        failure_prevented="Gives zero-distraction dashboard confirmation of cellular uplink and cold-chain health.",
        color_hex="#22c55e",
        emissive_hex="#15803d",
        opacity=0.95,
        metallic=0.1,
        roughness=0.2,
        explode_vec=[0.0, 0.0, 28.0],
        callout_anchor=[GW_X + 14.0, GW_Y - 21.0, 16.8],
        mesh=rgb_lens,
        dynamic_role="gw_rgb",
    )

    # 33. Wired Dock Harness Input Connector
    dock_conn = make_box(GW_X - 51.0, GW_Y - 18.0, -2.0, 14.0, 10.0, 7.5)
    add_part(
        part_id="GW-HARNESS",
        name="Wired Dock Harness Input Header",
        subsystem="Subsystem 3 · In-Cab Telematics Gateway",
        subsystem_num=3,
        category="Cradle Interconnect",
        dimensions_mm="5-Pin Polarized Harness Socket (+5V, GND, TX, RX, D2F)",
        material="Keyed Automotive Connector Header",
        interface="Cradle Pogo UART + +5 V Supply + D2F-01L Tamper GPIO",
        working_role="Terminates the shielded cable coming from the cargo Cradle, feeding +5 V out to the Pod and reading the UART serial stream and D2F-01L wall-tamper interrupt.",
        failure_prevented="Prevents loose jumper disconnects under heavy truck cab vibration.",
        color_hex="#facc15",
        opacity=1.0,
        metallic=0.5,
        roughness=0.35,
        explode_vec=[-20.0, 0.0, 10.0],
        callout_anchor=[GW_X - 55.0, GW_Y - 18.0, -2.0],
        mesh=dock_conn,
        dynamic_role="gw_core",
    )

    # 34. 10-Pin FPC Expansion Header
    fpc_hdr = make_box(GW_X + 35.0, GW_Y + 14.0, -1.4, 14.0, 6.0, 2.6)
    add_part(
        part_id="GW-FPC",
        name="10-Pin FPC Expansion Header",
        subsystem="Subsystem 3 · In-Cab Telematics Gateway",
        subsystem_num=3,
        category="Diagnostic / Expansion",
        dimensions_mm="10-Pin 0.5 mm/1.0 mm Pitch ZIF FPC Connector",
        material="PPS Housing + Gold Phosphor Bronze Contacts",
        interface="Reserved Diagnostic / Auxiliary Bus Expansion",
        working_role="Provides a clean factory-service and accessory expansion header for diagnostics, external cab displays, or secondary wired interfaces.",
        failure_prevented="Supports field debugging without disassembling the Gateway enclosure.",
        color_hex="#e2e8f0",
        opacity=1.0,
        metallic=0.6,
        roughness=0.3,
        explode_vec=[20.0, 0.0, 16.0],
        callout_anchor=[GW_X + 35.0, GW_Y + 14.0, 0.2],
        mesh=fpc_hdr,
        dynamic_role="gw_core",
    )

    # 35. Translucent Trailer / Cargo Wall Reference Plane
    wall_panel = make_box(POD_X, POD_Y - 2.0, -25.0, 152.0, 114.0, 5.5)
    add_part(
        part_id="ENV-WALL",
        name="Reefer Cargo Wall Plane (Reference)",
        subsystem="Context · Trailer Interior Wall",
        subsystem_num=2,
        category="Context Reference",
        dimensions_mm="152.0 × 114.0 × 5.5 mm FRP / Stainless Wall",
        material="Translucent Reference Plane",
        interface="Contact Plane for 3M VHB + Omron D2F-01L (1.5 mm Plunger)",
        working_role="Visualizes the refrigerated trailer interior wall surface so you can inspect the zero-drill 3M VHB interface and the 1.5 mm Omron D2F-01L plunger compression.",
        failure_prevented="Clarifies how prying the Cradle > 1.5 mm off the wall immediately opens the D2F-01L anti-tamper switch.",
        color_hex="#64748b",
        opacity=0.2,
        metallic=0.15,
        roughness=0.7,
        explode_vec=[0.0, 0.0, -90.0],
        callout_anchor=[POD_X - 64.0, POD_Y + 46.0, -24.0],
        mesh=wall_panel,
        dynamic_role="env_wall",
    )

    return parts


# ---------------------------------------------------------------------------
# Export Writers (STL, OBJ+MTL, Manifest JSON, JS Base64 Bundle)
# ---------------------------------------------------------------------------

def write_binary_stl(path: Path, meshes: list[np.ndarray], header_label: str) -> None:
    combined = combine_meshes(*meshes)
    normals = compute_normals(combined)[:, 0, :]
    header = header_label.encode("ascii", errors="ignore")[:80].ljust(80, b" ")
    with open(path, "wb") as f:
        f.write(header)
        f.write(struct.pack("<I", len(combined)))
        for tri, nrm in zip(combined, normals):
            f.write(
                struct.pack(
                    "<12fH",
                    float(nrm[0]),
                    float(nrm[1]),
                    float(nrm[2]),
                    float(tri[0, 0]),
                    float(tri[0, 1]),
                    float(tri[0, 2]),
                    float(tri[1, 0]),
                    float(tri[1, 1]),
                    float(tri[1, 2]),
                    float(tri[2, 0]),
                    float(tri[2, 1]),
                    float(tri[2, 2]),
                    0,
                )
            )


def _hex_to_rgb01(hex_str: str) -> tuple[float, float, float]:
    h = hex_str.lstrip("#")
    return (int(h[0:2], 16) / 255.0, int(h[2:4], 16) / 255.0, int(h[4:6], 16) / 255.0)


def write_obj_and_mtl(obj_path: Path, mtl_path: Path, parts_subset: list[dict[str, Any]]) -> None:
    with open(mtl_path, "w", encoding="utf-8") as mf:
        mf.write("# DFP-10 CAD Prototype Materials\n")
        for p in parts_subset:
            r, g, b = _hex_to_rgb01(p["color_hex"])
            mf.write(f"newmtl mat_{p['id']}\n")
            mf.write(f"Kd {r:.4f} {g:.4f} {b:.4f}\n")
            mf.write("Ka 0.12 0.12 0.12\n")
            mf.write("Ks 0.35 0.35 0.35\n")
            mf.write(f"d {p['opacity']:.3f}\n\n")

    with open(obj_path, "w", encoding="utf-8") as of:
        of.write("# DFP-10 Parametric Dummy CAD Assembly (units: mm)\n")
        of.write(f"mtllib {mtl_path.name}\n\n")
        v_offset = 1
        n_offset = 1
        for p in parts_subset:
            tris = p["mesh"]
            if len(tris) == 0:
                continue
            norms = compute_normals(tris)[:, 0, :]
            of.write(f"o {p['id']}\n")
            of.write(f"usemtl mat_{p['id']}\n")
            for tri in tris:
                for v in tri:
                    of.write(f"v {v[0]:.4f} {v[1]:.4f} {v[2]:.4f}\n")
            for n in norms:
                of.write(f"vn {n[0]:.5f} {n[1]:.5f} {n[2]:.5f}\n")
            for k in range(len(tris)):
                v0, v1, v2 = v_offset, v_offset + 1, v_offset + 2
                ni = n_offset + k
                of.write(f"f {v0}//{ni} {v1}//{ni} {v2}//{ni}\n")
                v_offset += 3
            n_offset += len(tris)
            of.write("\n")


def main() -> None:
    parts = build_all_parts()

    solid_parts = [p for p in parts if p["id"] not in ("POD-IR-FOV", "ENV-WALL")]
    sub1_parts = [p for p in solid_parts if p["subsystem_num"] == 1]
    sub2_parts = [p for p in solid_parts if p["subsystem_num"] == 2]
    sub3_parts = [p for p in solid_parts if p["subsystem_num"] == 3]
    pcb_parts = [p for p in sub1_parts if p["id"] in ("POD-PCB", "POD-MCU", "POD-SHT31", "POD-SGP40", "POD-MLX90614", "POD-ADXL345", "POD-ATECC608C", "POD-W25Q128")]

    write_binary_stl(CAD_DIR / "DFP10_Complete_Assembly.stl", [p["mesh"] for p in solid_parts], "DFP-10 Complete 3-Subsystem CAD Prototype (mm)")
    write_obj_and_mtl(CAD_DIR / "DFP10_Complete_Assembly.obj", CAD_DIR / "DFP10_Complete_Assembly.mtl", solid_parts)

    write_binary_stl(CAD_DIR / "Subsystem1_Sensor_Pod.stl", [p["mesh"] for p in sub1_parts], "DFP-10 Subsystem 1 Detachable Sensor Pod (mm)")
    write_obj_and_mtl(CAD_DIR / "Subsystem1_Sensor_Pod.obj", CAD_DIR / "Subsystem1_Sensor_Pod.mtl", sub1_parts)

    write_binary_stl(CAD_DIR / "Subsystem2_Docking_Cradle.stl", [p["mesh"] for p in sub2_parts], "DFP-10 Subsystem 2 Universal Docking Cradle (mm)")
    write_obj_and_mtl(CAD_DIR / "Subsystem2_Docking_Cradle.obj", CAD_DIR / "Subsystem2_Docking_Cradle.mtl", sub2_parts)

    write_binary_stl(CAD_DIR / "Subsystem3_InCab_Gateway.stl", [p["mesh"] for p in sub3_parts], "DFP-10 Subsystem 3 In-Cab Telematics Gateway (mm)")
    write_obj_and_mtl(CAD_DIR / "Subsystem3_InCab_Gateway.obj", CAD_DIR / "Subsystem3_InCab_Gateway.mtl", sub3_parts)

    write_binary_stl(CAD_DIR / "Sensor_Pod_PCB_RevG.stl", [p["mesh"] for p in pcb_parts], "DFP-10 Sensor Pod Rev G PCB with 1.5mm Slot (mm)")
    write_obj_and_mtl(CAD_DIR / "Sensor_Pod_PCB_RevG.obj", CAD_DIR / "Sensor_Pod_PCB_RevG.mtl", pcb_parts)

    manifest_parts = []
    js_parts = []
    total_tris = 0
    for p in parts:
        tris = p["mesh"]
        norms = compute_normals(tris)
        tri_count = int(len(tris))
        total_tris += tri_count
        pos_b64 = base64.b64encode(tris.astype("<f4").tobytes()).decode("ascii")
        nrm_b64 = base64.b64encode(norms.astype("<f4").tobytes()).decode("ascii")

        pts_flat = tris.reshape(-1, 3)
        bmin = [round(float(x), 2) for x in pts_flat.min(axis=0)] if len(pts_flat) else [0, 0, 0]
        bmax = [round(float(x), 2) for x in pts_flat.max(axis=0)] if len(pts_flat) else [0, 0, 0]

        meta = {
            "id": p["id"],
            "name": p["name"],
            "subsystem": p["subsystem"],
            "subsystem_num": p["subsystem_num"],
            "category": p["category"],
            "dimensions_mm": p["dimensions_mm"],
            "material": p["material"],
            "interface": p["interface"],
            "working_role": p["working_role"],
            "failure_prevented": p["failure_prevented"],
            "color_hex": p["color_hex"],
            "emissive_hex": p["emissive_hex"],
            "opacity": p["opacity"],
            "metallic": p["metallic"],
            "roughness": p["roughness"],
            "explode_vec": p["explode_vec"],
            "callout_anchor": p["callout_anchor"],
            "dynamic_role": p["dynamic_role"],
            "pivot": p["pivot"],
            "triangle_count": tri_count,
            "bbox_min": bmin,
            "bbox_max": bmax,
        }
        manifest_parts.append(meta)
        js_parts.append({**meta, "pos_b64": pos_b64, "nrm_b64": nrm_b64})

    manifest = {
        "project": "DFP-10 Adaptive & Secure Cold-Chain Monitoring System",
        "units": "millimeters",
        "part_count": len(manifest_parts),
        "total_triangles": total_tris,
        "files": [
            "DFP10_Complete_Assembly.stl",
            "DFP10_Complete_Assembly.obj",
            "Subsystem1_Sensor_Pod.stl",
            "Subsystem2_Docking_Cradle.stl",
            "Subsystem3_InCab_Gateway.stl",
            "Sensor_Pod_PCB_RevG.stl",
        ],
        "parts": manifest_parts,
    }
    with open(CAD_DIR / "cad_parts_manifest.json", "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=2)

    js_payload = json.dumps({"units": "mm", "total_triangles": total_tris, "parts": js_parts})
    with open(JS_DIR / "cad_parts_data.js", "w", encoding="utf-8") as f:
        f.write("// Auto-generated by generate_cad_models.py — Do not edit manually\n")
        f.write(f"window.DFP10_CAD_DATA = {js_payload};\n")

    print(f"Generated {len(parts)} CAD parts ({total_tris} triangles total) in {CAD_DIR}")
    print(f"Wrote WebGL2 bundle: {JS_DIR / 'cad_parts_data.js'} ({(JS_DIR / 'cad_parts_data.js').stat().st_size} bytes)")


if __name__ == "__main__":
    main()
