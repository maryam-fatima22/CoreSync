"""Simulation event records and the event manager (log)."""
from __future__ import annotations

from dataclasses import asdict, dataclass, field
from typing import Any, Optional


class EventType:
    TASK_ASSIGN = "TASK_ASSIGN"
    TASK_START = "TASK_START"
    TASK_COMPLETE = "TASK_COMPLETE"
    INSTR_ISSUE = "INSTR_ISSUE"
    INSTR_COMPLETE = "INSTR_COMPLETE"
    COMPUTE = "COMPUTE"
    L1_HIT = "L1_HIT"
    L1_MISS = "L1_MISS"
    L2_HIT = "L2_HIT"
    L2_MISS = "L2_MISS"
    MEM_READ = "MEM_READ"
    MEM_WRITE = "MEM_WRITE"
    BUS_REQUEST = "BUS_REQUEST"
    BUS_TRANSACTION = "BUS_TRANSACTION"
    SNOOP = "SNOOP"
    STATE_TRANSITION = "STATE_TRANSITION"
    INVALIDATION = "INVALIDATION"
    WRITEBACK = "WRITEBACK"
    C2C_TRANSFER = "C2C_TRANSFER"
    EVICTION = "EVICTION"
    BACK_INVALIDATION = "BACK_INVALIDATION"
    LOCK_ACQUIRE = "LOCK_ACQUIRE"
    LOCK_BLOCKED = "LOCK_BLOCKED"
    LOCK_RELEASE = "LOCK_RELEASE"
    ATOMIC = "ATOMIC"
    BARRIER_ARRIVE = "BARRIER_ARRIVE"
    BARRIER_RELEASE = "BARRIER_RELEASE"
    CORE_WAIT = "CORE_WAIT"
    CORE_IDLE = "CORE_IDLE"
    SIM_COMPLETE = "SIM_COMPLETE"
    DEADLOCK = "DEADLOCK"


# High-level category used by the UI for colouring / filtering
CATEGORY = {
    "TASK_ASSIGN": "schedule", "TASK_START": "schedule", "TASK_COMPLETE": "schedule",
    "INSTR_ISSUE": "instruction", "INSTR_COMPLETE": "instruction", "COMPUTE": "instruction",
    "L1_HIT": "cache", "L1_MISS": "cache", "L2_HIT": "cache", "L2_MISS": "cache", "EVICTION": "cache",
    "MEM_READ": "memory", "MEM_WRITE": "memory",
    "BUS_REQUEST": "bus", "BUS_TRANSACTION": "bus", "C2C_TRANSFER": "bus",
    "SNOOP": "coherence", "STATE_TRANSITION": "coherence", "INVALIDATION": "coherence",
    "WRITEBACK": "coherence", "BACK_INVALIDATION": "coherence",
    "LOCK_ACQUIRE": "sync", "LOCK_BLOCKED": "sync", "LOCK_RELEASE": "sync", "ATOMIC": "sync",
    "BARRIER_ARRIVE": "sync", "BARRIER_RELEASE": "sync",
    "CORE_WAIT": "schedule", "CORE_IDLE": "schedule", "SIM_COMPLETE": "control", "DEADLOCK": "control",
}


@dataclass
class SimEvent:
    id: int
    cycle: int
    type: str
    details: str
    core: Optional[int] = None
    task: Optional[int] = None
    instruction: Optional[str] = None
    address: Optional[int] = None
    level: Optional[str] = None          # "L1", "L2", "MEM", "BUS"
    prev_state: Optional[str] = None
    new_state: Optional[str] = None
    bus_message: Optional[str] = None
    source: Optional[str] = None         # component that originated a bus message / data
    destination: Optional[str] = None
    latency: Optional[int] = None
    result: Optional[Any] = None
    category: str = ""

    def to_dict(self) -> dict:
        return asdict(self)


@dataclass
class EventManager:
    record: bool = True
    max_events: int = 250_000
    events: list[SimEvent] = field(default_factory=list)
    next_id: int = 0
    dropped: int = 0
    counts: dict[str, int] = field(default_factory=dict)

    def emit(self, cycle: int, type_: str, details: str, **kw) -> Optional[SimEvent]:
        self.counts[type_] = self.counts.get(type_, 0) + 1
        eid = self.next_id
        self.next_id += 1
        if not self.record:
            return None
        if len(self.events) >= self.max_events:
            self.dropped += 1
            return None
        ev = SimEvent(id=eid, cycle=cycle, type=type_, details=details, category=CATEGORY.get(type_, "other"), **kw)
        self.events.append(ev)
        return ev

    def since(self, event_id: int, limit: int = 1000) -> list[SimEvent]:
        # events are appended in id order; ids are contiguous while recording
        if not self.events:
            return []
        start = event_id - self.events[0].id
        start = max(start, 0)
        return self.events[start:start + limit]
