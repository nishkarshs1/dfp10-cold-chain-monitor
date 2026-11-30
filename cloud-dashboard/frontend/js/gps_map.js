/**
 * DFP-10 Interactive GPS Cold-Chain Corridor Map (Self-contained SVG, offline safe)
 */
window.DFP10Map = (() => {
  let zoomLevel = 1.0;

  function setZoom(next) {
    zoomLevel = Math.max(0.8, Math.min(3.5, next));
  }

  function getZoom() {
    return zoomLevel;
  }

  function createSvgEl(tag, attrs = {}) {
    const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [k, v] of Object.entries(attrs)) {
      el.setAttribute(k, String(v));
    }
    return el;
  }

  function renderMap(container, records, waypoints, onPointSelect) {
    if (!container) return;
    container.innerHTML = "";

    const w = Math.max(520, container.clientWidth || 720);
    const h = container.clientHeight || 410;
    const allPts = [
      ...(waypoints || []).map((p) => ({ lat: p.lat, lon: p.lon })),
      ...(records || []).map((r) => ({ lat: r.gps_lat, lon: r.gps_lon })),
    ];

    if (!allPts.length) {
      container.innerHTML = `<div class="muted" style="padding:20px;">No GPS coordinates available.</div>`;
      return;
    }

    const lats = allPts.map((p) => p.lat);
    const lons = allPts.map((p) => p.lon);
    const minLat = Math.min(...lats);
    const maxLat = Math.max(...lats);
    const minLon = Math.min(...lons);
    const maxLon = Math.max(...lons);

    const cLat = (minLat + maxLat) / 2;
    const cLon = (minLon + maxLon) / 2;
    const spanLat = Math.max(0.35, (maxLat - minLat) * 1.28) / zoomLevel;
    const spanLon = Math.max(0.55, (maxLon - minLon) * 1.25) / zoomLevel;

    const proj = (lat, lon) => {
      const x = ((lon - (cLon - spanLon / 2)) / spanLon) * (w - 80) + 40;
      const y = (((cLat + spanLat / 2) - lat) / spanLat) * (h - 64) + 32;
      return { x, y };
    };

    const svg = createSvgEl("svg", { viewBox: `0 0 ${w} ${h}`, width: "100%", height: "100%" });

    const isDark = document.documentElement.getAttribute("data-theme") === "dark";
    const gridCol = isDark ? "rgba(148,163,184,0.12)" : "rgba(100,116,139,0.16)";
    const labelCol = isDark ? "#94a3b8" : "#475569";
    const tagCol = isDark ? "#e2e8f0" : "#0f172a";
    const trackCol = isDark ? "#38bdf8" : "#0284c7";

    // Subtle radar / coordinate grid
    for (let i = 1; i <= 5; i++) {
      const gx = (w * i) / 6;
      const gy = (h * i) / 6;
      svg.appendChild(createSvgEl("line", { x1: gx, y1: 0, x2: gx, y2: h, stroke: gridCol }));
      svg.appendChild(createSvgEl("line", { x1: 0, y1: gy, x2: w, y2: gy, stroke: gridCol }));
    }

    // Highway corridor base spline
    if (waypoints && waypoints.length > 1) {
      const d = waypoints
        .map((wp, idx) => {
          const pt = proj(wp.lat, wp.lon);
          return `${idx === 0 ? "M" : "L"}${pt.x.toFixed(1)},${pt.y.toFixed(1)}`;
        })
        .join(" ");
      svg.appendChild(createSvgEl("path", {
        d, fill: "none", stroke: "rgba(148, 163, 184, 0.45)", "stroke-width": 4, "stroke-dasharray": "7 5",
      }));

      waypoints.forEach((wp, idx) => {
        const pt = proj(wp.lat, wp.lon);
        const major = idx === 0 || idx === 5 || idx === waypoints.length - 1;
        svg.appendChild(createSvgEl("circle", {
          cx: pt.x, cy: pt.y, r: major ? 5 : 3.2,
          fill: major ? "#64748b" : "#94a3b8", stroke: isDark ? "#0f172a" : "#ffffff", "stroke-width": 1.2,
        }));
        if (major) {
          const t = createSvgEl("text", {
            x: pt.x + 8, y: pt.y - 6, fill: labelCol, "font-size": 10.5, "font-weight": 600,
          });
          t.textContent = wp.label.split(" (")[0];
          svg.appendChild(t);
        }
      });
    }

    // Actual Pod GPS telemetry bread-crumb track
    if (records && records.length > 0) {
      const trackD = records
        .map((r, idx) => {
          const pt = proj(r.gps_lat, r.gps_lon);
          return `${idx === 0 ? "M" : "L"}${pt.x.toFixed(1)},${pt.y.toFixed(1)}`;
        })
        .join(" ");
      svg.appendChild(createSvgEl("path", {
        d: trackD, fill: "none", stroke: trackCol, "stroke-width": 2.6,
      }));

      records.forEach((r, idx) => {
        const pt = proj(r.gps_lat, r.gps_lon);
        const isLast = idx === records.length - 1;
        const hasCrit = !r.sig_verified || !r.chain_ok || r.cradle_wall_open ||
          (r.tamper_names || []).some((n) => ["TEMP_HIGH", "TEMP_LOW", "THERMOS_ANOMALY", "CRADLE_WALL_PRY"].includes(n));
        const hasWarn = !r.docked || (r.tamper_names || []).length > 0;
        const color = hasCrit ? "#dc2626" : (hasWarn ? "#d97706" : "#16a34a");

        if (isLast) {
          svg.appendChild(createSvgEl("circle", {
            cx: pt.x, cy: pt.y, r: 14, fill: color, opacity: 0.22,
          }));
        }

        const dot = createSvgEl("circle", {
          cx: pt.x, cy: pt.y, r: isLast ? 6.5 : 4,
          fill: color, stroke: "#ffffff", "stroke-width": isLast ? 2 : 1,
          cursor: "pointer",
        });
        dot.addEventListener("click", () => onPointSelect && onPointSelect(r));
        svg.appendChild(dot);

        if (isLast) {
          const tag = createSvgEl("text", {
            x: pt.x + 11, y: pt.y + 4, fill: tagCol, "font-size": 11.5, "font-weight": 700,
          });
          tag.textContent = `${r.pod_id} • ${r.amb_temp_c.toFixed(1)}°C`;
          svg.appendChild(tag);
        }
      });
    }

    // Legend box
    const leg = createSvgEl("text", { x: 14, y: h - 12, fill: labelCol, "font-size": 11 });
    leg.innerHTML = `<tspan fill="#16a34a">&#9679; Compliant</tspan>   <tspan fill="#d97706">&#9679; Undocked / Warning</tspan>   <tspan fill="#dc2626">&#9679; Excursion / Tamper</tspan>   <tspan fill="${trackCol}">Zoom ${zoomLevel.toFixed(1)}x</tspan>`;
    svg.appendChild(leg);

    container.appendChild(svg);
  }

  return { renderMap, setZoom, getZoom };
})();
