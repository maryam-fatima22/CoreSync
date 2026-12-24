import { ArrowRight, CalendarDays, CheckCircle2, Clock, Cpu, Gauge, Layers, List, Mail, PauseCircle, Play, PlayCircle, XCircle } from "lucide-react";
import type { Go } from "../App";
import { api, fmt } from "../api";
import { Empty } from "../components/ui";
import { useSim } from "../store";
import { SCHED_NAME } from "../types";

const kb = (b: number) => (b >= 1024 ? `${b / 1024} KB` : `${b} B`);

const CSS = `
.ov { display: flex; flex-direction: column; gap: 28px; min-width: 0; }
.ov-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 20px; flex-wrap: wrap; }
.ov-head h1 { font-size: 44px; font-weight: 800; letter-spacing: -0.02em; margin: 0; line-height: 1.1; }
.ov-head .bar { width: 74px; height: 4px; border-radius: 2px; background: #0E54AD; margin: 8px 0 14px; }
.ov-head p { font-size: 20px; color: #182C2A; margin: 0; }
.ov-run { display: inline-flex; align-items: center; gap: 12px; min-height: 52px; padding: 0 26px; border: 0; border-radius: 10px;
  background: #0D9488; color: #FFFFFF; font: inherit; font-size: 18px; font-weight: 600; cursor: pointer; box-shadow: 0 6px 22px rgba(13,148,136,0.28); }
.ov-run:hover { filter: brightness(1.08); }
.ov-stats { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 22px; }
.ov-stat { display: flex; align-items: center; gap: 22px; padding: 22px 26px; border: 1px solid #D9E4E2; border-radius: 14px; background: #F6FBFA; min-width: 0; }
.ov-stat b { display: block; font-size: 26px; font-weight: 700; line-height: 1.2; }
.ov-stat span { font-size: 18px; color: #305955; }
.ov-stat.ok { background: #E4F8F6; border-color: #DCF6ED; }
.ov-stat.ok b { color: #25935D; }
.ov-mid { display: grid; grid-template-columns: minmax(0, 1.6fr) minmax(0, 1fr); gap: 32px; }
.ov-card { border: 1px solid #D9E4E2; border-radius: 16px; background: #F7FCFB; padding: 24px 26px; min-width: 0; }
.ov-card h2 { font-size: 23px; font-weight: 700; margin: 0 0 22px; }
.ov-proc { display: flex; align-items: center; gap: 32px; flex-wrap: wrap; }
.ov-diag { flex: 1 1 320px; display: flex; flex-direction: column; align-items: center; min-width: 0; }
.ov-cores { display: grid; gap: 16px; }
.ov-core { min-width: 64px; padding: 10px 12px; text-align: center; border: 2px solid #255A93; border-radius: 9px; background: #E1EAE9;
  font-family: "JetBrains Mono", monospace; font-size: 17px; font-weight: 600; }
.ov-core { position: relative; }
.ov-core.wire::after { content: ""; position: absolute; left: calc(50% - 1px); top: calc(100% + 2px); width: 2px; height: 40px; background: #254642; }
.ov-l2 { width: 84%; padding: 10px; text-align: center; border: 2px solid #0D9488; border-radius: 9px; background: #F0FDFA; color: #134E4A; font-size: 18px; font-weight: 600; }
.ov-mem { width: 72%; padding: 10px; text-align: center; border: 2px solid #68AEA7; border-radius: 9px; background: #E2EAE9; font-size: 18px; font-weight: 600; }
.ov-vl { width: 2px; height: 28px; background: #254642; }
.ov-specs { flex: 1 1 240px; display: grid; grid-template-columns: auto 1fr; gap: 16px 32px; font-size: 19px; padding-left: 32px; border-left: 1px solid #D9E4E2; margin: 0; }
.ov-specs dt { color: #305955; }
.ov-specs dd { margin: 0; color: #172B29; }
.ov-qa { display: flex; flex-direction: column; gap: 18px; }
.ov-qa button { display: flex; align-items: center; gap: 22px; min-height: 64px; padding: 0 22px; border: 1px solid #D9E4E2; border-radius: 10px;
  background: #EFF4F3; color: #172B29; font: inherit; font-size: 19px; font-weight: 600; cursor: pointer; text-align: left; }
.ov-qa button:hover { border-color: #0E54AD; background: #E8EFEE; }
.ov-qa button svg:first-child { color: #0F5EB3; flex: none; }
.ov-qa .grow { flex: 1; }
.ov-last { display: flex; align-items: center; gap: 36px; flex-wrap: wrap; padding: 26px 30px; border: 1px solid #D9E4E2; border-radius: 16px; background: #F7FCFB; }
.ov-last h2 { font-size: 23px; font-weight: 700; margin: 0 0 10px; }
.ov-last .ov-st { display: flex; align-items: center; gap: 10px; font-size: 18px; color: #182C2A; }
.ov-last .sep { width: 1px; align-self: stretch; background: #D9E4E2; }
.ov-metric { display: flex; flex-direction: column; gap: 8px; min-width: 120px; }
.ov-metric .l { display: flex; align-items: center; gap: 10px; font-size: 17px; color: #305955; }
.ov-metric .l svg { color: #0F5EB3; }
.ov-metric .v { font-size: 27px; font-weight: 700; padding-left: 36px; }
.ov-details { margin-left: auto; display: inline-flex; align-items: center; gap: 10px; min-height: 48px; padding: 0 20px; border: 2px solid #498882;
  border-radius: 10px; background: transparent; color: #172B29; font: inherit; font-size: 17px; font-weight: 600; cursor: pointer; }
@media (max-width: 1400px) { .ov-stats { grid-template-columns: repeat(2, minmax(0, 1fr)); } .ov-last { gap: 22px; } .ov-metric { min-width: 0; } .ov-metric .v { padding-left: 0; } .ov-last .sep { display: none; } }
@media (max-width: 1250px) { .ov-mid { grid-template-columns: 1fr; } }
@media (max-width: 900px) { .ov-specs { border-left: 0; padding-left: 0; } .ov-last .sep { display: none; } }
`;

