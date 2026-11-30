/**
 * pcb_ui.js
 * Controls the Rev G PCB Studio UI (#pcb-explorer):
 *   - 3D Interactive WebGL2 PCB viewport (board switch, stackup explode, layer toggles, inspector & search)
 *   - KiCad 3D photorealistic renders (Isometric, Top, Bottom)
 *   - Interactive wheel-zoom & pan SVG inspector (Top/Bottom Copper & Silk, Schematic)
 *   - Verification, Operating Points, BOM & CPL tables
 */

(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);

  function esc(str) {
    return String(str ?? "").replace(/[&<>"']/g, (m) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    }[m]));
  }

  document.addEventListener("DOMContentLoaded", () => {
    const pcbData = window.DFP10_PCB_DATA;
    if (!pcbData || !pcbData.boards?.length || !window.DFP10PcbViewport) return;

    let boardIdx = 0;
    let mode = "3d";
    let vectorKind = "top_copper_svg";
    let zoom = { scale: 1, tx: 0, ty: 0, dragging: false, lx: 0, ly: 0 };
    let viewport = null;

    function activeBoard() {
      return pcbData.boards[boardIdx];
    }

    viewport = new window.DFP10PcbViewport(
      $("pcb-canvas"),
      $("pcb-overlay"),
      pcbData,
      {
        onSelect: (comp) => renderInspector(comp),
      }
    );

    function updateBoardBanner() {
      const b = activeBoard();
      const v = b.verification;
      const sha = pcbData.meta.sha256;
      $("pcb-verify-badge").textContent = `KiCad ${v.kicad_version} · ${v.erc_violations} ERC / ${v.drc_violations} DRC / ${v.gerber_shorts} Shorts · ${sha.files_checked} SHA256 OK`;
      $("pcb-stats-badge").textContent = `${b.board_mm[0]}×${b.board_mm[1]} mm · ${v.via_count} Vias · ${v.mounted_refs} Refs · ${v.step_models} 3D STEP Models`;
      $("pcb-hud-stats").textContent =
        `${b.title} · ${b.traces["F.Cu"].length} F.Cu + ${b.traces["B.Cu"].length} B.Cu traces · ${v.plated_drills} drills · ${v.step_solids} STEP solids`;

      $("pcb-dl-bom").href = b.drawings.bom_csv;
      $("pcb-dl-cpl").href = b.drawings.cpl_csv;
      $("pcb-dl-top-svg").href = b.drawings.top_copper_svg;
      $("pcb-dl-sch-svg").href = b.drawings.schematic_svg;
    }

    function renderInspector(comp) {
      const b = activeBoard();
      const comps = b.components;
      if (!comp) return;
      const posIdx = comps.findIndex((c) => c.ref === comp.ref);
      $("pcb-insp-ref").textContent = comp.ref;
      $("pcb-comp-counter").textContent = `${posIdx + 1} / ${comps.length}`;
      $("pcb-insp-name").textContent = comp.component || comp.val;
      $("pcb-insp-side").textContent = `${comp.side.toUpperCase()} SIDE`;
      $("pcb-insp-cat").textContent = comp.category;
      $("pcb-insp-pkg").textContent = `${comp.package} (${comp.bodies.length} 3D model${comp.bodies.length > 1 ? "s" : ""})`;
      $("pcb-insp-pos").textContent = `X=${comp.x.toFixed(2)}, Y=${comp.y.toFixed(2)} mm · ${comp.rot}°`;
      $("pcb-insp-asm").textContent = comp.assembly || "Through-hole / SMT";
      $("pcb-insp-mpn").textContent = `${comp.mpn || "Provisional"} · ${comp.status || "Listed"}`;
      $("pcb-insp-note").textContent = comp.note || `${comp.val} carrier placement from CPL & KiCad Rev G.`;

      document.querySelectorAll("#pcb-comp-list .part-row").forEach((el) => {
        el.classList.toggle("active", el.dataset.ref === comp.ref);
      });
    }

    function renderCompList() {
      const b = activeBoard();
      const q = ($("pcb-comp-search").value || "").trim().toLowerCase();
      const list = $("pcb-comp-list");
      const filtered = b.components.filter((c) => {
        if (!q) return true;
        return `${c.ref} ${c.val} ${c.component} ${c.package} ${c.mpn} ${c.category}`.toLowerCase().includes(q);
      });

      const byCat = new Map();
      for (const c of filtered) {
        if (!byCat.has(c.category)) byCat.set(c.category, []);
        byCat.get(c.category).push(c);
      }

      let html = "";
      for (const [cat, items] of byCat.entries()) {
        html += `<div class="part-group-lbl">${esc(cat)} (${items.length})</div>`;
        for (const c of items) {
          const active = c.ref === viewport.selectedRef ? " active" : "";
          html += `
            <button class="part-row${active}" data-ref="${esc(c.ref)}">
              <span class="swatch" style="background:${esc(c.color)};"></span>
              <span class="part-row-id">${esc(c.ref)}</span>
              <span class="part-row-name">${esc(c.component || c.val)}</span>
            </button>
          `;
        }
      }
      list.innerHTML = html || `<div class="muted" style="padding:12px;">No matching components.</div>`;
      list.querySelectorAll(".part-row").forEach((btn) => {
        btn.addEventListener("click", () => viewport.selectComponent(btn.dataset.ref, true));
      });
    }

    function renderPhotorealCards() {
      const b = activeBoard();
      const cards = [
        { title: "Isometric 3D Carrier View", url: b.drawings.isometric_png, tag: "KiCad Raytrace" },
        { title: "Top Side (F.Cu & Modules)", url: b.drawings.top_3d_png, tag: "Top Components" },
        { title: "Bottom Side (B.Cu & IR Aperture)", url: b.drawings.bottom_3d_png, tag: "Bottom Copper" },
      ];
      $("pcb-renders-container").innerHTML = cards
        .map(
          (c) => `
          <div class="pcb-render-card">
            <div class="pcb-render-card-head">
              <strong>${esc(c.title)}</strong>
              <a href="${esc(c.url)}" target="_blank" rel="noopener" class="btn btn-xs">Full PNG &#8599;</a>
            </div>
            <a href="${esc(c.url)}" target="_blank" rel="noopener" title="Open full-resolution render">
              <img src="${esc(c.url)}" alt="${esc(c.title)}" loading="lazy" />
            </a>
          </div>`
        )
        .join("");
    }

    function applyVectorTransform() {
      $("pcb-vector-img").style.transform = `translate(${zoom.tx}px, ${zoom.ty}px) scale(${zoom.scale})`;
      $("pcb-zoom-readout").textContent = `${Math.round(zoom.scale * 100)}%`;
    }

    function loadVectorView(kind) {
      vectorKind = kind;
      const b = activeBoard();
      const url = b.drawings[kind];
      $("pcb-vector-img").src = url;
      $("pcb-vector-open-raw").href = url;
      zoom = { scale: 1, tx: 0, ty: 0, dragging: false, lx: 0, ly: 0 };
      applyVectorTransform();

      const btns = $("pcb-vector-layer-btns");
      if (mode === "copper") {
        btns.innerHTML = `
          <span class="toolbar-label">Copper Plot</span>
          <button class="btn btn-xs${kind === "top_copper_svg" ? " active" : ""}" data-vec="top_copper_svg">Top Copper + Silkscreen (F.Cu)</button>
          <button class="btn btn-xs${kind === "bottom_copper_svg" ? " active" : ""}" data-vec="bottom_copper_svg">Bottom Copper (B.Cu)</button>
        `;
      } else {
        btns.innerHTML = `
          <span class="toolbar-label">Schematic</span>
          <button class="btn btn-xs active" data-vec="schematic_svg">${esc(b.folder)} Full Schematic SVG</button>
        `;
      }
      btns.querySelectorAll("[data-vec]").forEach((btn) => {
        btn.addEventListener("click", () => loadVectorView(btn.dataset.vec));
      });
    }

    function renderSpecsAndBom() {
      const b = activeBoard();
      const v = b.verification;
      const op = pcbData.meta.operating_points;
      const podOp = op.pod;
      const gwOp = op.gateway;

      const opCards =
        b.id === "pod"
          ? [
              { val: `${podOp.capacity_if_each_2p4_Ah} Ah`, lbl: "2× ER14505 Parallel Pack" },
              { val: `${podOp.stored_J_at_4p7V.toFixed(2)} J`, lbl: "1 F / 5.5 V Supercap Energy @ 4.7 V" },
              { val: `${podOp.hold_seconds_efficiency_85pct_4p7_to_3p3V["100mA"].toFixed(1)} s`, lbl: "Supercap Hold @ 100 mA (85% eff)" },
              { val: `${podOp.max_pF_for_1us.toFixed(0)} pF`, lbl: "Max I2C Bus Cap for 1 µs Rise (4.7kΩ)" },
            ]
          : [
              { val: "9–28 V", lbl: "MP1584 Automotive Input Range" },
              { val: `${gwOp.buck_loss_W.toFixed(2)} W`, lbl: "Buck Converter Loss @ 5 V / 1 A" },
              { val: `${gwOp["470uF_droop_V_if_1A_net_for_0p5ms"].toFixed(2)} V`, lbl: "470 µF Burst Droop (1 A / 0.5 ms)" },
              { val: `${gwOp.tamper_RC_ms} ms`, lbl: "D2F-01L Wall-Tamper RC Debounce" },
            ];

      const traceHtml = Object.entries(v.trace_widths || {})
        .map(([w, cnt]) => `<code>${esc(w)} mm</code>: ${cnt} segs`)
        .join(" · ");

      const compRows = b.components
        .map(
          (c) => `
          <tr>
            <td class="mono"><strong>${esc(c.ref)}</strong></td>
            <td>${esc(c.component || c.val)}</td>
            <td class="mono">${esc(c.package)}</td>
            <td class="mono">${c.x.toFixed(1)}, ${c.y.toFixed(1)} (${c.side}, ${c.rot}°)</td>
            <td>${esc(c.mpn || c.status)}</td>
            <td>${esc(c.note)}</td>
          </tr>`
        )
        .join("");

      $("pcb-specs-container").innerHTML = `
        <div class="pcb-metrics-grid">
          <div class="pcb-metric-box"><div class="val">${v.erc_violations} / ${v.drc_violations} / ${v.gerber_shorts}</div><div class="lbl">ERC / DRC / Gerber Shorts</div></div>
          <div class="pcb-metric-box"><div class="val">${v.via_count} (${v.ground_vias} GND)</div><div class="lbl">Through Vias &amp; Ground Stitching</div></div>
          <div class="pcb-metric-box"><div class="val">${v.plated_drills}</div><div class="lbl">Plated Drills · ${v.gerber_layers} Gerber Layers</div></div>
          <div class="pcb-metric-box"><div class="val">${v.step_solids}</div><div class="lbl">OpenCASCADE AP214 STEP Solids</div></div>
        </div>

        <div class="pcb-metrics-grid">
          ${opCards.map((c) => `<div class="pcb-metric-box"><div class="val">${esc(c.val)}</div><div class="lbl">${esc(c.lbl)}</div></div>`).join("")}
        </div>

        <div class="card">
          <strong style="font-size:13px;">Fabrication &amp; Netlist Parity Check (${esc(b.folder)})</strong>
          <p class="muted" style="margin:6px 0 0;">
            Matched <strong>${v.matched_pads}</strong> numbered pads across <strong>${v.functional_nets}</strong> functional nets (${v.copper_layers}-layer FR-4, ground pour on both F.Cu &amp; B.Cu, 0 schematic-board mismatches).
            Trace distribution: ${traceHtml}. Portability: <em>${esc(v.portability.relocation)}</em>
          </p>
        </div>

        <div class="table-wrap">
          <table class="spec-table">
            <thead>
              <tr>
                <th>RefDes</th>
                <th>Component / Value</th>
                <th>Footprint</th>
                <th>CPL Pos (mm, Side, Rot)</th>
                <th>MPN / Status</th>
                <th>Engineering / Purchasing Note</th>
              </tr>
            </thead>
            <tbody>${compRows}</tbody>
          </table>
        </div>
      `;
    }

    function switchMode(nextMode) {
      mode = nextMode;
      document.querySelectorAll(".pcb-mode-btn").forEach((b) => b.classList.toggle("active", b.dataset.mode === mode));
      $("pcb-panel-3d").classList.toggle("active", mode === "3d");
      $("pcb-panel-renders").classList.toggle("active", mode === "renders");
      $("pcb-panel-vector").classList.toggle("active", mode === "copper" || mode === "schematic");
      $("pcb-panel-specs").classList.toggle("active", mode === "specs");

      if (mode === "3d") viewport._resize();
      else if (mode === "renders") renderPhotorealCards();
      else if (mode === "copper") loadVectorView("top_copper_svg");
      else if (mode === "schematic") loadVectorView("schematic_svg");
      else if (mode === "specs") renderSpecsAndBom();
    }

    function switchBoard(idx) {
      boardIdx = idx;
      document.querySelectorAll(".pcb-board-btn").forEach((b) => b.classList.toggle("active", Number(b.dataset.board) === idx));
      viewport.loadBoard(idx);
      $("pcb-explode-slider").value = "0";
      $("pcb-explode-pct").textContent = "0%";
      viewport.setExplode(0);
      updateBoardBanner();
      renderCompList();
      if (mode === "renders") renderPhotorealCards();
      else if (mode === "copper") loadVectorView(vectorKind === "bottom_copper_svg" ? "bottom_copper_svg" : "top_copper_svg");
      else if (mode === "schematic") loadVectorView("schematic_svg");
      else if (mode === "specs") renderSpecsAndBom();
    }

    // Wire board & view mode buttons
    document.querySelectorAll(".pcb-board-btn").forEach((btn) => {
      btn.addEventListener("click", () => switchBoard(Number(btn.dataset.board)));
    });
    document.querySelectorAll(".pcb-mode-btn").forEach((btn) => {
      btn.addEventListener("click", () => switchMode(btn.dataset.mode));
    });

    // Wire 3D presets, stackup explode & layers
    document.querySelectorAll(".pcb-preset-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll(".pcb-preset-btn").forEach((b) => b.classList.toggle("active", b === btn));
        viewport.setPreset(btn.dataset.preset);
      });
    });

    $("pcb-explode-slider").addEventListener("input", (e) => {
      const pct = Number(e.target.value);
      $("pcb-explode-pct").textContent = `${pct}%`;
      viewport.setExplode(pct / 100);
    });

    document.querySelectorAll(".pcb-layer-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const next = !btn.classList.contains("active");
        btn.classList.toggle("active", next);
        viewport.setLayer(btn.dataset.layer, next);
      });
    });

    // Prev / Next PCB Component Tour
    const stepComp = (delta) => {
      const comps = activeBoard().components;
      const cur = Math.max(0, comps.findIndex((c) => c.ref === viewport.selectedRef));
      const next = comps[(cur + delta + comps.length) % comps.length];
      viewport.selectComponent(next.ref, true);
    };
    $("pcb-prev-comp").addEventListener("click", () => stepComp(-1));
    $("pcb-next-comp").addEventListener("click", () => stepComp(1));
    $("pcb-comp-search").addEventListener("input", renderCompList);

    // Wire Vector SVG Zoom & Pan
    const stage = $("pcb-vector-stage");
    stage.addEventListener("wheel", (e) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.15 : 0.87;
      zoom.scale = Math.max(0.5, Math.min(8, zoom.scale * factor));
      applyVectorTransform();
    }, { passive: false });
    stage.addEventListener("pointerdown", (e) => {
      zoom.dragging = true;
      zoom.lx = e.clientX;
      zoom.ly = e.clientY;
      stage.classList.add("dragging");
      stage.setPointerCapture(e.pointerId);
    });
    stage.addEventListener("pointermove", (e) => {
      if (!zoom.dragging) return;
      zoom.tx += e.clientX - zoom.lx;
      zoom.ty += e.clientY - zoom.ly;
      zoom.lx = e.clientX;
      zoom.ly = e.clientY;
      applyVectorTransform();
    });
    stage.addEventListener("pointerup", () => {
      zoom.dragging = false;
      stage.classList.remove("dragging");
    });
    $("pcb-zoom-in").addEventListener("click", () => {
      zoom.scale = Math.min(8, zoom.scale * 1.25);
      applyVectorTransform();
    });
    $("pcb-zoom-out").addEventListener("click", () => {
      zoom.scale = Math.max(0.5, zoom.scale * 0.8);
      applyVectorTransform();
    });
    $("pcb-zoom-reset").addEventListener("click", () => {
      zoom = { scale: 1, tx: 0, ty: 0, dragging: false, lx: 0, ly: 0 };
      applyVectorTransform();
    });

    // Fullscreen toggle keeping all PCB tabs, layer toggles & inspector available
    if (window.DFP10BindFullscreen) {
      window.DFP10BindFullscreen($("pcb-studio"), $("btn-pcb-fullscreen"), () => {
        if (mode === "3d") viewport?._resize();
      }, {
        sidebarBtn: $("btn-pcb-sidebar"),
        edgeBtn: $("pcb-edge-sidebar"),
      });
    }

    // Initial hydration
    updateBoardBanner();
    renderCompList();
  });
})();
