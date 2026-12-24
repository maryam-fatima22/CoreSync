"""Unit tests: MSI and MESI transitions, invalidations, writebacks, c2c transfers."""
import pytest

from coresync.engine.coherence import MESIProtocol, MSIProtocol

from .helpers import l1_state, sim_text


@pytest.mark.parametrize("proto,expected", [("MSI", "S"), ("MESI", "E")])
def test_read_miss_with_no_sharers(proto, expected):
    s = sim_text("task 0\n READ 0x100\n", num_cores=2, protocol=proto)
    assert l1_state(s, 0, 0x100) == expected


def test_mesi_silent_upgrade_e_to_m_has_no_bus_traffic():
    s = sim_text("task 0\n READ 0x100\n WRITE 0x100 5\n", num_cores=1, protocol="MESI")
    assert l1_state(s, 0, 0x100) == "M"
    assert s.stats.bus_rd == 1 and s.stats.bus_upgr == 0 and s.stats.bus_rdx == 0


def test_msi_write_after_read_needs_upgrade():
    s = sim_text("task 0\n READ 0x100\n WRITE 0x100 5\n", num_cores=1, protocol="MSI")
    assert l1_state(s, 0, 0x100) == "M"
    assert s.stats.bus_rd == 1 and s.stats.bus_upgr == 1


@pytest.mark.parametrize("proto", ["MSI", "MESI"])
def test_two_readers_share(proto):
    s = sim_text("task 0\n READ 0x100\ntask 1\n COMPUTE 300\n READ 0x100\n", protocol=proto)
    assert l1_state(s, 0, 0x100) == "S" and l1_state(s, 1, 0x100) == "S"
    if proto == "MESI":
        assert s.stats.c2c_transfers == 1          # E holder supplies clean data
    assert not s.violations


@pytest.mark.parametrize("proto", ["MSI", "MESI"])
def test_write_invalidates_sharers(proto):
    s = sim_text("task 0\n READ 0x100\n COMPUTE 400\n WRITE 0x100 9\n"
                 "task 1\n COMPUTE 200\n READ 0x100\n", protocol=proto)
    assert l1_state(s, 0, 0x100) == "M" and l1_state(s, 1, 0x100) == "I"
    assert s.stats.bus_upgr == 1 and s.stats.invalidations == 1
    assert not s.violations


@pytest.mark.parametrize("proto", ["MSI", "MESI"])
def test_read_of_modified_line_flushes_and_both_share(proto):
    s = sim_text("task 0\n WRITE 0x100 7\ntask 1\n COMPUTE 300\n READ 0x100\n", protocol=proto)
    assert l1_state(s, 0, 0x100) == "S" and l1_state(s, 1, 0x100) == "S"
    assert s.cores[1].acc == 7                  # reader sees the dirty value
    assert s.stats.flushes == 1 and s.stats.writebacks_l1 == 1
    assert s.stats.c2c_transfers == 1
    assert not s.violations


@pytest.mark.parametrize("proto", ["MSI", "MESI"])
def test_write_to_modified_line_transfers_ownership(proto):
    s = sim_text("task 0\n WRITE 0x100 7\ntask 1\n COMPUTE 300\n WRITE 0x104 8\n READ 0x100\n", protocol=proto)
    assert l1_state(s, 0, 0x100) == "I" and l1_state(s, 1, 0x100) == "M"
    assert s.stats.bus_rdx == 2 and s.stats.invalidations == 1 and s.stats.flushes == 1
    assert s.cores[1].acc == 7                  # core 0's data was not lost
    assert not s.violations


def test_mesi_exclusive_snooped_by_write_invalidates():
    s = sim_text("task 0\n READ 0x100\ntask 1\n COMPUTE 300\n WRITE 0x100 3\n", protocol="MESI")
    assert l1_state(s, 0, 0x100) == "I" and l1_state(s, 1, 0x100) == "M"
    assert s.stats.invalidations == 1


@pytest.mark.parametrize("p", [MSIProtocol(), MESIProtocol()])
def test_protocol_tables_are_total_and_swmr_safe(p):
    for st in p.states:
        assert st in p.local_read and st in p.local_write
        for op in ("BusRd", "BusRdX", "BusUpgr"):
            nxt = p.on_snoop(st, op)
            if op in ("BusRdX", "BusUpgr"):
                assert nxt.next_state == "I"      # writers always end up exclusive
            if op == "BusRd":
                assert nxt.next_state in ("S", "I")
    assert "E" not in MSIProtocol.states


def test_transition_table_exposed():
    rows = MESIProtocol().transitions()
    assert {"from": "E", "to": "M", "trigger": "PrWr", "kind": "processor", "bus": None,
            "note": "write hit (silent upgrade)"} in rows


def test_protocol_switch_changes_behaviour_on_same_workload():
    text = "task 0\n READ 0x100\n WRITE 0x100 1\n READ 0x200\n WRITE 0x200 2\n"
    msi = sim_text(text, num_cores=1, protocol="MSI")
    mesi = sim_text(text, num_cores=1, protocol="MESI")
    assert msi.stats.bus_upgr == 2 and mesi.stats.bus_upgr == 0
    assert msi.end_cycle > mesi.end_cycle
