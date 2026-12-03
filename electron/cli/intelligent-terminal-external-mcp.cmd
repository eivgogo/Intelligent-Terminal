@echo off
setlocal

set "SCRIPT_DIR=%~dp0"
set "SERVER_SCRIPT=%SCRIPT_DIR%..\mcp\intelligent-terminal-external-mcp-server.cjs"
set "APP_EXE="

if defined INTELLIGENT_TERMINAL_CLI_ELECTRON_EXEC_PATH if exist "%INTELLIGENT_TERMINAL_CLI_ELECTRON_EXEC_PATH%" set "APP_EXE=%INTELLIGENT_TERMINAL_CLI_ELECTRON_EXEC_PATH%"
if not defined APP_EXE if exist "%SCRIPT_DIR%..\..\..\..\Intelligent Terminal.exe" set "APP_EXE=%SCRIPT_DIR%..\..\..\..\Intelligent Terminal.exe"
if not defined APP_EXE if exist "%SCRIPT_DIR%..\..\..\..\intelligent-terminal.exe" set "APP_EXE=%SCRIPT_DIR%..\..\..\..\intelligent-terminal.exe"

if defined APP_EXE (
  set "ELECTRON_RUN_AS_NODE=1"
  "%APP_EXE%" "%SERVER_SCRIPT%" %*
  exit /b %ERRORLEVEL%
)

where node >nul 2>nul
if not errorlevel 1 (
  node "%SERVER_SCRIPT%" %*
  exit /b %ERRORLEVEL%
)

echo Failed to locate the bundled Intelligent Terminal runtime for intelligent-terminal-external-mcp. 1>&2
exit /b 1
