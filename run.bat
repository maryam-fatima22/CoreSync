@echo off
start "CoreSync backend" cmd /k "cd backend && uvicorn coresync.api.main:app --port 8000"
cd frontend && npm run dev
