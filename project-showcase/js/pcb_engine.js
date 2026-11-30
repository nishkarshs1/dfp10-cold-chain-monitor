/**
 * pcb_engine.js
 * Zero-dependency WebGL2 Interactive 3D PCB Renderer for ColdChain Rev G Package.
 * Renders directly from parsed KiCad (.kicad_pcb), STEP-geometry.json, BOM.csv & CPL.csv:
 *   - Concave ear-clipped FR-4 substrate with thermal isolation slot cutout & mounting bores
 *   - Real F.Cu / B.Cu copper traces, ENIG pads, through-hole vias & silkscreen lines
 *   - Color-coded & cylindrical/box 3D packages (DevKits, sensors, TO-39 barrel, 1F supercap, LEDs, piezo, pogo pins)
 *   - Stackup Z-explode slider, solder-mask X-ray toggle, top/bottom flip & GPU pixel picking
 */

(() => {
  "use strict";

  const M4 = {
    identity() {
      return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    },
    multiply(a, b) {
      const out = new Float32Array(16);
      for (let c = 0; c < 4; c++) {
        for (let r = 0; r < 4; r++) {
          out[c * 4 + r] =
            a[0 * 4 + r] * b[c * 4 + 0] +
            a[1 * 4 + r] * b[c * 4 + 1] +
            a[2 * 4 + r] * b[c * 4 + 2] +
            a[3 * 4 + r] * b[c * 4 + 3];
        }
      }
      return out;
    },
    translate(tx, ty, tz) {
      const m = M4.identity();
      m[12] = tx;
      m[13] = ty;
      m[14] = tz;
      return m;
    },
    perspective(fovY, aspect, near, far) {
      const f = 1.0 / Math.tan(fovY * 0.5);
      const nf = 1.0 / (near - far);
      const m = new Float32Array(16);
      m[0] = f / aspect;
      m[5] = f;
      m[10] = (far + near) * nf;
      m[11] = -1;
      m[14] = 2 * far * near * nf;
      return m;
    },
    lookAt(eye, target, up) {
      let zx = eye[0] - target[0];
      let zy = eye[1] - target[1];
      let zz = eye[2] - target[2];
      let len = Math.hypot(zx, zy, zz) || 1;
      zx /= len;
      zy /= len;
      zz /= len;

      let xx = up[1] * zz - up[2] * zy;
      let xy = up[2] * zx - up[0] * zz;
      let xz = up[0] * zy - up[1] * zx;
      len = Math.hypot(xx, xy, xz) || 1;
      xx /= len;
      xy /= len;
      xz /= len;

      const yx = zy * xz - zz * xy;
      const yy = zz * xx - zx * xz;
      const yz = zx * xy - zy * xx;

      return new Float32Array([
        xx, yx, zx, 0,
        xy, yy, zy, 0,
        xz, yz, zz, 0,
        -(xx * eye[0] + xy * eye[1] + xz * eye[2]),
        -(yx * eye[0] + yy * eye[1] + yz * eye[2]),
        -(zx * eye[0] + zy * eye[1] + zz * eye[2]),
        1,
      ]);
    },
  };

  function transformPoint(m, p) {
    const x = p[0], y = p[1], z = p[2];
    const w = m[3] * x + m[7] * y + m[11] * z + m[15] || 1;
    return [
      (m[0] * x + m[4] * y + m[8] * z + m[12]) / w,
      (m[1] * x + m[5] * y + m[9] * z + m[13]) / w,
      (m[2] * x + m[6] * y + m[10] * z + m[14]) / w,
      w,
    ];
  }

  // -------------------------------------------------------------------------
  // Ear-Clipping Concave 2D Polygon Triangulator (for Edge.Cuts w/ slot notch)
  // -------------------------------------------------------------------------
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
    const hasNeg = d1 < -1e-7 || d2 < -1e-7 || d3 < -1e-7;
    const hasPos = d1 > 1e-7 || d2 > 1e-7 || d3 > 1e-7;
    return !(hasNeg && hasPos);
  }

  function triangulatePolygon2D(loopPts) {
    let pts = loopPts.map((p) => [p[0], p[1]]);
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
        const a = pts[i0], b = pts[i1], c = pts[i2];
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

  // -------------------------------------------------------------------------
  // Mesh Builder (World coords: wx = bx - cx, wy = bz, wz = -(by - cy))
  // -------------------------------------------------------------------------
  class MeshAcc {
    constructor() {
      this.pos = [];
      this.nor = [];
      this.col = [];
    }
    tri(a, b, c, n, col) {
      this.pos.push(...a, ...b, ...c);
      this.nor.push(...n, ...n, ...n);
      this.col.push(...col, ...col, ...col);
    }
    quad(a, b, c, d, n, col) {
      this.tri(a, b, c, n, col);
      this.tri(a, c, d, n, col);
    }
    box(cx, cy, cz, sx, sy, sz, col) {
      const hx = sx * 0.5, hy = sy * 0.5, hz = sz * 0.5;
      const x0 = cx - hx, x1 = cx + hx;
      const y0 = cy - hy, y1 = cy + hy;
      const z0 = cz - hz, z1 = cz + hz;
      this.quad([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], [0, 1, 0], col);
      this.quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [0, -1, 0], col);
      this.quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0, 1], col);
      this.quad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [0, 0, -1], col);
      this.quad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [1, 0, 0], col);
      this.quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [-1, 0, 0], col);
    }
    rotRect(cx, wy, cz, sx, sy_thick, sz, rotDeg, col) {
      const rad = (-rotDeg * Math.PI) / 180;
      const co = Math.cos(rad), si = Math.sin(rad);
      const hx = sx * 0.5, hz = sz * 0.5;
      const corners = [[-hx, -hz], [hx, -hz], [hx, hz], [-hx, hz]].map(([dx, dz]) => [
        cx + dx * co - dz * si,
        cz + dx * si + dz * co,
      ]);
      const y0 = wy - sy_thick * 0.5, y1 = wy + sy_thick * 0.5;
      this.quad([corners[0][0], y1, corners[0][1]], [corners[1][0], y1, corners[1][1]], [corners[2][0], y1, corners[2][1]], [corners[3][0], y1, corners[3][1]], [0, 1, 0], col);
      this.quad([corners[3][0], y0, corners[3][1]], [corners[2][0], y0, corners[2][1]], [corners[1][0], y0, corners[1][1]], [corners[0][0], y0, corners[0][1]], [0, -1, 0], col);
      for (let i = 0; i < 4; i++) {
        const p1 = corners[i], p2 = corners[(i + 1) % 4];
        const ex = p2[0] - p1[0], ez = p2[1] - p1[1];
        const l = Math.hypot(ex, ez) || 1;
        this.quad([p1[0], y0, p1[1]], [p2[0], y0, p2[1]], [p2[0], y1, p2[1]], [p1[0], y1, p1[1]], [ez / l, 0, -ex / l], col);
      }
    }
    cylinder(cx, cy, cz, radius, height, segs, col) {
      const y0 = cy - height * 0.5, y1 = cy + height * 0.5;
      for (let i = 0; i < segs; i++) {
        const a0 = (i / segs) * Math.PI * 2;
        const a1 = ((i + 1) / segs) * Math.PI * 2;
        const c0 = Math.cos(a0), s0 = Math.sin(a0);
        const c1 = Math.cos(a1), s1 = Math.sin(a1);
        const x0 = cx + c0 * radius, z0 = cz + s0 * radius;
        const x1 = cx + c1 * radius, z1 = cz + s1 * radius;
        this.tri([cx, y1, cz], [x1, y1, z1], [x0, y1, z0], [0, 1, 0], col);
        this.tri([cx, y0, cz], [x0, y0, z0], [x1, y0, z1], [0, -1, 0], col);
        const nx = (c0 + c1) * 0.5, nz = (s0 + s1) * 0.5;
        const nl = Math.hypot(nx, nz) || 1;
        this.quad([x0, y0, z0], [x1, y0, z1], [x1, y1, z1], [x0, y1, z0], [nx / nl, 0, nz / nl], col);
      }
    }
    cylinderX(cx, cy, cz, radius, lenX, segs, col) {
      const x0 = cx - lenX * 0.5, x1 = cx + lenX * 0.5;
      for (let i = 0; i < segs; i++) {
        const a0 = (i / segs) * Math.PI * 2;
        const a1 = ((i + 1) / segs) * Math.PI * 2;
        const c0 = Math.cos(a0), s0 = Math.sin(a0);
        const c1 = Math.cos(a1), s1 = Math.sin(a1);
        const y0 = cy + c0 * radius, z0 = cz + s0 * radius;
        const y1 = cy + c1 * radius, z1 = cz + s1 * radius;
        this.tri([x1, cy, cz], [x1, y0, z0], [x1, y1, z1], [1, 0, 0], col);
        this.tri([x0, cy, cz], [x0, y1, z1], [x0, y0, z0], [-1, 0, 0], col);
        const ny = (c0 + c1) * 0.5, nz = (s0 + s1) * 0.5;
        const nl = Math.hypot(ny, nz) || 1;
        this.quad([x0, y0, z0], [x1, y0, z0], [x1, y1, z1], [x0, y1, z1], [0, ny / nl, nz / nl], col);
      }
    }
    traceSeg(x1, z1, x2, z2, wy, width, thick, col) {
      const dx = x2 - x1, dz = z2 - z1;
      const len = Math.hypot(dx, dz);
      const r = width * 0.5;
      if (len < 1e-4) {
        this.cylinder(x1, wy, z1, r, thick, 10, col);
        return;
      }
      const nx = -dz / len * r;
      const nz = dx / len * r;
      const y0 = wy - thick * 0.5, y1 = wy + thick * 0.5;
      const a = [x1 + nx, z1 + nz], b = [x2 + nx, z2 + nz], c = [x2 - nx, z2 - nz], d = [x1 - nx, z1 - nz];
      this.quad([a[0], y1, a[1]], [b[0], y1, b[1]], [c[0], y1, c[1]], [d[0], y1, d[1]], [0, 1, 0], col);
      this.quad([d[0], y0, d[1]], [c[0], y0, c[1]], [b[0], y0, b[1]], [a[0], y0, a[1]], [0, -1, 0], col);
      this.quad([a[0], y0, a[1]], [b[0], y0, b[1]], [b[0], y1, b[1]], [a[0], y1, a[1]], [nx / r, 0, nz / r], col);
      this.quad([c[0], y0, c[1]], [d[0], y0, d[1]], [d[0], y1, d[1]], [c[0], y1, c[1]], [-nx / r, 0, -nz / r], col);
      this.cylinder(x1, wy, z1, r, thick, 8, col);
      this.cylinder(x2, wy, z2, r, thick, 8, col);
    }
  }

  function hexRgb(hex) {
    const clean = hex.replace("#", "");
    return [
      parseInt(clean.slice(0, 2), 16) / 255,
      parseInt(clean.slice(2, 4), 16) / 255,
      parseInt(clean.slice(4, 6), 16) / 255,
    ];
  }

  function encodeIdColor(idx) {
    const id = idx + 1;
    return [((id >> 16) & 255) / 255, ((id >> 8) & 255) / 255, (id & 255) / 255];
  }

  const VERT_SRC = `#version 300 es
    precision highp float;
    layout(location = 0) in vec3 a_pos;
    layout(location = 1) in vec3 a_nor;
    layout(location = 2) in vec3 a_col;
    uniform mat4 u_mvp;
    uniform mat4 u_model;
    out vec3 v_nor;
    out vec3 v_col;
    out vec3 v_world;
    void main() {
      vec4 wp = u_model * vec4(a_pos, 1.0);
      v_world = wp.xyz;
      v_nor = mat3(u_model) * a_nor;
      v_col = a_col;
      gl_Position = u_mvp * wp;
    }
  `;

  const FRAG_SRC = `#version 300 es
    precision highp float;
    in vec3 v_nor;
    in vec3 v_col;
    in vec3 v_world;
    uniform vec3 u_eye;
    uniform float u_alpha;
    uniform float u_pick;
    uniform vec3 u_pick_col;
    uniform float u_highlight;
    out vec4 outColor;
    void main() {
      if (u_pick > 0.5) {
        outColor = vec4(u_pick_col, 1.0);
        return;
      }
      vec3 N = normalize(v_nor);
      vec3 V = normalize(u_eye - v_world);
      vec3 L1 = normalize(vec3(0.55, 0.85, 0.45));
      vec3 L2 = normalize(vec3(-0.65, -0.5, -0.4));
      float d1 = max(dot(N, L1), 0.0);
      float d2 = max(dot(N, L2), 0.0) * 0.45;
      vec3 H1 = normalize(L1 + V);
      float spec = pow(max(dot(N, H1), 0.0), 42.0) * 0.35;
      float rim = pow(1.0 - max(abs(dot(N, V)), 0.0), 3.0) * 0.14;
      vec3 lit = v_col * (0.42 + 0.58 * d1 + d2) + vec3(spec) + vec3(0.65, 0.82, 1.0) * rim;
      if (u_highlight > 0.5) {
        lit = mix(lit, vec3(0.941, 0.439, 0.310), 0.40);
      }
      outColor = vec4(lit, u_alpha);
    }
  `;

  function createProgram(gl, vsSrc, fsSrc) {
    const compile = (type, src) => {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      return sh;
    };
    const prog = gl.createProgram();
    gl.attachShader(prog, compile(gl.VERTEX_SHADER, vsSrc));
    gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, fsSrc));
    gl.linkProgram(prog);
    return prog;
  }

  class DFP10PcbViewport {
    constructor(canvas, overlayCanvas, pcbData, callbacks = {}) {
      this.canvas = canvas;
      this.overlay = overlayCanvas;
      this.ctx2d = overlayCanvas.getContext("2d");
      this.data = pcbData;
      this.cb = callbacks;

      this.gl = canvas.getContext("webgl2", { antialias: true, alpha: false, preserveDrawingBuffer: true });
      if (!this.gl) {
        throw new Error("WebGL2 unavailable for PCB viewport");
      }

      this.prog = createProgram(this.gl, VERT_SRC, FRAG_SRC);
      this.u = {
        mvp: this.gl.getUniformLocation(this.prog, "u_mvp"),
        model: this.gl.getUniformLocation(this.prog, "u_model"),
        eye: this.gl.getUniformLocation(this.prog, "u_eye"),
        alpha: this.gl.getUniformLocation(this.prog, "u_alpha"),
        pick: this.gl.getUniformLocation(this.prog, "u_pick"),
        pickCol: this.gl.getUniformLocation(this.prog, "u_pick_col"),
        highlight: this.gl.getUniformLocation(this.prog, "u_highlight"),
      };

      this.boardIndex = 0;
      this.explode = 0;
      this.selectedRef = null;
      this.hoveredRef = null;
      this.layers = {
        topCopper: true,
        botCopper: true,
        solderMask: true,
        silkscreen: true,
        parts: true,
        modules: true,
        labels: true,
      };

      this.cam = {
        yaw: 0.58,
        pitch: 0.85,
        dist: 185,
        target: [0, 2, 0],
      };

      this.drag = { active: false, button: 0, x: 0, y: 0, moved: false };
      this.pickFbo = null;
      this.pickTex = null;
      this.pickDepth = null;
      this.pickW = 0;
      this.pickH = 0;

      this.scene = null;
      this.loadBoard(0);
      this._bindEvents();
      this._resize();
      this._loop();
    }

    _toWorld(bx, by, bz) {
      return [bx - this.cx, bz - 0.8, -(by - this.cy)];
    }

    _upload(acc) {
      const gl = this.gl;
      const vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      const pushBuf = (loc, arr) => {
        const buf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(arr), gl.STATIC_DRAW);
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, 3, gl.FLOAT, false, 0, 0);
        return buf;
      };
      const bufs = [pushBuf(0, acc.pos), pushBuf(1, acc.nor), pushBuf(2, acc.col)];
      gl.bindVertexArray(null);
      return { vao, bufs, count: acc.pos.length / 3 };
    }

    _destroyScene() {
      const gl = this.gl;
      if (!this.scene) return;
      const disposeMesh = (m) => {
        if (!m) return;
        gl.deleteVertexArray(m.vao);
        m.bufs.forEach((b) => gl.deleteBuffer(b));
      };
      disposeMesh(this.scene.fr4);
      disposeMesh(this.scene.maskTop);
      disposeMesh(this.scene.maskBot);
      disposeMesh(this.scene.cuTop);
      disposeMesh(this.scene.cuBot);
      disposeMesh(this.scene.silkTop);
      disposeMesh(this.scene.silkBot);
      disposeMesh(this.scene.vias);
      this.scene.compBatches.forEach((c) => disposeMesh(c.mesh));
      this.scene = null;
    }

    loadBoard(idx) {
      this._destroyScene();
      this.boardIndex = idx;
      const b = this.data.boards[idx];
      this.board = b;
      const [bw, bh] = b.board_mm;
      this.cx = bw * 0.5;
      this.cy = -bh * 0.5;
      this.selectedRef = b.components[0]?.ref || null;
      this.hoveredRef = null;

      // 1. FR-4 Core & Solder Mask Skin
      const fr4Acc = new MeshAcc();
      const maskTopAcc = new MeshAcc();
      const maskBotAcc = new MeshAcc();
      const colCore = [0.56, 0.58, 0.36];
      const colMask = [0.06, 0.38, 0.22];
      const colMaskBot = [0.05, 0.33, 0.19];

      const loopWorld = b.outline_loops[0].map(([bx, by]) => [bx - this.cx, -(by - this.cy)]);
      const { ccwPts, tris } = triangulatePolygon2D(loopWorld);

      for (const [p0, p1, p2] of tris) {
        // Core bottom & top
        fr4Acc.tri([p0[0], 0.78, p0[1]], [p1[0], 0.78, p1[1]], [p2[0], 0.78, p2[1]], [0, -1, 0], colCore);
        fr4Acc.tri([p0[0], -0.78, p0[1]], [p2[0], -0.78, p2[1]], [p1[0], -0.78, p1[1]], [0, 1, 0], colCore);
        // Top & bottom soldermask skins
        maskTopAcc.tri([p0[0], 0.805, p0[1]], [p2[0], 0.805, p2[1]], [p1[0], 0.805, p1[1]], [0, 1, 0], colMask);
        maskBotAcc.tri([p0[0], -0.805, p0[1]], [p1[0], -0.805, p1[1]], [p2[0], -0.805, p2[1]], [0, -1, 0], colMaskBot);
      }
      // Perimeter & slot side walls
      for (let i = 0; i < ccwPts.length; i++) {
        const a = ccwPts[i];
        const c = ccwPts[(i + 1) % ccwPts.length];
        const ex = c[0] - a[0], ez = c[1] - a[1];
        const el = Math.hypot(ex, ez) || 1;
        // Outside normal for CCW in (x, z) -> right-hand outward (-ez, ex) or check orientation
        fr4Acc.quad([a[0], -0.8, a[1]], [c[0], -0.8, c[1]], [c[0], 0.8, c[1]], [a[0], 0.8, a[1]], [-ez / el, 0, ex / el], colCore);
      }
      // Mounting hole dark bores + copper annular rings
      for (const [hx, hy, dia] of b.mounting_holes) {
        const [wx, , wz] = this._toWorld(hx, hy, 0.8);
        fr4Acc.cylinder(wx, 0, wz, dia * 0.52, 1.66, 16, [0.09, 0.11, 0.14]);
        fr4Acc.cylinder(wx, 0.815, wz, dia * 0.72, 0.04, 16, [0.92, 0.75, 0.24]);
        fr4Acc.cylinder(wx, -0.815, wz, dia * 0.72, 0.04, 16, [0.92, 0.75, 0.24]);
      }

      // 2. Top & Bottom Copper Traces & Pads
      const cuTopAcc = new MeshAcc();
      const cuBotAcc = new MeshAcc();
      const viaAcc = new MeshAcc();
      const colTraceF = [0.85, 0.62, 0.18];
      const colTraceB = [0.76, 0.54, 0.15];
      const colPadGold = [0.96, 0.78, 0.26];
      const colViaGold = [0.90, 0.72, 0.25];
      const colDrill = [0.06, 0.08, 0.10];

      for (const [x1, y1, x2, y2, w] of b.traces["F.Cu"]) {
        const [wx1, , wz1] = this._toWorld(x1, y1, 1.6);
        const [wx2, , wz2] = this._toWorld(x2, y2, 1.6);
        cuTopAcc.traceSeg(wx1, wz1, wx2, wz2, 0.822, w, 0.035, colTraceF);
      }
      for (const [x1, y1, x2, y2, w] of b.traces["B.Cu"]) {
        const [wx1, , wz1] = this._toWorld(x1, y1, 0);
        const [wx2, , wz2] = this._toWorld(x2, y2, 0);
        cuBotAcc.traceSeg(wx1, wz1, wx2, wz2, -0.822, w, 0.035, colTraceB);
      }
      for (const [px, py, pw, ph, prot, isCircle, lmask, drill] of b.pads) {
        const [wx, , wz] = this._toWorld(px, py, 0.8);
        const drawPad = (acc, wy) => {
          if (isCircle) {
            acc.cylinder(wx, wy, wz, pw * 0.5, 0.045, 12, colPadGold);
          } else {
            acc.rotRect(wx, wy, wz, pw, 0.045, ph, prot, colPadGold);
          }
        };
        if (lmask & 1) drawPad(cuTopAcc, 0.832);
        if (lmask & 2) drawPad(cuBotAcc, -0.832);
        if (drill > 0) {
          viaAcc.cylinder(wx, 0, wz, drill * 0.48, 1.72, 10, colDrill);
        }
      }
      for (const [vx, vy, vsz, vdr] of b.vias) {
        const [wx, , wz] = this._toWorld(vx, vy, 0.8);
        viaAcc.cylinder(wx, 0, wz, vsz * 0.5, 1.67, 10, colViaGold);
        viaAcc.cylinder(wx, 0, wz, vdr * 0.45, 1.70, 8, colDrill);
      }

      // 3. Silkscreen (F.SilkS & B.SilkS)
      const silkTopAcc = new MeshAcc();
      const silkBotAcc = new MeshAcc();
      const colSilk = [0.95, 0.96, 0.98];
      for (const [x1, y1, x2, y2, side] of b.silk) {
        const [wx1, , wz1] = this._toWorld(x1, y1, 0.8);
        const [wx2, , wz2] = this._toWorld(x2, y2, 0.8);
        if (side === 0) silkTopAcc.traceSeg(wx1, wz1, wx2, wz2, 0.828, 0.16, 0.02, colSilk);
        else silkBotAcc.traceSeg(wx1, wz1, wx2, wz2, -0.828, 0.16, 0.02, colSilk);
      }

      // 4. 3D Component Packages from STEP-geometry.json + CPL
      const compBatches = b.components.map((comp, cidx) => {
        const opaqueAcc = new MeshAcc();
        const transAcc = new MeshAcc();
        let isAnyTrans = false;
        let hasModule = false;
        let anyTop = comp.side !== "bottom";

        for (const body of comp.bodies) {
          const [bx0, by0, bz0, bx1, by1, bz1] = body.bounds;
          const m = String(body.model).toLowerCase();
          const [wx, wy, wz] = this._toWorld((bx0 + bx1) * 0.5, (by0 + by1) * 0.5, (bz0 + bz1) * 0.5);
          const sx = Math.max(0.4, Math.abs(bx1 - bx0));
          const sz = Math.max(0.4, Math.abs(by1 - by0));
          const sy = Math.max(0.35, Math.abs(bz1 - bz0));
          if (body.is_module) hasModule = true;

          // Choose realistic engineering color by model type
          let col = hexRgb(comp.color);
          let targetAcc = opaqueAcc;
          let alphaTrans = false;

          if (m.includes("led_amber")) col = [0.96, 0.65, 0.08];
          else if (m.includes("led_green")) col = [0.16, 0.80, 0.36];
          else if (m.includes("led_red")) col = [0.92, 0.22, 0.22];
          else if (m.includes("led_blue")) col = [0.22, 0.55, 0.96];
          else if (m.includes("rgb")) col = [0.25, 0.82, 0.95];
          else if (m.includes("pogo")) col = [0.95, 0.78, 0.22];
          else if (m.includes("terminal")) col = [0.08, 0.56, 0.32];
          else if (m.includes("xh")) col = [0.90, 0.89, 0.84];
          else if (m.includes("socket")) col = [0.14, 0.16, 0.20];
          else if (m.includes("c0805")) col = [0.78, 0.56, 0.34];
          else if (m.includes("r0805")) col = [0.15, 0.17, 0.21];
          else if (m.includes("f1812")) col = [0.18, 0.52, 0.30];
          else if (m.includes("sod123") || m.includes("jumper")) col = [0.16, 0.18, 0.22];
          else if (m.includes("radial_sc")) col = [0.12, 0.28, 0.58];
          else if (m.includes("radial_470")) col = [0.18, 0.20, 0.26];
          else if (m.includes("piezo")) col = [0.12, 0.14, 0.17];
          else if (m.includes("buck")) col = [0.08, 0.36, 0.68];
          else if (m.includes("fpc")) col = [0.85, 0.83, 0.78];
          else if (m.includes("module_j_bat")) {
            col = [0.22, 0.27, 0.34];
            alphaTrans = true;
          } else if (m.includes("module_j_gps")) {
            col = [0.84, 0.78, 0.66];
          } else if (m.includes("module_j2_j1") || m.includes("module_u1")) {
            col = [0.15, 0.19, 0.26];
          } else if (m.includes("module_u_lora")) {
            col = [0.08, 0.42, 0.56];
          } else if (m.includes("module_j_ir")) {
            col = [0.38, 0.22, 0.56];
          } else if (body.is_module) {
            col = [0.09, 0.34, 0.52];
          }

          if (alphaTrans) {
            targetAcc = transAcc;
            isAnyTrans = true;
            // Draw inner dual horizontal ER14505 Li-SOCl2 AA cells inside holder
            const cellR = Math.min(sz * 0.21, 6.5);
            opaqueAcc.cylinderX(wx, wy + 0.5, wz - sz * 0.23, cellR, sx * 0.84, 16, [0.76, 0.82, 0.87]);
            opaqueAcc.cylinderX(wx, wy + 0.5, wz + sz * 0.23, cellR, sx * 0.84, 16, [0.76, 0.82, 0.87]);
          }

          if (body.hint === "helical" || m.includes("helical")) {
            // Wound copper/brass 433 MHz internal helical coil antenna extending along +X
            const coilR = Math.min(sz, sy) * 0.42;
            const nTurns = 7;
            targetAcc.box(wx - sx * 0.42, wy, wz, 2.2, sy * 0.45, sz * 0.45, [0.88, 0.72, 0.24]);
            for (let k = 0; k < nTurns; k++) {
              const cxTurn = wx - sx * 0.30 + (k / (nTurns - 1)) * sx * 0.72;
              targetAcc.cylinderX(cxTurn, wy, wz, coilR, 0.78, 14, [0.85, 0.56, 0.22]);
            }
          } else if (body.hint === "cyl") {
            const rad = Math.min(sx, sz) * 0.48;
            targetAcc.cylinder(wx, wy, wz, rad, sy, 18, col);
            if (m.includes("radial_470") || m.includes("radial_sc")) {
              targetAcc.cylinder(wx, wy + sy * 0.5 + 0.04, wz, rad * 0.82, 0.08, 16, [0.82, 0.84, 0.88]);
            }
          } else if (body.hint === "ir_can") {
            // PCB carrier + downward metallic TO-39 barrel
            const boardH = Math.min(sy * 0.3, 1.6);
            targetAcc.box(wx, wy + sy * 0.5 - boardH * 0.5, wz, sx, boardH, sz, col);
            targetAcc.cylinder(wx, wy - boardH * 0.35, wz, Math.min(sx, sz) * 0.24, sy - boardH * 0.6, 18, [0.76, 0.79, 0.83]);
          } else {
            targetAcc.box(wx, wy, wz, sx, sy, sz, col);
            if (m.includes("module_j2_j1") || m.includes("module_u1")) {
              // Metallic ESP32 RF shield can top detail
              targetAcc.box(wx + sx * 0.16, wy + sy * 0.5 + 0.7, wz, sx * 0.34, 1.4, Math.min(sz * 0.76, 16), [0.76, 0.79, 0.84]);
            } else if (m.includes("module_j_gps")) {
              // Silver feed patch & center dimple on ceramic GPS patch
              targetAcc.box(wx, wy + sy * 0.5 + 0.12, wz, sx * 0.84, 0.24, sz * 0.84, [0.78, 0.80, 0.82]);
              targetAcc.cylinder(wx, wy + sy * 0.5 + 0.3, wz, 1.4, 0.2, 12, [0.86, 0.68, 0.20]);
            }
          }
        }

        // Compute world anchor at top of component for label & highlight
        let maxWy = -999, minWy = 999, anchorX = 0, anchorZ = 0;
        if (comp.bodies.length) {
          const last = comp.bodies[comp.bodies.length - 1].bounds;
          const [ax, , az] = this._toWorld((last[0] + last[3]) * 0.5, (last[1] + last[4]) * 0.5, 0);
          anchorX = ax;
          anchorZ = az;
          for (const bd of comp.bodies) {
            maxWy = Math.max(maxWy, bd.bounds[5] - 0.8);
            minWy = Math.min(minWy, bd.bounds[2] - 0.8);
          }
        }

        return {
          comp,
          idx: cidx,
          mesh: this._upload(opaqueAcc),
          transMesh: isAnyTrans ? this._upload(transAcc) : null,
          pickCol: encodeIdColor(cidx),
          hasModule,
          anyTop,
          anchor: [anchorX, anyTop ? maxWy + 1.2 : minWy - 1.2, anchorZ],
        };
      });

      this.scene = {
        fr4: this._upload(fr4Acc),
        maskTop: this._upload(maskTopAcc),
        maskBot: this._upload(maskBotAcc),
        cuTop: this._upload(cuTopAcc),
        cuBot: this._upload(cuBotAcc),
        silkTop: this._upload(silkTopAcc),
        silkBot: this._upload(silkBotAcc),
        vias: this._upload(viaAcc),
        compBatches,
      };

      this.setPreset("iso");
      this.cb.onSelect?.(this.getComponent(this.selectedRef));
    }

    getComponent(ref) {
      return this.board?.components.find((c) => c.ref === ref) || null;
    }

    selectComponent(ref, focusCamera = false) {
      this.selectedRef = ref;
      const batch = this.scene?.compBatches.find((c) => c.comp.ref === ref);
      if (batch && focusCamera) {
        this.cam.target = [batch.anchor[0] * 0.5, 0, batch.anchor[2] * 0.5];
        this.cam.pitch = batch.anyTop ? 0.85 : -0.85;
        this.cam.dist = Math.min(this.cam.dist, 130);
      }
      this.cb.onSelect?.(batch ? batch.comp : null);
    }

    setPreset(name) {
      const span = Math.max(this.board.board_mm[0], this.board.board_mm[1]);
      if (name === "iso") {
        this.cam = { yaw: 0.62, pitch: 0.78, dist: span * 1.45, target: [0, 2, 0] };
      } else if (name === "top") {
        this.cam = { yaw: 0.0, pitch: 1.49, dist: span * 1.38, target: [0, 0, 0] };
      } else if (name === "bottom") {
        this.cam = { yaw: 0.0, pitch: -1.49, dist: span * 1.38, target: [0, 0, 0] };
      } else if (name === "edge") {
        this.cam = { yaw: 0.25, pitch: 0.14, dist: span * 1.25, target: [0, 2, 0] };
      }
    }

    setExplode(v) {
      this.explode = Math.max(0, Math.min(1, v));
    }

    setLayer(name, visible) {
      this.layers[name] = Boolean(visible);
    }

    _layerShift(anyTop, hasModule) {
      const e = this.explode;
      if (!e) return 0;
      if (anyTop) return hasModule ? 24 * e : 11 * e;
      return hasModule ? -22 * e : -11 * e;
    }

    _bindEvents() {
      const el = this.canvas;
      el.addEventListener("pointerdown", (e) => {
        this.drag = { active: true, button: e.button, x: e.clientX, y: e.clientY, moved: false };
        el.setPointerCapture(e.pointerId);
      });
      el.addEventListener("pointermove", (e) => {
        if (this.drag.active) {
          const dx = e.clientX - this.drag.x;
          const dy = e.clientY - this.drag.y;
          if (Math.hypot(dx, dy) > 2) this.drag.moved = true;
          this.drag.x = e.clientX;
          this.drag.y = e.clientY;
          if (e.buttons === 2 || e.shiftKey || this.drag.button === 2) {
            const s = this.cam.dist * 0.0018;
            const cy = Math.cos(this.cam.yaw), sy = Math.sin(this.cam.yaw);
            this.cam.target[0] -= (dx * cy + dy * sy) * s;
            this.cam.target[2] -= (-dx * sy + dy * cy) * s;
          } else {
            this.cam.yaw -= dx * 0.008;
            this.cam.pitch = Math.max(-1.51, Math.min(1.51, this.cam.pitch + dy * 0.008));
          }
        } else {
          this.hoveredRef = this._pickAt(e.clientX, e.clientY);
          this.canvas.style.cursor = this.hoveredRef ? "pointer" : "grab";
        }
      });
      el.addEventListener("pointerup", (e) => {
        const wasMoved = this.drag.moved;
        this.drag.active = false;
        if (!wasMoved) {
          const ref = this._pickAt(e.clientX, e.clientY);
          if (ref) this.selectComponent(ref, false);
        }
      });
      el.addEventListener("contextmenu", (e) => e.preventDefault());
      el.addEventListener("wheel", (e) => {
        e.preventDefault();
        this.cam.dist = Math.max(42, Math.min(340, this.cam.dist * (1 + e.deltaY * 0.001)));
      }, { passive: false });
      window.addEventListener("resize", () => this._resize());
      if (typeof ResizeObserver !== "undefined") {
        new ResizeObserver(() => this._resize()).observe(this.canvas);
      }
    }

    _resize() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(300, Math.floor(this.canvas.clientWidth * dpr));
      const h = Math.max(240, Math.floor(this.canvas.clientHeight * dpr));
      if (this.canvas.width !== w || this.canvas.height !== h) {
        this.canvas.width = w;
        this.canvas.height = h;
        this.overlay.width = w;
        this.overlay.height = h;
      }
    }

    _ensurePickTarget(w, h) {
      if (this.pickW === w && this.pickH === h && this.pickFbo) return;
      const gl = this.gl;
      if (this.pickFbo) {
        gl.deleteFramebuffer(this.pickFbo);
        gl.deleteTexture(this.pickTex);
        gl.deleteRenderbuffer(this.pickDepth);
      }
      this.pickW = w;
      this.pickH = h;
      this.pickTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.pickTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      this.pickDepth = gl.createRenderbuffer();
      gl.bindRenderbuffer(gl.RENDERBUFFER, this.pickDepth);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, w, h);
      this.pickFbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.pickFbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.pickTex, 0);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, this.pickDepth);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    _viewProj() {
      const { yaw, pitch, dist, target } = this.cam;
      const cp = Math.cos(pitch);
      const eye = [
        target[0] + dist * cp * Math.sin(yaw),
        target[1] + dist * Math.sin(pitch),
        target[2] + dist * cp * Math.cos(yaw),
      ];
      const aspect = this.canvas.width / Math.max(1, this.canvas.height);
      const proj = M4.perspective((38 * Math.PI) / 180, aspect, 1.0, 900.0);
      const view = M4.lookAt(eye, target, [0, 1, 0]);
      return { eye, vp: M4.multiply(proj, view) };
    }

    _drawBatch(mesh, modelMat, vp, alpha, pickCol = null, highlight = false) {
      if (!mesh || !mesh.count) return;
      const gl = this.gl;
      gl.bindVertexArray(mesh.vao);
      gl.uniformMatrix4fv(this.u.model, false, modelMat);
      gl.uniformMatrix4fv(this.u.mvp, false, M4.multiply(vp, modelMat));
      gl.uniform1f(this.u.alpha, alpha);
      gl.uniform1f(this.u.highlight, highlight ? 1.0 : 0.0);
      if (pickCol) {
        gl.uniform1f(this.u.pick, 1.0);
        gl.uniform3fv(this.u.pickCol, pickCol);
      } else {
        gl.uniform1f(this.u.pick, 0.0);
      }
      gl.drawArrays(gl.TRIANGLES, 0, mesh.count);
      gl.bindVertexArray(null);
    }

    _pickAt(clientX, clientY) {
      if (!this.scene) return null;
      const gl = this.gl;
      const rect = this.canvas.getBoundingClientRect();
      const dpr = this.canvas.width / Math.max(1, rect.width);
      const px = Math.floor((clientX - rect.left) * dpr);
      const py = this.canvas.height - 1 - Math.floor((clientY - rect.top) * dpr);
      if (px < 0 || py < 0 || px >= this.canvas.width || py >= this.canvas.height) return null;

      this._ensurePickTarget(this.canvas.width, this.canvas.height);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.pickFbo);
      gl.viewport(0, 0, this.canvas.width, this.canvas.height);
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST);
      gl.disable(gl.BLEND);
      gl.useProgram(this.prog);
      const { eye, vp } = this._viewProj();
      gl.uniform3fv(this.u.eye, eye);

      for (const b of this.scene.compBatches) {
        if (!this.layers.parts) continue;
        if (b.hasModule && !this.layers.modules) continue;
        const m = M4.translate(0, this._layerShift(b.anyTop, b.hasModule), 0);
        this._drawBatch(b.mesh, m, vp, 1.0, b.pickCol, false);
        if (b.transMesh) this._drawBatch(b.transMesh, m, vp, 1.0, b.pickCol, false);
      }
      const pix = new Uint8Array(4);
      gl.readPixels(px, py, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pix);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      const id = (pix[0] << 16) | (pix[1] << 8) | pix[2];
      if (id <= 0 || id > this.scene.compBatches.length) return null;
      return this.scene.compBatches[id - 1].comp.ref;
    }

    _render() {
      this._resize();
      if (!this.scene) return;
      const gl = this.gl;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, this.canvas.width, this.canvas.height);
      gl.clearColor(1.0, 0.969, 0.945, 1.0); // #fff7f1 warm presentation canvas
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.useProgram(this.prog);

      const { eye, vp } = this._viewProj();
      gl.uniform3fv(this.u.eye, eye);
      const I = M4.identity();
      const topCuMat = M4.translate(0, this.explode * 3.5, 0);
      const botCuMat = M4.translate(0, -this.explode * 3.5, 0);

      // Opaque FR-4 + Vias + Copper Traces + Silkscreen
      this._drawBatch(this.scene.fr4, I, vp, this.layers.solderMask ? 1.0 : 0.35);
      this._drawBatch(this.scene.vias, I, vp, 1.0);
      if (this.layers.topCopper) this._drawBatch(this.scene.cuTop, topCuMat, vp, 1.0);
      if (this.layers.botCopper) this._drawBatch(this.scene.cuBot, botCuMat, vp, 1.0);
      if (this.layers.silkscreen) {
        this._drawBatch(this.scene.silkTop, topCuMat, vp, 1.0);
        this._drawBatch(this.scene.silkBot, botCuMat, vp, 1.0);
      }

      // Component 3D packages (opaque first, translucent holders second)
      if (this.layers.parts) {
        for (const b of this.scene.compBatches) {
          if (b.hasModule && !this.layers.modules) continue;
          const m = M4.translate(0, this._layerShift(b.anyTop, b.hasModule), 0);
          const hl = b.comp.ref === this.selectedRef || b.comp.ref === this.hoveredRef;
          this._drawBatch(b.mesh, m, vp, 1.0, null, hl);
        }
      }

      // Solder mask skin (slightly translucent when solderMask is off)
      if (this.layers.solderMask) {
        this._drawBatch(this.scene.maskTop, I, vp, 0.86);
        this._drawBatch(this.scene.maskBot, I, vp, 0.86);
      } else {
        this._drawBatch(this.scene.maskTop, I, vp, 0.14);
        this._drawBatch(this.scene.maskBot, I, vp, 0.14);
      }

      if (this.layers.parts) {
        gl.depthMask(false);
        for (const b of this.scene.compBatches) {
          if (!b.transMesh || (b.hasModule && !this.layers.modules)) continue;
          const m = M4.translate(0, this._layerShift(b.anyTop, b.hasModule), 0);
          const hl = b.comp.ref === this.selectedRef || b.comp.ref === this.hoveredRef;
          this._drawBatch(b.transMesh, m, vp, 0.42, null, hl);
        }
        gl.depthMask(true);
      }

      this._drawOverlay(vp);
    }

    _drawOverlay(vp) {
      const ctx = this.ctx2d;
      const w = this.overlay.width, h = this.overlay.height;
      ctx.clearRect(0, 0, w, h);
      if (!this.layers.labels && !this.selectedRef && !this.hoveredRef) return;

      const dpr = this.canvas.width / Math.max(1, this.canvas.clientWidth);
      const keySet = new Set(["U2_L", "U1_L", "U_SHT", "U_VOC", "J_IR", "J_ACC", "J_SEC", "J_FL", "J_DOCK", "U1_PMIC", "C_SCAP", "J_BAT", "U_BUCK", "U_LORA", "J_GPS", "J_CELL", "J_PWR", "BZ1", "D_RGB", "D1", "D4", "J_TAMP"]);

      for (const b of this.scene.compBatches) {
        const ref = b.comp.ref;
        const isSel = ref === this.selectedRef;
        const isHov = ref === this.hoveredRef;
        if (!isSel && !isHov && !(this.layers.labels && keySet.has(ref))) continue;
        if (b.hasModule && !this.layers.modules) continue;

        const dy = this._layerShift(b.anyTop, b.hasModule);
        const clip = transformPoint(vp, [b.anchor[0], b.anchor[1] + dy, b.anchor[2]]);
        if (clip[2] < -1 || clip[2] > 1) continue;
        const sx = (clip[0] * 0.5 + 0.5) * w;
        const sy = (1 - (clip[1] * 0.5 + 0.5)) * h;

        ctx.save();
        ctx.font = `${isSel || isHov ? 700 : 600} ${Math.round(11 * dpr)}px ui-monospace, Consolas, monospace`;
        const label = isSel ? `${ref} · ${b.comp.val}` : ref;
        const tw = ctx.measureText(label).width;
        const px = sx - tw * 0.5 - 6 * dpr;
        const py = sy - 10 * dpr;
        const rw = tw + 12 * dpr;
        const rh = 18 * dpr;

        ctx.fillStyle = isSel ? "#f0704f" : isHov ? "#241614" : "rgba(255,250,246,0.92)";
        ctx.strokeStyle = isSel ? "#eb4a40" : "rgba(240,112,79,0.28)";
        ctx.lineWidth = Math.max(1, dpr);
        ctx.beginPath();
        ctx.roundRect(px, py, rw, rh, 5 * dpr);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = isSel || isHov ? "#ffffff" : "#241614";
        ctx.textBaseline = "middle";
        ctx.fillText(label, px + 6 * dpr, py + rh * 0.5 + 0.5 * dpr);
        ctx.restore();
      }
    }

    _loop() {
      this._render();
      requestAnimationFrame(() => this._loop());
    }
  }

  window.DFP10PcbViewport = DFP10PcbViewport;
})();
