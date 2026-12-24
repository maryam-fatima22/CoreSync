"""API integration tests (REST + WebSocket)."""
import json
import os
import tempfile

os.environ["CORESYNC_DATA"] = tempfile.mkdtemp()

from fastapi.testclient import TestClient  # noqa: E402

from coresync.api.main import app  # noqa: E402

client = TestClient(app)


def test_config_roundtrip_and_validation():
    r = client.get("/api/config")
    assert r.status_code == 200 and r.json()["config"]["num_cores"] == 4
    cfg = r.json()["config"] | {"num_cores": 3}
    r = client.put("/api/config", json=cfg)
    assert r.status_code == 200
    assert sum(1 for n in r.json()["topology"]["nodes"] if n["type"] == "core") == 3
    assert client.put("/api/config", json=cfg | {"num_cores": 12}).status_code == 422
    bad = cfg | {"l1": cfg["l1"] | {"size_bytes": 100}}
    assert client.put("/api/config", json=bad).status_code == 422


def test_workload_generate_parse_and_errors():
    r = client.post("/api/workloads/generate", json={"category": "write_heavy", "num_tasks": 3, "instructions_per_task": 10})
    assert r.status_code == 200 and len(r.json()["workload"]["tasks"]) == 3
    text = r.json()["text"]
    r2 = client.post("/api/workloads/parse", json={"text": text})
    assert r2.json()["workload"]["tasks"] == r.json()["workload"]["tasks"]
    bad = client.post("/api/workloads/parse", json={"text": "task 0\n FROB 1\n"})
    assert bad.status_code == 400 and "unknown instruction" in bad.json()["detail"]
    assert client.post("/api/workloads/parse", json={"text": "task 0\n READ 0x3\n"}).status_code == 400


def test_simulation_lifecycle_step_reset_and_protocol_switch():
    client.put("/api/workload", json=client.post("/api/workloads/generate",
               json={"category": "shared_memory", "num_tasks": 2, "instructions_per_task": 10}).json()["workload"])
    cfg = client.get("/api/config").json()["config"] | {"num_cores": 2, "protocol": "MSI"}
    s = client.post("/api/simulation/init", json={"config": cfg}).json()
    assert s["status"] == "ready" and s["cycle"] == 0
    s = client.post("/api/simulation/step", json={"mode": "event", "count": 5}).json()
    assert s["status"] == "running" and s["last_event_id"] >= 4
    s = client.post("/api/simulation/complete").json()
    assert s["status"] == "completed" and s["metrics"]["speedup"] is not None
    msi_cycles = s["metrics"]["total_cycles"]
    ev = client.get("/api/simulation/events", params={"type": "BUS_TRANSACTION"}).json()
    assert ev["total"] == s["metrics"]["bus_transactions"]
    one = client.get(f"/api/simulation/events/{ev['events'][0]['id']}").json()
    assert "bus" in one["components"]
    assert client.get("/api/caches/L1-0").json()["name"] == "L1-0"
    assert client.get("/api/cores/1").json()["id"] == 1
    assert client.get("/api/cores/9").status_code == 404
    tl = client.get("/api/simulation/timeline").json()
    assert len(tl["cores"]) == 2 and tl["tasks"]
    s = client.post("/api/simulation/reset").json()
    assert s["status"] == "ready" and s["cycle"] == 0
    client.put("/api/config", json=cfg | {"protocol": "MESI"})
    s = client.post("/api/simulation/complete").json()
    assert s["protocol"] == "MESI" and s["metrics"]["total_cycles"] != msi_cycles


def test_websocket_streams_backend_state():
    with client.websocket_connect("/ws") as ws:
        first = json.loads(ws.receive_text())
        assert first["type"] == "update" and "cores" in first["state"]
        client.post("/api/simulation/reset")
        assert json.loads(ws.receive_text())["reset"] is True
        client.post("/api/simulation/step", json={"mode": "cycle", "count": 3})
        upd = json.loads(ws.receive_text())
        assert upd["events"] and upd["state"]["cycle"] >= 0


