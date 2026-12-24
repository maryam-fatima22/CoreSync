"""Set-associative cache model with LRU / FIFO / RANDOM replacement.

The same class models private L1 caches (states M/E/S/I) and the shared L2
(states V/I plus a dirty bit). Each line stores real word data so that the
simulator can return actual values and demonstrate lost updates.
"""
from __future__ import annotations

import random
from dataclasses import dataclass, field
from typing import Optional

from .config import WORD_SIZE, CacheConfig

INVALID = "I"


@dataclass
class CacheLine:
    tag: int = -1
    state: str = INVALID
    dirty: bool = False          # used by L2 (L1 dirtiness == state M)
    data: list[int] = field(default_factory=list)
    last_used: int = 0           # logical timestamp for LRU
    inserted: int = 0            # logical timestamp for FIFO
    ready_at: int = 0            # simulated cycle at which the line's data has actually arrived

    @property
    def valid(self) -> bool:
        return self.state != INVALID


@dataclass
class Victim:
    base: int
    state: str
    dirty: bool
    data: list[int]


class Cache:
    def __init__(self, name: str, cfg: CacheConfig, seed: int = 0):
        self.name = name
        self.cfg = cfg
        self.line_size = cfg.line_size
        self.words_per_line = cfg.line_size // WORD_SIZE
        self.num_sets = cfg.num_sets
        self.ways = cfg.associativity
        self.sets: list[list[CacheLine]] = [
            [CacheLine(data=[0] * self.words_per_line) for _ in range(self.ways)]
            for _ in range(self.num_sets)
        ]
        self._tick = 0
        self._rng = random.Random(f"{seed}:{name}")
        # statistics
        self.hits = 0
        self.misses = 0
        self.evictions = 0

    # ---------------------------------------------------------------- geometry
    def base_of(self, addr: int) -> int:
        return (addr // self.line_size) * self.line_size

    def index_of(self, addr: int) -> int:
        return (addr // self.line_size) % self.num_sets

    def tag_of(self, addr: int) -> int:
        return (addr // self.line_size) // self.num_sets

    def word_of(self, addr: int) -> int:
        return (addr % self.line_size) // WORD_SIZE

    def base_from(self, set_index: int, tag: int) -> int:
        return (tag * self.num_sets + set_index) * self.line_size

    # ---------------------------------------------------------------- access
    def lookup(self, addr: int) -> Optional[CacheLine]:
        """Return the valid line holding addr, or None. Does not change stats."""
        s = self.sets[self.index_of(addr)]
        tag = self.tag_of(addr)
        for line in s:
            if line.valid and line.tag == tag:
                return line
        return None

    def touch(self, line: CacheLine) -> None:
        self._tick += 1
        line.last_used = self._tick

    def _choose_way(self, addr: int) -> int:
        s = self.sets[self.index_of(addr)]
        for i, line in enumerate(s):
            if not line.valid:
                return i
        policy = self.cfg.replacement
        if policy == "LRU":
            return min(range(self.ways), key=lambda i: (s[i].last_used, i))
        if policy == "FIFO":
            return min(range(self.ways), key=lambda i: (s[i].inserted, i))
        return self._rng.randrange(self.ways)

    def install(self, addr: int, state: str, data: list[int], dirty: bool = False, ready_at: int = 0) -> tuple[CacheLine, Optional[Victim]]:
        """Allocate a line for addr. Returns (new_line, evicted_victim_or_None)."""
        assert self.lookup(addr) is None, f"{self.name}: install of already-present line {addr:#x}"
        idx = self.index_of(addr)
        way = self._choose_way(addr)
        line = self.sets[idx][way]
        victim = None
        if line.valid:
            victim = Victim(self.base_from(idx, line.tag), line.state, line.dirty, list(line.data))
            self.evictions += 1
        self._tick += 1
        line.tag = self.tag_of(addr)
        line.state = state
        line.dirty = dirty
        line.data = list(data)
        line.inserted = self._tick
        line.last_used = self._tick
        line.ready_at = ready_at
        return line, victim

    def invalidate(self, addr: int) -> Optional[CacheLine]:
        line = self.lookup(addr)
        if line is not None:
            line.state = INVALID
            line.dirty = False
        return line

    # ---------------------------------------------------------------- inspection
    def valid_lines(self) -> list[tuple[int, int, CacheLine]]:
        out = []
        for si, s in enumerate(self.sets):
            for wi, line in enumerate(s):
                if line.valid:
                    out.append((si, wi, line))
        return out

    def occupancy(self) -> float:
        total = self.num_sets * self.ways
        return len(self.valid_lines()) / total if total else 0.0

    def snapshot(self, include_invalid: bool = False) -> dict:
        lines = []
        for si, s in enumerate(self.sets):
            for wi, line in enumerate(s):
                if line.valid or include_invalid:
                    lines.append({
                        "set": si,
                        "way": wi,
                        "valid": line.valid,
                        "tag": line.tag if line.valid else None,
                        "base": self.base_from(si, line.tag) if line.valid else None,
                        "state": line.state,
                        "dirty": line.dirty,
                        "data": list(line.data) if line.valid else [],
                        "last_used": line.last_used,
                        "inserted": line.inserted,
                    })
        acc = self.hits + self.misses
        return {
            "name": self.name,
            "config": self.cfg.model_dump(),
            "num_sets": self.num_sets,
            "ways": self.ways,
            "words_per_line": self.words_per_line,
            "hits": self.hits,
            "misses": self.misses,
            "evictions": self.evictions,
            "hit_rate": (self.hits / acc * 100) if acc else 0.0,
            "occupancy": self.occupancy() * 100,
            "lines": lines,
        }
