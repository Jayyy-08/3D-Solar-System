@echo off
setlocal enabledelayedexpansion
cd /d "%~dp0"

for /f %%I in ('powershell -NoProfile -Command "Get-Date -Format yyyyMMdd-HHmm"') do set "TS=%%I"
if not defined TS (
  echo [ERROR] Could not compute timestamp via PowerShell.
  pause
  exit /b 1
)

set "DEST=%~dp0..\backups\solar-system-3d-%TS%"
echo Creating backup snapshot at:
echo   %DEST%
echo.

if not exist "%~dp0..\backups" mkdir "%~dp0..\backups"

robocopy "%~dp0." "%DEST%" /E /XD node_modules dist .git .vite backup backups /XF *.log Thumbs.db .DS_Store /NFL /NDL /NJH /NJS /NP
set "RC=%ERRORLEVEL%"

if %RC% GEQ 8 (
  echo.
  echo [ERROR] Backup failed with robocopy exit code %RC%.
  pause
  exit /b %RC%
)

echo.
echo [OK] Backup completed successfully:
echo   %DEST%
pause
