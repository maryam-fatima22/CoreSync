"""Synchronisation-lab experiments and performance sweeps.

Every result here comes from running the real simulator; nothing is tabulated.
"""
from __future__ import annotations

from typing import Literal, Optional

from pydantic import BaseModel, Field

from .config import ProcessorConfig
from .metrics import compute_metrics
from .simulator import Simulator
from .workload import (GeneratorParams, Workload, atomic_workload, false_sharing_workload,
                       generate_workload, mutex_workload, race_workload)

MAX_SWEEP_INSTRUCTIONS = 400_000

METRIC_KEYS = ["total_cycles", "execution_time_ns", "speedup", "parallel_efficiency", "cpu_utilization",
               "l1_hit_rate", "l2_hit_rate", "cache_hit_rate", "cache_miss_rate", "memory_accesses",
               "bus_transactions", "coherence_messages", "invalidations", "writebacks", "c2c_transfers",
               "idle_cycles", "waiting_cycles", "memory_stall_cycles", "memory_contention_cycles",
               "bus_utilization", "load_imbalance", "instructions", "ipc", "lock_wait_cycles"]


def run(config: ProcessorConfig, workload: Workload, record: bool = False, baseline: bool = True) -> tuple[Simulator, dict]:
    sim = Simulator(config, workload, record_events=record).run()
    base = None
    if baseline:
        base = sim.end_cycle if config.num_cores == 1 else baseline_cycles(config, workload)
    return sim, compute_metrics(sim, base)


def baseline_cycles(config: ProcessorConfig, workload: Workload) -> int:
    """T(1): the same workload and configuration executed on a single core."""
    one = config.model_copy(update={"num_cores": 1})
    sim = Simulator(one, workload, record_events=False).run()
    if sim.status != "completed":
        return 0
    return sim.end_cycle


def brief(metrics: dict) -> dict:
    return {k: metrics.get(k) for k in METRIC_KEYS}


# ------------------------------------------------------------------ sync lab
class SyncLabRequest(BaseModel):
    experiment: Literal["race", "mutex", "atomic", "false_sharing"]
    iterations: int = Field(20, ge=1, le=500)
    num_cores: int = Field(2, ge=2, le=8)
    protocol: Literal["MSI", "MESI"] = "MESI"
    compute_cycles: int = Field(1, ge=1, le=50)
    config: Optional[ProcessorConfig] = None


def _lab_config(req: SyncLabRequest) -> ProcessorConfig:
    base = req.config or ProcessorConfig()
    return base.model_copy(update={"num_cores": req.num_cores, "protocol": req.protocol, "scheduler": "static"})


def _run_counter(cfg: ProcessorConfig, w: Workload, addr: int, expected: int) -> dict:
    sim = Simulator(cfg, w, record_events=True).run()
    m = compute_metrics(sim)
    final = sim.coherent_value(addr)
    trace = [t for t in sim.value_trace if t["addr"] == addr or t["op"] in ("LOCK", "UNLOCK")]
    # a write is "lost-update causing" when it overwrites a value it never saw
    last_seen: dict[int, int] = {}
    for t in trace:
        if t["addr"] != addr:
            continue
        if t["op"] == "READ":
            last_seen[t["core"]] = t["old"]
        elif t["op"] == "WRITE":
            seen = last_seen.get(t["core"])
            t["overwrote_unseen"] = seen is not None and t["old"] != seen
    return {
        "final_value": final, "expected_value": expected, "lost_updates": expected - final,
        "correct": final == expected, "status": sim.status, "error": sim.error,
        "metrics": brief(m) | {"lock_contentions": m["lock_contentions"], "lock_acquisitions": m["lock_acquisitions"]},
        "trace": trace[:600],
        "critical_sections": [{"lock": l, "core": c, "start": s, "end": e} for (l, c, s, e) in sim.sync.sections][:300],
        "overlapping_sections": len(sim.sync.overlapping_sections()),
        "per_core": m["per_core"],
        "events": [e.to_dict() for e in sim.events.events if e.address in (addr, 0x3000) or e.category == "sync"][:800],
        "workload": w.model_dump(),
    }


