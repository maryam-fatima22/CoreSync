# CoreSync — Design, Assumptions and Limitations

This document records the architectural decisions behind the simulator. Where
the specification left a choice open, it gives the options and the choice made.

## 1. Engine architecture

The engine (`backend/coresync/engine`) is independent of the web layer. Its
components map onto the specification's list as follows.

| Spec component | Implementation |
|---|---|
| Simulation Controller | `Simulator.step_event / step_cycle / run_until / run` |
| Clock Manager | `Simulator.now` + the event heap (time jumps to the next event) |
| Core Manager | `Core` dataclass: task, pc, accumulator, status, cycle accounting, timeline |
| Instruction Executor | `Simulator._issue`, `_memory_access`, `_perform` |
| Task Scheduler | `scheduler.py` (`StaticScheduler`, `DynamicScheduler`) |
| Cache Manager | `cache.py` (`Cache`) |
| Cache Coherence Engine | `coherence.py` tables + `Simulator._transaction / _snoop` |
| Memory Manager | `memory.py` + `_fetch_from_l2 / _evict_l2 / _install_l1` |
| Interconnect Manager | bus queue, arbitration, tenure (`_on_bus_arrive`, `_on_arbitrate`) |
| Synchronization Manager | `sync.py` (`SyncManager`) |
| Event Manager | `events.py` (`EventManager`, `SimEvent`) |
| Metrics Collector | `Counters` in `simulator.py` + `metrics.py` |

### Discrete-event model and same-cycle ordering

Pending work is a heap keyed by `(cycle, phase, core id, sequence)`. The clock
jumps straight to the next key, so operations take as many cycles as their
latency says, not one each.

Within one cycle:
1. **BUS_ARRIVE**: miss requests join the bus queue,
2. **CORE**: instruction completion, issue and task dispatch, lowest core id first,
3. **ARBITRATE**: the bus grants a waiting request.

Arbitration therefore sees every request that arrived in that cycle. Ties are
broken by core id, then by insertion sequence. There is no wall-clock input
anywhere, and RANDOM replacement uses a seeded generator per cache, so the same
configuration and workload always produce an identical event log (tested).

### Step semantics

* **Step event**: pop and process exactly one heap entry.
* **Step cycle**: advance to the next cycle that has any activity, then process
  every entry for that cycle. Cycles with no activity are skipped.
* **Run** (real time): every 100 ms the backend advances `speed × 0.1`
  simulated cycles and broadcasts the new state. **Max** runs as fast as possible
  in chunks.

### Blocked operations

* **Bus contention**: the core status is `waiting` (bus_wait) until it is granted.
* **Lock held**: the core is put in the lock's FIFO wait queue (no spinning) and
  woken one cycle after UNLOCK. It then re-executes its test-and-set.
* **Barrier**: the core waits until all participating tasks arrive. Every
  waiter is released together, one cycle after the last arrival.
* **Dependencies**: a core with no runnable task waits (dependency_wait) and is
  re-dispatched whenever a task completes.
* **Deadlock**: if no events remain while tasks are unfinished, the run ends with
  status `deadlock` and a message naming each blocked core. One case that
  triggers this is a barrier with more tasks than cores, because tasks are not
  preempted. The Workload Manager warns about that case.

## 2. Timing model

| Path | Cycles seen by the core |
|---|---|
| L1 hit | `l1.latency` (+ `atomic_latency` for RMW) |
| Miss / upgrade | `l1.latency` tag check → bus queue wait → bus tenure + data latency |

The **bus is split-transaction**. Its occupancy per transaction is:

* `bus_delay` for the command phase,
* `+ bus_delay` for the data phase when a block moves,
* `+ bus_delay` for each evicted Modified L1 line written back.

The **data latency overlaps** with later bus transactions:

| Data source | Latency |
|---|---|
| Cache-to-cache | owner's `l1.latency` |
| L2 hit | `l2.latency` |
| L2 miss | `l2.latency + DRAM queueing + memory_latency` |

Main memory has one channel that is busy for `memory_occupancy` cycles per block
transfer, so memory bandwidth is contended as well.

**Ordering point.** All coherence actions are resolved atomically at bus grant:
snoops, state changes, data movement, and the load/store itself. Transient
states (e.g. IS_D) are not modelled. To keep the timing causal, every line
records when its data actually arrives (`ready_at`). A later cache-to-cache
supply, or an L2 hit on a block still arriving from memory, waits for that time.

*Why not an atomic bus?* An earlier version held the bus for the whole memory
access. That serialised all memory traffic, and even CPU-bound workloads could
not scale past about 2.5×. The split-transaction model gives textbook-like
scaling while keeping coherence trivially correct.

## 3. Memory hierarchy decisions

* **L2 is INCLUSIVE.** Every valid L1 line is also in L2. When L2 evicts a
  block, every L1 copy inside it is back-invalidated. Modified data is merged
  into the victim first, and a dirty victim is then written to memory.
  *Alternatives considered:* exclusive (more complex victim handling) and NINE
  (non-inclusive, non-exclusive: needs snoop filtering decisions). Inclusive is
  the common textbook model and makes the coherence invariants easy to state
  and check.
* Coherence state (M/E/S/I) lives only in L1. L2 holds data plus a dirty bit.
* All caches are **write-back, write-allocate**.
* Every Flush (a Modified owner answering a snoop) also updates L2. Clean L1
  copies (S/E) therefore always equal the L2 copy. This is checked as an
  invariant.
* The L2 line size must be ≥ the L1 line size. An L2 block may contain several
  L1 lines.
