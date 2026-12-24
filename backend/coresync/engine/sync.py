"""Synchronization manager: lock wait queues and barriers.

Locks are real memory words. LOCK performs an atomic test-and-set on the lock
word through the cache hierarchy (so it needs exclusive ownership and creates
coherence traffic). If the old value was non-zero the core *blocks*: it is
placed in this manager's FIFO wait queue for that address instead of spinning
(a futex-like model that keeps the event log readable). UNLOCK writes 0 to the
lock word and wakes the first waiter, which retries its test-and-set.

The manager also records critical-section intervals so tests can verify that
mutual exclusion was never violated.
"""
from __future__ import annotations

from collections import deque


class SyncManager:
    def __init__(self, barrier_participants: dict[int, int]):
        self.waiters: dict[int, deque[int]] = {}
        self.owner: dict[int, int] = {}                  # lock addr -> core id
        self.acquired_at: dict[int, int] = {}
        self.sections: list[tuple[int, int, int, int]] = []   # (lock, core, start, end)
        self.barrier_participants = dict(barrier_participants)
        self.barrier_waiting: dict[int, list[int]] = {}
        self.barrier_generation: dict[int, int] = {}
        self.lock_acquisitions = 0
        self.lock_contentions = 0
        self.barrier_releases = 0
        self.violations: list[str] = []

    # ------------------------------------------------------------------ locks
    def acquired(self, lock: int, core: int, cycle: int) -> None:
        if lock in self.owner:
            self.violations.append(f"cycle {cycle}: core {core} acquired lock {lock:#x} held by core {self.owner[lock]}")
        self.owner[lock] = core
        self.acquired_at[lock] = cycle
        self.lock_acquisitions += 1

    def block(self, lock: int, core: int) -> None:
        self.lock_contentions += 1
        self.waiters.setdefault(lock, deque()).append(core)

    def release(self, lock: int, core: int, cycle: int) -> int | None:
        """Returns the core to wake, if any."""
        if self.owner.get(lock) != core:
            self.violations.append(f"cycle {cycle}: core {core} released lock {lock:#x} it does not own")
        else:
            self.sections.append((lock, core, self.acquired_at.pop(lock), cycle))
            del self.owner[lock]
        q = self.waiters.get(lock)
        if q:
            return q.popleft()
        return None

    # ------------------------------------------------------------------ barriers
    def arrive(self, barrier: int, core: int) -> list[int] | None:
        """Returns the list of cores to release if this arrival completes the barrier."""
        waiting = self.barrier_waiting.setdefault(barrier, [])
        waiting.append(core)
        if len(waiting) >= self.barrier_participants.get(barrier, 1):
            self.barrier_waiting[barrier] = []
            self.barrier_generation[barrier] = self.barrier_generation.get(barrier, 0) + 1
            self.barrier_releases += 1
            return waiting
        return None

    def overlapping_sections(self) -> list[tuple]:
        """Pairs of critical sections on the same lock that overlap in time."""
        bad = []
        by_lock: dict[int, list] = {}
        for s in self.sections:
            by_lock.setdefault(s[0], []).append(s)
        for lock, secs in by_lock.items():
            secs.sort(key=lambda s: s[2])
            for a, b in zip(secs, secs[1:]):
                if b[2] < a[3]:
                    bad.append((a, b))
        return bad

    def snapshot(self) -> dict:
        return {
            "locks": [{"addr": a, "owner": c, "since": self.acquired_at.get(a),
                       "waiters": list(self.waiters.get(a, []))} for a, c in self.owner.items()],
            "barriers": [{"id": b, "participants": n, "waiting": self.barrier_waiting.get(b, []),
                          "generation": self.barrier_generation.get(b, 0)} for b, n in self.barrier_participants.items()],
            "lock_acquisitions": self.lock_acquisitions,
            "lock_contentions": self.lock_contentions,
            "barrier_releases": self.barrier_releases,
            "violations": self.violations,
        }