def run_sync_lab(req: SyncLabRequest) -> dict:
    cfg = _lab_config(req)
    n, it = req.num_cores, req.iterations
    if req.experiment == "race":
        w = race_workload(it, num_tasks=n, compute=req.compute_cycles)
        return {"experiment": "race", **_run_counter(cfg, w, 0x2000, n * it)}
    if req.experiment == "mutex":
        w = mutex_workload(it, num_tasks=n, compute=req.compute_cycles)
        return {"experiment": "mutex", **_run_counter(cfg, w, 0x2000, n * it)}
    if req.experiment == "atomic":
        w = atomic_workload(it, num_tasks=n, compute=req.compute_cycles)
        return {"experiment": "atomic", **_run_counter(cfg, w, 0x2000, n * it)}
    # false sharing: same work, counters in one line vs padded to separate lines
    out = {"experiment": "false_sharing", "line_size": cfg.l1.line_size, "variants": {}}
    for padded in (False, True):
        w = false_sharing_workload(n, it, padded=padded, line_size=cfg.l1.line_size)
        sim = Simulator(cfg, w, record_events=True).run()
        m = compute_metrics(sim)
        inv_by_line: dict[int, int] = {}
        for e in sim.events.events:
            if e.type == "INVALIDATION":
                inv_by_line[e.address] = inv_by_line.get(e.address, 0) + 1
        out["variants"]["padded" if padded else "unpadded"] = {
            "addresses": w.watch,
            "lines": sorted({cfg.l1.line_size * (a // cfg.l1.line_size) for a in w.watch}),
            "final_values": [sim.coherent_value(a) for a in w.watch],
            "expected_each": it,
            "metrics": brief(m),
            "invalidations_by_line": [{"line": k, "count": v} for k, v in sorted(inv_by_line.items())],
            "per_core": m["per_core"],
            "events": [e.to_dict() for e in sim.events.events if e.category in ("coherence", "bus")][:500],
        }
    u, p = out["variants"]["unpadded"]["metrics"], out["variants"]["padded"]["metrics"]
    out["slowdown"] = (u["total_cycles"] / p["total_cycles"]) if p["total_cycles"] else None
    out["extra_coherence_messages"] = u["coherence_messages"] - p["coherence_messages"]
    return out


# ------------------------------------------------------------------ sweeps
SweepKind = Literal["cores", "protocol", "scheduler", "l1_size", "l1_latency", "l2_latency", "memory_latency", "workload"]


class SweepRequest(BaseModel):
    sweep: SweepKind
    config: ProcessorConfig = ProcessorConfig()
    workload: Optional[Workload] = None
    generator: Optional[GeneratorParams] = None
    values: Optional[list] = None


DEFAULT_VALUES = {
    "cores": [1, 2, 4, 8],
    "protocol": ["MSI", "MESI"],
    "scheduler": ["static", "dynamic", "sjf", "ljf"],
    "l1_size": [256, 512, 1024, 2048, 4096],
    "l1_latency": [1, 2, 4, 8],
    "l2_latency": [5, 10, 20, 40],
    "memory_latency": [50, 100, 200, 400],
    "workload": ["cpu_intensive", "memory_intensive", "read_heavy", "write_heavy", "shared_memory",
                 "balanced_parallel", "imbalanced_parallel", "false_sharing"],
}


def _apply(cfg: ProcessorConfig, kind: str, v) -> ProcessorConfig:
    if kind == "cores":
        return cfg.model_copy(update={"num_cores": int(v)})
    if kind == "protocol":
        return cfg.model_copy(update={"protocol": v})
    if kind == "scheduler":
        return cfg.model_copy(update={"scheduler": v})
    if kind == "memory_latency":
        return cfg.model_copy(update={"memory_latency": int(v)})
    if kind in ("l1_size", "l1_latency"):
        l1 = cfg.l1.model_copy(update={"size_bytes": int(v)} if kind == "l1_size" else {"latency": int(v)})
        return ProcessorConfig.model_validate(cfg.model_dump() | {"l1": l1.model_dump()})
    if kind == "l2_latency":
        l2 = cfg.l2.model_copy(update={"latency": int(v)})
        return ProcessorConfig.model_validate(cfg.model_dump() | {"l2": l2.model_dump()})
    return cfg


def run_sweep(req: SweepRequest) -> dict:
    values = req.values or DEFAULT_VALUES[req.sweep]
    gen = req.generator or GeneratorParams()
    rows = []
    for v in values:
        if req.sweep == "workload":
            w = generate_workload(gen.model_copy(update={"category": v, "line_size": req.config.l1.line_size}))
            cfg = req.config
        else:
            w = req.workload or generate_workload(gen)
            cfg = _apply(req.config, req.sweep, v)
        if w.total_instructions() * len(values) > MAX_SWEEP_INSTRUCTIONS:
            raise ValueError(f"sweep too large: limit is {MAX_SWEEP_INSTRUCTIONS} total instructions")
        sim, m = run(cfg, w)
        rows.append({"value": v, "label": str(v), "status": sim.status, "error": sim.error, **brief(m),
                     "per_core": [{"core": c["core"], "utilization": c["utilization"], "busy": c["busy_cycles"],
                                   "waiting": c["waiting_cycles"], "idle": c["idle_cycles"]} for c in m["per_core"]],
                     "tasks": [dict(t) for t in sorted(sim.task_spans.values(), key=lambda t: (t["core"], t["start"]))]})
    return {"sweep": req.sweep, "rows": rows}
