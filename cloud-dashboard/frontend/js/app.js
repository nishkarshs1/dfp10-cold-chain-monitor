(() => {
  const state = {
    overview: null,
    selectedPodId: null,
    telemetry: [],
    events: [],
    audit: null,
    commands: [],
    sevFilter: "ALL",
    autoLive: false,
    autoTimer: null,
    ws: null,
    serverless: false,
    pollTimer: null,
    activeView: "overview",
  };

  const $ = (id) => document.getElementById(id);

  function showToast(msg) {
    const box = $("toast-container");
    const el = document.createElement("div");
    el.className = "toast";
    el.textContent = msg;
    box.appendChild(el);
    setTimeout(() => el.remove(), 3500);
  }

  function fmtDateTime(ts) {
    if (!ts) return "--";
    return new Date(ts * 1000).toLocaleString([], {
      month: "short", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
    });
  }

  async function api(path, opts = {}) {
    const res = await fetch(path, {
      headers: { "Content-Type": "application/json" },
      ...opts,
    });
    if (!res.ok) {
      let detail = `HTTP ${res.status}`;
      try {
        const body = await res.json();
        detail = body.detail || detail;
      } catch (_e) {}
      throw new Error(detail);
    }
    const ct = res.headers.get("content-type") || "";
    return ct.includes("application/json") ? res.json() : res.text();
  }

  function getSelectedPod() {
    if (!state.overview || !state.overview.pods) return null;
    return state.overview.pods.find((p) => p.pod_id === state.selectedPodId) || state.overview.pods[0] || null;
  }

  function renderPodSelector() {
    const sel = $("pod-select");
    const pods = state.overview?.pods || [];
    sel.innerHTML = pods
      .map((p) => `<option value="${p.pod_id}">${p.pod_label} (${p.pod_id})</option>`)
      .join("");
    if (!state.selectedPodId && pods.length) {
      state.selectedPodId = pods[0].pod_id;
    }
    if (state.selectedPodId) {
      sel.value = state.selectedPodId;
      $("btn-export-csv").href = `/api/export/${encodeURIComponent(state.selectedPodId)}.csv`;
    }
  }

  function renderOverviewAndTwin() {
    const pod = getSelectedPod();
    const latest = state.telemetry[state.telemetry.length - 1] || pod?.latest;
    if (!pod || !latest) return;

    // KPI Cards
    $("kpi-amb-temp").textContent = `${latest.amb_temp_c.toFixed(2)} °C`;
    $("kpi-ir-temp").textContent = `IR: ${latest.ir_obj_temp_c.toFixed(2)} °C`;
    const tempOk =
      latest.amb_temp_c >= pod.temp_min_c &&
      latest.amb_temp_c <= pod.temp_max_c &&
      latest.ir_obj_temp_c >= pod.temp_min_c &&
      latest.ir_obj_temp_c <= pod.temp_max_c;
    const thermosBad = Math.abs(latest.amb_temp_c - latest.ir_obj_temp_c) > pod.thermos_delta_max_c;
    $("kpi-temp-status").textContent = thermosBad
      ? `THERMOS FRAUD DELTA (${Math.abs(latest.amb_temp_c - latest.ir_obj_temp_c).toFixed(2)} °C)`
      : `Target [${pod.temp_min_c.toFixed(1)}, ${pod.temp_max_c.toFixed(1)} °C] • ${tempOk ? "Compliant" : "Excursion!"}`;
    $("kpi-temp-status").style.color = (tempOk && !thermosBad) ? "var(--ok)" : "var(--danger)";

    $("kpi-voc").textContent = `${latest.voc_index}`;
    $("kpi-rh").textContent = `RH: ${latest.amb_rh_pct.toFixed(1)}%`;
    const vocBad = latest.voc_index >= pod.voc_max_index;
    $("kpi-voc-status").textContent = vocBad
      ? `VOC SPOILAGE SPIKE (>= ${pod.voc_max_index})`
      : `Clean air baseline • SRAW ${latest.voc_raw_sraw}`;
    $("kpi-voc-status").style.color = vocBad ? "var(--warn)" : "var(--text-muted)";

    const cryptoPct = state.overview?.kpis?.crypto_integrity_pct ?? 100;
    $("kpi-crypto-pct").textContent = `${cryptoPct}%`;
    const badge = $("kpi-custody-badge");
    if (latest.cradle_wall_open) {
      badge.className = "badge badge-danger";
      badge.textContent = "WALL PRIED";
    } else if (!latest.docked) {
      badge.className = "badge badge-warn";
      badge.textContent = "UNDOCKED";
    } else {
      badge.className = "badge badge-ok";
      badge.textContent = "DOCKED";
    }
    $("kpi-tamper-summary").textContent =
      latest.sig_verified && latest.chain_ok
        ? `Seq #${latest.seq} ATECC608C Verified`
        : `Seq #${latest.seq} CRYPTO/CHAIN FAULT!`;

    $("kpi-vbat").textContent = latest.docked ? `${latest.vdock_mv} mV` : `${latest.vbat_mv} mV`;
    $("kpi-flash-pending").textContent = `Queue: ${latest.flash_pending}`;
    $("kpi-power-status").textContent = latest.docked
      ? `+5 V Pogo Rail Active (ER14505 ${latest.vbat_mv} mV)`
      : `Battery Mode (ER14505 ${latest.vbat_mv} mV) • W25Q128 ${pod.w25q128_used_pct}%`;

    // Light-Pipe LEDs (D1 FAST, D2 PRODUCT, D3 CHECK, D4 POWER)
    const alarmActive = (latest.tamper_names || []).length > 0 || !latest.sig_verified || !latest.chain_ok;
    $("led-d1").classList.toggle("on", latest.mode === "FAST" || alarmActive);
    $("led-d2").classList.toggle("on", latest.mode === "PRODUCT");
    $("led-d3").classList.toggle("on", latest.mode === "CHECK");
    $("led-d4").classList.toggle("on", Boolean(latest.docked));

    document.querySelectorAll(".mode-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.mode === latest.mode);
    });

    // Digital Twin metrics
    $("twin-sht31").textContent = `${latest.amb_temp_c.toFixed(2)}°C / ${latest.amb_rh_pct.toFixed(1)}%`;
    $("twin-mlx").textContent = `${latest.ir_obj_temp_c.toFixed(2)}°C (Δ${Math.abs(latest.amb_temp_c - latest.ir_obj_temp_c).toFixed(1)}°)`;
    $("twin-sgp40").textContent = `${latest.voc_index} / ${latest.voc_raw_sraw}`;
    $("twin-adxl").textContent = `${latest.peak_accel_mg} mg / ${latest.tilt_deg.toFixed(1)}°`;
    $("twin-power").textContent = `${latest.vbat_mv} / ${latest.vdock_mv} mV`;
    $("twin-flash").textContent = `${pod.record_count || state.telemetry.length} pgs (${latest.flash_pending} pend)`;

    const pogoEl = $("twin-pogo-state");
    pogoEl.className = `badge ${latest.docked ? "badge-ok" : "badge-warn"}`;
    pogoEl.textContent = latest.docked ? "MATED (+5V/D2F)" : "UNDOCKED";

    const d2fEl = $("twin-d2f-state");
    d2fEl.className = `badge ${latest.cradle_wall_open ? "badge-danger" : "badge-ok"}`;
    d2fEl.textContent = latest.cradle_wall_open ? "PRIED OPEN!" : "WALL ARMED";

    $("twin-custody-note").textContent = latest.cradle_wall_open
      ? "CRITICAL: Omron D2F-01L plunger released (>1.5 mm peel) → Pod sent CRADLE_WALL_PRY over 433 MHz LoRa! Gateway 85 dB buzzer sounding!"
      : latest.docked
      ? "Passive Cradle supplying +5 V rail & D2F sense; Pod transmitting 433 MHz LoRa to Gateway (ER14505 preserved)."
      : `Pod detached from Cradle. Operating on ER14505 via ${latest.transport} (${latest.rx_rssi_dbm} dBm) & W25Q128 ring buffer.`;

    const rgbDot = $("gw-rgb-dot");
    if (latest.cradle_wall_open || !latest.sig_verified || !latest.chain_ok || !tempOk || thermosBad) {
      rgbDot.className = "rgb-dot rgb-red";
      $("gw-rgb-label").textContent = "ALARM / TAMPER";
    } else if (!latest.docked || vocBad) {
      rgbDot.className = "rgb-dot rgb-amber";
      $("gw-rgb-label").textContent = "WARNING / LORA BAT";
    } else {
      rgbDot.className = "rgb-dot rgb-green";
      $("gw-rgb-label").textContent = "COMPLIANT";
    }

    const buz = $("gw-buzzer-pill");
    buz.className = `badge ${latest.buzzer_active ? "badge-danger" : "badge-neutral"}`;
    buz.textContent = latest.buzzer_active ? "85 dB ON" : "SILENT";
    $("gw-buzzer-label").textContent = latest.buzzer_active ? "Cab Alert Sounding" : "Standby";

    const rssiTxt = latest.rx_rssi_dbm ? ` (${latest.rx_rssi_dbm} dBm)` : "";
    $("twin-link").textContent = `${latest.transport || "LORA_433"}${rssiTxt}`;
    $("twin-cell").textContent = `A7672S CSQ ${latest.cell_csq}/31`;
    $("twin-gps").textContent = `${latest.gps_lat.toFixed(4)}, ${latest.gps_lon.toFixed(4)} (${latest.gps_sats} sat)`;

    const compPct = state.overview?.kpis?.thermal_compliance_pct ?? 100;
    const compPill = $("overview-compliance-pill");
    compPill.className = `badge ${compPct >= 95 ? "badge-ok" : "badge-warn"}`;
    compPill.textContent = `${compPct}% COMPLIANT`;

    // Active Alert Banner
    const banner = $("alert-banner");
    if (alarmActive) {
      const reasons = [...(latest.tamper_names || [])];
      if (!latest.sig_verified) reasons.push("ECDSA_SIG_FAILED");
      if (!latest.chain_ok) reasons.push("HASH_CHAIN_BROKEN");
      $("alert-banner-text").textContent = `${pod.pod_label} Seq #${latest.seq}: ${reasons.join(" • ")}`;
      banner.classList.remove("hidden");
    } else {
      banner.classList.add("hidden");
    }

    // Charts & mini-events
    window.DFP10Charts.renderTempChart($("chart-temp-overview"), state.telemetry, pod);
    renderOverviewEvents();
  }

  function renderOverviewEvents() {
    const container = $("overview-events-list");
    const items = state.events.slice(0, 6);
    if (!items.length) {
      container.innerHTML = `<div class="muted">No tamper or excursion events logged.</div>`;
      return;
    }
    container.innerHTML = items.map(renderEventHtml).join("");
  }

  function renderEventHtml(ev) {
    const sevClass = `sev-${ev.severity}`;
    const badgeClass = ev.severity === "CRITICAL" ? "badge-danger" : ev.severity === "WARNING" ? "badge-warn" : "badge-ok";
    return `
      <div class="event-row ${sevClass}">
        <div>
          <div class="event-title">
            <span class="badge ${badgeClass}">${ev.severity}</span>
            ${ev.title}
          </div>
          <div class="event-meta">
            ${ev.pod_id} • Seq #${ev.seq ?? "--"} • ${fmtDateTime(ev.timestamp_s)} • GPS (${(ev.gps_lat || 0).toFixed(3)}, ${(ev.gps_lon || 0).toFixed(3)})
          </div>
          <div style="font-size:12px;margin-top:4px;">${ev.details}</div>
        </div>
        <div>
          ${ev.acknowledged
            ? `<span class="badge badge-neutral">ACKED</span>`
            : `<button class="btn btn-xs btn-outline ack-evt-btn" data-id="${ev.id}">Acknowledge</button>`}
        </div>
      </div>
    `;
  }

  function renderAnalytics() {
    const pod = getSelectedPod();
    if (!pod) return;
    window.DFP10Charts.renderTempChart($("chart-temp-full"), state.telemetry, pod);
    window.DFP10Charts.renderVocRhChart($("chart-voc-rh"), state.telemetry, pod);
    window.DFP10Charts.renderShockPowerChart($("chart-shock-power"), state.telemetry);
  }

  function renderMapView() {
    const waypoints = state.overview?.corridor_waypoints || [];
    window.DFP10Map.renderMap($("gps-map-canvas"), state.telemetry, waypoints, (rec) => {
      updateMapDetail(rec);
    });
    const latest = state.telemetry[state.telemetry.length - 1];
    if (latest) updateMapDetail(latest);

    const fleetBox = $("map-fleet-list");
    fleetBox.innerHTML = (state.overview?.pods || [])
      .map((p) => {
        const l = p.latest;
        const ok = l && l.sig_verified && l.chain_ok && !(l.tamper_names || []).length;
        return `
          <div class="fleet-item ${p.pod_id === state.selectedPodId ? "selected" : ""}" data-pod="${p.pod_id}">
            <div>
              <strong>${p.pod_label}</strong>
              <div class="muted">${l ? `${l.amb_temp_c.toFixed(1)}°C • ${l.transport}` : "No data"}</div>
            </div>
            <span class="badge ${ok ? "badge-ok" : "badge-warn"}">${ok ? "OK" : "ALERT"}</span>
          </div>
        `;
      })
      .join("");
  }

  function updateMapDetail(rec) {
    $("map-telemetry-detail").innerHTML = `
      <div class="kv-row"><span>Seq / Mode</span><strong>#${rec.seq} (${rec.mode})</strong></div>
      <div class="kv-row"><span>Coordinates</span><strong>${rec.gps_lat.toFixed(5)}, ${rec.gps_lon.toFixed(5)}</strong></div>
      <div class="kv-row"><span>Alt / Satellites</span><strong>${rec.gps_alt_m} m (${rec.gps_sats} sats)</strong></div>
      <div class="kv-row"><span>Transport</span><strong>${rec.transport} (${rec.source})</strong></div>
      <div class="kv-row"><span>SHT31 / IR</span><strong>${rec.amb_temp_c.toFixed(2)}°C / ${rec.ir_obj_temp_c.toFixed(2)}°C</strong></div>
      <div class="kv-row"><span>Flags</span><strong>${(rec.tamper_names || []).join(", ") || "NONE"}</strong></div>
    `;
  }

  function renderTimeline() {
    const unackedCount = state.events.filter((e) => !e.acknowledged && e.severity !== "INFO").length;
    const badge = $("nav-alert-badge");
    badge.textContent = String(unackedCount);
    badge.classList.toggle("hidden", unackedCount === 0);

    const filtered = state.sevFilter === "ALL"
      ? state.events
      : state.events.filter((e) => e.severity === state.sevFilter);

    $("timeline-list").innerHTML = filtered.length
      ? filtered.map(renderEventHtml).join("")
      : `<div class="muted" style="padding:16px;">No events match the selected filter.</div>`;
  }

  function renderCryptoLedger() {
    if (!state.audit) return;
    const s = state.audit.summary;
    const isOk = s.ledger_status === "VERIFIED";

    $("crypto-summary").innerHTML = `
      <div class="crypto-stat"><span>Ledger Status</span><strong style="color:${isOk ? "var(--ok)" : "var(--danger)"}">${s.ledger_status}</strong></div>
      <div class="crypto-stat"><span>Valid ECDSA P-256</span><strong>${s.valid_signatures} / ${s.total_records}</strong></div>
      <div class="crypto-stat"><span>Broken Hash Links</span><strong style="color:${s.broken_chain_links ? "var(--danger)" : "var(--ok)"}">${s.broken_chain_links}</strong></div>
      <div class="crypto-stat"><span>ATECC608C Serial</span><strong class="mono">${state.audit.atecc608c_serial_hex}</strong></div>
    `;

    $("crypto-table-body").innerHTML = (state.audit.records || [])
      .map((r) => {
        const sigOk = Boolean(r.sig_verified);
        const chainOk = Boolean(r.chain_ok);
        return `
          <tr>
            <td class="mono">#${r.seq}</td>
            <td><span class="badge ${r.source === "W25Q128_REPLAY" ? "badge-warn" : "badge-neutral"}">${r.source}</span> <span class="muted">${r.transport}</span></td>
            <td>${r.mode}</td>
            <td class="mono">${r.amb_temp_c.toFixed(1)}° / ${r.ir_obj_temp_c.toFixed(1)}° / VOC ${r.voc_index}</td>
            <td class="mono">${r.prev_hash_hex.slice(0, 14)}…</td>
            <td class="mono">${r.record_digest_hex.slice(0, 14)}…</td>
            <td><span class="badge ${sigOk ? "badge-ok" : "badge-danger"}">${sigOk ? "VERIFIED" : "FAILED"}</span></td>
            <td><span class="badge ${chainOk ? "badge-ok" : "badge-danger"}">${chainOk ? "INTACT" : "BROKEN"}</span></td>
            <td><button class="btn btn-xs btn-outline inspect-pkt-btn" data-seq="${r.seq}">142B Hex</button></td>
          </tr>
        `;
      })
      .join("");
  }

  function renderConfigView() {
    const pod = getSelectedPod();
    if (!pod) return;
    $("cfg-tmin").value = pod.temp_min_c;
    $("cfg-tmax").value = pod.temp_max_c;
    $("cfg-tdelta").value = pod.thermos_delta_max_c;
    $("cfg-voc").value = pod.voc_max_index;
    $("cfg-shock").value = pod.shock_max_mg;
    $("cfg-tilt").value = pod.tilt_max_deg;

    $("command-history").innerHTML = state.commands.length
      ? state.commands
          .map((c) => `
            <div class="cmd-item">
              <div><strong>${c.cmd_type}</strong> <span class="muted">${JSON.stringify(c.payload)}</span></div>
              <div><span class="badge badge-ok">${c.status}</span> <span class="muted">${fmtDateTime(c.created_at)}</span></div>
            </div>
          `)
          .join("")
      : `<div class="muted">No downlink commands sent yet.</div>`;
  }

  function renderActiveView() {
    renderPodSelector();
    renderOverviewAndTwin();
    renderTimeline();
    if (state.activeView === "analytics") renderAnalytics();
    if (state.activeView === "map") renderMapView();
    if (state.activeView === "crypto") renderCryptoLedger();
    if (state.activeView === "config") renderConfigView();
  }

  async function refreshAll() {
    const overview = await api("/api/overview");
    state.overview = overview;
    if (!state.selectedPodId && overview.pods.length) {
      state.selectedPodId = overview.pods[0].pod_id;
    }
    const podId = state.selectedPodId;
    if (!podId) return;

    const [telemetry, events, audit, commands] = await Promise.all([
      api(`/api/pods/${encodeURIComponent(podId)}/telemetry?limit=80`),
      api(`/api/events?limit=80`),
      api(`/api/pods/${encodeURIComponent(podId)}/audit-chain?limit=40`),
      api(`/api/pods/${encodeURIComponent(podId)}/commands?limit=20`),
    ]);

    state.telemetry = telemetry;
    state.events = events;
    state.audit = audit;
    state.commands = commands;
    renderActiveView();
  }

  function connectLiveStream() {
    if (state.ws && state.ws.close) {
      state.ws.close();
    }
    const es = new EventSource("/api/stream");
    state.ws = es;

    es.onopen = () => {
      $("ws-status").className = "ws-pill online";
      $("ws-status-text").textContent = "LIVE STREAM";
    };

    es.onmessage = async (evt) => {
      try {
        const msg = JSON.parse(evt.data);
        if (msg.type === "connected") {
          $("ws-status").className = "ws-pill online";
          if (msg.serverless) {
            state.serverless = true;
            $("ws-status-text").textContent = "CLOUD LIVE";
            es.close();
            if (!state.pollTimer) {
              state.pollTimer = setInterval(() => {
                if (!document.hidden) refreshAll().catch(() => {});
              }, 8000);
            }
          } else {
            state.serverless = false;
            $("ws-status-text").textContent = "LIVE STREAM";
          }
        } else if (msg.type === "telemetry" || msg.type === "command" || msg.type === "event_acked") {
          await refreshAll();
        }
      } catch (_e) {}
    };

    es.onerror = () => {
      if (state.serverless) return;
      $("ws-status").className = "ws-pill offline";
      $("ws-status-text").textContent = "RECONNECTING";
    };
  }

  function openPacketModal(seq) {
    const rec = (state.audit?.records || []).find((r) => String(r.seq) === String(seq));
    if (!rec) return;
    $("modal-title").textContent = `142-Byte Signed Pod Frame — Seq #${rec.seq}`;
    $("modal-body").innerHTML = `
      <div class="detail-kv" style="margin-bottom:12px;">
        <div class="kv-row"><span>Pod Public Key (P-256 X||Y)</span><strong class="mono">${state.audit.pubkey_xy_hex.slice(0, 36)}…</strong></div>
        <div class="kv-row"><span>SHA-256 prev_hash</span><strong class="mono">${rec.prev_hash_hex}</strong></div>
        <div class="kv-row"><span>SHA-256 record_digest</span><strong class="mono">${rec.record_digest_hex}</strong></div>
        <div class="kv-row"><span>ATECC608C ECDSA Sig (r||s)</span><strong class="mono">${rec.atca_sig_hex.slice(0, 44)}…</strong></div>
        <div class="kv-row"><span>Verification</span><strong>CRC=${rec.crc_ok ? "OK" : "ERR"} | ECDSA=${rec.sig_verified ? "VERIFIED" : "FAILED"} | Chain=${rec.chain_ok ? "INTACT" : "BROKEN"}</strong></div>
      </div>
      <div class="muted" style="margin-bottom:6px;">Raw 142-Byte Packed Wire Frame (Hex):</div>
      <div class="hex-box">${rec.raw_frame_hex}</div>
    `;
    $("packet-modal").classList.remove("hidden");
  }

  function switchView(viewName) {
    state.activeView = viewName;
    document.querySelectorAll(".nav-item").forEach((b) => b.classList.toggle("active", b.dataset.view === viewName));
    document.querySelectorAll(".view").forEach((v) => v.classList.toggle("active", v.id === `view-${viewName}`));
    $("sidebar").classList.remove("open");
    $("sidebar-backdrop").classList.remove("open");
    renderActiveView();
  }

  function bindEvents() {
    document.querySelectorAll(".nav-item").forEach((btn) => {
      btn.addEventListener("click", () => switchView(btn.dataset.view));
    });
    document.querySelectorAll("[data-jump]").forEach((btn) => {
      btn.addEventListener("click", () => switchView(btn.dataset.jump));
    });

    $("menu-toggle").addEventListener("click", () => {
      $("sidebar").classList.toggle("open");
      $("sidebar-backdrop").classList.toggle("open");
    });
    $("sidebar-backdrop").addEventListener("click", () => {
      $("sidebar").classList.remove("open");
      $("sidebar-backdrop").classList.remove("open");
    });

    $("pod-select").addEventListener("change", async (e) => {
      state.selectedPodId = e.target.value;
      await refreshAll();
    });

    $("btn-theme-toggle").addEventListener("click", () => {
      const html = document.documentElement;
      const next = html.getAttribute("data-theme") === "dark" ? "light" : "dark";
      html.setAttribute("data-theme", next);
      localStorage.setItem("dfp10_theme_v2", next);
      renderActiveView();
    });

    $("btn-sim-toggle").addEventListener("click", () => $("sim-drawer").classList.toggle("hidden"));
    $("btn-sim-close").addEventListener("click", () => $("sim-drawer").classList.add("hidden"));

    $("btn-step-sim").addEventListener("click", async () => {
      if (!state.selectedPodId) return;
      await api(`/api/sim/step/${encodeURIComponent(state.selectedPodId)}`, { method: "POST" });
      await refreshAll();
    });

    $("btn-auto-live").addEventListener("click", () => {
      state.autoLive = !state.autoLive;
      const btn = $("btn-auto-live");
      btn.textContent = `Auto-Live: ${state.autoLive ? "ON (3s)" : "OFF"}`;
      btn.classList.toggle("active", state.autoLive);
      if (state.autoTimer) clearInterval(state.autoTimer);
      if (state.autoLive) {
        state.autoTimer = setInterval(async () => {
          if (state.selectedPodId) {
            try {
              await api(`/api/sim/step/${encodeURIComponent(state.selectedPodId)}`, { method: "POST" });
            } catch (_e) {}
          }
        }, 3000);
      }
    });

    document.querySelectorAll(".sim-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        if (!state.selectedPodId) return;
        const scenario = btn.dataset.scenario;
        try {
          const res = await api("/api/sim/scenario", {
            method: "POST",
            body: JSON.stringify({ pod_id: state.selectedPodId, scenario }),
          });
          showToast(`Scenario executed: ${scenario} (Seq #${res.record.seq})`);
          await refreshAll();
        } catch (err) {
          showToast(`Error: ${err.message}`);
        }
      });
    });

    $("btn-clear-banner").addEventListener("click", async () => {
      if (!state.selectedPodId) return;
      await api("/api/sim/scenario", {
        method: "POST",
        body: JSON.stringify({ pod_id: state.selectedPodId, scenario: "RECOVER_NORMAL" }),
      });
      showToast("Recovered Pod to compliant PRODUCT state");
      await refreshAll();
    });

    document.querySelectorAll(".mode-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        if (!state.selectedPodId) return;
        const mode = btn.dataset.mode;
        await api(`/api/pods/${encodeURIComponent(state.selectedPodId)}/commands`, {
          method: "POST",
          body: JSON.stringify({ cmd_type: "SET_MODE", mode }),
        });
        showToast(`Dispatched SET_MODE -> ${mode}`);
        await refreshAll();
      });
    });

    $("btn-identify-leds").addEventListener("click", async () => {
      if (!state.selectedPodId) return;
      await api(`/api/pods/${encodeURIComponent(state.selectedPodId)}/commands`, {
        method: "POST",
        body: JSON.stringify({ cmd_type: "LED_IDENTIFY", blink_seconds: 5 }),
      });
      showToast("LED D1–D4 identify pulse sent via Gateway");
      await refreshAll();
    });

    document.querySelectorAll(".filter-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.sevFilter = btn.dataset.sev;
        document.querySelectorAll(".filter-btn").forEach((b) => b.classList.toggle("active", b === btn));
        renderTimeline();
      });
    });

    document.body.addEventListener("click", async (e) => {
      const ackBtn = e.target.closest(".ack-evt-btn");
      if (ackBtn) {
        await api(`/api/events/${ackBtn.dataset.id}/acknowledge`, { method: "POST" });
        showToast("Event acknowledged");
        await refreshAll();
      }
      const pktBtn = e.target.closest(".inspect-pkt-btn");
      if (pktBtn) {
        openPacketModal(pktBtn.dataset.seq);
      }
      const fleetItem = e.target.closest(".fleet-item");
      if (fleetItem) {
        state.selectedPodId = fleetItem.dataset.pod;
        await refreshAll();
      }
    });

    $("btn-verify-chain").addEventListener("click", async () => {
      if (!state.selectedPodId) return;
      const res = await api(`/api/pods/${encodeURIComponent(state.selectedPodId)}/verify-chain`, { method: "POST" });
      showToast(`Ledger Audit: ${res.ledger_status} (${res.valid_signatures}/${res.total_records} valid)`);
      await refreshAll();
    });

    $("threshold-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!state.selectedPodId) return;
      const thresholds = {
        temp_min_c: parseFloat($("cfg-tmin").value),
        temp_max_c: parseFloat($("cfg-tmax").value),
        thermos_delta_max_c: parseFloat($("cfg-tdelta").value),
        voc_max_index: parseInt($("cfg-voc").value, 10),
        shock_max_mg: parseInt($("cfg-shock").value, 10),
        tilt_max_deg: parseFloat($("cfg-tilt").value),
      };
      await api(`/api/pods/${encodeURIComponent(state.selectedPodId)}/commands`, {
        method: "POST",
        body: JSON.stringify({ cmd_type: "SET_THRESHOLDS", thresholds }),
      });
      showToast("Thresholds updated & dispatched to Gateway");
      await refreshAll();
    });

    $("btn-open-new-pod").addEventListener("click", () => $("new-pod-modal").classList.remove("hidden"));
    $("btn-close-pod-modal").addEventListener("click", () => $("new-pod-modal").classList.add("hidden"));
    $("btn-close-packet-modal").addEventListener("click", () => $("packet-modal").classList.add("hidden"));

    $("new-pod-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        const created = await api("/api/pods", {
          method: "POST",
          body: JSON.stringify({
            pod_id: $("np-id").value.trim(),
            pod_label: $("np-label").value.trim(),
            cargo_profile: $("np-cargo").value.trim(),
            gw_id: $("np-gw").value.trim(),
            temp_min_c: parseFloat($("np-tmin").value),
            temp_max_c: parseFloat($("np-tmax").value),
          }),
        });
        $("new-pod-modal").classList.add("hidden");
        state.selectedPodId = created.pod_id;
        await api(`/api/sim/step/${encodeURIComponent(created.pod_id)}`, { method: "POST" });
        showToast(`Provisioned ${created.pod_label} with NIST P-256 keypair`);
        await refreshAll();
      } catch (err) {
        showToast(`Failed: ${err.message}`);
      }
    });

    $("btn-map-zoom-in").addEventListener("click", () => {
      window.DFP10Map.setZoom(window.DFP10Map.getZoom() + 0.35);
      renderMapView();
    });
    $("btn-map-zoom-out").addEventListener("click", () => {
      window.DFP10Map.setZoom(window.DFP10Map.getZoom() - 0.35);
      renderMapView();
    });
    $("btn-map-reset").addEventListener("click", () => {
      window.DFP10Map.setZoom(1.0);
      renderMapView();
    });

    window.addEventListener("resize", () => renderActiveView());
  }

  async function init() {
    const savedTheme = localStorage.getItem("dfp10_theme_v2") || "light";
    document.documentElement.setAttribute("data-theme", savedTheme);
    bindEvents();
    await refreshAll();
    connectLiveStream();
  }

  init();
})();
