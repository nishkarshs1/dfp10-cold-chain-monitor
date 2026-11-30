/**
 * flow_animator.js
 * 60 fps SVG Signal & Packet Pipeline Animator for #working.
 * Drives path.getPointAtLength() packet flow, scenario switching
 * (Normal / Thermos Fraud / Pod Undocked / Cradle Wall Pry),
 * stage auto-cycling (01..06), D1-D4 light pipes, 85 dB siren ripples,
 * and live wire-frame telemetry ticker. Zero external dependencies.
 */

(() => {
  "use strict";

  const SVG_NS = "http://www.w3.org/2000/svg";
  const $ = (id) => document.getElementById(id);

  const STAGE_FOCUS_BLOCKS = [
    ["blk-pogo", "blk-d2f", "blk-flap"],
    ["blk-sensors"],
    ["blk-power"],
    ["blk-crypto", "blk-frame"],
    ["blk-pogo", "blk-d2f", "blk-frame", "blk-gw-hub"],
    ["blk-gw-gps", "blk-gw-alert"],
  ];

  const SCENARIOS = {
    normal: {
      label: "433 MHz LoRa · +5V Dock",
      pillClass: "tag tag-green",
      dotClass: "flow-live-dot",
      sensorTxt: "Air: 3.8°C · IR: 4.1°C",
      powerTxt: "+5V Dock Active (Bat Idle)",
      pogoTxt: "MATED · +5V + D2F Sense",
      d2fTxt: "CLOSED → Pod (Armed)",
      d2fColor: "#15803d",
      gwRxTxt: "Active RX: LORA_433 (-52 dBm)",
      alarmTxt: "85 dB Buzzer: SILENT · LED: GREEN",
      alarmColor: "#15803d",
      cloudSig: "P-256 VERIFIED",
      cloudSigColor: "#16a34a",
      cloudChain: "Chain Validated",
      cloudEvent: "GPS Route + Charts",
      latency: "End-to-End Cycle: 1 Hz Pod LoRa TX (Cradle Passive)",
      speedMult: 1.0,
      pktColor: "#f0704f",
      cloudColor: "#16a34a",
      sirenActive: false,
      undocked: false,
      pried: false,
      irColor: "#f38f65",
      ledMode: "PRODUCT",
    },
    thermos: {
      label: "THERMOS_ANOMALY · LoRa FAST",
      pillClass: "tag tag-amber",
      dotClass: "flow-live-dot warn",
      sensorTxt: "Air: 3.2°C · IR: 11.8°C (!)",
      powerTxt: "+5V Dock · FAST Sampling",
      pogoTxt: "MATED · +5V Dock Supply",
      d2fTxt: "CLOSED → Pod (Armed)",
      d2fColor: "#15803d",
      gwRxTxt: "LoRa FAST RX (ΔT = 8.6°C)",
      alarmTxt: "85 dB Buzzer: BEEPING · LED: RED",
      alarmColor: "#dc2626",
      cloudSig: "P-256 VERIFIED",
      cloudSigColor: "#16a34a",
      cloudChain: "Excursion Logged",
      cloudEvent: "THERMOS_ANOMALY Alert",
      latency: "Alert Mode: FAST 0.2 Hz LoRa Burst + Immediate Cab Buzzer",
      speedMult: 1.65,
      pktColor: "#d97706",
      cloudColor: "#dc2626",
      sirenActive: true,
      undocked: false,
      pried: false,
      irColor: "#ef4444",
      ledMode: "FAST",
    },
    undock: {
      label: "LORA_433 + W25Q128 (Bat)",
      pillClass: "tag tag-amber",
      dotClass: "flow-live-dot warn",
      sensorTxt: "Air: 4.1°C · IR: 4.3°C",
      powerTxt: "ER14505 Active (No +5V)",
      pogoTxt: "DETACHED (+5V Lost)",
      d2fTxt: "CLOSED (Passive Cradle)",
      d2fColor: "#15803d",
      gwRxTxt: "LoRa RX: -68 dBm (On Bat)",
      alarmTxt: "Cab Notice: POD UNDOCKED",
      alarmColor: "#d97706",
      cloudSig: "P-256 VERIFIED",
      cloudSigColor: "#16a34a",
      cloudChain: "Offline Ring Queued",
      cloudEvent: "POD_UNDOCK Event",
      latency: "Custody Bridge: Pod LoRa on ER14505 + W25Q128 Flash",
      speedMult: 0.9,
      pktColor: "#d97706",
      cloudColor: "#d97706",
      sirenActive: false,
      undocked: true,
      pried: false,
      irColor: "#f38f65",
      ledMode: "CHECK",
    },
    pry: {
      label: "CRADLE_WALL_PRY → LoRa SOS",
      pillClass: "tag tag-red",
      dotClass: "flow-live-dot crit",
      sensorTxt: "Air: 3.9°C · Shock: 1.8g",
      powerTxt: "+5V Dock · Tamper Hold",
      pogoTxt: "D2F→Pod Alert! (Lifted)",
      d2fTxt: "OPEN >1.5 mm → Alerts Pod!",
      d2fColor: "#dc2626",
      gwRxTxt: "LoRa SOS: CRADLE_WALL_PRY!",
      alarmTxt: "85 dB SIREN ACTIVE · FLASH RED",
      alarmColor: "#dc2626",
      cloudSig: "P-256 VERIFIED",
      cloudSigColor: "#16a34a",
      cloudChain: "Forensic Tamper Sealed",
      cloudEvent: "CRADLE_WALL_PRY SOS",
      latency: "Tamper Chain: D2F-01L → Pod Sign → 433 MHz LoRa → Cab Siren",
      speedMult: 1.9,
      pktColor: "#dc2626",
      cloudColor: "#dc2626",
      sirenActive: true,
      undocked: false,
      pried: true,
      irColor: "#f59e0b",
      ledMode: "FAST",
    },
  };

  function createFlowAnimator({ stages, onStageChange }) {
    const svg = $("flow-svg");
    const layer = $("flow-packets-layer");
    const strip = $("flow-progress-strip");
    if (!svg || !layer || !strip) return null;

    let playing = true;
    let autoCycle = true;
    let scenarioKey = "normal";
    let stageIdx = 0;
    let stageElapsedMs = 0;
    let seq = 101;
    let flashSlots = 0;
    let lastTs = performance.now();
    const STAGE_DWELL_MS = 4200;

    // Pre-resolved SVG path specs
    const tracks = [
      { id: "path-sens-crypto", key: "sens", phases: [0.0, 0.5], color: "#f38f65", r: 4.0, speed: 0.72 },
      { id: "path-crypto-frame", key: "crypto", phases: [0.25, 0.75], color: "#7c3aed", r: 4.0, speed: 0.72 },
      { id: "path-d2f-to-pod", key: "d2fPod", phases: [0.0, 0.45], color: "#dc2626", r: 4.2, speed: 0.85 },
      { id: "path-pogo-5v", key: "pwr5v", phases: [0.0, 0.5], color: "#16a34a", r: 3.6, speed: 0.55 },
      { id: "path-lora-link", key: "lora", phases: [0.0, 0.35, 0.7], color: "#f0704f", r: 4.8, speed: 0.56 },
      { id: "path-lte-cloud", key: "cloud", phases: [0.0, 0.5], color: "#16a34a", r: 5.0, speed: 0.62, onWrap: true },
    ];

    const particles = [];
    for (const tr of tracks) {
      const pathEl = $(tr.id);
      if (!pathEl) continue;
      const totalLen = pathEl.getTotalLength();
      for (const ph of tr.phases) {
        const dot = document.createElementNS(SVG_NS, "circle");
        dot.setAttribute("r", String(tr.r));
        dot.setAttribute("fill", tr.color);
        dot.setAttribute("stroke", "#ffffff");
        dot.setAttribute("stroke-width", "1.4");
        layer.appendChild(dot);
        particles.push({
          key: tr.key,
          pathEl,
          totalLen,
          dot,
          t: ph,
          baseSpeed: tr.speed,
          onWrap: Boolean(tr.onWrap),
        });
      }
    }

    // Build interactive 6-stage progress strip
    strip.innerHTML = stages
      .map(
        (st, i) => `
      <button class="flow-step-chip${i === 0 ? " active" : ""}" data-chip="${i}">
        <span class="n">${st.num}</span>
        <span style="white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${st.badge}</span>
        <span class="chip-bar"></span>
      </button>`
      )
      .join("");

    strip.querySelectorAll(".flow-step-chip").forEach((chip) => {
      chip.addEventListener("click", () => {
        setStage(Number(chip.dataset.chip), true);
      });
    });

    function setStage(idx, fromUser = false) {
      stageIdx = (idx + stages.length) % stages.length;
      stageElapsedMs = 0;

      strip.querySelectorAll(".flow-step-chip").forEach((c, i) => {
        c.classList.toggle("active", i === stageIdx);
        const bar = c.querySelector(".chip-bar");
        if (bar) bar.style.width = i < stageIdx ? "100%" : "0%";
      });

      document.querySelectorAll(".flow-blk").forEach((b) => b.classList.remove("stage-focus"));
      for (const bid of STAGE_FOCUS_BLOCKS[stageIdx] || []) {
        $(bid)?.classList.add("stage-focus");
      }

      const st = stages[stageIdx];
      $("flow-stage-pill").textContent = `Stage ${st.num} · ${st.badge}`;
      if (fromUser && onStageChange) {
        onStageChange(stageIdx);
      }
    }

    function applyScenarioDom() {
      const cfg = SCENARIOS[scenarioKey];
      $("flow-link-pill").textContent = cfg.label;
      $("flow-link-pill").className = cfg.pillClass;
      $("flow-live-dot").className = cfg.dotClass;

      $("txt-sensor-live").textContent = cfg.sensorTxt;
      $("txt-power-live").textContent = cfg.powerTxt;
      $("txt-pogo-live").textContent = cfg.pogoTxt;
      $("txt-d2f-live").textContent = cfg.d2fTxt;
      $("txt-d2f-live").setAttribute("fill", cfg.d2fColor);
      $("txt-gw-rx").textContent = cfg.gwRxTxt;
      $("txt-alarm-live").textContent = cfg.alarmTxt;
      $("txt-alarm-live").setAttribute("fill", cfg.alarmColor);
      $("txt-cloud-sig").textContent = cfg.cloudSig;
      $("txt-cloud-sig").setAttribute("fill", cfg.cloudSigColor);
      $("txt-cloud-chain").textContent = cfg.cloudChain;
      $("txt-cloud-event").textContent = cfg.cloudEvent;
      $("flow-ticker-latency").textContent = cfg.latency;
      $("ir-scan-beam").setAttribute("fill", cfg.irColor);

      // Physical displacement of Pod on Undock or Cradle on Wall Pry
      $("node-pod-group").style.transform = cfg.undocked ? "translate(-8px, -7px)" : "translate(0px, 0px)";
      $("node-cradle-group").style.transform = cfg.pried ? "translate(10px, 0px)" : "translate(0px, 0px)";

      // Primary Pod->Gateway 433 MHz LoRa & passive Cradle->Pod lines
      const loraColor = cfg.pried ? "#dc2626" : cfg.undocked ? "#d97706" : "#f0704f";
      const loraMarker = cfg.pried ? "url(#arrR)" : cfg.undocked ? "url(#arrA)" : "url(#arrB)";
      $("path-lora-link").setAttribute("opacity", "0.95");
      $("path-lora-link").setAttribute("stroke", loraColor);
      $("path-lora-link").setAttribute("marker-end", loraMarker);
      $("lbl-lora-link").setAttribute("opacity", "1");
      $("lbl-lora-link").setAttribute("fill", loraColor);

      const wiredOp = cfg.undocked ? "0.22" : "1";
      $("path-pogo-5v").setAttribute("opacity", wiredOp);
      $("path-d2f-to-pod").setAttribute("opacity", cfg.pried ? "1" : cfg.undocked ? "0.2" : "0.42");
      $("path-d2f-to-pod").setAttribute("stroke-width", cfg.pried ? "3.2" : "2.1");
      $("path-d2f-to-pod").setAttribute("stroke-dasharray", cfg.pried ? "none" : "4 3");

      if (!cfg.undocked && flashSlots > 0) {
        flashSlots = 0;
      }
      $("txt-flash-live").textContent = cfg.undocked
        ? `W25Q128 Queue: ${flashSlots} slots`
        : "W25Q128 Queue: 0 slots";

      document.querySelectorAll(".flow-scen-btn").forEach((b) => {
        b.classList.toggle("active", b.dataset.scen === scenarioKey);
      });
      updateTickerText();
    }

    function updateTickerText() {
      const cfg = SCENARIOS[scenarioKey];
      const jitter = ((seq % 5) - 2) * 0.05;
      const air = (scenarioKey === "thermos" ? 3.2 : 3.8 + jitter).toFixed(1);
      const ir = (scenarioKey === "thermos" ? 11.8 + jitter : 4.1 + jitter).toFixed(1);
      const voc = scenarioKey === "thermos" ? 102 : scenarioKey === "undock" ? 114 : 98 + (seq % 4);
      const transport = cfg.undocked ? "LORA_433 (-68 dBm · BAT)" : cfg.pried ? "LORA_433 (SOS)" : "LORA_433 (-52 dBm)";
      const extra = cfg.pried
        ? "CRADLE_WALL_PRY (D2F→Pod)"
        : cfg.undocked
          ? `W25Q128 buffered=${flashSlots}`
          : cfg.sirenActive
            ? "THERMOS_DELTA > 4.5°C"
            : "ATECC608C P-256 OK";
      $("txt-frame-seq").textContent = `Seq #${seq} · CRC16 OK`;
      $("flow-ticker-msg").textContent =
        `0xDF10 Seq #${seq} | ${transport} | SHT31 ${air}°C / IR ${ir}°C / VOC ${voc} | ${extra}`;
    }

    function setScenario(nextKey) {
      if (!SCENARIOS[nextKey]) return;
      scenarioKey = nextKey;
      applyScenarioDom();
    }

    function setPlaying(val) {
      playing = Boolean(val);
      $("btn-flow-play").innerHTML = playing ? "&#9646;&#9646; Pause Flow" : "&#9654; Play Flow";
      $("btn-flow-play").classList.toggle("btn-primary", playing);
    }

    function setAutoCycle(val) {
      autoCycle = Boolean(val);
      $("btn-flow-cycle").classList.toggle("active", autoCycle);
    }

    function tick(now) {
      const dt = Math.min(0.05, (now - lastTs) / 1000);
      lastTs = now;
      const cfg = SCENARIOS[scenarioKey];
      const pulse = 0.5 + 0.5 * Math.sin(now * 0.008);

      // Update LED light pipes & siren waves every frame
      $("flow-led-d1").setAttribute("fill", cfg.ledMode === "FAST" && pulse > 0.45 ? "#ef4444" : "#e2e8f0");
      $("flow-led-d2").setAttribute("fill", cfg.ledMode === "PRODUCT" ? "#22c55e" : "#e2e8f0");
      $("flow-led-d3").setAttribute("fill", cfg.ledMode === "CHECK" && pulse > 0.35 ? "#f59e0b" : "#e2e8f0");
      $("flow-led-d4").setAttribute("fill", pulse > 0.2 ? "#38bdf8" : "#bae6fd");
      $("ir-scan-beam").setAttribute("opacity", String(0.14 + 0.22 * pulse));

      if (cfg.sirenActive) {
        const w1 = (now * 0.0018) % 1;
        const w2 = (now * 0.0018 + 0.5) % 1;
        $("flow-gw-rgb").setAttribute("fill", pulse > 0.45 ? "#ef4444" : "#f59e0b");
        $("siren-wave-1").setAttribute("r", String(7 + w1 * 18));
        $("siren-wave-1").setAttribute("opacity", String((1 - w1) * 0.85));
        $("siren-wave-2").setAttribute("r", String(7 + w2 * 18));
        $("siren-wave-2").setAttribute("opacity", String((1 - w2) * 0.85));
      } else {
        $("flow-gw-rgb").setAttribute("fill", cfg.undocked ? "#f59e0b" : "#22c55e");
        $("siren-wave-1").setAttribute("opacity", "0");
        $("siren-wave-2").setAttribute("opacity", "0");
      }

      if (playing) {
        // Auto-cycle operational stage walkthrough (01..06)
        if (autoCycle) {
          stageElapsedMs += dt * 1000;
          const activeChip = strip.querySelectorAll(".flow-step-chip")[stageIdx];
          const bar = activeChip?.querySelector(".chip-bar");
          if (bar) {
            bar.style.width = `${Math.min(100, (stageElapsedMs / STAGE_DWELL_MS) * 100)}%`;
          }
          if (stageElapsedMs >= STAGE_DWELL_MS) {
            setStage(stageIdx + 1, true);
          }
        }

        // Advance SVG path packets
        for (const p of particles) {
          let active = true;
          let col = cfg.pktColor;
          if (p.key === "pwr5v") {
            active = !cfg.undocked;
            col = "#16a34a";
          } else if (p.key === "d2fPod") {
            active = cfg.pried;
            col = "#dc2626";
          } else if (p.key === "lora") {
            active = true;
            col = cfg.pried ? "#dc2626" : cfg.undocked ? "#d97706" : cfg.pktColor;
          } else if (p.key === "sens") {
            col = cfg.irColor;
          } else if (p.key === "crypto") {
            col = "#7c3aed";
          } else if (p.key === "cloud") {
            col = cfg.cloudColor;
          }

          if (!active) {
            p.dot.setAttribute("opacity", "0");
            continue;
          }
          p.dot.setAttribute("opacity", "1");
          p.dot.setAttribute("fill", col);

          const prevT = p.t;
          p.t = (p.t + dt * p.baseSpeed * cfg.speedMult) % 1.0;
          if (p.onWrap && p.t < prevT) {
            seq += 1;
            if (cfg.undocked) {
              flashSlots += 1;
              $("txt-flash-live").textContent = `W25Q128 Queue: ${flashSlots} slots`;
            }
            updateTickerText();
          }

          const pt = p.pathEl.getPointAtLength(p.t * p.totalLen);
          p.dot.setAttribute("cx", pt.x.toFixed(1));
          p.dot.setAttribute("cy", pt.y.toFixed(1));
        }
      }

      requestAnimationFrame(tick);
    }

    // Wire toolbar controls
    $("btn-flow-play")?.addEventListener("click", () => setPlaying(!playing));
    $("btn-flow-cycle")?.addEventListener("click", () => setAutoCycle(!autoCycle));
    document.querySelectorAll(".flow-scen-btn").forEach((btn) => {
      btn.addEventListener("click", () => setScenario(btn.dataset.scen));
    });

    setStage(0, false);
    applyScenarioDom();
    requestAnimationFrame(tick);

    return {
      setStage: (i) => setStage(i, false),
      setScenario,
      setPlaying,
      setAutoCycle,
    };
  }

  window.createDFP10FlowAnimator = createFlowAnimator;
})();
