// Shared simulation widgets: transport bar, event list/detail, inspectors, Gantt.
import { ChevronsRight, Pause, Play, RotateCcw, SkipForward, StepForward } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { api, fmt, hex } from "../api";
import { explain } from "../explain";
import { useSim } from "../store";
import type { CacheSnap, SimEvent, TaskSpan } from "../types";
import { ACT_HEX, ACTIVITY_LABEL, CORE_COLOR, Drawer, Empty, KV, Seg, StateChip } from "./ui";

const SPEEDS = [{ v: 10, label: "10" }, { v: 50, label: "50" }, { v: 250, label: "250" }, { v: 2000, label: "2k" }, { v: 0, label: "Max" }];

export function Transport({ compact }: { compact?: boolean }) {
  const { state, call } = useSim();
  if (!state) return null;
  const done = ["completed", "deadlock", "error"].includes(state.status);
  const cyc = state.end_cycle ?? state.cycle;
  const next = state.next_event_cycle;
  const pct = state.end_cycle ? 100 : Math.min(98, (state.tasks_completed / Math.max(1, state.tasks_total)) * 100);
  return (
    <div className="panel row wrap" style={{ padding: "10px 14px", gap: 10 }}>
      {state.running ? (
        <button type="button" className="btn primary icon" onClick={() => call(api.pause)} aria-label="Pause"><Pause size={20} /></button>
      ) : (
        <button type="button" className="btn primary icon" disabled={done} aria-label={state.status === "ready" ? "Run" : "Resume"}
          onClick={() => call(() => (state.status === "ready" ? api.run(state.speed) : api.resume()))}><Play size={20} /></button>
      )}
      <button type="button" className="btn" disabled={done} onClick={() => call(() => api.step("event"))} title="Process exactly one simulation event"><SkipForward size={16} />Step Event</button>
      <button type="button" className="btn" disabled={done} onClick={() => call(() => api.step("cycle"))} title="Process every event of the next cycle with activity"><StepForward size={16} />Step Cycle</button>
      {!compact && <button type="button" className="btn" disabled={done} onClick={() => call(api.complete)} title="Run to the end instantly"><ChevronsRight size={16} />Finish</button>}
      <button type="button" className="btn" onClick={() => call(api.reset)}><RotateCcw size={16} />Reset</button>
      <div className="row grow" style={{ minWidth: 220, padding: "0 8px", gap: 14 }}>
        <span style={{ fontSize: 16, fontWeight: 700, whiteSpace: "nowrap" }}>Cycle <span className="mono" style={{ color: "var(--cyan)" }}>{cyc}</span></span>
        <div className="grow" title={`${state.tasks_completed}/${state.tasks_total} tasks complete`} style={{ height: 6, borderRadius: 3, background: "var(--bg-2)", position: "relative" }}>
          <div style={{ position: "absolute", inset: 0, width: `${pct}%`, borderRadius: 3, background: "linear-gradient(90deg,#0D9488,#2563EB)", boxShadow: "0 0 10px #0D9488" }} />
        </div>
        <span className="label" style={{ whiteSpace: "nowrap" }}>{done ? state.status : next !== null ? `next @ ${next}` : ""}</span>
      </div>
      <div className="row" style={{ gap: 8 }}>
        <span className="label">Speed</span>
        <Seg label="Simulation speed (cycles per second)" options={SPEEDS} value={state.speed} onChange={(v) => call(() => api.setSpeed(v))} />
      </div>
    </div>
  );
}

export function RunBadge() {
  const { state } = useSim();
  if (!state) return null;
  const s = state.running ? ["ok", "Running"] : state.status === "ready" ? ["info", "Ready"] : state.status === "running" ? ["warn", "Paused"]
    : state.status === "completed" ? ["ok", "Completed"] : ["bad", state.status];
  return <span className={`badge ${s[0]}`}><span className="dot" style={{ background: "currentColor" }} />{s[1]}</span>;
}

export function EventRow({ e, selected, onClick }: { e: SimEvent; selected?: boolean; onClick?: () => void }) {
  const { learning } = useSim();
  return (
    <button type="button" className={`ev ${selected ? "sel" : ""}`} onClick={onClick}>
      <span className="cyc">{e.cycle}</span>
      <b className="mono" style={{ fontSize: 13, color: e.core !== null ? CORE_COLOR[e.core] : "var(--t3)" }}>{e.core !== null ? `C${e.core}` : "—"}</b>
      <span style={{ minWidth: 0 }}>
        <b className={`mono cat-${e.category}`} style={{ fontSize: 12.5, marginRight: 6 }}>{e.type}</b>
        {e.prev_state && e.new_state && e.prev_state !== e.new_state && <><StateChip s={e.prev_state} />→<StateChip s={e.new_state} />{" "}</>}
        <span style={{ color: "#182C2A" }}>{learning ? explain(e).headline : e.details}</span>
      </span>
    </button>
  );
}

