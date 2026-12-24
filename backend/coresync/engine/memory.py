"""Main memory: a sparse word-addressed store (unwritten words read as 0)."""
from __future__ import annotations

from .config import WORD_SIZE


class MainMemory:
    def __init__(self, latency: int, initial: dict[int, int] | None = None):
        self.latency = latency
        self.words: dict[int, int] = dict(initial or {})
        self.reads = 0       # block reads (L2 fills)
        self.writes = 0      # block writebacks
        self.history: list[dict] = []   # recent block operations for the UI

    def read_block(self, base: int, nbytes: int) -> list[int]:
        self.reads += 1
        return [self.words.get(base + i * WORD_SIZE, 0) for i in range(nbytes // WORD_SIZE)]

    def write_block(self, base: int, data: list[int]) -> None:
        self.writes += 1
        for i, v in enumerate(data):
            self.words[base + i * WORD_SIZE] = v

    def peek(self, addr: int) -> int:
        return self.words.get(addr - addr % WORD_SIZE, 0)

    def snapshot(self, limit: int = 256) -> dict:
        items = sorted(self.words.items())[:limit]
        return {"latency": self.latency, "reads": self.reads, "writes": self.writes,
                "words": [{"addr": a, "value": v} for a, v in items], "history": self.history[-200:]}
