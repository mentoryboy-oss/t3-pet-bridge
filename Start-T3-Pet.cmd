@echo off
setlocal
"%~dp0runtime\node.exe" "%~dp0src\launch.mjs"
if errorlevel 1 pause
