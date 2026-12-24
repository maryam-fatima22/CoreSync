import { Play } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Go } from "../App";
import { api, fmt } from "../api";
import { BarsChart, LinesChart, type SeriesDef } from "../components/charts";
import { Empty, Loading, PageHead, Seg, Tabs } from "../components/ui";
import { useSim } from "../store";
import type { Instruction, ProcessorConfig, SchedulerName, SweepRow, Workload } from "../types";
import { SCHED_NAME } from "../types";

const QUESTIONS = [
  { v: "cores", label: "Core count", q: "Is 8 cores 8× faster?" },
  { v: "protocol", label: "MSI vs MESI", q: "What does the E state save?" },
  { v: "scheduler", label: "Scheduling", q: "Which scheduler finishes first?" },
  { v: "l1_size", label: "Cache size", q: "When does a bigger L1 stop helping?" },
  { v: "memory_latency", label: "Memory latency", q: "How much does slow DRAM hurt?" },
  { v: "l1_latency", label: "L1 latency", q: "What if L1 were slower?" },
  { v: "l2_latency", label: "L2 latency", q: "What does L2 speed buy?" },
  { v: "workload", label: "Workload types", q: "Which workloads scale?" },
];
const NUMERIC = new Set(["cores", "l1_size", "memory_latency", "l1_latency", "l2_latency"]);
type MetricTab = "speedup" | "cycles" | "efficiency" | "hits" | "contention" | "coherence" | "table" | "current";

function insight(sweep: string, rows: SweepRow[]): string {
  const r0 = rows[0], rl = rows[rows.length - 1];
  const best = [...rows].sort((a, b) => (a.total_cycles ?? 0) - (b.total_cycles ?? 0))[0];
  switch (sweep) {
    case "cores": {
      const eff = rl.parallel_efficiency ?? 0;
      return `${rl.label} cores ran this workload ${fmt(rl.speedup, 2)}× faster, not ${rl.label}× (${fmt(eff, 0)}% efficient). Bus and DRAM queueing went from ${fmt(r0.memory_contention_cycles)} to ${fmt(rl.memory_contention_cycles)} cycles, and the L1 hit rate went from ${fmt(r0.l1_hit_rate, 0)}% to ${fmt(rl.l1_hit_rate, 0)}%.`;
    }
    case "protocol": {
      const [a, b] = rows;
      const d = (a.bus_transactions ?? 0) - (b.bus_transactions ?? 0);
      return `MESI used ${d > 0 ? `${fmt(d)} fewer` : d < 0 ? `${fmt(-d)} more` : "the same number of"} bus transactions than MSI and finished in ${fmt(b.total_cycles)} vs ${fmt(a.total_cycles)} cycles. The Exclusive state makes a write to privately-read data free.`;
    }
    case "scheduler": {
      const best2 = [...rows].sort((x, y) => (x.total_cycles ?? 0) - (y.total_cycles ?? 0));
      const nm = (r: SweepRow) => SCHED_NAME[r.value as SchedulerName] ?? r.label;
      return `${nm(best2[0])} finished first (${fmt(best2[0].total_cycles)} cycles); ${nm(best2[best2.length - 1])} was slowest (${fmt(best2[best2.length - 1].total_cycles)} cycles). Idle cycles ranged from ${fmt(Math.min(...rows.map((r) => r.idle_cycles ?? 0)))} to ${fmt(Math.max(...rows.map((r) => r.idle_cycles ?? 0)))}.`;
    }
    case "workload": {
      const worst = [...rows].sort((a, b) => (a.speedup ?? 0) - (b.speedup ?? 0))[0];
      const top = [...rows].sort((a, b) => (b.speedup ?? 0) - (a.speedup ?? 0))[0];
      return `${top.label.replace(/_/g, " ")} scaled best (${fmt(top.speedup, 2)}×). ${worst.label.replace(/_/g, " ")} scaled worst (${fmt(worst.speedup, 2)}×), because its cores keep fighting over shared cache lines.`;
    }
    default:
      return `Fastest at ${best.label}: ${fmt(best.total_cycles)} cycles. From ${r0.label} to ${rl.label}, total time went from ${fmt(r0.total_cycles)} to ${fmt(rl.total_cycles)} cycles (${fmt((((rl.total_cycles ?? 0) - (r0.total_cycles ?? 0)) / Math.max(1, r0.total_cycles ?? 1)) * 100, 0)}%). L1 hit rate went from ${fmt(r0.l1_hit_rate, 0)}% to ${fmt(rl.l1_hit_rate, 0)}%.`;
  }
}

