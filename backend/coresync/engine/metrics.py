"""Performance metrics, all derived from simulator counters and core accounting.

Definitions (simulated time only - never wall-clock):
  T                  = total execution cycles = cycle at which the last task completes
  execution time     = T / clock_ghz  nanoseconds (nominal 1 GHz clock by default)
  Speedup            = T(1) / T(N)            (T(1): same workload + config on 1 core)
  Parallel efficiency= Speedup / N * 100
  Hit rate           = hits / (hits + misses) * 100
  CPU utilization    = busy cycles / (N * T) * 100, busy = compute + L1-hit service cycles
                       (miss service is a memory *stall*, reported separately)
  Coherence messages = bus transactions (BusRd + BusRdX + BusUpgr) + flushes + invalidations
  Memory contention  = cycles spent queued for the bus + cycles queued for the DRAM channel
  Load imbalance     = (max core busy / mean core busy - 1) * 100
"""
from __future__ import annotations

from typing import Optional

CLOCK_GHZ = 1.0


def pct(a: float, b: float) -> float:
    return (a / b * 100.0) if b else 0.0


def compute_metrics(sim, baseline_cycles: Optional[int] = None) -> dict:
    T = sim.end_cycle if sim.end_cycle is not None else sim.now
    N = sim.cfg.num_cores
    st = sim.stats
    cores = []
    tot = {k: 0 for k in ("compute", "cache", "stall", "bus_wait", "lock_wait", "barrier_wait", "dependency_wait", "idle")}
    for c in sim.cores:
        acct = dict(c.acct)
        if sim.end_cycle is None and sim.now > c.since:
            acct[c.activity] += sim.now - c.since
        busy = acct["compute"] + acct["cache"]
        waiting = acct["stall"] + acct["bus_wait"] + acct["lock_wait"] + acct["barrier_wait"] + acct["dependency_wait"]
        for k in tot:
            tot[k] += acct[k]
        acc = c.l1.hits + c.l1.misses
        cores.append({
            "core": c.id, "busy_cycles": busy, "compute_cycles": acct["compute"], "cache_cycles": acct["cache"], "stall_cycles": acct["stall"],
            "waiting_cycles": waiting, "bus_wait_cycles": acct["bus_wait"], "lock_wait_cycles": acct["lock_wait"],
            "barrier_wait_cycles": acct["barrier_wait"], "dependency_wait_cycles": acct["dependency_wait"],
            "idle_cycles": acct["idle"], "utilization": pct(busy, T),
            "instructions": c.instructions_completed, "tasks": list(c.tasks_completed),
            "l1_hits": c.l1.hits, "l1_misses": c.l1.misses, "l1_hit_rate": pct(c.l1.hits, acc),
        })
    busy_total = tot["compute"] + tot["cache"]
    l1h = sum(c.l1.hits for c in sim.cores)
    l1m = sum(c.l1.misses for c in sim.cores)
    l2h, l2m = sim.l2.hits, sim.l2.misses
    busies = [c["busy_cycles"] for c in cores]
    mean_busy = sum(busies) / len(busies) if busies else 0
    imbalance = ((max(busies) / mean_busy - 1) * 100) if mean_busy else 0.0
    speedup = (baseline_cycles / T) if (baseline_cycles and T) else None
    return {
        "total_cycles": T,
        "execution_time_ns": T / CLOCK_GHZ,
        "num_cores": N,
        "instructions": st.instructions,
        "ipc": (st.instructions / T) if T else 0.0,
        "speedup": speedup,
        "parallel_efficiency": (speedup / N * 100) if speedup is not None else None,
        "baseline_cycles": baseline_cycles,
        "cpu_utilization": pct(busy_total, N * T),
        "busy_cycles": busy_total,
        "compute_cycles": tot["compute"],
        "cache_cycles": tot["cache"],
        "memory_stall_cycles": tot["stall"],
        "waiting_cycles": tot["stall"] + tot["bus_wait"] + tot["lock_wait"] + tot["barrier_wait"] + tot["dependency_wait"],
        "bus_wait_cycles": tot["bus_wait"],
        "lock_wait_cycles": tot["lock_wait"],
        "barrier_wait_cycles": tot["barrier_wait"],
        "dependency_wait_cycles": tot["dependency_wait"],
        "idle_cycles": tot["idle"],
        "l1_hits": l1h, "l1_misses": l1m,
        "l1_hit_rate": pct(l1h, l1h + l1m), "l1_miss_rate": pct(l1m, l1h + l1m),
        "l2_hits": l2h, "l2_misses": l2m,
        "l2_hit_rate": pct(l2h, l2h + l2m), "l2_miss_rate": pct(l2m, l2h + l2m),
        "cache_hit_rate": pct(l1h, l1h + l1m), "cache_miss_rate": pct(l1m, l1h + l1m),
        "memory_accesses": st.reads + st.writes + st.atomics + st.lock_ops,
        "reads": st.reads, "writes": st.writes, "atomics": st.atomics, "lock_ops": st.lock_ops,
        "main_memory_reads": st.mem_reads, "main_memory_writes": st.mem_writes,
        "bus_transactions": st.bus_transactions,
        "bus_rd": st.bus_rd, "bus_rdx": st.bus_rdx, "bus_upgr": st.bus_upgr,
        "coherence_messages": st.coherence_messages,
        "invalidations": st.invalidations, "back_invalidations": st.back_invalidations,
        "flushes": st.flushes,
        "writebacks": st.writebacks_l1 + st.writebacks_l2,
        "writebacks_l1_to_l2": st.writebacks_l1, "writebacks_l2_to_mem": st.writebacks_l2,
        "c2c_transfers": st.c2c_transfers,
        "memory_contention_cycles": st.bus_wait_cycles + st.mem_wait_cycles,
        "dram_wait_cycles": st.mem_wait_cycles,
        "avg_bus_wait": (st.bus_wait_cycles / st.bus_transactions) if st.bus_transactions else 0.0,
        "bus_utilization": pct(st.bus_busy_cycles, T),
        "max_bus_queue": st.max_bus_queue,
        "load_imbalance": imbalance,
        "lock_acquisitions": sim.sync.lock_acquisitions,
        "lock_contentions": sim.sync.lock_contentions,
        "per_core": cores,
    }
