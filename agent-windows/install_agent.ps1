# install_agent.ps1 - Instalación Automatizada del Monitor de Sucursal
# Ejecutar como Administrador

param (
    [string]$BranchID   = "SUC-WIN-001",
    [string]$BranchName = "Sucursal Windows 001",
    [string]$BackendUrl = "https://tu-sitio.azurewebsites.net/api/metrics",
    [string]$Token      = "DEMO_TOKEN_MONITOR_2024"
)

$INSTALL_DIR = "C:\ProgramData\MonitorAgent"

# ── 1. CREAR DIRECTORIOS ──────────────────────────────────────────────────
Write-Host "Configurando directorios..." -ForegroundColor Cyan
if (!(Test-Path $INSTALL_DIR)) { New-Item -ItemType Directory -Path $INSTALL_DIR -Force }
if (!(Test-Path "$INSTALL_DIR\logs")) { New-Item -ItemType Directory -Path "$INSTALL_DIR\logs" -Force }

# ── 2. VERIFICAR/INSTALAR PYTHON ──────────────────────────────────────────
if (!(Get-Command python -ErrorAction SilentlyContinue)) {
    Write-Host "Python no detectado. Descargando instalador silencioso..." -ForegroundColor Yellow
    $url = "https://www.python.org/ftp/python/3.11.5/python-3.11.5-amd64.exe"
    $out = "$env:TEMP\python_installer.exe"
    Invoke-WebRequest -Uri $url -OutFile $out
    Start-Process -FilePath $out -ArgumentList "/quiet InstallAllUsers=1 PrependPath=1" -Wait
    Write-Host "Python instalado." -ForegroundColor Green
}

# ── 3. INSTALAR DEPENDENCIAS ──────────────────────────────────────────────
Write-Host "Instalando librerías necesarias..." -ForegroundColor Cyan
& python -m pip install --upgrade pip
& pip install psutil requests

# ── 4. CREAR ARCHIVO DE CONFIGURACIÓN ─────────────────────────────────────
Write-Host "Creando config.ini..." -ForegroundColor Cyan
$configContent = @"
[agent]
branch_id = $BRANCH_ID
branch_name = $BRANCH_NAME
location = Sucursal Local

[backend]
url = $BACKEND_URL
token = $TOKEN

[intervals]
collect_seconds = 30
"@
$configContent | Out-File -FilePath "$INSTALL_DIR\config.ini" -Encoding utf8

# ── 5. CONFIGURAR TAREA PROGRAMADA (Alternativa a NSSM sin descargas) ─────
Write-Host "Configurando tarea programada para inicio automático..." -ForegroundColor Cyan
$Action = New-ScheduledTaskAction -Execute "python.exe" -Argument "$INSTALL_DIR\monitor_agent.py" -WorkingDirectory $INSTALL_DIR
$Trigger = New-ScheduledTaskTrigger -AtStartup
$Principal = New-ScheduledTaskPrincipal -UserId "SYSTEM" -LogonType ServiceAccount -RunLevel Highest
$Settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)

Register-ScheduledTask -TaskName "MonitorAgent" -Action $Action -Trigger $Trigger -Principal $Principal -Settings $Settings -Force

# ── 6. INICIAR AGENTE ─────────────────────────────────────────────────────
Write-Host "Iniciando agente..." -ForegroundColor Green
Start-ScheduledTask -TaskName "MonitorAgent"

Write-Host "¡Instalación completada con éxito!" -ForegroundColor Cyan
