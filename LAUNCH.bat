@echo off
title Solar System Explorer Server
cd /d "%~dp0"
echo Starting 3D Solar System Explorer on http://localhost:5173 ...
start "" "http://localhost:5173"
python server.py
if errorlevel 1 (
  echo Python was not found on PATH. Trying py launcher...
  py server.py
)
pause
