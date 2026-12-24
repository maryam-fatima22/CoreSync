"""Simulation session: owns the live Simulator, runs it in real time and
broadcasts state + new events to WebSocket clients."""
from __future__ import annotations

import asyncio
import json
import logging
import time
import uuid
from pathlib import Path
from typing import Optional

from fastapi import WebSocket

from ..engine.config import ProcessorConfig
from ..engine.lab import baseline_cycles, brief
from ..engine.metrics import compute_metrics
from ..engine.simulator import Simulator
from ..engine.workload import GeneratorParams, Workload, generate_workload

log = logging.getLogger("coresync")

TICK_SECONDS = 0.1
MAX_EVENTS_PER_MESSAGE = 400


class Session:
    def __init__(self):
        self.config = ProcessorConfig()
        self.workload: Workload = generate_workload(GeneratorParams(category="shared_memory", num_tasks=4, instructions_per_task=8))
        self.sim: Simulator = self._new_sim()
        self.speed = 50                 # simulated cycles per real second; 0 = as fast as possible
        self.running = False
        self._task: Optional[asyncio.Task] = None
        self.clients: set[WebSocket] = set()
        self._sent_event_id = -1
        self._baseline: dict[str, int] = {}

    # ------------------------------------------------------------------ lifecycle
    def _new_sim(self) -> Simulator:
        return Simulator(self.config, self.workload, record_events=True)

    def warnings(self) -> list[str]:
        return self.config.warnings() + self.workload.warnings(self.config.num_cores)

    async def reset(self) -> None:
        await self.pause()
        self.sim = self._new_sim()
        self._sent_event_id = -1
        await self.broadcast(reset=True)

    async def set_config(self, cfg: ProcessorConfig) -> None:
        self.config = cfg
        await self.reset()

    async def set_workload(self, w: Workload) -> None:
        self.workload = w
        await self.reset()

    async def run(self, speed: Optional[int] = None) -> None:
        if speed is not None:
            self.speed = speed
        if self.sim.finished:
            return
        if self._task is None or self._task.done():
            self.running = True
            self._task = asyncio.create_task(self._loop())
        await self.broadcast()

    async def pause(self) -> None:
        self.running = False
        if self._task is not None and not self._task.done():
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
        self._task = None

    async def step(self, mode: str, count: int) -> None:
        await self.pause()
        for _ in range(count):
            ok = self.sim.step_event() if mode == "event" else self.sim.step_cycle()
            if not ok:
                break
        await self.broadcast()

    async def run_to(self, cycle: int) -> None:
        await self.pause()
        self.sim.run_until(cycle)
        await self.broadcast()

    async def _loop(self) -> None:
        try:
            while self.running and not self.sim.finished:
                t0 = time.perf_counter()
                if self.speed <= 0:
                    n = 0
                    while n < 5000 and self.sim.step_event():
                        n += 1
                else:
                    target = self.sim.now + max(1, int(self.speed * TICK_SECONDS))
                    if self.sim.status == "ready":
                        self.sim.step_event()
                    self.sim.run_until(target)
                await self.broadcast()
                await asyncio.sleep(max(0.0, TICK_SECONDS - (time.perf_counter() - t0)) if self.speed > 0 else 0.03)
        except asyncio.CancelledError:
            raise
        except Exception as e:   # never let the loop die silently
            log.exception("simulation loop failed")
            self.sim.status, self.sim.error = "error", f"internal error: {e}"
        finally:
            self.running = False
        await self.broadcast()

    # ------------------------------------------------------------------ metrics
    def baseline(self) -> Optional[int]:
        key = json.dumps([self.config.model_dump(exclude={"num_cores"}), self.workload.model_dump()], sort_keys=True, default=str)
        if key not in self._baseline:
            self._baseline[key] = baseline_cycles(self.config, self.workload)
        return self._baseline[key] or None

    def metrics(self, with_baseline: bool = True) -> dict:
        base = self.baseline() if (with_baseline and self.sim.finished) else None
        return compute_metrics(self.sim, base)

    # ------------------------------------------------------------------ websocket
    def state(self) -> dict:
        snap = self.sim.snapshot()
        snap["running"] = self.running
        snap["speed"] = self.speed
        snap["warnings"] = self.warnings()
        if self.sim.finished:
            snap["metrics"] = self.metrics()
        return snap

    async def broadcast(self, reset: bool = False) -> None:
        if not self.clients:
            self._sent_event_id = self.sim.events.next_id - 1
            return
        new = self.sim.events.since(self._sent_event_id + 1, limit=10**9)
        truncated = len(new) > MAX_EVENTS_PER_MESSAGE
        new = new[-MAX_EVENTS_PER_MESSAGE:]
        self._sent_event_id = self.sim.events.next_id - 1
        msg = json.dumps({"type": "update", "reset": reset, "state": self.state(),
                          "events": [e.to_dict() for e in new], "truncated": truncated}, default=str)
        dead = []
        for ws in list(self.clients):
            try:
                await ws.send_text(msg)
            except Exception:
                dead.append(ws)
        for ws in dead:
            self.clients.discard(ws)


class ExperimentStore:
    """Experiments persisted as JSON on disk."""

    def __init__(self, path: Path):
        self.path = path
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.items: list[dict] = json.loads(path.read_text()) if path.exists() else []

    def _save(self) -> None:
        self.path.write_text(json.dumps(self.items, indent=1, default=str))

    def add(self, name: str, notes: str, config: ProcessorConfig, workload: Workload) -> dict:
        sim = Simulator(config, workload, record_events=False).run()
        base = sim.end_cycle if config.num_cores == 1 else baseline_cycles(config, workload)
        m = compute_metrics(sim, base)
        item = {"id": uuid.uuid4().hex[:10], "name": name or workload.name, "notes": notes,
                "created": time.strftime("%Y-%m-%d %H:%M:%S"),
                "config": config.model_dump(), "workload": workload.model_dump(),
                "protocol": config.protocol, "scheduler": config.scheduler, "num_cores": config.num_cores,
                "workload_name": workload.name, "status": sim.status,
                "metrics": brief(m) | {"per_core": m["per_core"]}}
        self.items.insert(0, item)
        self._save()
        return item

    def duplicate(self, eid: str) -> Optional[dict]:
        x = self.get(eid)
        if not x:
            return None
        copy = dict(x) | {"id": uuid.uuid4().hex[:10], "name": x["name"] + " (copy)", "created": time.strftime("%Y-%m-%d %H:%M:%S")}
        self.items.insert(0, copy)
        self._save()
        return copy

    def get(self, eid: str) -> Optional[dict]:
        return next((x for x in self.items if x["id"] == eid), None)

    def delete(self, eid: str) -> bool:
        n = len(self.items)
        self.items = [x for x in self.items if x["id"] != eid]
        self._save()
        return len(self.items) != n
