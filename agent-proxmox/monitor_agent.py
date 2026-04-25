#!/usr/bin/env python3
"""
======================================================
  Monitor Agent — Proxmox Host
  Empresa: Sistema de Monitoreo de Sucursales
======================================================
Recolecta métricas del servidor Proxmox (CPU, RAM, Disco, Red)
y las envía al backend central via HTTP cada N segundos.

Dependencias: pip install psutil requests urllib3
Para instalar como servicio: ver install_linux.sh
"""

import os
import sys
import time
import json
import logging
import configparser
import subprocess
import socket
import platform
from datetime import datetime, timezone
from pathlib import Path

try:
    import psutil
    import requests
    import urllib3
    urllib3.disable_warnings(urllib3.exceptions.InsecureRequestWarning)
except ImportError as e:
    print(f"[ERROR] Dependencia faltante: {e}")
    print("Instalar con: pip3 install psutil requests urllib3")
    sys.exit(1)

# ── Configuración de logging ────────────────────────────────────────────────
LOG_DIR = Path("/var/log/monitor-agent")
LOG_DIR.mkdir(parents=True, exist_ok=True)

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    handlers=[
        logging.FileHandler(LOG_DIR / "agent.log"),
        logging.StreamHandler(sys.stdout),
    ],
)
log = logging.getLogger("proxmox-agent")

# ── Carga de configuración ─────────────────────────────────────────────────
CONFIG_FILE = Path(__file__).parent / "config.ini"


def load_config():
    cfg = configparser.ConfigParser()
    if not CONFIG_FILE.exists():
        log.error(f"config.ini no encontrado en {CONFIG_FILE}")
        sys.exit(1)
    cfg.read(CONFIG_FILE)
    return cfg


# ── Métricas del sistema ────────────────────────────────────────────────────

def get_cpu_percent():
    """Porcentaje de uso de CPU (promedio de todos los núcleos)."""
    return psutil.cpu_percent(interval=1)


def get_ram_metrics():
    """Métricas de RAM: total, usado, libre, porcentaje."""
    mem = psutil.virtual_memory()
    return {
        "total_gb": round(mem.total / (1024 ** 3), 2),
        "used_gb": round(mem.used / (1024 ** 3), 2),
        "free_gb": round(mem.available / (1024 ** 3), 2),
        "percent": mem.percent,
    }


def get_disk_metrics(mount_points):
    """Métricas de disco para cada punto de montaje configurado."""
    disks = []
    for mp in mount_points:
        mp = mp.strip()
        try:
            usage = psutil.disk_usage(mp)
            disks.append({
                "mount": mp,
                "total_gb": round(usage.total / (1024 ** 3), 2),
                "used_gb": round(usage.used / (1024 ** 3), 2),
                "free_gb": round(usage.free / (1024 ** 3), 2),
                "percent": usage.percent,
            })
        except Exception as e:
            log.warning(f"No se pudo leer disco {mp}: {e}")
    return disks


def get_network_metrics():
    """Estadísticas de red: bytes enviados/recibidos desde el arranque."""
    net = psutil.net_io_counters()
    return {
        "bytes_sent_mb": round(net.bytes_sent / (1024 ** 2), 2),
        "bytes_recv_mb": round(net.bytes_recv / (1024 ** 2), 2),
    }


def ping_host(target, count=3):
    """
    Hace ping a target y retorna latencia promedio en ms.
    Retorna None si no hay conectividad.
    """
    try:
        if platform.system().lower() == "windows":
            cmd = ["ping", "-n", str(count), target]
        else:
            cmd = ["ping", "-c", str(count), "-W", "2", target]

        result = subprocess.run(
            cmd, capture_output=True, text=True, timeout=10
        )
        output = result.stdout

        # Parsear latencia promedio
        for line in output.split("\n"):
            line_lower = line.lower()
            if "avg" in line_lower or "media" in line_lower or "promedio" in line_lower:
                # Linux: rtt min/avg/max/mdev = X/Y/Z/W ms
                parts = line.split("=")
                if len(parts) > 1:
                    avg = parts[-1].strip().split("/")
                    if len(avg) >= 2:
                        return round(float(avg[1]), 2)
            if "tiempo" in line_lower and "ms" in line_lower:
                # Windows
                import re
                match = re.search(r"Tiempo\s*=\s*(\d+)\s*ms", line, re.IGNORECASE)
                if match:
                    return float(match.group(1))

        # Si ping tuvo exit code 0 pero no parseamos, retornar valor genérico
        if result.returncode == 0:
            return 1.0
        return None
    except Exception as e:
        log.warning(f"Ping a {target} falló: {e}")
        return None


def get_uptime_seconds():
    """Segundos desde el arranque del sistema."""
    return round(time.time() - psutil.boot_time())


# ── Proxmox API (opcional) ──────────────────────────────────────────────────

