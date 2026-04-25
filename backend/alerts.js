/**
 * alerts.js — Módulo de gestión de alertas y correo electrónico
 */

const nodemailer = require("nodemailer");
const { getThresholds, getAlertCooldown, insertAlert } = require("./db");

// ── Configuración del transporter SMTP ────────────────────────────────────

let transporter = null;

function initMailer() {
  if (
    !process.env.SMTP_HOST ||
    process.env.SMTP_HOST === "smtp.tuempresa.com"
  ) {
    console.warn("[ALERTS] SMTP no configurado. Las alertas por email estarán desactivadas.");
    return null;
  }

  transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: parseInt(process.env.SMTP_PORT || "587"),
    secure: process.env.SMTP_SECURE === "true",
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS,
    },
    tls: { rejectUnauthorized: false },
  });

  transporter.verify((err) => {
    if (err) {
      console.error("[ALERTS] Error conectando SMTP:", err.message);
      transporter = null;
    } else {
      console.log("[ALERTS] ✓ Conexión SMTP verificada");
    }
  });

  return transporter;
}

// ── Plantilla de email ────────────────────────────────────────────────────

function buildEmailHtml(alert) {
  const severityColor = alert.severity === "CRITICAL" ? "#ef4444" : "#f59e0b";
  const severityBg = alert.severity === "CRITICAL" ? "#fef2f2" : "#fffbeb";

  const metricLabels = {
    cpu_percent:  "Uso de CPU",
    ram_percent:  "Uso de RAM",
    disk_percent: "Uso de Disco",
    latency_ms:   "Latencia de Red",
    offline:      "Conectividad",
    billing_app:  "Sistema de Facturación",
    backup:       "Backup de Base de Datos",
  };

  const metricLabel = metricLabels[alert.metric] || alert.metric;
  const valueStr = alert.metric === "offline"
    ? "SIN CONEXIÓN"
    : alert.metric.includes("percent")
    ? `${alert.value?.toFixed(1)}%`
    : alert.metric === "latency_ms"
    ? `${alert.value?.toFixed(0)} ms`
    : String(alert.value);

  return `
<!DOCTYPE html>
<html lang="es">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"></head>
<body style="margin:0;padding:0;background:#f9fafb;font-family:'Segoe UI',Arial,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f9fafb;padding:32px 0;">
    <tr><td align="center">
      <table width="600" cellpadding="0" cellspacing="0" style="background:#fff;border-radius:12px;overflow:hidden;box-shadow:0 4px 24px rgba(0,0,0,.08);">
        
        <!-- Header -->
        <tr>
          <td style="background:#0f172a;padding:24px 32px;">
            <h1 style="margin:0;color:#fff;font-size:20px;font-weight:700;">
              🖥️ Monitor de Servidores
            </h1>
            <p style="margin:4px 0 0;color:#94a3b8;font-size:13px;">Sistema de Monitoreo de Sucursales</p>
          </td>
        </tr>

        <!-- Severity badge -->
        <tr>
          <td style="background:${severityBg};padding:16px 32px;border-left:4px solid ${severityColor};">
            <span style="background:${severityColor};color:#fff;padding:4px 12px;border-radius:20px;font-size:12px;font-weight:700;letter-spacing:.5px;">
              ⚠ ALERTA ${alert.severity}
            </span>
            <span style="color:#6b7280;font-size:12px;margin-left:12px;">${new Date(alert.timestamp).toLocaleString("es", { timeZone: "America/Guayaquil" })}</span>
          </td>
        </tr>

        <!-- Content -->
        <tr>
          <td style="padding:32px;">
            <h2 style="margin:0 0 8px;color:#0f172a;font-size:22px;">${alert.branch_name}</h2>
            <p style="margin:0 0 24px;color:#64748b;font-size:14px;">Sucursal ID: <code style="background:#f1f5f9;padding:2px 6px;border-radius:4px;">${alert.branch_id}</code></p>

            <!-- Metric card -->
            <table width="100%" cellpadding="0" cellspacing="0" style="background:#f8fafc;border-radius:8px;margin-bottom:24px;">
              <tr>
                <td style="padding:20px;">
                  <p style="margin:0 0 4px;color:#64748b;font-size:12px;text-transform:uppercase;letter-spacing:.5px;">Métrica Afectada</p>
                  <p style="margin:0 0 12px;color:#0f172a;font-size:18px;font-weight:700;">${metricLabel}</p>
                  <table>
                    <tr>
                      <td style="padding:0 24px 0 0;">
                        <p style="margin:0 0 2px;color:#64748b;font-size:11px;">Valor actual</p>
                        <p style="margin:0;color:${severityColor};font-size:28px;font-weight:800;">${valueStr}</p>
                      </td>
                      <td>
                        <p style="margin:0 0 2px;color:#64748b;font-size:11px;">Umbral ${alert.severity}</p>
                        <p style="margin:0;color:#334155;font-size:28px;font-weight:700;">${
                          alert.threshold
                            ? (alert.metric.includes("percent") ? `${alert.threshold}%` : `${alert.threshold}${alert.metric === "latency_ms" ? " ms" : ""}`)
                            : "—"
                        }</p>
                      </td>
                    </tr>
                  </table>
                </td>
              </tr>
            </table>

            <p style="margin:0 0 8px;color:#334155;font-size:14px;line-height:1.6;">
              ${alert.message || `La sucursal <strong>${alert.branch_name}</strong> ha superado el umbral configurado para <strong>${metricLabel}</strong>. Por favor revise el servidor a la brevedad.`}
            </p>
          </td>
        </tr>

        <!-- Footer -->
        <tr>
          <td style="background:#f8fafc;padding:16px 32px;border-top:1px solid #e2e8f0;">
            <p style="margin:0;color:#94a3b8;font-size:11px;text-align:center;">
              Este correo fue generado automáticamente por el <strong>Sistema de Monitoreo de Servidores</strong>.<br>
              Para configurar alertas, accede al Dashboard de Monitoreo.
            </p>
          </td>
        </tr>

      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

// ── Envío de email ────────────────────────────────────────────────────────

async function sendAlertEmail(alert) {
  if (!transporter) return false;

  const to = process.env.ALERT_TO || "soporte@tuempresa.com";
  const subject = `[${alert.severity}] ${alert.branch_name} — ${alert.metric}`;

  try {
    await transporter.sendMail({
      from: process.env.SMTP_FROM || "Monitor <monitor@empresa.com>",
      to,
      subject,
      html: buildEmailHtml(alert),
    });
    console.log(`[ALERTS] ✓ Email enviado a ${to} — ${subject}`);
    return true;
  } catch (err) {
    console.error("[ALERTS] Error enviando email:", err.message);
    return false;
  }
}

// ── Evaluación de umbrales ────────────────────────────────────────────────

async function evaluateMetrics(branchId, branchName, metrics) {
  const thresholds = getThresholds(branchId);
  const alertsToFire = [];

  for (const t of thresholds) {
    let value = null;
    let triggered = false;
    let severity = "WARNING";

    switch (t.metric) {
      case "cpu_percent":
        value = metrics.cpu_percent;
        break;
      case "ram_percent":
        value = metrics.ram_percent;
        break;
      case "disk_percent":
        value = metrics.disk_percent;
        break;
      case "latency_ms":
        value = metrics.latency_ms;
        break;
      case "offline":
        if (!metrics.online) {
          value = 1;
          triggered = true;
          severity = "CRITICAL";
        }
        break;
      default:
        continue;
    }

    if (t.metric !== "offline" && value !== null && value !== undefined) {
      if (value >= t.critical_value) {
        triggered = true;
        severity = "CRITICAL";
      } else if (value >= t.warning_value) {
        triggered = true;
        severity = "WARNING";
      }
    }

    if (triggered) {
      // Verificar cooldown (no reenviar si ya se alertó recientemente)
      const inCooldown = getAlertCooldown(branchId, t.metric, 15);
      if (!inCooldown) {
        alertsToFire.push({
          branch_id: branchId,
          branch_name: branchName,
          metric: t.metric,
          value,
          threshold: severity === "CRITICAL" ? t.critical_value : t.warning_value,
          severity,
          message: null,
          timestamp: new Date().toISOString(),
        });
      }
    }
  }

  // Verificar app de facturación
  if (
    metrics.billing_running === 0 &&
    !getAlertCooldown(branchId, "billing_app", 15)
  ) {
    alertsToFire.push({
      branch_id: branchId,
      branch_name: branchName,
      metric: "billing_app",
      value: 0,
      threshold: null,
      severity: "CRITICAL",
      message: `El sistema de facturación (JAR Java) NO está corriendo en ${branchName}.`,
      timestamp: new Date().toISOString(),
    });
  }

  // Verificar backup vencido
  if (
    metrics.backup_fresh === 0 &&
    !getAlertCooldown(branchId, "backup", 60)
  ) {
    alertsToFire.push({
      branch_id: branchId,
      branch_name: branchName,
      metric: "backup",
      value: metrics.backup_age_hours,
      threshold: null,
      severity: "WARNING",
      message: `El backup más reciente de ${branchName} tiene ${metrics.backup_age_hours?.toFixed(1)} horas de antigüedad.`,
      timestamp: new Date().toISOString(),
    });
  }

  // Procesar alertas
  for (const alert of alertsToFire) {
    console.log(`[ALERTS] 🔔 ${alert.severity} — ${alert.branch_name} — ${alert.metric}: ${alert.value}`);

    const emailSent = await sendAlertEmail(alert);

    insertAlert({
      branch_id: alert.branch_id,
      branch_name: alert.branch_name,
      metric: alert.metric,
      value: alert.value,
      threshold: alert.threshold,
      severity: alert.severity,
      message: alert.message,
      email_sent: emailSent ? 1 : 0,
    });
  }

  return alertsToFire;
}

module.exports = { initMailer, evaluateMetrics };
