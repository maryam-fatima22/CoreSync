"""CoreSync FastAPI application.

REST endpoints control and inspect the simulation; /ws streams live state and
events. The frontend never simulates anything itself.
"""
from __future__ import annotations

import os
from pathlib import Path
from typing import Literal, Optional

from fastapi import FastAPI, HTTPException, Query, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from ..engine.coherence import PROTOCOLS, get_protocol
from ..engine.config import ProcessorConfig
from ..engine.lab import SweepRequest, SyncLabRequest, run_sweep, run_sync_lab
from ..engine.probe import ProbeSession
from ..engine.workload import (CATEGORY_INFO, GeneratorParams, Workload, generate_workload, parse_workload_text,
                               workload_to_text)
from .session import ExperimentStore, Session

DATA_DIR = Path(os.environ.get("CORESYNC_DATA", Path(__file__).resolve().parents[2] / "data"))

app = FastAPI(title="CoreSync API", version="1.0.0",
              description="Interactive multicore processor, cache coherence and performance simulator")
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])

session = Session()
store = ExperimentStore(DATA_DIR / "experiments.json")


@app.exception_handler(ValueError)
async def value_error_handler(_req: Request, exc: ValueError):
    return JSONResponse(status_code=400, content={"detail": str(exc)})


# ====================================================================== models
class InitRequest(BaseModel):
    config: Optional[ProcessorConfig] = None
    workload: Optional[Workload] = None


class RunRequest(BaseModel):
    speed: Optional[int] = Field(None, ge=0, le=1_000_000, description="Simulated cycles per second; 0 = maximum")


class StepRequest(BaseModel):
    mode: Literal["cycle", "event"] = "cycle"
    count: int = Field(1, ge=1, le=100_000)


class RunToRequest(BaseModel):
    cycle: int = Field(..., ge=0)


class ParseRequest(BaseModel):
    text: str
    name: str = "Custom workload"


class SaveExperimentRequest(BaseModel):
    name: str = ""
    notes: str = ""


class CompareRequest(BaseModel):
    ids: list[str] = Field(..., min_length=1, max_length=8)


def topology(cfg: ProcessorConfig) -> dict:
    """Component list for the architecture diagram (derived from the configuration)."""
    nodes = [{"id": f"core-{i}", "type": "core", "core": i} for i in range(cfg.num_cores)]
    nodes += [{"id": f"l1-{i}", "type": "l1", "core": i, "config": cfg.l1.model_dump()} for i in range(cfg.num_cores)]
    nodes += [{"id": "bus", "type": "bus", "bus_delay": cfg.bus_delay},
              {"id": "coherence", "type": "coherence", "protocol": cfg.protocol},
              {"id": "l2", "type": "l2", "config": cfg.l2.model_dump()},
              {"id": "memory", "type": "memory", "latency": cfg.memory_latency, "occupancy": cfg.memory_occupancy}]
    edges = [{"source": f"core-{i}", "target": f"l1-{i}"} for i in range(cfg.num_cores)]
    edges += [{"source": f"l1-{i}", "target": "bus"} for i in range(cfg.num_cores)]
    edges += [{"source": "bus", "target": "coherence"}, {"source": "bus", "target": "l2"}, {"source": "l2", "target": "memory"}]
    return {"nodes": nodes, "edges": edges}


def config_response() -> dict:
    return {"config": session.config.model_dump(), "warnings": session.config.warnings(), "topology": topology(session.config)}


# ====================================================================== config
@app.get("/api/health")
def health():
    return {"ok": True, "status": session.sim.status}


@app.get("/api/config")
def get_config():
    return config_response()


@app.put("/api/config")
async def put_config(cfg: ProcessorConfig):
    await session.set_config(cfg)
    return config_response()


@app.post("/api/config/validate")
def validate_config(cfg: ProcessorConfig):
    return {"config": cfg.model_dump(), "warnings": cfg.warnings(), "topology": topology(cfg)}


# ====================================================================== workloads
@app.get("/api/workloads/categories")
def categories():
    return [{"id": k, "description": v} for k, v in CATEGORY_INFO.items()]


