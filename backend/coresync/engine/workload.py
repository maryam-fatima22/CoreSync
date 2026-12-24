"""Workload model, a tiny assembly language, and workload generators.

Every task has one accumulator register ``acc``. Instruction semantics:

  COMPUTE n [+k]      busy for n cycles; optionally acc += k
  READ addr           acc <- mem[addr]
  WRITE addr [v]      mem[addr] <- v   (or acc when v is omitted)
  ATOMIC_ADD addr k   atomically: acc <- mem[addr]; mem[addr] += k
  LOCK addr           acquire spin-lock word at addr (atomic test-and-set)
  UNLOCK addr         release lock (writes 0, wakes a waiter)
  BARRIER id          wait until every task that uses barrier id arrives

Addresses are byte addresses and must be word (4-byte) aligned. Values are
Python ints (unbounded) so overflow never hides a lost update.
"""
from __future__ import annotations

import random
import re
from collections import Counter
from typing import Literal, Optional

from pydantic import BaseModel, Field, model_validator

from .config import WORD_SIZE

Op = Literal["COMPUTE", "READ", "WRITE", "LOCK", "UNLOCK", "ATOMIC_ADD", "BARRIER"]
MEMORY_OPS = {"READ", "WRITE", "LOCK", "UNLOCK", "ATOMIC_ADD"}


class Instruction(BaseModel):
    op: Op
    addr: Optional[int] = None
    value: Optional[int] = None      # WRITE immediate / ATOMIC_ADD increment
    cycles: Optional[int] = None     # COMPUTE duration
    add: int = 0                     # COMPUTE accumulator increment
    barrier: Optional[int] = None

    @model_validator(mode="after")
    def _check(self) -> "Instruction":
        if self.op in MEMORY_OPS:
            if self.addr is None:
                raise ValueError(f"{self.op} requires an address")
            if self.addr < 0 or self.addr % WORD_SIZE:
                raise ValueError(f"address {self.addr:#x} must be non-negative and {WORD_SIZE}-byte aligned")
        if self.op == "COMPUTE" and (self.cycles is None or self.cycles < 1):
            raise ValueError("COMPUTE requires cycles >= 1")
        if self.op == "ATOMIC_ADD" and self.value is None:
            self.value = 1
        if self.op == "BARRIER" and self.barrier is None:
            raise ValueError("BARRIER requires an id")
        return self

    def text(self) -> str:
        if self.op == "COMPUTE":
            return f"COMPUTE {self.cycles}" + (f" +{self.add}" if self.add else "")
        if self.op == "WRITE":
            return f"WRITE {self.addr:#x}" + ("" if self.value is None else f" {self.value}")
        if self.op == "ATOMIC_ADD":
            return f"ATOMIC_ADD {self.addr:#x} {self.value}"
        if self.op == "BARRIER":
            return f"BARRIER {self.barrier}"
        return f"{self.op} {self.addr:#x}"


class Task(BaseModel):
    id: int
    name: str = ""
    instructions: list[Instruction]
    depends_on: list[int] = Field(default_factory=list)


class Workload(BaseModel):
    name: str = "workload"
    category: str = "custom"
    description: str = ""
    tasks: list[Task]
    initial_memory: dict[int, int] = Field(default_factory=dict)
    watch: list[int] = Field(default_factory=list, description="Addresses whose final values are reported")

    @model_validator(mode="after")
    def _check(self) -> "Workload":
        if not self.tasks:
            raise ValueError("workload must contain at least one task")
        ids = [t.id for t in self.tasks]
        if len(set(ids)) != len(ids):
            raise ValueError("task ids must be unique")
        idset = set(ids)
        for t in self.tasks:
            for d in t.depends_on:
                if d not in idset:
                    raise ValueError(f"task {t.id} depends on unknown task {d}")
                if d == t.id:
                    raise ValueError(f"task {t.id} depends on itself")
        topo_order(self.tasks)  # raises on cycles
        for t in self.tasks:
            ls = [i.addr for i in t.instructions if i.op == "LOCK"]
            us = [i.addr for i in t.instructions if i.op == "UNLOCK"]
            if Counter(ls) != Counter(us):
                raise ValueError(f"task {t.id}: every LOCK must have a matching UNLOCK")
        return self

    def total_instructions(self) -> int:
        return sum(len(t.instructions) for t in self.tasks)

    def barrier_participants(self) -> dict[int, int]:
        out: dict[int, int] = {}
        for t in self.tasks:
            for b in {i.barrier for i in t.instructions if i.op == "BARRIER"}:
                out[b] = out.get(b, 0) + 1
        return out

    def warnings(self, num_cores: int) -> list[str]:
        w = []
        bp = self.barrier_participants()
        for b, n in bp.items():
            if n > num_cores:
                w.append(f"Barrier {b} has {n} participating tasks but only {num_cores} cores: tasks are not preempted, so this will deadlock.")
        return w


