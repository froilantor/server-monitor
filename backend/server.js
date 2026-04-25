/**
 * server.js — Backend principal del Sistema de Monitoreo de Servidores
 * Express + SQLite + Nodemailer
 *
 * Endpoints:
 *   POST /api/metrics          → Agente Proxmox envía métricas
 *   POST /api/metrics-windows  → Agente Windows VM envía métricas
 *   GET  /api/branches         → Lista todas las sucursales con último estado
 *   GET  /api/branches/:id     → Detalle de una sucursal
 *   GET  /api/branches/:id/history → Historial de una métrica
 *   GET  /api/alerts           → Alertas recientes
 *   GET  /api/thresholds       → Umbrales configurados
 *   PUT  /api/thresholds       → Actualizar umbrales
 *   GET  /api/health           → Health check del servidor
 */

require("dotenv").config();

const express  = require("express");
const cors     = require("cors");
const helmet   = require("helmet");
const rateLimit = require("express-rate-limit");

const db = require("./db");
const { initMailer, evaluateMetrics } = require("./alerts");
const fs = require("fs");
const path = require("path");

const app  = express();
const http = require("http").createServer(app);
const io   = require("socket.io")(http, {
  cors: { origin: "*", methods: ["GET", "POST"] }
});

const PORT = parseInt(process.env.PORT || "3000");
const TOKEN = process.env.AGENT_TOKEN || "CAMBIAR_TOKEN_SECRETO_LARGO_Y_SEGURO";

// ── Middlewares ────────────────────────────────────────────────────────────

app.use(helmet({ contentSecurityPolicy: false }));
app.use(cors({ origin: process.env.CORS_ORIGIN || "*" }));
app.use(express.json({ limit: "1mb" }));

// Servir el dashboard estático desde la carpeta ../dashboard
// Servir el dashboard estático desde la carpeta ../dashboard
app.use(express.static(path.join(__dirname, "../dashboard")));

// Rate limiting para endpoints de métricas (protege de abuso)
const metricsLimiter = rateLimit({
  windowMs: 60 * 1000,   // 1 minuto
  max: 200,              // máx 200 requests/min por IP
  standardHeaders: true,
  legacyHeaders: false,
});

// ── Autenticación ─────────────────────────────────────────────────────────

function authMiddleware(req, res, next) {
  const authHeader = req.headers["authorization"] || "";
  const token = authHeader.replace("Bearer ", "");

  if (token !== TOKEN) {
    return res.status(401).json({ error: "Token inválido" });
  }
  next();
}

// ── Helpers ───────────────────────────────────────────────────────────────

function normalizeProxmoxPayload(body) {
  const ram = body.ram || {};
  const diskMain = body.disk_main || {};
  const vms = body.vms || [];

  return {
    branch_id:      body.branch_id,
    branch_name:    body.branch_name || body.branch_id,
    location:       body.location,
    hostname:       body.hostname,
    agent_type:     "proxmox",
    timestamp:      body.timestamp || new Date().toISOString(),
    cpu_percent:    body.cpu_percent,
    ram_percent:    ram.percent,
    ram_total_gb:   ram.total_gb,
    ram_used_gb:    ram.used_gb,
    disk_percent:   diskMain.percent,
    disk_total_gb:  diskMain.total_gb,
    disk_used_gb:   diskMain.used_gb,
    latency_ms:     body.latency_ms,
    online:         1, // Fuerza Online para Proxmox
    uptime_seconds: body.uptime_seconds,
    billing_running: null,
    backup_fresh:    null,
    backup_age_hours: null,
    extra_json: JSON.stringify({
      disks: body.disks,
      network: body.network,
      vms,
    }),
  };
}

