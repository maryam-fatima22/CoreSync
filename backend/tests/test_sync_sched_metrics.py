"""Unit + integration tests: synchronisation, scheduling, metrics, determinism."""
import pytest

from coresync.engine.config import ProcessorConfig
from coresync.engine.lab import SweepRequest, SyncLabRequest, run_sweep, run_sync_lab
from coresync.engine.metrics import compute_metrics
from coresync.engine.simulator import Simulator
from coresync.engine.workload import (GeneratorParams, Workload, atomic_workload, false_sharing_workload,
                                      generate_workload, mutex_workload, parse_workload_text, race_workload)

from .helpers import C, cfg, sim_text, task

PROTOS = ["MSI", "MESI"]


# ------------------------------------------------------------------ synchronisation
@pytest.mark.parametrize("proto", PROTOS)
def test_race_condition_loses_updates(proto):
    w = race_workload(20, num_tasks=2)
    s = Simulator(cfg(protocol=proto), w, check_invariants=True).run()
    final = s.coherent_value(0x2000)
    assert final < 40                                # interleaved read-modify-write loses updates
    assert not s.violations                          # ...even though coherence itself is correct


@pytest.mark.parametrize("proto", PROTOS)
@pytest.mark.parametrize("cores", [2, 4])
def test_mutex_prevents_lost_updates_and_excludes(proto, cores):
    w = mutex_workload(15, num_tasks=cores)
    s = Simulator(cfg(protocol=proto, num_cores=cores), w, check_invariants=True).run()
    assert s.status == "completed"
    assert s.coherent_value(0x2000) == 15 * cores
    assert s.sync.overlapping_sections() == []       # critical sections never overlap
    assert s.sync.violations == []
    assert len(s.sync.sections) == 15 * cores
    assert s.sync.lock_contentions > 0


@pytest.mark.parametrize("proto", PROTOS)
@pytest.mark.parametrize("cores", [2, 8])
def test_atomic_add_never_loses_updates(proto, cores):
    s = Simulator(cfg(protocol=proto, num_cores=cores), atomic_workload(25, num_tasks=cores), check_invariants=True).run()
    assert s.coherent_value(0x2000) == 25 * cores
    assert not s.violations


@pytest.mark.parametrize("proto", PROTOS)
def test_false_sharing_generates_extra_coherence_traffic(proto):
    c = cfg(protocol=proto, num_cores=4)
    shared = Simulator(c, false_sharing_workload(4, 30, padded=False), check_invariants=True).run()
    padded = Simulator(c, false_sharing_workload(4, 30, padded=True, line_size=32), check_invariants=True).run()
    for s in (shared, padded):
        assert [s.coherent_value(a) for a in s.workload.watch] == [30] * 4   # logically independent: no lost updates
    assert shared.stats.invalidations > 50 and padded.stats.invalidations == 0
    assert shared.stats.coherence_messages > padded.stats.coherence_messages
    assert shared.end_cycle > padded.end_cycle


def test_barrier_synchronises_tasks():
    s = sim_text("task 0\n COMPUTE 50\n BARRIER 1\n WRITE 0x100 1\n"
                 "task 1\n COMPUTE 5\n BARRIER 1\n READ 0x100\n", protocol="MESI")
    assert s.status == "completed"
    w1 = [t for t in s.value_trace if t["op"] == "WRITE"][0]
    r1 = [t for t in s.value_trace if t["op"] == "READ"][0]
    assert r1["cycle"] >= 51 and w1["cycle"] >= 51   # neither passed the barrier before core 0 arrived
    assert s.cores[1].acct["barrier_wait"] >= 45


def test_barrier_with_too_few_cores_is_reported_as_deadlock():
    w = parse_workload_text("task 0\n BARRIER 0\ntask 1\n BARRIER 0\ntask 2\n BARRIER 0\n")
    assert w.warnings(2)
    s = Simulator(cfg(num_cores=2), w).run()
    assert s.status == "deadlock" and "Deadlock" in s.error


