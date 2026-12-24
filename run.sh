#!/usr/bin/env bash
# Starts the backend (port 8000) and the frontend dev server (port 5173).
set -e
cd "$(dirname "$0")"
(cd backend && uvicorn coresync.api.main:app --port 8000) &
(cd frontend && npm run dev)
