import { CalendarDays, Gauge, Lightbulb, Play, RefreshCw, Timer, Trophy, Turtle } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api, fmt } from "../api";
import { Empty } from "../components/ui";
import { useSim } from "../store";
import type { Instruction, SweepRow, Workload } from "../types";

// ------------------------------------------------------------------ algorithms
type Algo = "static" | "dynamic" | "sjf" | "ljf";
const ALGOS: { v: Algo; name: string; rule: string; color: string }[] = [
  { v: "static", name: "Round-robin", rule: "Dealt out in turn before starting", color: "#64748B" },
  { v: "dynamic", name: "Dynamic", rule: "Free core takes the next job in the list", color: "#0D9488" },
  { v: "sjf", name: "Shortest Job First", rule: "Free core takes the smallest job left", color: "#7C3AED" },
  { v: "ljf", name: "Longest Job First", rule: "Free core takes the biggest job left", color: "#D97706" },
];

// ------------------------------------------------------------------ task sets
// Pure-compute jobs (1 step = 10 cycles) so the result depends only on the scheduling decision.
type SetId = "bigLast" | "quick" | "unlucky" | "equal" | "random";
const SETS: { v: SetId; name: string; hint: string; why?: string; sizes?: (n: number) => number[] }[] = [
  { v: "bigLast", name: "Big job last", hint: "Lots of small jobs, one huge job at the end of the list.",
    why: "Longest Job First starts the huge job right away. The others only reach it at the end.",
    sizes: (n) => [...Array(3 * n - 1).fill(4), 30] },
  { v: "quick", name: "Quick jobs waiting", hint: "Big jobs first in the list, many quick jobs behind them.",
    why: "Shortest Job First clears the quick jobs first, so most jobs finish early. The big jobs still set the total.",
    sizes: (n) => [...Array(n).fill(20), ...Array(2 * n).fill(2)] },
  { v: "unlucky", name: "Unlucky deal", hint: "Two big jobs sit exactly one round apart in the list.",
    why: "Round-robin dealt both big jobs to Core 0. The others gave the second one to a free core.",
    sizes: (n) => Array.from({ length: 2 * n }, (_, i) => (i % n === 0 ? 24 : 3)) },
  { v: "equal", name: "Equal jobs", hint: "Every job is the same size.",
    why: "Equal jobs leave nothing to optimise. Scheduling only matters when job sizes differ.",
    sizes: (n) => Array(2 * n).fill(10) },
  { v: "random", name: "Random", hint: "Random job sizes with real memory accesses." },
];
const CORE_OPTS = [2, 4, 8];
const TASK_COLORS = ["#2563EB", "#0D9488", "#7C3AED", "#B1890E", "#16A34A", "#BE185D", "#DC2626", "#0891B2", "#EA580C", "#4F46E5", "#65A30D", "#9333EA"];
const tc = (id: number) => TASK_COLORS[id % TASK_COLORS.length];

const build = (sizes: number[]): Workload => ({
  name: "Scheduling task set", category: "custom", description: "", initial_memory: {}, watch: [],
  tasks: sizes.map((s, id) => ({ id, name: `T${id}`, depends_on: [], instructions: Array.from({ length: s }, (): Instruction => ({ op: "COMPUTE", cycles: 10 })) })),
});

