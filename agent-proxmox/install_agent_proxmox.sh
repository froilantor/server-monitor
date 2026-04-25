#!/bin/bash
# install_agent_proxmox.sh - Instalación Automatizada para Host Proxmox (Debian)
# Ejecutar como root: sudo bash install_agent_proxmox.sh

# ── CONFIGURACIÓN DINÁMICA (Argumentos) ──────────────────────────────────
# Uso: sudo bash install_agent_proxmox.sh "ID" "NOMBRE" "URL" "TOKEN"
BRANCH_ID="${1:-SUC-PROX-01}"
BRANCH_NAME="${2:-Sucursal Proxmox 01}"
BACKEND_URL="${3:-https://tu-sitio.azurewebsites.net/api/metrics}"
TOKEN="${4:-DEMO_TOKEN_MONITOR_2024}"
INSTALL_DIR="/opt/monitor-agent"

echo "--- Iniciando instalación de Agente Monitor en Proxmox ---"

# ── 1. INSTALAR DEPENDENCIAS DE SISTEMA ────────────────────────────────────
echo "[1/5] Instalando dependencias (python3, pip)..."
apt-get update && apt-get install -y python3 python3-pip python3-requests python3-psutil

# ── 2. CREAR DIRECTORIOS ──────────────────────────────────────────────────
echo "[2/5] Creando directorios en $INSTALL_DIR..."
mkdir -p $INSTALL_DIR/logs

# ── 3. CREAR ARCHIVO DE CONFIGURACIÓN ─────────────────────────────────────
echo "[3/5] Generando config.ini..."
cat <<EOF > $INSTALL_DIR/config.ini
[agent]
branch_id = $BRANCH_ID
branch_name = $BRANCH_NAME
location = Host Proxmox

[backend]
url = $BACKEND_URL
token = $TOKEN

[intervals]
collect_seconds = 30
EOF

# ── 4. CONFIGURAR SERVICIO SYSTEMD ────────────────────────────────────────
echo "[4/5] Configurando servicio systemd..."
cat <<EOF > /etc/systemd/system/monitor-agent.service
[Unit]
Description=Monitor de Sucursal Proxmox Agent
After=network.target

[Service]
Type=simple
User=root
WorkingDirectory=$INSTALL_DIR
ExecStart=/usr/bin/python3 $INSTALL_DIR/monitor_agent.py
Restart=always
RestartSec=10
StandardOutput=append:$INSTALL_DIR/logs/agent.log
StandardError=append:$INSTALL_DIR/logs/agent.log

[Install]
WantedBy=multi-user.target
EOF

# ── 5. ACTIVAR Y ARRANCAR ──────────────────────────────────────────────────
echo "[5/5] Activando servicio..."
systemctl daemon-reload
systemctl enable monitor-agent
systemctl restart monitor-agent

echo "--- ¡Instalación completada! ---"
echo "Puedes ver los logs con: journalctl -u monitor-agent -f"