@app.post("/api/workloads/generate")
def gen_workload(p: GeneratorParams):
    w = generate_workload(p)
    return {"workload": w.model_dump(), "text": workload_to_text(w), "warnings": w.warnings(session.config.num_cores)}


@app.post("/api/workloads/parse")
def parse_workload(req: ParseRequest):
    w = parse_workload_text(req.text, req.name)
    return {"workload": w.model_dump(), "text": workload_to_text(w), "warnings": w.warnings(session.config.num_cores)}


@app.get("/api/workload")
def get_workload():
    w = session.workload
    return {"workload": w.model_dump(), "text": workload_to_text(w), "warnings": w.warnings(session.config.num_cores)}


@app.put("/api/workload")
async def put_workload(w: Workload):
    await session.set_workload(w)
    return get_workload()


# ====================================================================== simulation control
@app.post("/api/simulation/init")
async def sim_init(req: InitRequest):
    if req.config is not None:
        session.config = req.config
    if req.workload is not None:
        session.workload = req.workload
    await session.reset()
    return session.state()


@app.post("/api/simulation/run")
async def sim_run(req: RunRequest):
    await session.run(req.speed)
    return session.state()


@app.post("/api/simulation/pause")
async def sim_pause():
    await session.pause()
    await session.broadcast()
    return session.state()


@app.post("/api/simulation/resume")
async def sim_resume():
    await session.run()
    return session.state()


@app.post("/api/simulation/step")
async def sim_step(req: StepRequest):
    await session.step(req.mode, req.count)
    return session.state()


@app.post("/api/simulation/run-to")
async def sim_run_to(req: RunToRequest):
    await session.run_to(req.cycle)
    return session.state()


@app.post("/api/simulation/complete")
async def sim_complete():
    await session.pause()
    session.sim.run()
    await session.broadcast()
    return session.state()


@app.post("/api/simulation/reset")
async def sim_reset():
    await session.reset()
    return session.state()


@app.put("/api/simulation/speed")
async def sim_speed(req: RunRequest):
    session.speed = req.speed if req.speed is not None else session.speed
    await session.broadcast()
    return {"speed": session.speed}


@app.get("/api/simulation/state")
def sim_state():
    return session.state()


# ====================================================================== inspection
@app.get("/api/simulation/events")
def sim_events(after: int = -1, limit: int = Query(500, ge=1, le=5000), type: Optional[str] = None,
               core: Optional[int] = None, category: Optional[str] = None, address: Optional[int] = None,
               newest_first: bool = False):
    evs = session.sim.events.events
    sel = [e for e in evs if e.id > after
           and (type is None or e.type == type)
           and (core is None or e.core == core)
           and (category is None or e.category == category)
           and (address is None or e.address == address)]
    total = len(sel)
    sel = sel[::-1][:limit] if newest_first else sel[:limit]
    return {"total": total, "recorded": len(evs), "dropped": session.sim.events.dropped,
            "events": [e.to_dict() for e in sel]}


@app.get("/api/simulation/events/{event_id}")
def sim_event(event_id: int):
    evs = session.sim.events.events
    if not evs or event_id < evs[0].id or event_id > evs[-1].id:
        raise HTTPException(404, "event not found")
    e = evs[event_id - evs[0].id]
    comps = set()
    if e.core is not None and e.level != "MEM":
        comps.add(f"core-{e.core}")
    for x in (e.source, e.destination):
        if x and x.startswith("L1-"):
            comps.add("l1-" + x[3:])
        elif x in ("L2", "MEM", "BUS"):
            comps.add({"L2": "l2", "MEM": "memory", "BUS": "bus"}[x])
    if e.level == "L1" and e.core is not None:
        comps.add(f"l1-{e.core}")
    if e.level in ("L2", "MEM", "BUS"):
        comps.add({"L2": "l2", "MEM": "memory", "BUS": "bus"}[e.level])
    if e.category in ("bus", "coherence"):
        comps.update({"bus", "coherence"})
    related = [x.to_dict() for x in evs[max(0, event_id - evs[0].id - 6): event_id - evs[0].id + 7]
               if x.cycle == e.cycle]
    return {"event": e.to_dict(), "components": sorted(comps), "same_cycle": related}