def topo_order(tasks: list[Task]) -> list[Task]:
    """Stable topological order (Kahn, lowest original position first)."""
    pos = {t.id: i for i, t in enumerate(tasks)}
    by_id = {t.id: t for t in tasks}
    indeg = {t.id: len(set(t.depends_on)) for t in tasks}
    children: dict[int, list[int]] = {t.id: [] for t in tasks}
    for t in tasks:
        for d in set(t.depends_on):
            children[d].append(t.id)
    ready = sorted([tid for tid, n in indeg.items() if n == 0], key=pos.get)
    out = []
    while ready:
        tid = ready.pop(0)
        out.append(by_id[tid])
        for c in children[tid]:
            indeg[c] -= 1
            if indeg[c] == 0:
                ready.append(c)
                ready.sort(key=pos.get)
    if len(out) != len(tasks):
        raise ValueError("task dependencies contain a cycle")
    return out


# --------------------------------------------------------------------- assembly
_NUM = r"(0x[0-9a-fA-F]+|\d+)"


def _int(s: str) -> int:
    return int(s, 0)


def parse_task_text(task_id: int, text: str) -> list[Instruction]:
    out = []
    for lineno, raw in enumerate(text.splitlines(), 1):
        line = raw.split("#", 1)[0].split(";", 1)[0].strip()
        if not line:
            continue
        parts = line.replace(",", " ").split()
        op = parts[0].upper()
        args = parts[1:]
        try:
            if op == "COMPUTE":
                ins = Instruction(op="COMPUTE", cycles=_int(args[0]), add=_int(args[1].lstrip("+")) if len(args) > 1 else 0)
            elif op in ("READ", "LOCK", "UNLOCK"):
                ins = Instruction(op=op, addr=_int(args[0]))
            elif op == "WRITE":
                ins = Instruction(op="WRITE", addr=_int(args[0]), value=_int(args[1]) if len(args) > 1 else None)
            elif op == "ATOMIC_ADD":
                ins = Instruction(op="ATOMIC_ADD", addr=_int(args[0]), value=_int(args[1]) if len(args) > 1 else 1)
            elif op == "BARRIER":
                ins = Instruction(op="BARRIER", barrier=_int(args[0]))
            else:
                raise ValueError(f"unknown instruction {op!r}")
        except (IndexError, ValueError) as e:
            raise ValueError(f"task {task_id}, line {lineno}: {e if str(e) else 'bad operands'} -> {raw.strip()!r}")
        out.append(ins)
    if not out:
        raise ValueError(f"task {task_id} has no instructions")
    return out


def parse_workload_text(text: str, name: str = "custom") -> Workload:
    """Format:
        task 0 [after 1,2]
          READ 0x100
          ...
        task 1
          ...
    """
    tasks: list[Task] = []
    cur_id: Optional[int] = None
    cur_deps: list[int] = []
    buf: list[str] = []

    def flush():
        if cur_id is not None:
            tasks.append(Task(id=cur_id, name=f"T{cur_id}", instructions=parse_task_text(cur_id, "\n".join(buf)), depends_on=cur_deps))

    for raw in text.splitlines():
        m = re.match(r"^\s*task\s+(\d+)(?:\s+after\s+([\d,\s]+))?\s*:?\s*$", raw, re.I)
        if m:
            flush()
            cur_id = int(m.group(1))
            cur_deps = [int(x) for x in re.split(r"[,\s]+", m.group(2).strip())] if m.group(2) else []
            buf = []
        else:
            if cur_id is None and raw.split("#")[0].strip():
                raise ValueError("instructions must follow a 'task N' header")
            buf.append(raw)
    flush()
    return Workload(name=name, category="custom", tasks=tasks)


