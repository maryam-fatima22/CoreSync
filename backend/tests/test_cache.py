"""Unit tests: cache geometry, lookup, replacement policies, memory hierarchy."""
import pytest
from pydantic import ValidationError

from coresync.engine.cache import Cache
from coresync.engine.config import CacheConfig, ProcessorConfig
from coresync.engine.simulator import Simulator
from coresync.engine.workload import Workload

from .helpers import R, W, cfg, sim_text, task


def mk(size=128, line=16, ways=2, policy="LRU"):
    return Cache("t", CacheConfig(size_bytes=size, line_size=line, associativity=ways, replacement=policy))


def test_geometry_and_decomposition():
    c = mk(size=128, line=16, ways=2)           # 4 sets
    assert c.num_sets == 4 and c.words_per_line == 4
    a = 0x1234
    assert c.base_of(a) == 0x1230
    assert c.index_of(a) == (0x1234 // 16) % 4
    assert c.base_from(c.index_of(a), c.tag_of(a)) == 0x1230
    assert c.word_of(0x1238) == 2


def test_lookup_hit_after_install_and_invalid_not_returned():
    c = mk()
    assert c.lookup(0x40) is None
    c.install(0x40, "S", [1, 2, 3, 4])
    line = c.lookup(0x48)
    assert line is not None and line.data[c.word_of(0x48)] == 3
    c.invalidate(0x40)
    assert c.lookup(0x40) is None          # an invalid line is never returned as valid


def _same_set_addrs(c, n):
    return [c.base_from(0, t) for t in range(n)]


def test_lru_replacement():
    c = mk(ways=2)
    a, b, d = _same_set_addrs(c, 3)
    c.install(a, "S", [0] * 4)
    c.install(b, "S", [0] * 4)
    c.touch(c.lookup(a))                   # a is now most recently used
    _, victim = c.install(d, "S", [0] * 4)
    assert victim.base == b


def test_fifo_replacement():
    c = mk(ways=2, policy="FIFO")
    a, b, d = _same_set_addrs(c, 3)
    c.install(a, "S", [0] * 4)
    c.install(b, "S", [0] * 4)
    c.touch(c.lookup(a))                   # recency does not matter for FIFO
    _, victim = c.install(d, "S", [0] * 4)
    assert victim.base == a


def test_random_replacement_is_deterministic_per_seed():
    def victims(seed):
        c = Cache("t", CacheConfig(size_bytes=128, line_size=16, associativity=2, replacement="RANDOM"), seed=seed)
        addrs = _same_set_addrs(c, 12)
        out = []
        for x in addrs:
            _, v = c.install(x, "S", [0] * 4)
            out.append(v.base if v else None)
        return out
    assert victims(1) == victims(1)
    assert len(set(victims(1)[2:])) > 1


def test_invalid_cache_configs_rejected():
    with pytest.raises(ValidationError):
        CacheConfig(size_bytes=100, line_size=16, associativity=2)
    with pytest.raises(ValidationError):
        CacheConfig(size_bytes=128, line_size=24, associativity=1)
    with pytest.raises(ValidationError):
        ProcessorConfig(num_cores=9)
    with pytest.raises(ValidationError):
        ProcessorConfig(l1=CacheConfig(size_bytes=512, line_size=64), l2=CacheConfig(size_bytes=8192, line_size=32))


def test_hierarchy_latencies_l2_miss_then_hit():
    s = sim_text("task 0\n READ 0x1000\n READ 0x1000\n", num_cores=1)
    c = s.cfg
    st = s.stats
    assert s.l2.misses == 1 and s.mem.reads == 1
    assert s.cores[0].l1.misses == 1 and s.cores[0].l1.hits == 1
    # tag check + command + data phase + L2 + memory, then a 1-cycle hit
    assert s.end_cycle == c.l1.latency + 2 * c.bus_delay + c.l2.latency + c.memory_latency + c.l1.latency
    assert st.bus_rd == 1


def test_l2_hit_after_l1_eviction():
    # tiny direct-mapped L1 of 2 lines; three conflicting lines force evictions served by L2
    small = CacheConfig(size_bytes=64, line_size=32, associativity=1)
    w = Workload(tasks=[task(0, R(0x0), R(0x40), R(0x0))])
    s = Simulator(ProcessorConfig(num_cores=1, l1=small), w, check_invariants=True).run()
    assert s.cores[0].l1.evictions >= 1
    assert s.l2.hits == 1 and s.l2.misses == 2
    assert not s.violations


def test_dirty_eviction_writes_back_and_data_survives():
    small = CacheConfig(size_bytes=64, line_size=32, associativity=1)
    w = Workload(tasks=[task(0, W(0x0, 7), R(0x40), R(0x80), R(0x0))])
    s = Simulator(ProcessorConfig(num_cores=1, l1=small), w, check_invariants=True).run()
    assert s.stats.writebacks_l1 >= 1
    assert s.cores[0].acc == 7                       # value came back after eviction
    s.flush_all()
    assert s.mem.peek(0x0) == 7


def test_inclusive_l2_back_invalidation_preserves_dirty_data():
    l1 = CacheConfig(size_bytes=64, line_size=32, associativity=2)
    l2 = CacheConfig(size_bytes=64, line_size=32, associativity=1)  # 2 sets, direct-mapped
    w = Workload(tasks=[task(0, W(0x0, 42), R(0x40), R(0x80))])     # 0x80 conflicts with 0x0 in L2
    s = Simulator(ProcessorConfig(num_cores=1, l1=l1, l2=l2), w, check_invariants=True).run()
    assert s.stats.back_invalidations >= 1
    assert s.cores[0].l1.lookup(0x0) is None
    assert s.mem.peek(0x0) == 42                     # Modified data merged and written to memory
    assert not s.violations