def test_sync_lab_sweep_protocols():
    r = client.post("/api/sync-lab", json={"experiment": "atomic", "iterations": 5}).json()
    assert r["correct"]
    r = client.post("/api/analysis/sweep", json={"sweep": "cores", "generator": {"category": "cpu_intensive", "num_tasks": 4, "instructions_per_task": 20}}).json()
    assert [row["value"] for row in r["rows"]] == [1, 2, 4, 8]
    p = client.get("/api/protocols/mesi").json()
    assert p["states"] == ["M", "E", "S", "I"]


def test_experiments_save_compare_delete():
    a = client.post("/api/experiments", json={"name": "A"}).json()
    cfg = client.get("/api/config").json()["config"]
    client.put("/api/config", json=cfg | {"num_cores": 1})
    b = client.post("/api/experiments", json={"name": "B"}).json()
    cmp = client.post("/api/experiments/compare", json={"ids": [a["id"], b["id"]]}).json()
    assert [x["name"] for x in cmp["experiments"]] == ["A", "B"]
    assert b["metrics"]["speedup"] == 1.0
    assert client.post(f"/api/experiments/{a['id']}/load").json()["num_cores"] == a["num_cores"]
    assert client.delete(f"/api/experiments/{a['id']}").status_code == 200
    assert client.get(f"/api/experiments/{a['id']}").status_code == 404


def test_probe_sandbox_follows_protocol():
    s = client.post("/api/probe/reset", json={"protocol": "MESI", "num_cores": 4}).json()
    assert s["protocol"] == "MESI" and s["history"] == []
    r = client.post("/api/probe/access", json={"core": 0, "op": "read", "address": 0x2000}).json()
    assert r["after"]["0"] == "E" and r["latency"] > 100            # cold miss to memory
    assert [h["level"] for h in r["path"]][:2] == ["L1", "BUS"]
    r = client.post("/api/probe/access", json={"core": 1, "op": "read", "address": 0x2000}).json()
    assert r["after"]["0"] == "S" and r["after"]["1"] == "S"
    assert any(h["level"] == "PEER" for h in r["path"])            # E holder supplied cache-to-cache
    r = client.post("/api/probe/access", json={"core": 2, "op": "write", "address": 0x2000, "value": 7}).json()
    assert r["after"] == {"0": "I", "1": "I", "2": "M", "3": "I"} and r["bus_ops"] == ["BusRdX"]
    r = client.post("/api/probe/access", json={"core": 0, "op": "read", "address": 0x2000}).json()
    assert r["result"] == 7 and r["after"]["2"] == "S"
    st = client.get("/api/probe/state", params={"address": 0x2000}).json()
    assert st["line"]["coherent_value"] == 7 and st["metrics"]["invalidations"] == 2
    r = client.post("/api/probe/access", json={"core": 0, "op": "read", "address": 0x2000}).json()
    assert r["path"][0]["result"] == "hit" and r["latency"] == 1
    assert client.post("/api/probe/access", json={"core": 0, "op": "read", "address": 3}).status_code == 400
    s = client.post("/api/probe/reset", json={"protocol": "MSI"}).json()
    r = client.post("/api/probe/access", json={"core": 0, "op": "read", "address": 0x40}).json()
    assert r["after"]["0"] == "S"
    assert client.get("/api/probe/cache/L1-0").json()["name"] == "L1-0"
    assert client.get("/api/probe/transitions").json()


def test_sweep_returns_task_spans_and_duplicate():
    r = client.post("/api/analysis/sweep", json={"sweep": "scheduler", "generator": {"category": "imbalanced_parallel", "num_tasks": 6, "instructions_per_task": 20}}).json()
    assert all(row["tasks"] and row["tasks"][0]["end"] is not None for row in r["rows"])
    a = client.post("/api/experiments", json={"name": "orig"}).json()
    d = client.post(f"/api/experiments/{a['id']}/duplicate").json()
    assert d["name"] == "orig (copy)" and d["id"] != a["id"]