// ---------------------------------------------------------------- demo programs
// Each question has small purpose-built programs whose results show the concept at a glance.
type Prog = { name: string; note: string; color: string; build: (c: ProcessorConfig) => Workload };
const A = "#0D9488", B = "#D97706";
const mk = (name: string, tasks: Instruction[][]): Workload => ({ name, category: "custom", description: name, initial_memory: {}, watch: [],
  tasks: tasks.map((ins, id) => ({ id, name: `T${id}`, instructions: ins, depends_on: [] })) });
const rep = <T,>(n: number, f: (k: number) => T) => Array.from({ length: n }, (_, k) => f(k));
const work = (n: number): Instruction[] => rep(n, () => ({ op: "COMPUTE", cycles: 20 }));
const mathsProg = () => mk("Independent maths", rep(8, () => work(20)));
const memProg = (c: ProcessorConfig) => mk("Memory-heavy", rep(Math.max(8, c.num_cores), (t) => rep(40, (k) => ({ op: "READ", addr: 0x10000 + t * 0x4000 + k * c.l1.line_size }))));
// re-read a private block of `bytes`, `passes` times
const loop = (c: ProcessorConfig, bytes: number, passes: number) => rep(c.num_cores, (t) => rep(passes, () => rep(Math.max(1, Math.floor(bytes / c.l1.line_size)), (k) => ({ op: "READ" as const, addr: 0x10000 + t * 0x4000 + k * c.l1.line_size }))).flat());

const DEMO: Record<string, Prog[]> = {
  cores: [
    { name: "Independent maths", note: "No shared data", color: A, build: mathsProg },
    { name: "Shared data", note: "Every core updates the same 2 values", color: B,
      build: (c) => mk("Shared data", rep(8, () => rep(20, (k) => [{ op: "COMPUTE", cycles: 4 } as Instruction, { op: "WRITE", addr: 0x20000 + (k % 2) * c.l1.line_size, value: k } as Instruction]).flat())) },
  ],
  protocol: [{ name: "Read, then write", note: "Each core reads its own data, then changes it", color: A,
    build: (c) => mk("Read, then write", rep(c.num_cores * 2, (t) => rep(12, (k) => { const addr = 0x10000 + t * 0x1000 + k * c.l1.line_size;
      return [{ op: "READ", addr }, { op: "COMPUTE", cycles: 2 }, { op: "WRITE", addr, value: k }] as Instruction[]; }).flat())) }],
  scheduler: [
    { name: "Big job last", note: "Many small jobs, one huge one at the end", color: A, build: (c) => mk("Big job last", [...rep(3 * c.num_cores - 1, () => work(4)), work(30)]) },
    { name: "Unlucky deal", note: "Two big jobs one round apart", color: B, build: (c) => mk("Unlucky deal", rep(c.num_cores * 2, (t) => work(t % c.num_cores === 0 ? 24 : 3))) },
  ],
  l1_size: [{ name: "Loop over 1 KB", note: "Each core re-reads the same 1 KB four times", color: A, build: (c) => mk("Loop over 1 KB", loop(c, 1024, 4)) }],
  memory_latency: [
    { name: "Memory-heavy", note: "Every read goes to DRAM", color: B, build: memProg },
    { name: "Maths-heavy", note: "Never touches memory", color: A, build: mathsProg },
  ],
  l1_latency: [{ name: "Tight loop", note: "Re-reads 8 values that always hit L1", color: A, build: (c) => mk("Tight loop", loop(c, 8 * c.l1.line_size, 10)) }],
  l2_latency: [{ name: "Too big for L1", note: "Re-reads data that only fits in L2", color: A,
    build: (c) => mk("Too big for L1", loop(c, Math.min(c.l1.size_bytes * 3, Math.floor(c.l2.size_bytes / (c.num_cores + 1))), 3)) }],
};
const CHANGES: Record<string, string[]> = {
  cores: ["1", "2", "4", "8 cores"], protocol: ["MSI", "MESI"], scheduler: ["Round-robin", "Dynamic", "SJF", "LJF"], l1_size: ["256 B", "512 B", "1 KB", "2 KB", "4 KB"],
  memory_latency: ["50", "100", "200", "400 cyc"], l1_latency: ["1", "2", "4", "8 cyc"], l2_latency: ["5", "10", "20", "40 cyc"], workload: ["8 program types"],
};
const HEADLINE: Record<string, MetricTab> = { cores: "speedup", protocol: "coherence", scheduler: "cycles", l1_size: "hits", memory_latency: "cycles", l1_latency: "cycles", l2_latency: "cycles", workload: "speedup" };