def workload_to_text(w: Workload) -> str:
    lines = []
    for t in w.tasks:
        hdr = f"task {t.id}" + (f" after {','.join(map(str, t.depends_on))}" if t.depends_on else "")
        lines.append(hdr)
        lines.extend("  " + i.text() for i in t.instructions)
        lines.append("")
    return "\n".join(lines)


# --------------------------------------------------------------------- generators
Category = Literal["cpu_intensive", "memory_intensive", "read_heavy", "write_heavy", "shared_memory",
                   "balanced_parallel", "imbalanced_parallel", "false_sharing"]

CATEGORY_INFO = {
    "cpu_intensive": "Long COMPUTE bursts with few memory accesses to private data. Scales almost linearly.",
    "memory_intensive": "Streams over private arrays larger than L1, so most accesses miss and hit L2 or memory.",
    "read_heavy": "90% reads over a shared array. Lines settle in S and are shared without traffic.",
    "write_heavy": "Mostly writes to a shared array. Ownership ping-pongs between cores, causing invalidations.",
    "shared_memory": "Every task reads and writes the same small shared region, causing heavy coherence traffic.",
    "balanced_parallel": "Equal-sized tasks with a mix of compute and private memory accesses.",
    "imbalanced_parallel": "Task sizes vary widely (geometric), which exposes static-scheduling load imbalance.",
    "false_sharing": "Each task updates its own counter, but the counters sit in one cache line unless padded.",
}


class GeneratorParams(BaseModel):
    category: Category = "balanced_parallel"
    num_tasks: int = Field(4, ge=1, le=64)
    instructions_per_task: int = Field(40, ge=1, le=5000)
    read_ratio: float = Field(0.7, ge=0, le=1, description="Fraction of memory operations that are reads")
    memory_ratio: float = Field(0.5, ge=0, le=1, description="Fraction of instructions that access memory")
    shared_fraction: float = Field(0.0, ge=0, le=1, description="Fraction of memory accesses that hit the shared region")
    base_address: int = Field(0x1000, ge=0)
    private_bytes: int = Field(256, ge=4, le=1 << 20, description="Size of each task's private region")
    shared_bytes: int = Field(64, ge=4, le=1 << 20, description="Size of the shared region")
    compute_cycles: int = Field(4, ge=1, le=1000)
    dependencies: Literal["none", "chain", "fork_join"] = "none"
    padded: bool = False
    line_size: int = Field(32, ge=4, description="Used to pad false-sharing counters")
    seed: int = 42


def _align(x: int) -> int:
    return x - x % WORD_SIZE


