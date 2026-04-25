/**
 * db.js — Módulo de base de datos SQLite
 * Gestiona todas las operaciones de lectura/escritura de métricas
 */

const Database = require("better-sqlite3");
const path = require("path");
const fs = require("fs");

const DB_PATH = process.env.DB_PATH || "./data/monitor.db";

// Crear directorio si no existe
const dbDir = path.dirname(DB_PATH);
if (!fs.existsSync(dbDir)) {
  fs.mkdirSync(dbDir, { recursive: true });
}

const db = new Database(DB_PATH);

// Optimizaciones de rendimiento SQLite
db.pragma("journal_mode = WAL");
db.pragma("synchronous = NORMAL");
db.pragma("foreign_keys = ON");

// ── Creación de tablas ─────────────────────────────────────────────────────

db.exec(`
  CREATE TABLE IF NOT EXISTS branches (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    location TEXT,
    hostname TEXT,
    first_seen TEXT DEFAULT (datetime('now')),
    last_seen TEXT,
    is_active INTEGER DEFAULT 1
  );

  CREATE TABLE IF NOT EXISTS metrics (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    branch_id TEXT NOT NULL,
    agent_type TEXT DEFAULT 'proxmox',
    timestamp TEXT NOT NULL,
    cpu_percent REAL,
    ram_percent REAL,
    ram_total_gb REAL,
    ram_used_gb REAL,
    disk_percent REAL,
    disk_total_gb REAL,
    disk_used_gb REAL,
    latency_ms REAL,
    online INTEGER DEFAULT 1,
    uptime_seconds INTEGER,
    billing_running INTEGER,
    backup_fresh INTEGER,
    backup_age_hours REAL,
    extra_json TEXT,
    FOREIGN KEY(branch_id) REFERENCES branches(id)
  );

  CREATE TABLE IF NOT EXISTS alerts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    branch_id TEXT NOT NULL,
    branch_name TEXT,
    metric TEXT NOT NULL,
    value REAL,
    threshold REAL,
    severity TEXT DEFAULT 'WARNING',
    message TEXT,
    sent_at TEXT DEFAULT (datetime('now')),
    email_sent INTEGER DEFAULT 0,
    FOREIGN KEY(branch_id) REFERENCES branches(id)
  );

  CREATE TABLE IF NOT EXISTS thresholds (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    branch_id TEXT DEFAULT 'GLOBAL',
    metric TEXT NOT NULL,
    warning_value REAL NOT NULL,
    critical_value REAL NOT NULL,
    enabled INTEGER DEFAULT 1,
    UNIQUE(branch_id, metric)
  );

  CREATE INDEX IF NOT EXISTS idx_metrics_branch_time 
    ON metrics(branch_id, timestamp DESC);
  
  CREATE INDEX IF NOT EXISTS idx_alerts_branch 
    ON alerts(branch_id, sent_at DESC);
`);

// ── Umbrales por defecto ───────────────────────────────────────────────────
const DEFAULT_THRESHOLDS = [
  { metric: "cpu_percent",   warning_value: 80,  critical_value: 95 },
  { metric: "ram_percent",   warning_value: 80,  critical_value: 93 },
  { metric: "disk_percent",  warning_value: 80,  critical_value: 93 },
  { metric: "latency_ms",    warning_value: 150, critical_value: 500 },
  { metric: "offline",       warning_value: 1,   critical_value: 1 },
];

const insertThreshold = db.prepare(`
  INSERT OR IGNORE INTO thresholds (branch_id, metric, warning_value, critical_value)
  VALUES (?, ?, ?, ?)
`);

for (const t of DEFAULT_THRESHOLDS) {
  insertThreshold.run("GLOBAL", t.metric, t.warning_value, t.critical_value);
}

// ── Funciones de branches ─────────────────────────────────────────────────

function upsertBranch(id, name, location, hostname) {
  db.prepare(`
    INSERT INTO branches (id, name, location, hostname, last_seen)
    VALUES (?, ?, ?, ?, datetime('now'))
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      location = COALESCE(excluded.location, location),
      hostname = COALESCE(excluded.hostname, hostname),
      last_seen = excluded.last_seen
  `).run(id, name, location || null, hostname || null);
}

function getAllBranches() {
  return db.prepare(`
    SELECT 
      b.*,
      m.cpu_percent, m.ram_percent, m.disk_percent,
      m.latency_ms, m.online, m.timestamp as last_metric_time,
      m.billing_running, m.backup_fresh, m.backup_age_hours,
      m.uptime_seconds
    FROM branches b
    LEFT JOIN metrics m ON m.id = (
      SELECT id FROM metrics 
      WHERE branch_id = b.id 
      ORDER BY id DESC LIMIT 1
    )
    WHERE b.is_active = 1
    ORDER BY b.name ASC
  `).all();
}

