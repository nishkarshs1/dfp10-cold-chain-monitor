/**
 * DFP-10 Interactive SVG Multi-Sensor Charts (Zero external dependencies)
 */
window.DFP10Charts = (() => {
  function fmtTime(ts) {
    const d = new Date(ts * 1000);
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  }

  function createSvgEl(tag, attrs = {}) {
    const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [k, v] of Object.entries(attrs)) {
      el.setAttribute(k, String(v));
    }
    return el;
  }

  function buildPolyPath(points) {
    if (!points.length) return "";
    return points.map((p, idx) => `${idx === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
  }

  function attachHover(container, svg, pad, width, height, records, tooltipFormatter) {
    let tip = container.querySelector(".chart-tooltip");
    if (!tip) {
      tip = document.createElement("div");
      tip.className = "chart-tooltip hidden";
      container.appendChild(tip);
    }

    const vLine = createSvgEl("line", {
      x1: 0, y1: pad.top, x2: 0, y2: height - pad.bottom,
      stroke: "#38bdf8", "stroke-width": 1, "stroke-dasharray": "3 3", opacity: 0,
    });
    svg.appendChild(vLine);

    const plotW = Math.max(1, width - pad.left - pad.right);
    const overlay = createSvgEl("rect", {
      x: pad.left, y: pad.top, width: plotW, height: Math.max(1, height - pad.top - pad.bottom),
      fill: "transparent", cursor: "crosshair",
    });
    svg.appendChild(overlay);

    overlay.addEventListener("mousemove", (e) => {
      if (!records.length) return;
      const rect = svg.getBoundingClientRect();
      const relX = ((e.clientX - rect.left) / rect.width) * width;
      const ratio = Math.max(0, Math.min(1, (relX - pad.left) / plotW));
      const idx = Math.min(records.length - 1, Math.round(ratio * (records.length - 1)));
      const rec = records[idx];
      const cx = pad.left + (records.length === 1 ? plotW / 2 : (idx / (records.length - 1)) * plotW);

      vLine.setAttribute("x1", cx.toFixed(1));
      vLine.setAttribute("x2", cx.toFixed(1));
      vLine.setAttribute("opacity", "0.9");

      tip.innerHTML = tooltipFormatter(rec);
      tip.classList.remove("hidden");

      const containerRect = container.getBoundingClientRect();
      const leftPx = Math.min(containerRect.width - 210, Math.max(8, e.clientX - containerRect.left + 12));
      const topPx = Math.max(8, e.clientY - containerRect.top - 58);
      tip.style.left = `${leftPx}px`;
      tip.style.top = `${topPx}px`;
    });

    overlay.addEventListener("mouseleave", () => {
      vLine.setAttribute("opacity", "0");
      tip.classList.add("hidden");
    });
  }

  function themePalette() {
    const isDark = document.documentElement.getAttribute("data-theme") === "dark";
    return {
      axis: isDark ? "#94a3b8" : "#475569",
      grid: isDark ? "rgba(148,163,184,0.18)" : "rgba(100,116,139,0.18)",
      air: isDark ? "#38bdf8" : "#0284c7",
      voc: isDark ? "#c084fc" : "#7c3aed",
      ok: isDark ? "#22c55e" : "#16a34a",
      warn: isDark ? "#f59e0b" : "#d97706",
      danger: isDark ? "#ef4444" : "#dc2626",
    };
  }

  function renderTempChart(container, records, podCfg) {
    if (!container) return;
    container.innerHTML = "";
    if (!records.length) {
      container.innerHTML = `<div class="muted" style="padding:20px;">No telemetry records yet.</div>`;
      return;
    }

    const pal = themePalette();
    const w = Math.max(460, container.clientWidth || 620);
    const h = container.clientHeight || 260;
    const pad = { top: 20, right: 20, bottom: 32, left: 48 };
    const plotW = w - pad.left - pad.right;
    const plotH = h - pad.top - pad.bottom;

    const vals = records.flatMap((r) => [r.amb_temp_c, r.ir_obj_temp_c]);
    if (podCfg) {
      vals.push(podCfg.temp_min_c, podCfg.temp_max_c);
    }
    let minY = Math.min(...vals) - 2.0;
    let maxY = Math.max(...vals) + 2.0;
    if (maxY - minY < 4) {
      minY -= 2;
      maxY += 2;
    }

    const xAt = (i) => pad.left + (records.length === 1 ? plotW / 2 : (i / (records.length - 1)) * plotW);
    const yAt = (v) => pad.top + ((maxY - v) / (maxY - minY)) * plotH;

    const svg = createSvgEl("svg", { viewBox: `0 0 ${w} ${h}`, width: "100%", height: "100%" });

    // Grid & Y labels
    for (let i = 0; i <= 4; i++) {
      const yVal = minY + ((maxY - minY) * i) / 4;
      const y = yAt(yVal);
      svg.appendChild(createSvgEl("line", {
        x1: pad.left, y1: y, x2: w - pad.right, y2: y,
        stroke: pal.grid, "stroke-width": 1,
      }));
      const lbl = createSvgEl("text", {
        x: pad.left - 8, y: y + 4, fill: pal.axis, "font-size": 10.5, "text-anchor": "end",
      });
      lbl.textContent = `${yVal.toFixed(1)}°`;
      svg.appendChild(lbl);
    }

    // Compliant Envelope Band
    if (podCfg) {
      const yTop = yAt(podCfg.temp_max_c);
      const yBot = yAt(podCfg.temp_min_c);
      svg.appendChild(createSvgEl("rect", {
        x: pad.left, y: yTop, width: plotW, height: Math.max(1, yBot - yTop),
        fill: "rgba(22, 163, 74, 0.11)",
      }));
      for (const bound of [yTop, yBot]) {
        svg.appendChild(createSvgEl("line", {
          x1: pad.left, y1: bound, x2: w - pad.right, y2: bound,
          stroke: "rgba(22, 163, 74, 0.55)", "stroke-dasharray": "4 4", "stroke-width": 1,
        }));
      }
    }

    const ambPts = records.map((r, i) => ({ x: xAt(i), y: yAt(r.amb_temp_c), r }));
    const irPts = records.map((r, i) => ({ x: xAt(i), y: yAt(r.ir_obj_temp_c), r }));

    svg.appendChild(createSvgEl("path", {
      d: buildPolyPath(ambPts), fill: "none", stroke: pal.air, "stroke-width": 2.4,
    }));
    svg.appendChild(createSvgEl("path", {
      d: buildPolyPath(irPts), fill: "none", stroke: pal.warn, "stroke-width": 2.0, "stroke-dasharray": "5 3",
    }));

    // Highlight anomaly points
    ambPts.forEach((p) => {
      const bad = !p.r.sig_verified || !p.r.chain_ok || (p.r.tamper_names && p.r.tamper_names.length > 0);
      if (bad) {
        svg.appendChild(createSvgEl("circle", {
          cx: p.x, cy: p.y, r: 4.5, fill: pal.danger, stroke: "#fff", "stroke-width": 1.2,
        }));
      }
    });

    // Legend & X ticks
    const legend = createSvgEl("text", { x: pad.left + 6, y: 13, fill: pal.axis, "font-size": 11 });
    legend.innerHTML = `<tspan fill="${pal.air}">&#9644; SHT31 Ambient</tspan>  <tspan fill="${pal.warn}">--- MLX90614 IR Surface</tspan>  <tspan fill="${pal.ok}">&#9632; Allowed Band</tspan>`;
    svg.appendChild(legend);

    const step = Math.max(1, Math.floor(records.length / 4));
    for (let i = 0; i < records.length; i += step) {
      const lbl = createSvgEl("text", {
        x: xAt(i), y: h - 9, fill: pal.axis, "font-size": 10, "text-anchor": "middle",
      });
      lbl.textContent = `#${records[i].seq}`;
      svg.appendChild(lbl);
    }

    container.appendChild(svg);
    attachHover(container, svg, pad, w, h, records, (r) => {
      const delta = Math.abs(r.amb_temp_c - r.ir_obj_temp_c).toFixed(2);
      return `
        <div><strong>Seq #${r.seq}</strong> (${fmtTime(r.timestamp_s)})</div>
        <div>SHT31 Air: <strong>${r.amb_temp_c.toFixed(2)} °C</strong></div>
        <div>MLX90614 IR: <strong>${r.ir_obj_temp_c.toFixed(2)} °C</strong> (&Delta; ${delta} °C)</div>
        <div>Mode: ${r.mode} | ${r.transport}</div>
      `;
    });
  }

  function renderVocRhChart(container, records, podCfg) {
    if (!container) return;
    container.innerHTML = "";
    if (!records.length) return;

    const pal = themePalette();
    const w = Math.max(440, container.clientWidth || 520);
    const h = container.clientHeight || 260;
    const pad = { top: 22, right: 42, bottom: 32, left: 46 };
    const plotW = w - pad.left - pad.right;
    const plotH = h - pad.top - pad.bottom;

    const xAt = (i) => pad.left + (records.length === 1 ? plotW / 2 : (i / (records.length - 1)) * plotW);
    const maxVoc = Math.max(300, ...records.map((r) => r.voc_index), podCfg ? podCfg.voc_max_index + 30 : 220);
    const yVoc = (v) => pad.top + ((maxVoc - v) / maxVoc) * plotH;
    const yRh = (v) => pad.top + ((100 - v) / 100) * plotH;

    const svg = createSvgEl("svg", { viewBox: `0 0 ${w} ${h}`, width: "100%", height: "100%" });

    for (let i = 0; i <= 4; i++) {
      const y = pad.top + (plotH * i) / 4;
      svg.appendChild(createSvgEl("line", {
        x1: pad.left, y1: y, x2: w - pad.right, y2: y,
        stroke: pal.grid, "stroke-width": 1,
      }));
      const vLbl = createSvgEl("text", { x: pad.left - 6, y: y + 4, fill: pal.voc, "font-size": 10, "text-anchor": "end" });
      vLbl.textContent = Math.round(maxVoc * (1 - i / 4));
      svg.appendChild(vLbl);

      const rLbl = createSvgEl("text", { x: w - pad.right + 6, y: y + 4, fill: pal.ok, "font-size": 10 });
      rLbl.textContent = `${Math.round(100 * (1 - i / 4))}%`;
      svg.appendChild(rLbl);
    }

    if (podCfg) {
      const yLim = yVoc(podCfg.voc_max_index);
      svg.appendChild(createSvgEl("line", {
        x1: pad.left, y1: yLim, x2: w - pad.right, y2: yLim,
        stroke: "rgba(220, 38, 38, 0.65)", "stroke-dasharray": "4 4", "stroke-width": 1.2,
      }));
    }

    const vocPts = records.map((r, i) => ({ x: xAt(i), y: yVoc(r.voc_index) }));
    const rhPts = records.map((r, i) => ({ x: xAt(i), y: yRh(r.amb_rh_pct) }));

    svg.appendChild(createSvgEl("path", { d: buildPolyPath(vocPts), fill: "none", stroke: pal.voc, "stroke-width": 2.4 }));
    svg.appendChild(createSvgEl("path", { d: buildPolyPath(rhPts), fill: "none", stroke: pal.ok, "stroke-width": 1.8, "stroke-dasharray": "4 3" }));

    const legend = createSvgEl("text", { x: pad.left + 6, y: 14, fill: pal.axis, "font-size": 11 });
    legend.innerHTML = `<tspan fill="${pal.voc}">&#9644; SGP40 VOC Index (1–500)</tspan>  <tspan fill="${pal.ok}">--- SHT31 %RH</tspan>`;
    svg.appendChild(legend);

    container.appendChild(svg);
    attachHover(container, svg, pad, w, h, records, (r) => `
      <div><strong>Seq #${r.seq}</strong> (${fmtTime(r.timestamp_s)})</div>
      <div>SGP40 VOC Index: <strong>${r.voc_index}</strong> (SRAW ${r.voc_raw_sraw})</div>
      <div>Humidity: <strong>${r.amb_rh_pct.toFixed(1)}%</strong></div>
    `);
  }

  function renderShockPowerChart(container, records) {
    if (!container) return;
    container.innerHTML = "";
    if (!records.length) return;

    const pal = themePalette();
    const w = Math.max(440, container.clientWidth || 520);
    const h = container.clientHeight || 260;
    const pad = { top: 22, right: 48, bottom: 32, left: 50 };
    const plotW = w - pad.left - pad.right;
    const plotH = h - pad.top - pad.bottom;

    const xAt = (i) => pad.left + (records.length === 1 ? plotW / 2 : (i / (records.length - 1)) * plotW);
    const maxMg = Math.max(3000, ...records.map((r) => r.peak_accel_mg));
    const yMg = (v) => pad.top + ((maxMg - v) / maxMg) * plotH;
    const yMv = (v) => pad.top + ((5500 - v) / 3000) * plotH; // 2500..5500 mV

    const svg = createSvgEl("svg", { viewBox: `0 0 ${w} ${h}`, width: "100%", height: "100%" });

    for (let i = 0; i <= 4; i++) {
      const y = pad.top + (plotH * i) / 4;
      svg.appendChild(createSvgEl("line", {
        x1: pad.left, y1: y, x2: w - pad.right, y2: y,
        stroke: pal.grid, "stroke-width": 1,
      }));
      const l1 = createSvgEl("text", { x: pad.left - 6, y: y + 4, fill: pal.danger, "font-size": 10, "text-anchor": "end" });
      l1.textContent = `${(maxMg * (1 - i / 4) / 1000).toFixed(1)}g`;
      svg.appendChild(l1);

      const l2 = createSvgEl("text", { x: w - pad.right + 6, y: y + 4, fill: pal.air, "font-size": 10 });
      l2.textContent = `${(5.5 - (3.0 * i) / 4).toFixed(1)}V`;
      svg.appendChild(l2);
    }

    const shockPts = records.map((r, i) => ({ x: xAt(i), y: yMg(r.peak_accel_mg) }));
    const dockPts = records.map((r, i) => ({ x: xAt(i), y: yMv(r.vdock_mv) }));
    const batPts = records.map((r, i) => ({ x: xAt(i), y: yMv(r.vbat_mv) }));

    svg.appendChild(createSvgEl("path", { d: buildPolyPath(dockPts), fill: "none", stroke: pal.ok, "stroke-width": 2 }));
    svg.appendChild(createSvgEl("path", { d: buildPolyPath(batPts), fill: "none", stroke: pal.air, "stroke-width": 1.8, "stroke-dasharray": "4 3" }));
    svg.appendChild(createSvgEl("path", { d: buildPolyPath(shockPts), fill: "none", stroke: pal.danger, "stroke-width": 2.2 }));

    const legend = createSvgEl("text", { x: pad.left + 6, y: 14, fill: pal.axis, "font-size": 11 });
    legend.innerHTML = `<tspan fill="${pal.danger}">&#9644; ADXL345 Peak g</tspan>  <tspan fill="${pal.ok}">&#9644; Pogo Rail (V)</tspan>  <tspan fill="${pal.air}">--- ER14505 (V)</tspan>`;
    svg.appendChild(legend);

    container.appendChild(svg);
    attachHover(container, svg, pad, w, h, records, (r) => `
      <div><strong>Seq #${r.seq}</strong> (${fmtTime(r.timestamp_s)})</div>
      <div>ADXL345 Peak: <strong>${r.peak_accel_mg} mg</strong> (Tilt ${r.tilt_deg.toFixed(1)}°)</div>
      <div>Dock Rail: <strong>${r.vdock_mv} mV</strong> | ER14505: <strong>${r.vbat_mv} mV</strong></div>
    `);
  }

  return {
    renderTempChart,
    renderVocRhChart,
    renderShockPowerChart,
  };
})();
