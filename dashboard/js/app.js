/**
 * app.js — Controlador principal del Dashboard de Monitoreo
 */

// ── Configuración ──────────────────────────────────────────────────────────
const CONFIG = {
  // URL del backend — cambiar a la IP/dominio real del servidor backend
  backendUrl: localStorage.getItem("backendUrl") || "http://localhost:3000",
  // Token de autenticación para endpoints protegidos (PUT thresholds)
  authToken: localStorage.getItem("authToken") || "",
  // Intervalo de polling en milisegundos (ahora es solo un respaldo)
  pollInterval: 60_000,
};

// ── Estado de la aplicación ───────────────────────────────────────────────
const STATE = {
  branches: [],
  alerts: [],
  thresholds: [],
  history: {},           // { branchId: { cpu: [], ram: [], disk: [], latency: [] } }
  sparklineData: {},     // { branchId: { cpu: [], ram: [], disk: [], latency: [] } }
  filter: "",
  sortBy: "name",
  selectedBranch: null,
  pollingTimer: null,
  lastUpdate: null,
  isLoading: true,
};

// ── Utilidades ─────────────────────────────────────────────────────────────

const $ = id => document.getElementById(id);

function parseDate(iso) {
  if (!iso) return null;
  let clean = iso.toString().trim().replace(" ", "T");
  // Si no tiene zona horaria ni 'T', asumimos UTC y añadimos Z
  if (!clean.includes("Z") && !clean.includes("+") && !clean.includes("T")) {
    clean += "Z";
  }
  const d = new Date(clean);
  return isNaN(d.getTime()) ? null : d;
}

function statusClass(branch) {
  if (!isStale(branch)) {
    const cpu  = branch.cpu_percent  || 0;
    const ram  = branch.ram_percent  || 0;
    const disk = branch.disk_percent || 0;
    if (cpu >= 95 || ram >= 93 || disk >= 93) return "critical";
    if (cpu >= 80 || ram >= 80 || disk >= 80) return "warning";
    return "ok";
  }
  return "offline";
}

function isStale(branch) {
  const rawIso = branch.last_metric_time || branch.timestamp || branch.last_seen;
  const date = parseDate(rawIso);
  if (!date) return true;

  const diffMs = Date.now() - date.getTime();
  if (diffMs < 0) return false;
  return diffMs > 45 * 1000;
}

function statusLabel(cls) {
  return { ok: "En línea", warning: "Advertencia", critical: "Crítico", offline: "Sin conexión" }[cls];
}

function fmtPercent(v) {
  return v != null ? `${v.toFixed(1)}%` : "—";
}

function fmtLatency(v) {
  return v != null ? `${v.toFixed(0)} ms` : "—";
}