type Run = { name: string; color: string; rows: SweepRow[] };
const pctDiff = (a?: number | null, b?: number | null) => (a && b ? Math.round(((a - b) / a) * 100) : 0);

function demoInsight(sweep: string, runs: Run[]): string {
  const [a, b] = runs.map((r) => r.rows);
  const first = (r: SweepRow[]) => r[0], last = (r: SweepRow[]) => r[r.length - 1];
  switch (sweep) {
    case "cores": return `With no shared data, 8 cores were ${fmt(last(a).speedup, 2)}× faster, close to perfect. When every core updates the same values, 8 cores were only ${fmt(last(b).speedup, 2)}× faster: the cache line keeps moving from core to core (${fmt(last(b).invalidations)} invalidations).`;
    case "protocol": return `MESI needed ${fmt(a[1].bus_transactions)} bus transactions, MSI ${fmt(a[0].bus_transactions)} (${pctDiff(a[0].bus_transactions, a[1].bus_transactions)}% fewer). After a read, MESI marks private data Exclusive, so the write that follows needs no bus message.`;
    case "scheduler": {
      const cyc = (r: SweepRow[], v: string) => r.find((x) => x.value === v)?.total_cycles;
      return `Big job last: Longest Job First starts the huge job at once and finishes in ${fmt(cyc(a, "ljf"))} cycles, while the others need ${fmt(cyc(a, "dynamic"))}. Unlucky deal: round-robin hands both big jobs to Core 0 (${fmt(cyc(b, "static"))} cycles), while the run-time schedulers spread them (${fmt(Math.min(cyc(b, "dynamic") ?? 0, cyc(b, "sjf") ?? 0, cyc(b, "ljf") ?? 0))}–${fmt(Math.max(cyc(b, "dynamic") ?? 0, cyc(b, "sjf") ?? 0, cyc(b, "ljf") ?? 0))} cycles). No single rule wins every program.`;
    }
    case "l1_size": {
      const best = Math.min(...a.map((r) => r.total_cycles ?? Infinity));
      const k = a.findIndex((r) => r.total_cycles === best);
      return k <= 0 ? `The 1 KB loop fits even the smallest cache here, so size makes no difference.`
        : `Below ${fmtSize(a[k].value)} the loop doesn't fit and keeps pushing itself out of L1 (hit rate ${fmt(a[0].l1_hit_rate, 0)}%). At ${fmtSize(a[k].value)} it fits: the hit rate jumps to ${fmt(a[k].l1_hit_rate, 0)}% and time drops ${pctDiff(a[0].total_cycles, best)}%. Bigger caches after that change nothing.`;
    }
    case "memory_latency": return `Making DRAM ${Number(last(a).value) / Number(first(a).value)}× slower made the memory-heavy program ${fmt((last(a).total_cycles ?? 0) / (first(a).total_cycles || 1), 1)}× slower (${fmt(first(a).total_cycles)} → ${fmt(last(a).total_cycles)} cycles). The maths-heavy program didn't change at all (${fmt(first(b).total_cycles)} cycles).`;
    case "l1_latency": return `Every L1 hit pays the L1 latency, and this loop is almost all hits. Going from ${first(a).value} to ${last(a).value} cycles made it ${Math.round((((last(a).total_cycles ?? 0) / (first(a).total_cycles || 1)) - 1) * 100)}% slower (${fmt(first(a).total_cycles)} → ${fmt(last(a).total_cycles)} cycles).`;
    case "l2_latency": return `This data misses L1 but hits L2 every time, so L2 speed sets the pace: ${first(a).value} → ${last(a).value} cycles of L2 latency took the run from ${fmt(first(a).total_cycles)} to ${fmt(last(a).total_cycles)} cycles.`;
    default: return insight(sweep, a);
  }
}
const fmtSize = (v: string | number) => (Number(v) >= 1024 ? `${Number(v) / 1024} KB` : `${v} B`);

