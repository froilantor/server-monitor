#!/usr/bin/env python3
"""
======================================================
  Monitor Agent — Windows VM
  Empresa: Sistema de Monitoreo de Sucursales
======================================================
Monitorea la VM Windows: CPU, RAM, Disco, estado del
proceso de facturación (JAR Java) y frescura de backups.

Dependencias: pip install psutil requests
Para instalar como servicio: ver install_windows.bat (usa NSSM)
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
from datetime import datetime, timezone, timedelta
from pathlib import Path

try:
    import psutil
    import requests
except ImportError as e:
    print(f"[ERROR] Dependencia faltante: {e}")
    print("Instalar con: pip install psutil requests")
    sys.exit(1)

# ── Logging ─────────────────────────────────────────────────────────────────
LOG_DIR = Path(os.environ.get("PROGRAMDATA", "C:/ProgramData")) / "MonitorAgent" / "logs"
LOG_DIR.mkdir(parents=True, exist_ok=True)

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    handlers=[
        logging.FileHandler(LOG_DIR / "agent.log", encoding="utf-8"),
        logging.StreamHandler(sys.stdout),
    ],
)
log = logging.getLogger("windows-agent")

# ── Config ───────────────────────────────────────────────────────────────────
CONFIG_FILE = Path(__file__).parent / "config.ini"


def load_config():
    cfg = configparser.ConfigParser()
    if not CONFIG_FILE.exists():
        log.error(f"config.ini no encontrado en {CONFIG_FILE}")
        sys.exit(1)
    cfg.read(CONFIG_FILE, encoding="utf-8")
    return cfg


# ── Métricas ─────────────────────────────────────────────────────────────────

def get_cpu_percent():
    return psutil.cpu_percent(interval=1)


def get_ram_metrics():
    mem = psutil.virtual_memory()
    return {
        "total_gb": round(mem.total / (1024 ** 3), 2),
        "used_gb": round(mem.used / (1024 ** 3), 2),
        "free_gb": round(mem.available / (1024 ** 3), 2),
        "percent": mem.percent,
    }


def get_disk_metrics(drives):
    """Métricas de disco para cada letra de unidad Windows."""
    disks = []
    for drive in drives:
        drive = drive.strip().upper().rstrip(":\\") + ":\\"
        try:
            usage = psutil.disk_usage(drive)
            disks.append({
                "drive": drive,
                "total_gb": round(usage.total / (1024 ** 3), 2),
                "used_gb": round(usage.used / (1024 ** 3), 2),
                "free_gb": round(usage.free / (1024 ** 3), 2),
                "percent": usage.percent,
            })
        except Exception as e:
            log.warning(f"No se pudo leer unidad {drive}: {e}")
    return disks


# ── Monitoreo de aplicación ──────────────────────────────────────────────────

def check_billing_process(process_name, jar_path=None):
    """
    Verifica si el proceso de facturación está corriendo.
    Retorna dict con estado y detalles.
    """
    result = {
        "process_name": process_name,
        "running": False,
        "pid": None,
        "cpu_percent": 0,
        "ram_mb": 0,
        "jar_exists": False,
    }

    # Verificar existencia del JAR
    if jar_path:
        result["jar_exists"] = Path(jar_path).exists()

    # Buscar proceso por nombre
    for proc in psutil.process_iter(["pid", "name", "cmdline", "cpu_percent", "memory_info"]):
        try:
            pname = proc.info["name"].lower()
            cmdline = " ".join(proc.info.get("cmdline") or []).lower()

            # Buscar proceso java con el JAR, o simplemente por nombre
            if process_name.lower() in pname:
                if jar_path and jar_path.lower() in cmdline:
                    # Proceso específico del JAR
                    result.update({
                        "running": True,
                        "pid": proc.info["pid"],
                        "cpu_percent": proc.cpu_percent(interval=0.1),
                        "ram_mb": round(proc.info["memory_info"].rss / (1024 ** 2), 2),
                    })
                    break
                elif not jar_path:
                    result.update({
                        "running": True,
                        "pid": proc.info["pid"],
                        "cpu_percent": proc.cpu_percent(interval=0.1),
                        "ram_mb": round(proc.info["memory_info"].rss / (1024 ** 2), 2),
                    })
        except (psutil.NoSuchProcess, psutil.AccessDenied):
            continue

    return result


def check_backup_freshness(backup_path, extensions, max_age_hours):
    """
    Verifica si existe un backup reciente en la carpeta configurada.
    Retorna dict con el archivo más reciente y si está dentro del límite.
    """
    result = {
        "path": backup_path,
        "latest_file": None,
        "latest_file_age_hours": None,
        "latest_file_size_mb": None,
        "is_fresh": False,
        "error": None,
    }

    backup_dir = Path(backup_path)
    if not backup_dir.exists():
        result["error"] = f"Directorio no encontrado: {backup_path}"
        log.warning(result["error"])
        return result

    # Buscar archivos con extensiones configuradas
    exts = [e.strip().lower() for e in extensions.split(",")]
    files = []
    for ext in exts:
        files.extend(backup_dir.rglob(f"*{ext}"))

    if not files:
        result["error"] = f"No se encontraron archivos de backup en {backup_path}"
        return result

    # Ordenar por fecha de modificación descendente
    files.sort(key=lambda f: f.stat().st_mtime, reverse=True)
    latest = files[0]
    stat = latest.stat()

    age_hours = (time.time() - stat.st_mtime) / 3600
    size_mb = round(stat.st_size / (1024 ** 2), 2)

    result.update({
        "latest_file": str(latest.name),
        "latest_file_age_hours": round(age_hours, 2),
        "latest_file_size_mb": size_mb,
        "is_fresh": age_hours <= max_age_hours,
    })

    return result


def ping_host(target, count=3):
    """Ping a un host y retorna latencia promedio en ms."""
    try:
        cmd = ["ping", "-n", str(count), target]
        result = subprocess.run(
            cmd, capture_output=True, text=True, timeout=15, shell=True
        )
        import re
        # Windows: "Promedio = 12ms" o "Average = 12ms"
        match = re.search(
            r"(?:Average|Promedio|Avg)\s*=\s*(\d+)\s*ms",
            result.stdout, re.IGNORECASE
        )
        if match:
            return float(match.group(1))
        return 1.0 if result.returncode == 0 else None
    except Exception as e:
        log.warning(f"Ping a {target} falló: {e}")
        return None


# ── Envío de métricas ─────────────────────────────────────────────────────────

def send_metrics(payload, backend_url, token, retries=3):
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
                log.info(f"✓ Métricas Windows enviadas [{r.status_code}]")
                return True
            else:
                log.warning(f"Backend retornó {r.status_code}: {r.text[:200]}")
        except requests.exceptions.ConnectionError:
            log.warning(f"Intento {attempt}/{retries}: Sin conexión al backend")
        except Exception as e:
            log.warning(f"Intento {attempt}/{retries}: {e}")

        if attempt < retries:
            time.sleep(5)

    log.error("No se pudo enviar métricas Windows")
    return False


# ── Ciclo principal ───────────────────────────────────────────────────────────

def collect_and_send(cfg):
    branch_id = cfg.get("agent", "branch_id")
    branch_name = cfg.get("agent", "branch_name")
    backend_url = cfg.get("backend", "url")
    token = cfg.get("backend", "token")

    billing_process = cfg.get("application", "billing_process_name", fallback="java")
    billing_jar = cfg.get("application", "billing_jar_path", fallback=None)
    backup_path = cfg.get("backup", "backup_path", fallback="C:\\backups")
    backup_exts = cfg.get("backup", "backup_extensions", fallback=".bak,.zip")
    max_backup_age = cfg.getfloat("backup", "max_backup_age_hours", fallback=26)
    drives = cfg.get("disk", "drives", fallback="C").split(",")

    log.info(f"--- Recolectando métricas Windows: {branch_name} ---")

    cpu = get_cpu_percent()
    ram = get_ram_metrics()
    disks = get_disk_metrics(drives)
    billing = check_billing_process(billing_process, billing_jar)
    backup = check_backup_freshness(backup_path, backup_exts, max_backup_age)
    latency = ping_host("8.8.8.8")

    disk_c = next((d for d in disks if "C" in d.get("drive", "").upper()), disks[0] if disks else {})

    payload = {
        "branch_id": branch_id,
        "branch_name": branch_name,
        "agent_type": "windows_vm",
        "hostname": socket.gethostname(),
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "cpu_percent": cpu,
        "ram": ram,
        "disk_main": disk_c,
        "disks": disks,
        "latency_ms": latency,
        "online": latency is not None,
        "uptime_seconds": round(time.time() - psutil.boot_time()),
        "billing_app": billing,
        "backup_status": backup,
    }

    log.info(
        f"  CPU: {cpu}% | RAM: {ram['percent']}% | "
        f"Disco C: {disk_c.get('percent', 0)}% | "
        f"JAR: {'CORRIENDO' if billing['running'] else 'DETENIDO'} | "
        f"Backup: {'OK' if backup['is_fresh'] else 'VENCIDO'}"
    )

    send_metrics(payload, backend_url, token)


def main():
    log.info("=" * 50)
    log.info("  Monitor Agent — Windows VM  ")
    log.info(f"  Python {sys.version.split()[0]} | {platform.node()}")
    log.info("=" * 50)

    cfg = load_config()
    interval = cfg.getint("intervals", "collect_seconds", fallback=30)
    log.info(f"Iniciando ciclo de monitoreo cada {interval} segundos...")

    while True:
        try:
            collect_and_send(cfg)
        except KeyboardInterrupt:
            log.info("Agente detenido.")
            sys.exit(0)
        except Exception as e:
            log.error(f"Error inesperado: {e}", exc_info=True)

        time.sleep(interval)


if __name__ == "__main__":
    main()
