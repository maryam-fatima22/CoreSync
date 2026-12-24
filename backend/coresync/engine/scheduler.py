"""Static and dynamic task schedulers.

STATIC  - before execution, tasks (in dependency order) are dealt round-robin
          to cores; task i goes to core i mod N. Assignments never change. A core
          whose next task still has unfinished dependencies waits.
DYNAMIC - one global ready queue (dependency order). Whenever a core becomes
          free it takes the first task whose dependencies are complete. Tasks
          are never preempted, so a task runs entirely on the core that picked
          it; "migration" here means a task is not bound to any core in advance.
SJF     - like DYNAMIC, but the queue is sorted shortest task first
          (task length = number of instructions). Best average finish time.
LJF     - like DYNAMIC, but the queue is sorted longest task first (the classic
          LPT load-balancing rule). Usually the best total time.
All policies are non-preemptive and every task is ready at cycle 0 unless it
has dependencies; ties keep the original task order.
"""
from __future__ import annotations

from typing import Optional

from .workload import Task, Workload, topo_order


class Scheduler:
    policy = ""

    def __init__(self, workload: Workload, num_cores: int):
        self.num_cores = num_cores
        self.order = topo_order(workload.tasks)
        self.deps = {t.id: set(t.depends_on) for t in workload.tasks}
        self.completed: set[int] = set()
        self.started: set[int] = set()
        self.assignment: dict[int, int] = {}   # task id -> core id (filled as tasks start, or upfront for static)

    def is_ready(self, task: Task) -> bool:
        return self.deps[task.id] <= self.completed

    def mark_complete(self, task_id: int) -> None:
        self.completed.add(task_id)

    def all_started(self) -> bool:
        return len(self.started) == len(self.order)

    def next_task(self, core_id: int) -> tuple[Optional[Task], bool]:
        """Return (task, more_work_possible). task None + True means wait."""
        raise NotImplementedError

    def remaining_for(self, core_id: int) -> int:
        raise NotImplementedError

    def plan(self) -> dict[int, list[int]]:
        raise NotImplementedError


class StaticScheduler(Scheduler):
    policy = "static"

    def __init__(self, workload: Workload, num_cores: int):
        super().__init__(workload, num_cores)
        self.queues: dict[int, list[Task]] = {c: [] for c in range(num_cores)}
        for i, t in enumerate(self.order):
            self.queues[i % num_cores].append(t)
            self.assignment[t.id] = i % num_cores

    def next_task(self, core_id: int):
        q = self.queues[core_id]
        if not q:
            return None, False
        if self.is_ready(q[0]):
            t = q.pop(0)
            self.started.add(t.id)
            return t, True
        return None, True

    def remaining_for(self, core_id: int) -> int:
        return len(self.queues[core_id])

    def plan(self):
        return {c: [t.id for t in q] for c, q in self.queues.items()}


class DynamicScheduler(Scheduler):
    policy = "dynamic"

    def __init__(self, workload: Workload, num_cores: int):
        super().__init__(workload, num_cores)
        self.queue: list[Task] = list(self.order)

    def next_task(self, core_id: int):
        if not self.queue:
            return None, False
        for i, t in enumerate(self.queue):
            if self.is_ready(t):
                self.queue.pop(i)
                self.started.add(t.id)
                self.assignment[t.id] = core_id
                return t, True
        return None, True

    def remaining_for(self, core_id: int) -> int:
        return len(self.queue)

    def plan(self):
        return {"queue": [t.id for t in self.queue]}


class ShortestJobFirst(DynamicScheduler):
    policy = "sjf"

    def __init__(self, workload: Workload, num_cores: int):
        super().__init__(workload, num_cores)
        self.queue.sort(key=lambda t: len(t.instructions))   # stable: ties keep task order


class LongestJobFirst(DynamicScheduler):
    policy = "ljf"

    def __init__(self, workload: Workload, num_cores: int):
        super().__init__(workload, num_cores)
        self.queue.sort(key=lambda t: -len(t.instructions))


def make_scheduler(policy: str, workload: Workload, num_cores: int) -> Scheduler:
    if policy == "static":
        return StaticScheduler(workload, num_cores)
    if policy == "dynamic":
        return DynamicScheduler(workload, num_cores)
    if policy == "sjf":
        return ShortestJobFirst(workload, num_cores)
    if policy == "ljf":
        return LongestJobFirst(workload, num_cores)
    raise ValueError(f"unknown scheduling policy {policy!r}")
