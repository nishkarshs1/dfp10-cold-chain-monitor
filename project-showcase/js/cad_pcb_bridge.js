/**
 * cad_pcb_bridge.js
 * Builds high-detail ColdChain Rev G 3D PCBs (Pod 132x96 mm & Gateway 105x80 mm)
 * directly inside the DFP-10 3D CAD enclosure coordinate space from window.DFP10_PCB_DATA.
 */

(() => {
  "use strict";

  const POD_OFFSET = { x: -145.0, y: 42.0, z: 0.0 };
  const GW_OFFSET = { x: 90.0, y: 12.0, z: -2.0 };

  function hexRgb(hex) {
    const clean = (hex || "#94a3b8").replace("#", "");
    return [
      parseInt(clean.slice(0, 2), 16) / 255,
      parseInt(clean.slice(2, 4), 16) / 255,
      parseInt(clean.slice(4, 6), 16) / 255,
    ];
  }

  function polygonArea2D(pts) {
    let a = 0;
    for (let i = 0; i < pts.length; i++) {
      const p1 = pts[i];
      const p2 = pts[(i + 1) % pts.length];
      a += p1[0] * p2[1] - p2[0] * p1[1];
    }
    return a * 0.5;
  }

  function pointInTri2D(p, a, b, c) {
    const cross = (u, v, w) => (v[0] - u[0]) * (w[1] - u[1]) - (v[1] - u[1]) * (w[0] - u[0]);
    const d1 = cross(p, a, b);
    const d2 = cross(p, b, c);
    const d3 = cross(p, c, a);
    return !((d1 < -1e-7 || d2 < -1e-7 || d3 < -1e-7) && (d1 > 1e-7 || d2 > 1e-7 || d3 > 1e-7));
  }

  function triangulatePolygon2D(loopPts) {
    const pts = loopPts.map((p) => [p[0], p[1]]);
    if (polygonArea2D(pts) < 0) pts.reverse();
    const idx = pts.map((_, i) => i);
    const tris = [];
    let guard = 0;
    while (idx.length > 3 && guard++ < 5000) {
      let clipped = false;
      const m = idx.length;
      for (let i = 0; i < m; i++) {
        const i0 = idx[(i - 1 + m) % m];
        const i1 = idx[i];
        const i2 = idx[(i + 1) % m];
        const a = pts[i0];
        const b = pts[i1];
        const c = pts[i2];
        const cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
        if (cross <= 1e-7) continue;
        let inside = false;
        for (let j = 0; j < m; j++) {
          const ij = idx[j];
          if (ij === i0 || ij === i1 || ij === i2) continue;
          if (pointInTri2D(pts[ij], a, b, c)) {
            inside = true;
            break;
          }
        }
        if (!inside) {
          tris.push([a, b, c]);
          idx.splice(i, 1);
          clipped = true;
          break;
        }
      }
      if (!clipped) break;
    }
    if (idx.length === 3) {
      tris.push([pts[idx[0]], pts[idx[1]], pts[idx[2]]]);
    }
    return { ccwPts: pts, tris };
  }

  /** Triangle buffer accumulator operating in CAD world space (+X right, +Y up, +Z front). */
  class CadMeshAcc {
    constructor() {
      this.pos = [];
      this.nor = [];
      this.col = [];
      this.bmin = [Infinity, Infinity, Infinity];
      this.bmax = [-Infinity, -Infinity, -Infinity];
    }

    _track(v) {
      for (let i = 0; i < 3; i++) {
        if (v[i] < this.bmin[i]) this.bmin[i] = v[i];
        if (v[i] > this.bmax[i]) this.bmax[i] = v[i];
      }
    }

    tri(a, b, c, n, col) {
      this._track(a);
      this._track(b);
      this._track(c);
      this.pos.push(...a, ...b, ...c);
      this.nor.push(...n, ...n, ...n);
      this.col.push(...col, ...col, ...col);
    }

    quad(a, b, c, d, n, col) {
      this.tri(a, b, c, n, col);
      this.tri(a, c, d, n, col);
    }

    box(cx, cy, cz, sx, sy, sz, col) {
      const hx = sx * 0.5;
      const hy = sy * 0.5;
      const hz = sz * 0.5;
      const x0 = cx - hx, x1 = cx + hx;
      const y0 = cy - hy, y1 = cy + hy;
      const z0 = cz - hz, z1 = cz + hz;
      this.quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0, 1], col);
      this.quad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [0, 0, -1], col);
      this.quad([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], [0, 1, 0], col);
      this.quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [0, -1, 0], col);
      this.quad([x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1], [1, 0, 0], col);
      this.quad([x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [x0, y0, z0], [-1, 0, 0], col);
    }

    rotRectXY(cx, cy, cz, sx, sy, szThick, rotDeg, col) {
      const rad = (rotDeg * Math.PI) / 180;
      const co = Math.cos(rad);
      const si = Math.sin(rad);
      const hx = sx * 0.5;
      const hy = sy * 0.5;
      const corners = [[-hx, -hy], [hx, -hy], [hx, hy], [-hx, hy]].map(([dx, dy]) => [
        cx + dx * co - dy * si,
        cy + dx * si + dy * co,
      ]);
      const z0 = cz - szThick * 0.5;
      const z1 = cz + szThick * 0.5;
      this.quad([corners[0][0], corners[0][1], z1], [corners[1][0], corners[1][1], z1], [corners[2][0], corners[2][1], z1], [corners[3][0], corners[3][1], z1], [0, 0, 1], col);
      this.quad([corners[3][0], corners[3][1], z0], [corners[2][0], corners[2][1], z0], [corners[1][0], corners[1][1], z0], [corners[0][0], corners[0][1], z0], [0, 0, -1], col);
      for (let i = 0; i < 4; i++) {
        const p1 = corners[i];
        const p2 = corners[(i + 1) % 4];
        const ex = p2[0] - p1[0];
        const ey = p2[1] - p1[1];
        const l = Math.hypot(ex, ey) || 1;
        this.quad([p1[0], p1[1], z0], [p2[0], p2[1], z0], [p2[0], p2[1], z1], [p1[0], p1[1], z1], [ey / l, -ex / l, 0], col);
      }
    }

    cylZ(cx, cy, cz, radius, heightZ, segs, col) {
      const z0 = cz - heightZ * 0.5;
      const z1 = cz + heightZ * 0.5;
      for (let i = 0; i < segs; i++) {
        const a0 = (i / segs) * Math.PI * 2;
        const a1 = ((i + 1) / segs) * Math.PI * 2;
        const c0 = Math.cos(a0), s0 = Math.sin(a0);
        const c1 = Math.cos(a1), s1 = Math.sin(a1);
        const x0 = cx + c0 * radius, y0 = cy + s0 * radius;
        const x1 = cx + c1 * radius, y1 = cy + s1 * radius;
        this.tri([cx, cy, z1], [x0, y0, z1], [x1, y1, z1], [0, 0, 1], col);
        this.tri([cx, cy, z0], [x1, y1, z0], [x0, y0, z0], [0, 0, -1], col);
        const nx = (c0 + c1) * 0.5;
        const ny = (s0 + s1) * 0.5;
        const nl = Math.hypot(nx, ny) || 1;
        this.quad([x0, y0, z0], [x1, y1, z0], [x1, y1, z1], [x0, y0, z1], [nx / nl, ny / nl, 0], col);
      }
    }

    cylX(cx, cy, cz, radius, lenX, segs, col) {
      const x0 = cx - lenX * 0.5;
      const x1 = cx + lenX * 0.5;
      for (let i = 0; i < segs; i++) {
        const a0 = (i / segs) * Math.PI * 2;
        const a1 = ((i + 1) / segs) * Math.PI * 2;
        const c0 = Math.cos(a0), s0 = Math.sin(a0);
        const c1 = Math.cos(a1), s1 = Math.sin(a1);
        const y0 = cy + c0 * radius, z0 = cz + s0 * radius;
        const y1 = cy + c1 * radius, z1 = cz + s1 * radius;
        this.tri([x1, cy, cz], [x1, y0, z0], [x1, y1, z1], [1, 0, 0], col);
        this.tri([x0, cy, cz], [x0, y1, z1], [x0, y0, z0], [-1, 0, 0], col);
        const ny = (c0 + c1) * 0.5;
        const nz = (s0 + s1) * 0.5;
        const nl = Math.hypot(ny, nz) || 1;
        this.quad([x0, y0, z0], [x0, y1, z1], [x1, y1, z1], [x1, y0, z0], [0, ny / nl, nz / nl], col);
      }
    }

    traceSegXY(x1, y1, x2, y2, zCenter, width, thickZ, col) {
      const dx = x2 - x1;
      const dy = y2 - y1;
      const len = Math.hypot(dx, dy);
      const r = width * 0.5;
      if (len < 1e-4) {
        this.cylZ(x1, y1, zCenter, r, thickZ, 8, col);
        return;
      }
      const nx = (-dy / len) * r;
      const ny = (dx / len) * r;
      const z0 = zCenter - thickZ * 0.5;
      const z1 = zCenter + thickZ * 0.5;
      const a = [x1 + nx, y1 + ny];
      const b = [x2 + nx, y2 + ny];
      const c = [x2 - nx, y2 - ny];
      const d = [x1 - nx, y1 - ny];
      this.quad([d[0], d[1], z1], [c[0], c[1], z1], [b[0], b[1], z1], [a[0], a[1], z1], [0, 0, 1], col);
      this.quad([a[0], a[1], z0], [b[0], b[1], z0], [c[0], c[1], z0], [d[0], d[1], z0], [0, 0, -1], col);
      this.quad([a[0], a[1], z0], [b[0], b[1], z0], [b[0], b[1], z1], [a[0], a[1], z1], [nx / r, ny / r, 0], col);
      this.quad([c[0], c[1], z0], [d[0], d[1], z0], [d[0], d[1], z1], [c[0], c[1], z1], [-nx / r, -ny / r, 0], col);
    }

    finalize() {
      const hasBounds = Number.isFinite(this.bmin[0]);
      const bboxMin = hasBounds ? this.bmin : [0, 0, 0];
      const bboxMax = hasBounds ? this.bmax : [0, 0, 0];
      return {
        pos: new Float32Array(this.pos),
        nrm: new Float32Array(this.nor),
        col: new Float32Array(this.col),
        bbox_min: bboxMin,
        bbox_max: bboxMax,
        anchor: [
          (bboxMin[0] + bboxMax[0]) * 0.5,
          (bboxMin[1] + bboxMax[1]) * 0.5,
          bboxMax[2],
        ],
      };
    }
  }

  function resolveBodyColor(comp, m) {
    if (m.includes("led_amber")) return [0.96, 0.65, 0.08];
    if (m.includes("led_green")) return [0.16, 0.80, 0.36];
    if (m.includes("led_red")) return [0.92, 0.22, 0.22];
    if (m.includes("led_blue")) return [0.22, 0.55, 0.96];
    if (m.includes("rgb")) return [0.25, 0.82, 0.95];
    if (m.includes("pogo")) return [0.95, 0.78, 0.22];
    if (m.includes("terminal")) return [0.08, 0.56, 0.32];
    if (m.includes("xh")) return [0.90, 0.89, 0.84];
    if (m.includes("socket")) return [0.14, 0.16, 0.20];
    if (m.includes("c0805")) return [0.78, 0.56, 0.34];
    if (m.includes("r0805")) return [0.15, 0.17, 0.21];
    if (m.includes("f1812")) return [0.18, 0.52, 0.30];
    if (m.includes("sod123") || m.includes("jumper")) return [0.16, 0.18, 0.22];
    if (m.includes("radial_sc")) return [0.12, 0.32, 0.66];
    if (m.includes("radial_470")) return [0.18, 0.20, 0.26];
    if (m.includes("piezo")) return [0.12, 0.14, 0.17];
    if (m.includes("buck")) return [0.08, 0.36, 0.68];
    if (m.includes("fpc")) return [0.85, 0.83, 0.78];
    if (m.includes("module_j_gps")) return [0.84, 0.78, 0.66];
    if (m.includes("module_j2_j1") || m.includes("module_u1")) return [0.15, 0.19, 0.26];
    if (m.includes("module_u_lora")) return [0.08, 0.42, 0.56];
    if (m.includes("module_j_ir")) return [0.38, 0.22, 0.56];
    if (m.includes("module_j_bat")) return [0.18, 0.22, 0.28];
    return hexRgb(comp.color);
  }

  function appendComponentMeshes(acc, comp, off) {
    for (const body of comp.bodies) {
      const [bx0, by0, bz0, bx1, by1, bz1] = body.bounds;
      const cx = (bx0 + bx1) * 0.5 + off.x;
      const cy = (by0 + by1) * 0.5 + off.y;
      const cz = (bz0 + bz1) * 0.5 + off.z;
      const sx = Math.max(0.4, Math.abs(bx1 - bx0));
      const sy = Math.max(0.4, Math.abs(by1 - by0));
      const sz = Math.max(0.35, Math.abs(bz1 - bz0));
      const m = String(body.model || "").toLowerCase();
      const col = resolveBodyColor(comp, m);

      if (m.includes("module_j_bat")) {
        // Open-frame battery sled base + end clip brackets so dual ER14505 AA cells stand out cleanly
        acc.box(cx, cy, bz0 + off.z + 1.0, sx, sy, 2.0, col);
        acc.box(cx - sx * 0.46, cy, cz, 2.8, sy * 0.94, sz * 0.78, [0.24, 0.28, 0.34]);
        acc.box(cx + sx * 0.46, cy, cz, 2.8, sy * 0.94, sz * 0.78, [0.24, 0.28, 0.34]);
        acc.box(cx, cy, cz - sz * 0.12, sx * 0.75, 1.4, sz * 0.45, [0.20, 0.24, 0.30]);
        const cellR = Math.min(sy * 0.22, 6.6);
        acc.cylX(cx, cy - sy * 0.24, cz + 0.6, cellR, sx * 0.84, 16, [0.76, 0.83, 0.88]);
        acc.cylX(cx, cy + sy * 0.24, cz + 0.6, cellR, sx * 0.84, 16, [0.76, 0.83, 0.88]);
        acc.cylX(cx, cy - sy * 0.24, cz + 0.6, cellR + 0.12, sx * 0.48, 16, [0.10, 0.44, 0.68]);
        acc.cylX(cx, cy + sy * 0.24, cz + 0.6, cellR + 0.12, sx * 0.48, 16, [0.10, 0.44, 0.68]);
        continue;
      }

      if (m.includes("pogo")) {
        const pinXs = [-3.81, -1.27, 1.27, 3.81];
        acc.box(cx, cy, bz0 + off.z + sz * 0.55, sx, sy, 2.2, [0.15, 0.17, 0.22]);
        for (const dx of pinXs) {
          acc.cylZ(cx + dx, cy, cz, 0.82, sz, 12, [0.95, 0.78, 0.22]);
        }
        continue;
      }

      if (body.hint === "helical" || m.includes("helical")) {
        const coilR = Math.min(sy, sz) * 0.42;
        const nTurns = 7;
        acc.box(cx - sx * 0.42, cy, cz, 2.2, sy * 0.45, sz * 0.45, [0.90, 0.74, 0.25]);
        for (let k = 0; k < nTurns; k++) {
          const cxTurn = cx - sx * 0.30 + (k / (nTurns - 1)) * sx * 0.72;
          acc.cylX(cxTurn, cy, cz, coilR, 0.78, 14, [0.86, 0.58, 0.22]);
        }
      } else if (body.hint === "cyl") {
        const rad = Math.min(sx, sy) * 0.48;
        acc.cylZ(cx, cy, cz, rad, sz, 18, col);
        if (m.includes("radial_470") || m.includes("radial_sc")) {
          acc.cylZ(cx, cy, cz + sz * 0.5 + 0.06, rad * 0.80, 0.12, 16, [0.84, 0.86, 0.90]);
        }
      } else if (body.hint === "ir_can") {
        const boardH = Math.min(sz * 0.32, 1.6);
        acc.box(cx, cy, cz + sz * 0.5 - boardH * 0.5, sx, sy, boardH, col);
        acc.cylZ(cx, cy, cz - boardH * 0.35, Math.min(sx, sy) * 0.24, sz - boardH * 0.6, 18, [0.78, 0.81, 0.85]);
      } else {
        acc.box(cx, cy, cz, sx, sy, sz, col);
        if (m.includes("module_j2_j1") || m.includes("module_u1")) {
          acc.box(cx + sx * 0.16, cy, cz + sz * 0.5 + 0.7, sx * 0.34, Math.min(sy * 0.76, 16), 1.4, [0.76, 0.79, 0.84]);
        } else if (m.includes("module_j_gps")) {
          acc.box(cx, cy, cz + sz * 0.5 + 0.12, sx * 0.84, sy * 0.84, 0.24, [0.78, 0.80, 0.82]);
          acc.cylZ(cx, cy, cz + sz * 0.5 + 0.3, 1.4, 0.22, 12, [0.86, 0.68, 0.20]);
        }
      }
    }
  }

  function buildCarrierMesh(board, off, skipRefs) {
    const acc = new CadMeshAcc();
    const colCore = [0.56, 0.58, 0.36];
    const colMaskTop = [0.06, 0.40, 0.22];
    const colMaskBot = [0.05, 0.34, 0.19];
    const colTraceF = [0.87, 0.65, 0.20];
    const colTraceB = [0.76, 0.54, 0.16];
    const colPadGold = [0.96, 0.79, 0.27];
    const colViaGold = [0.90, 0.72, 0.25];
    const colDrill = [0.07, 0.09, 0.12];
    const colSilk = [0.95, 0.96, 0.98];

    const loopPts = board.outline_loops[0].map(([bx, by]) => [bx + off.x, by + off.y]);
    const { ccwPts, tris } = triangulatePolygon2D(loopPts);

    const zBotCore = off.z + 0.04;
    const zTopCore = off.z + 1.56;
    const zBotMask = off.z + 0.01;
    const zTopMask = off.z + 1.59;

    for (const [p0, p1, p2] of tris) {
      acc.tri([p0[0], p0[1], zTopCore], [p1[0], p1[1], zTopCore], [p2[0], p2[1], zTopCore], [0, 0, 1], colCore);
      acc.tri([p0[0], p0[1], zBotCore], [p2[0], p2[1], zBotCore], [p1[0], p1[1], zBotCore], [0, 0, -1], colCore);
      acc.tri([p0[0], p0[1], zTopMask], [p1[0], p1[1], zTopMask], [p2[0], p2[1], zTopMask], [0, 0, 1], colMaskTop);
      acc.tri([p0[0], p0[1], zBotMask], [p2[0], p2[1], zBotMask], [p1[0], p1[1], zBotMask], [0, 0, -1], colMaskBot);
    }

    for (let i = 0; i < ccwPts.length; i++) {
      const a = ccwPts[i];
      const c = ccwPts[(i + 1) % ccwPts.length];
      const ex = c[0] - a[0];
      const ey = c[1] - a[1];
      const el = Math.hypot(ex, ey) || 1;
      acc.quad([a[0], a[1], off.z], [c[0], c[1], off.z], [c[0], c[1], off.z + 1.6], [a[0], a[1], off.z + 1.6], [ey / el, -ex / el, 0], colCore);
    }

    for (const [hx, hy, dia] of board.mounting_holes) {
      const wx = hx + off.x;
      const wy = hy + off.y;
      acc.cylZ(wx, wy, off.z + 0.8, dia * 0.52, 1.66, 14, colDrill);
      acc.cylZ(wx, wy, off.z + 1.61, dia * 0.72, 0.04, 14, colPadGold);
      acc.cylZ(wx, wy, off.z - 0.01, dia * 0.72, 0.04, 14, colPadGold);
    }

    for (const [x1, y1, x2, y2, w] of board.traces["F.Cu"]) {
      acc.traceSegXY(x1 + off.x, y1 + off.y, x2 + off.x, y2 + off.y, off.z + 1.618, w, 0.036, colTraceF);
    }
    for (const [x1, y1, x2, y2, w] of board.traces["B.Cu"]) {
      acc.traceSegXY(x1 + off.x, y1 + off.y, x2 + off.x, y2 + off.y, off.z - 0.018, w, 0.036, colTraceB);
    }

    for (const [px, py, pw, ph, prot, isCircle, lmask, drill] of board.pads) {
      const wx = px + off.x;
      const wy = py + off.y;
      const drawPad = (zCenter) => {
        if (isCircle) {
          acc.cylZ(wx, wy, zCenter, pw * 0.5, 0.045, 10, colPadGold);
        } else {
          acc.rotRectXY(wx, wy, zCenter, pw, ph, 0.045, prot, colPadGold);
        }
      };
      if (lmask & 1) drawPad(off.z + 1.63);
      if (lmask & 2) drawPad(off.z - 0.03);
      if (drill > 0) {
        acc.cylZ(wx, wy, off.z + 0.8, drill * 0.48, 1.72, 8, colDrill);
      }
    }

    for (const [vx, vy, vsz, vdr] of board.vias) {
      const wx = vx + off.x;
      const wy = vy + off.y;
      acc.cylZ(wx, wy, off.z + 0.8, vsz * 0.5, 1.67, 8, colViaGold);
      acc.cylZ(wx, wy, off.z + 0.8, vdr * 0.45, 1.70, 6, colDrill);
    }

    for (const [x1, y1, x2, y2, side] of board.silk) {
      const zSilk = side === 0 ? off.z + 1.628 : off.z - 0.028;
      acc.traceSegXY(x1 + off.x, y1 + off.y, x2 + off.x, y2 + off.y, zSilk, 0.16, 0.02, colSilk);
    }

    for (const comp of board.components) {
      if (!skipRefs.has(comp.ref)) {
        appendComponentMeshes(acc, comp, off);
      }
    }
    return acc.finalize();
  }

  function buildCompGroupMesh(board, off, refs) {
    const acc = new CadMeshAcc();
    const refSet = new Set(refs);
    for (const comp of board.components) {
      if (refSet.has(comp.ref)) {
        appendComponentMeshes(acc, comp, off);
      }
    }
    return acc.finalize();
  }

  function extractExternalAntennaTriangles(rawPos, rawNrm, rawCol, minYCutoff) {
    const pos = [];
    const nrm = [];
    const col = [];
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

    for (let i = 0; i < rawPos.length; i += 9) {
      const yMinTri = Math.min(rawPos[i + 1], rawPos[i + 4], rawPos[i + 7]);
      if (yMinTri < minYCutoff) continue;
      for (let v = 0; v < 9; v += 3) {
        const x = rawPos[i + v];
        const y = rawPos[i + v + 1];
        const z = rawPos[i + v + 2];
        pos.push(x, y, z);
        nrm.push(rawNrm[i + v], rawNrm[i + v + 1], rawNrm[i + v + 2]);
        if (rawCol) {
          col.push(rawCol[i + v], rawCol[i + v + 1], rawCol[i + v + 2]);
        } else {
          col.push(0.18, 0.21, 0.25);
        }
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (z < minZ) minZ = z;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
        if (z > maxZ) maxZ = z;
      }
    }
    return { pos, nrm, col, bbox_min: [minX, minY, minZ], bbox_max: [maxX, maxY, maxZ] };
  }

  /**
   * Build embedded Rev G PCB geometry overrides keyed by CAD part id.
   * @param {Map<string, object>} existingRawMap - Map of raw CAD parts decoded arrays for antenna preservation
   * @param {object} pcbData - window.DFP10_PCB_DATA
   */
  function buildEmbeddedRevGOverrides(existingRawMap, pcbData) {
    const overrides = new Map();
    if (!pcbData || !Array.isArray(pcbData.boards) || pcbData.boards.length < 2) {
      return overrides;
    }

    const podBoard = pcbData.boards[0];
    const gwBoard = pcbData.boards[1];

    const podPartGroups = {
      "POD-MCU": ["J1", "J2"],
      "POD-LORA": ["U_LORA", "AE1"],
      "POD-SHT31": ["J_SHT"],
      "POD-SGP40": ["J_SGP"],
      "POD-MLX90614": ["J_IR"],
      "POD-ADXL345": ["J_ACC"],
      "POD-ATECC608C": ["J_SEC"],
      "POD-W25Q128": ["J_FLASH"],
      "POD-PWR": ["J_BAT", "C_SCAP", "U1_PMIC"],
      "POD-POGO-PADS": ["J_DOCK"],
    };
    const podSkipRefs = new Set(Object.values(podPartGroups).flat());

    overrides.set("POD-PCB", buildCarrierMesh(podBoard, POD_OFFSET, podSkipRefs));
    for (const [partId, refs] of Object.entries(podPartGroups)) {
      overrides.set(partId, buildCompGroupMesh(podBoard, POD_OFFSET, refs));
    }

    const gwPartGroups = {
      "GW-LORA": ["U_LORA"],
      "GW-CELL": ["J_CELL", "C_CELL"],
      "GW-GPS": ["J_GPS"],
      "GW-BUCK": ["U_BUCK"],
      "GW-BUZZER": ["BZ1"],
      "GW-HARNESS": ["J_PWR"],
      "GW-FPC": ["J_FPC"],
    };
    const gwSkipRefs = new Set(Object.values(gwPartGroups).flat());

    overrides.set("GW-MCU", buildCarrierMesh(gwBoard, GW_OFFSET, gwSkipRefs));
    for (const [partId, refs] of Object.entries(gwPartGroups)) {
      if (partId === "GW-LORA") continue;
      overrides.set(partId, buildCompGroupMesh(gwBoard, GW_OFFSET, refs));
    }

    // Merge Rev G U_LORA module inside case with Fusion external SMA bulkhead + whip antenna
    const loraAcc = new CadMeshAcc();
    for (const comp of gwBoard.components) {
      if (comp.ref === "U_LORA") {
        appendComponentMeshes(loraAcc, comp, GW_OFFSET);
      }
    }
    const baseLora = loraAcc.finalize();
    const rawLora = existingRawMap.get("GW-LORA");
    if (rawLora) {
      const ant = extractExternalAntennaTriangles(rawLora.pos, rawLora.nrm, rawLora.col, 10.0);
      if (ant.pos.length > 0) {
        const mergedPos = new Float32Array(baseLora.pos.length + ant.pos.length);
        mergedPos.set(baseLora.pos, 0);
        mergedPos.set(ant.pos, baseLora.pos.length);
        const mergedNrm = new Float32Array(baseLora.nrm.length + ant.nrm.length);
        mergedNrm.set(baseLora.nrm, 0);
        mergedNrm.set(ant.nrm, baseLora.nrm.length);
        const mergedCol = new Float32Array(baseLora.col.length + ant.col.length);
        mergedCol.set(baseLora.col, 0);
        mergedCol.set(ant.col, baseLora.col.length);
        const bbox_min = [0, 1, 2].map((i) => Math.min(baseLora.bbox_min[i], ant.bbox_min[i]));
        const bbox_max = [0, 1, 2].map((i) => Math.max(baseLora.bbox_max[i], ant.bbox_max[i]));
        overrides.set("GW-LORA", {
          pos: mergedPos,
          nrm: mergedNrm,
          col: mergedCol,
          bbox_min,
          bbox_max,
          anchor: [
            (baseLora.bbox_min[0] + baseLora.bbox_max[0]) * 0.5,
            (baseLora.bbox_min[1] + baseLora.bbox_max[1]) * 0.5,
            baseLora.bbox_max[2],
          ],
        });
      } else {
        overrides.set("GW-LORA", baseLora);
      }
    } else {
      overrides.set("GW-LORA", baseLora);
    }

    return overrides;
  }

  window.buildDFP10RevGCadOverrides = buildEmbeddedRevGOverrides;
})();
