/**
 * seed_demo.js — Pobla el backend con 80 sucursales de demo
 * Ejecutar: node seed_demo.js
 */

const fetch = (...args) => import('node-fetch').then(({ default: f }) => f(...args));

const BACKEND = "http://127.0.0.1:3000";
const TOKEN = "DEMO_TOKEN_MONITOR_2024";

const CIUDADES = [
  "Quito Norte", "Quito Sur", "Quito Centro", "Guayaquil Sur", "Guayaquil Norte",
  "Guayaquil Centro", "Cuenca", "Ambato", "Manta", "Portoviejo", "Loja", "Ibarra",
  "Santo Domingo", "Riobamba", "Esmeraldas", "Machala", "Babahoyo", "Latacunga",
  "Tulcán", "Quevedo", "Milagro", "Salinas", "Bahía de Caráquez", "Puyo", "Tena",
  "Nueva Loja", "Zamora", "Macas", "El Coca", "Guaranda", "Azogues", "Cañar",
  "Santa Rosa", "Pasaje", "Catamayo", "Catacocha", "Huaquillas", "Naranjal",
  "Daule", "Nobol", "Salitre", "Samborondón", "Durán", "El Triunfo", "Naranjito",
  "La Troncal", "Bucay", "Chunchi", "Pallatanga", "Alausi", "Chambo", "Guano",
  "Penipe", "Alausí", "Píllaro", "Tisaleo", "Mocha", "Patate", "Pelileo", "Cevallos",
  "Quero", "Baños", "Tena Centro", "Archidona", "Carlos Julio", "Loreto", "Orellana",
  "Shushufindi", "Lago Agrio", "General Farfán", "Cuyabeno", "Putumayo",
  "San Lorenzo", "Atacames", "Muisne", "Quinindé", "Rosa Zárate", "Eloy Alfaro",
  "Pedernales", "Jama", "Sucre", "San Vicente"
];

function rnd(min, max) { return Math.random() * (max - min) + min; }
function rndInt(min, max) { return Math.floor(rnd(min, max + 1)); }

function genMetrics(index) {
  // Algunas sucursales tendrán problemas para demo
  const scenario = index % 10;
  let cpu, ram, disk, latency, online = true;

  if (scenario === 0) {
    // Crítico CPU
    cpu = rnd(90, 99); ram = rnd(60, 80); disk = rnd(50, 70); latency = rnd(20, 80);
  } else if (scenario === 1) {
    // RAM crítica
    cpu = rnd(40, 60); ram = rnd(88, 97); disk = rnd(55, 75); latency = rnd(15, 60);
  } else if (scenario === 2) {
    // Disco lleno
    cpu = rnd(30, 55); ram = rnd(50, 70); disk = rnd(88, 97); latency = rnd(10, 50);
  } else if (scenario === 3) {
    // Sin conexión
    online = false; cpu = null; ram = null; disk = null; latency = null;
  } else if (scenario === 4) {
    // Advertencia
    cpu = rnd(78, 89); ram = rnd(75, 88); disk = rnd(70, 85); latency = rnd(80, 160);
  } else {
    // Normal
    cpu = rnd(15, 65); ram = rnd(30, 70); disk = rnd(20, 72); latency = rnd(5, 45);
  }

  const billingRunning = !online ? null : (scenario === 3 || index % 13 === 0) ? 0 : 1;
  const backupFresh = !online ? null : (index % 17 === 0) ? 0 : 1;
  const backupAge = backupFresh === 0 ? rnd(27, 50) : rnd(0.5, 20);

  return {
    cpu_percent: cpu != null ? parseFloat(cpu.toFixed(1)) : null,
    ram: ram != null ? { percent: parseFloat(ram.toFixed(1)), total_gb: 16, used_gb: parseFloat((ram / 100 * 16).toFixed(2)), free_gb: parseFloat((16 - ram / 100 * 16).toFixed(2)) } : {},
    disk_main: disk != null ? { percent: parseFloat(disk.toFixed(1)), total_gb: 500, used_gb: parseFloat((disk / 100 * 500).toFixed(1)), free_gb: parseFloat((500 - disk / 100 * 500).toFixed(1)) } : {},
    latency_ms: latency != null ? parseFloat(latency.toFixed(0)) : null,
    online,
    uptime_seconds: rndInt(3600, 86400 * 120),
    billing_running: billingRunning,
    backup_status: {
      is_fresh: backupFresh === 1,
      latest_file_age_hours: parseFloat(backupAge.toFixed(1)),
      latest_file: backupFresh === 1 ? "backup_2024.bak" : "backup_old.bak",
      latest_file_size_mb: rnd(50, 500).toFixed(1),
    },
    vms: [{ vmid: 100 + index % 5, name: "win-vm-01", status: online ? "running" : "stopped", cpu_percent: parseFloat((cpu * 0.6 || 0).toFixed(1)), ram_used_mb: 2048, ram_total_mb: 4096, uptime_seconds: rndInt(3600, 86400 * 120) }],
  };
}