function normalizeWindowsPayload(body) {
  const ram = body.ram || {};
  const diskMain = body.disk_main || {};
  const billing = body.billing_app || {};
  const backup  = body.backup_status || {};

  return {
    branch_id:      body.branch_id,
    branch_name:    body.branch_name || body.branch_id,
    location:       body.location,
    hostname:       body.hostname,
    agent_type:     "windows_vm",
    timestamp:      body.timestamp || new Date().toISOString(),
    cpu_percent:    body.cpu_percent,
    ram_percent:    ram.percent,
    ram_total_gb:   ram.total_gb,
    ram_used_gb:    ram.used_gb,
    disk_percent:   diskMain.percent,
    disk_total_gb:  diskMain.total_gb,
    disk_used_gb:   diskMain.used_gb,
    latency_ms:     body.latency_ms,
    online:         1, // Fuerza Online: Si el servidor recibió este mensaje, la sucursal está viva por definición.
    uptime_seconds: body.uptime_seconds,
    billing_running: billing.running ? 1 : 0,
    backup_fresh:    backup.is_fresh ? 1 : 0,
    backup_age_hours: backup.latest_file_age_hours,
    extra_json: JSON.stringify({
      disks: body.disks,
      billing,
      backup,
    }),
  };
}

// ── Procesamiento de métricas ─────────────────────────────────────────────

async function processMetrics(normalized) {
  const { branch_id, branch_name, location, hostname } = normalized;

  if (!branch_id) {
    throw new Error("branch_id es requerido");
  }

  // Registrar sucursal
  try {
    db.upsertBranch(branch_id, branch_name, location, hostname);
  } catch (err) {
    console.error("[SERVER] Error en upsertBranch:", err.message);
  }

  // Guardar métrica en base de datos
  try {
    db.insertMetric(normalized);
  } catch (err) {
    console.error("[SERVER] Error en insertMetric:", err.message);
  }

  // Evaluar alertas (Asíncrono)
  setImmediate(() => {
    evaluateMetrics(branch_id, branch_name, normalized).catch((err) => {
      console.error("[SERVER] Error en evaluateMetrics:", err.message);
    });
  });

  // EMITIR EVENTO WEBSOCKET (Siempre)
  io.emit("metrics_update", {
    ...normalized,
    last_metric_time: normalized.timestamp
  });
}

// ── ROUTES ────────────────────────────────────────────────────────────────

// Health check público
app.get("/api/health", (req, res) => {
  res.json({
    status: "ok",
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
    branches: db.getAllBranches().length,
  });
});

// POST /api/metrics — Agente Proxmox
app.post("/api/metrics", metricsLimiter, authMiddleware, async (req, res) => {
  try {
    const normalized = normalizeProxmoxPayload(req.body);
    await processMetrics(normalized);
    res.status(201).json({ success: true });
  } catch (err) {
    console.error("[POST /api/metrics]", err.message);
    res.status(400).json({ error: err.message });
  }
});

// POST /api/metrics-windows — Agente Windows VM
app.post("/api/metrics-windows", metricsLimiter, authMiddleware, async (req, res) => {
  try {
    const normalized = normalizeWindowsPayload(req.body);
    await processMetrics(normalized);
    res.status(201).json({ success: true });
  } catch (err) {
    console.error("[POST /api/metrics-windows]", err.message);
    res.status(400).json({ error: err.message });
  }
});