export function EventDetail({ e }: { e: SimEvent }) {
  const x = explain(e);
  const rows: [string, ReactNode][] = [
    ["Event ID", `#${e.id}`], ["Clock cycle", e.cycle], ["Type", e.type], ["CPU core", e.core ?? "—"], ["Task", e.task !== null ? `T${e.task}` : "—"],
    ["Instruction", e.instruction ?? "—"], ["Memory address", hex(e.address)], ["Cache level", e.level ?? "—"],
    ["Previous state", e.prev_state ? <StateChip s={e.prev_state} /> : "—"], ["New state", e.new_state ? <StateChip s={e.new_state} /> : "—"],
    ["Bus message", e.bus_message ?? "—"], ["Source → destination", e.source || e.destination ? `${e.source ?? "?"} → ${e.destination ?? "?"}` : "—"],
    ["Access latency", e.latency !== null ? `${e.latency} cycles` : "—"], ["Execution result", e.result === null || e.result === undefined ? "—" : JSON.stringify(e.result)],
  ];
  return (
    <div className="col" style={{ gap: 14 }}>
      <div style={{ fontSize: 18, fontWeight: 700, lineHeight: 1.35 }}>{x.headline}</div>
      {x.body && <div className="raised" style={{ fontSize: 15, lineHeight: 1.5 }}><b>What happened: </b>{x.body}</div>}
      {x.why && <div className="raised" style={{ fontSize: 15, lineHeight: 1.5, borderColor: "rgba(53,12,151,.45)" }}><b>Why: </b>{x.why}</div>}
      <KV rows={rows} />
      <div className="label">Raw: {e.details}</div>
    </div>
  );
}

// ------------------------------------------------------------------ component inspector (drawer)
export function ComponentInspector({ id, onClose }: { id: string; onClose: () => void }) {
  const { state, events, revision } = useSim();
  const [data, setData] = useState<Record<string, any> | null>(null);
  const [cache, setCache] = useState<CacheSnap | null>(null);
  const tick = state?.last_event_id;
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        if (id.startsWith("core-")) { const d = await api.core(Number(id.slice(5))); if (live) setData(d); }
        else if (id.startsWith("l1-")) { const d = await api.cache(`L1-${id.slice(3)}`); if (live) setCache(d); }
        else if (id === "l2") { const d = await api.cache("L2"); if (live) setCache(d); }
        else if (id === "memory") { const d = await api.memory(); if (live) setData(d as any); }
      } catch { /* keep last */ }
    })();
    return () => { live = false; };
  }, [id, tick, revision]);

  let title = id; let body: ReactNode = <Empty>Loading…</Empty>;
  if (id.startsWith("core-") && data) {
    title = `Core ${data.id}`;
    const cyc = data.cycles as Record<string, number>;
    const tot = Object.values(cyc).reduce((a, b) => a + b, 0) || 1;
    body = (
      <div className="col" style={{ gap: 16 }}>
        <KV rows={[["Status", `${data.status} · ${data.reason}`], ["Task", data.task !== null ? `T${data.task} (pc ${data.pc}/${data.task_length})` : "—"],
          ["Instruction", data.instruction ?? "—"], ["Accumulator", data.acc], ["Instructions done", data.instructions_completed],
          ["L1 hit rate", `${fmt(data.l1.hit_rate)}% (${data.l1.hits}/${data.l1.hits + data.l1.misses})`], ["Last cache activity", data.cache_activity || "—"]]} />
        <div className="secttl">Where its cycles went</div>
        <div className="row" style={{ height: 12, borderRadius: 6, overflow: "hidden", gap: 0 }}>
          {Object.entries(cyc).map(([k, v]) => v > 0 && <div key={k} title={`${ACTIVITY_LABEL[k]}: ${v}`} style={{ width: `${(v / tot) * 100}%`, height: "100%", background: ACT_HEX[k] }} />)}
        </div>
        <div className="col" style={{ gap: 4 }}>{Object.entries(cyc).map(([k, v]) => <div key={k} className="rr" style={{ minHeight: 34 }}><span className="row" style={{ gap: 8 }}><i className="dot" style={{ background: ACT_HEX[k] }} />{ACTIVITY_LABEL[k]}</span><b className="mono">{v}</b></div>)}</div>
        <div className="secttl">Upcoming instructions</div>
        <pre className="mono raised" style={{ margin: 0, fontSize: 13.5 }}>{(data.upcoming as string[]).join("\n") || "—"}</pre>
        <div className="secttl">Valid L1 lines</div>
        <LineTable lines={data.l1_lines} />
      </div>
    );
  } else if (cache) {
    title = cache.name === "L2" ? "Shared L2 Cache" : `${cache.name} private cache`;
    body = (
      <div className="col" style={{ gap: 14 }}>
        <KV rows={[["Geometry", `${cache.config.size_bytes} B · ${cache.num_sets} sets × ${cache.ways} ways · ${cache.config.line_size} B lines`],
          ["Latency", `${cache.config.latency} cycles`], ["Replacement", cache.config.replacement], ["Hits / misses", `${cache.hits} / ${cache.misses} (${fmt(cache.hit_rate)}%)`],
          ["Evictions", cache.evictions], ["Occupancy", `${fmt(cache.occupancy)}%`]]} />
        <LineTable lines={cache.lines} />
      </div>
    );
  } else if (id === "memory" && data) {
    title = "Main Memory";
    body = (
      <div className="col" style={{ gap: 14 }}>
        <KV rows={[["Latency", `${data.latency} cycles`], ["Block reads", data.reads], ["Block writebacks", data.writes]]} />
        <div className="secttl">Non-zero words</div>
        <div className="label">Values here are stale while a newer copy sits dirty in a cache.</div>
        <table className="tbl"><tbody>{(data.words as { addr: number; value: number }[]).filter((w) => w.value !== 0).slice(0, 80).map((w) => <tr key={w.addr}><td className="mono">{hex(w.addr)}</td><td className="mono">{w.value}</td></tr>)}</tbody></table>
      </div>
    );
  } else if (id === "bus" || id === "coherence") {
    title = id === "bus" ? "Shared Snooping Bus" : `Coherence Manager (${state?.protocol})`;
    const msgs = events.filter((e) => e.category === "bus" || e.category === "coherence").slice(-40).reverse();
    body = (
      <div className="col" style={{ gap: 14 }}>
        {state && <KV rows={[["State", state.bus.busy ? `${state.bus.op} ${hex(state.bus.addr)} for core ${state.bus.owner}` : "idle"], ["Busy until", `cycle ${state.bus.busy_until}`],
          ["Queue", state.bus.queue.map((q) => `C${q.core} (since ${q.since})`).join(", ") || "empty"],
          ["Transactions", `${state.metrics.bus_rd} BusRd · ${state.metrics.bus_rdx} BusRdX · ${state.metrics.bus_upgr} BusUpgr`],
          ["Invalidations", state.metrics.invalidations], ["Flushes / cache-to-cache", `${state.metrics.flushes} / ${state.metrics.c2c_transfers}`],
          ["Bus utilization", `${fmt(state.metrics.bus_utilization)}%`]]} />}
        <div className="secttl">Recent messages (source → destination)</div>
        <div className="col" style={{ gap: 2 }}>{msgs.map((e) => <EventRow key={e.id} e={e} />)}</div>
      </div>
    );
  }
  return <Drawer title={title} onClose={onClose}>{body}</Drawer>;
}

