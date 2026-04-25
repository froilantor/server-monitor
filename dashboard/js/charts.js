/**
 * charts.js — Módulo de gráficas Chart.js para el dashboard de monitoreo
 */

// Re-usable palette
const PALETTE = {
  cpu:       { color: "#6366f1", bg: "rgba(99,102,241,0.15)" },
  ram:       { color: "#22d3ee", bg: "rgba(34,211,238,0.15)" },
  disk:      { color: "#f59e0b", bg: "rgba(245,158,11,0.15)" },
  latency:   { color: "#10b981", bg: "rgba(16,185,129,0.15)" },
};

// Defaults para todos los charts Chart.js
Chart.defaults.color = "#94a3b8";
Chart.defaults.font.family = "'Inter', 'Segoe UI', sans-serif";
Chart.defaults.font.size = 11;

// Almacena instancias de charts por ID
const chartInstances = {};

function destroyChart(id) {
  if (chartInstances[id]) {
    chartInstances[id].destroy();
    delete chartInstances[id];
  }
}

/**
 * Crea o actualiza un mini sparkline para las cards de sucursales.
 * @param {string} canvasId - ID del elemento canvas
 * @param {number[]} data - últimos N valores
 * @param {string} metricKey - clave de PALETTE
 */
function renderSparkline(canvasId, data, metricKey = "cpu") {
  const canvas = document.getElementById(canvasId);
  if (!canvas) return;

  const palette = PALETTE[metricKey] || PALETTE.cpu;
  destroyChart(canvasId);

  const labels = data.map((_, i) => i);

  chartInstances[canvasId] = new Chart(canvas, {
    type: "line",
    data: {
      labels,
      datasets: [{
        data,
        borderColor: palette.color,
        backgroundColor: palette.bg,
        borderWidth: 1.5,
        pointRadius: 0,
        fill: true,
        tension: 0.4,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 300 },
      plugins: { legend: { display: false }, tooltip: { enabled: false } },
      scales: {
        x: { display: false },
        y: {
          display: false,
          min: 0,
          max: metricKey === "latency" ? undefined : 100,
        },
      },
    },
  });
}

/**
 * Renderiza el gráfico de área de historial en el modal de detalle.
 * @param {string} canvasId
 * @param {{ timestamp: string, value: number }[]} history
 * @param {string} metricKey
 * @param {string} label - Nombre legible de la métrica
 * @param {string} unit - Unidad (%, ms, etc.)
 */
function renderHistoryChart(canvasId, history, metricKey, label, unit = "%") {
  const canvas = document.getElementById(canvasId);
  if (!canvas) return;

  const palette = PALETTE[metricKey] || PALETTE.cpu;
  destroyChart(canvasId);

  const labels = history.map(h => {
    const d = new Date(h.timestamp);
    return d.toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit" });
  });
  const data = history.map(h => h.value);

  chartInstances[canvasId] = new Chart(canvas, {
    type: "line",
    data: {
      labels,
      datasets: [{
        label,
        data,
        borderColor: palette.color,
        backgroundColor: palette.bg,
        borderWidth: 2,
        pointRadius: history.length > 60 ? 0 : 3,
        pointBackgroundColor: palette.color,
        fill: true,
        tension: 0.4,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 400 },
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: "rgba(15,23,42,0.95)",
          padding: 10,
          titleColor: "#e2e8f0",
          bodyColor: palette.color,
          callbacks: {
            label: ctx => ` ${ctx.parsed.y?.toFixed(1)} ${unit}`,
          },
        },
      },
      scales: {
        x: {
          grid: { color: "rgba(255,255,255,0.04)" },
          ticks: { maxTicksLimit: 8 },
        },
        y: {
          min: 0,
          max: unit === "%" ? 100 : undefined,
          grid: { color: "rgba(255,255,255,0.04)" },
          ticks: {
            callback: v => `${v}${unit}`,
          },
        },
      },
    },
  });
}

/**
 * Renderiza el mini donut de uso de una métrica en las cards.
 */
function renderDonut(canvasId, value, metricKey = "cpu") {
  const canvas = document.getElementById(canvasId);
  if (!canvas) return;

  const palette = PALETTE[metricKey] || PALETTE.cpu;
  destroyChart(canvasId);

  chartInstances[canvasId] = new Chart(canvas, {
    type: "doughnut",
    data: {
      datasets: [{
        data: [value, 100 - value],
        backgroundColor: [palette.color, "rgba(255,255,255,0.05)"],
        borderWidth: 0,
        hoverOffset: 0,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      cutout: "75%",
      animation: { duration: 500 },
      plugins: { legend: { display: false }, tooltip: { enabled: false } },
    },
  });
}

window.MonitorCharts = {
  renderSparkline,
  renderHistoryChart,
  renderDonut,
  destroyChart,
};