// GET /api/branches — Lista todas las sucursales
app.get("/api/branches", (req, res) => {
  try {
    const branches = db.getAllBranches();
    res.json({ branches, total: branches.length });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/branches/:id — Detalle de una sucursal
app.get("/api/branches/:id", (req, res) => {
  try {
    const branch = db.getBranchById(req.params.id);
    if (!branch) return res.status(404).json({ error: "Sucursal no encontrada" });
    res.json(branch);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/branches/:id/history?metric=cpu_percent&hours=24
app.get("/api/branches/:id/history", (req, res) => {
  try {
    const { metric = "cpu_percent", hours = "24" } = req.query;
    const history = db.getBranchHistory(req.params.id, metric, parseInt(hours));
    res.json({ branch_id: req.params.id, metric, history });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/alerts?limit=50
app.get("/api/alerts", (req, res) => {
  try {
    const limit = parseInt(req.query.limit || "100");
    const alerts = db.getRecentAlerts(limit);
    res.json({ alerts, total: alerts.length });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/thresholds
app.get("/api/thresholds", (req, res) => {
  try {
    const thresholds = db.getAllThresholds();
    res.json({ thresholds });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PUT /api/thresholds — Actualizar umbrales (requiere auth)
app.put("/api/thresholds", authMiddleware, (req, res) => {
  try {
    const { thresholds } = req.body;
    if (!Array.isArray(thresholds)) {
      return res.status(400).json({ error: "Se esperaba un array de umbrales" });
    }

    for (const t of thresholds) {
      const { branch_id = "GLOBAL", metric, warning_value, critical_value } = t;
      if (!metric || warning_value == null || critical_value == null) continue;
      db.upsertThreshold(branch_id, metric, warning_value, critical_value);
    }

    res.json({ success: true, updated: thresholds.length });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Estadísticas globales del dashboard ───────────────────────────────────
app.get("/api/stats", (req, res) => {
  try {
    const branches = db.getAllBranches();
    const now = Date.now();
    const staleThresholdMs = 1 * 60 * 1000; // 1 minuto sin enviar = offline (ajustable)

    let online = 0, warnings = 0, critical = 0, offline = 0;

    for (const b of branches) {
      const lastSeen = b.last_metric_time
        ? new Date(b.last_metric_time.endsWith("Z") ? b.last_metric_time : b.last_metric_time + "Z").getTime()
        : 0;
      const isStale = now - lastSeen > staleThresholdMs;

      if (!b.online || isStale) {
        offline++;
        continue;
      }

      const cpu  = b.cpu_percent || 0;
      const ram  = b.ram_percent || 0;
      const disk = b.disk_percent || 0;

      if (cpu >= 95 || ram >= 93 || disk >= 93) critical++;
      else if (cpu >= 80 || ram >= 80 || disk >= 80) warnings++;
      else online++;
    }

    res.json({
      total: branches.length,
      online,
      warnings,
      critical,
      offline,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── 404 handler ──────────────────────────────────────────────────────────
app.use((req, res) => {
  res.status(404).json({ error: `Ruta no encontrada: ${req.path}` });
});

// ── WebSockets — Gestión de conexiones ──────────────────────────────────
io.on("connection", (socket) => {
  const ip = socket.handshake.address;
  console.log(`[WS] Dashboard conectado desde ${ip} (ID: ${socket.id})`);

  socket.on("disconnect", () => {
    console.log(`[WS] Dashboard desconectado (ID: ${socket.id})`);
  });
});

// MONITOR DE DESCONEXIÓN (Heartbeat)
// Revisa cada 5 segundos si alguien se quedó offline y avisa al dashboard
setInterval(() => {
  try {
    const branches = db.getAllBranches();
    const now = Date.now();
    // Umbral de 35 segundos para desconexión 'real-time' (asumiendo agentes cada 15s)
    const realtimeThresholdMs = 35 * 1000;

    branches.forEach(b => {
      const lastSeen = b.last_metric_time
        ? new Date(b.last_metric_time.endsWith("Z") ? b.last_metric_time : b.last_metric_time + "Z").getTime()
        : 0;

      // Si estaba online y superó el umbral, avisar al dashboard
      if (b.online && (now - lastSeen > realtimeThresholdMs)) {
        console.log(`[WS] Sucursal ${b.id} detectada OFFLINE proactivamente`);
        io.emit("branch_status_change", {
          branch_id: b.id,
          status: "offline",
          last_seen: b.last_metric_time
        });
      }
    });
  } catch (err) {
    console.error("[WS] Error en monitor de desconexiones:", err.message);
  }
}, 5000);

// ── Inicio del servidor ───────────────────────────────────────────────────
http.listen(PORT, () => {
  console.log("=".repeat(55));
  console.log("  Monitor Backend — SISTEMA EN TIEMPO REAL (WebSockets)");
  console.log("=".repeat(55));
  console.log(`  Servidor:  http://0.0.0.0:${PORT}`);
  console.log(`  Base de datos: ${process.env.DB_PATH || "./data/monitor.db"}`);
  console.log(`  Retención: ${process.env.DATA_RETENTION_DAYS || 30} días`);
  console.log("=".repeat(55));
  initMailer();
});
