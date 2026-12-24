from coresync.engine.config import CacheConfig, ProcessorConfig
from coresync.engine.simulator import Simulator
from coresync.engine.workload import Instruction, Task, Workload, parse_workload_text


def cfg(**kw) -> ProcessorConfig:
    base = dict(num_cores=2, protocol="MESI", scheduler="static")
    base.update(kw)
    return ProcessorConfig(**base)


def sim_text(text: str, check=True, **kw) -> Simulator:
    w = parse_workload_text(text)
    c = cfg(num_cores=kw.pop("num_cores", len(w.tasks)), **kw)
    return Simulator(c, w, check_invariants=check).run()


def l1_state(sim: Simulator, core: int, addr: int) -> str:
    line = sim.cores[core].l1.lookup(addr)
    return line.state if line else "I"


def task(tid, *ins, deps=()):
    return Task(id=tid, instructions=list(ins), depends_on=list(deps))


R = lambda a: Instruction(op="READ", addr=a)
W = lambda a, v=None: Instruction(op="WRITE", addr=a, value=v)
C = lambda n, add=0: Instruction(op="COMPUTE", cycles=n, add=add)
