@echo off
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Install it from https://nodejs.org and run this file again.
  pause
  exit /b 1
)

if not exist "node_modules\qrcode\package.json" (
  echo Installing Jai Paul Salon dependencies...
  call npm install --no-audit --no-fund
  if errorlevel 1 (
    echo npm install failed. Run "npm install" in this folder and check the error above.
    pause
    exit /b 1
  )
)

start "Jai Paul Salon server" /min /D "%~dp0" cmd /c "node server.js"
timeout /t 2 /nobreak >nul
start "" "http://localhost:3000/staff"

echo.
echo Jai Paul Salon is running in the minimized "Jai Paul Salon server" window.
echo   Customer site : http://localhost:3000/
echo   Staff console : http://localhost:3000/staff   (demo PIN 2580)
echo   QR poster     : http://localhost:3000/poster
echo.
echo Keep the server window open while phones use the site. Close it to stop the server.
timeout /t 6 >nul
endlocal
