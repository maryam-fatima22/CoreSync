"""Probe sandbox: run single, user-chosen memory operations on a real simulator.

Used by the Coherence Playground and the Memory Explorer. It drives the very
same Simulator machinery (L1 lookup, bus arbitration, snooping, L2/memory,
evictions, MSI/MESI tables) as a normal run. The only difference is that no
tasks are scheduled: each access is injected for a chosen core and the event
queue is drained until that access completes.
"""
from __future__ import annotations

import heapq
from typing import Optional

from .coherence import I
from .config import ProcessorConfig
from .simulator import Simulator
from .workload import Instruction, Task, Workload

_DUMMY = Workload(name="probe", tasks=[Task(id=0, instructions=[Instruction(op="COMPUTE", cycles=1)])])


class ProbeSession:
    def __init__(self, config: ProcessorConfig):
        self.config = config
        self.sim = Simulator(config, _DUMMY, record_events=True)
        self.sim._q.clear()                  # no scheduled tasks: only injected accesses run
        self.sim.status = "running"
        self.history: list[dict] = []

    def access(self, core: int, op: str, address: int, value: Optional[int] = None) -> dict:
        sim = self.sim
        if not 0 <= core < len(sim.cores):
            raise ValueError(f"core must be between 0 and {len(sim.cores) - 1}")
        if op not in ("read", "write"):
            raise ValueError("op must be 'read' or 'write'")
        if address < 0 or address % 4:
            raise ValueError("address must be a non-negative multiple of 4")
        c = sim.cores[core]
        ins = Instruction(op="READ", addr=address) if op == "read" else Instruction(op="WRITE", addr=address, value=0 if value is None else value)
        before = {o.id: self._state(o.id, address) for o in sim.cores}
        c.task = Task(id=1000 + len(self.history), name="probe", instructions=[ins])
        c.pc, c.current, c.issue_cycle = 0, ins, sim.now
        start_event, start_cycle = sim.events.next_id, sim.now
        sim.events.emit(sim.now, "INSTR_ISSUE", f"Core {core} issues {ins.text()} (playground)", core=core,
                        task=c.task.id, instruction=ins.text(), address=address)
        sim._memory_access(c, ins)
        end = None
        while sim._q:
            t, phase, cid, _seq, kind = sim._q[0]
            heapq.heappop(sim._q)
            if kind == "complete" and cid == core:
                end = t
                break
            sim.now = t
            getattr(sim, f"_on_{kind}")(cid)
        if end is None:
            raise RuntimeError("probe access did not complete")
        # let the bus finish its tenure so the next probe starts on an idle bus
        sim.now = max(end, sim.bus_busy_until)
        sim._q.clear()
        sim._arb_times.clear()
        c.task, c.current = None, None
        c.instructions_completed += 1
        sim.stats.instructions += 1
        events = [e.to_dict() for e in sim.events.events[start_event - sim.events.events[0].id:]] if sim.events.events else []
        after = {o.id: self._state(o.id, address) for o in sim.cores}
        rec = {
            "step": len(self.history) + 1, "core": core, "op": op, "address": address, "value": value,
            "start_cycle": start_cycle, "end_cycle": end, "latency": end - start_cycle,
            "result": c.acc if op == "read" else value,
            "before": before, "after": after,
            "path": self._path(events),
            "bus_ops": [e["bus_message"] for e in events if e["type"] == "BUS_TRANSACTION"],
            "events": events,
        }
        self.history.append({k: v for k, v in rec.items() if k != "events"})
        return rec | {"state": self.state(address)}

    def _state(self, core: int, address: int) -> str:
        line = self.sim.cores[core].l1.lookup(address)
        return line.state if line else I

    @staticmethod
    def _path(events: list[dict]) -> list[dict]:
        """Hop-by-hop path of the access, with latency attributed per hop."""
        hops = []
        for e in events:
            t = e["type"]
            if t == "L1_HIT":
                hops.append({"level": "L1", "result": "hit", "latency": e["latency"], "detail": e["details"]})
            elif t == "L1_MISS":
                hops.append({"level": "L1", "result": "miss", "latency": e["latency"], "detail": e["details"]})
            elif t == "BUS_TRANSACTION":
                hops.append({"level": "BUS", "result": e["bus_message"], "latency": None, "wait": e["latency"], "detail": e["details"]})
            elif t == "C2C_TRANSFER":
                hops.append({"level": "PEER", "result": "cache-to-cache", "latency": e["latency"], "detail": e["details"], "source": e["source"]})
            elif t == "L2_HIT":
                hops.append({"level": "L2", "result": "hit", "latency": e["latency"], "detail": e["details"]})
            elif t == "L2_MISS":
                hops.append({"level": "L2", "result": "miss", "latency": e["latency"], "detail": e["details"]})
            elif t == "MEM_READ":
                hops.append({"level": "MEM", "result": "data", "latency": e["latency"], "detail": e["details"]})
            elif t in ("EVICTION", "WRITEBACK", "INVALIDATION", "BACK_INVALIDATION", "MEM_WRITE"):
                hops.append({"level": "SIDE", "result": t.lower(), "latency": None, "detail": e["details"]})
        return hops

    def state(self, address: Optional[int] = None) -> dict:
        from .metrics import compute_metrics
        sim = self.sim
        out = {
            "protocol": self.config.protocol, "num_cores": self.config.num_cores, "cycle": sim.now,
            "history": self.history[-200:], "metrics": {k: v for k, v in compute_metrics(sim).items() if k != "per_core"},
            "dirty": [], "config": self.config.model_dump(),
        }
        for c in sim.cores:
            for si, _wi, line in c.l1.valid_lines():
                if line.state == "M":
                    out["dirty"].append({"cache": f"L1-{c.id}", "base": c.l1.base_from(si, line.tag)})
        for si, _wi, line in sim.l2.valid_lines():
            if line.dirty:
                out["dirty"].append({"cache": "L2", "base": sim.l2.base_from(si, line.tag)})
        if address is not None:
            l2 = sim.l2.lookup(address)
            out["line"] = {
                "address": address, "base": sim.cores[0].l1.base_of(address),
                "l1": [{"core": c.id, "state": self._state(c.id, address),
                        "value": (lambda ln: ln.data[c.l1.word_of(address)] if ln else None)(c.l1.lookup(address))} for c in sim.cores],
                "l2": {"present": l2 is not None, "dirty": bool(l2 and l2.dirty),
                       "value": l2.data[sim.l2.word_of(address)] if l2 else None},
                "memory_value": sim.mem.peek(address), "coherent_value": sim.coherent_value(address),
            }
        return out
