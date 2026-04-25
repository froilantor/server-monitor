#!/bin/bash
# ============================================================
#  Instalador del Agente de Monitoreo — Proxmox Host (Linux)
#  Instala el agente como servicio systemd
# ============================================================
set -e

AGENT_DIR="/opt/monitor-agent-proxmox"
SERVICE_NAME="monitor-agent-proxmox"
PYTHON_BIN=$(which python3)

echo "======================================================"
echo "  Instalador Monitor Agent — Proxmox"
echo "======================================================"

# Verificar root
if [ "$EUID" -ne 0 ]; then
    echo "[ERROR] Ejecutar como root: sudo bash install_linux.sh"
    exit 1
fi

# Instalar dependencias Python (via apt para compatibilidad con Proxmox/Debian)
echo "[1/4] Instalando dependencias Python..."
apt-get install -y python3-psutil python3-requests python3-urllib3

# Copiar archivos del agente
echo "[2/4] Copiando archivos a $AGENT_DIR..."
mkdir -p "$AGENT_DIR"
cp monitor_agent.py "$AGENT_DIR/"
cp config.ini "$AGENT_DIR/"
chmod 600 "$AGENT_DIR/config.ini"  # proteger token
chmod +x "$AGENT_DIR/monitor_agent.py"

# Crear servicio systemd
echo "[3/4] Creando servicio systemd '$SERVICE_NAME'..."
cat > /etc/systemd/system/${SERVICE_NAME}.service << EOF
[Unit]
Description=Monitor Agent — Proxmox Host
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
ExecStart=$PYTHON_BIN $AGENT_DIR/monitor_agent.py
WorkingDirectory=$AGENT_DIR
Restart=always
RestartSec=10
StandardOutput=journal
StandardError=journal
SyslogIdentifier=$SERVICE_NAME

[Install]
WantedBy=multi-user.target
EOF

# Habilitar e iniciar
echo "[4/4] Habilitando e iniciando servicio..."
systemctl daemon-reload
systemctl enable "$SERVICE_NAME"
systemctl start "$SERVICE_NAME"

echo ""
echo "✓ Agente instalado y corriendo."
echo ""
echo "Comandos útiles:"
echo "  Ver estado:  systemctl status $SERVICE_NAME"
echo "  Ver logs:    journalctl -u $SERVICE_NAME -f"
echo "  Reiniciar:   systemctl restart $SERVICE_NAME"
echo "  Detener:     systemctl stop $SERVICE_NAME"
echo ""
echo "IMPORTANTE: Editar /opt/monitor-agent-proxmox/config.ini"
echo "            con el branch_id, nombre y token correctos."
