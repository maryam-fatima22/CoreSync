"""MSI and MESI snooping coherence protocols.

A protocol is defined *as data*: a processor-side table (what a core needs to
do for a local read/write in a given state) and a bus-side snoop table (how a
cache reacts when it observes another core's bus transaction). The simulator
consults these tables for every access; nothing is hard-coded per example.

Bus transactions
  BusRd    - read miss: request a shared copy
  BusRdX   - write miss: read-for-ownership, invalidates all other copies
  BusUpgr  - write hit on S: invalidate other copies, no data transfer
  Flush    - (response) a cache owning dirty data puts it on the bus
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Optional

M, E, S, I = "M", "E", "S", "I"

BUS_RD = "BusRd"
BUS_RDX = "BusRdX"
BUS_UPGR = "BusUpgr"


@dataclass(frozen=True)
class LocalAction:
    hit: bool                    # can be satisfied without the bus
    bus_op: Optional[str]        # transaction needed if not a hit
    next_state: Optional[str]    # resulting state on a hit (None -> decided after bus)


@dataclass(frozen=True)
class SnoopAction:
    next_state: str
    flush: bool                  # supplies dirty data (written back to L2 as well)
    supplies_clean: bool         # supplies clean data cache-to-cache


class CoherenceProtocol:
    name: str = ""
    states: tuple[str, ...] = ()
    local_read: dict[str, LocalAction] = {}
    local_write: dict[str, LocalAction] = {}
    snoop: dict[tuple[str, str], SnoopAction] = {}

    def on_read(self, state: str) -> LocalAction:
        return self.local_read[state]

    def on_write(self, state: str) -> LocalAction:
        return self.local_write[state]

    def on_snoop(self, state: str, bus_op: str) -> SnoopAction:
        return self.snoop[(state, bus_op)]

    def read_fill_state(self, other_copies_exist: bool) -> str:
        raise NotImplementedError

    def write_fill_state(self) -> str:
        return M

    def transitions(self) -> list[dict]:
        """Full transition table, used by the UI to draw the state diagram."""
        rows = []
        for st, a in self.local_read.items():
            if a.hit:
                rows.append({"from": st, "to": a.next_state, "trigger": "PrRd", "kind": "processor", "bus": None, "note": "read hit"})
        for st, a in self.local_write.items():
            if a.hit:
                rows.append({"from": st, "to": a.next_state, "trigger": "PrWr", "kind": "processor", "bus": None,
                             "note": "write hit" + (" (silent upgrade)" if st != a.next_state else "")})
            else:
                rows.append({"from": st, "to": M, "trigger": "PrWr", "kind": "processor", "bus": a.bus_op, "note": f"issue {a.bus_op}"})
        rd = self.local_read[I]
        for shared in (False, True):
            to = self.read_fill_state(shared)
            note = "issue BusRd" + ("" if self.name == "MSI" else (" - other copies exist" if shared else " - no other copies"))
            row = {"from": I, "to": to, "trigger": "PrRd", "kind": "processor", "bus": rd.bus_op, "note": note}
            if row not in rows:
                rows.append(row)
        for (st, op), a in self.snoop.items():
            if st == I:
                continue
            extra = " / Flush" if a.flush else (" / supply data" if a.supplies_clean else "")
            rows.append({"from": st, "to": a.next_state, "trigger": op, "kind": "snoop", "bus": "Flush" if a.flush else None,
                         "note": f"observed {op}{extra}"})
        return rows

    def describe(self) -> dict:
        return {"name": self.name, "states": list(self.states), "transitions": self.transitions()}


class MSIProtocol(CoherenceProtocol):
    name = "MSI"
    states = (M, S, I)
    local_read = {
        M: LocalAction(True, None, M),
        S: LocalAction(True, None, S),
        I: LocalAction(False, BUS_RD, None),
    }
    local_write = {
        M: LocalAction(True, None, M),
        S: LocalAction(False, BUS_UPGR, None),
        I: LocalAction(False, BUS_RDX, None),
    }
    snoop = {
        (M, BUS_RD): SnoopAction(S, flush=True, supplies_clean=False),
        (M, BUS_RDX): SnoopAction(I, flush=True, supplies_clean=False),
        (M, BUS_UPGR): SnoopAction(I, flush=False, supplies_clean=False),  # cannot occur (SWMR); kept total
        (S, BUS_RD): SnoopAction(S, False, False),
        (S, BUS_RDX): SnoopAction(I, False, False),
        (S, BUS_UPGR): SnoopAction(I, False, False),
        (I, BUS_RD): SnoopAction(I, False, False),
        (I, BUS_RDX): SnoopAction(I, False, False),
        (I, BUS_UPGR): SnoopAction(I, False, False),
    }

    def read_fill_state(self, other_copies_exist: bool) -> str:
        return S


class MESIProtocol(CoherenceProtocol):
    """Illinois-style MESI: clean lines held in E (or S, when the line came from
    an E holder) may be supplied cache-to-cache."""
    name = "MESI"
    states = (M, E, S, I)
    local_read = {
        M: LocalAction(True, None, M),
        E: LocalAction(True, None, E),
        S: LocalAction(True, None, S),
        I: LocalAction(False, BUS_RD, None),
    }
    local_write = {
        M: LocalAction(True, None, M),
        E: LocalAction(True, None, M),          # silent E -> M upgrade, no bus traffic
        S: LocalAction(False, BUS_UPGR, None),
        I: LocalAction(False, BUS_RDX, None),
    }
    snoop = {
        (M, BUS_RD): SnoopAction(S, flush=True, supplies_clean=False),
        (M, BUS_RDX): SnoopAction(I, flush=True, supplies_clean=False),
        (M, BUS_UPGR): SnoopAction(I, False, False),
        (E, BUS_RD): SnoopAction(S, flush=False, supplies_clean=True),
        (E, BUS_RDX): SnoopAction(I, flush=False, supplies_clean=True),
        (E, BUS_UPGR): SnoopAction(I, False, False),
        (S, BUS_RD): SnoopAction(S, False, False),
        (S, BUS_RDX): SnoopAction(I, False, False),
        (S, BUS_UPGR): SnoopAction(I, False, False),
        (I, BUS_RD): SnoopAction(I, False, False),
        (I, BUS_RDX): SnoopAction(I, False, False),
        (I, BUS_UPGR): SnoopAction(I, False, False),
    }

    def read_fill_state(self, other_copies_exist: bool) -> str:
        return S if other_copies_exist else E


PROTOCOLS: dict[str, CoherenceProtocol] = {"MSI": MSIProtocol(), "MESI": MESIProtocol()}


def get_protocol(name: str) -> CoherenceProtocol:
    try:
        return PROTOCOLS[name]
    except KeyError:
        raise ValueError(f"Unknown coherence protocol {name!r}")