def get_proxmox_vms(cfg):
    """
    Consulta la API de Proxmox para obtener estado de VMs.
    Retorna lista de VMs con estado, CPU y RAM.
    """
    if not cfg.getboolean("proxmox", "use_proxmox_api", fallback=False):
        return []

    host = cfg.get("proxmox", "proxmox_host", fallback="localhost")
    port = cfg.get("proxmox", "proxmox_port", fallback="8006")
    user = cfg.get("proxmox", "proxmox_user", fallback="monitor@pam")
    token_name = cfg.get("proxmox", "proxmox_token_name", fallback="monitoring")
    token_value = cfg.get("proxmox", "proxmox_token_value", fallback="")
    verify_ssl = cfg.getboolean("proxmox", "verify_ssl", fallback=False)

    if not token_value or token_value == "PROXMOX_TOKEN_AQUI":
        log.debug("Token de Proxmox no configurado, saltando consulta de VMs")
        return []

    base_url = f"https://{host}:{port}/api2/json"
    headers = {
        "Authorization": f"PVEAPIToken={user}!{token_name}={token_value}"
    }

    vms = []
    try:
        # Obtener nodos
        r = requests.get(f"{base_url}/nodes", headers=headers,
                         verify=verify_ssl, timeout=5)
        if r.status_code != 200:
            log.warning(f"Proxmox API retornó {r.status_code}")
            return []

        nodes = r.json().get("data", [])
        for node in nodes:
            node_name = node["node"]
            # Obtener VMs del nodo
            r2 = requests.get(
                f"{base_url}/nodes/{node_name}/qemu",
                headers=headers, verify=verify_ssl, timeout=5
            )
            if r2.status_code == 200:
                for vm in r2.json().get("data", []):
                    vms.append({
                        "vmid": vm.get("vmid"),
                        "name": vm.get("name", f"vm-{vm.get('vmid')}"),
                        "status": vm.get("status"),  # running / stopped
                        "cpu_percent": round(vm.get("cpu", 0) * 100, 2),
                        "ram_used_mb": round(vm.get("mem", 0) / (1024 ** 2), 2),
                        "ram_total_mb": round(vm.get("maxmem", 0) / (1024 ** 2), 2),
                        "uptime_seconds": vm.get("uptime", 0),
                    })
    except Exception as e:
        log.warning(f"Error consultando Proxmox API: {e}")

    return vms


# ── Envío de métricas ───────────────────────────────────────────────────────

def send_metrics(payload, backend_url, token, retries=3):
    """Envía las métricas al backend con reintentos."""
    headers = {
        "Content-Type": "application/json",
        "Authorization": f"Bearer {token}",
    }
    for attempt in range(1, retries + 1):
        try:
            r = requests.post(
                backend_url, json=payload, headers=headers,
                timeout=10, verify=False
            )
            if r.status_code in (200, 201):
                log.info(f"✓ Métricas enviadas correctamente [{r.status_code}]")
                return True
            else:
                log.warning(f"Backend retornó {r.status_code}: {r.text[:200]}")
        except requests.exceptions.ConnectionError:
            log.warning(f"Intento {attempt}/{retries}: No se pudo conectar al backend")
        except Exception as e:
            log.warning(f"Intento {attempt}/{retries}: Error al enviar: {e}")

        if attempt < retries:
            time.sleep(5)

    log.error("No se pudo enviar métricas después de todos los reintentos")
    return False


# ── Ciclo principal ─────────────────────────────────────────────────────────

def collect_and_send(cfg):
    """Recolecta todas las métricas y las envía al backend."""
    branch_id = cfg.get("agent", "branch_id")
    branch_name = cfg.get("agent", "branch_name")
    location = cfg.get("agent", "location", fallback="")
    backend_url = cfg.get("backend", "url")
    token = cfg.get("backend", "token")
    ping_target = cfg.get("network", "ping_target", fallback="8.8.8.8")
    ping_count = cfg.getint("network", "ping_count", fallback=3)
    mount_points = cfg.get("disk", "mount_points", fallback="/").split(",")

    log.info(f"--- Recolectando métricas: {branch_name} ({branch_id}) ---")

    cpu = get_cpu_percent()
    ram = get_ram_metrics()
    disks = get_disk_metrics(mount_points)
    net = get_network_metrics()
    latency = ping_host(ping_target, ping_count)
    uptime = get_uptime_seconds()
    vms = get_proxmox_vms(cfg)

    # Disco principal (primer mount point)
    disk_main = disks[0] if disks else {"percent": 0, "used_gb": 0, "total_gb": 0}

    payload = {
        "branch_id": branch_id,
        "branch_name": branch_name,
        "location": location,
        "agent_type": "proxmox",
        "hostname": socket.gethostname(),
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "cpu_percent": cpu,
        "ram": ram,
        "disk_main": disk_main,
        "disks": disks,
        "network": net,
        "latency_ms": latency,
        "online": latency is not None,
        "uptime_seconds": uptime,
        "vms": vms,
    }

    log.info(
        f"  CPU: {cpu}% | RAM: {ram['percent']}% | "
        f"Disco: {disk_main['percent']}% | "
        f"Latencia: {latency}ms | VMs: {len(vms)}"
    )

    send_metrics(payload, backend_url, token)


def main():
    log.info("=" * 50)
    log.info("  Monitor Agent — Proxmox Host  ")
    log.info(f"  Python {sys.version.split()[0]} | {platform.node()}")
    log.info("=" * 50)

    cfg = load_config()
    interval = cfg.getint("intervals", "collect_seconds", fallback=30)

    log.info(f"Iniciando ciclo de monitoreo cada {interval} segundos...")

    while True:
        try:
            collect_and_send(cfg)
        except KeyboardInterrupt:
            log.info("Agente detenido por el usuario.")
            sys.exit(0)
        except Exception as e:
            log.error(f"Error inesperado en el ciclo: {e}", exc_info=True)

        time.sleep(interval)


if __name__ == "__main__":
    main()