export default function Overview({ go }: { go: Go }) {
  const { state, config, call } = useSim();
  if (!state || !config) return <Empty><div className="spinner" />Connecting to the simulation backend…</Empty>;

  const m = state.metrics;
  const n = state.num_cores;
  const perRow = Math.min(n, 4);
  const cycle = state.end_cycle ?? state.cycle;
  const done = state.status === "completed";
  const failed = state.status === "deadlock" || state.status === "error";
  const statusWord = state.running ? "Running" : state.status === "ready" ? "Ready" : state.status === "running" ? "Paused" : done ? "Completed" : state.status === "deadlock" ? "Deadlock" : "Error";
  const statusIcon = failed ? <XCircle size={46} color="#DC2626" /> : state.status === "running" && !state.running ? <PauseCircle size={46} color="#D97706" /> : <CheckCircle2 size={46} color="#25935D" />;
  const subtitle = state.status === "ready" ? "Your multicore processor is ready."
    : `Your ${n}-core processor is ${statusWord.toLowerCase()} at cycle ${fmt(cycle)}.`;

  const run = async () => {
    if (done || failed) { await call(api.reset); await call(() => api.run(state.speed || 250)); }
    else if (!state.running) await call(() => (state.status === "ready" ? api.run(state.speed || 250) : api.resume()));
    go("live");
  };
  const runLabel = state.status === "ready" ? "Run Simulation" : done || failed ? "Run Again" : state.running ? "Watch Live" : "Resume Simulation";

  return (
    <div className="ov">
      <style>{CSS}</style>

      <div className="ov-head">
        <div>
          <h1>Overview</h1>
          <div className="bar" />
          <p>{subtitle}</p>
        </div>
        <button type="button" className="ov-run" onClick={run}><Play size={20} fill="currentColor" />{runLabel}</button>
      </div>

      <div className="ov-stats">
        <div className="ov-stat"><Cpu size={48} color="#0F5EB3" strokeWidth={1.6} /><div><b>{n}</b><span>CPU Cores</span></div></div>
        <div className="ov-stat"><Layers size={46} color="#2D1192" strokeWidth={1.6} /><div><b>{state.protocol}</b><span>Coherence Protocol</span></div></div>
        <div className="ov-stat"><CalendarDays size={44} color="#D97706" strokeWidth={1.6} /><div><b>{SCHED_NAME[state.scheduler] ?? state.scheduler}</b><span>Scheduling</span></div></div>
        <div className={`ov-stat ${failed ? "" : "ok"}`}>{statusIcon}
          <div><b style={failed ? { color: "#DC2626" } : state.status === "running" && !state.running ? { color: "#D97706" } : undefined}>{statusWord}</b>
            <span>{state.tasks_completed} / {state.tasks_total} tasks</span></div></div>
      </div>

      <div className="ov-mid">
        <section className="ov-card">
          <h2>Current Processor</h2>
          <div className="ov-proc">
            <div className="ov-diag" aria-label={`${n} cores, shared L2, main memory`}>
              <div className="ov-cores" style={{ gridTemplateColumns: `repeat(${perRow}, minmax(0, 1fr))` }}>
                {Array.from({ length: n }, (_, i) => <div key={i} className={`ov-core${i >= n - perRow ? " wire" : ""}`}>C{i}</div>)}
              </div>
              <div style={{ height: 40 }} />
              <div className="ov-l2">L2 Cache (Shared)</div>
              <div className="ov-vl" />
              <div className="ov-mem">Main Memory</div>
            </div>
            <dl className="ov-specs">
              <dt>Cores:</dt><dd>{config.num_cores} (in-order)</dd>
              <dt>L1 (per core):</dt><dd>{kb(config.l1.size_bytes)}, {config.l1.associativity}-way</dd>
              <dt>L2 (shared):</dt><dd>{kb(config.l2.size_bytes)}, {config.l2.associativity}-way</dd>
              <dt>Memory:</dt><dd>{config.memory_latency} cycles</dd>
            </dl>
          </div>
        </section>

        <section className="ov-card">
          <h2>Quick Actions</h2>
          <div className="ov-qa">
            <button type="button" onClick={() => go("designer")}><Cpu size={34} strokeWidth={1.6} /><span className="grow">Build Processor</span><ArrowRight size={22} /></button>
            <button type="button" onClick={() => go("workloads")}><List size={34} strokeWidth={1.6} /><span className="grow">Create Workload</span><ArrowRight size={22} /></button>
            <button type="button" onClick={() => go("live")}><PlayCircle size={34} strokeWidth={1.6} /><span className="grow">Run Simulation</span><ArrowRight size={22} /></button>
          </div>
        </section>
      </div>

      <section className="ov-last">
        <div>
          <h2>{done ? "Last Run" : "Current Run"}</h2>
          <div className="ov-st">
            {state.status === "ready" ? <>No run yet. Press Run Simulation.</>
              : done ? <><CheckCircle2 size={20} color="#25935D" />Completed at cycle {fmt(cycle)}</>
              : failed ? <><XCircle size={20} color="#DC2626" />{statusWord} at cycle {fmt(cycle)}</>
              : <><Clock size={20} color="#D97706" />{statusWord} · cycle {fmt(cycle)}</>}
          </div>
        </div>
        <div className="sep" />
        <div className="ov-metric"><div className="l"><Clock size={24} />Cycles</div><div className="v">{state.status === "ready" ? "—" : fmt(m.total_cycles)}</div></div>
        <div className="ov-metric"><div className="l"><Gauge size={24} />Speedup</div><div className="v">{done && m.speedup ? `${fmt(m.speedup, 2)}×` : "—"}</div></div>
        <div className="ov-metric"><div className="l"><Layers size={24} />L1 Hit Rate</div><div className="v">{state.status === "ready" ? "—" : `${fmt(m.l1_hit_rate, 0)}%`}</div></div>
        <div className="ov-metric"><div className="l"><Mail size={24} />Coherence Msgs</div><div className="v">{state.status === "ready" ? "—" : fmt(m.coherence_messages)}</div></div>
        <button type="button" className="ov-details" onClick={() => go(state.status === "ready" ? "live" : "performance")}>View Details <ArrowRight size={18} /></button>
      </section>
    </div>
  );
}
