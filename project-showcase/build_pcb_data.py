#!/usr/bin/env python3
"""
Extracts ColdChain_RevG_Engineering_Package (Pod Rev G & Gateway Rev G) into:
  1. project-showcase/js/pcb_data.js   (3D KiCad PCB geometry, copper traces, pads, vias, STEP bounds, BOM/CPL, verification)
  2. project-showcase/pcb-assets/...   (SVG copper/schematic plots, PNG 3D renders, CSVs, RevG_Verification.pdf)
"""

from __future__ import annotations

import csv
import hashlib
import json
import math
import shutil
from pathlib import Path
from typing import Any

SHOWCASE_DIR = Path(__file__).resolve().parent
REPO_DIR = SHOWCASE_DIR.parent
PKG_DIR = REPO_DIR / "PCB" / "ColdChain_RevG_Engineering_Package"
ASSETS_DIR = SHOWCASE_DIR / "pcb-assets"
OUT_JS = SHOWCASE_DIR / "js" / "pcb_data.js"


def tokenize_sexpr(text: str) -> list[str]:
    tokens: list[str] = []
    i, n = 0, len(text)
    while i < n:
        c = text[i]
        if c in " \t\r\n":
            i += 1
        elif c in "()":
            tokens.append(c)
            i += 1
        elif c == '"':
            j = i + 1
            while j < n:
                if text[j] == "\\" and j + 1 < n:
                    j += 2
                elif text[j] == '"':
                    break
                else:
                    j += 1
            tokens.append(text[i + 1 : j])
            i = j + 1
        else:
            j = i
            while j < n and text[j] not in ' \t\r\n()"':
                j += 1
            tokens.append(text[i:j])
            i = j
    return tokens


def parse_sexpr(text: str) -> list[Any]:
    stack: list[list[Any]] = [[]]
    for tok in tokenize_sexpr(text):
        if tok == "(":
            node: list[Any] = []
            stack[-1].append(node)
            stack.append(node)
        elif tok == ")":
            stack.pop()
        else:
            stack[-1].append(tok)
    return stack[0][0]


def find_sub(node: list[Any], key: str) -> list[Any] | None:
    for item in node:
        if isinstance(item, list) and item and item[0] == key:
            return item
    return None


def find_all(node: list[Any], key: str) -> list[list[Any]]:
    return [item for item in node if isinstance(item, list) and item and item[0] == key]


def tessellate_arc(
    p1: tuple[float, float],
    pmid: tuple[float, float],
    p2: tuple[float, float],
    steps: int = 10,
) -> list[tuple[float, float]]:
    """Convert 3-point KiCad arc (start, mid, end) into polyline points including p1 and p2."""
    x1, y1 = p1
    x2, y2 = pmid
    x3, y3 = p2
    d = 2.0 * (x1 * (y2 - y3) + x2 * (y3 - y1) + x3 * (y1 - y2))
    if abs(d) < 1e-9:
        return [p1, p2]
    ux = ((x1 * x1 + y1 * y1) * (y2 - y3) + (x2 * x2 + y2 * y2) * (y3 - y1) + (x3 * x3 + y3 * y3) * (y1 - y2)) / d
    uy = ((x1 * x1 + y1 * y1) * (x3 - x2) + (x2 * x2 + y2 * y2) * (x1 - x3) + (x3 * x3 + y3 * y3) * (x2 - x1)) / d
    r = math.hypot(x1 - ux, y1 - uy)

    a1 = math.atan2(y1 - uy, x1 - ux)
    am = math.atan2(y2 - uy, x2 - ux)
    a3 = math.atan2(y3 - uy, x3 - ux)

    def norm(ang: float) -> float:
        while ang < 0:
            ang += 2 * math.pi
        while ang >= 2 * math.pi:
            ang -= 2 * math.pi
        return ang

    # Sweep from a1 to a3 passing through am
    da_m = norm(am - a1)
    da_3 = norm(a3 - a1)
    if da_m <= da_3:
        sweep = da_3
    else:
        sweep = da_3 - 2 * math.pi

    pts: list[tuple[float, float]] = []
    for k in range(steps + 1):
        a = a1 + sweep * (k / steps)
        pts.append((ux + r * math.cos(a), uy + r * math.sin(a)))
    pts[0] = p1
    pts[-1] = p2
    return pts


