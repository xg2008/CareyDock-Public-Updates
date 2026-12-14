@echo off
cd /d "%~dp0"
node --disable-warning=ExperimentalWarning "_hub\src\server.mjs"
if errorlevel 1 pause
