"""CoreSync discrete-event multicore simulator.

Timing model (all values in simulated clock cycles)
---------------------------------------------------
* Events live in a priority queue ordered by (cycle, phase, sequence). The
  clock jumps directly to the next event time; nothing assumes one op = one
  cycle.
* Same-cycle ordering (phase): BUS_ARRIVE < CORE (complete/issue/dispatch,
  lower core id first, then FIFO) < ARBITRATE. Arbitration therefore sees every
  request that arrived in that cycle, and the sequence number makes the whole
  run deterministic.
* COMPUTE n occupies the core for n cycles.
* An L1 hit costs l1.latency (+ atomic_latency for an RMW). The access is
  performed (value read / written) at the moment of issue.
* A miss or upgrade spends l1.latency on the tag check, then the request joins
  the bus queue. The bus is *atomic*: one transaction at a time, granted
  oldest-request-first (ties: lower core id). While a core waits for the bus it
  is "waiting" (memory contention). At grant the whole transaction is performed
  instantly in program state (snoops, state changes, data movement, the
  load/store itself). This grant is the coherence *ordering point*.
* The bus is split-transaction: it is occupied only for
      bus_delay                       (address / command phase)
    + bus_delay  if a data block moves (data phase)
    + bus_delay  per evicted Modified L1 line written back
  while the data-source latency overlaps with later bus transactions:
      cache-to-cache: owner's L1 latency | L2 hit: L2 latency |
      L2 miss: L2 latency + DRAM queueing + memory latency
  Main memory has a single channel that is busy for `memory_occupancy`
  cycles per block, so memory bandwidth is a contended resource too.
  The requesting core resumes at grant + bus tenure + data latency
  (+ atomic_latency for RMW). Transient coherence states are not modelled:
  the line's new state and value exist from the ordering point onward.
  Every line records when its data actually arrives (ready_at); a later
  cache-to-cache supply or L2 hit on a line still in flight waits for that
  data, so information never travels faster than the timing model allows.
* Dirty L2 victims are written to memory through a posted write buffer: they
  are counted, logged and occupy the DRAM channel, but add no requester latency.

Memory hierarchy
----------------
L2 is INCLUSIVE of all L1 caches. Evicting an L2 block back-invalidates every
L1 copy inside it (Modified data is merged into the victim first), then a dirty
victim is written to memory. Coherence state is kept only in L1 (MSI/MESI);
L2 holds data plus a dirty bit. Because every Flush also updates L2, any clean
(S/E) L1 copy always equals the L2 copy.

Hit/miss convention: an L1 access is a *hit* iff it completes without a bus
transaction. A store to a Shared line (BusUpgr) is therefore an L1 miss.
"""
from __future__ import annotations

import heapq
from dataclasses import dataclass, field
from typing import Optional

from .cache import Cache, CacheLine
from .coherence import BUS_RD, BUS_RDX, BUS_UPGR, I, M, get_protocol
from .config import WORD_SIZE, ProcessorConfig
from .events import EventManager, EventType as ET
from .memory import MainMemory
from .scheduler import make_scheduler
from .sync import SyncManager
from .workload import Instruction, Task, Workload

# event phases within one cycle
PH_BUS_ARRIVE = 0
PH_CORE = 1
PH_ARBITRATE = 9

ACTIVITY_BUSY = ("compute", "cache")
ACTIVITY_WAIT = ("stall", "bus_wait", "lock_wait", "barrier_wait", "dependency_wait")
ACTIVITIES = ACTIVITY_BUSY + ACTIVITY_WAIT + ("idle",)


@dataclass
class Core:
    id: int
    l1: Cache
    task: Optional[Task] = None
    pc: int = 0
    acc: int = 0
    current: Optional[Instruction] = None
    issue_cycle: int = 0
    status: str = "idle"            # busy | waiting | idle | done
    reason: str = "not started"
    activity: str = "idle"
    since: int = 0
    acct: dict = field(default_factory=lambda: {a: 0 for a in ACTIVITIES})
    timeline: list = field(default_factory=list)     # [start, end, activity, task_id]
    instructions_completed: int = 0
    tasks_completed: list = field(default_factory=list)
    waiting_dispatch: bool = False
    finished: bool = False
    pending: Optional[dict] = None
    last_cache_activity: str = ""
    mem_ops: int = 0

    def set_activity(self, now: int, activity: str, status: str, reason: str) -> None:
        if now > self.since:
            self.acct[self.activity] += now - self.since
            tid = self.task.id if self.task else None
            if self.timeline and self.timeline[-1][2] == self.activity and self.timeline[-1][3] == tid and self.timeline[-1][1] == self.since:
                self.timeline[-1][1] = now
            else:
                self.timeline.append([self.since, now, self.activity, tid])
        self.since = max(self.since, now)
        self.activity, self.status, self.reason = activity, status, reason


