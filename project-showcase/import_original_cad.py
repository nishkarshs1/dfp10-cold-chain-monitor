# -*- coding: utf-8 -*-
"""
import_original_cad.py
Extracts the finalized Autodesk Fusion 360 3D CAD assembly directly from
`cad_model/design.f3d` (OGS scene graph + `stream_mesh_000` + Protein materials)
and exports:
  1. `project-showcase/js/cad_parts_data.js` (embedded Float32 base64 meshes + per-vertex RGB)
  2. `project-showcase/cad-models/cad_parts_manifest.json`
  3. Binary STL & Wavefront OBJ/MTL assemblies inside `project-showcase/cad-models/`

Strictly preserves the exact tessellated geometry, transforms, and Protein colors
from `cad_model/design.f3d`, while mapping bodies into interactive hardware parts.
"""

from __future__ import annotations

import base64
import io
import json
import math
import re
import struct
import zipfile
from pathlib import Path
from typing import Any

import numpy as np

SHOWCASE_DIR = Path(__file__).resolve().parent
ROOT_DIR = SHOWCASE_DIR.parent
F3D_PATH = ROOT_DIR / "cad_model" / "design.f3d"
CAD_OUT_DIR = SHOWCASE_DIR / "cad-models"
JS_OUT_PATH = SHOWCASE_DIR / "js" / "cad_parts_data.js"
MANIFEST_OUT_PATH = CAD_OUT_DIR / "cad_parts_manifest.json"

# Shift extracted Fusion assembly (mm) so Pod+Cradle sit left and Gateway sits right near origin
WORLD_OFFSET_MM = np.array([-125.0, 42.0, 0.0], dtype=np.float64)

GUID_RE = re.compile(
    rb"(?:[0-9A-Fa-f]\x00){8}-\x00(?:[0-9A-Fa-f]\x00){4}-\x00"
    rb"(?:[0-9A-Fa-f]\x00){4}-\x00(?:[0-9A-Fa-f]\x00){4}-\x00(?:[0-9A-Fa-f]\x00){12}"
)


def _u16_tok(text: str) -> bytes:
    return struct.pack("<I", len(text)) + text.encode("utf-16-le")


def _read_u16_str(buf: bytes, pos: int) -> tuple[str | None, int]:
    if pos + 4 > len(buf):
        return None, pos
    ln = struct.unpack_from("<I", buf, pos)[0]
    if 1 <= ln <= 120 and pos + 4 + ln * 2 <= len(buf):
        raw = buf[pos + 4 : pos + 4 + ln * 2]
        if all(raw[2 * k + 1] == 0 and 32 <= raw[2 * k] < 127 for k in range(ln)):
            return raw.decode("utf-16-le"), pos + 4 + ln * 2
    return None, pos


def _load_protein_materials(z: zipfile.ZipFile) -> dict[str, tuple[str, tuple[float, float, float, float]]]:
    """Read Autodesk Protein appearance colors (RGBA + Metal/Opaque/Transparent) by GUID."""
    prot_files = [n for n in z.namelist() if n.endswith(".protein")]
    if not prot_files:
        return {}
    pz = zipfile.ZipFile(io.BytesIO(z.read(prot_files[0])))
    inst_name = next(n for n in pz.namelist() if n.endswith("InstanceProperties.bin"))
    instp = pz.read(inst_name)

    materials: dict[str, tuple[str, tuple[float, float, float, float]]] = {}
    for m in re.finditer(rb"([0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12})_Post2015", instp):
        guid = m.group(1).decode("ascii")
        p2 = m.start()
        pre = instp[max(0, p2 - 45) : p2]
        if b"PrismMetal" in pre:
            schema = "Metal"
        elif b"PrismTransparent" in pre:
            schema = "Transparent"
        else:
            schema = "Opaque"

        chunk = instp[p2 : p2 + 260]
        anchor = chunk.find(b"BA5EE55E-9982-449B-9D66-9F036540E140")
        rgba = (0.72, 0.74, 0.78, 1.0)
        if anchor >= 0:
            for off in range(anchor + 36, len(chunk) - 32):
                vals = struct.unpack_from("<4d", chunk, off)
                if 0.05 <= vals[3] <= 1.0 and all(
                    0.0 <= c <= 1.0 and (c == 0.0 or c >= 1e-4) for c in vals[:3]
                ):
                    if vals[3] == 1.0 or schema == "Transparent":
                        rgba = tuple(float(c) for c in vals)  # type: ignore[assignment]
                        break
        materials[guid] = (schema, rgba)

    materials.setdefault("C3D27167-A925-496D-A2B1-B68F4DBF7133", ("Metal", (0.626, 0.626, 0.626, 1.0)))
    return materials