def chain_segments(segments: list[list[tuple[float, float]]]) -> list[list[list[float]]]:
    """Chain unordered Edge.Cuts polylines into closed loops in 3D board space (x, -y)."""
    tol = 1e-2

    def dist(a: tuple[float, float], b: tuple[float, float]) -> float:
        return math.hypot(a[0] - b[0], a[1] - b[1])

    remaining = list(segments)
    loops: list[list[list[float]]] = []
    while remaining:
        chain = list(remaining.pop(0))
        changed = True
        while changed and dist(chain[0], chain[-1]) > tol:
            changed = False
            for idx, seg in enumerate(remaining):
                if dist(chain[-1], seg[0]) <= tol:
                    chain.extend(seg[1:])
                    remaining.pop(idx)
                    changed = True
                    break
                if dist(chain[-1], seg[-1]) <= tol:
                    chain.extend(list(reversed(seg[:-1])))
                    remaining.pop(idx)
                    changed = True
                    break
        # Drop closing duplicate vertex and flip Y -> -Y
        if len(chain) > 2 and dist(chain[0], chain[-1]) <= tol:
            chain.pop()
        loops.append([[round(px, 3), round(-py, 3)] for px, py in chain])
    return loops


def local_to_kicad(
    lx: float, ly: float, fx: float, fy: float, frot_deg: float
) -> tuple[float, float]:
    rad = math.radians(frot_deg)
    c, s = math.cos(rad), math.sin(rad)
    kx = fx + lx * c + ly * s
    ky = fy - lx * s + ly * c
    return kx, ky


def read_csv_dicts(path: Path) -> list[dict[str, str]]:
    with path.open("r", encoding="utf-8-sig", newline="") as f:
        return list(csv.DictReader(f))


def classify_component(ref: str, val: str, pkg_name: str) -> tuple[str, str]:
    text = f"{ref} {val} {pkg_name}".lower()
    if any(k in text for k in ["u2_l", "u2_r", "u1_l", "u1_r", "j1", "j2", "esp32"]):
        return "MCU & Module", "#2563eb"
    if any(k in text for k in ["sht31", "sgp40", "mlx90614", "gy-906", "adxl345", "gy-291", "j_ir", "j_acc", "u_sht", "u_voc", "gnss", "gps"]):
        return "Sensors & GNSS", "#0d9488"
    if any(k in text for k in ["atecc", "w25q", "j_sec", "j_fl", "flash", "crypto"]):
        return "Security & Flash", "#7c3aed"
    if any(k in text for k in ["lora", "radio", "sx12", "helical", "ae1", "cell", "modem", "sim70", "a767", "j_fpc"]):
        return "RF & Telemetry", "#0284c7"
    if any(k in text for k in ["pmic", "tps63", "buck", "mp1584", "bat", "scap", "pogo", "f1", "f_gw", "d_dock", "d_bat", "d_rev", "j_pwr", "470 uf", "jp"]):
        return "Power & Protection", "#d97706"
    if any(k in text for k in ["led", "rgb", "piezo", "bz", "tamper", "tamp", "d1", "d2", "d3", "d4", "j_dock", "j_tamp"]):
        return "Alerts, LEDs & I/O", "#dc2626"
    return "Passives & Support", "#64748b"


def infer_shape_hint(model: str) -> str:
    m = model.lower()
    if any(k in m for k in ["radial", "piezo", "rgb", "led_"]):
        return "cyl"
    if "module_j_ir" in m:
        return "ir_can"
    if "helical" in m:
        return "helical"
    return "box"


