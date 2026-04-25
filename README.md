# 🖥️ Sistema de Monitoreo de Sucursales v1.0

Sistema de monitoreo en tiempo real diseñado para supervisar más de 80 sucursales distribuidas, utilizando agentes ligeros en **Proxmox (Hosts Físicos)** y **VMs Windows**. 

![Dashboard Preview](https://via.placeholder.com/800x400?text=Premium+Server+Monitor+Dashboard+Preview)

## 🚀 Características Principales

- **Alto Rendimiento**: Dashboard optimizado con actualización diferencial del DOM (maneja 80+ sucursales sin lag).
- **Monitoreo Híbrido**: Agentes específicos para hosts Proxmox (Linux) y máquinas virtuales Windows.
- **Alertas Inteligentes**: Notificaciones por correo ante caídas o consumo crítico de recursos.
- **Persistencia Robusta**: Base de datos SQLite con optimización WAL para alta concurrencia.
- **Despliegue DevOps**: Listo para Azure App Service con Pipelines de CI/CD automatizados.

## 🏗️ Arquitectura

- **Backend**: Node.js + Express + Socket.io.
- **Base de Datos**: SQLite 3 (mejorada con better-sqlite3).
- **Frontend**: Vanilla JS + CSS3 (Glassmorphism Design).
- **Agentes**: Python 3.x (utilizando `psutil` y `requests`).

---

## 🛠️ Instalación Rápida

### 1. Servidor Backend (Azure App Service)
1. Clona el repositorio.
2. Configura las variables de entorno en un archivo `.env`:
   ```ini
   PORT=3000
   AGENT_TOKEN=tu_token_secreto
   DB_PATH=./data/monitor.db
   ```
3. Instala dependencias e inicia:
   ```bash
   npm install
   npm start
   ```

### 2. Agentes en Sucursales
Cada sucursal requiere la instalación del agente correspondiente.

#### **Host Proxmox (Linux)**
Ejecuta el script automatizado:
```bash
sudo bash agent-proxmox/install_agent_proxmox.sh "ID_SUCURSAL" "NOMBRE"
```

#### **Windows VM**
Ejecuta el script de PowerShell como Administrador:
```powershell
.\agent-windows\install_agent.ps1 -BranchID "ID_SUCURSAL" -BranchName "NOMBRE"
```

---

## 🔗 Despliegue en Azure DevOps

El proyecto incluye un archivo `azure-pipelines.yml` configurado para:
1. Construir el artefacto en un agente privado.
2. Desplegar automáticamente en un **Azure Web App**.
3. Mantener persistencia mediante **Azure File Share** para la base de datos.

---

## 📂 Estructura del Proyecto

```text
├── agent-proxmox/      # Agente para servidores físicos Linux
├── agent-windows/      # Agente para máquinas virtuales Windows
├── backend/            # Servidor API y Lógica de Negocio
│   ├── data/           # Base de datos SQLite
│   └── alerts.js       # Motor de notificaciones
├── dashboard/          # Frontend Web (Single Page App)
├── azure-pipelines.yml # Configuración de CI/CD
└── README.md           # El archivo que estás leyendo
```

## 🤝 Contribuciones
Desarrollado en colaboración con **Antigravity AI**. Las sugerencias y mejoras son bienvenidas a través de Pull Requests.

---
*Optimizado para operaciones críticas de TI y redes de sucursales distribuidas.*