def _parse_f3d_active_bodies(f3d_path: Path) -> dict[int, dict[str, Any]]:
    """Decode active (visible) Fusion solids from OGS scene graph + stream_mesh_000."""
    with zipfile.ZipFile(f3d_path, "r") as z:
        world = z.read("FusionAssetName[Active]/OGS.BlobFolder/OGS/DefaultScene/world")
        mesh_bin = z.read("FusionAssetName[Active]/OGS.BlobFolder/OGS/DefaultScene/stream_mesh_000")
        mat_map = _load_protein_materials(z)

    # 1. Extract TransformAttribute 4x4 matrices mapped by GroupNode hex ID
    t_tok = _u16_tok("TransformAttribute")
    gn_transforms: dict[str, np.ndarray] = {}
    pos = 0
    while True:
        idx = world.find(t_tok, pos)
        if idx < 0:
            break
        end = idx + len(t_tok)
        mat_vals = struct.unpack_from("<16f", world, end + 5)
        for off in range(69, 86):
            gid, _ = _read_u16_str(world, end + off)
            if gid and gid.startswith("0x"):
                gn_transforms[gid] = np.array(mat_vals, dtype=np.float64).reshape((4, 4))
                break
        pos = end

    # 2. Extract hidden GroupNode occurrences via OverrideVisibilityAttribute
    ova_tok = _u16_tok("OverrideVisibilityAttribute")
    override_targets: set[str] = set()
    pos = 0
    while True:
        idx = world.find(ova_tok, pos)
        if idx < 0:
            break
        scan = idx + len(ova_tok)
        ids = []
        for k in range(180):
            gid, _ = _read_u16_str(world, scan + k)
            if gid and gid.startswith("0x"):
                ids.append(gid)
        if len(ids) >= 2:
            override_targets.add(ids[-1])
        pos = idx + len(ova_tok)

    # 3. Walk stack of ARenderList / SingleNodeWorld / WorldSerializerEndMark
    tokens = [
        "ARenderList",
        "SingleNodeWorld",
        "GroupNode",
        "WorldSerializerEndMark",
        "VisibilityAttribute",
        "Component",
        "Instance",
        "Body",
        "Faces",
        "Edges",
    ]
    events = []
    for name in tokens:
        tb = _u16_tok(name)
        p = 0
        while True:
            i = world.find(tb, p)
            if i < 0:
                break
            events.append((i, i + len(tb), name))
            p = i + len(tb)
    events.sort()

    face_tok = _u16_tok("Face")
    mesh_tok = _u16_tok("OgsSimpleMesh")
    vf_tok = _u16_tok("VertexFormat")
    ib_tok = _u16_tok("AIndexBuffer")
    prot_tok = _u16_tok("FProteinEffectAttribute")

    stack: list[dict[str, Any]] = []
    last_gn: str | None = None
    body_idx = 0
    bodies: dict[int, dict[str, Any]] = {}

    for idx, (start, end, nm) in enumerate(events):
        if nm == "GroupNode":
            last_gn, _ = _read_u16_str(world, end)
        elif nm in ("ARenderList", "SingleNodeWorld"):
            stack.append({"kind": nm, "gid": last_gn})
            last_gn = None
        elif nm == "WorldSerializerEndMark":
            if stack:
                stack.pop()
        elif nm != "Faces":
            continue
        else:
            faces_end = len(world)
            body_pos = len(world)
            for j in range(idx + 1, len(events)):
                nm2 = events[j][2]
                if faces_end == len(world) and nm2 in (
                    "VisibilityAttribute",
                    "Body",
                    "Edges",
                    "WorldSerializerEndMark",
                ):
                    faces_end = events[j][0]
                if nm2 == "Body":
                    body_pos = events[j][0]
                    break

            body_win = world[max(start, body_pos - 400) : body_pos]
            pm_body = body_win.rfind(prot_tok)
            body_guid = None
            if pm_body >= 0:
                gm = GUID_RE.search(body_win, pm_body)
                if gm:
                    body_guid = gm.group(0).decode("utf-16-le")

            pre_win = world[start : min(start + 450, faces_end)]
            pm_pre = pre_win.rfind(prot_tok)
            pre_guid = None
            if pm_pre >= 0:
                gm = GUID_RE.search(pre_win, pm_pre)
                if gm:
                    pre_guid = gm.group(0).decode("utf-16-le")

            fallback_guid = body_guid or pre_guid or "C3D27167-A925-496D-A2B1-B68F4DBF7133"

            chunk = world[start:faces_end]
            pos = 0
            tri_verts = []
            tri_norms = []
            mats_used: dict[str, int] = {}

            while True:
                fp = chunk.find(face_tok, pos)
                if fp < 0:
                    break
                nfp = chunk.find(face_tok, fp + 20)
                sub = chunk[fp : (nfp if nfp >= 0 else len(chunk))]
                mp = sub.find(mesh_tok)
                if mp >= 0:
                    vfp = sub.find(vf_tok, mp)
                    if vfp >= 0:
                        fln = struct.unpack_from("<I", sub, vfp + len(vf_tok))[0]
                        fid = sub[vfp + len(vf_tok) + 4 : vfp + len(vf_tok) + 4 + fln * 2].decode(
                            "utf-16-le", errors="ignore"
                        )
                        ibp = sub.find(ib_tok, vfp)
                        if ibp >= 0:
                            vo, vs, _ = struct.unpack_from("<IIB", sub, ibp - 9)
                            id_pos = ibp + len(ib_tok)
                            iln = struct.unpack_from("<I", sub, id_pos)[0]
                            io_, is_ = struct.unpack_from("<II", sub, id_pos + 4 + iln * 2 + 5)

                            mg = fallback_guid
                            if nfp >= 0:
                                gm = GUID_RE.search(sub, ibp)
                                if gm:
                                    mg = gm.group(0).decode("utf-16-le")

                            stride = 56 if fid in ("0x7088748b90", "0x71369d0110") else 32
                            nv, ni = vs // stride, is_ // 4
                            if nv > 0 and ni > 0:
                                verts = np.frombuffer(mesh_bin, dtype="<f4", count=nv * (stride // 4), offset=vo).reshape(
                                    (nv, stride // 4)
                                )
                                idxs = np.frombuffer(mesh_bin, dtype="<u4", count=ni, offset=io_)
                                if idxs.max() < nv:
                                    tri_verts.append(verts[idxs, :3].reshape((-1, 3, 3)))
                                    tri_norms.append(verts[idxs, 3:6].reshape((-1, 3, 3)))
                                    mats_used[mg] = mats_used.get(mg, 0) + (ni // 3)
                pos = fp + len(face_tok)

            if tri_verts:
                mat = np.eye(4, dtype=np.float64)
                gids = [fr["gid"] for fr in stack if fr["gid"]]
                for gid in reversed(gids):
                    if gid in gn_transforms:
                        mat = mat @ gn_transforms[gid]
                if not any(g in override_targets for g in gids):
                    tv = np.vstack(tri_verts)
                    tn = np.vstack(tri_norms)
                    flat_v = tv.reshape((-1, 3))
                    w_v = ((np.hstack([flat_v, np.ones((flat_v.shape[0], 1))]) @ mat)[:, :3] * 10.0) + WORLD_OFFSET_MM
                    rmat = mat[:3, :3]
                    w_n = tn.reshape((-1, 3)) @ np.linalg.inv(rmat).T
                    w_n = w_n / np.maximum(np.linalg.norm(w_n, axis=1, keepdims=True), 1e-8)

                    dom_guid = max(mats_used.items(), key=lambda kv: kv[1])[0]
                    schema, rgba = mat_map.get(dom_guid, ("Opaque", (0.72, 0.74, 0.78, 1.0)))
                    bodies[body_idx] = {
                        "tris": w_v.astype(np.float32).reshape((-1, 3, 3)),
                        "norms": w_n.astype(np.float32).reshape((-1, 3, 3)),
                        "schema": schema,
                        "rgba": rgba,
                    }
                body_idx += 1

    return bodies


def _make_frustum(p0: tuple[float, float, float], p1: tuple[float, float, float], r0: float, r1: float, segs: int = 32):
    a = np.asarray(p0, dtype=np.float64)
    b = np.asarray(p1, dtype=np.float64)
    axis = b - a
    z_dir = axis / np.linalg.norm(axis)
    ref = np.array([0.0, 1.0, 0.0]) if abs(z_dir[1]) < 0.9 else np.array([1.0, 0.0, 0.0])
    x_dir = np.cross(ref, z_dir)
    x_dir /= np.linalg.norm(x_dir)
    y_dir = np.cross(z_dir, x_dir)

    ring0, ring1 = [], []
    for i in range(segs):
        ang = 2.0 * math.pi * i / segs
        u = math.cos(ang) * x_dir + math.sin(ang) * y_dir
        ring0.append(tuple((a + r0 * u).tolist()))
        ring1.append(tuple((b + r1 * u).tolist()))

    pa, pb = tuple(a.tolist()), tuple(b.tolist())
    tris = []
    for i in range(segs):
        j = (i + 1) % segs
        tris.append((pa, ring0[j], ring0[i]))
        tris.append((pb, ring1[i], ring1[j]))
        tris.append((ring0[i], ring0[j], ring1[j]))
        tris.append((ring0[i], ring1[j], ring1[i]))
    return np.asarray(tris, dtype=np.float32)


def _make_box(cx: float, cy: float, cz: float, sx: float, sy: float, sz: float) -> np.ndarray:
    hx, hy, hz = sx * 0.5, sy * 0.5, sz * 0.5
    x0, x1, y0, y1, z0, z1 = cx - hx, cx + hx, cy - hy, cy + hy, cz - hz, cz + hz
    tris = [
        ((x0, y0, z1), (x1, y0, z1), (x1, y1, z1)), ((x0, y0, z1), (x1, y1, z1), (x0, y1, z1)),
        ((x1, y0, z0), (x0, y0, z0), (x0, y1, z0)), ((x1, y0, z0), (x0, y1, z0), (x1, y1, z0)),
        ((x1, y0, z1), (x1, y0, z0), (x1, y1, z0)), ((x1, y0, z1), (x1, y1, z0), (x1, y1, z1)),
        ((x0, y0, z0), (x0, y0, z1), (x0, y1, z1)), ((x0, y0, z0), (x0, y1, z1), (x0, y1, z0)),
        ((x0, y1, z1), (x1, y1, z1), (x1, y1, z0)), ((x0, y1, z1), (x1, y1, z0), (x0, y1, z0)),
        ((x0, y0, z0), (x1, y0, z0), (x1, y0, z1)), ((x0, y0, z0), (x1, y0, z1), (x0, y0, z1)),
    ]
    return np.asarray(tris, dtype=np.float32)


def _compute_flat_normals(tris: np.ndarray) -> np.ndarray:
    v0 = tris[:, 0, :]
    e1 = tris[:, 1, :] - v0
    e2 = tris[:, 2, :] - v0
    n = np.cross(e1, e2)
    lens = np.linalg.norm(n, axis=1, keepdims=True)
    n = np.where(lens > 1e-8, n / np.maximum(lens, 1e-8), np.array([[0.0, 0.0, 1.0]], dtype=np.float32))
    return np.repeat(n[:, None, :], 3, axis=1).astype(np.float32)


def _rgb_to_hex(rgb: tuple[float, float, float]) -> str:
    return "#{:02x}{:02x}{:02x}".format(
        int(max(0, min(255, round(rgb[0] * 255)))),
        int(max(0, min(255, round(rgb[1] * 255)))),
        int(max(0, min(255, round(rgb[2] * 255)))),
    )


def _b64(arr: np.ndarray) -> str:
    return base64.b64encode(arr.astype(np.float32).tobytes()).decode("ascii")


def _write_binary_stl(path: Path, part_tris: list[np.ndarray], header_text: str) -> None:
    all_tris = np.concatenate(part_tris, axis=0)
    norms = _compute_flat_normals(all_tris)[:, 0, :]
    with path.open("wb") as f:
        hdr = header_text.encode("ascii", "ignore")[:80].ljust(80, b" ")
        f.write(hdr)
        f.write(struct.pack("<I", len(all_tris)))
        for idx in range(len(all_tris)):
            f.write(struct.pack("<3f", *norms[idx]))
            for vi in range(3):
                f.write(struct.pack("<3f", *all_tris[idx, vi]))
            f.write(struct.pack("<H", 0))


def _write_obj_and_mtl(obj_path: Path, mtl_path: Path, items: list[dict[str, Any]]) -> None:
    with mtl_path.open("w", encoding="utf-8") as mf:
        mf.write("# DFP-10 Original Fusion 360 Materials\n")
        seen = set()
        for it in items:
            if it["id"] in seen:
                continue
            seen.add(it["id"])
            h = it["color_hex"].lstrip("#")
            r, g, b = int(h[0:2], 16) / 255.0, int(h[2:4], 16) / 255.0, int(h[4:6], 16) / 255.0
            mf.write(f"newmtl mat_{it['id']}\nKd {r:.3f} {g:.3f} {b:.3f}\nd {it['opacity']:.2f}\n\n")

    with obj_path.open("w", encoding="utf-8") as of:
        of.write(f"# DFP-10 Original Fusion 360 CAD Assembly ({mtl_path.name})\nmtllib {mtl_path.name}\n")
        v_off = 1
        for it in items:
            of.write(f"o {it['id']}\nusemtl mat_{it['id']}\n")
            verts = it["_tris"].reshape((-1, 3))
            norms = it["_norms"].reshape((-1, 3))
            for vx, vy, vz in verts:
                of.write(f"v {vx:.4f} {vy:.4f} {vz:.4f}\n")
            for nx, ny, nz in norms:
                of.write(f"vn {nx:.4f} {ny:.4f} {nz:.4f}\n")
            for t in range(len(it["_tris"])):
                i0, i1, i2 = v_off + t * 3, v_off + t * 3 + 1, v_off + t * 3 + 2
                of.write(f"f {i0}//{i0} {i1}//{i1} {i2}//{i2}\n")
            v_off += len(verts)


def build_all() -> None:
    if not F3D_PATH.exists():
        raise FileNotFoundError(f"Missing original CAD archive: {F3D_PATH}")

    bodies = _parse_f3d_active_bodies(F3D_PATH)
    assert len(bodies) == 80, f"Expected 80 active Fusion bodies, found {len(bodies)}"

    # Hinge pivot = exact center of Fusion stainless hinge pin body B120
    b120 = bodies[120]["tris"].reshape((-1, 3))
    hinge_pivot = ((b120.min(axis=0) + b120.max(axis=0)) * 0.5).round(2).tolist()

    def build_group_spec(
        pid: str,
        name: str,
        sub_num: int,
        category: str,
        body_ids: list[int],
        material: str,
        interface: str,
        working_role: str,
        failure_prevented: str,
        explode_vec: list[float],
        dynamic_role: str,
        *,
        dim_override: str | None = None,
        color_override: str | None = None,
        emissive_hex: str = "#000000",
        opacity: float = 1.0,
        metallic_override: float | None = None,
        roughness_override: float | None = None,
        pivot: list[float] | None = None,
        anchor_override: list[float] | None = None,
        synthetic_tris: np.ndarray | None = None,
    ) -> dict[str, Any]:
        if synthetic_tris is not None:
            tris = synthetic_tris
            norms = _compute_flat_normals(tris)
            rgb = tuple(int(color_override.lstrip("#")[i : i + 2], 16) / 255.0 for i in (0, 2, 4))  # type: ignore[union-attr]
            cols = np.broadcast_to(np.asarray(rgb, dtype=np.float32), tris.shape).copy()
            schema = "Opaque"
            color_hex = color_override or "#94a3b8"
        else:
            t_list, n_list, c_list = [], [], []
            dom_tris = -1
            dom_rgb = (0.7, 0.72, 0.75)
            schema = "Opaque"
            for bid in body_ids:
                b = bodies[bid]
                bt = b["tris"]
                bn = b["norms"]
                brgb = b["rgba"][:3]
                t_list.append(bt)
                n_list.append(bn)
                c_list.append(np.broadcast_to(np.asarray(brgb, dtype=np.float32), bt.shape).copy())
                if len(bt) > dom_tris:
                    dom_tris = len(bt)
                    dom_rgb = brgb
                    schema = b["schema"]
            tris = np.concatenate(t_list, axis=0)
            norms = np.concatenate(n_list, axis=0)
            cols = np.concatenate(c_list, axis=0)
            color_hex = color_override or _rgb_to_hex(dom_rgb)

        pts = tris.reshape((-1, 3))
        bmin = pts.min(axis=0).round(2).tolist()
        bmax = pts.max(axis=0).round(2).tolist()
        dims = [round(bmax[k] - bmin[k], 1) for k in range(3)]
        sub_label = {
            1: "Subsystem 1 · Detachable Sensor Pod",
            2: "Subsystem 2 · Universal Docking Cradle",
            3: "Subsystem 3 · In-Cab Telematics Gateway",
        }[sub_num]

        anchor = anchor_override or [
            round((bmin[0] + bmax[0]) * 0.5, 2),
            round((bmin[1] + bmax[1]) * 0.5, 2),
            round((bmin[2] + bmax[2]) * 0.5, 2),
        ]
        metallic = metallic_override if metallic_override is not None else (0.78 if schema == "Metal" else 0.10)
        roughness = roughness_override if roughness_override is not None else (0.28 if schema == "Metal" else 0.44)

        return {
            "id": pid,
            "name": name,
            "subsystem": sub_label,
            "subsystem_num": sub_num,
            "category": category,
            "dimensions_mm": dim_override or f"{dims[0]} × {dims[1]} × {dims[2]} mm (Original Fusion CAD)",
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
            "callout_anchor": anchor,
            "dynamic_role": dynamic_role,
            "pivot": pivot,
            "triangle_count": int(len(tris)),
            "bbox_min": bmin,
            "bbox_max": bmax,
            "has_vert_colors": True,
            "_tris": tris,
            "_norms": norms,
            "_cols": cols,
        }

    # Build MLX90614 downward optical cone anchored beneath Pod B097 / bottom sensing window
    mlx_pts = bodies[97]["tris"].reshape((-1, 3))
    mlx_cx = float((mlx_pts[:, 0].min() + mlx_pts[:, 0].max()) * 0.5)
    pod_bot_y = float(bodies[65]["tris"].reshape((-1, 3))[:, 1].min())
    cone_top_y = pod_bot_y + 2.0
    cone_bot_y = cone_top_y - 38.0
    cone_tris = _make_frustum((mlx_cx, cone_top_y, 2.0), (mlx_cx, cone_bot_y, 2.0), 4.5, 16.5, segs=32)

    # Rear Trailer / Reefer Wall plane right behind 3M VHB + Omron D2F-01L plunger
    vhb_zmin = float(bodies[121]["tris"].reshape((-1, 3))[:, 2].min())
    wall_tris = _make_box(-73.0, 8.0, vhb_zmin - 4.2, 260.0, 195.0, 6.0)

    specs: list[dict[str, Any]] = [
        # --- SUBSYSTEM 1: DETACHABLE SENSOR POD ---
        build_group_spec(
            "POD-LID", "Solid Sealed IP66 Front Lid", 1, "Enclosure", [66],
            "Polycarbonate (PC) · Fusion Assembly", "6× M3 Captive Fasteners + Perimeter Gasket",
            "Hermetically seals the front of the Pod against washdown, condensation, and ice ingress. Solid face with strictly 4 sealed optical apertures for D1–D4 light pipes (no e-ink/NFC).",
            "Eliminates fragile e-paper screen breakage, bezel moisture leaks, and NFC coil failures.",
            [0.0, 0.0, 68.0], "pod_shell",
        ),
        build_group_spec(
            "POD-LED-D1", "D1 FAST Light Pipe + SMD LED (Red)", 1, "Visual Indicator", [68, 103],
            "Optical Acrylic Pipe + SMD LED", "ESP32-S3 GPIO Indicator",
            "Indicates FAST mode (high-frequency excursion sampling or active alarm).",
            "Delivers instant dock-side visual diagnostics through a sealed front face.",
            [0.0, 0.0, 48.0], "pod_leds", color_override="#ef4444", emissive_hex="#991b1b", opacity=0.95, roughness_override=0.2,
        ),
        build_group_spec(
            "POD-LED-D2", "D2 PRODUCT Light Pipe + SMD LED (Green)", 1, "Visual Indicator", [69, 104],
            "Optical Acrylic Pipe + SMD LED", "ESP32-S3 GPIO Indicator",
            "Indicates nominal PRODUCT cold-chain monitoring state.",
            "Confirms active compliant monitoring without needing a local screen.",
            [0.0, 0.0, 48.0], "pod_leds", color_override="#22c55e", emissive_hex="#15803d", opacity=0.95, roughness_override=0.2,
        ),
        build_group_spec(
            "POD-LED-D3", "D3 CHECK Light Pipe + SMD LED (Amber)", 1, "Visual Indicator", [70, 105],
            "Optical Acrylic Pipe + SMD LED", "ESP32-S3 GPIO Indicator",
            "Indicates CHECK diagnostic mode, undocked LORA_433 battery telemetry, or W25Q128 replay sync.",
            "Alerts dock operators to inspect pending flash replay or warning thresholds.",
            [0.0, 0.0, 48.0], "pod_leds", color_override="#f59e0b", emissive_hex="#b45309", opacity=0.95, roughness_override=0.2,
        ),
        build_group_spec(
            "POD-LED-D4", "D4 POWER Light Pipe + SMD LED (Blue)", 1, "Visual Indicator", [71, 106],
            "Optical Acrylic Pipe + SMD LED", "Power Rail & TPS63020 Monitor",
            "Steady blue on docked passive Cradle +5 V rail; pulses periodically on ER14505 battery.",
            "Confirms power continuity across docked vs detached transport.",
            [0.0, 0.0, 48.0], "pod_leds", color_override="#38bdf8", emissive_hex="#0369a1", opacity=0.95, roughness_override=0.2,
        ),
        build_group_spec(
            "POD-SCREWS", "6+2 Captive Stainless Fasteners", 1, "Hardware Fasteners", [80, 81, 82, 83, 84, 85, 86, 87],
            "304 Stainless Steel", "Threaded Brass Inserts in Pod Shell",
            "Secures the sealed Polycarbonate Lid evenly around the IP66 O-ring perimeter.",
            "Maintains uniform gasket compression under sub-zero thermal cycling and vibration.",
            [0.0, 0.0, 96.0], "pod_shell",
        ),
        build_group_spec(
            "POD-GASKET", "IP66 Silicone Perimeter O-Ring", 1, "Environmental Seal", [67],
            "Low-Temp Fluoro-Silicone Elastomer", "Perimeter Gland Channel",
            "Compresses between the Pod Lid and Rear Shell to maintain IP66 ingress sealing.",
            "Prevents frost, brine, and pressure-wash intrusion into the sensor electronics.",
            [0.0, 0.0, 44.0], "pod_shell",
        ),
        build_group_spec(
            "POD-SHELL", "Rear Polycarbonate Enclosure Shell", 1, "Enclosure", [65],
            "Matte Black Polycarbonate (PC)", "Keyed Cradle Rails & Rear Pogo Recess",
            "Houses the Rev G PCB, keyed Cradle guide lugs, bottom sensor apertures, and rear pogo contact pocket.",
            "Provides rigid mechanical keying and environmental protection inside the cargo hold.",
            [0.0, 0.0, -34.0], "pod_shell",
        ),
        build_group_spec(
            "POD-VENT", "Bottom Sensor Aperture / ePTFE Vent Gland", 1, "Environmental Port", [79],
            "IP66 Polyamide Housing + ePTFE Membrane", "Threaded Bottom Shell Port",
            "Allows ambient cargo air and VOC molecules to reach bottom-ported SHT31 & SGP40 while blocking liquid water.",
            "Prevents condensation buildup and sensor drowning during washdown cycles.",
            [0.0, -28.0, -12.0], "pod_shell",
        ),
        build_group_spec(
            "POD-PCB", "Custom Rev G PCB (1.5 mm Thermal Slot) + Stand-offs", 1, "Electronics / PCB", [92, 88, 89, 90, 91],
            "1.6 mm FR4 Matte Green + Solder Mask", "4× Corner Stand-offs + Milled Thermal Isolation Slot",
            "2-layer PCB integrating ESP32-S3, bottom-ported sensors, ATECC608C, W25Q128, and a 1.5 mm milled thermal slot isolating SHT31 from hot components.",
            "Prevents SGP40 MOx micro-hotplate and PMIC heat from skewing ambient SHT31 accuracy.",
            [0.0, 0.0, 0.0], "pod_core",
        ),
        build_group_spec(
            "POD-MCU", "ESP32-S3-WROOM-1-N8 Host MCU", 1, "Compute & Wireless", [93, 94],
            "PCB Module + Stamped RF Shield", "16 MB Flash + 8 MB PSRAM · SX1262/78 433 MHz LoRa",
            "Runs Sensirion Gas Index compensation, thermos-fraud delta checks, ATECC608C signing, W25Q128 buffering, and sole 433 MHz LoRa TX uplink.",
            "Enables sub-zero telemetry & tamper TX directly to Gateway whether docked or undocked.",
            [0.0, 0.0, 22.0], "pod_core",
        ),
        build_group_spec(
            "POD-SHT31", "SHT31 Ambient Temp & RH Sensor", 1, "Environmental Sensor", [95],
            "Sensirion DFN-8 on Isolated PCB Island", "I2C 0x44 · -40..+125 °C & %RH",
            "Measures chilled cargo air across the 1.5 mm milled thermal slot and feeds live temp/RH compensation to SGP40.",
            "Eliminates internal PCB self-heating offset on precision cold-chain air measurements.",
            [-14.0, -10.0, 20.0], "pod_core",
        ),
        build_group_spec(
            "POD-SGP40", "SGP40 MOx VOC Gas Sensor", 1, "Spoilage / Leak Sensor", [96],
            "Sensirion DFN-4 MOx Hotplate Sensor", "I2C 0x59 · Gas Index 1–500",
            "Detects biogenic amines, ethylene ripening bursts, or ammonia/refrigerant leaks inside the cargo hold.",
            "Catches cargo spoilage hours before bulk temperature rise occurs.",
            [14.0, -10.0, 20.0], "pod_core",
        ),
        build_group_spec(
            "POD-MLX90614", "MLX90614ESF Downward 35° IR Pyrometer", 1, "Anti-Fraud IR Pyrometer", [97],
            "TO-39 Metal Can + Germanium IR Window", "I2C 0x5A · Underside 35° FOV",
            "Continuously measures real cargo surface temperature; divergence |SHT31 - MLX90614| > 4.5 °C flags thermos/cup spoofing.",
            "Stops physical sensor tampering where attackers pack ice around the probe.",
            [0.0, -18.0, -14.0], "pod_core",
        ),
        build_group_spec(
            "POD-IR-FOV", "35° Narrow-FOV IR Sensing Cone (Visual)", 1, "Visual Aid", [],
            "Optical Field-of-View Aid (35° Cone)", "MLX90614ESF Downward Inspection Zone",
            "Visualizes the 35° narrow optical cone inspecting the cargo/pallet surface beneath the Pod.",
            "Highlights how ambient-vs-IR comparison defeats concealed thermos spoofing.",
            [0.0, -18.0, -14.0], "ir_cone",
            dim_override="35° Optical Cone beneath MLX90614", color_override="#e11d48", emissive_hex="#be123c", opacity=0.36, synthetic_tris=cone_tris,
        ),
        build_group_spec(
            "POD-ADXL345", "ADXL345 3-Axis Shock & Tilt Accelerometer", 1, "Inertial / Tamper Sensor", [98],
            "LGA-14 MEMS Inertial Sensor", "I2C/SPI + Hardware Wake Interrupt",
            "Logs high-g impacts, carton drops, orientation tilt anomalies, and motion wake events.",
            "Establishes shock custody alongside rough-road vibration tolerance.",
            [6.0, 6.0, 20.0], "pod_core",
        ),
        build_group_spec(
            "POD-ATECC608C", "ATECC608C Hardware Crypto Element", 1, "Hardware Security", [101],
            "SOIC-8 Secure Cryptographic Element", "I2C 0x60 · NIST P-256 ECDSA + SHA-256",
            "Signs every 76-byte telemetry & hash-linked record with hardware-locked ECDSA-P256 keys (zero key extraction).",
            "Prevents packet spoofing, MITM tampering, and log truncation attacks.",
            [-8.0, 10.0, 20.0], "pod_core",
        ),
        build_group_spec(
            "POD-W25Q128", "W25Q128 16 MB SPI NOR Flash Ring Buffer", 1, "Non-Volatile Storage", [102],
            "SOIC-8/WSON-8 Non-Volatile NOR Flash", "High-Speed SPI (128 Mbit / 16 MB)",
            "Stores hash-chained signed records offline during RF dropouts or detached transport, replaying chronologically upon re-dock.",
            "Replaces failure-prone removable MicroSD slots with zero-gap audit retention.",
            [-2.0, 12.0, 20.0], "pod_core",
        ),
        build_group_spec(
            "POD-PWR", "ER14505 + TPS63020 + 5.5 V Supercap Power Stage", 1, "Sub-Zero Power System", [99, 100, 107, 108, 109, 110],
            "3.6 V AA Li-SOCl2 (-55 °C) + Buck-Boost + EDLC", "Auto Switchover (+5 V Pogo <-> Primary Cells)",
            "Reduces battery draw when passive Cradle +5 V is present and uses 5.5 V supercap to buffer 433 MHz LoRa TX & MOx spikes at deep-freeze temperatures.",
            "Prevents voltage brownout resets in sub-zero Li-SOCl2 cells during 433 MHz LoRa RF bursts.",
            [0.0, -8.0, 24.0], "pod_core",
        ),
        build_group_spec(
            "POD-POGO-PADS", "Rear 4-Pin Gold Pogo Contact Pads", 1, "Electrical Interface", [111, 112, 113, 114, 115, 116, 117, 118],
            "ENIG Gold Contacts + Through-PCB Brass Pins", "Passive 4-Pin @ 2.54 mm (+5V, GND, DOCK_DET, D2F_SENSE)",
            "Receives +5 V dock power and rear Omron D2F-01L wall-pry state from the passive Cradle into the Pod (zero UART/Gateway wires).",
            "Powers continuous LoRa monitoring without charging Li-SOCl2 cells and relays Cradle pry alerts directly into Pod firmware.",
            [0.0, 0.0, -24.0], "pod_core",
        ),

        # --- SUBSYSTEM 2: STATIONARY UNIVERSAL DOCKING CRADLE ---
        build_group_spec(
            "CRD-CHASSIS", "Open-Frame Cradle Chassis & Keyed Rails", 2, "Mechanical Chassis", [119],
            "Injection-Molded / CNC Polycarbonate", "Keyed Side Guide Rails + Open Bottom Window",
            "Mechanically guides and retains the Pod against trailer walls while keeping rear pogo pins and bottom sensor ports unobstructed.",
            "Ensures blind single-handed Pod docking without pin bending or airflow blockage.",
            [0.0, 0.0, -76.0], "cradle_body",
        ),
        build_group_spec(
            "CRD-FLAP", "Cobalt Blue Hinged Top Flap (0°/105°) + Zip-Tie Eyelet", 2, "Passive Retention", [148],
            "High-Impact Polycarbonate (Cobalt Blue)", "0° Locked / 105° Open + Side Zip-Tie Seal Eyelet",
            "Purely mechanical vibration-proof retention replacing frozen solenoids/servos; accepts optional tamper-evident cable ties.",
            "Eliminates active actuator lock-jamming failures while securing the Pod on rough roads.",
            [0.0, 44.0, -68.0], "cradle_flap", pivot=hinge_pivot,
        ),
        build_group_spec(
            "CRD-HINGE-PIN", "Retaining Flap Stainless Hinge Pin", 2, "Mechanical Hardware", [120],
            "304 Stainless Steel Dowel Pin", "Top Cradle Knuckle Pivot Axis",
            "Forms the mechanical hinge axis allowing 0° to 105° retaining flap actuation.",
            "Guarantees corrosion-free top-flap articulation inside damp reefers.",
            [0.0, 12.0, -76.0], "cradle_body",
        ),
        build_group_spec(
            "CRD-VHB", "3M VHB Sub-Zero Mounting Foam Plate", 2, "Zero-Drill Mount", [121],
            "3M VHB Acrylic Foam Pad / Backplate", "Rear Trailer Wall Bond + Inspection Windows",
            "Bonds Cradle flush onto refrigerated FRP/stainless walls without drilling thermal insulation voids.",
            "Preserves reefer wall R-value and enables rapid retrofit installation.",
            [0.0, 0.0, -108.0], "cradle_body",
        ),
        build_group_spec(
            "CRD-ETRACK", "Dual Spring-Steel E-Track Cargo Clips", 2, "Zero-Drill Mount", [122, 123, 124, 125],
            "Zinc-Plated Spring Steel Brackets", "Standard Logistic E-Track Rails",
            "Provides optional mechanical tool-free anchoring onto standard trailer E-Track slotted rails.",
            "Prevents shear peeling under heavy payload vibration.",
            [0.0, 0.0, -96.0], "cradle_body",
        ),
        build_group_spec(
            "CRD-D2F01L", "Omron D2F-01L Wall-Contact Tamper Switch + Plunger", 2, "Detect-Only Anti-Tamper", [126, 127],
            "Switch Housing + Brass 1.5 mm Wall Plunger", "Passive Wall Switch Wired to Pod Pogo Contact Only",
            "Plunger protrudes behind the 3M VHB plane; prying Cradle > 1.5 mm signals Pod over pogo sense, and Pod transmits signed CRADLE_WALL_PRY SOS over 433 MHz LoRa to Gateway.",
            "Provides instant physical pry-off detection into Pod without any active Cradle radio or Gateway cable.",
            [0.0, -8.0, -124.0], "tamper_plunger",
        ),
        build_group_spec(
            "CRD-POGO-PINS", "4-Pin Gold Spring Pogo Pin Header", 2, "Passive Power & Tamper Contact", [128, 129, 130, 131, 132, 133, 134, 135],
            "Gold-Plated Brass Spring Pins", "Passive 4-Pin @ 2.54 mm (+5V, GND, DOCK_DET, D2F_SENSE)",
            "Delivers passive +5 V dock power and D2F-01L wall-pry sense into Pod when mated; Cradle sends nothing to Gateway or Cloud.",
            "Keeps Cradle completely passive with zero telemetry transmitters or long trailer UART cables.",
            [0.0, 0.0, -76.0], "cradle_body",
        ),
        build_group_spec(
            "ENV-WALL", "Reefer Cargo Wall Plane (Context Reference)", 2, "Context Reference", [],
            "FRP / Stainless Insulated Trailer Wall", "Flush Reference behind 3M VHB & D2F-01L Plunger",
            "Shows how the Cradle rests flush against the trailer wall so prying breaks wall contact on the rear D2F-01L plunger.",
            "Demonstrates zero-drill flush mounting and instant wall-pry separation.",
            [0.0, 0.0, -148.0], "env_wall",
            dim_override="260.0 × 195.0 × 6.0 mm Context Plane", color_override="#cbd5e1", opacity=0.45, roughness_override=0.8, synthetic_tris=wall_tris,
        ),

        # --- SUBSYSTEM 3: IN-CAB TELEMATICS GATEWAY ---
        build_group_spec(
            "GW-CASE-LID", "Gateway ABS Front Cover Lid", 3, "Enclosure", [137],
            "Matte Black Flame-Retardant ABS", "Removable Cover + 5-Hole Speaker Grille + RGB Port",
            "Protects Gateway electronics with acoustically vented piezo buzzer holes and translucent RGB light pipe aperture.",
            "Directs 85 dB cab audio alert clearly toward the driver while shielding wiring.",
            [0.0, 0.0, 48.0], "gw_shell",
        ),
        build_group_spec(
            "GW-CASE-BASE", "Gateway ABS Enclosure Base", 3, "Enclosure", [136],
            "Matte Black ABS + SMA Bulkhead Port", "Dash / Cab Wall Mount + Harness Pass-Through",
            "Houses Gateway main PCB, SMA bulkhead boss, and vehicle 12/24 V + Cradle wiring glands.",
            "Isolates cab electronics from dash vibration and 24 V transients.",
            [0.0, 0.0, -42.0], "gw_shell",
        ),
        build_group_spec(
            "GW-MCU", "Gateway Main PCB + ESP32-WROOM-32D", 3, "Compute & Wireless", [138, 139],
            "1.6 mm FR4 Green PCB + ESP32-WROOM-32D", "SX1262/78 LoRa SPI + GPS UART + LTE AT Modem",
            "Receives signed 433 MHz LoRa frames strictly from the Sensor Pod (docked, undocked, or wall-pry), appends GPS, drives cab alerts, and queues LTE uploads.",
            "Decouples power-hungry cellular/GPS uplinks from battery-powered cargo Pod.",
            [0.0, 0.0, 0.0], "gw_core",
        ),
        build_group_spec(
            "GW-LORA", "SX1262/78 433 MHz LoRa + SMA Whip Antenna", 3, "Primary Sub-GHz Pod Receiver", [140, 76, 77, 78],
            "SPI LoRa Module + Brass SMA + 433 MHz Rubber Whip", "SPI Transceiver + External SMA Coax",
            "Primary 433 MHz LoRa uplink receiver from Sensor Pod to In-Cab Gateway across metallic trailer bulkheads (only Pod-to-Gateway link).",
            "Delivers reliable through-reefer sub-GHz telemetry & wall-pry SOS with zero Cradle wiring.",
            [-12.0, 18.0, 14.0], "gw_core",
        ),
        build_group_spec(
            "GW-CELL", "A7672S / SIM7080G Cellular Modem", 3, "Cloud Uplink", [141],
            "LTE Cat-1 / NB-IoT / GNSS LGA Module", "UART AT-Commands · HTTPS/MQTT Upload",
            "Streams signed 184-byte Gateway envelopes and real-time wall-pry alarms to the cloud API.",
            "Eliminates dead-zone telemetry blackouts via carrier fallback and retry queues.",
            [14.0, -12.0, 20.0], "gw_core",
        ),
        build_group_spec(
            "GW-GPS", "Active GPS Ceramic Patch Antenna (25×25 mm)", 3, "GNSS Positioning", [142],
            "High-Gain Ceramic Dielectric Patch", "GNSS L1 Active Feed",
            "Stamps every frame with live latitude, longitude, satellite count, and accurate UTC epoch time.",
            "Provides forensic geolocation for every tamper event without needing an external DS3231 RTC on the Pod.",
            [14.0, 12.0, 22.0], "gw_core",
        ),
        build_group_spec(
            "GW-BUCK", "MP1584 (9–36 V) Vehicle DC-DC Buck Stage", 3, "Vehicle Power Stage", [143],
            "Wide-Input Step-Down Converter PCB", "9–36 V Truck Battery -> Regulated +5 V Rail",
            "Converts noisy 12 V / 24 V automotive alternator rails into clean +5 V for cab Gateway electronics.",
            "Protects sensitive RF & logic rails from truck alternator load-dump spikes.",
            [0.0, -16.0, 20.0], "gw_core",
        ),
        build_group_spec(
            "GW-BUZZER", "85 dB Piezo Cab Alert Buzzer", 3, "Driver Alert UI", [144],
            "Active Piezoelectric Transducer (Blue Housing)", "PWM Alert Driver (85 dB @ 10 cm)",
            "Sounds unmistakable audible warnings in the vehicle cab upon wall-pry tamper, Pod undock, or cold-chain excursion.",
            "Prevents drivers from ignoring silent dashboard warnings during transit.",
            [-16.0, -14.0, 26.0], "gw_buzzer",
        ),
        build_group_spec(
            "GW-RGB", "Cab RGB Status LED Indicator", 3, "Driver Alert UI", [145],
            "Tricolor Optical Diffuser Pipe", "ESP32-WROOM-32D PWM RGB",
            "Shows green (compliant docked), amber (undocked LoRa battery or VOC warning), or flashing red (excursion/CRADLE_WALL_PRY SOS).",
            "Gives drivers zero-glare glanceable status aligned with lid light port.",
            [18.0, 0.0, 24.0], "gw_rgb",
        ),
        build_group_spec(
            "GW-HARNESS", "5.08 mm Vehicle Power Input Block", 3, "Vehicle Power Input", [146],
            "High-Current Screw Terminal Block", "9-36 V Truck Battery / Cab Alternator In",
            "Routes vehicle 12/24 V DC power into the In-Cab Gateway (passive Cradle has zero communication wires to Gateway).",
            "Withstands heavy cab vibration on power input without fragile cargo-wall data harnesses.",
            [-22.0, -14.0, 20.0], "gw_core",
        ),
        build_group_spec(
            "GW-FPC", "10-Pin FPC Expansion Header", 3, "Diagnostic / Expansion", [147],
            "ZIF Fine-Pitch Ribbon Connector", "Reserved Accessory / Debug I/O",
            "Reserved diagnostic and accessory expansion interface on Gateway PCB.",
            "Supports future cab display or CAN/J1939 vehicle bus expansion without PCB respin.",
            [8.0, 0.0, 18.0], "gw_core",
        ),
    ]

    CAD_OUT_DIR.mkdir(parents=True, exist_ok=True)
    JS_OUT_PATH.parent.mkdir(parents=True, exist_ok=True)

    # Export downloadable STL / OBJ / MTL files strictly from real extracted Fusion solids
    real_parts = [s for s in specs if s["_tris"] is not None and s["id"] not in ("POD-IR-FOV", "ENV-WALL")]
    _write_binary_stl(CAD_OUT_DIR / "DFP10_Complete_Assembly.stl", [p["_tris"] for p in real_parts], "DFP-10 Original Fusion 360 Complete Assembly (mm)")
    _write_obj_and_mtl(CAD_OUT_DIR / "DFP10_Complete_Assembly.obj", CAD_OUT_DIR / "DFP10_Complete_Assembly.mtl", real_parts)
    _write_binary_stl(CAD_OUT_DIR / "Subsystem1_Sensor_Pod.stl", [p["_tris"] for p in real_parts if p["subsystem_num"] == 1], "DFP-10 Subsystem 1 Sensor Pod (mm)")
    _write_binary_stl(CAD_OUT_DIR / "Subsystem2_Docking_Cradle.stl", [p["_tris"] for p in real_parts if p["subsystem_num"] == 2], "DFP-10 Subsystem 2 Docking Cradle (mm)")
    _write_binary_stl(CAD_OUT_DIR / "Subsystem3_InCab_Gateway.stl", [p["_tris"] for p in real_parts if p["subsystem_num"] == 3], "DFP-10 Subsystem 3 In-Cab Gateway (mm)")
    _write_binary_stl(
        CAD_OUT_DIR / "Sensor_Pod_PCB_RevG.stl",
        [p["_tris"] for p in real_parts if p["subsystem_num"] == 1 and p["dynamic_role"] == "pod_core"],
        "DFP-10 Sensor Pod PCB Rev G (mm)",
    )

    total_tris = sum(p["triangle_count"] for p in specs)
    manifest_parts = []
    js_parts = []
    for p in specs:
        base_meta = {k: v for k, v in p.items() if not k.startswith("_")}
        manifest_parts.append(base_meta)
        js_entry = dict(base_meta)
        js_entry["pos_b64"] = _b64(p["_tris"])
        js_entry["nrm_b64"] = _b64(p["_norms"])
        js_entry["col_b64"] = _b64(p["_cols"])
        js_parts.append(js_entry)

    manifest = {
        "project": "DFP-10 Adaptive & Secure Cold-Chain Monitoring System",
        "source_cad": "cad_model/design.f3d",
        "units": "millimeters",
        "part_count": len(manifest_parts),
        "total_triangles": total_tris,
        "hinge_pivot_mm": hinge_pivot,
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
    MANIFEST_OUT_PATH.write_text(json.dumps(manifest, indent=2), encoding="utf-8")

    js_payload = json.dumps({"units": "mm", "source": "design.f3d", "total_triangles": total_tris, "parts": js_parts})
    JS_OUT_PATH.write_text(
        "// Auto-generated from cad_model/design.f3d (original Autodesk Fusion CAD)\n"
        f"window.DFP10_CAD_DATA = {js_payload};\n",
        encoding="utf-8",
    )

    print(f"Generated {len(specs)} parts ({sum(p['triangle_count'] for p in real_parts)} Fusion tris, {total_tris} total w/ aids)")
    print(f"Hinge pivot (mm): {hinge_pivot}")
    print(f"Output JS size: {JS_OUT_PATH.stat().st_size / 1024:.1f} KB")


if __name__ == "__main__":
    build_all()
