@echo off
:: ============================================================
::  Instalador del Agente — Windows VM
::  Usa NSSM (Non-Sucking Service Manager) para instalar
::  el agente Python como servicio de Windows
:: ============================================================
setlocal

set AGENT_DIR=C:\MonitorAgent-Windows
set SERVICE_NAME=MonitorAgentWindows
set NSSM_URL=https://nssm.cc/release/nssm-2.24.zip
set PYTHON_EXE=python

echo ======================================================
echo   Instalador Monitor Agent -- Windows VM
echo ======================================================

:: Verificar Python
%PYTHON_EXE% --version >nul 2>&1
if %ERRORLEVEL% NEQ 0 (
    echo [ERROR] Python no encontrado. Instalar desde https://python.org
    pause
    exit /b 1
)

:: Instalar dependencias
echo [1/4] Instalando dependencias Python...
%PYTHON_EXE% -m pip install --quiet psutil requests

:: Copiar archivos
echo [2/4] Copiando archivos a %AGENT_DIR% ...
if not exist "%AGENT_DIR%" mkdir "%AGENT_DIR%"
copy /Y monitor_agent.py "%AGENT_DIR%\"
copy /Y config.ini "%AGENT_DIR%\"

:: Descargar NSSM si no existe
echo [3/4] Verificando NSSM...
if not exist "%AGENT_DIR%\nssm.exe" (
    echo Descargando NSSM...
    powershell -Command "Invoke-WebRequest -Uri '%NSSM_URL%' -OutFile '%TEMP%\nssm.zip'"
    powershell -Command "Expand-Archive -Path '%TEMP%\nssm.zip' -DestinationPath '%TEMP%\nssm' -Force"
    copy /Y "%TEMP%\nssm\nssm-2.24\win64\nssm.exe" "%AGENT_DIR%\nssm.exe"
)

:: Instalar servicio con NSSM
echo [4/4] Registrando servicio Windows...
"%AGENT_DIR%\nssm.exe" install %SERVICE_NAME% %PYTHON_EXE% "%AGENT_DIR%\monitor_agent.py"
"%AGENT_DIR%\nssm.exe" set %SERVICE_NAME% AppDirectory %AGENT_DIR%
"%AGENT_DIR%\nssm.exe" set %SERVICE_NAME% Description "Monitor Agent - Monitoreo de sucursal"
"%AGENT_DIR%\nssm.exe" set %SERVICE_NAME% Start SERVICE_AUTO_START
"%AGENT_DIR%\nssm.exe" set %SERVICE_NAME% AppStdout "%AGENT_DIR%\logs\agent.log"
"%AGENT_DIR%\nssm.exe" set %SERVICE_NAME% AppStderr "%AGENT_DIR%\logs\agent_err.log"

:: Iniciar servicio
net start %SERVICE_NAME%

echo.
echo Agente instalado y corriendo como servicio de Windows.
echo.
echo Comandos utiles:
echo   Ver estado: sc query %SERVICE_NAME%
echo   Detener:    net stop %SERVICE_NAME%
echo   Iniciar:    net start %SERVICE_NAME%
echo   Config:     %AGENT_DIR%\config.ini
echo.
echo IMPORTANTE: Editar %AGENT_DIR%\config.ini con el
echo             branch_id, nombre y token correctos.
pause