function getBranchById(id) {
  return db.prepare(`
    SELECT 
      b.*,
      m.cpu_percent, m.ram_percent, m.disk_percent,
      m.latency_ms, m.online, m.timestamp as last_metric_time,
      m.billing_running, m.backup_fresh, m.uptime_seconds
    FROM branches b
    LEFT JOIN metrics m ON m.id = (
      SELECT id FROM metrics 
      WHERE branch_id = b.id 
      ORDER BY id DESC LIMIT 1
    )
    WHERE b.id = ?
  `).get(id);
}

// ── Funciones de métricas ─────────────────────────────────────────────────

function insertMetric(data) {
  return db.prepare(`
    INSERT INTO metrics (
      branch_id, agent_type, timestamp,
      cpu_percent, ram_percent, ram_total_gb, ram_used_gb,
      disk_percent, disk_total_gb, disk_used_gb,
      latency_ms, online, uptime_seconds,
      billing_running, backup_fresh, backup_age_hours,
      extra_json
    ) VALUES (
      @branch_id, @agent_type, @timestamp,
      @cpu_percent, @ram_percent, @ram_total_gb, @ram_used_gb,
      @disk_percent, @disk_total_gb, @disk_used_gb,
      @latency_ms, @online, @uptime_seconds,
      @billing_running, @backup_fresh, @backup_age_hours,
      @extra_json
    )
  `).run(data);
}

function getBranchHistory(branchId, metric, hours = 24) {
  const validMetrics = [
    "cpu_percent", "ram_percent", "disk_percent", "latency_ms"
  ];
  if (!validMetrics.includes(metric)) metric = "cpu_percent";

  return db.prepare(`
    SELECT timestamp, ${metric} as value
    FROM metrics
    WHERE branch_id = ?
      AND timestamp >= datetime('now', '-' || ? || ' hours')
    ORDER BY timestamp ASC
  `).all(branchId, hours);
}

function getLatestMetrics(branchId) {
  return db.prepare(`
    SELECT * FROM metrics
    WHERE branch_id = ?
    ORDER BY id DESC
    LIMIT 1
  `).get(branchId);
}

// ── Funciones de umbrales ─────────────────────────────────────────────────

function getThresholds(branchId = "GLOBAL") {
  // Primero busca umbrales específicos de la sucursal, si no hay, usa globales
  const specific = db.prepare(`
    SELECT * FROM thresholds WHERE branch_id = ? AND enabled = 1
  `).all(branchId);

  const global_ = db.prepare(`
    SELECT * FROM thresholds WHERE branch_id = 'GLOBAL' AND enabled = 1
  `).all();

  // Merge: specifics override globals
  const merged = {};
  for (const t of global_) merged[t.metric] = t;
  for (const t of specific) merged[t.metric] = t;

  return Object.values(merged);
}

function getAllThresholds() {
  return db.prepare(`SELECT * FROM thresholds ORDER BY branch_id, metric`).all();
}

function upsertThreshold(branchId, metric, warningValue, criticalValue) {
  return db.prepare(`
    INSERT INTO thresholds (branch_id, metric, warning_value, critical_value)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(branch_id, metric) DO UPDATE SET
      warning_value = excluded.warning_value,
      critical_value = excluded.critical_value
  `).run(branchId, metric, warningValue, criticalValue);
}

// ── Funciones de alertas ──────────────────────────────────────────────────

function insertAlert(data) {
  return db.prepare(`
    INSERT INTO alerts (branch_id, branch_name, metric, value, threshold, severity, message, email_sent)
    VALUES (@branch_id, @branch_name, @metric, @value, @threshold, @severity, @message, @email_sent)
  `).run(data);
}

function getRecentAlerts(limit = 100) {
  return db.prepare(`
    SELECT * FROM alerts
    ORDER BY sent_at DESC
    LIMIT ?
  `).all(limit);
}

function getAlertCooldown(branchId, metric, cooldownMinutes = 15) {
  // Retorna true si hay una alerta reciente (dentro del cooldown)
  const result = db.prepare(`
    SELECT COUNT(*) as count FROM alerts
    WHERE branch_id = ?
      AND metric = ?
      AND sent_at >= datetime('now', '-' || ? || ' minutes')
  `).get(branchId, metric, cooldownMinutes);
  return result.count > 0;
}

// ── Limpieza de datos viejos ──────────────────────────────────────────────

function purgeOldData(retentionDays) {
  const deleted = db.prepare(`
    DELETE FROM metrics
    WHERE timestamp < datetime('now', '-' || ? || ' days')
  `).run(retentionDays);

  if (deleted.changes > 0) {
    console.log(`[DB] Purged ${deleted.changes} old metric records`);
  }
}

// Ejecutar purga periódica (cada 6 horas)
const retention = parseInt(process.env.DATA_RETENTION_DAYS || "30");
setInterval(() => purgeOldData(retention), 6 * 60 * 60 * 1000);

module.exports = {
  db,
  upsertBranch,
  getAllBranches,
  getBranchById,
  insertMetric,
  getBranchHistory,
  getLatestMetrics,
  getThresholds,
  getAllThresholds,
  upsertThreshold,
  insertAlert,
  getRecentAlerts,
  getAlertCooldown,
};
