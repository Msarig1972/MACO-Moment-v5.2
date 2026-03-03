@echo off
echo ========================================
echo MACO Moment v5.2 - Setup Script
echo ========================================
echo.

echo Installing dependencies...
call npm install

echo.
echo Creating necessary directories...
if not exist "logs" mkdir logs
if not exist "cache" mkdir cache
if not exist "cache\candles" mkdir cache\candles
if not exist "config" mkdir config

echo.
echo Copying environment template...
if not exist ".env" (
    copy .env.example .env
    echo Created .env file - Please add your API keys!
) else (
    echo .env file already exists
)

echo.
echo Building TypeScript...
call npm run build

echo.
echo ========================================
echo Setup complete!
echo ========================================
echo.
echo Next steps:
echo 1. Edit .env file with your API keys
echo 2. Run: npm start (production) or npm run dev (development)
echo 3. Server will run on port 9000
echo 4. Check health: http://localhost:9000/health
echo.
pause