* A dirty L2 writeback to memory uses a posted write buffer. It occupies the
  DRAM channel but adds no latency to the requester.

## 4. Coherence protocols

Both protocols are defined as data in `coherence.py`:
* processor-side rules: `on_read`, `on_write` (hit or which bus transaction is needed),
* snoop rules: `(state, BusRd | BusRdX | BusUpgr) → (next state, flush?, supplies clean data?)`,
* the fill state after a read miss.

| Behaviour | MSI | MESI (Illinois style) |
|---|---|---|
| Read miss | always fills in **S** | fills in **E** if no other copy exists, else **S** |
| Write to E | n/a | silent E→M, no bus traffic |
| Clean cache-to-cache transfer | no | an E holder supplies data on BusRd / BusRdX |

In both protocols:
* a write to S issues **BusUpgr**, which invalidates the other copies without moving data,
* a write miss issues **BusRdX**,
* a Modified owner flushes on BusRd (M→S) or on BusRdX (M→I).

The UI's state diagram and transition table are generated from these same
tables. The "×N" counts on the diagram are transitions observed in the event log.

**Hit/miss convention:** an L1 access is a hit only if it completes without a bus
transaction, so a store to a Shared line counts as a miss.

## 5. Instruction set

Each task has one accumulator register, `acc`.

| Instruction | Semantics |
|---|---|
| `COMPUTE n [+k]` | busy for n cycles; `acc += k` |
| `READ a` | `acc ← mem[a]` |
| `WRITE a [v]` | `mem[a] ← v`, or `acc` when v is omitted |
| `ATOMIC_ADD a k` | indivisibly: `acc ← mem[a]; mem[a] += k` (needs M) |
| `LOCK a` / `UNLOCK a` | atomic test-and-set on word a / write 0 and wake one waiter |
| `BARRIER id` | wait for every task that contains barrier id |

Addresses are byte addresses aligned to 4-byte words. Values are unbounded
integers, so overflow cannot mask a lost update.

## 6. Scheduling

* **Static**: tasks in dependency (topological) order are dealt round-robin
  before the run (task i → core i mod N). The assignment never changes.
* **Dynamic**: one global ready queue. A free core takes the first task whose
  dependencies are complete.
* Tasks are **not preempted** in either policy. Under dynamic scheduling a task
  is not bound to a core in advance, but once started it runs to completion on
  that core. Mid-task migration is not implemented.

## 7. Metric definitions

All metrics come from engine counters and per-core cycle accounting. Every
simulated cycle of every core falls into exactly one category: compute, cache
(L1 hit service), stall (miss service), bus_wait, lock_wait, barrier_wait,
dependency_wait or idle (tested).

| Metric | Definition |
|---|---|
| T | cycle at which the last task completes |
| Execution time | T ns at a nominal 1 GHz clock |
| Speedup | T(1) / T(N); T(1) re-simulates the same workload and config with one core |
| Parallel efficiency | Speedup / N × 100 |
| CPU utilisation | busy / (N × T) × 100, busy = compute + L1-hit service (memory stalls are not busy) |
| Hit / miss rate | hits / (hits + misses) × 100, per level |
| Coherence messages | BusRd + BusRdX + BusUpgr + flushes + invalidations |
| Memory contention | cycles queued for the bus + cycles queued for the DRAM channel |
| Load imbalance | (max core busy / mean core busy − 1) × 100 |

A test checks that the counters match the event log for every counted event type.

## 8. Correctness checks (`check_invariants=True`)

After every access the simulator can verify:
* single-writer / multiple-reader: an M or E line has no other valid copy,
* no state outside the protocol (e.g. no E under MSI),
* inclusion: every L1 line is present in L2,
* every clean copy equals L2.

The test suite also verifies:
* an invalid line is never returned,
* dirty data survives eviction and back-invalidation (`flush_all` then read memory),
* mutex critical sections never overlap,
* atomics never lose updates,
* results are reproducible.

## 8b. Probe sandbox (interactive Coherence/Memory pages and lessons)

`ProbeSession` owns a normal `Simulator` with an empty workload. Each access
gives the target core a one-instruction task, calls the same `_memory_access`
path used by full runs, and drains the event heap until that access completes.
Afterwards the clock advances to `max(end, bus_busy_until)` so the next access
starts on an idle bus. Results (latency, hops, bus transactions, states) are
therefore identical to what the engine produces inside a full simulation for
the same isolated access; there is no separate model in the frontend.

## 9. Assumptions and limitations

* Cores are in-order and blocking: one outstanding memory operation per core,
  no out-of-order execution, store buffers or prefetching. The memory model is
  therefore sequentially consistent.
* No instruction fetch or I-cache. Only data accesses are modelled.
* Coherence uses an atomic ordering point with no transient states (see §2).
  Timing is realistic but it is not a cycle-accurate model of a real bus
  protocol.
* L2 is a single bank with fixed latency. L2 port contention is not modelled.
* Only a snooping bus is modelled. There are no directories and no NoC.
* Locks block in a wait queue instead of spinning, which keeps the event log
  readable. The test-and-set itself still produces real ownership traffic.
* Execution time is in simulated cycles. The ns figure assumes 1 GHz and is
  nominal. Results describe this model, not measurements of physical hardware.
* Up to 250 000 events are recorded per live run. Counters remain exact beyond
  that point, and sweeps run without event recording.
* One live simulation session per backend process (a single-user lab tool).
  Experiments persist to `backend/data/experiments.json`.