# ------------------------------------------------------------------ scheduling
def _imbalanced():
    return Workload(tasks=[task(0, C(400)), task(1, C(400)), task(2, C(50)), task(3, C(50)),
                           task(4, C(50)), task(5, C(50))])


def test_static_assignment_is_round_robin_and_fixed():
    s = Simulator(cfg(num_cores=2, scheduler="static"), _imbalanced()).run()
    assert s.sched.assignment == {0: 0, 1: 1, 2: 0, 3: 1, 4: 0, 5: 1}
    assert s.cores[0].tasks_completed == [0, 2, 4]
    assert s.end_cycle == 500


def test_dynamic_scheduling_balances_load():
    w = Workload(tasks=[task(0, C(400)), task(1, C(50)), task(2, C(50)), task(3, C(50)), task(4, C(400))])
    st = Simulator(cfg(num_cores=2, scheduler="static"), w).run()       # core0: 400+50+400
    dy = Simulator(cfg(num_cores=2, scheduler="dynamic"), w).run()
    assert dy.end_cycle < st.end_cycle
    assert compute_metrics(dy)["load_imbalance"] < compute_metrics(st)["load_imbalance"]
    assert compute_metrics(st)["idle_cycles"] > compute_metrics(dy)["idle_cycles"]


def test_dependencies_respected():
    w = Workload(tasks=[task(0, C(100)), task(1, C(10), deps=[0]), task(2, C(10), deps=[1])])
    for policy in ("static", "dynamic"):
        s = Simulator(cfg(num_cores=3, scheduler=policy), w).run()
        sp = s.task_spans
        assert sp[1]["start"] >= sp[0]["end"] and sp[2]["start"] >= sp[1]["end"]
        assert s.end_cycle == 120
        assert compute_metrics(s)["dependency_wait_cycles"] > 0 or policy == "static"


def test_cyclic_dependencies_rejected():
    with pytest.raises(ValueError):
        Workload(tasks=[task(0, C(1), deps=[1]), task(1, C(1), deps=[0])])


# ------------------------------------------------------------------ metrics
def test_performance_formulas():
    w = Workload(tasks=[task(i, C(100)) for i in range(4)])
    one = Simulator(cfg(num_cores=1), w).run()
    four = Simulator(cfg(num_cores=4), w).run()
    m = compute_metrics(four, baseline_cycles=one.end_cycle)
    assert one.end_cycle == 400 and four.end_cycle == 100
    assert m["speedup"] == pytest.approx(4.0)
    assert m["parallel_efficiency"] == pytest.approx(100.0)
    assert m["cpu_utilization"] == pytest.approx(100.0)
    assert m["idle_cycles"] == 0


def test_hit_rate_formula_and_utilisation_accounting():
    s = sim_text("task 0\n READ 0x100\n READ 0x100\n READ 0x104\n READ 0x108\n", num_cores=1)
    m = compute_metrics(s)
    assert m["l1_hits"] == 3 and m["l1_misses"] == 1
    assert m["cache_hit_rate"] == pytest.approx(75.0) and m["cache_miss_rate"] == pytest.approx(25.0)
    pc = m["per_core"][0]
    total = sum(v for k, v in pc.items() if k in ("busy_cycles", "waiting_cycles", "idle_cycles"))
    assert total == m["total_cycles"]               # every cycle is accounted for exactly once


@pytest.mark.parametrize("cat", ["shared_memory", "write_heavy", "false_sharing", "memory_intensive"])
def test_counters_match_event_log(cat):
    w = generate_workload(GeneratorParams(category=cat, num_tasks=4, instructions_per_task=60))
    s = Simulator(cfg(num_cores=4), w, check_invariants=True).run()
    ev = s.events.events
    count = lambda t: sum(1 for e in ev if e.type == t)
    m = compute_metrics(s)
    assert count("L1_HIT") == m["l1_hits"] and count("L1_MISS") == m["l1_misses"]
    assert count("L2_HIT") == m["l2_hits"] and count("L2_MISS") == m["l2_misses"]
    assert count("INVALIDATION") == m["invalidations"]
    assert count("BUS_TRANSACTION") == m["bus_transactions"]
    assert count("WRITEBACK") == m["writebacks_l1_to_l2"]
    assert count("C2C_TRANSFER") == m["c2c_transfers"]
    assert count("INSTR_COMPLETE") == m["instructions"] == w.total_instructions()
    assert sum(1 for e in ev if e.type == "BUS_TRANSACTION" and e.bus_message == "BusUpgr") == m["bus_upgr"]
    assert not s.violations