const PCSS = `
.pf-q { font-size: 19px; font-weight: 800; line-height: 1.3; color: var(--t1); }
.pf-lbl { font-size: 12px; font-weight: 700; letter-spacing: .05em; text-transform: uppercase; color: var(--t3); margin-bottom: 6px; }
.pf-chips { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; font-size: 13.5px; font-weight: 700; color: var(--t2); }
.pf-chips span { padding: 3px 8px; border-radius: 7px; background: var(--panel-2); border: 1px solid var(--border); }
.pf-chips i { font-style: normal; color: var(--t3); }
.pf-prog { display: flex; gap: 10px; align-items: flex-start; padding: 8px 0; }
.pf-prog > em { width: 12px; height: 12px; border-radius: 4px; margin-top: 4px; flex: none; }
.pf-prog b { display: block; font-size: 14.5px; }
.pf-prog span { font-size: 13px; color: var(--t2); line-height: 1.35; }
.pf-kept { font: 600 13px var(--mono); color: var(--t2); }
.pf-tbl { width: 100%; border-collapse: collapse; font-size: 14px; }
.pf-tbl th { text-align: right; font-size: 12.5px; font-weight: 700; color: var(--t2); padding: 0 0 8px 8px; vertical-align: bottom; line-height: 1.3; }
.pf-tbl th:first-child { text-align: left; padding-left: 0; }
.pf-tbl th em { display: inline-block; width: 9px; height: 9px; border-radius: 3px; margin-right: 5px; }
.pf-tbl td { padding: 9px 0 9px 8px; border-top: 1px solid rgba(13,148,136,.14); text-align: right; }
.pf-tbl td:first-child { text-align: left; padding-left: 0; font-weight: 600; text-transform: capitalize; }
.pf-res { padding: 9px 0; border-bottom: 1px solid rgba(13,148,136,.14); }
.pf-res:last-child { border-bottom: 0; }
.pf-res > b { font-size: 14px; }
.pf-res div { display: flex; justify-content: space-between; align-items: center; gap: 8px; font-size: 13.5px; margin-top: 3px; }
.pf-res div em { width: 9px; height: 9px; border-radius: 3px; display: inline-block; margin-right: 6px; }
`;