def parse_board(board_id: str, folder_name: str, title: str, subtitle: str) -> dict[str, Any]:
    bdir = PKG_DIR / folder_name
    pcb_text = (bdir / f"{folder_name}.kicad_pcb").read_text(encoding="utf-8")
    tree = parse_sexpr(pcb_text)

    # 1. Nets
    nets: dict[int, str] = {}
    for net_node in find_all(tree, "net"):
        nets[int(net_node[1])] = str(net_node[2])

    # 2. Board outline & cutouts (Edge.Cuts)
    edge_segs: list[list[tuple[float, float]]] = []
    for gl in find_all(tree, "gr_line"):
        layer = find_sub(gl, "layer")
        if layer and layer[1] == "Edge.Cuts":
            st = find_sub(gl, "start")
            en = find_sub(gl, "end")
            if st and en:
                edge_segs.append([(float(st[1]), float(st[2])), (float(en[1]), float(en[2]))])
    for ga in find_all(tree, "gr_arc"):
        layer = find_sub(ga, "layer")
        if layer and layer[1] == "Edge.Cuts":
            st = find_sub(ga, "start")
            md = find_sub(ga, "mid")
            en = find_sub(ga, "end")
            if st and md and en:
                edge_segs.append(
                    tessellate_arc(
                        (float(st[1]), float(st[2])),
                        (float(md[1]), float(md[2])),
                        (float(en[1]), float(en[2])),
                        steps=10,
                    )
                )
    outline_loops = chain_segments(edge_segs)

    # 3. Copper segments (traces)
    traces: dict[str, list[list[Any]]] = {"F.Cu": [], "B.Cu": []}
    for seg in find_all(tree, "segment"):
        layer_n = find_sub(seg, "layer")
        st = find_sub(seg, "start")
        en = find_sub(seg, "end")
        wd = find_sub(seg, "width")
        nt = find_sub(seg, "net")
        if not (layer_n and st and en and wd):
            continue
        lay = str(layer_n[1])
        if lay in traces:
            traces[lay].append([
                round(float(st[1]), 3),
                round(-float(st[2]), 3),
                round(float(en[1]), 3),
                round(-float(en[2]), 3),
                round(float(wd[1]), 3),
                int(nt[1]) if nt else 0,
            ])

    # 4. Vias
    vias: list[list[Any]] = []
    for v in find_all(tree, "via"):
        at = find_sub(v, "at")
        sz = find_sub(v, "size")
        dr = find_sub(v, "drill")
        nt = find_sub(v, "net")
        if at:
            vias.append([
                round(float(at[1]), 3),
                round(-float(at[2]), 3),
                round(float(sz[1]) if sz else 0.65, 3),
                round(float(dr[1]) if dr else 0.3, 3),
                int(nt[1]) if nt else 0,
            ])

    # 5. Footprints -> pads, silkscreen lines, NPTH/PTH drills
    pads: list[list[Any]] = []
    silk: list[list[Any]] = []
    npth_holes: list[list[float]] = []

    for fp in find_all(tree, "footprint"):
        at_n = find_sub(fp, "at")
        if not at_n:
            continue
        fx, fy = float(at_n[1]), float(at_n[2])
        frot = float(at_n[3]) if len(at_n) > 3 else 0.0

        # Silkscreen lines & rects
        for gl in find_all(fp, "fp_line"):
            ln = find_sub(gl, "layer")
            st = find_sub(gl, "start")
            en = find_sub(gl, "end")
            if ln and st and en and ln[1] in ("F.SilkS", "B.SilkS"):
                x1, y1 = local_to_kicad(float(st[1]), float(st[2]), fx, fy, frot)
                x2, y2 = local_to_kicad(float(en[1]), float(en[2]), fx, fy, frot)
                silk.append([round(x1, 3), round(-y1, 3), round(x2, 3), round(-y2, 3), 0 if ln[1] == "F.SilkS" else 1])
        for gr in find_all(fp, "fp_rect"):
            ln = find_sub(gr, "layer")
            st = find_sub(gr, "start")
            en = find_sub(gr, "end")
            if ln and st and en and ln[1] in ("F.SilkS", "B.SilkS"):
                sx, sy = float(st[1]), float(st[2])
                ex, ey = float(en[1]), float(en[2])
                corners = [(sx, sy), (ex, sy), (ex, ey), (sx, ey)]
                side = 0 if ln[1] == "F.SilkS" else 1
                for k in range(4):
                    ax, ay = local_to_kicad(*corners[k], fx, fy, frot)
                    bx, by = local_to_kicad(*corners[(k + 1) % 4], fx, fy, frot)
                    silk.append([round(ax, 3), round(-ay, 3), round(bx, 3), round(-by, 3), side])

        # Pads
        for pd in find_all(fp, "pad"):
            ptype = str(pd[2])
            pshape = str(pd[3])
            pat = find_sub(pd, "at")
            psz = find_sub(pd, "size")
            pdr = find_sub(pd, "drill")
            pla = find_sub(pd, "layers")
            pnt = find_sub(pd, "net")
            if not (pat and psz):
                continue
            lx, ly = float(pat[1]), float(pat[2])
            prot = float(pat[3]) if len(pat) > 3 else frot
            px, py = local_to_kicad(lx, ly, fx, fy, frot)
            drill_d = float(pdr[1]) if (pdr and len(pdr) > 1 and not str(pdr[1]).startswith("oval")) else 0.0
            if ptype == "np_thru_hole":
                npth_holes.append([round(px, 3), round(-py, 3), round(drill_d or float(psz[1]), 3)])
                continue
            layer_tokens = pla[1:] if pla else []
            has_f = any("F.Cu" in str(t) or "*.Cu" in str(t) for t in layer_tokens)
            has_b = any("B.Cu" in str(t) or "*.Cu" in str(t) for t in layer_tokens)
            lmask = (1 if has_f else 0) | (2 if has_b else 0)
            if ptype == "thru_hole":
                lmask = 3
            pads.append([
                round(px, 3),
                round(-py, 3),
                round(float(psz[1]), 3),
                round(float(psz[2]), 3),
                round(prot, 1),
                1 if pshape == "circle" else 0,
                lmask,
                round(drill_d, 3),
                int(pnt[1]) if pnt else 0,
            ])

    # 6. Merge CPL + BOM + STEP-geometry.json into rich interactive component catalog
    cpl_rows = read_csv_dicts(bdir / "fabrication-review" / "CPL.csv")
    bom_rows = read_csv_dicts(bdir / "fabrication-review" / "BOM.csv")
    step_geom = json.loads((bdir / "verification" / "STEP-geometry.json").read_text(encoding="utf-8"))
    drc = json.loads((bdir / "verification" / "DRC.json").read_text(encoding="utf-8"))
    erc = json.loads((bdir / "verification" / "ERC.json").read_text(encoding="utf-8"))
    portability = json.loads((bdir / "verification" / "Portability.json").read_text(encoding="utf-8"))
    checks = json.loads((bdir / "verification" / "Carrier-checks.json").read_text(encoding="utf-8"))

    bom_by_ref = {r["Designator / assembly ID"].strip(): r for r in bom_rows}
    step_by_ref: dict[str, list[dict[str, Any]]] = {}
    for occ in step_geom.get("occurrences", []):
        step_by_ref.setdefault(occ["ref"], []).append(occ)

    components: list[dict[str, Any]] = []
    for row in cpl_rows:
        ref = row["Ref"].strip()
        val = row["Val"].strip()
        pkg_name = row["Package"].strip()
        bom = bom_by_ref.get(ref, {})
        cat, color = classify_component(ref, val, pkg_name)
        occs = step_by_ref.get(ref, [])
        bodies = []
        for o in occs:
            b = [round(float(v), 3) for v in o["xyz_bounds"]]
            is_mod = str(o["model"]).startswith("Module_")
            bodies.append({
                "model": o["model"],
                "solids": o["solids"],
                "bounds": b,
                "hint": infer_shape_hint(o["model"]),
                "is_module": is_mod,
            })
        if not bodies:
            # Fallback nominal SMD pad box on board surface
            px, py = float(row["PosX"]), float(row["PosY"])
            z0 = 1.6 if row["Side"].strip() == "top" else -0.6
            z1 = 2.2 if row["Side"].strip() == "top" else 0.0
            bodies.append({
                "model": pkg_name,
                "solids": 1,
                "bounds": [round(px - 1.0, 3), round(py - 0.6, 3), z0, round(px + 1.0, 3), round(py + 0.6, 3), z1],
                "hint": "cyl" if "led" in pkg_name.lower() else "box",
                "is_module": False,
            })

        components.append({
            "ref": ref,
            "val": val,
            "package": pkg_name,
            "x": round(float(row["PosX"]), 3),
            "y": round(float(row["PosY"]), 3),
            "rot": round(float(row["Rot"]), 1),
            "side": row["Side"].strip(),
            "category": cat,
            "color": color,
            "component": bom.get("Component", val),
            "assembly": bom.get("Assembly operation", ""),
            "approved_item": bom.get("Approved BOM item", ""),
            "mpn": bom.get("Manufacturer part number", ""),
            "status": bom.get("Selection status", ""),
            "note": bom.get("Assembly note", ""),
            "bodies": bodies,
        })

    # Copy web-facing drawings and CSVs
    out_sub = ASSETS_DIR / board_id
    out_sub.mkdir(parents=True, exist_ok=True)
    drawing_files = {
        "isometric_png": "drawings/Isometric.png",
        "top_3d_png": "drawings/Top-3D.png",
        "bottom_3d_png": "drawings/Bottom-3D.png",
        "top_copper_svg": "drawings/Top-copper-silk.svg",
        "bottom_copper_svg": "drawings/Bottom-copper.svg",
        "schematic_svg": "drawings/Schematic.svg",
        "bom_csv": "fabrication-review/BOM.csv",
        "cpl_csv": "fabrication-review/CPL.csv",
    }
    drawing_urls: dict[str, str] = {}
    for k, rel in drawing_files.items():
        src = bdir / rel
        dst = out_sub / src.name
        shutil.copy2(src, dst)
        drawing_urls[k] = f"pcb-assets/{board_id}/{src.name}"

    return {
        "id": board_id,
        "folder": folder_name,
        "title": title,
        "subtitle": subtitle,
        "board_mm": checks["board_mm"],
        "corner_radius_mm": checks["corner_radius_mm"],
        "outline_loops": outline_loops,
        "mounting_holes": npth_holes,
        "nets": {str(k): v for k, v in nets.items() if v},
        "traces": traces,
        "vias": vias,
        "pads": pads,
        "silk": silk,
        "components": components,
        "drawings": drawing_urls,
        "verification": {
            "kicad_version": drc.get("kicad_version", "9.0.9"),
            "drc_violations": len(drc.get("violations", [])),
            "drc_unconnected": len(drc.get("unconnected_items", [])),
            "erc_violations": sum(len(s.get("violations", [])) for s in erc.get("sheets", [])),
            "carrier_footprints": checks.get("carrier_footprints"),
            "mounted_refs": checks.get("mounted_carrier_references"),
            "matched_pads": checks.get("numbered_pads_matched"),
            "functional_nets": checks.get("functional_nets"),
            "copper_layers": checks.get("copper_layers"),
            "gerber_layers": checks.get("gerber_layers"),
            "plated_drills": checks.get("plated_drill_hits"),
            "via_count": checks.get("via_count"),
            "ground_vias": checks.get("ground_vias"),
            "trace_widths": checks.get("trace_widths_mm_counts"),
            "gerber_shorts": len(checks.get("between_net_gerber_shorts", [])),
            "step_solids": step_geom.get("solid_occurrences"),
            "step_models": step_geom.get("component_model_occurrences"),
            "portability": portability,
            "net_classes": checks.get("net_classes_width_clearance_mm"),
        },
    }