# ------------------------------------------------------------------ integration
ALL_CATS = ["cpu_intensive", "memory_intensive", "read_heavy", "write_heavy", "shared_memory",
            "balanced_parallel", "imbalanced_parallel", "false_sharing"]


@pytest.mark.parametrize("cat", ALL_CATS)
@pytest.mark.parametrize("proto", PROTOS)
@pytest.mark.parametrize("cores", [1, 3, 8])
def test_end_to_end_workloads_keep_invariants(cat, proto, cores):
    w = generate_workload(GeneratorParams(category=cat, num_tasks=6, instructions_per_task=50, seed=7))
    s = Simulator(cfg(num_cores=cores, protocol=proto, scheduler="dynamic"), w, check_invariants=True).run()
    assert s.status == "completed"
    assert not s.violations
    assert s.stats.instructions == w.total_instructions()


def test_shared_memory_final_values_match_sequential_program_order_per_word():
    # each core writes distinct words of the same lines; after the run every word must hold its last write
    text = "\n".join(f"task {t}\n" + "\n".join(f" WRITE {0x500 + 4 * t:#x} {t * 100 + k}\n READ {0x500 + 4 * ((t + 1) % 4):#x}"
                                                for k in range(10)) for t in range(4))
    s = sim_text(text, num_cores=4, protocol="MSI")
    assert not s.violations
    s.flush_all()
    for t in range(4):
        assert s.mem.peek(0x500 + 4 * t) == t * 100 + 9    # no dirty data silently lost


def test_reproducible_results():
    w = generate_workload(GeneratorParams(category="shared_memory", num_tasks=8, instructions_per_task=80))
    c = ProcessorConfig(num_cores=4, l1=dict(size_bytes=256, line_size=32, associativity=2, latency=1, replacement="RANDOM"))
    a = Simulator(c, w).run()
    b = Simulator(c, w).run()
    assert a.end_cycle == b.end_cycle
    assert [e.to_dict() for e in a.events.events] == [e.to_dict() for e in b.events.events]


def test_more_cores_speed_up_parallel_work():
    rows = run_sweep(SweepRequest(sweep="cores", generator=GeneratorParams(category="cpu_intensive", num_tasks=8)))["rows"]
    cyc = [r["total_cycles"] for r in rows]
    assert cyc == sorted(cyc, reverse=True)
    assert rows[-1]["speedup"] > 4


def test_step_semantics():
    w = race_workload(3)
    s = Simulator(cfg(), w)
    s.step_event()
    assert s.events.next_id > 0 and s.now == 0
    t = s.next_event_cycle()
    s.step_cycle()
    assert s.now == t and (s.next_event_cycle() is None or s.next_event_cycle() > t)
    s.run_until(50)
    assert s.now == 50
    s.run()
    assert s.status == "completed"


def test_sync_lab_api_results():
    race = run_sync_lab(SyncLabRequest(experiment="race", iterations=20))
    assert race["lost_updates"] > 0 and not race["correct"]
    assert race["lost_updates"] == sum(1 for t in race["trace"] if t.get("overwrote_unseen"))
    assert run_sync_lab(SyncLabRequest(experiment="mutex", iterations=10))["correct"]
    assert run_sync_lab(SyncLabRequest(experiment="atomic", iterations=10))["correct"]
    fs = run_sync_lab(SyncLabRequest(experiment="false_sharing", iterations=20, num_cores=2))
    assert fs["slowdown"] > 1 and fs["extra_coherence_messages"] > 0