const CSS = `
.sc { display: flex; flex-direction: column; gap: 18px; min-width: 0; }
.sc-title { display: flex; gap: 16px; align-items: center; }
.sc-title .ic { width: 56px; height: 56px; border-radius: 14px; display: grid; place-items: center; background: #F0FDFA; border: 1px solid #D6E4E1; color: #0D9488; flex: none; }
.sc-title h1 { margin: 0; font-size: 34px; font-weight: 800; letter-spacing: -.02em; }
.sc-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 14px 18px; padding: 14px 16px; border: 1px solid #E0E8E7; border-radius: 16px; background: #FFFFFF; }
.sc-bar .lb { font-size: 12px; font-weight: 700; letter-spacing: .05em; text-transform: uppercase; color: #5F7B77; margin-right: 8px; }
.sc-seg { display: inline-flex; padding: 3px; gap: 3px; border-radius: 10px; border: 1px solid #D6E4E1; background: #FFFFFF; flex-wrap: wrap; }
.sc-seg button { padding: 7px 12px; border: 0; border-radius: 8px; background: none; color: #3B5653; font: inherit; font-size: 14.5px; font-weight: 700; cursor: pointer; }
.sc-seg button.on { background: #0D9488; color: #FFFFFF; }
.sc-ghost { display: inline-flex; align-items: center; gap: 6px; padding: 8px 12px; border-radius: 10px; border: 1px solid #D6E4E1; background: #FFFFFF; color: #3B5653; font: inherit; font-size: 14px; font-weight: 600; cursor: pointer; }
.sc-run { margin-left: auto; display: inline-flex; align-items: center; gap: 10px; padding: 11px 26px; border: 0; border-radius: 12px; background: #0D9488; color: #FFFFFF; font: inherit; font-size: 17px; font-weight: 800; cursor: pointer; box-shadow: 0 6px 18px rgba(13,148,136,.28); }
.sc-run:disabled { opacity: .55; cursor: wait; }
.sc-set { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 16px; }
.sc-set .hint { font-size: 15.5px; color: #3B5653; }
.sc-jobs { display: flex; gap: 3px; flex-wrap: wrap; align-items: center; }
.sc-jobs span { height: 22px; min-width: 22px; border-radius: 5px; color: #FFFFFF; font-size: 11px; font-weight: 700; display: grid; place-items: center; padding: 0 4px; }
.sc-race { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; }
.sc-card { border: 1px solid #E0E8E7; border-radius: 16px; background: #FFFFFF; padding: 14px 16px; min-width: 0; transition: border-color .3s, box-shadow .3s; }
.sc-card.best { border: 2px solid #0D9488; box-shadow: 0 4px 18px rgba(13,148,136,.15); }
.sc-card .hd { display: flex; justify-content: space-between; align-items: flex-start; gap: 10px; margin-bottom: 10px; }
.sc-card .hd b { display: flex; align-items: center; gap: 8px; font-size: 17px; }
.sc-card .hd b i { width: 12px; height: 12px; border-radius: 4px; }
.sc-card .hd small { display: block; font-size: 13px; color: #5F7B77; margin-top: 2px; }
.sc-tag { font-size: 12.5px; font-weight: 700; padding: 4px 9px; border-radius: 8px; white-space: nowrap; background: #F0FDFA; color: #134E4A; border: 1px solid #CCE5E1; }
.sc-tag.win { background: #0D9488; color: #FFFFFF; border-color: #0D9488; display: inline-flex; gap: 5px; align-items: center; }
.sc-lane { display: grid; grid-template-columns: 30px minmax(0, 1fr); gap: 8px; align-items: center; margin-top: 5px; }
.sc-lane > span { font: 700 12px "JetBrains Mono", monospace; color: #5F7B77; }
.sc-track { position: relative; height: 24px; border-radius: 6px; background: #F4F8F7; overflow: hidden; }
.sc-track.tight { height: 15px; }
.sc-bar2 { position: absolute; top: 2px; bottom: 2px; border-radius: 4px; color: #FFFFFF; font-size: 11px; font-weight: 700; display: flex; align-items: center; padding-left: 5px; overflow: hidden; white-space: nowrap; }
.sc-idle { position: absolute; top: 2px; bottom: 2px; border-radius: 4px; background: repeating-linear-gradient(135deg, rgba(220,38,38,.12) 0 5px, transparent 5px 10px); border: 1px dashed rgba(220,38,38,.4); }
.sc-fin { position: absolute; top: 0; bottom: 0; width: 2px; background: #D97706; }
.sc-res { border: 1px solid #E0E8E7; border-radius: 16px; background: #FFFFFF; padding: 16px 18px; display: flex; flex-direction: column; gap: 16px; }
.sc-awards { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; }
.sc-aw { display: flex; gap: 12px; align-items: center; padding: 12px 14px; border-radius: 14px; border: 1px solid #E0E8E7; background: #F7FBFA; min-width: 0; }
.sc-aw .ico { width: 40px; height: 40px; border-radius: 11px; display: grid; place-items: center; flex: none; }
.sc-aw small { display: block; font-size: 12px; font-weight: 700; letter-spacing: .04em; text-transform: uppercase; color: #5F7B77; }
.sc-aw b { display: block; font-size: 16.5px; line-height: 1.25; }
.sc-aw span { font: 700 14px "JetBrains Mono", monospace; color: #3B5653; }
.sc-bars { display: flex; flex-direction: column; gap: 8px; }
.sc-bars .hd2 { display: grid; grid-template-columns: 170px minmax(0, 1fr) 92px 78px; gap: 12px; font-size: 12px; font-weight: 700; letter-spacing: .04em; text-transform: uppercase; color: #5F7B77; }
.sc-row { display: grid; grid-template-columns: 170px minmax(0, 1fr) 92px 78px; gap: 12px; align-items: center; }
.sc-row > b { display: flex; align-items: center; gap: 8px; font-size: 14.5px; white-space: nowrap; }
.sc-row > b i { width: 10px; height: 10px; border-radius: 3px; flex: none; }
.sc-tbar { position: relative; height: 26px; border-radius: 7px; background: #F4F8F7; overflow: hidden; }
.sc-tbar em { position: absolute; left: 0; top: 0; bottom: 0; border-radius: 7px; display: flex; align-items: center; justify-content: flex-end; padding-right: 8px; color: #FFFFFF; font: 700 12.5px "JetBrains Mono", monospace; transition: width .6s ease-out; min-width: 64px; }
.sc-pill { justify-self: end; font: 700 13px "JetBrains Mono", monospace; padding: 4px 9px; border-radius: 8px; background: #F4F8F7; color: #3B5653; white-space: nowrap; }
.sc-pill.top { background: #CCFBF1; color: #134E4A; }
.sc-why { display: flex; gap: 10px; align-items: center; padding: 10px 14px; border-radius: 12px; background: #F0FDFA; border: 1px solid #CCE5E1; font-size: 15px; line-height: 1.5; color: #134E4A; }
.sc-why svg { flex: none; color: #D97706; }
.sc-note { font-size: 12.5px; color: #5F7B77; }
@media (max-width: 1100px) { .sc-awards { grid-template-columns: 1fr; } .sc-row, .sc-bars .hd2 { grid-template-columns: 130px minmax(0, 1fr) 80px 64px; } }
@media (max-width: 1100px) { .sc-race { grid-template-columns: 1fr; } }
`;