function fmtUptime(secs) {
  if (!secs) return "—";
  const d = Math.floor(secs / 86400);
  const h = Math.floor((secs % 86400) / 3600);
  const m = Math.floor((secs % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

function fmtTime(iso) {
  const date = parseDate(iso);
  if (!date) return "—";
  return date.toLocaleString("es", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function getThresholdForMetric(metric) {
  return STATE.thresholds.find(t => t.branch_id === "GLOBAL" && t.metric === metric) || {};
}

function colorForValue(value, metric) {
  const t = getThresholdForMetric(metric);
  if (!t.warning_value) return "var(--ok)";
  if (value >= t.critical_value) return "var(--critical)";
  if (value >= t.warning_value) return "var(--warning)";
  return "var(--ok)";
}

function pushSparkline(branchId, data) {
  if (!STATE.sparklineData[branchId]) {
    STATE.sparklineData[branchId] = { cpu: [], ram: [], disk: [], latency: [] };
  }
  const s = STATE.sparklineData[branchId];
  const push = (arr, val) => {
    arr.push(val || 0);
    if (arr.length > 20) arr.shift();
  };
  push(s.cpu,     data.cpu_percent);
  push(s.ram,     data.ram_percent);
  push(s.disk,    data.disk_percent);
  push(s.latency, data.latency_ms);
}

// ── WebSockets (Socket.io) ────────────────────────────────────────────────
let socket;

function initWebSockets() {
  if (typeof io === 'undefined') {
    console.error("Socket.io client not loaded");
    return;
  }

  socket = io(CONFIG.backendUrl);

  socket.on("connect", () => {
    console.log("[WS] Conectado al backend en tiempo real");
    showConnectionStatus(true);
  });

  socket.on("disconnect", () => {
    console.warn("[WS] Desconectado del backend");
    showConnectionStatus(false);
  });

  // Recibir métricas nuevas de cualquier agente
  socket.on("metrics_update", (data) => {
    // console.log(`[WS] Actualización: ${data.branch_id}`);
    const isNew = !STATE.branches.find(b => b.id === data.branch_id);
    updateBranchInState(data);
    
    if (isNew || STATE.filter) {
      // Si es nueva o hay filtros/búsqueda activa, redibujamos todo para mantener orden
      renderDashboardWithStats();
    } else {
      // SI YA EXISTE, SOLO ACTUALIZAMOS SU TARJETA (MUCHO MÁS RÁPIDO)
      updateBranchCardUI(data.branch_id);
      updateStatBarOnly();
    }
  });

  // Recibir cambio proactivo de estado (ej: offline detectado por el server)
  socket.on("branch_status_change", (data) => {
    console.log(`[WS] Cambio de estado: ${data.branch_id} -> ${data.status}`);
    const branch = STATE.branches.find(b => b.id === data.branch_id);
    if (branch) {
      branch.online = (data.status === "online" ? 1 : 0);
      branch.last_metric_time = data.last_seen;
      renderDashboardWithStats();
    }
  });
}

function updateBranchInState(newData) {
  let branch = STATE.branches.find(b => b.id === newData.branch_id);
  if (!branch) {
    branch = { ...newData, last_metric_time: newData.timestamp };
    STATE.branches.push(branch);
  } else {
    Object.assign(branch, newData);
    // Sincronizar el campo que usa la UI
    if (newData.timestamp) branch.last_metric_time = newData.timestamp;
  }
  pushSparkline(branch.id, branch);
  STATE.lastUpdate = new Date();
}

async function renderDashboardWithStats() {
  if (STATE.isRendering) return;
  STATE.isRendering = true;
  try {
    const stats = await apiFetch("/api/stats");
    renderDashboard(stats);
    updateLastUpdateTime();
  } catch (e) {
    // fallback stats
  } finally {
    STATE.isRendering = false;
  }
}

async function updateStatBarOnly() {
  try {
    const stats = await apiFetch("/api/stats");
    renderStatBar(stats);
  } catch (e) {}
}

function updateBranchCardUI(branchId) {
  const b = STATE.branches.find(x => x.id === branchId);
  const card = $(`card-${branchId}`);
  if (!card) return;

  // En lugar de re-renderizar todo el grid, solo cambiamos el contenido de esta tarjeta
  const cls = statusClass(b);
  card.className = `branch-card status-${cls}`;
  
  // ACTUALIZAR EL TEXTO DEL BADGE Y EL PUNTO
  const badge = card.querySelector(".status-badge");
  if (badge) {
    badge.className = `status-badge ${cls}`;
    badge.textContent = statusLabel(cls);
  }
  
  const dot = card.querySelector(".status-dot");
  if (dot) {
    dot.className = `status-dot ${cls}`;
  }
  const metricValues = card.querySelectorAll(".metric-value");
  const fills = card.querySelectorAll(".metric-fill");
  
  if (metricValues.length >= 4) {
    const cpu = b.cpu_percent || 0;
    const ram = b.ram_percent || 0;
    const disk = b.disk_percent || 0;
    
    metricValues[0].textContent = fmtPercent(cpu);
    metricValues[0].style.color = colorForValue(cpu, 'cpu_percent');
    fills[0].style.width = `${cpu}%`;
    fills[0].style.background = colorForValue(cpu, 'cpu_percent');

    metricValues[1].textContent = fmtPercent(ram);
    metricValues[1].style.color = colorForValue(ram, 'ram_percent');
    fills[1].style.width = `${ram}%`;
    fills[1].style.background = colorForValue(ram, 'ram_percent');

    metricValues[2].textContent = fmtPercent(disk);
    metricValues[2].style.color = colorForValue(disk, 'disk_percent');
    fills[2].style.width = `${disk}%`;
    fills[2].style.background = colorForValue(disk, 'disk_percent');

    metricValues[3].textContent = fmtLatency(b.latency_ms);
    metricValues[3].style.color = b.latency_ms != null ? colorForValue(b.latency_ms, 'latency_ms') : 'var(--text-muted)';
  }

  const lastSeen = card.querySelector(".last-seen");
  if (lastSeen) {
    lastSeen.textContent = `Últ. actualización: ${fmtTime(b.last_metric_time || b.timestamp)}`;
  }

  // Actualizar sparkline de forma aislada
  const s = STATE.sparklineData[b.id] || {};
  if (s.cpu?.length > 1) {
    MonitorCharts.renderSparkline(`spark-${b.id}`, s.cpu, "cpu");
  }
}


// ── API ────────────────────────────────────────────────────────────────────

async function apiFetch(path, opts = {}) {
  const url = `${CONFIG.backendUrl}${path}`;
  const resp = await fetch(url, {
    ...opts,
    headers: {
      "Content-Type": "application/json",
      ...(opts.auth ? { Authorization: `Bearer ${CONFIG.authToken}` } : {}),
      ...(opts.headers || {}),
    },
  });
  if (!resp.ok) throw new Error(`HTTP ${resp.status} — ${path}`);
  return resp.json();
}

async function fetchAll() {
  try {
    const [branchesData, alertsData, thresholdsData, statsData] = await Promise.all([
      apiFetch("/api/branches"),
      apiFetch("/api/alerts?limit=50"),
      apiFetch("/api/thresholds"),
      apiFetch("/api/stats"),
    ]);

    STATE.branches   = branchesData.branches || [];
    STATE.alerts     = alertsData.alerts || [];
    STATE.thresholds = thresholdsData.thresholds || [];
    STATE.lastUpdate = new Date();
    STATE.isLoading  = false;

    STATE.branches.forEach(b => pushSparkline(b.id, b));

    renderDashboard(statsData);
    updateLastUpdateTime();
    showConnectionStatus(true);
  } catch (err) {
    console.error("Error al obtener datos:", err);
    showConnectionStatus(false);
    if (STATE.isLoading) {
      STATE.isLoading = false;
      renderDashboard({ total: 0, online: 0, warnings: 0, critical: 0, offline: 0 });
    }
  }
}

async function fetchBranchHistory(branchId, metric, hours = 24) {
  try {
    return await apiFetch(`/api/branches/${branchId}/history?metric=${metric}&hours=${hours}`);
  } catch {
    return { history: [] };
  }
}

async function saveThresholds(thresholds) {
  await apiFetch("/api/thresholds", {
    method: "PUT",
    auth: true,
    body: JSON.stringify({ thresholds }),
  });
}

// ── Render principal ───────────────────────────────────────────────────────

function renderDashboard(stats) {
  renderStatBar(stats);
  renderBranchGrid();
  renderAlertList();
  renderSidebarList();
}

function renderStatBar(stats) {
  $("stat-total").textContent    = stats.total    || STATE.branches.length;
  $("stat-online").textContent   = stats.online   || 0;
  $("stat-warning").textContent  = stats.warnings || 0;
  $("stat-critical").textContent = stats.critical || 0;
  $("stat-offline").textContent  = stats.offline  || 0;
}

function getFilteredBranches() {
  let list = [...STATE.branches];
  if (STATE.filter) {
    const q = STATE.filter.toLowerCase();
    list = list.filter(b =>
      b.name?.toLowerCase().includes(q) ||
      b.id?.toLowerCase().includes(q) ||
      b.location?.toLowerCase().includes(q)
    );
  }
  list.sort((a, b) => {
    if (STATE.sortBy === "status") {
      const order = { critical: 0, offline: 1, warning: 2, ok: 3 };
      return (order[statusClass(a)] || 4) - (order[statusClass(b)] || 4);
    }
    return (a.name || "").localeCompare(b.name || "");
  });
  return list;
}

function renderBranchGrid() {
  const grid = $("branch-grid");
  const branches = getFilteredBranches();

  if (branches.length === 0) {
    grid.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">📡</div>
        <p>${STATE.filter ? "Sin resultados para tu búsqueda" : "Esperando datos de los agentes..."}</p>
      </div>`;
    return;
  }

  grid.innerHTML = branches.map(b => branchCardHTML(b)).join("");

  // Renderizar sparklines
  branches.forEach(b => {
    const s = STATE.sparklineData[b.id] || {};
    if (s.cpu?.length > 1) MonitorCharts.renderSparkline(`spark-${b.id}`, s.cpu, "cpu");
  });
}

function branchCardHTML(b) {
  const cls = statusClass(b);
  const cpu  = b.cpu_percent  || 0;
  const ram  = b.ram_percent  || 0;
  const disk = b.disk_percent || 0;
  const lat  = b.latency_ms;

  const billingIcon = b.billing_running === 1 ? "✓" : b.billing_running === 0 ? "✗" : "—";
  const billingCls  = b.billing_running === 1 ? "ok" : b.billing_running === 0 ? "critical" : "neutral";
  const backupIcon  = b.backup_fresh === 1 ? "✓" : b.backup_fresh === 0 ? "✗" : "—";
  const backupCls   = b.backup_fresh === 1 ? "ok" : b.backup_fresh === 0 ? "warning" : "neutral";

  return `
  <div class="branch-card status-${cls}" id="card-${b.id}" onclick="openBranchModal('${b.id}')">
    <div class="card-header">
      <div class="card-title-group">
        <div class="status-dot ${cls}"></div>
        <div>
          <h3 class="card-title">${b.name}</h3>
          <span class="card-sub">${b.location || b.id}</span>
        </div>
      </div>
      <span class="status-badge ${cls}">${statusLabel(cls)}</span>
    </div>

    <div class="metrics-row">
      <div class="metric-item">
        <div class="metric-label">CPU</div>
        <div class="metric-value" style="color:${colorForValue(cpu,'cpu_percent')}">${fmtPercent(b.cpu_percent)}</div>
        <div class="metric-bar"><div class="metric-fill" style="width:${cpu}%;background:${colorForValue(cpu,'cpu_percent')}"></div></div>
      </div>
      <div class="metric-item">
        <div class="metric-label">RAM</div>
        <div class="metric-value" style="color:${colorForValue(ram,'ram_percent')}">${fmtPercent(b.ram_percent)}</div>
        <div class="metric-bar"><div class="metric-fill" style="width:${ram}%;background:${colorForValue(ram,'ram_percent')}"></div></div>
      </div>
      <div class="metric-item">
        <div class="metric-label">DISCO</div>
        <div class="metric-value" style="color:${colorForValue(disk,'disk_percent')}">${fmtPercent(b.disk_percent)}</div>
        <div class="metric-bar"><div class="metric-fill" style="width:${disk}%;background:${colorForValue(disk,'disk_percent')}"></div></div>
      </div>
      <div class="metric-item">
        <div class="metric-label">LATENCIA</div>
        <div class="metric-value" style="color:${lat != null ? colorForValue(lat,'latency_ms') : 'var(--text-muted)'}">${fmtLatency(lat)}</div>
      </div>
    </div>

    <div class="card-spark-row">
      <div class="spark-container">
        <canvas id="spark-${b.id}" height="36"></canvas>
      </div>
      <div class="card-app-status">
        <span class="app-badge ${billingCls}" title="Sistema de Facturación">💳 ${billingIcon}</span>
        <span class="app-badge ${backupCls}" title="Backup DB">💾 ${backupIcon}</span>
        <span class="uptime-badge">⏱ ${fmtUptime(b.uptime_seconds)}</span>
      </div>
    </div>

    <div class="card-footer">
      <span class="last-seen">Últ. actualización: ${fmtTime(b.last_metric_time || b.timestamp || b.last_seen)}</span>
      <span class="detail-link">Ver detalle →</span>
    </div>
  </div>`;
}

function renderSidebarList() {
  const list = $("sidebar-branch-list");
  const branches = getFilteredBranches();

  list.innerHTML = branches.map(b => {
    const cls = statusClass(b);
    return `
    <div class="sidebar-item ${STATE.selectedBranch === b.id ? "active" : ""}" onclick="openBranchModal('${b.id}')">
      <div class="status-dot ${cls} sm"></div>
      <div class="sidebar-item-info">
        <span class="sidebar-item-name">${b.name}</span>
        <span class="sidebar-item-sub">${b.location || b.id}</span>
      </div>
      <span class="sidebar-status ${cls}">${b.cpu_percent != null ? fmtPercent(b.cpu_percent) : "—"}</span>
    </div>`;
  }).join("");
}

function renderAlertList() {
  const list = $("alert-list");
  if (!STATE.alerts.length) {
    list.innerHTML = `<div class="alert-empty">Sin alertas recientes ✓</div>`;
    return;
  }

  list.innerHTML = STATE.alerts.slice(0, 20).map(a => `
    <div class="alert-item ${a.severity.toLowerCase()}">
      <div class="alert-dot ${a.severity.toLowerCase()}"></div>
      <div class="alert-body">
        <span class="alert-branch">${a.branch_name}</span>
        <span class="alert-metric">${a.metric}</span>
        <span class="alert-time">${fmtTime(a.sent_at)}</span>
      </div>
      <span class="alert-severity ${a.severity.toLowerCase()}">${a.severity}</span>
    </div>`).join("");
}

// ── Modal de detalle de sucursal ───────────────────────────────────────────

async function openBranchModal(branchId) {
  const branch = STATE.branches.find(b => b.id === branchId);
  if (!branch) return;

  STATE.selectedBranch = branchId;
  renderSidebarList();

  const modal = $("detail-modal");
  modal.classList.add("open");
  document.body.style.overflow = "hidden";

  // Rellena contenido básico
  $("modal-branch-name").textContent   = branch.name;
  $("modal-branch-id").textContent     = branch.id;
  $("modal-branch-location").textContent = branch.location || "—";
  $("modal-branch-hostname").textContent = branch.hostname || "—";
  $("modal-branch-status").className   = `status-badge ${statusClass(branch)}`;
  $("modal-branch-status").textContent = statusLabel(statusClass(branch));

  $("modal-cpu").textContent     = fmtPercent(branch.cpu_percent);
  $("modal-ram").textContent     = fmtPercent(branch.ram_percent);
  $("modal-disk").textContent    = fmtPercent(branch.disk_percent);
  $("modal-latency").textContent = fmtLatency(branch.latency_ms);
  $("modal-uptime").textContent  = fmtUptime(branch.uptime_seconds);

  $("modal-billing").textContent = branch.billing_running === 1 ? "✓ Corriendo"
    : branch.billing_running === 0 ? "✗ Detenido" : "—";
  $("modal-billing").className = branch.billing_running === 1 ? "modal-app-ok"
    : branch.billing_running === 0 ? "modal-app-critical" : "";

  $("modal-backup").textContent = branch.backup_fresh === 1
    ? `✓ Reciente` : branch.backup_fresh === 0
    ? `✗ Vencido (${branch.backup_age_hours?.toFixed(1)}h)` : "—";

  // Cargar historial
  $("modal-chart-loader").style.display = "flex";
  $("detail-chart-canvas").style.visibility = "hidden";

  const metric    = $("modal-metric-select").value || "cpu_percent";
  const hours     = parseInt($("modal-hours-select").value || "24");
  const { history } = await fetchBranchHistory(branchId, metric, hours);

  $("modal-chart-loader").style.display = "none";
  $("detail-chart-canvas").style.visibility = "visible";

  const metricInfo = {
    cpu_percent:  { key: "cpu",     label: "Uso de CPU",    unit: "%" },
    ram_percent:  { key: "ram",     label: "Uso de RAM",    unit: "%" },
    disk_percent: { key: "disk",    label: "Uso de Disco",  unit: "%" },
    latency_ms:   { key: "latency", label: "Latencia",      unit: "ms" },
  };
  const info = metricInfo[metric] || metricInfo.cpu_percent;

  MonitorCharts.renderHistoryChart("detail-chart-canvas", history, info.key, info.label, info.unit);
}

function closeBranchModal() {
  $("detail-modal").classList.remove("open");
  document.body.style.overflow = "";
  STATE.selectedBranch = null;
  renderSidebarList();
}

async function reloadModalChart() {
  if (!STATE.selectedBranch) return;
  
  const branchId = STATE.selectedBranch;
  const metric   = $("modal-metric-select").value || "cpu_percent";
  const hours    = parseInt($("modal-hours-select").value || "24");

  console.log(`[UI] Recargando gráfica: ${branchId} | ${metric} | ${hours}h`);
  
  $("modal-chart-loader").style.display = "flex";
  $("detail-chart-canvas").style.visibility = "hidden";

  const { history } = await fetchBranchHistory(branchId, metric, hours);

  $("modal-chart-loader").style.display = "none";
  $("detail-chart-canvas").style.visibility = "visible";

  const metricInfo = {
    cpu_percent:  { key: "cpu",     label: "Uso de CPU",    unit: "%" },
    ram_percent:  { key: "ram",     label: "Uso de RAM",    unit: "%" },
    disk_percent: { key: "disk",    label: "Uso de Disco",  unit: "%" },
    latency_ms:   { key: "latency", label: "Latencia",      unit: "ms" },
  };
  const info = metricInfo[metric] || metricInfo.cpu_percent;
  MonitorCharts.renderHistoryChart("detail-chart-canvas", history, info.key, info.label, info.unit);
}

// ── Panel de umbrales ──────────────────────────────────────────────────────

function openThresholdPanel() {
  const panel = $("threshold-panel");
  panel.classList.add("open");

  // Poblar formulario con valores actuales
  const metrics = ["cpu_percent", "ram_percent", "disk_percent", "latency_ms"];
  for (const m of metrics) {
    const t = getThresholdForMetric(m);
    const warnEl = $(`thresh-warn-${m}`);
    const critEl = $(`thresh-crit-${m}`);
    if (warnEl) warnEl.value = t.warning_value ?? "";
    if (critEl) critEl.value = t.critical_value ?? "";
  }
}

function closeThresholdPanel() {
  $("threshold-panel").classList.remove("open");
}

async function saveThresholdForm(e) {
  e.preventDefault();
  const btn = $("save-thresholds-btn");
  btn.textContent = "Guardando...";
  btn.disabled = true;

  const metrics = ["cpu_percent", "ram_percent", "disk_percent", "latency_ms"];
  const thresholds = metrics.map(m => ({
    branch_id:      "GLOBAL",
    metric:         m,
    warning_value:  parseFloat($(`thresh-warn-${m}`).value),
    critical_value: parseFloat($(`thresh-crit-${m}`).value),
  }));

  try {
    await saveThresholds(thresholds);
    await fetchAll(); // Recargar
    showToast("✓ Umbrales guardados correctamente", "ok");
    closeThresholdPanel();
  } catch (err) {
    showToast("Error al guardar: " + err.message, "error");
  } finally {
    btn.textContent = "Guardar Cambios";
    btn.disabled = false;
  }
}

// ── Panel de configuración de backend ─────────────────────────────────────

function openSettingsPanel() {
  $("settings-panel").classList.add("open");
  $("settings-backend-url").value  = CONFIG.backendUrl;
  $("settings-auth-token").value   = CONFIG.authToken;
}

function closeSettingsPanel() {
  $("settings-panel").classList.remove("open");
}

function saveSettingsForm(e) {
  e.preventDefault();
  CONFIG.backendUrl  = $("settings-backend-url").value.trim().replace(/\/$/, "");
  CONFIG.authToken   = $("settings-auth-token").value.trim();
  localStorage.setItem("backendUrl", CONFIG.backendUrl);
  localStorage.setItem("authToken",  CONFIG.authToken);
  showToast("✓ Configuración guardada. Reconectando...", "ok");
  closeSettingsPanel();
  fetchAll();
}

// ── Toast notifications ────────────────────────────────────────────────────

function showToast(msg, type = "ok") {
  const container = $("toast-container");
  const toast = document.createElement("div");
  toast.className = `toast ${type}`;
  toast.textContent = msg;
  container.appendChild(toast);
  setTimeout(() => toast.classList.add("show"), 10);
  setTimeout(() => {
    toast.classList.remove("show");
    setTimeout(() => toast.remove(), 400);
  }, 4000);
}

function showConnectionStatus(connected) {
  const dot  = $("conn-dot");
  const text = $("conn-text");
  dot.className  = `conn-dot ${connected ? "connected" : "disconnected"}`;
  text.textContent = connected ? "Backend conectado" : "Sin conexión al backend";
}

function updateLastUpdateTime() {
  const el = $("last-update");
  if (el && STATE.lastUpdate) {
    el.textContent = `Actualizado: ${STATE.lastUpdate.toLocaleTimeString("es")}`;
  }
}

// ── Búsqueda y ordenamiento ────────────────────────────────────────────────

function onSearch(e) {
  STATE.filter = e.target.value;
  renderBranchGrid();
  renderSidebarList();
}

function onSort(e) {
  STATE.sortBy = e.target.value;
  renderBranchGrid();
  renderSidebarList();
}

// ── Polling ────────────────────────────────────────────────────────────────

function startPolling() {
  fetchAll();
  STATE.pollingTimer = setInterval(fetchAll, CONFIG.pollInterval);
}

// ── Init ───────────────────────────────────────────────────────────────────

document.addEventListener("DOMContentLoaded", () => {
  // Event listeners
  $("search-input")?.addEventListener("input", onSearch);
  $("sort-select")?.addEventListener("change", onSort);
  $("modal-close")?.addEventListener("click", closeBranchModal);
  $("modal-metric-select")?.addEventListener("change", reloadModalChart);
  $("modal-hours-select")?.addEventListener("change", reloadModalChart);
  $("modal-backdrop")?.addEventListener("click", closeBranchModal);

  $("btn-thresholds")?.addEventListener("click", openThresholdPanel);
  $("threshold-close")?.addEventListener("click", closeThresholdPanel);
  $("threshold-form")?.addEventListener("submit", saveThresholdForm);

  $("btn-settings")?.addEventListener("click", openSettingsPanel);
  $("settings-close")?.addEventListener("click", closeSettingsPanel);
  $("settings-form")?.addEventListener("submit", saveSettingsForm);

  // Escape key cierra modales
  document.addEventListener("keydown", e => {
    if (e.key === "Escape") {
      closeBranchModal();
      closeThresholdPanel();
      closeSettingsPanel();
    }
  });

  startPolling();
  initWebSockets();

  // Watchdog cada 10s para apagar sucursales que no reportan
  setInterval(() => {
    STATE.branches.forEach(b => {
      if (statusClass(b) === 'offline') {
        updateBranchCardUI(b.id);
      }
    });
  }, 10000);
});

// Exponer para uso en HTML
window.openBranchModal  = openBranchModal;
window.closeBranchModal = closeBranchModal;
window.closeThresholdPanel = closeThresholdPanel;
window.closeSettingsPanel  = closeSettingsPanel;