@dataclass
class Counters:
    instructions: int = 0
    reads: int = 0
    writes: int = 0
    atomics: int = 0
    lock_ops: int = 0
    bus_rd: int = 0
    bus_rdx: int = 0
    bus_upgr: int = 0
    flushes: int = 0
    invalidations: int = 0
    back_invalidations: int = 0
    writebacks_l1: int = 0        # L1 -> L2 (eviction + flush)
    writebacks_l2: int = 0        # L2 -> memory
    c2c_transfers: int = 0
    mem_reads: int = 0
    mem_writes: int = 0
    bus_busy_cycles: int = 0
    bus_wait_cycles: int = 0
    max_bus_queue: int = 0
    mem_wait_cycles: int = 0

    @property
    def bus_transactions(self) -> int:
        return self.bus_rd + self.bus_rdx + self.bus_upgr

    @property
    def coherence_messages(self) -> int:
        return self.bus_transactions + self.flushes + self.invalidations


class SimulationError(Exception):
    pass


class Simulator:
    def __init__(self, config: ProcessorConfig, workload: Workload, record_events: bool = True,
                 check_invariants: bool = False, max_cycles: int = 20_000_000):
        self.cfg = config
        self.workload = workload
        self.proto = get_protocol(config.protocol)
        self.l2 = Cache("L2", config.l2, seed=config.seed)
        self.mem = MainMemory(config.memory_latency, workload.initial_memory)
        self.cores = [Core(i, Cache(f"L1-{i}", config.l1, seed=config.seed)) for i in range(config.num_cores)]
        self.sched = make_scheduler(config.scheduler, workload, config.num_cores)
        self.sync = SyncManager(workload.barrier_participants())
        self.events = EventManager(record=record_events)
        self.stats = Counters()
        self.check = check_invariants
        self.violations: list[str] = []
        self.max_cycles = max_cycles
        self.now = 0
        self.end_cycle: Optional[int] = None
        self.status = "ready"
        self.error: Optional[str] = None
        self._q: list = []
        self._seq = 0
        self._arb_times: set[int] = set()
        self.bus_busy_until = 0
        self.bus_owner: Optional[int] = None
        self.bus_op: Optional[str] = None
        self.bus_addr: Optional[int] = None
        self.bus_queue: list[tuple[int, int, int]] = []   # (request cycle, core id, seq)
        self.mem_busy_until = 0
        self.task_spans: dict[int, dict] = {}
        self.access_history: list[dict] = []
        self.value_trace: list[dict] = []      # linearised data operations (for the synchronisation lab)
        if config.scheduler == "static":
            for tid, cid in self.sched.assignment.items():
                self.events.emit(0, ET.TASK_ASSIGN, f"Static scheduler assigns task T{tid} to core {cid}", core=cid, task=tid)
        for c in self.cores:
            self._schedule(0, PH_CORE, "dispatch", c.id)

    # ================================================================== queue
    def _schedule(self, t: int, phase: int, kind: str, core: Optional[int] = None) -> None:
        heapq.heappush(self._q, (t, phase, core if core is not None else -1, self._seq, kind))
        self._seq += 1

    def _schedule_arbitrate(self, t: int) -> None:
        if t not in self._arb_times:
            self._arb_times.add(t)
            self._schedule(t, PH_ARBITRATE, "arbitrate")

    def next_event_cycle(self) -> Optional[int]:
        return self._q[0][0] if self._q else None

    @property
    def finished(self) -> bool:
        return self.status in ("completed", "deadlock", "error")

    def step_event(self) -> bool:
        """Process exactly one queued simulation event. Returns False when finished."""
        if self.finished:
            return False
        if self.status == "ready":
            self.status = "running"
        if not self._q:
            self._finish_or_deadlock()
            return False
        t, _phase, core, _seq, kind = heapq.heappop(self._q)
        if t > self.max_cycles:
            self.status, self.error = "error", f"cycle limit {self.max_cycles} exceeded"
            self.end_cycle = self.now
            return False
        self.now = t
        try:
            getattr(self, f"_on_{kind}")(core)
        except SimulationError as e:
            self.status, self.error = "error", str(e)
            self.end_cycle = self.now
            return False
        if not self._q and not self.finished:
            self._finish_or_deadlock()
        return not self.finished

    def step_cycle(self) -> bool:
        """Advance to the next cycle that has activity and process every event in it."""
        if self.finished:
            return False
        t = self.next_event_cycle()
        if t is None:
            return self.step_event()
        while self._q and self._q[0][0] == t and not self.finished:
            self.step_event()
        return not self.finished

    def run_until(self, cycle: int) -> bool:
        while self._q and self._q[0][0] <= cycle and not self.finished:
            self.step_event()
        if not self.finished and self.status != "ready":
            nxt = self.next_event_cycle()
            if nxt is None or nxt > cycle:
                self.now = max(self.now, cycle)
        return not self.finished

    def run(self) -> "Simulator":
        while self.step_event():
            pass
        return self

    # ================================================================== event handlers
    def _on_dispatch(self, cid: int) -> None:
        self._dispatch(self.cores[cid])

    def _on_issue(self, cid: int) -> None:
        self._issue(self.cores[cid])

    def _on_complete(self, cid: int) -> None:
        c = self.cores[cid]
        ins = c.current
        c.pc += 1
        c.instructions_completed += 1
        self.stats.instructions += 1
        self.events.emit(self.now, ET.INSTR_COMPLETE, f"Core {c.id} completed {ins.text()} (acc={c.acc})",
                         core=c.id, task=c.task.id, instruction=ins.text(), address=ins.addr,
                         latency=self.now - c.issue_cycle, result=c.acc)
        self._issue(c)

    def _on_bus_arrive(self, cid: int) -> None:
        c = self.cores[cid]
        self.bus_queue.append((self.now, cid, self._seq))
        self._seq += 1
        self.stats.max_bus_queue = max(self.stats.max_bus_queue, len(self.bus_queue))
        p = c.pending
        self.events.emit(self.now, ET.BUS_REQUEST, f"Core {cid} requests the bus for {p['ins'].text()} (queue length {len(self.bus_queue)})",
                         core=cid, task=c.task.id, instruction=p["ins"].text(), address=p["ins"].addr, level="BUS",
                         source=f"L1-{cid}", destination="BUS")
        c.set_activity(self.now, "bus_wait", "waiting", "waiting for bus")
        self._schedule_arbitrate(max(self.now, self.bus_busy_until))

    def _on_arbitrate(self, _cid: int) -> None:
        self._arb_times.discard(self.now)
        if not self.bus_queue:
            return
        if self.now < self.bus_busy_until:
            self._schedule_arbitrate(self.bus_busy_until)
            return
        self.bus_queue.sort()
        req_cycle, cid, _ = self.bus_queue.pop(0)
        self.stats.bus_wait_cycles += self.now - req_cycle
        self._transaction(self.cores[cid], wait=self.now - req_cycle)
        if self.bus_queue:
            self._schedule_arbitrate(self.bus_busy_until)

    # ================================================================== execution
    def _dispatch(self, c: Core) -> None:
        task, more = self.sched.next_task(c.id)
        if task is not None:
            c.task, c.pc, c.acc, c.waiting_dispatch = task, 0, 0, False
            self.task_spans[task.id] = {"task": task.id, "core": c.id, "start": self.now, "end": None,
                                        "instructions": len(task.instructions)}
            if self.cfg.scheduler != "static":
                self.events.emit(self.now, ET.TASK_ASSIGN, f"{ {'dynamic': 'Dynamic', 'sjf': 'Shortest-job-first', 'ljf': 'Longest-job-first'}[self.cfg.scheduler]} scheduler gives task T{task.id} to free core {c.id}",
                                 core=c.id, task=task.id)
            self.events.emit(self.now, ET.TASK_START, f"Core {c.id} starts task T{task.id} ({len(task.instructions)} instructions)",
                             core=c.id, task=task.id)
            self._issue(c)
        elif more:
            if not c.waiting_dispatch:
                self.events.emit(self.now, ET.CORE_WAIT, f"Core {c.id} waits: next task's dependencies are not complete", core=c.id)
            c.waiting_dispatch = True
            c.set_activity(self.now, "dependency_wait", "waiting", "waiting for task dependencies")
        else:
            c.finished = True
            c.set_activity(self.now, "idle", "idle", "no remaining tasks")
            self.events.emit(self.now, ET.CORE_IDLE, f"Core {c.id} has no more tasks", core=c.id)

    def _issue(self, c: Core) -> None:
        if c.task is None:
            return self._dispatch(c)
        task = c.task
        if c.pc >= len(task.instructions):
            return self._complete_task(c)
        ins = task.instructions[c.pc]
        c.current, c.issue_cycle = ins, self.now
        self.events.emit(self.now, ET.INSTR_ISSUE, f"Core {c.id} issues {ins.text()} (T{task.id}, pc={c.pc})",
                         core=c.id, task=task.id, instruction=ins.text(), address=ins.addr)
        if ins.op == "COMPUTE":
            c.acc += ins.add
            c.set_activity(self.now, "compute", "busy", f"computing for {ins.cycles} cycles")
            self.events.emit(self.now, ET.COMPUTE, f"Core {c.id} computes for {ins.cycles} cycles" + (f", acc += {ins.add}" if ins.add else ""),
                             core=c.id, task=task.id, instruction=ins.text(), latency=ins.cycles, result=c.acc)
            self._schedule(self.now + ins.cycles, PH_CORE, "complete", c.id)
        elif ins.op == "BARRIER":
            released = self.sync.arrive(ins.barrier, c.id)
            need = self.sync.barrier_participants.get(ins.barrier, 1)
            self.events.emit(self.now, ET.BARRIER_ARRIVE, f"Core {c.id} arrives at barrier {ins.barrier} "
                             f"({len(self.sync.barrier_waiting.get(ins.barrier, [])) if not released else need}/{need})",
                             core=c.id, task=task.id, instruction=ins.text())
            c.set_activity(self.now, "barrier_wait", "waiting", f"waiting at barrier {ins.barrier}")
            if released:
                self.events.emit(self.now, ET.BARRIER_RELEASE, f"Barrier {ins.barrier} complete: releasing cores {released}",
                                 core=c.id, task=task.id, instruction=ins.text(), result=released)
                for rc in released:
                    self._schedule(self.now + 1, PH_CORE, "complete", rc)
        else:
            self._memory_access(c, ins)

    def _complete_task(self, c: Core) -> None:
        task = c.task
        self.sched.mark_complete(task.id)
        c.tasks_completed.append(task.id)
        self.task_spans[task.id]["end"] = self.now
        self.events.emit(self.now, ET.TASK_COMPLETE, f"Core {c.id} completed task T{task.id}", core=c.id, task=task.id)
        c.task, c.current = None, None
        for other in self.cores:
            if other.waiting_dispatch:
                other.waiting_dispatch = False
                self._schedule(self.now, PH_CORE, "dispatch", other.id)
        self._dispatch(c)

    # ------------------------------------------------------------------ memory
    @staticmethod
    def _kind(ins: Instruction) -> str:
        if ins.op == "READ":
            return "read"
        if ins.op in ("WRITE", "UNLOCK"):
            return "write"
        return "rmw"

    def _memory_access(self, c: Core, ins: Instruction) -> None:
        kind = self._kind(ins)
        addr = ins.addr
        c.mem_ops += 1
        line = c.l1.lookup(addr)
        state = line.state if line else I
        action = self.proto.on_read(state) if kind == "read" else self.proto.on_write(state)
        if action.hit:
            c.l1.hits += 1
            c.l1.touch(line)
            self.events.emit(self.now, ET.L1_HIT, f"L1-{c.id} hit on {addr:#x} (state {state})",
                             core=c.id, task=c.task.id, instruction=ins.text(), address=addr, level="L1",
                             prev_state=state, new_state=action.next_state, latency=self.cfg.l1.latency)
            c.last_cache_activity = f"L1 hit {addr:#x}"
            if action.next_state != state:
                self.events.emit(self.now, ET.STATE_TRANSITION, f"L1-{c.id} line {c.l1.base_of(addr):#x}: {state} -> {action.next_state} (silent upgrade on write, no bus traffic)",
                                 core=c.id, task=c.task.id, address=c.l1.base_of(addr), level="L1",
                                 prev_state=state, new_state=action.next_state)
                line.state = action.next_state
            self._record_access(c, ins, "L1 hit", self.cfg.l1.latency)
            latency = self.cfg.l1.latency + (self.cfg.atomic_latency if kind == "rmw" else 0)
            c.set_activity(self.now, "cache", "busy", f"L1 access {addr:#x}")
            blocked = self._perform(c, ins, line)
            self._check_invariants()
            if not blocked:
                self._schedule(self.now + latency, PH_CORE, "complete", c.id)
            return
        c.l1.misses += 1
        what = "upgrade miss (line Shared, write needs ownership)" if state != I else "miss"
        self.events.emit(self.now, ET.L1_MISS, f"L1-{c.id} {what} on {addr:#x}: needs {action.bus_op}",
                         core=c.id, task=c.task.id, instruction=ins.text(), address=addr, level="L1",
                         prev_state=state, bus_message=action.bus_op, latency=self.cfg.l1.latency)
        c.last_cache_activity = f"L1 miss {addr:#x}"
        c.pending = {"ins": ins, "kind": kind, "requested": self.now + self.cfg.l1.latency}
        c.set_activity(self.now, "stall", "waiting", f"L1 lookup {addr:#x} (miss)")
        self._schedule(self.now + self.cfg.l1.latency, PH_BUS_ARRIVE, "bus_arrive", c.id)

    def _transaction(self, c: Core, wait: int) -> None:
        p = c.pending
        ins, kind, addr = p["ins"], p["kind"], p["ins"].addr
        l1 = c.l1
        base1 = l1.base_of(addr)
        line = l1.lookup(addr)
        state = line.state if line else I
        action = self.proto.on_read(state) if kind == "read" else self.proto.on_write(state)
        if action.hit:   # cannot happen: only this core's own transactions fill its L1
            raise SimulationError(f"core {c.id}: request for {addr:#x} became a hit while queued")
        bus_op = action.bus_op
        tenure = self.cfg.bus_delay
        data_latency = 0
        tid = c.task.id
        self.bus_owner, self.bus_op, self.bus_addr = c.id, bus_op, base1
        if bus_op == BUS_RD:
            self.stats.bus_rd += 1
        elif bus_op == BUS_RDX:
            self.stats.bus_rdx += 1
        else:
            self.stats.bus_upgr += 1
        tx = self.events.emit(self.now, ET.BUS_TRANSACTION, f"Bus granted to core {c.id} after {wait} cycle(s) waiting: {bus_op} {base1:#x}",
                              core=c.id, task=tid, instruction=ins.text(), address=base1, level="BUS", bus_message=bus_op,
                              source=f"L1-{c.id}", destination="all L1 snoopers", latency=wait)
        others = [o for o in self.cores if o.id != c.id]
        source_desc = ""
        if bus_op == BUS_UPGR:
            for o in others:
                self._snoop(o, base1, bus_op, c.id, tid)
            self.events.emit(self.now, ET.STATE_TRANSITION, f"L1-{c.id} line {base1:#x}: S -> M after BusUpgr",
                             core=c.id, task=tid, address=base1, level="L1", prev_state=state, new_state=M, bus_message=bus_op)
            line.state = M
            source_desc = "upgrade (no data)"
        else:
            supplied, supplier, other_copies, supply_ready = None, None, False, 0
            for o in others:
                ol = o.l1.lookup(base1)
                ready = ol.ready_at if ol else 0
                data, flushed, still_valid = self._snoop(o, base1, bus_op, c.id, tid)
                if data is not None and (supplied is None or flushed):
                    supplied, supplier, supply_ready = data, o.id, ready
                other_copies = other_copies or still_valid
            tenure += self.cfg.bus_delay          # data phase
            if supplied is not None:
                data_latency = max(0, supply_ready - (self.now + tenure)) + self.cfg.l1.latency
                self.stats.c2c_transfers += 1
                self.events.emit(self.now, ET.C2C_TRANSFER, f"L1-{supplier} supplies line {base1:#x} to L1-{c.id} (cache-to-cache)",
                                 core=c.id, task=tid, address=base1, level="BUS", bus_message="Data",
                                 source=f"L1-{supplier}", destination=f"L1-{c.id}", latency=data_latency)
                l2line = self.l2.lookup(base1)
                if l2line is None:
                    raise SimulationError(f"inclusion violated: {base1:#x} in L1-{supplier} but not in L2")
                self.l2.touch(l2line)
                data = supplied
                source_desc = f"cache-to-cache from L1-{supplier}"
            else:
                data, data_latency, source_desc = self._fetch_from_l2(c, base1, tid)
            new_state = self.proto.read_fill_state(other_copies) if kind == "read" else self.proto.write_fill_state()
            tenure += self._install_l1(c, base1, new_state, data, tid)
            line = l1.lookup(addr)
            line.ready_at = self.now + tenure + data_latency
            self.events.emit(self.now, ET.STATE_TRANSITION,
                             f"L1-{c.id} line {base1:#x}: {state} -> {new_state} after {bus_op}" +
                             (" (no other copies -> Exclusive)" if new_state == "E" else ""),
                             core=c.id, task=tid, address=base1, level="L1", prev_state=state, new_state=new_state, bus_message=bus_op)
        l1.touch(line)
        self.bus_busy_until = self.now + tenure
        self.stats.bus_busy_cycles += tenure
        if tx is not None:
            tx.details += f" | bus tenure {tenure} cycles, data: {source_desc} (+{data_latency} cycles)"
        c.last_cache_activity = f"{bus_op} {base1:#x}"
        self._record_access(c, ins, f"{bus_op} / {source_desc}", tenure + data_latency + wait + self.cfg.l1.latency)
        c.pending = None
        c.set_activity(self.now, "stall", "waiting", f"{bus_op} {base1:#x}: {source_desc}")
        blocked = self._perform(c, ins, line)
        self._check_invariants()
        if not blocked:
            self._schedule(self.now + tenure + data_latency + (self.cfg.atomic_latency if kind == "rmw" else 0), PH_CORE, "complete", c.id)
        self._schedule_arbitrate(self.bus_busy_until)

    def _snoop(self, o: Core, base1: int, bus_op: str, requester: int, tid: int):
        """Apply the protocol's snoop rule in core o. Returns (data or None, flushed, still_valid)."""
        ol = o.l1.lookup(base1)
        if ol is None:
            return None, False, False
        prev = ol.state
        sn = self.proto.on_snoop(prev, bus_op)
        data = None
        if sn.flush:
            self.stats.flushes += 1
            self._writeback_l1_to_l2(o, base1, ol.data, tid, why=f"Flush in response to {bus_op} from core {requester}")
            data = list(ol.data)
        elif sn.supplies_clean:
            data = list(ol.data)
        ol.state = sn.next_state
        if sn.next_state == I:
            self.stats.invalidations += 1
            self.events.emit(self.now, ET.INVALIDATION, f"L1-{o.id} invalidates {base1:#x} ({prev} -> I) on {bus_op} from core {requester}",
                             core=o.id, task=tid, address=base1, level="L1", prev_state=prev, new_state=I, bus_message=bus_op,
                             source=f"L1-{requester}", destination=f"L1-{o.id}")
        elif sn.next_state != prev:
            self.events.emit(self.now, ET.SNOOP, f"L1-{o.id} snoops {bus_op} on {base1:#x}: {prev} -> {sn.next_state}",
                             core=o.id, task=tid, address=base1, level="L1", prev_state=prev, new_state=sn.next_state,
                             bus_message=bus_op, source=f"L1-{requester}", destination=f"L1-{o.id}")
        return data, sn.flush, sn.next_state != I

    def _writeback_l1_to_l2(self, c: Core, base1: int, data: list[int], tid, why: str) -> None:
        l2line = self.l2.lookup(base1)
        if l2line is None:
            raise SimulationError(f"inclusion violated: dirty {base1:#x} in L1-{c.id} but not in L2")
        off = (base1 - self.l2.base_of(base1)) // WORD_SIZE
        l2line.data[off:off + len(data)] = list(data)
        l2line.dirty = True
        self.stats.writebacks_l1 += 1
        self.events.emit(self.now, ET.WRITEBACK, f"L1-{c.id} writes dirty line {base1:#x} back to L2: {why}",
                         core=c.id, task=tid, address=base1, level="L2", bus_message="Flush" if "Flush" in why else "WriteBack",
                         source=f"L1-{c.id}", destination="L2")

    def _fetch_from_l2(self, c: Core, base1: int, tid):
        l2line = self.l2.lookup(base1)
        if l2line is not None:
            self.l2.hits += 1
            self.l2.touch(l2line)
            inflight = max(0, l2line.ready_at - self.now)
            extra = max(self.cfg.l2.latency, inflight)
            src = "L2 hit" + (" (block still arriving from memory)" if inflight > self.cfg.l2.latency else "")
            self.events.emit(self.now, ET.L2_HIT, f"L2 hit on {base1:#x} for core {c.id}", core=c.id, task=tid,
                             address=base1, level="L2", latency=self.cfg.l2.latency, source="L2", destination=f"L1-{c.id}")
        else:
            self.l2.misses += 1
            base2 = self.l2.base_of(base1)
            self.events.emit(self.now, ET.L2_MISS, f"L2 miss on {base1:#x}: fetching block {base2:#x} from memory",
                             core=c.id, task=tid, address=base1, level="L2", latency=self.cfg.l2.latency)
            start = max(self.now, self.mem_busy_until)
            mwait = start - self.now
            self.mem_busy_until = start + self.cfg.memory_occupancy
            self.stats.mem_wait_cycles += mwait
            blk = self.mem.read_block(base2, self.l2.line_size)
            self.stats.mem_reads += 1
            self.mem.history.append({"cycle": self.now, "op": "read", "base": base2, "core": c.id})
            self.events.emit(self.now, ET.MEM_READ, f"Memory read of block {base2:#x} ({self.l2.line_size} B) into L2"
                             + (f", queued {mwait} cycles behind the DRAM channel" if mwait else ""),
                             core=c.id, task=tid, address=base2, level="MEM", latency=mwait + self.cfg.memory_latency,
                             source="MEM", destination="L2")
            l2line, victim = self.l2.install(base2, "V", blk)
            if victim is not None:
                self._evict_l2(victim, tid)
            extra, src = self.cfg.l2.latency + mwait + self.cfg.memory_latency, "L2 miss, memory"
            l2line.ready_at = self.now + extra
        off = (base1 - self.l2.base_of(base1)) // WORD_SIZE
        return list(l2line.data[off:off + self.cfg.l1.line_size // WORD_SIZE]), extra, src

    def _evict_l2(self, victim, tid) -> None:
        dirty = victim.dirty
        self.events.emit(self.now, ET.EVICTION, f"L2 evicts block {victim.base:#x}" + (" (dirty)" if dirty else ""),
                         task=tid, address=victim.base, level="L2", prev_state="V", new_state=I)
        for o in self.cores:
            for b in range(victim.base, victim.base + self.l2.line_size, self.cfg.l1.line_size):
                ol = o.l1.lookup(b)
                if ol is None:
                    continue
                prev = ol.state
                if prev == M:
                    off = (b - victim.base) // WORD_SIZE
                    victim.data[off:off + len(ol.data)] = list(ol.data)
                    dirty = True
                    self.stats.writebacks_l1 += 1
                    self.events.emit(self.now, ET.WRITEBACK, f"L1-{o.id} writes back Modified {b:#x} during L2 back-invalidation",
                                     core=o.id, task=tid, address=b, level="L2", bus_message="WriteBack", source=f"L1-{o.id}", destination="L2")
                o.l1.invalidate(b)
                self.stats.back_invalidations += 1
                self.events.emit(self.now, ET.BACK_INVALIDATION, f"Inclusive L2 eviction back-invalidates {b:#x} in L1-{o.id} ({prev} -> I)",
                                 core=o.id, task=tid, address=b, level="L1", prev_state=prev, new_state=I, source="L2", destination=f"L1-{o.id}")
        if dirty:
            self.mem_busy_until = max(self.now, self.mem_busy_until) + self.cfg.memory_occupancy
            self.mem.write_block(victim.base, victim.data)
            self.stats.writebacks_l2 += 1
            self.stats.mem_writes += 1
            self.mem.history.append({"cycle": self.now, "op": "write", "base": victim.base, "core": None})
            self.events.emit(self.now, ET.MEM_WRITE, f"Dirty L2 block {victim.base:#x} written back to memory (posted write buffer)",
                             task=tid, address=victim.base, level="MEM", source="L2", destination="MEM")

    def _install_l1(self, c: Core, base1: int, state: str, data: list[int], tid) -> int:
        _line, victim = c.l1.install(base1, state, data)
        extra = 0
        if victim is not None:
            self.events.emit(self.now, ET.EVICTION, f"L1-{c.id} evicts {victim.base:#x} (state {victim.state}) to make room for {base1:#x}",
                             core=c.id, task=tid, address=victim.base, level="L1", prev_state=victim.state, new_state=I)
            if victim.state == M:
                self._writeback_l1_to_l2(c, victim.base, victim.data, tid, why="eviction of Modified line")
                extra += self.cfg.bus_delay
        return extra

    def _perform(self, c: Core, ins: Instruction, line: CacheLine) -> bool:
        """Execute the load/store on L1 data. Returns True if the core blocked (failed LOCK)."""
        w = c.l1.word_of(ins.addr)
        tid = c.task.id
        old_val = line.data[w]
        self._traced = len(self.value_trace) < 50000
        if self._traced:
            self.value_trace.append({"cycle": self.now, "core": c.id, "task": tid, "op": ins.op, "addr": ins.addr,
                                     "old": old_val, "acc_before": c.acc})
        if ins.op == "READ":
            c.acc = line.data[w]
            self.stats.reads += 1
            self._trace_new(line.data[w])
            return False
        if line.state != M:
            raise SimulationError(f"core {c.id}: store to {ins.addr:#x} without ownership (state {line.state})")
        if ins.op == "WRITE":
            line.data[w] = c.acc if ins.value is None else ins.value
            self.stats.writes += 1
            self._trace_new(line.data[w])
            return False
        if ins.op == "ATOMIC_ADD":
            old = line.data[w]
            line.data[w] = old + ins.value
            c.acc = old
            self.stats.atomics += 1
            self._trace_new(old + ins.value)
            self.events.emit(self.now, ET.ATOMIC, f"Core {c.id} atomic add {ins.addr:#x}: {old} -> {old + ins.value}",
                             core=c.id, task=tid, instruction=ins.text(), address=ins.addr, level="L1", result=old + ins.value)
            return False
        if ins.op == "LOCK":
            self.stats.lock_ops += 1
            old = line.data[w]
            line.data[w] = 1
            self._trace_new(1, acquired=(old == 0))
            if old == 0:
                self.sync.acquired(ins.addr, c.id, self.now)
                self.events.emit(self.now, ET.LOCK_ACQUIRE, f"Core {c.id} acquires lock {ins.addr:#x} (test-and-set read 0)",
                                 core=c.id, task=tid, instruction=ins.text(), address=ins.addr, result="acquired")
                return False
            self.sync.block(ins.addr, c.id)
            holder = self.sync.owner.get(ins.addr)
            self.events.emit(self.now, ET.LOCK_BLOCKED, f"Core {c.id} finds lock {ins.addr:#x} held by core {holder}: blocks until release",
                             core=c.id, task=tid, instruction=ins.text(), address=ins.addr, result="blocked")
            c.set_activity(self.now, "lock_wait", "waiting", f"waiting for lock {ins.addr:#x}")
            return True
        if ins.op == "UNLOCK":
            self.stats.lock_ops += 1
            line.data[w] = 0
            self._trace_new(0)
            wake = self.sync.release(ins.addr, c.id, self.now)
            self.events.emit(self.now, ET.LOCK_RELEASE, f"Core {c.id} releases lock {ins.addr:#x}" +
                             (f"; waking core {wake}" if wake is not None else ""),
                             core=c.id, task=tid, instruction=ins.text(), address=ins.addr, result=wake)
            if wake is not None:
                self._schedule(self.now + 1, PH_CORE, "issue", wake)
            return False
        raise SimulationError(f"unsupported memory op {ins.op}")

    def _trace_new(self, value, **extra) -> None:
        if getattr(self, "_traced", False):
            self.value_trace[-1]["new"] = value
            self.value_trace[-1].update(extra)

    def _record_access(self, c: Core, ins: Instruction, outcome: str, latency: int) -> None:
        if len(self.access_history) < 20000:
            self.access_history.append({"cycle": self.now, "core": c.id, "task": c.task.id, "op": ins.op,
                                        "addr": ins.addr, "outcome": outcome, "latency": latency})

    # ================================================================== end of run
    def _finish_or_deadlock(self) -> None:
        if len(self.sched.completed) == len(self.workload.tasks):
            self.status = "completed"
            self.end_cycle = max([s["end"] for s in self.task_spans.values()] + [0])
            self.now = max(self.now, self.end_cycle)
            for c in self.cores:
                c.set_activity(self.end_cycle, "idle", "idle", "simulation complete")
            self.events.emit(self.end_cycle, ET.SIM_COMPLETE, f"All {len(self.workload.tasks)} tasks completed in {self.end_cycle} cycles")
        else:
            self.status = "deadlock"
            self.end_cycle = self.now
            blocked = [f"core {c.id}: {c.reason}" for c in self.cores if c.status == "waiting"]
            self.error = "Deadlock: no runnable events remain. " + "; ".join(blocked)
            for c in self.cores:
                c.set_activity(self.now, c.activity, c.status, c.reason)
            self.events.emit(self.now, ET.DEADLOCK, self.error)

    # ================================================================== inspection helpers
    def coherent_value(self, addr: int) -> int:
        for c in self.cores:
            line = c.l1.lookup(addr)
            if line is not None:
                return line.data[c.l1.word_of(addr)]
        l2line = self.l2.lookup(addr)
        if l2line is not None:
            return l2line.data[self.l2.word_of(addr)]
        return self.mem.peek(addr)

    def flush_all(self) -> None:
        """Write every dirty line back to memory (used by tests to prove no data loss)."""
        for c in self.cores:
            for si, _wi, line in c.l1.valid_lines():
                if line.state == M:
                    base = c.l1.base_from(si, line.tag)
                    self._writeback_l1_to_l2(c, base, line.data, None, why="final flush")
                    line.state = "S"
        for si, _wi, line in self.l2.valid_lines():
            if line.dirty:
                self.mem.write_block(self.l2.base_from(si, line.tag), line.data)
                line.dirty = False

    def invariant_violations(self) -> list[str]:
        v = []
        holders: dict[int, list[tuple[int, str, list[int]]]] = {}
        for c in self.cores:
            for si, _wi, line in c.l1.valid_lines():
                base = c.l1.base_from(si, line.tag)
                holders.setdefault(base, []).append((c.id, line.state, line.data))
                if line.state not in self.proto.states:
                    v.append(f"L1-{c.id} {base:#x} in state {line.state} not allowed by {self.proto.name}")
                l2line = self.l2.lookup(base)
                if l2line is None:
                    v.append(f"inclusion: L1-{c.id} holds {base:#x} but L2 does not")
                elif line.state != M:
                    off = (base - self.l2.base_of(base)) // WORD_SIZE
                    if l2line.data[off:off + len(line.data)] != line.data:
                        v.append(f"clean copy of {base:#x} in L1-{c.id} differs from L2")
        for base, hs in holders.items():
            owners = [h for h in hs if h[1] in (M, "E")]
            if owners and len(hs) > 1:
                v.append(f"SWMR violated on {base:#x}: " + ", ".join(f"L1-{h[0]}={h[1]}" for h in hs))
        return v

    def _check_invariants(self) -> None:
        if self.check:
            for msg in self.invariant_violations():
                self.violations.append(f"cycle {self.now}: {msg}")

    # ================================================================== snapshots
    def core_snapshot(self, c: Core, detail: bool = False) -> dict:
        now = self.end_cycle if self.end_cycle is not None else self.now
        acct = dict(c.acct)
        if self.end_cycle is None and now > c.since:
            acct[c.activity] += now - c.since
        d = {
            "id": c.id, "status": c.status, "reason": c.reason, "activity": c.activity,
            "task": c.task.id if c.task else None, "task_name": c.task.name if c.task else None,
            "pc": c.pc, "task_length": len(c.task.instructions) if c.task else 0,
            "instruction": c.current.text() if (c.current and c.task) else None,
            "acc": c.acc, "instructions_completed": c.instructions_completed,
            "tasks_completed": c.tasks_completed, "cache_activity": c.last_cache_activity,
            "l1": {"hits": c.l1.hits, "misses": c.l1.misses, "occupancy": c.l1.occupancy() * 100,
                   "hit_rate": c.l1.hits / (c.l1.hits + c.l1.misses) * 100 if (c.l1.hits + c.l1.misses) else 0.0},
            "cycles": acct,
        }
        if detail:
            d["timeline"] = [list(x) for x in c.timeline]
            d["upcoming"] = [i.text() for i in c.task.instructions[c.pc:c.pc + 8]] if c.task else []
            d["l1_lines"] = c.l1.snapshot()["lines"]
        return d

    def snapshot(self) -> dict:
        from .metrics import compute_metrics
        return {
            "status": self.status,
            "error": self.error,
            "cycle": self.now,
            "end_cycle": self.end_cycle,
            "next_event_cycle": self.next_event_cycle(),
            "protocol": self.cfg.protocol,
            "scheduler": self.cfg.scheduler,
            "num_cores": self.cfg.num_cores,
            "cores": [self.core_snapshot(c) for c in self.cores],
            "bus": {"busy": self.now < self.bus_busy_until, "owner": self.bus_owner if self.now < self.bus_busy_until else None,
                    "op": self.bus_op if self.now < self.bus_busy_until else None,
                    "addr": self.bus_addr if self.now < self.bus_busy_until else None,
                    "busy_until": self.bus_busy_until,
                    "queue": [{"core": cid, "since": t} for t, cid, _ in sorted(self.bus_queue)]},
            "l2": {"hits": self.l2.hits, "misses": self.l2.misses, "occupancy": self.l2.occupancy() * 100},
            "memory": {"reads": self.mem.reads, "writes": self.mem.writes},
            "sync": self.sync.snapshot(),
            "tasks_total": len(self.workload.tasks),
            "tasks_completed": len(self.sched.completed),
            "last_event_id": self.events.next_id - 1,
            "metrics": compute_metrics(self),
            "workload_name": self.workload.name,
        }
