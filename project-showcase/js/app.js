(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);

  // -------------------------------------------------------------------------
  // 1. Concise 6-Stage Operational Working Data
  // -------------------------------------------------------------------------
  const WORKING_STAGES = [
    {
      num: "01",
      title: "Zero-Drill Mount & Arming",
      subtitle: "3M VHB / E-Track + D2F-01L → Pod",
      badge: "Cradle",
      summary: "The passive Cradle mounts without drilling and feeds +5 V dock power and D2F-01L wall-pry sense directly into the Pod.",
      steps: [
        "Bond passive Cradle via 3M VHB tape or E-Track clips; rear Omron D2F-01L plunger (1.5 mm) compresses against wall.",
        "Open Hinged Flap to 105°, slide Pod down keyed rails onto rear passive pogo contacts (+5 V, GND, DOCK, D2F_SENSE).",
        "Close Flap to 0° and thread zip-tie seal; Cradle sends nothing to Gateway or Cloud."
      ],
      inputs: "Wall contact on D2F-01L + 5V rail",
      processing: "Passive rail detents + pogo contacts",
      outputs: "+5 V to Pod; D2F-01L wired into Pod",
      cadSync: { preset: "cradle", filter: 0, explode: 0, flapOpen: false, podUndocked: false, wallPried: false, mode: "PRODUCT", focusId: "CRD-D2F01L", xray: false }
    },
    {
      num: "02",
      title: "Isolated Multi-Modal Sensing",
      subtitle: "SHT31 + SGP40 (1.5 mm Slot) + 35° IR",
      badge: "Sensors",
      summary: "Bottom-ported sensors capture ambient, gas, surface IR, and shock readings without hotplate thermal bleed.",
      steps: [
        "SHT31 samples cargo air (-40..+125 °C, %RH) across the 0.2 µm ePTFE membrane and compensates SGP40 VOC Index.",
        "1.5 mm milled PCB air slot isolates SGP40 hotplate heat from SHT31.",
        "Downward MLX90614ESF (35° FOV) reads pallet surface temp; ADXL345 watches impacts & tilt."
      ],
      inputs: "Air/VOC + 35° IR + 3-axis accel",
      processing: "ESP32-S3 fusion & thermos delta",
      outputs: "Calibrated multi-sensor payload",
      cadSync: { preset: "pcb", filter: 1, explode: 0.35, flapOpen: false, podUndocked: false, wallPried: false, mode: "PRODUCT", focusId: "POD-PCB", xray: true }
    },
    {
      num: "03",
      title: "Sub-Zero Power & Modes",
      subtitle: "ER14505 + TPS63020 + 5.5 V Cap + D1–D4",
      badge: "Power & UI",
      summary: "Auto-switches between passive Cradle +5 V dock power and -55 °C rated batteries while showing state on D1–D4 light pipes.",
      steps: [
        "Reduces ER14505 battery draw automatically whenever passive Cradle +5 V pogo rail is present.",
        "5.5 V supercap buffers peak 433 MHz LoRa TX / MOx pulses at sub-zero temperatures.",
        "Firmware/remote commands select FAST, PRODUCT, CHECK, or STANDBY on sealed D1–D4 pipes."
      ],
      inputs: "+5 V pogo rail & remote mode cmd",
      processing: "TPS63020 + mode state machine",
      outputs: "D1–D4 light pipes & LoRa TX rate",
      cadSync: { preset: "pod", filter: 1, explode: 0.45, flapOpen: false, podUndocked: false, wallPried: false, mode: "CHECK", focusId: "POD-PWR", xray: true }
    },
    {
      num: "04",
      title: "ATECC608C Sign & W25Q128 Log",
      subtitle: "ECDSA P-256 + SHA-256 Ring Buffer",
      badge: "Security",
      summary: "Hardware cryptography signs every packet and chains it to prior records for tamper-proof offline storage.",
      steps: [
        "Packs 76-byte body (header + sensors + prior SHA-256 prev_hash).",
        "ATECC608C generates a 64-byte ECDSA P-256 signature; CRC-16 completes the 142-byte frame.",
        "Logs frames in W25Q128 (16 MB NOR ring buffer) during RF blackouts or undocked transport."
      ],
      inputs: "76 B body + prior record hash",
      processing: "ATECC608C P-256 hardware sign",
      outputs: "142 B frame + flash replay queue",
      cadSync: { preset: "pcb", filter: 1, explode: 0.4, flapOpen: false, podUndocked: false, wallPried: false, mode: "PRODUCT", focusId: "POD-ATECC608C", xray: true }
    },
    {
      num: "05",
      title: "Pod-Only 433 MHz LoRa & Anti-Tamper",
      subtitle: "SX1262/78 LoRa TX (Pod) + D2F-01L Sense",
      badge: "Custody Bridge",
      summary: "Only the Sensor Pod transmits via 433 MHz LoRa to the Gateway (docked or undocked); passive Cradle sends nothing externally.",
      steps: [
        "Docked or Undocked: Only the Sensor Pod transmits signed 142 B frames via 433 MHz LoRa (SX1262/78) to the Gateway.",
        "Undocked: Pod loses Cradle +5 V pogo rail, runs on ER14505 battery + W25Q128 ring buffer, and continues LoRa TX.",
        "Wall Pry: Lifting Cradle > 1.5 mm trips D2F-01L into Pod GPIO; Pod signs CRADLE_WALL_PRY SOS over LoRa -> 85 dB cab buzzer."
      ],
      inputs: "D2F-01L & DOCK pogo sense into Pod",
      processing: "Pod ATECC608C sign -> 433 MHz LoRa TX",
      outputs: "Gateway SX1262/78 RX -> 85 dB siren + RGB",
      cadSync: { preset: "assembly", filter: 0, explode: 0, flapOpen: true, podUndocked: true, wallPried: false, mode: "CHECK", focusId: "POD-POGO-PADS", xray: false }
    },
    {
      num: "06",
      title: "GPS Stamping & Cloud Audit",
      subtitle: "A7672S/SIM7080G + 25×25 mm GPS + API",
      badge: "Cloud Uplink",
      summary: "In-cab Gateway receives Pod 433 MHz LoRa frames, adds GPS location and SNTP time, and uploads ECDSA-verified envelopes over LTE.",
      steps: [
        "MP1584 (9–36 V via 5.08 mm terminal) powers the In-Cab Gateway (Cradle receives only local +5 V power for Pod).",
        "Active 25×25 mm GPS ceramic patch + A7672S/SIM7080G wrap Pod LoRa frames into 184 B envelopes.",
        "Cloud backend verifies ECDSA signatures and SHA-256 chains across live charts & alerts."
      ],
      inputs: "433 MHz LoRa 142 B frame + GPS",
      processing: "184 B wrap + LTE MQTT/HTTPS + ECDSA check",
      outputs: "Verified GPS trail & alarm feed",
      cadSync: { preset: "gateway", filter: 3, explode: 0.35, flapOpen: false, podUndocked: false, wallPried: false, mode: "PRODUCT", focusId: "GW-CELL", xray: true }
    }
  ];

  // -------------------------------------------------------------------------
  // 2. Render Structured Working Stages
  // -------------------------------------------------------------------------
  let activeStageIdx = 0;
  let flowAnimator = null;

  function renderWorkingStages() {
    const nav = $("stage-nav");
    nav.innerHTML = WORKING_STAGES.map(
      (st, idx) => `
      <button class="stage-btn ${idx === activeStageIdx ? "active" : ""}" data-stage="${idx}">
        <span class="stage-num">${st.num}</span>
        <div>
          <strong>${st.title}</strong>
          <small>${st.subtitle}</small>
        </div>
      </button>`
    ).join("");

    const st = WORKING_STAGES[activeStageIdx];
    $("stage-detail").innerHTML = `
      <div class="stage-detail-head">
        <span class="tag tag-blue">Stage ${st.num} · ${st.badge}</span>
        <h3 style="margin:6px 0 3px; font-size:17px;">${st.title}</h3>
        <p class="muted" style="margin:0;">${st.summary}</p>
      </div>
      <ol style="margin:0; padding-left:18px; display:flex; flex-direction:column; gap:6px; font-size:12.8px;">
        ${st.steps.map((s) => `<li>${s}</li>`).join("")}
      </ol>
      <div class="stage-io-grid">
        <div class="io-box"><label>Inputs</label><p>${st.inputs}</p></div>
        <div class="io-box"><label>Processing</label><p>${st.processing}</p></div>
        <div class="io-box"><label>Outputs</label><p>${st.outputs}</p></div>
      </div>
    `;

    nav.querySelectorAll(".stage-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        activeStageIdx = Number(btn.dataset.stage);
        renderWorkingStages();
        flowAnimator?.setStage(activeStageIdx);
      });
    });
  }

  // -------------------------------------------------------------------------
  // 3. 3D CAD Explorer & Parts Inspector Controller
  // -------------------------------------------------------------------------
  let viewport = null;
  let allParts = [];

  function initCadExplorer() {
    const data = window.DFP10_CAD_DATA;
    if (!data || !data.parts) {
      $("cad-tri-badge").textContent = "CAD Data Missing";
      return;
    }
    allParts = data.parts;
    $("cad-tri-badge").textContent = `${allParts.length} Parts · ${data.total_triangles.toLocaleString()} Tris`;

    const canvas = $("cad-canvas");
    const overlay = $("cad-overlay");

    try {
      viewport = new window.DFP10CadViewport(canvas, overlay, data, {
        onSelect: (part) => updateInspector(part),
        onHover: (_part) => {},
      });
    } catch (err) {
      canvas.parentElement.innerHTML = `<div style="padding:24px; color:#b91c1c;">WebGL2 unavailable: ${err.message}</div>`;
      return;
    }

    renderPartsList();
    viewport.selectPart("POD-LID", false);
    updateInspector(viewport.partMap.get("POD-LID"));
    updateLiveStatusHud();
  }

  function updateInspector(part) {
    if (!part) return;
    const idx = allParts.findIndex((p) => p.id === part.id);
    $("insp-id").textContent = part.id;
    $("insp-name").textContent = part.name;
    $("insp-sub").textContent = part.subsystem;
    $("insp-cat").textContent = part.category;
    $("insp-dim").textContent = part.dimensions_mm;
    $("insp-mat").textContent = part.material;
    $("insp-iface").textContent = part.interface;
    $("insp-role").textContent = part.working_role;
    $("insp-fail").textContent = part.failure_prevented;
    $("tour-counter").textContent = `${idx + 1} / ${allParts.length}`;

    document.querySelectorAll(".part-row").forEach((el) => {
      const isMatch = el.dataset.id === part.id;
      el.classList.toggle("active", isMatch);
      if (isMatch) {
        el.scrollIntoView({ block: "nearest", behavior: "smooth" });
      }
    });
  }

  function renderPartsList() {
    const query = ($("parts-search").value || "").trim().toLowerCase();
    const subFilter = viewport ? viewport.state.subsystemFilter : 0;

    const groups = [
      { num: 1, title: "1 · Sensor Pod" },
      { num: 2, title: "2 · Docking Cradle" },
      { num: 3, title: "3 · Cab Gateway" },
    ];

    let html = "";
    for (const g of groups) {
      if (subFilter > 0 && subFilter !== g.num) continue;
      const items = allParts.filter((p) => {
        if (p.subsystem_num !== g.num) return false;
        if (!query) return true;
        return (
          p.id.toLowerCase().includes(query) ||
          p.name.toLowerCase().includes(query) ||
          p.category.toLowerCase().includes(query) ||
          p.interface.toLowerCase().includes(query)
        );
      });
      if (!items.length) continue;
      html += `<div class="part-group-lbl">${g.title} (${items.length})</div>`;
      for (const p of items) {
        const active = viewport && viewport.selectedId === p.id ? "active" : "";
        html += `
          <button class="part-row ${active}" data-id="${p.id}">
            <span class="swatch" style="background:${p.color_hex};"></span>
            <span class="part-row-id">${p.id}</span>
            <span class="part-row-name">${p.name}</span>
          </button>`;
      }
    }
    $("parts-list").innerHTML = html || `<div class="muted" style="padding:10px;">No matching parts.</div>`;

    $("parts-list").querySelectorAll(".part-row").forEach((row) => {
      row.addEventListener("click", () => {
        if (!viewport) return;
        const pid = row.dataset.id;
        const p = viewport.partMap.get(pid);
        if (
          p &&
          viewport.state.explodeCurr < 0.15 &&
          (p.dynamic_role === "pod_core" || p.dynamic_role === "gw_core")
        ) {
          viewport.setXray(true);
          $("btn-xray").classList.add("active");
        }
        viewport.selectPart(pid, true);
      });
    });
  }

  function updateLiveStatusHud() {
    if (!viewport) return;
    const s = viewport.state;
    const ledLabel = {
      PRODUCT: "PRODUCT (D2)",
      FAST: "FAST (D1)",
      CHECK: "CHECK (D3)",
      STANDBY: "STANDBY (D4)",
    }[s.mode];
    const custody = s.podUndocked ? "UNDOCKED (LORA + BAT)" : "DOCKED (LORA + 5V)";
    const wall = s.wallPried ? "PRIED >1.5mm (SIREN!)" : "ARMED (D2F-01L)";
    $("cad-live-status").innerHTML = `Mode: <strong>${ledLabel}</strong> · Custody: <strong>${custody}</strong> · Wall: <strong>${wall}</strong>`;
  }

  function applyCadState(cfg) {
    if (!viewport) return;
    if (cfg.filter !== undefined) {
      viewport.setSubsystemFilter(cfg.filter);
      document.querySelectorAll(".filter-btn").forEach((b) => b.classList.toggle("active", Number(b.dataset.sub) === cfg.filter));
      renderPartsList();
    }
    if (cfg.preset) {
      viewport.setCameraPreset(cfg.preset);
      document.querySelectorAll(".preset-btn").forEach((b) => b.classList.toggle("active", b.dataset.preset === cfg.preset));
    }
    if (cfg.explode !== undefined) {
      viewport.setExplode(cfg.explode);
      const pct = Math.round(cfg.explode * 100);
      $("explode-slider").value = String(pct);
      $("explode-pct").textContent = `${pct}%`;
    }
    if (cfg.flapOpen !== undefined) {
      viewport.setFlapOpen(cfg.flapOpen);
      $("btn-flap").textContent = cfg.flapOpen ? "Flap: Open (105°)" : "Flap: Closed (0°)";
      $("btn-flap").classList.toggle("active", cfg.flapOpen);
    }
    if (cfg.podUndocked !== undefined) {
      viewport.setPodUndocked(cfg.podUndocked);
      $("btn-undock").textContent = cfg.podUndocked ? "Pod: Undocked" : "Pod: Docked";
      $("btn-undock").classList.toggle("active", cfg.podUndocked);
      $("btn-undock").classList.toggle("btn-warn", cfg.podUndocked);
      if (cfg.podUndocked) {
        $("btn-flap").textContent = "Flap: Open (105°)";
        $("btn-flap").classList.add("active");
      }
    }
    if (cfg.wallPried !== undefined) {
      viewport.setWallPried(cfg.wallPried);
      $("btn-pry").textContent = cfg.wallPried ? "Wall: PRIED (>1.5mm!)" : "Wall: Armed";
      $("btn-pry").classList.toggle("active", cfg.wallPried);
    }
    if (cfg.mode) {
      viewport.setMode(cfg.mode);
      document.querySelectorAll(".mode-cad-btn").forEach((b) => b.classList.toggle("active", b.dataset.mode === cfg.mode));
    }
    if (cfg.xray !== undefined) {
      viewport.setXray(cfg.xray);
      $("btn-xray").classList.toggle("active", cfg.xray);
    }
    if (cfg.focusId) {
      viewport.selectPart(cfg.focusId, true);
    }
    updateLiveStatusHud();
  }

  function wireControls() {
    const dashBtn = $("btn-live-dashboard");
    if (window.location.protocol.startsWith("http") && window.location.pathname.startsWith("/showcase")) {
      dashBtn.href = "/";
    }

    // Mobile nav toggle
    const navInner = $("nav-inner");
    $("btn-nav-toggle").addEventListener("click", () => {
      navInner.classList.toggle("nav-open");
    });
    document.querySelectorAll(".nav-links a").forEach((a) => {
      a.addEventListener("click", () => navInner.classList.remove("nav-open"));
    });

    // Camera presets
    document.querySelectorAll(".preset-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (!viewport) return;
        const preset = btn.dataset.preset;
        if (preset === "pcb") {
          applyCadState({ preset: "pcb", filter: 1, xray: true, explode: 0.35, focusId: "POD-PCB" });
        } else {
          viewport.setCameraPreset(preset);
          document.querySelectorAll(".preset-btn").forEach((b) => b.classList.toggle("active", b === btn));
        }
      });
    });

    // Subsystem filter
    document.querySelectorAll(".filter-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (!viewport) return;
        const num = Number(btn.dataset.sub);
        viewport.setSubsystemFilter(num);
        document.querySelectorAll(".filter-btn").forEach((b) => b.classList.toggle("active", b === btn));
        if (num === 1) viewport.setCameraPreset("pod");
        else if (num === 2) viewport.setCameraPreset("cradle");
        else if (num === 3) viewport.setCameraPreset("gateway");
        else viewport.setCameraPreset("assembly");
        renderPartsList();
      });
    });

    // Toggles
    $("btn-xray").addEventListener("click", () => {
      if (!viewport) return;
      const next = !viewport.state.xrayMode;
      viewport.setXray(next);
      $("btn-xray").classList.toggle("active", next);
    });
    $("btn-ir-cone").addEventListener("click", () => {
      if (!viewport) return;
      const next = !viewport.state.showIrCone;
      viewport.setVisualFlag("showIrCone", next);
      $("btn-ir-cone").classList.toggle("active", next);
    });
    $("btn-wall-plane").addEventListener("click", () => {
      if (!viewport) return;
      const next = !viewport.state.showWallPlane;
      viewport.setVisualFlag("showWallPlane", next);
      $("btn-wall-plane").classList.toggle("active", next);
    });
    $("btn-all-pins").addEventListener("click", () => {
      if (!viewport) return;
      const next = !viewport.state.showAllPins;
      viewport.setVisualFlag("showAllPins", next);
      $("btn-all-pins").classList.toggle("active", next);
    });

    // Explode slider
    $("explode-slider").addEventListener("input", (e) => {
      if (!viewport) return;
      const pct = Number(e.target.value);
      $("explode-pct").textContent = `${pct}%`;
      viewport.setExplode(pct / 100);
    });

    // Mechanical actions
    $("btn-flap").addEventListener("click", () => {
      if (!viewport) return;
      applyCadState({ flapOpen: !viewport.state.flapOpen });
    });
    $("btn-undock").addEventListener("click", () => {
      if (!viewport) return;
      applyCadState({ podUndocked: !viewport.state.podUndocked, explode: 0, filter: 0, preset: "assembly" });
    });
    $("btn-pry").addEventListener("click", () => {
      if (!viewport) return;
      const next = !viewport.state.wallPried;
      applyCadState({ wallPried: next, explode: 0, filter: 0, preset: next ? "cradle" : "assembly", focusId: next ? "CRD-D2F01L" : "POD-LID" });
    });

    // Mode LED buttons
    document.querySelectorAll(".mode-cad-btn").forEach((btn) => {
      btn.addEventListener("click", () => applyCadState({ mode: btn.dataset.mode }));
    });

    // Guided 3D Part Tour
    const stepPart = (delta) => {
      if (!viewport || !allParts.length) return;
      const curIdx = Math.max(0, allParts.findIndex((p) => p.id === viewport.selectedId));
      const nextIdx = (curIdx + delta + allParts.length) % allParts.length;
      const nextPart = allParts[nextIdx];
      if (viewport.state.subsystemFilter > 0 && viewport.state.subsystemFilter !== nextPart.subsystem_num) {
        viewport.setSubsystemFilter(0);
        document.querySelectorAll(".filter-btn").forEach((b) => b.classList.toggle("active", Number(b.dataset.sub) === 0));
        renderPartsList();
      }
      if (nextPart.dynamic_role === "pod_core" || nextPart.dynamic_role === "gw_core") {
        viewport.setXray(true);
        $("btn-xray").classList.add("active");
      }
      viewport.selectPart(nextPart.id, true);
    };
    $("btn-prev-part").addEventListener("click", () => stepPart(-1));
    $("btn-next-part").addEventListener("click", () => stepPart(1));

    $("parts-search").addEventListener("input", () => renderPartsList());

    document.querySelectorAll(".jump-cad").forEach((btn) => {
      btn.addEventListener("click", () => {
        const preset = btn.dataset.preset;
        const sub = Number(btn.dataset.filter);
        applyCadState({ filter: sub, preset, explode: 0.25, xray: sub !== 2 });
        $("cad-explorer").scrollIntoView({ behavior: "smooth" });
      });
    });

    $("btn-sync-cad-stage").addEventListener("click", () => {
      applyCadState(WORKING_STAGES[activeStageIdx].cadSync);
      $("cad-explorer").scrollIntoView({ behavior: "smooth" });
    });

    document.querySelectorAll(".sim-trigger").forEach((btn) => {
      btn.addEventListener("click", () => {
        const d = btn.dataset.demo;
        if (d === "fast") {
          flowAnimator?.setScenario("thermos");
          applyCadState({ filter: 0, preset: "assembly", explode: 0, flapOpen: false, podUndocked: false, wallPried: false, mode: "FAST", xray: false, focusId: "POD-MLX90614" });
        } else if (d === "pry") {
          flowAnimator?.setScenario("pry");
          applyCadState({ filter: 0, preset: "cradle", explode: 0, flapOpen: false, podUndocked: false, wallPried: true, mode: "FAST", xray: false, focusId: "CRD-D2F01L" });
        } else if (d === "undock") {
          flowAnimator?.setScenario("undock");
          applyCadState({ filter: 0, preset: "assembly", explode: 0, flapOpen: true, podUndocked: true, wallPried: false, mode: "CHECK", xray: false, focusId: "POD-POGO-PADS" });
        } else {
          flowAnimator?.setScenario("normal");
          applyCadState({ filter: 0, preset: "assembly", explode: 0, flapOpen: false, podUndocked: false, wallPried: false, mode: "PRODUCT", xray: false, focusId: "POD-LID" });
        }
        $("cad-explorer").scrollIntoView({ behavior: "smooth" });
      });
    });
  }

  document.addEventListener("DOMContentLoaded", () => {
    renderWorkingStages();
    if (window.createDFP10FlowAnimator) {
      flowAnimator = window.createDFP10FlowAnimator({
        stages: WORKING_STAGES,
        onStageChange: (nextIdx) => {
          activeStageIdx = nextIdx;
          renderWorkingStages();
        },
      });
    }
    initCadExplorer();
    wireControls();
    if (window.DFP10BindFullscreen) {
      window.DFP10BindFullscreen($("cad-studio"), $("btn-cad-fullscreen"), () => viewport?._resize());
    }
  });
})();