@app.get("/api/cores/{core_id}")
def core_info(core_id: int):
    if not 0 <= core_id < len(session.sim.cores):
        raise HTTPException(404, "no such core")
    return session.sim.core_snapshot(session.sim.cores[core_id], detail=True)


@app.get("/api/caches/{name}")
def cache_info(name: str, include_invalid: bool = False):
    sim = session.sim
    if name.upper() == "L2":
        return sim.l2.snapshot(include_invalid)
    if name.upper().startswith("L1-"):
        i = int(name[3:])
        if 0 <= i < len(sim.cores):
            return sim.cores[i].l1.snapshot(include_invalid)
    raise HTTPException(404, "cache not found (use L1-<core> or L2)")


@app.get("/api/cache-line")
def cache_line(address: int):
    """Coherence view of one address across every private L1 plus L2."""
    sim = session.sim
    out = []
    for c in sim.cores:
        line = c.l1.lookup(address)
        out.append({"cache": f"L1-{c.id}", "state": line.state if line else "I",
                    "data": list(line.data) if line else None, "base": c.l1.base_of(address)})
    l2 = sim.l2.lookup(address)
    hist = [e.to_dict() for e in sim.events.events
            if e.address is not None and sim.cores[0].l1.base_of(e.address) == sim.cores[0].l1.base_of(address)
            and e.category in ("coherence", "bus", "cache")][-200:]
    return {"address": address, "l1": out, "l2": {"present": l2 is not None, "dirty": bool(l2 and l2.dirty),
            "data": list(l2.data) if l2 else None}, "memory_value": sim.mem.peek(address),
            "coherent_value": sim.coherent_value(address), "history": hist}


@app.get("/api/memory")
def memory_info():
    return session.sim.mem.snapshot()


@app.get("/api/simulation/timeline")
def timeline():
    sim = session.sim
    now = sim.end_cycle if sim.end_cycle is not None else sim.now
    cores = []
    for c in sim.cores:
        segs = [list(s) for s in c.timeline]
        if sim.end_cycle is None and now > c.since:
            segs.append([c.since, now, c.activity, c.task.id if c.task else None])
        cores.append({"core": c.id, "segments": segs})
    plan = sim.sched.plan()
    return {"cycle": now, "cores": cores, "tasks": list(sim.task_spans.values()), "policy": sim.cfg.scheduler,
            "plan": {str(k): v for k, v in plan.items()}, "assignment": sim.sched.assignment}


@app.get("/api/simulation/access-history")
def access_history(limit: int = Query(500, ge=1, le=20000)):
    return {"accesses": session.sim.access_history[-limit:]}


@app.get("/api/metrics")
def metrics(baseline: bool = True):
    return session.metrics(baseline)


@app.get("/api/protocols")
def protocols():
    return [p.describe() for p in PROTOCOLS.values()]


@app.get("/api/protocols/{name}")
def protocol(name: str):
    return get_protocol(name.upper()).describe()


# ====================================================================== labs & analysis
@app.post("/api/sync-lab")
def sync_lab(req: SyncLabRequest):
    if req.config is None:
        req.config = session.config
    return run_sync_lab(req)


@app.post("/api/analysis/sweep")
def sweep(req: SweepRequest):
    return run_sweep(req)


# ====================================================================== probe sandbox
class ProbeResetRequest(BaseModel):
    protocol: Optional[Literal["MSI", "MESI"]] = None
    num_cores: Optional[int] = Field(None, ge=1, le=8)


class ProbeAccessRequest(BaseModel):
    core: int = Field(..., ge=0, le=7)
    op: Literal["read", "write"]
    address: int = Field(..., ge=0)
    value: Optional[int] = None


_probe: dict[str, ProbeSession] = {}


def probe() -> ProbeSession:
    if "s" not in _probe:
        _probe["s"] = ProbeSession(session.config)
    return _probe["s"]