def verify_sha256_manifest() -> dict[str, Any]:
    sha_file = PKG_DIR / "SHA256SUMS"
    checked = 0
    mismatches = 0
    for line in sha_file.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line:
            continue
        expected, rel = line.split(None, 1)
        rel = rel.lstrip("*")
        fp = PKG_DIR / rel
        if not fp.exists():
            mismatches += 1
            continue
        actual = hashlib.sha256(fp.read_bytes()).hexdigest()
        checked += 1
        if actual.lower() != expected.lower():
            mismatches += 1
    return {"files_checked": checked, "mismatches": mismatches}


def main() -> None:
    if ASSETS_DIR.exists():
        shutil.rmtree(ASSETS_DIR)
    ASSETS_DIR.mkdir(parents=True, exist_ok=True)

    shutil.copy2(PKG_DIR / "RevG_Verification.pdf", ASSETS_DIR / "RevG_Verification.pdf")
    shutil.copy2(PKG_DIR / "System-BOM.csv", ASSETS_DIR / "System-BOM.csv")

    pod = parse_board(
        "pod",
        "ColdChain_Pod_RevG",
        "Sensor Pod Carrier — Rev H (433 MHz LoRa TX)",
        "ESP32-S3-WROOM-1 · SX1278 433 MHz LoRa + Helical Coil · SHT31 / SGP40 / MLX90614 / ADXL345 · ATECC608C · W25Q128 · TPS63020 + 1F Supercap · Passive D2F Pogo",
    )
    gateway = parse_board(
        "gateway",
        "ColdChain_Gateway_RevG",
        "In-Cab Telematics Gateway Carrier — Rev H (433 MHz LoRa RX)",
        "ESP32-WROOM-32D · SX1278 433 MHz LoRa RX · MP1584 9–28 V Buck · A7672S/SIM7080G Cellular · GNSS · 85 dB Piezo (Zero Cradle Wires)",
    )

    data = {
        "meta": {
            "package": "ColdChain_RevG_Engineering_Package",
            "kicad_version": "9.0.9",
            "verification_pdf": "pcb-assets/RevG_Verification.pdf",
            "system_bom_csv": "pcb-assets/System-BOM.csv",
            "sha256": verify_sha256_manifest(),
            "operating_points": json.loads((PKG_DIR / "Operating-points.json").read_text(encoding="utf-8")),
            "fusion_registration": json.loads((PKG_DIR / "Fusion-registration.json").read_text(encoding="utf-8")),
            "system_bom": read_csv_dicts(PKG_DIR / "System-BOM.csv"),
        },
        "boards": [pod, gateway],
    }

    OUT_JS.write_text(
        "window.DFP10_PCB_DATA = " + json.dumps(data, separators=(",", ":")) + ";\n",
        encoding="utf-8",
    )
    js_kb = OUT_JS.stat().st_size / 1024.0
    assets_mb = sum(p.stat().st_size for p in ASSETS_DIR.rglob("*") if p.is_file()) / (1024.0 * 1024.0)
    print(f"Wrote {OUT_JS} ({js_kb:.1f} KB)")
    print(f"Copied pcb-assets/ ({assets_mb:.2f} MB)")
    print(f"SHA256 manifest check: {data['meta']['sha256']}")
    for b in data["boards"]:
        print(
            f"  {b['id']}: {b['board_mm']} | outline_loops={len(b['outline_loops'])} | "
            f"F.Cu={len(b['traces']['F.Cu'])} segs, B.Cu={len(b['traces']['B.Cu'])} segs | "
            f"vias={len(b['vias'])}, pads={len(b['pads'])}, comps={len(b['components'])}"
        )


if __name__ == "__main__":
    main()