export function LineTable({ lines, onLine }: { lines: CacheSnap["lines"]; onLine?: (base: number) => void }) {
  if (!lines?.length) return <Empty>No valid lines yet.</Empty>;
  return (
    <div className="scroll" style={{ maxHeight: 380 }}>
      <table className="tbl">
        <thead><tr><th>Set</th><th>Way</th><th>Address</th><th>State</th><th>Data (words)</th></tr></thead>
        <tbody>
          {lines.map((l) => (
            <tr key={`${l.set}-${l.way}`} className={onLine && l.valid ? "click" : ""} onClick={() => l.valid && l.base !== null && onLine?.(l.base)}>
              <td>{l.set}</td><td>{l.way}</td><td className="mono">{l.valid ? hex(l.base) : "—"}</td>
              <td>{l.valid ? <span className="row" style={{ gap: 4 }}><StateChip s={l.state} />{l.dirty && <span className="chip" style={{ minHeight: 22, color: "var(--warn)" }}>dirty</span>}</span> : <span className="label">empty</span>}</td>
              <td className="mono" style={{ fontSize: 12.5, color: "var(--t2)" }}>{l.valid ? l.data.join(" ") : ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ------------------------------------------------------------------ Gantt
export type Segment = [number, number, string, number | null];
const TASK_COLORS = ["#2563EB", "#0D9488", "#6D28D9", "#D97706", "#059669", "#A21CAF", "#DC2626", "#0F766E"];
export const taskColor = (t: number) => TASK_COLORS[t % TASK_COLORS.length];

export interface GanttProps { cores: number; total: number; mode: "tasks" | "activity"; tasks?: TaskSpan[]; segments?: { core: number; segments: Segment[] }[]; playhead?: number; scale?: number }

export function Gantt(arg: GanttProps) {
  const { cores, total, mode, playhead, scale } = arg;
  const [hover, setHover] = useState<string | null>(null);
  const axis = scale ?? total;
  if (!total) return <Empty>Nothing has executed yet. Run or step the simulation.</Empty>;
  const pct = (x: number) => `${(x / axis) * 100}%`;
  return (
    <div className="col" style={{ gap: 8 }}>
      {Array.from({ length: cores }, (_, c) => (
        <div key={c} style={{ display: "grid", gridTemplateColumns: "48px minmax(0,1fr)", gap: 10, alignItems: "center" }}>
          <b className="mono" style={{ fontSize: 14.5, color: CORE_COLOR[c] }}>C{c}</b>
          <div style={{ position: "relative", height: 42, borderRadius: 9, background: "#F6FBFB", border: "1px solid rgba(13,148,136,.16)" }}>
            {mode === "tasks" && arg.tasks?.filter((t) => t.core === c).map((t) => {
              const end = Math.min(t.end ?? total, playhead ?? Infinity);
              if (playhead !== undefined && t.start > playhead) return null;
              return (
                <button key={t.task} type="button" aria-label={`Task ${t.task} on core ${c}`} onMouseEnter={() => setHover(`T${t.task} on core ${c}: cycles ${t.start}–${t.end ?? "…"} (${(t.end ?? total) - t.start} cycles, ${t.instructions} instructions)`)} onMouseLeave={() => setHover(null)} onFocus={() => setHover(`T${t.task}: ${t.start}–${t.end}`)}
                  style={{ position: "absolute", top: 4, bottom: 4, left: pct(t.start), width: `calc(${pct(end - t.start)} - 3px)`, borderRadius: 7, border: 0, padding: "0 8px", display: "flex", alignItems: "center",
                    background: taskColor(t.task), boxShadow: `0 0 10px ${taskColor(t.task)}77`, color: "#F6FBFB", font: "700 13px var(--mono)", overflow: "hidden", whiteSpace: "nowrap", cursor: "default" }}>T{t.task}</button>
              );
            })}
            {mode === "tasks" && (() => {
              const ts = arg.tasks?.filter((t) => t.core === c) ?? [];
              const end = Math.max(0, ...ts.map((t) => t.end ?? 0));
              const stop = playhead ?? total;
              return end < total - 1 && stop > end ? <div title={`idle from cycle ${end}`} style={{ position: "absolute", top: 4, bottom: 4, left: pct(end), width: pct(Math.min(stop, total) - end), borderRadius: 7, background: "repeating-linear-gradient(135deg,#F5FBFA 0 6px,#FEFEFE 6px 12px)", display: "flex", alignItems: "center", paddingLeft: 8, fontSize: 13, color: "var(--t3)" }}>idle</div> : null;
            })()}
            {mode === "activity" && arg.segments?.find((s) => s.core === c)?.segments.map((s, i) => (playhead !== undefined && s[0] > playhead) ? null : (
              <div key={i} onMouseEnter={() => setHover(`Core ${c} · ${ACTIVITY_LABEL[s[2]]}${s[3] !== null ? ` · T${s[3]}` : ""} · cycles ${s[0]}–${s[1]}`)} onMouseLeave={() => setHover(null)}
                style={{ position: "absolute", top: 4, bottom: 4, left: pct(s[0]), width: pct(Math.min(s[1], playhead ?? s[1]) - s[0]), background: ACT_HEX[s[2]] }} />
            ))}
            {playhead !== undefined && <div style={{ position: "absolute", top: -4, bottom: -4, left: pct(playhead), width: 2, background: "#172B29", boxShadow: "0 0 10px #172B29" }} />}
          </div>
        </div>
      ))}
      <div style={{ display: "grid", gridTemplateColumns: "48px minmax(0,1fr)", gap: 10 }}><span />
        <div className="row mono" style={{ justifyContent: "space-between", fontSize: 13, color: "var(--t3)" }}>{[0, 0.25, 0.5, 0.75, 1].map((f) => <span key={f}>{Math.round(axis * f).toLocaleString()}</span>)}</div>
      </div>
      <div className="row wrap" style={{ justifyContent: "space-between", minHeight: 24 }}>
        {mode === "activity" ? <div className="row wrap" style={{ gap: 14, fontSize: 13.5, color: "var(--t2)" }}>{Object.entries(ACTIVITY_LABEL).map(([k, v]) => <span key={k} className="row" style={{ gap: 6 }}><i className="dot" style={{ background: ACT_HEX[k], borderRadius: 3 }} />{v}</span>)}</div>
          : <span className="label">Each bar is one task on the core that ran it. Hatched means idle with nothing left to run.</span>}
        <span className="mono" style={{ fontSize: 13.5, color: "var(--cyan)" }}>{hover}</span>
      </div>
    </div>
  );
}