export default function Performance(_props: { go: Go }) {
  const { state, config, call } = useSim();
  const [sweep, setSweep] = useState("cores");
  const [mode, setMode] = useState<"demo" | "mine">("demo");
  const [runs, setRuns] = useState<Run[] | null>(null);
  const [ranFor, setRanFor] = useState("");
  const [tab, setTab] = useState<MetricTab>("speedup");
  const [busy, setBusy] = useState(false);
  const ticket = useRef(0);

  const run = async (sw = sweep, md = mode) => {
    if (!config || !state) return;
    const my = ++ticket.current;
    setBusy(true);
    const size = { num_tasks: Math.max(8, config.num_cores), instructions_per_task: 60, line_size: config.l1.line_size };
    let out: Run[] | null = null;
    if (sw === "workload") {
      const r = await call(() => api.sweep({ sweep: sw, config, generator: size }));
      if (r) out = [{ name: "Speedup", color: A, rows: r.rows }];
    } else if (md === "demo") {
      const progs = DEMO[sw];
      const res = await Promise.all(progs.map((p) => call(() => api.sweep({ sweep: sw, config, workload: p.build(config) }))));
      if (res.every(Boolean)) out = progs.map((p, i) => ({ name: p.name, color: p.color, rows: res[i]!.rows }));
    } else {
      const w = await call(api.getWorkload);
      if (w) {
        const n = w.workload.tasks.reduce((k, t) => k + t.instructions.length, 0);
        // a study-size workload is too short for meaningful statistics, so measure the same type at full size
        const body: Record<string, unknown> = { sweep: sw, config };
        if (n < 200 && w.workload.category !== "custom") body.generator = { category: w.workload.category, ...size }; else body.workload = w.workload;
        const r = await call(() => api.sweep(body));
        if (r) out = [{ name: state.workload_name, color: A, rows: r.rows }];
      }
    }
    if (my !== ticket.current) return;
    if (out) { setRuns(out); setRanFor(sw); setTab((t) => (t === "table" ? t : HEADLINE[sw])); }
    setBusy(false);
  };
  useEffect(() => { if (config && state) run(sweep, mode); }, [sweep, mode, !!config, !!state]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!config || !state) return <Empty><div className="spinner" />Connecting…</Empty>;

  const multi = (runs?.length ?? 0) > 1;
  const base = runs?.[0]?.rows ?? [];
  const KEYS = ["total_cycles", "speedup", "parallel_efficiency", "cpu_utilization", "l1_hit_rate", "l2_hit_rate", "memory_contention_cycles", "bus_transactions", "coherence_messages", "invalidations"] as const;
  const labelOf = (r: SweepRow) => (ranFor === "l1_size" ? fmtSize(r.value) : ranFor === "scheduler" ? ({ static: "Round-robin", dynamic: "Dynamic", sjf: "SJF", ljf: "LJF" } as Record<string, string>)[String(r.value)] ?? r.label : ranFor === "workload" ? r.label.replace(/_(intensive|parallel|memory)$/, "").replace(/_/g, " ") : r.label.replace(/_/g, " "));
  const data = base.map((r, i) => {
    const o: Record<string, unknown> = { label: labelOf(r), ideal: ranFor === "cores" ? Number(r.value) : undefined };
    runs!.forEach((run, j) => KEYS.forEach((k) => { o[`${j}_${k}`] = run.rows[i]?.[k]; }));
    return o;
  });
  const METRICS: Record<Exclude<MetricTab, "table" | "current">, { title: string; unit?: string; keys: [string, string, string?][] }> = {
    speedup: { title: "Speedup vs 1 core", keys: [["speedup", "Measured speedup"]] },
    cycles: { title: "Total execution cycles (lower is faster)", keys: [["total_cycles", "Cycles"]] },
    efficiency: { title: "Parallel efficiency & utilization", unit: "%", keys: [["parallel_efficiency", "Efficiency %"], ["cpu_utilization", "Utilization %", "#6D28D9"]] },
    hits: { title: "Cache hit rates", unit: "%", keys: [["l1_hit_rate", "L1 hit %"], ["l2_hit_rate", "L2 hit %", "#6D28D9"]] },
    contention: { title: "Bus + DRAM queueing cycles", keys: [["memory_contention_cycles", "Queueing cycles", "#D97706"]] },
    coherence: { title: "Bus & coherence traffic", keys: [["bus_transactions", "Bus transactions"], ["coherence_messages", "Coherence messages", "#A21CAF"], ["invalidations", "Invalidations", "#DC2626"]] },
  };
  const seriesFor = (t: Exclude<MetricTab, "table" | "current">): SeriesDef[] => {
    const m = METRICS[t];
    const s: SeriesDef[] = multi ? runs!.map((r, j) => ({ key: `${j}_${m.keys[0][0]}`, name: r.name, color: r.color }))
      : m.keys.map(([k, name, color]) => ({ key: `0_${k}`, name, color }));
    if (t === "speedup" && ranFor === "cores") s.push({ key: "ideal", name: "Perfect (8× on 8 cores)", color: "#94A3A0", dashed: true });
    return s;
  };
  const isNum = NUMERIC.has(ranFor);
  const q = QUESTIONS.find((x) => x.v === sweep)!;
  const progs = sweep === "workload" ? null : mode === "demo" ? DEMO[sweep] : [{ name: state.workload_name, note: "From the Workload page", color: A }];
  const kept = [sweep !== "protocol" && config.protocol, sweep !== "scheduler" && config.scheduler, sweep !== "cores" && `${config.num_cores} cores`].filter(Boolean).join(" · ");
  const m = state.metrics as unknown as Record<string, number | null>;
  const CURRENT: [string, string, string?][] = [["Total execution cycles", "total_cycles"], ["Execution time (ns @ 1 GHz)", "execution_time_ns"], ["Speedup", "speedup", "×"], ["Parallel efficiency", "parallel_efficiency", "%"],
    ["CPU utilization", "cpu_utilization", "%"], ["L1 hits / misses", "l1_hits"], ["L1 hit rate", "l1_hit_rate", "%"], ["L2 hit rate", "l2_hit_rate", "%"], ["Cache miss rate", "cache_miss_rate", "%"], ["Memory accesses", "memory_accesses"],
    ["Coherence messages", "coherence_messages"], ["Invalidations", "invalidations"], ["Writebacks", "writebacks"], ["Idle cycles", "idle_cycles"], ["Waiting cycles", "waiting_cycles"], ["Memory contention", "memory_contention_cycles"]];
  const showRuns = runs && ranFor === sweep;

  return (
    <>
      <style>{PCSS}</style>
      <PageHead title="Performance Studio" />
      <div className="row wrap" style={{ gap: 10 }} role="radiogroup" aria-label="Comparison">
        {QUESTIONS.slice(0, 5).map((x) => (
          <button key={x.v} type="button" role="radio" aria-checked={sweep === x.v} className={`ptab ${sweep === x.v ? "on" : ""}`} style={{ minHeight: 50, fontSize: 15 }} onClick={() => setSweep(x.v)}>{x.label}</button>
        ))}
        <select className="input" aria-label="More comparisons" value={QUESTIONS.slice(5).some((x) => x.v === sweep) ? sweep : ""} onChange={(e) => e.target.value && setSweep(e.target.value)} style={{ minHeight: 50 }}>
          <option value="">More…</option>{QUESTIONS.slice(5).map((x) => <option key={x.v} value={x.v}>{x.label}</option>)}
        </select>
      </div>

      <div className="cols" style={{ flex: 1 }}>
        <aside className="panel col" style={{ flex: "1 1 250px", maxWidth: 300, gap: 18 }}>
          <div className="pf-q">{q.q}</div>
          <div>
            <div className="pf-lbl">What changes</div>
            <div className="pf-chips">{CHANGES[sweep].map((c, i) => <span key={c} style={{ display: "contents" }}>{i > 0 && <i>→</i>}<span>{c}</span></span>)}</div>
          </div>
          {progs && (
            <div>
              <div className="pf-lbl">Program</div>
              <Seg label="Program" full value={mode} onChange={setMode} options={[{ v: "demo", label: "Demo" }, { v: "mine", label: "Mine" }]} />
              <div style={{ marginTop: 6 }}>
                {progs.map((p) => <div key={p.name} className="pf-prog"><em style={{ background: progs.length > 1 ? p.color : "var(--cyan)" }} /><div><b>{p.name}</b><span>{p.note}</span></div></div>)}
              </div>
            </div>
          )}
          <div>
            <div className="pf-lbl">Kept the same</div>
            <div className="pf-kept">{kept}</div>
          </div>
          <button type="button" className="btn primary" style={{ marginTop: "auto" }} disabled={busy} onClick={() => run()}><Play size={16} fill="currentColor" />{busy ? "Simulating…" : "Run again"}</button>
        </aside>

        <section className="panel col" style={{ flex: "999 1 520px", gap: 14 }}>
          <Tabs label="Metric" value={tab} onChange={setTab} tabs={[{ id: "speedup", label: "Speedup" }, { id: "cycles", label: "Cycles" }, { id: "efficiency", label: "Efficiency" }, { id: "hits", label: "L1 / L2 Hit Rate" }, { id: "contention", label: "Contention" }, { id: "coherence", label: "Bus & Coherence" }, { id: "table", label: "Table" }, { id: "current", label: "Current run" }]} />
          {tab === "current" ? (
            <div className="scroll"><table className="tbl"><tbody>{CURRENT.map(([l, k, u]) => <tr key={k}><td>{l}</td><td className="mono" style={{ textAlign: "right" }}>{k === "l1_hits" ? `${fmt(m.l1_hits)} / ${fmt(m.l1_misses)}` : `${fmt(m[k], 2)}${m[k] !== null && u ? u : ""}`}</td></tr>)}</tbody></table>
              <div className="small" style={{ marginTop: 8 }}>The live simulation run is currently {state.status}. Speedup and efficiency appear once it completes.</div></div>
          ) : busy || !showRuns ? <Loading label="Simulating every option…" /> : tab === "table" ? (
            <div className="scroll"><table className="tbl">
              <thead><tr>{multi && <th>Program</th>}<th>{QUESTIONS.find((x) => x.v === ranFor)?.label}</th><th>Cycles</th><th>Speedup</th><th>Eff. %</th><th>Util. %</th><th>L1 hit %</th><th>L2 hit %</th><th>Bus</th><th>Coh. msgs</th><th>Inval.</th><th>Writebacks</th><th>Contention</th><th>Imbalance %</th></tr></thead>
              <tbody>{runs!.flatMap((run) => run.rows.map((r) => <tr key={run.name + r.label}>{multi && <td>{run.name}</td>}<td>{labelOf(r)}</td><td className="mono">{fmt(r.total_cycles)}</td><td className="mono">{fmt(r.speedup, 2)}</td><td className="mono">{fmt(r.parallel_efficiency)}</td><td className="mono">{fmt(r.cpu_utilization)}</td>
                <td className="mono">{fmt(r.l1_hit_rate)}</td><td className="mono">{fmt(r.l2_hit_rate)}</td><td className="mono">{fmt(r.bus_transactions)}</td><td className="mono">{fmt(r.coherence_messages)}</td><td className="mono">{fmt(r.invalidations)}</td><td className="mono">{fmt(r.writebacks)}</td><td className="mono">{fmt(r.memory_contention_cycles)}</td><td className="mono">{fmt(r.load_imbalance)}</td></tr>))}</tbody>
            </table></div>
          ) : (
            <figure style={{ margin: 0 }}>
              <figcaption className="secttl" style={{ marginBottom: 6 }}>{METRICS[tab].title}</figcaption>
              {isNum ? <LinesChart data={data} x="label" series={seriesFor(tab)} unit={METRICS[tab].unit} height={340} /> : <BarsChart data={data} x="label" series={seriesFor(tab).filter((s) => !s.dashed)} unit={METRICS[tab].unit} height={340} />}
            </figure>
          )}
          {showRuns && !busy && tab !== "current" && <div className="raised fadeup" style={{ fontSize: 15.5, lineHeight: 1.55, borderColor: "rgba(13,148,136,.45)" }}>
            <b>What the results say: </b>{mode === "demo" ? demoInsight(ranFor, runs!) : insight(ranFor, runs![0].rows)}</div>}
        </section>

        <aside className="panel col" style={{ flex: "1 1 250px", maxWidth: 300, gap: 0 }}>
          <div className="secttl" style={{ marginBottom: 6 }}>Results</div>
          {!showRuns ? <span className="small">Simulating…</span> : (
            <table className="pf-tbl">
              <thead><tr><th />{runs!.map((r) => <th key={r.name}>{multi && <em style={{ background: r.color }} />}{multi ? r.name : ranFor === "cores" || ranFor === "workload" ? "Speedup" : "Cycles"}</th>)}</tr></thead>
              <tbody>{base.map((r, i) => (
                <tr key={r.label}><td>{labelOf(r)}</td>{runs!.map((run) => { const x = run.rows[i];
                  return <td key={run.name} className="mono">{ranFor === "cores" || ranFor === "workload" ? <b style={{ color: "var(--cyan)" }}>{fmt(x?.speedup, 2)}×</b> : <b>{fmt(x?.total_cycles)}</b>}</td>; })}</tr>
              ))}</tbody>
            </table>
          )}
          {showRuns && <span className="small" style={{ marginTop: 10 }}>{ranFor === "cores" || ranFor === "workload" ? "Speedup = time on 1 core ÷ time on N cores." : "Total cycles. Lower is faster."}</span>}
        </aside>
      </div>
    </>
  );
}
