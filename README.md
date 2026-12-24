# CoreSync

**An Interactive Multicore Processor, Cache Coherence and Performance Simulator**
CS-339 Computer Architecture

CoreSync is a functional multicore simulator, not a dashboard. A Python
discrete-event engine simulates 1–8 in-order cores, each with a private L1
cache, plus a shared inclusive L2, main memory and a snooping bus running real
MSI or MESI coherence. A React frontend visualises the engine's state and event
stream over WebSockets. The frontend never invents or simulates processor events.

## Quick start

Requirements: Python 3.10+ and Node 18+.

```bash
# 1. Backend
cd backend
python -m pip install -r requirements.txt
python -m uvicorn coresync.api.main:app --port 8000

# 2. Frontend (development, in a second terminal)
cd frontend
npm install          # re-run after updating: bundles Inter + JetBrains Mono fonts
npm run dev          # http://localhost:5173  (proxies /api and /ws to :8000)
```

**Single-server mode:** run `npm run build` in `frontend/`. FastAPI then
serves the built UI at http://localhost:8000 as well.

Interactive API docs (Swagger) are at http://localhost:8000/docs.

### Tests

```bash
cd backend
python -m pytest -q        # 112 tests: unit, integration, API/WebSocket
```

## Project layout

```
backend/
  coresync/engine/          pure simulation engine (no web dependencies besides pydantic)
    config.py               ProcessorConfig / CacheConfig + validation
    cache.py                set-associative cache, LRU / FIFO / seeded RANDOM
    coherence.py            MSI & MESI as data tables (processor + snoop rules)
    memory.py               main memory (sparse word store)
    simulator.py            discrete-event controller, clock, cores, bus, hierarchy
    scheduler.py            static & dynamic schedulers
    sync.py                 lock wait-queues, barriers, critical-section audit
    events.py               typed event records + event manager
    metrics.py              performance metrics from counters
    workload.py             workload model, assembly parser, generators
    lab.py                  synchronisation experiments and parameter sweeps
  coresync/api/
    main.py                 FastAPI REST endpoints + /ws WebSocket
    session.py              live session runner (real-time pacing), experiment store
  tests/                    pytest suite
frontend/src/
  store.tsx                 WebSocket client; all live state comes from here
  api.ts, types.ts          typed REST client mirroring the Pydantic models
  components/               Architecture (React Flow), charts (Recharts), sim widgets
  pages/                    the 11 modules
docs/DESIGN.md              architecture decisions, timing model, assumptions, limitations
```

## Modules

| # | Module | What is real |
|---|--------|--------------|
| 1 | Overview | All tiles and charts come from backend metrics; quick-start presets |
| 2 | Processor Designer | Validated config with a live React Flow topology; click components to inspect them |
| 3 | Workload Manager | 8 generators plus an editable assembly language (COMPUTE/READ/WRITE/LOCK/UNLOCK/ATOMIC_ADD/BARRIER) with dependencies |
| 4 | Live Simulation | Run / pause / resume / step-cycle / step-event / finish / reset / speed; event stream; selecting an event highlights its components |
| 5 | Cache Coherence | MSI ↔ MESI switch; state diagram drawn from the backend transition table with observed counts; per-core line states; line tracing; protocol comparison |
| 6 | Memory Hierarchy | Cache contents (set/way/state/data), hit/miss, utilisation, access history, memory traffic, latency model |
| 7 | Task Scheduler | Gantt charts (activity and task placement), per-core allocation, static vs dynamic comparison |
| 8 | Synchronization Lab | Race (counts lost updates and the writes that caused them), mutex (proves no overlapping critical sections), atomic, false sharing vs padded |
| 9 | Performance Analyzer | Every required metric; sweeps over cores, protocol, scheduler, L1 size/latency, L2 latency, memory latency, workload type |
| 10 | Event Inspector | Filtered queries over the full event log, all event fields, component highlighting |
| 11 | Experiment Library | Save (re-simulated deterministically), open, duplicate, delete, multi-select compare |

See **docs/DESIGN.md** for the timing model, event ordering, the inclusive-L2
decision, metric definitions, assumptions and limitations.

## Learning features

- **Entry screen** (`#/`) with resume card, then the 11-module lab with a collapsible sidebar.
- **Guided Learning** (`#/learn`): 6 paths, 24 lessons, each staged
  Discover → Predict → Experiment → Understand. Every Experiment step calls
  the real backend (probe sandbox, Sync Lab or sweep) and the answer is derived
  from the returned results, never hardcoded. Progress is kept in the browser.
- **Learning Mode** (sidebar toggle): event rows and details gain plain-language
  "what happened / why" explanations generated from the actual event fields.

## API additions (redesign)

| Endpoint | Purpose |
|---|---|
| `POST /api/probe/reset` | New sandbox `{protocol?, num_cores?}` using the current config |
| `POST /api/probe/access` | Inject one `{core, op, address, value?}` access; returns path hops, bus ops, before/after line states, latency |
| `GET /api/probe/state?address=` | Sandbox metrics, dirty lines and the full state of one line |
| `GET /api/probe/cache/{name}` | Contents of a sandbox cache |
| `GET /api/probe/transitions` | Observed protocol transitions in the sandbox |
| `POST /api/experiments/{id}/duplicate` | Copy a saved experiment |

The probe sandbox is the same `Simulator` class driven one access at a time
(see `engine/probe.py`). Scheduler sweep rows now also include `tasks`, the real
task spans used for the Gantt replay. All original endpoints are unchanged.