async function post(url, body, isWindows) {
  const endpoint = isWindows ? "/api/metrics-windows" : "/api/metrics";
  const res = await fetch(`${BACKEND}${endpoint}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Authorization": `Bearer ${TOKEN}` },
    body: JSON.stringify(body),
  });
  return res.status;
}

async function seed() {
  console.log(`Sembrando ${CIUDADES.length} sucursales en ${BACKEND}...`);
  let ok = 0, fail = 0;

  for (let i = 0; i < CIUDADES.length; i++) {
    const id = `SUC-${String(i + 1).padStart(3, "0")}`;
    const name = `Sucursal ${CIUDADES[i]}`;
    const ip = `10.${rndInt(0, 254)}.${rndInt(0, 254)}.${rndInt(2, 253)}`;
    const m = genMetrics(i);

    // Agente Proxmox
    const proxPayload = {
      branch_id: id, branch_name: name,
      location: CIUDADES[i],
      hostname: `proxmox-${id.toLowerCase()}`,
      agent_type: "proxmox",
      timestamp: new Date().toISOString(),
      cpu_percent: m.cpu_percent,
      ram: m.ram,
      disk_main: m.disk_main,
      latency_ms: m.latency_ms,
      online: m.online,
      uptime_seconds: m.uptime_seconds,
      disks: [m.disk_main],
      network: { bytes_sent_mb: rnd(100, 5000).toFixed(1), bytes_recv_mb: rnd(100, 5000).toFixed(1) },
      vms: m.vms,
    };

    // Agente Windows VM
    const winPayload = {
      branch_id: id, branch_name: name,
      location: CIUDADES[i],
      hostname: `winvm-${id.toLowerCase()}`,
      agent_type: "windows_vm",
      timestamp: new Date().toISOString(),
      cpu_percent: m.cpu_percent != null ? parseFloat((m.cpu_percent * 0.7).toFixed(1)) : null,
      ram: m.ram,
      disk_main: m.disk_main,
      latency_ms: m.latency_ms,
      online: m.online,
      uptime_seconds: m.uptime_seconds,
      disks: [],
      billing_app: { running: m.billing_running, pid: m.billing_running ? rndInt(1000, 9999) : null },
      backup_status: m.backup_status,
    };

    try {
      const s1 = await post(BACKEND, proxPayload, false);
      const s2 = await post(BACKEND, winPayload, true);
      if (s1 === 201 && s2 === 201) { ok++; process.stdout.write("."); }
      else { fail++; console.log(`\nFallo ${id}: Proxmox=${s1}, Windows=${s2}`); }
    } catch (e) {
      fail++; console.log(`\nError ${id}: ${e.message}`);
    }

    await new Promise(r => setTimeout(r, 30)); // pequeña pausa
  }

  console.log(`\n\n✓ Completado. OK: ${ok} | Fallos: ${fail}`);
  console.log(`\n🌐 Dashboard: file:///C:/Users/DELL/.gemini/antigravity/scratch/server-monitor/dashboard/index.html`);
  console.log(`   Backend API: http://localhost:3000/api/branches`);
}

seed().catch(console.error);
