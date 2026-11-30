/**
 * cad_engine.js
 * Zero-dependency WebGL2 Parametric CAD Engine for DFP-10 Prototype Explorer.
 * Supports:
 *   - Blinn-Phong + Fresnel rim PBR-inspired shading + translucency (X-Ray)
 *   - Pixel-exact offscreen color-ID GPU picking (hover & click selection)
 *   - Smooth orbit, pan, zoom, and camera fly-to presets
 *   - Real-time mechanical & electrical animations (explode, 0-105 deg flap,
 *     Pod dock/undock, D2F-01L wall-pry, D1-D4 light pipes, Cab RGB + 85 dB buzzer)
 *   - 3D-to-2D projected callout pins & 433 MHz LoRa Pod-to-Gateway link arcs
 */

(() => {
  "use strict";

  // -------------------------------------------------------------------------
  // Minimal Column-Major Mat4 & Vec3 Math
  // -------------------------------------------------------------------------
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
    rotateX(rad) {
      const c = Math.cos(rad);
      const s = Math.sin(rad);
      const m = M4.identity();
      m[5] = c;
      m[6] = s;
      m[9] = -s;
      m[10] = c;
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
    transformPoint(m, p) {
      const x = p[0], y = p[1], z = p[2];
      const w = m[3] * x + m[7] * y + m[11] * z + m[15] || 1;
      return [
        (m[0] * x + m[4] * y + m[8] * z + m[12]) / w,
        (m[1] * x + m[5] * y + m[9] * z + m[13]) / w,
        (m[2] * x + m[6] * y + m[10] * z + m[14]) / w,
      ];
    },
  };

  function b64ToFloat32(b64) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    return new Float32Array(bytes.buffer);
  }

  function hexToRgb(hex) {
    const h = (hex || "#94a3b8").replace("#", "");
    return [
      parseInt(h.slice(0, 2), 16) / 255,
      parseInt(h.slice(2, 4), 16) / 255,
      parseInt(h.slice(4, 6), 16) / 255,
    ];
  }

  // -------------------------------------------------------------------------
  // Shaders
  // -------------------------------------------------------------------------
  const VERT_SRC = `#version 300 es
  precision highp float;
  layout(location = 0) in vec3 aPos;
  layout(location = 1) in vec3 aNrm;
  layout(location = 2) in vec3 aCol;

  uniform mat4 uModel;
  uniform mat4 uViewProj;

  out vec3 vWorldPos;
  out vec3 vWorldNrm;
  out vec3 vCol;

  void main() {
    vec4 wp = uModel * vec4(aPos, 1.0);
    vWorldPos = wp.xyz;
    vWorldNrm = mat3(uModel) * aNrm;
    vCol = aCol;
    gl_Position = uViewProj * wp;
  }`;

  const FRAG_SRC = `#version 300 es
  precision highp float;
  in vec3 vWorldPos;
  in vec3 vWorldNrm;
  in vec3 vCol;

  uniform vec3 uColor;
  uniform float uUseVertCol;
  uniform vec3 uEmissive;
  uniform float uOpacity;
  uniform float uMetallic;
  uniform float uRoughness;
  uniform vec3 uCamPos;
  uniform float uHighlight; // 0=normal, 1=hovered, 2=selected, -1=dimmed

  out vec4 outColor;

  void main() {
    vec3 N = normalize(vWorldNrm);
    vec3 V = normalize(uCamPos - vWorldPos);

    // Key, fill, and back rim lights for crisp industrial CAD legibility
    vec3 L1 = normalize(vec3(0.55, 0.85, 0.72));
    vec3 L2 = normalize(vec3(-0.75, 0.35, 0.55));
    vec3 L3 = normalize(vec3(0.15, -0.5, -0.8));

    float diff1 = max(dot(N, L1), 0.0);
    float diff2 = max(dot(N, L2), 0.0) * 0.42;
    float diff3 = max(dot(N, L3), 0.0) * 0.28;

    // Hemisphere ambient (bright studio daylight)
    float hemi = 0.5 + 0.5 * N.y;
    vec3 ambient = mix(vec3(0.32, 0.37, 0.46), vec3(0.58, 0.65, 0.75), hemi);

    // Specular Blinn-Phong
    vec3 H1 = normalize(L1 + V);
    float shininess = mix(18.0, 96.0, 1.0 - uRoughness);
    float spec = pow(max(dot(N, H1), 0.0), shininess) * mix(0.30, 0.85, uMetallic);

    // Fresnel edge rim
    float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.0);

    vec3 baseCol = uUseVertCol > 0.5 ? vCol : uColor;
    vec3 lit = baseCol * (ambient + diff1 * 0.74 + diff2 + diff3) +
               mix(vec3(1.0), baseCol, uMetallic) * spec +
               vec3(0.95, 0.56, 0.40) * fresnel * 0.22 +
               uEmissive;

    if (uHighlight > 1.5) {
      lit = mix(lit, vec3(0.941, 0.439, 0.310), 0.34) + vec3(0.922, 0.290, 0.251) * 0.55 * fresnel;
    } else if (uHighlight > 0.5) {
      lit = mix(lit, vec3(1.0, 0.96, 0.92), 0.22) + vec3(0.953, 0.561, 0.396) * 0.8 * fresnel;
    } else if (uHighlight < -0.5) {
      lit = mix(lit, vec3(0.75, 0.62, 0.56), 0.15);
    }

    outColor = vec4(lit, uOpacity);
  }`;

  const PICK_FRAG_SRC = `#version 300 es
  precision highp float;
  uniform vec3 uPickColor;
  out vec4 outColor;
  void main() {
    outColor = vec4(uPickColor, 1.0);
  }`;

  const LINE_VERT_SRC = `#version 300 es
  precision highp float;
  layout(location = 0) in vec3 aPos;
  layout(location = 1) in vec3 aCol;
  uniform mat4 uViewProj;
  out vec3 vCol;
  void main() {
    vCol = aCol;
    gl_Position = uViewProj * vec4(aPos, 1.0);
  }`;

  const LINE_FRAG_SRC = `#version 300 es
  precision highp float;
  in vec3 vCol;
  out vec4 outColor;
  void main() {
    outColor = vec4(vCol, 0.45);
  }`;

  function compileProgram(gl, vSrc, fSrc) {
    const vs = gl.createShader(gl.VERTEX_SHADER);
    gl.shaderSource(vs, vSrc);
    gl.compileShader(vs);
    if (!gl.getShaderParameter(vs, gl.COMPILE_STATUS)) {
      throw new Error("VS: " + gl.getShaderInfoLog(vs));
    }
    const fs = gl.createShader(gl.FRAGMENT_SHADER);
    gl.shaderSource(fs, fSrc);
    gl.compileShader(fs);
    if (!gl.getShaderParameter(fs, gl.COMPILE_STATUS)) {
      throw new Error("FS: " + gl.getShaderInfoLog(fs));
    }
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      throw new Error("Link: " + gl.getProgramInfoLog(prog));
    }
    return prog;
  }

  // -------------------------------------------------------------------------
  // Main CADViewport Class
  // -------------------------------------------------------------------------
  class DFP10CadViewport {
    constructor(canvas, overlayCanvas, cadData, callbacks = {}) {
      this.canvas = canvas;
      this.overlay = overlayCanvas;
      this.ctx2d = overlayCanvas ? overlayCanvas.getContext("2d") : null;
      this.callbacks = callbacks;

      this.gl = canvas.getContext("webgl2", { antialias: true, alpha: true });
      if (!this.gl) {
        throw new Error("WebGL2 is required for the 3D CAD Explorer.");
      }

      this.parts = [];
      this.partMap = new Map();
      this.selectedId = null;
      this.hoveredId = null;

      // Simulation & Display State
      this.state = {
        explodeTarget: 0.0,
        explodeCurr: 0.0,
        flapOpen: false,
        flapAngleCurr: 0.0,
        podUndocked: false,
        undockCurr: 0.0,
        wallPried: false,
        pryCurr: 0.0,
        mode: "PRODUCT", // PRODUCT | FAST | CHECK | STANDBY
        xrayMode: false,
        wireframe: false,
        showIrCone: true,
        showWallPlane: true,
        showCallouts: true,
        showAllPins: false,
        subsystemFilter: 0, // 0=all, 1=Pod, 2=Cradle, 3=Gateway
      };

      // Camera spherical orbit state
      this.cam = {
        target: [5, 8, 6],
        targetGoal: [5, 8, 6],
        dist: 615,
        distGoal: 615,
        yaw: -0.55,
        yawGoal: -0.55,
        pitch: 0.34,
        pitchGoal: 0.34,
      };

      this._initGL(cadData);
      this._bindEvents();
      this._resize();
      this._rafId = requestAnimationFrame((t) => this._loop(t));
    }

    _initGL(cadData) {
      const gl = this.gl;
      this.progMain = compileProgram(gl, VERT_SRC, FRAG_SRC);
      this.progPick = compileProgram(gl, VERT_SRC, PICK_FRAG_SRC);
      this.progLine = compileProgram(gl, LINE_VERT_SRC, LINE_FRAG_SRC);

      this.locMain = {
        uModel: gl.getUniformLocation(this.progMain, "uModel"),
        uViewProj: gl.getUniformLocation(this.progMain, "uViewProj"),
        uColor: gl.getUniformLocation(this.progMain, "uColor"),
        uUseVertCol: gl.getUniformLocation(this.progMain, "uUseVertCol"),
        uEmissive: gl.getUniformLocation(this.progMain, "uEmissive"),
        uOpacity: gl.getUniformLocation(this.progMain, "uOpacity"),
        uMetallic: gl.getUniformLocation(this.progMain, "uMetallic"),
        uRoughness: gl.getUniformLocation(this.progMain, "uRoughness"),
        uCamPos: gl.getUniformLocation(this.progMain, "uCamPos"),
        uHighlight: gl.getUniformLocation(this.progMain, "uHighlight"),
      };
      this.locPick = {
        uModel: gl.getUniformLocation(this.progPick, "uModel"),
        uViewProj: gl.getUniformLocation(this.progPick, "uViewProj"),
        uPickColor: gl.getUniformLocation(this.progPick, "uPickColor"),
      };
      this.locLine = {
        uViewProj: gl.getUniformLocation(this.progLine, "uViewProj"),
      };

      // Decode raw CAD buffers & optionally embed Rev G KiCad PCBs inside Pod/Gateway enclosures
      const rawDecodedMap = new Map();
      cadData.parts.forEach((raw) => {
        rawDecodedMap.set(raw.id, {
          pos: b64ToFloat32(raw.pos_b64),
          nrm: b64ToFloat32(raw.nrm_b64),
          col: raw.col_b64 ? b64ToFloat32(raw.col_b64) : null,
        });
      });

      const pcbOverrides =
        typeof window.buildDFP10RevGCadOverrides === "function" && window.DFP10_PCB_DATA
          ? window.buildDFP10RevGCadOverrides(rawDecodedMap, window.DFP10_PCB_DATA)
          : new Map();

      let totalTris = 0;

      // Upload each part VAO
      cadData.parts.forEach((raw, idx) => {
        const dec = rawDecodedMap.get(raw.id);
        const ov = pcbOverrides.get(raw.id);
        const pos = ov ? ov.pos : dec.pos;
        const nrm = ov ? ov.nrm : dec.nrm;
        const col = ov ? ov.col : dec.col;
        const vertCount = pos.length / 3;
        totalTris += vertCount / 3;

        const vao = gl.createVertexArray();
        gl.bindVertexArray(vao);

        const posBuf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
        gl.bufferData(gl.ARRAY_BUFFER, pos, gl.STATIC_DRAW);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);

        const nrmBuf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, nrmBuf);
        gl.bufferData(gl.ARRAY_BUFFER, nrm, gl.STATIC_DRAW);
        gl.enableVertexAttribArray(1);
        gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0);

        if (col) {
          const colBuf = gl.createBuffer();
          gl.bindBuffer(gl.ARRAY_BUFFER, colBuf);
          gl.bufferData(gl.ARRAY_BUFFER, col, gl.STATIC_DRAW);
          gl.enableVertexAttribArray(2);
          gl.vertexAttribPointer(2, 3, gl.FLOAT, false, 0, 0);
        }

        gl.bindVertexArray(null);

        const pickId = idx + 1;
        const pickRgb = [
          (pickId & 255) / 255,
          ((pickId >> 8) & 255) / 255,
          ((pickId >> 16) & 255) / 255,
        ];

        const partObj = {
          ...raw,
          bbox_min: ov ? ov.bbox_min : raw.bbox_min,
          bbox_max: ov ? ov.bbox_max : raw.bbox_max,
          callout_anchor: ov ? ov.anchor : raw.callout_anchor,
          triangle_count: Math.round(vertCount / 3),
          metallic: ov && (raw.id === "POD-PCB" || raw.id === "GW-MCU") ? 0.25 : raw.metallic,
          roughness: ov && (raw.id === "POD-PCB" || raw.id === "GW-MCU") ? 0.42 : raw.roughness,
          vao,
          vertCount,
          hasVertCol: Boolean(col),
          pickId,
          pickRgb,
          rgb: hexToRgb(raw.color_hex),
          emissiveRgb: hexToRgb(raw.emissive_hex),
          modelMatrix: M4.identity(),
        };
        this.parts.push(partObj);
        this.partMap.set(raw.id, partObj);
      });
      cadData.total_triangles = Math.round(totalTris);

      // Floor engineering grid VAO (Y = -102 mm, cleanly below Fusion enclosure & IR cone)
      const gridVerts = [];
      const yGrid = -102.0;
      for (let x = -240; x <= 240; x += 20) {
        const isMajor = x % 100 === 0;
        const c = isMajor ? [0.91, 0.68, 0.56] : [0.96, 0.83, 0.74];
        gridVerts.push(x, yGrid, -160, ...c, x, yGrid, 160, ...c);
      }
      for (let z = -160; z <= 160; z += 20) {
        const isMajor = z === 0;
        const c = isMajor ? [0.91, 0.68, 0.56] : [0.96, 0.83, 0.74];
        gridVerts.push(-240, yGrid, z, ...c, 240, yGrid, z, ...c);
      }
      this.gridCount = gridVerts.length / 6;
      this.gridVao = gl.createVertexArray();
      gl.bindVertexArray(this.gridVao);
      const gBuf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, gBuf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(gridVerts), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
      gl.bindVertexArray(null);

      // Offscreen Pick FBO
      this.pickFbo = gl.createFramebuffer();
      this.pickTex = gl.createTexture();
      this.pickDepth = gl.createRenderbuffer();
    }

    _resizePickBuffer(w, h) {
      const gl = this.gl;
      gl.bindTexture(gl.TEXTURE_2D, this.pickTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);

      gl.bindRenderbuffer(gl.RENDERBUFFER, this.pickDepth);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, w, h);

      gl.bindFramebuffer(gl.FRAMEBUFFER, this.pickFbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.pickTex, 0);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, this.pickDepth);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    _resize() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const rect = this.canvas.getBoundingClientRect();
      const w = Math.max(260, Math.floor(rect.width * dpr));
      const h = Math.max(240, Math.floor(rect.height * dpr));
      if (this.canvas.width !== w || this.canvas.height !== h) {
        this.canvas.width = w;
        this.canvas.height = h;
        if (this.overlay) {
          this.overlay.width = w;
          this.overlay.height = h;
        }
        this._resizePickBuffer(w, h);
      }
      this.dpr = dpr;
    }

    _bindEvents() {
      let dragging = false;
      let dragMode = "orbit";
      let movedPx = 0;
      let lastX = 0;
      let lastY = 0;

      this.canvas.addEventListener("contextmenu", (e) => e.preventDefault());
      this.canvas.addEventListener("pointerdown", (e) => {
        dragging = true;
        dragMode = e.button === 2 || e.shiftKey ? "pan" : "orbit";
        movedPx = 0;
        lastX = e.clientX;
        lastY = e.clientY;
        this.canvas.setPointerCapture(e.pointerId);
      });

      this.canvas.addEventListener("pointermove", (e) => {
        const dx = e.clientX - lastX;
        const dy = e.clientY - lastY;
        lastX = e.clientX;
        lastY = e.clientY;

        if (dragging) {
          movedPx += Math.hypot(dx, dy);
          if (dragMode === "orbit") {
            this.cam.yawGoal -= dx * 0.008;
            this.cam.pitchGoal = Math.max(-1.45, Math.min(1.45, this.cam.pitchGoal + dy * 0.008));
          } else {
            const scale = this.cam.dist * 0.0016;
            const cy = Math.cos(this.cam.yaw);
            const sy = Math.sin(this.cam.yaw);
            this.cam.targetGoal[0] -= dx * scale * cy;
            this.cam.targetGoal[2] += dx * scale * sy;
            this.cam.targetGoal[1] += dy * scale;
          }
        } else {
          const hit = this._pickAtClientPos(e.clientX, e.clientY);
          if (hit !== this.hoveredId) {
            this.hoveredId = hit;
            this.canvas.style.cursor = hit ? "pointer" : "grab";
            if (this.callbacks.onHover) {
              this.callbacks.onHover(hit ? this.partMap.get(hit) : null);
            }
          }
        }
      });

      this.canvas.addEventListener("pointerup", (e) => {
        if (dragging && movedPx < 5) {
          const hit = this._pickAtClientPos(e.clientX, e.clientY);
          this.selectPart(hit, false);
        }
        dragging = false;
      });

      this.canvas.addEventListener(
        "wheel",
        (e) => {
          e.preventDefault();
          const factor = 1 + Math.sign(e.deltaY) * 0.1;
          this.cam.distGoal = Math.max(55, Math.min(920, this.cam.distGoal * factor));
        },
        { passive: false }
      );

      window.addEventListener("resize", () => this._resize());
      if (typeof ResizeObserver !== "undefined") {
        new ResizeObserver(() => this._resize()).observe(this.canvas);
      }
    }

    _pickAtClientPos(clientX, clientY) {
      if (!this._lastViewProj) return null;
      const rect = this.canvas.getBoundingClientRect();
      const x = Math.floor((clientX - rect.left) * this.dpr);
      const y = Math.floor((rect.height - (clientY - rect.top)) * this.dpr);
      if (x < 0 || y < 0 || x >= this.canvas.width || y >= this.canvas.height) return null;

      const gl = this.gl;
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.pickFbo);
      gl.viewport(0, 0, this.canvas.width, this.canvas.height);
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST);
      gl.disable(gl.BLEND);
      gl.useProgram(this.progPick);
      gl.uniformMatrix4fv(this.locPick.uViewProj, false, this._lastViewProj);

      for (const p of this.parts) {
        if (!this._isPartVisible(p)) continue;
        if (p.id === "ENV-WALL" || p.id === "POD-IR-FOV") continue; // don't intercept clicks on solid components behind
        gl.bindVertexArray(p.vao);
        gl.uniformMatrix4fv(this.locPick.uModel, false, p.modelMatrix);
        gl.uniform3fv(this.locPick.uPickColor, p.pickRgb);
        gl.drawArrays(gl.TRIANGLES, 0, p.vertCount);
      }

      const px = new Uint8Array(4);
      gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);

      const pickId = px[0] + (px[1] << 8) + (px[2] << 16);
      if (pickId <= 0 || pickId > this.parts.length) return null;
      return this.parts[pickId - 1].id;
    }

    _isPartVisible(p) {
      if (p.id === "POD-IR-FOV" && !this.state.showIrCone) return false;
      if (p.id === "ENV-WALL" && !this.state.showWallPlane) return false;
      if (this.state.subsystemFilter > 0 && p.subsystem_num !== this.state.subsystemFilter) {
        return false;
      }
      return true;
    }

    _computePartModelMatrix(p) {
      const ex = this.state.explodeCurr;
      const undock = this.state.undockCurr;
      const pry = this.state.pryCurr;
      const flapRad = (-this.state.flapAngleCurr * Math.PI) / 180;

      let m = M4.identity();

      // Base explode offset
      if (ex > 0.0001) {
        m = M4.multiply(
          M4.translate(p.explode_vec[0] * ex, p.explode_vec[1] * ex, p.explode_vec[2] * ex),
          m
        );
      }

      // Hinged flap rotation around pivot [-95, 43, -14]
      if (p.dynamic_role === "cradle_flap" && p.pivot) {
        const [px, py, pz] = p.pivot;
        const rot = M4.multiply(
          M4.translate(px, py, pz),
          M4.multiply(M4.rotateX(flapRad), M4.translate(-px, -py, -pz))
        );
        m = M4.multiply(rot, m);
      }

      // Pod undock lift (+Y 148 mm, +Z 18 mm to clear full Fusion Cradle chassis cleanly inside viewport)
      if (
        undock > 0.0001 &&
        (p.dynamic_role === "pod_shell" ||
          p.dynamic_role === "pod_core" ||
          p.dynamic_role === "pod_leds" ||
          p.dynamic_role === "ir_cone")
      ) {
        m = M4.multiply(M4.translate(0, 148.0 * undock, 18.0 * undock), m);
      }

      // Cradle wall pry offset (+Z 26 mm away from ENV-WALL)
      if (
        pry > 0.0001 &&
        (p.dynamic_role === "cradle_body" ||
          p.dynamic_role === "cradle_flap" ||
          p.dynamic_role === "tamper_plunger" ||
          p.dynamic_role === "pod_shell" ||
          p.dynamic_role === "pod_core" ||
          p.dynamic_role === "pod_leds" ||
          p.dynamic_role === "ir_cone")
      ) {
        const dz = p.dynamic_role === "tamper_plunger" ? 24.5 * pry : 26.0 * pry;
        m = M4.multiply(M4.translate(0, 0, dz), m);
      }

      return m;
    }

    selectPart(partId, flyTo = true) {
      this.selectedId = partId || null;
      const part = partId ? this.partMap.get(partId) : null;
      if (part && flyTo) {
        const cx = (part.bbox_min[0] + part.bbox_max[0]) * 0.5;
        const cy = (part.bbox_min[1] + part.bbox_max[1]) * 0.5;
        const cz = (part.bbox_min[2] + part.bbox_max[2]) * 0.5;
        const span = Math.max(
          part.bbox_max[0] - part.bbox_min[0],
          part.bbox_max[1] - part.bbox_min[1],
          part.bbox_max[2] - part.bbox_min[2],
          24
        );
        const wp = M4.transformPoint(part.modelMatrix, [cx, cy, cz]);
        this.cam.targetGoal = wp;
        this.cam.distGoal = Math.max(85, Math.min(340, span * 2.5));
      }
      if (this.callbacks.onSelect) {
        this.callbacks.onSelect(part || null);
      }
    }

    setCameraPreset(preset) {
      const presets = {
        assembly: { target: [5, 8, 6], dist: 615, yaw: -0.55, pitch: 0.34 },
        pod: { target: [-73, -12, 12], dist: 310, yaw: -0.48, pitch: 0.30 },
        cradle: { target: [-73, -14, -12], dist: 315, yaw: 2.38, pitch: 0.28 },
        pcb: { target: [-79, -8, 2], dist: 235, yaw: -0.18, pitch: 0.22 },
        gateway: { target: [142, -2, 6], dist: 295, yaw: -0.46, pitch: 0.26 },
      };
      const p = presets[preset] || presets.assembly;
      this.cam.targetGoal = [...p.target];
      this.cam.distGoal = p.dist;
      this.cam.yawGoal = p.yaw;
      this.cam.pitchGoal = p.pitch;
    }

    setExplode(val) {
      this.state.explodeTarget = Math.max(0, Math.min(1, val));
    }

    setFlapOpen(isOpen) {
      this.state.flapOpen = !!isOpen;
    }

    setPodUndocked(isUndocked) {
      this.state.podUndocked = !!isUndocked;
      if (isUndocked) {
        this.state.flapOpen = true;
      }
    }

    setWallPried(isPried) {
      this.state.wallPried = !!isPried;
    }

    setMode(mode) {
      this.state.mode = mode;
    }

    setXray(flag) {
      this.state.xrayMode = !!flag;
    }

    setSubsystemFilter(num) {
      this.state.subsystemFilter = num;
    }

    setVisualFlag(key, val) {
      this.state[key] = !!val;
    }

    _getDynamicEmissive(p, timeSec) {
      const pulse = 0.5 + 0.5 * Math.sin(timeSec * 5.0);
      const fastPulse = 0.5 + 0.5 * Math.sin(timeSec * 12.0);
      const mode = this.state.mode;

      if (p.id === "POD-LED-D1") {
        return mode === "FAST" ? [0.95 * fastPulse, 0.08, 0.08] : [0.05, 0.0, 0.0];
      }
      if (p.id === "POD-LED-D2") {
        return mode === "PRODUCT" ? [0.05, 0.78 * (0.65 + 0.35 * pulse), 0.15] : [0.0, 0.04, 0.0];
      }
      if (p.id === "POD-LED-D3") {
        return mode === "CHECK" ? [0.85 * pulse, 0.45 * pulse, 0.02] : [0.04, 0.02, 0.0];
      }
      if (p.id === "POD-LED-D4") {
        return this.state.podUndocked
          ? [0.04, 0.42 * pulse, 0.75 * pulse] // battery pulse
          : [0.05, 0.55, 0.95]; // steady +5V dock rail
      }
      if (p.id === "CRD-D2F01L") {
        return this.state.wallPried ? [0.95 * fastPulse, 0.05, 0.12] : [0.1, 0.02, 0.04];
      }
      if (p.id === "GW-RGB") {
        if (this.state.wallPried || mode === "FAST") {
          return [0.95 * fastPulse, 0.06, 0.06];
        }
        if (this.state.podUndocked || mode === "CHECK") {
          return [0.85 * pulse, 0.45 * pulse, 0.03];
        }
        return [0.06, 0.75, 0.22];
      }
      if (p.id === "GW-BUZZER" && this.state.wallPried) {
        return [0.8 * fastPulse, 0.25 * fastPulse, 0.02];
      }
      return p.emissiveRgb;
    }

    _loop(tsMs) {
      this._resize();
      const t = tsMs * 0.001;

      // Smoothly interpolate animation states
      const lerp = (a, b, k) => a + (b - a) * k;
      this.state.explodeCurr = lerp(this.state.explodeCurr, this.state.explodeTarget, 0.14);
      const targetFlap = this.state.flapOpen ? 105.0 : 0.0;
      this.state.flapAngleCurr = lerp(this.state.flapAngleCurr, targetFlap, 0.14);
      this.state.undockCurr = lerp(this.state.undockCurr, this.state.podUndocked ? 1.0 : 0.0, 0.11);
      this.state.pryCurr = lerp(this.state.pryCurr, this.state.wallPried ? 1.0 : 0.0, 0.14);

      for (let i = 0; i < 3; i++) {
        this.cam.target[i] = lerp(this.cam.target[i], this.cam.targetGoal[i], 0.16);
      }
      this.cam.dist = lerp(this.cam.dist, this.cam.distGoal, 0.16);
      this.cam.yaw = lerp(this.cam.yaw, this.cam.yawGoal, 0.18);
      this.cam.pitch = lerp(this.cam.pitch, this.cam.pitchGoal, 0.18);

      const cp = Math.cos(this.cam.pitch);
      const eye = [
        this.cam.target[0] + this.cam.dist * cp * Math.sin(this.cam.yaw),
        this.cam.target[1] + this.cam.dist * Math.sin(this.cam.pitch),
        this.cam.target[2] + this.cam.dist * cp * Math.cos(this.cam.yaw),
      ];

      const aspect = this.canvas.width / this.canvas.height;
      const proj = M4.perspective((38 * Math.PI) / 180, aspect, 4.0, 2200.0);
      const view = M4.lookAt(eye, this.cam.target, [0, 1, 0]);
      const viewProj = M4.multiply(proj, view);
      this._lastViewProj = viewProj;

      for (const p of this.parts) {
        p.modelMatrix = this._computePartModelMatrix(p);
      }

      const gl = this.gl;
      gl.viewport(0, 0, this.canvas.width, this.canvas.height);
      gl.clearColor(1.0, 0.969, 0.945, 1.0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST);

      // Draw engineering floor grid
      gl.useProgram(this.progLine);
      gl.uniformMatrix4fv(this.locLine.uViewProj, false, viewProj);
      gl.bindVertexArray(this.gridVao);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.drawArrays(gl.LINES, 0, this.gridCount);

      // Partition opaque vs translucent passes
      const visible = this.parts.filter((p) => this._isPartVisible(p));
      const opaque = [];
      const translucent = [];
      for (const p of visible) {
        const isShellXray =
          this.state.xrayMode &&
          (p.id === "POD-LID" || p.id === "POD-SHELL" || p.id === "POD-GASKET" || p.id === "POD-VENT" || p.id === "GW-CASE-LID" || p.id === "GW-CASE-BASE");
        let effOpacity = isShellXray ? 0.28 : (p.id === "POD-IR-FOV" ? 0.36 : p.opacity);
        if (p.id === "ENV-WALL" && eye[2] < -24.0) {
          effOpacity = 0.08;
        }
        if (effOpacity < 0.99) {
          translucent.push({ p, effOpacity, isShellXray });
        } else {
          opaque.push({ p, effOpacity, isShellXray: false });
        }
      }

      gl.useProgram(this.progMain);
      gl.uniformMatrix4fv(this.locMain.uViewProj, false, viewProj);
      gl.uniform3fv(this.locMain.uCamPos, eye);

      const drawBatch = (batch, depthWrite) => {
        gl.depthMask(depthWrite);
        for (const { p, effOpacity, isShellXray } of batch) {
          let hl = 0.0;
          if (this.selectedId === p.id) hl = 2.0;
          else if (this.hoveredId === p.id) hl = 1.0;
          else if (this.selectedId && p.id !== "ENV-WALL" && p.id !== "POD-IR-FOV" && !isShellXray) hl = -1.0;

          let col = isShellXray ? [0.16, 0.28, 0.46] : (p.id === "POD-IR-FOV" ? [0.88, 0.11, 0.28] : p.rgb);
          let useVertCol = p.hasVertCol && !isShellXray ? 1.0 : 0.0;
          if (p.id === "GW-RGB") {
            useVertCol = 0.0;
            if (this.state.wallPried || this.state.mode === "FAST") col = [0.95, 0.18, 0.22];
            else if (this.state.podUndocked || this.state.mode === "CHECK") col = [0.96, 0.62, 0.08];
            else col = [0.13, 0.77, 0.37];
          } else if (p.id.startsWith("POD-LED-D")) {
            useVertCol = 0.0;
          }

          gl.bindVertexArray(p.vao);
          gl.uniformMatrix4fv(this.locMain.uModel, false, p.modelMatrix);
          gl.uniform3fv(this.locMain.uColor, col);
          gl.uniform1f(this.locMain.uUseVertCol, useVertCol);
          gl.uniform3fv(this.locMain.uEmissive, this._getDynamicEmissive(p, t));
          gl.uniform1f(this.locMain.uOpacity, effOpacity);
          gl.uniform1f(this.locMain.uMetallic, p.metallic);
          gl.uniform1f(this.locMain.uRoughness, p.roughness);
          gl.uniform1f(this.locMain.uHighlight, hl);
          gl.drawArrays(gl.TRIANGLES, 0, p.vertCount);
        }
      };

      gl.disable(gl.BLEND);
      drawBatch(opaque, true);

      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      drawBatch(translucent, false);
      gl.depthMask(true);

      this._draw2DOverlay(viewProj, t);
      this._rafId = requestAnimationFrame((now) => this._loop(now));
    }

    _project(viewProj, worldPt) {
      const clip = [
        viewProj[0] * worldPt[0] + viewProj[4] * worldPt[1] + viewProj[8] * worldPt[2] + viewProj[12],
        viewProj[1] * worldPt[0] + viewProj[5] * worldPt[1] + viewProj[9] * worldPt[2] + viewProj[13],
        viewProj[2] * worldPt[0] + viewProj[6] * worldPt[1] + viewProj[10] * worldPt[2] + viewProj[14],
        viewProj[3] * worldPt[0] + viewProj[7] * worldPt[1] + viewProj[11] * worldPt[2] + viewProj[15],
      ];
      if (clip[3] <= 0.1) return null;
      const ndcX = clip[0] / clip[3];
      const ndcY = clip[1] / clip[3];
      return [
        (ndcX * 0.5 + 0.5) * this.overlay.width,
        (-ndcY * 0.5 + 0.5) * this.overlay.height,
      ];
    }

    _draw2DOverlay(viewProj, t) {
      if (!this.ctx2d || !this.overlay) return;
      const ctx = this.ctx2d;
      const w = this.overlay.width;
      const h = this.overlay.height;
      ctx.clearRect(0, 0, w, h);

      // 1. Subsystem Zone Headers (projected above each physical assembly)
      const dpr = this.dpr || 1;
      ctx.save();
      ctx.font = `700 ${11 * dpr}px Inter, system-ui, sans-serif`;

      if (this.state.subsystemFilter === 0 || this.state.subsystemFilter === 1 || this.state.subsystemFilter === 2) {
        const sub1Pt = this._project(viewProj, [-73, 78 + 148 * this.state.undockCurr, 14]);
        if (sub1Pt) {
          this._drawPill(ctx, sub1Pt[0], sub1Pt[1], this.state.podUndocked ? "1. SENSOR POD (UNDOCKED · 433 MHz LoRa)" : "1. SENSOR POD + 2. PASSIVE CRADLE", "#f0704f", dpr);
        }
      }
      if (this.state.subsystemFilter === 0 || this.state.subsystemFilter === 3) {
        const sub3Pt = this._project(viewProj, [142, 162, 6]);
        if (sub3Pt) {
          this._drawPill(ctx, sub3Pt[0], sub3Pt[1], "3. IN-CAB TELEMATICS GATEWAY", "#22c55e", dpr);
        }
      }

      // 2. Continuous 433 MHz LoRa RF Link (Pod -> Gateway ONLY; docked, undocked & wall-pry)
      if (this.state.subsystemFilter === 0) {
        const pPod = this._project(viewProj, [31, -12 + 148 * this.state.undockCurr, 16]);
        const pGw = this._project(viewProj, [85, -20, 8]);
        if (pPod && pGw) {
          ctx.strokeStyle = `rgba(56, 189, 248, ${0.45 + 0.35 * Math.sin(t * 5)})`;
          ctx.lineWidth = 2 * dpr;
          ctx.setLineDash([6 * dpr, 5 * dpr]);
          ctx.lineDashOffset = -t * 36 * dpr;
          ctx.beginPath();
          ctx.moveTo(pPod[0], pPod[1]);
          ctx.quadraticCurveTo((pPod[0] + pGw[0]) * 0.5, Math.min(pPod[1], pGw[1]) - 42 * dpr, pGw[0], pGw[1]);
          ctx.stroke();
          ctx.setLineDash([]);
          const midX = (pPod[0] + pGw[0]) * 0.5;
          const midY = Math.min(pPod[1], pGw[1]) - 24 * dpr;
          const loraCol = this.state.wallPried ? "#ef4444" : this.state.podUndocked ? "#f59e0b" : "#f0704f";
          const loraTxt = this.state.wallPried
            ? "433 MHz LoRa SOS (POD → GATEWAY)"
            : this.state.podUndocked
              ? "433 MHz LoRa (POD → GATEWAY · BAT)"
              : "433 MHz LoRa UPLINK (POD → GATEWAY)";
          this._drawPill(ctx, midX, midY, loraTxt, loraCol, dpr);
        }
      }

      // 3. Acoustic 85 dB Piezo Buzzer Ripples when Wall Pried or FAST alarm
      if ((this.state.wallPried || this.state.mode === "FAST") && (this.state.subsystemFilter === 0 || this.state.subsystemFilter === 3)) {
        const buzPart = this.partMap.get("GW-BUZZER");
        if (buzPart) {
          const bp = M4.transformPoint(buzPart.modelMatrix, buzPart.callout_anchor);
          const sp = this._project(viewProj, bp);
          if (sp) {
            for (let k = 0; k < 3; k++) {
              const phase = (t * 1.4 + k * 0.33) % 1.0;
              ctx.strokeStyle = `rgba(239, 68, 68, ${(1 - phase) * 0.85})`;
              ctx.lineWidth = 2 * dpr;
              ctx.beginPath();
              ctx.arc(sp[0], sp[1], (10 + phase * 36) * dpr, 0, Math.PI * 2);
              ctx.stroke();
            }
          }
        }
      }

      // 4. Optional Compact Pins for All Visible Parts
      if (this.state.showAllPins) {
        ctx.font = `600 ${9.5 * dpr}px ui-monospace, monospace`;
        for (const p of this.parts) {
          if (!this._isPartVisible(p) || p.id === "ENV-WALL" || p.id === "POD-IR-FOV") continue;
          if (p.id === this.selectedId || p.id === this.hoveredId) continue;
          const anchorW = M4.transformPoint(p.modelMatrix, p.callout_anchor);
          const pt = this._project(viewProj, anchorW);
          if (!pt || pt[0] < 24 || pt[0] > w - 24 || pt[1] < 18 || pt[1] > h - 18) continue;
          ctx.fillStyle = "rgba(255, 255, 255, 0.92)";
          ctx.strokeStyle = "rgba(15, 23, 42, 0.32)";
          ctx.lineWidth = 1 * dpr;
          const label = p.id.replace(/^(POD|CRD|GW)-/, "");
          const tw = ctx.measureText(label).width + 10 * dpr;
          ctx.beginPath();
          ctx.roundRect(pt[0] - tw * 0.5, pt[1] - 8 * dpr, tw, 16 * dpr, 4 * dpr);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = "#241614";
          ctx.textBaseline = "middle";
          ctx.textAlign = "center";
          ctx.fillText(label, pt[0], pt[1]);
        }
        ctx.font = `700 ${11 * dpr}px Inter, system-ui, sans-serif`;
      }

      // 5. Callout Pin for Selected or Hovered Part
      const focusId = this.selectedId || this.hoveredId;
      if (focusId && this.state.showCallouts) {
        const p = this.partMap.get(focusId);
        if (p && this._isPartVisible(p)) {
          const anchorWorld = M4.transformPoint(p.modelMatrix, p.callout_anchor);
          const pt = this._project(viewProj, anchorWorld);
          if (pt) {
            const [ax, ay] = pt;
            const lx = Math.min(w - 195 * dpr, Math.max(12 * dpr, ax + 22 * dpr));
            const ly = Math.max(26 * dpr, ay - 26 * dpr);

            ctx.strokeStyle = "#f0704f";
            ctx.lineWidth = 1.6 * dpr;
            ctx.beginPath();
            ctx.moveTo(ax, ay);
            ctx.lineTo(lx, ly);
            ctx.stroke();

            ctx.fillStyle = "#f0704f";
            ctx.beginPath();
            ctx.arc(ax, ay, 4.2 * dpr, 0, Math.PI * 2);
            ctx.fill();

            this._drawPill(ctx, lx, ly, `${p.id}: ${p.name}`, "#f0704f", dpr, true);
          }
        }
      }
      ctx.restore();
    }

    _drawPill(ctx, x, y, text, accent, dpr, leftAlign = false) {
      const padX = 8 * dpr;
      const boxH = 20 * dpr;
      const tw = ctx.measureText(text).width;
      const boxW = tw + padX * 2;
      const margin = 8 * dpr;
      const minTop = 78 * dpr;
      const minBot = 50 * dpr;
      const maxX = Math.max(margin, this.overlay.width - boxW - margin);
      const rawRx = leftAlign ? x : x - boxW * 0.5;
      const rx = Math.max(margin, Math.min(maxX, rawRx));
      const ry = Math.max(minTop, Math.min(this.overlay.height - boxH - minBot, y - boxH * 0.5));

      ctx.fillStyle = "rgba(255, 255, 255, 0.94)";
      ctx.strokeStyle = accent;
      ctx.lineWidth = 1.4 * dpr;
      ctx.beginPath();
      ctx.roundRect(rx, ry, boxW, boxH, 5 * dpr);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = "#241614";
      ctx.textBaseline = "middle";
      ctx.textAlign = "left";
      ctx.fillText(text, rx + padX, ry + boxH * 0.5);
    }
  }

  function bindStudioFullscreen(studioEl, btnEl, onResize, opts) {
    if (!studioEl || !btnEl) return;
    let nativeActive = false;
    const sidebarBtn = opts && opts.sidebarBtn;
    const edgeBtn = opts && opts.edgeBtn;

    const triggerResize = () => {
      if (typeof onResize !== "function") return;
      requestAnimationFrame(() => {
        onResize();
        setTimeout(onResize, 70);
        setTimeout(onResize, 260);
      });
    };

    const syncSidebar = (fsActive) => {
      if (!fsActive) studioEl.classList.remove("sidebar-collapsed");
      const collapsed = fsActive && studioEl.classList.contains("sidebar-collapsed");
      if (sidebarBtn) {
        sidebarBtn.innerHTML = collapsed ? "&#171; Show Panel" : "Hide Panel &#187;";
        sidebarBtn.title = collapsed ? "Expand right sidebar" : "Collapse right sidebar";
      }
      if (edgeBtn) {
        edgeBtn.innerHTML = collapsed ? "&#171; Panel" : "&#187;";
        edgeBtn.title = collapsed ? "Expand right sidebar" : "Minimize right sidebar";
      }
    };

    const toggleSidebar = () => {
      if (document.fullscreenElement !== studioEl && !studioEl.classList.contains("is-fullscreen")) return;
      studioEl.classList.toggle("sidebar-collapsed");
      syncSidebar(true);
      triggerResize();
    };

    if (sidebarBtn) sidebarBtn.addEventListener("click", toggleSidebar);
    if (edgeBtn) edgeBtn.addEventListener("click", toggleSidebar);

    const sync = () => {
      const active = document.fullscreenElement === studioEl || studioEl.classList.contains("is-fullscreen");
      const anyFs = Boolean(document.fullscreenElement || document.querySelector(".cad-studio.is-fullscreen"));
      document.body.classList.toggle("has-studio-fullscreen", anyFs);
      btnEl.classList.toggle("active", active);
      btnEl.innerHTML = active ? "&#x2715; Exit Full Screen" : "&#x26F6; Full Screen";
      syncSidebar(active);
      triggerResize();
    };

    const enter = async () => {
      studioEl.classList.add("is-fullscreen");
      sync();
      if (studioEl.requestFullscreen) {
        try {
          await studioEl.requestFullscreen();
        } catch (_) {
          // .is-fullscreen fixed viewport fallback stays active cleanly
        }
      }
    };

    const exit = async () => {
      studioEl.classList.remove("is-fullscreen");
      if (document.fullscreenElement === studioEl && document.exitFullscreen) {
        try {
          await document.exitFullscreen();
        } catch (_) {
          // Ignore fullscreen exit errors
        }
      }
      sync();
    };

    btnEl.addEventListener("click", () => {
      const active = document.fullscreenElement === studioEl || studioEl.classList.contains("is-fullscreen");
      if (active) exit();
      else enter();
    });

    document.addEventListener("fullscreenchange", () => {
      const nowNative = document.fullscreenElement === studioEl;
      if (nativeActive && !nowNative) {
        studioEl.classList.remove("is-fullscreen");
      }
      nativeActive = nowNative;
      sync();
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && studioEl.classList.contains("is-fullscreen") && !document.fullscreenElement) {
        exit();
      }
    });
  }

  window.DFP10CadViewport = DFP10CadViewport;
  window.DFP10BindFullscreen = bindStudioFullscreen;
})();