@app.post("/api/probe/reset")
def probe_reset(req: ProbeResetRequest):
    upd = {k: v for k, v in (("protocol", req.protocol), ("num_cores", req.num_cores)) if v is not None}
    _probe["s"] = ProbeSession(session.config.model_copy(update=upd))
    return probe().state()


@app.post("/api/probe/access")
def probe_access(req: ProbeAccessRequest):
    return probe().access(req.core, req.op, req.address, req.value)


@app.get("/api/probe/state")
def probe_state(address: Optional[int] = None):
    return probe().state(address)


@app.get("/api/probe/cache/{name}")
def probe_cache(name: str, include_invalid: bool = False):
    sim = probe().sim
    if name.upper() == "L2":
        return sim.l2.snapshot(include_invalid)
    if name.upper().startswith("L1-") and 0 <= int(name[3:]) < len(sim.cores):
        return sim.cores[int(name[3:])].l1.snapshot(include_invalid)
    raise HTTPException(404, "cache not found")


@app.get("/api/probe/transitions")
def probe_transitions():
    counts: dict[str, int] = {}
    for e in probe().sim.events.events:
        if e.prev_state and e.new_state and e.type in ("STATE_TRANSITION", "INVALIDATION", "SNOOP", "BACK_INVALIDATION"):
            k = f"{e.prev_state}>{e.new_state}"
            counts[k] = counts.get(k, 0) + 1
    return counts


# ====================================================================== experiments
@app.get("/api/experiments")
def list_experiments():
    return [{k: v for k, v in x.items() if k not in ("workload",)} for x in store.items]


@app.post("/api/experiments")
def save_experiment(req: SaveExperimentRequest):
    return store.add(req.name, req.notes, session.config, session.workload)


@app.get("/api/experiments/{eid}")
def get_experiment(eid: str):
    x = store.get(eid)
    if not x:
        raise HTTPException(404, "experiment not found")
    return x


@app.delete("/api/experiments/{eid}")
def delete_experiment(eid: str):
    if not store.delete(eid):
        raise HTTPException(404, "experiment not found")
    return {"deleted": eid}


@app.post("/api/experiments/{eid}/duplicate")
def duplicate_experiment(eid: str):
    x = store.duplicate(eid)
    if not x:
        raise HTTPException(404, "experiment not found")
    return {k: v for k, v in x.items() if k != "workload"}


@app.post("/api/experiments/{eid}/load")
async def load_experiment(eid: str):
    x = store.get(eid)
    if not x:
        raise HTTPException(404, "experiment not found")
    session.config = ProcessorConfig.model_validate(x["config"])
    session.workload = Workload.model_validate(x["workload"])
    await session.reset()
    return session.state()


@app.post("/api/experiments/compare")
def compare_experiments(req: CompareRequest):
    items = []
    for eid in req.ids:
        x = store.get(eid)
        if not x:
            raise HTTPException(404, f"experiment {eid} not found")
        items.append({k: v for k, v in x.items() if k != "workload"})
    return {"experiments": items}


# ====================================================================== websocket
@app.websocket("/ws")
async def ws_endpoint(ws: WebSocket):
    await ws.accept()
    session.clients.add(ws)
    try:
        import json
        await ws.send_text(json.dumps({"type": "update", "reset": True, "state": session.state(),
                                       "events": [e.to_dict() for e in session.sim.events.events[-400:]],
                                       "truncated": len(session.sim.events.events) > 400}, default=str))
        while True:
            msg = await ws.receive_text()
            if msg == "ping":
                await ws.send_text('{"type":"pong"}')
    except WebSocketDisconnect:
        pass
    except Exception:
        pass
    finally:
        session.clients.discard(ws)


# ====================================================================== static frontend (production build)
_dist = Path(__file__).resolve().parents[3] / "frontend" / "dist"
if _dist.exists():
    app.mount("/assets", StaticFiles(directory=_dist / "assets"), name="assets")

    @app.get("/{path:path}")
    def spa(path: str):
        f = _dist / path
        if f.is_file() and f.name != "index.html":
            return FileResponse(f)
        # never cache the page shell, so a new build always shows up after a restart
        return FileResponse(_dist / "index.html", headers={"Cache-Control": "no-store"})
