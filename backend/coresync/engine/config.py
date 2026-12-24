"""Processor configuration models.

All sizes are in bytes, all latencies are in simulated clock cycles.
A *word* is 4 bytes; every memory instruction operates on one aligned word.
"""
from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field, model_validator

WORD_SIZE = 4

ReplacementPolicy = Literal["LRU", "FIFO", "RANDOM"]
Protocol = Literal["MSI", "MESI"]
SchedulingPolicy = Literal["static", "dynamic", "sjf", "ljf"]


def _is_pow2(x: int) -> bool:
    return x > 0 and (x & (x - 1)) == 0


class CacheConfig(BaseModel):
    size_bytes: int = Field(1024, ge=16, le=1 << 22, description="Total capacity in bytes")
    line_size: int = Field(32, ge=4, le=512, description="Cache-line (block) size in bytes")
    associativity: int = Field(2, ge=1, le=64, description="Ways per set")
    latency: int = Field(1, ge=1, le=1000, description="Lookup / access latency in cycles")
    replacement: ReplacementPolicy = "LRU"

    @model_validator(mode="after")
    def _check_geometry(self) -> "CacheConfig":
        if not _is_pow2(self.line_size):
            raise ValueError("line_size must be a power of two")
        if not _is_pow2(self.size_bytes):
            raise ValueError("size_bytes must be a power of two")
        if self.size_bytes % (self.line_size * self.associativity) != 0:
            raise ValueError("size_bytes must be divisible by line_size * associativity")
        sets = self.size_bytes // (self.line_size * self.associativity)
        if sets < 1 or not _is_pow2(sets):
            raise ValueError("number of sets (size / (line * ways)) must be a power of two >= 1")
        return self

    @property
    def num_sets(self) -> int:
        return self.size_bytes // (self.line_size * self.associativity)

    @property
    def num_lines(self) -> int:
        return self.size_bytes // self.line_size


class ProcessorConfig(BaseModel):
    num_cores: int = Field(4, ge=1, le=8)
    l1: CacheConfig = CacheConfig(size_bytes=512, line_size=32, associativity=2, latency=1)
    l2: CacheConfig = CacheConfig(size_bytes=8192, line_size=32, associativity=8, latency=10)
    memory_latency: int = Field(100, ge=1, le=10000)
    memory_occupancy: int = Field(16, ge=1, le=10000, description="Cycles the single DRAM channel is busy per block transfer (bandwidth limit)")
    bus_delay: int = Field(2, ge=1, le=1000, description="Cycles per bus phase: every transaction has a command phase, plus a data phase when a block moves")
    atomic_latency: int = Field(2, ge=0, le=1000, description="Extra cycles for an atomic read-modify-write")
    protocol: Protocol = "MESI"
    scheduler: SchedulingPolicy = "dynamic"
    seed: int = Field(42, description="Seed for RANDOM replacement and workload generation")

    @model_validator(mode="after")
    def _check_hierarchy(self) -> "ProcessorConfig":
        if self.l2.line_size < self.l1.line_size:
            raise ValueError("L2 line size must be >= L1 line size (inclusive hierarchy)")
        if self.l2.size_bytes < self.l1.size_bytes:
            raise ValueError("L2 capacity must be >= L1 capacity (inclusive hierarchy)")
        return self

    def warnings(self) -> list[str]:
        w = []
        if self.l2.size_bytes < self.l1.size_bytes * self.num_cores:
            w.append("L2 is smaller than the sum of all L1 caches: inclusion will cause frequent back-invalidations.")
        if self.l2.latency <= self.l1.latency:
            w.append("L2 latency is not larger than L1 latency, which is unusual for a real hierarchy.")
        if self.memory_latency <= self.l2.latency:
            w.append("Memory latency is not larger than L2 latency, which is unusual for a real hierarchy.")
        return w