def generate_workload(p: GeneratorParams) -> Workload:
    rng = random.Random(p.seed)
    cat = p.category
    read_ratio, mem_ratio, shared = p.read_ratio, p.memory_ratio, p.shared_fraction
    sizes = [p.instructions_per_task] * p.num_tasks
    private_bytes, compute = p.private_bytes, p.compute_cycles
    if cat == "cpu_intensive":
        mem_ratio, compute = min(mem_ratio, 0.1), max(compute, 12)
    elif cat == "memory_intensive":
        mem_ratio, private_bytes = max(mem_ratio, 0.9), max(private_bytes, 4096)
    elif cat == "read_heavy":
        read_ratio, shared = 0.9, max(shared, 0.6)
    elif cat == "write_heavy":
        read_ratio, shared = 0.2, max(shared, 0.6)
    elif cat == "shared_memory":
        shared = max(shared, 0.9)
    elif cat == "imbalanced_parallel":
        sizes = [max(1, int(p.instructions_per_task * 2 * (0.5 ** (i % 4)) * (1 + 0.25 * (i // 4)))) for i in range(p.num_tasks)]
        sizes = [max(1, int(s * rng.uniform(0.8, 1.2))) for s in sizes]
    elif cat == "false_sharing":
        return false_sharing_workload(p.num_tasks, p.instructions_per_task, p.base_address, p.padded, p.line_size)

    shared_base = p.base_address
    priv_base = _align(shared_base + p.shared_bytes + 0x100)
    tasks = []
    for t in range(p.num_tasks):
        my_base = priv_base + t * (private_bytes + 0x100)
        ins: list[Instruction] = []
        stream = 0
        for _ in range(sizes[t]):
            if rng.random() < mem_ratio:
                if rng.random() < shared:
                    addr = shared_base + _align(rng.randrange(0, p.shared_bytes))
                elif cat == "memory_intensive":
                    addr = my_base + (stream % private_bytes)   # sequential streaming
                    stream += 4 * 8                               # stride: one access per 32B block
                else:
                    addr = my_base + _align(rng.randrange(0, private_bytes))
                if rng.random() < read_ratio:
                    ins.append(Instruction(op="READ", addr=addr))
                else:
                    ins.append(Instruction(op="WRITE", addr=addr, value=rng.randrange(1, 100)))
            else:
                ins.append(Instruction(op="COMPUTE", cycles=max(1, int(compute * rng.uniform(0.5, 1.5)))))
        deps: list[int] = []
        if p.dependencies == "chain" and t > 0:
            deps = [t - 1]
        elif p.dependencies == "fork_join" and p.num_tasks > 2:
            if t == p.num_tasks - 1:
                deps = list(range(1, p.num_tasks - 1))
            elif t > 0:
                deps = [0]
        tasks.append(Task(id=t, name=f"T{t}", instructions=ins, depends_on=deps))
    return Workload(name=f"{cat.replace('_', ' ').title()} ({p.num_tasks} tasks)", category=cat,
                    description=CATEGORY_INFO[cat], tasks=tasks)


# --------------------------------------------------------------------- lab workloads
def race_workload(iterations: int, addr: int = 0x2000, num_tasks: int = 2, compute: int = 1) -> Workload:
    body = []
    for _ in range(iterations):
        body += [Instruction(op="READ", addr=addr), Instruction(op="COMPUTE", cycles=compute, add=1), Instruction(op="WRITE", addr=addr)]
    return Workload(name="Race condition", category="sync_race",
                    description="Unsynchronised read-increment-write of one shared counter.",
                    tasks=[Task(id=i, name=f"T{i}", instructions=list(body)) for i in range(num_tasks)], watch=[addr])


def mutex_workload(iterations: int, addr: int = 0x2000, lock: int = 0x3000, num_tasks: int = 2, compute: int = 1) -> Workload:
    body = []
    for _ in range(iterations):
        body += [Instruction(op="LOCK", addr=lock), Instruction(op="READ", addr=addr),
                 Instruction(op="COMPUTE", cycles=compute, add=1), Instruction(op="WRITE", addr=addr),
                 Instruction(op="UNLOCK", addr=lock)]
    return Workload(name="Mutex-protected counter", category="sync_mutex",
                    description="The read-increment-write is a critical section guarded by a test-and-set lock.",
                    tasks=[Task(id=i, name=f"T{i}", instructions=list(body)) for i in range(num_tasks)], watch=[addr, lock])


def atomic_workload(iterations: int, addr: int = 0x2000, num_tasks: int = 2, compute: int = 1) -> Workload:
    body = []
    for _ in range(iterations):
        body += [Instruction(op="ATOMIC_ADD", addr=addr, value=1), Instruction(op="COMPUTE", cycles=compute)]
    return Workload(name="Atomic counter", category="sync_atomic",
                    description="Each increment is a single atomic read-modify-write.",
                    tasks=[Task(id=i, name=f"T{i}", instructions=list(body)) for i in range(num_tasks)], watch=[addr])


def false_sharing_workload(num_tasks: int, iterations: int, base: int = 0x4000, padded: bool = False, line_size: int = 32) -> Workload:
    stride = max(line_size, WORD_SIZE) if padded else WORD_SIZE
    tasks, watch = [], []
    for t in range(num_tasks):
        a = base + t * stride
        watch.append(a)
        body = []
        for _ in range(iterations):
            body += [Instruction(op="READ", addr=a), Instruction(op="COMPUTE", cycles=1, add=1), Instruction(op="WRITE", addr=a)]
        tasks.append(Task(id=t, name=f"T{t}", instructions=body))
    return Workload(name=f"False sharing ({'padded' if padded else 'same line'})", category="false_sharing",
                    description=("Each counter is on its own cache line." if padded else
                                 "Logically independent counters share one cache line."),
                    tasks=tasks, watch=watch)