export default function Scheduler() {
  const { config, call } = useSim();
  const [setId, setSetId] = useState<SetId>("bigLast");
  const [cores, setCores] = useState(4);
  const [seed, setSeed] = useState(42);
  const [wl, setWl] = useState<Workload | null>(null);
  const [rows, setRows] = useState<SweepRow[] | null>(null);
  const [t, setT] = useState(0);
  const [busy, setBusy] = useState(false);
  const raf = useRef<number | undefined>(undefined);
  const ticket = useRef(0);

  const makeWorkload = async (sid: SetId, n: number, sd: number) => {
    const s = SETS.find((x) => x.v === sid)!;
    if (s.sizes) return build(s.sizes(n));
    if (!config) return null;
    const g = await call(() => api.generate({ category: "imbalanced_parallel", num_tasks: n * 2, instructions_per_task: 10, line_size: config.l1.line_size, seed: sd }));
    return g?.workload ?? null;
  };

  const animate = (to: number) => {
    cancelAnimationFrame(raf.current!);
    const start = performance.now(), dur = 3000;
    const tick = (now: number) => { const p = Math.min(1, (now - start) / dur); setT(to * p); if (p < 1) raf.current = requestAnimationFrame(tick); };
    raf.current = requestAnimationFrame(tick);
  };
  useEffect(() => () => cancelAnimationFrame(raf.current!), []);

  const race = async (w: Workload | null = wl, n = cores) => {
    if (!config || !w) return;
    const my = ++ticket.current;
    setBusy(true); setT(0);
    const r = await call(() => api.sweep({ sweep: "scheduler", config: { ...config, num_cores: n }, workload: w, values: ALGOS.map((a) => a.v) }));
    if (my !== ticket.current) return;
    if (r) { setRows(r.rows); animate(Math.max(...r.rows.map((x) => x.total_cycles ?? 0))); }
    setBusy(false);
  };

  // a new task set or core count builds the jobs and starts the race straight away
  useEffect(() => {
    if (!config) return;
    let live = true;
    makeWorkload(setId, cores, seed).then((w) => { if (live && w) { setWl(w); setRows(null); race(w, cores); } });
    return () => { live = false; };
  }, [setId, cores, seed, !!config]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!config || !wl) return <Empty><div className="spinner" />Preparing the race…</Empty>;
  const n = cores;
  const set = SETS.find((x) => x.v === setId)!;
  const sizes = wl.tasks.map((x) => x.instructions.length);
  const maxSize = Math.max(...sizes);
  const byAlgo = (a: Algo) => rows?.find((r) => r.value === a);
  const maxT = Math.max(0, ...(rows ?? []).map((r) => r.total_cycles ?? 0));
  const pct = (c: number) => (maxT ? (c / maxT) * 100 : 0);
  const done = !!rows && t >= maxT;

  // per-algorithm results
  const stats = ALGOS.map((a) => {
    const r = byAlgo(a.v);
    const spans = r?.tasks ?? [];
    const total = r?.total_cycles ?? 0;
    const avg = spans.length ? spans.reduce((s, x) => s + (x.end ?? total), 0) / spans.length : 0;
    let work = 0;
    for (let c = 0; c < n; c++) work += Math.max(0, ...spans.filter((x) => x.core === c).map((x) => x.end ?? 0));
    const busyPct = total ? Math.min(100, (work / (n * total)) * 100) : 0;
    const memory = (r?.memory_accesses ?? 0) > 0;
    return { ...a, r, spans, total, avg, busyPct, hit: memory ? r?.l1_hit_rate ?? null : null };
  });
  const best = (k: "total" | "avg") => Math.min(...stats.map((s) => s[k]));
  const near = (a: number, b: number) => Math.abs(a - b) <= Math.max(1, b * 0.01);
  const bestTotal = best("total"), bestAvg = best("avg"), bestBusy = Math.max(...stats.map((s) => s.busyPct));
  const allTie = stats.every((s) => near(s.total, bestTotal) && near(s.avg, bestAvg));
  const winners = stats.filter((s) => near(s.total, bestTotal));
  const avgWinners = stats.filter((s) => near(s.avg, bestAvg));
  const worst = Math.max(...stats.map((s) => s.total));
  const losers = stats.filter((s) => near(s.total, worst));
  const names = (l: typeof stats) => (l.length === stats.length ? "All four" : l.map((w) => w.name).join(" & "));
  const totalTie = winners.length === stats.length;
  const avgTie = avgWinners.length === stats.length;
  const awards = [
    { icon: <Trophy size={21} />, bg: "#0D9488", label: "Fastest overall", who: names(winners), val: `${fmt(bestTotal)} cyc` },
    { icon: <Timer size={21} />, bg: "#7C3AED", label: "Best average finish", who: avgTie ? "All four" : names(avgWinners), val: `${fmt(bestAvg, 0)} cyc` },
    totalTie ? { icon: <Gauge size={21} />, bg: "#64748B", label: "Total time", who: "Same for everyone", val: `${fmt(bestTotal)} cyc` }
      : { icon: <Turtle size={21} />, bg: "#DC2626", label: "Slowest", who: names(losers), val: `+${fmt(((worst - bestTotal) / bestTotal) * 100, 0)}% time` },
  ];
  const showHit = stats.some((x) => x.hit !== null);
  const busyTie = stats.every((x) => near(x.busyPct, bestBusy));
  const cols = { gridTemplateColumns: `170px minmax(0, 1fr) 92px ${showHit ? 118 : 78}px` };

  return (
    <div className="sc">
      <style>{CSS}</style>
      <div className="sc-title"><div className="ic"><CalendarDays size={30} /></div><h1>Scheduling Studio</h1></div>

      <div className="sc-bar">
        <div><span className="lb">Jobs</span>
          <div className="sc-seg" role="group" aria-label="Task set">
            {SETS.map((s) => <button key={s.v} type="button" className={setId === s.v ? "on" : ""} aria-pressed={setId === s.v} onClick={() => setSetId(s.v)}>{s.name}</button>)}
          </div>
        </div>
        <div><span className="lb">Cores</span>
          <div className="sc-seg" role="group" aria-label="Number of cores">
            {CORE_OPTS.map((v) => <button key={v} type="button" className={cores === v ? "on" : ""} aria-pressed={cores === v} onClick={() => setCores(v)}>{v}</button>)}
          </div>
        </div>
        {setId === "random" && <button type="button" className="sc-ghost" onClick={() => setSeed(Math.floor(Math.random() * 1e6))}><RefreshCw size={15} />New jobs</button>}
        <button type="button" className="sc-run" onClick={() => race()} disabled={busy}><Play size={18} fill="currentColor" />{busy ? "Racing…" : "Race again"}</button>
      </div>

      <div className="sc-set">
        <span className="hint">{set.hint}</span>
        <div className="sc-jobs" aria-label="Jobs in list order">
          {wl.tasks.map((x, i) => <span key={x.id} title={`T${x.id}: ${sizes[i]} steps`} style={{ background: tc(x.id), width: `${16 + (sizes[i] / maxSize) * 46}px` }}>T{x.id}</span>)}
        </div>
      </div>

      <div className="sc-race">
        {stats.map((s) => {
          const isWin = done && !allTie && near(s.total, bestTotal);
          return (
            <section key={s.v} className={`sc-card ${isWin ? "best" : ""}`} aria-label={s.name}>
              <div className="hd">
                <div><b><i style={{ background: s.color }} />{s.name}</b><small>{s.rule}</small></div>
                {done && s.total ? <span className={`sc-tag ${isWin ? "win" : ""}`}>{isWin && <Trophy size={13} />}{fmt(s.total)} cyc</span> : null}
              </div>
              {Array.from({ length: n }, (_, c) => {
                const mine = s.spans.filter((x) => x.core === c);
                const end = Math.max(0, ...mine.map((x) => x.end ?? 0));
                return (
                  <div key={c} className="sc-lane">
                    <span>C{c}</span>
                    <div className={`sc-track ${n > 4 ? "tight" : ""}`}>
                      {mine.map((x) => {
                        const e = Math.min(x.end ?? s.total, t);
                        if (e <= x.start) return null;
                        return <div key={x.task} className="sc-bar2" style={{ left: `${pct(x.start)}%`, width: `calc(${pct(e - x.start)}% - 2px)`, background: tc(x.task) }} title={`T${x.task}: cycles ${fmt(x.start)}–${fmt(x.end)}`}>{n <= 4 && pct((x.end ?? 0) - x.start) > 5 ? `T${x.task}` : ""}</div>;
                      })}
                      {done && end < s.total && <div className="sc-idle" style={{ left: `${pct(end)}%`, width: `calc(${pct(s.total - end)}% - 2px)` }} title={`idle ${fmt(s.total - end)} cycles`} />}
                      {done && <div className="sc-fin" style={{ left: `calc(${pct(s.total)}% - 1px)` }} />}
                    </div>
                  </div>
                );
              })}
            </section>
          );
        })}
      </div>

      <section className="sc-res" aria-label="Results">
        <div className="sc-awards">
          {awards.map((a) => (
            <div key={a.label} className="sc-aw">
              <span className="ico" style={{ background: a.bg, color: "#FFFFFF" }}>{a.icon}</span>
              <div style={{ minWidth: 0 }}><small>{a.label}</small><b>{done ? a.who : "…"}</b>{done && <span>{a.val}</span>}</div>
            </div>
          ))}
        </div>
        <div className="sc-bars">
          <div className="hd2" style={cols}><span>Algorithm</span><span>Total time</span><span style={{ textAlign: "right" }}>Avg finish</span><span style={{ textAlign: "right" }}>Busy{showHit ? " · L1" : ""}</span></div>
          {stats.map((x) => (
            <div key={x.v} className="sc-row" style={cols}>
              <b><i style={{ background: x.color }} />{x.name}</b>
              <div className="sc-tbar"><em style={{ width: done ? `${Math.max(8, pct(x.total))}%` : "0%", background: x.color }}>{done ? fmt(x.total) : ""}</em></div>
              <span className={`sc-pill ${done && !avgTie && near(x.avg, bestAvg) ? "top" : ""}`}>{done ? fmt(x.avg, 0) : "…"}</span>
              <span className={`sc-pill ${done && !busyTie && near(x.busyPct, bestBusy) ? "top" : ""}`}>{done ? `${fmt(x.busyPct, 0)}%${showHit && x.hit !== null ? ` · ${fmt(x.hit, 0)}%` : ""}` : "…"}</span>
            </div>
          ))}
        </div>
        {done && set.why && <div className="sc-why"><Lightbulb size={20} /><span>{set.why}</span></div>}
        <div className="sc-note">All jobs ready at cycle 0 · no preemption · times in cycles · shorter bar = faster</div>
      </section>
    </div>
  );
}
