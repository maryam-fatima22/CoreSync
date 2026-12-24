import { ArrowRight, Check, Info, Minus, Plus, RotateCcw } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import type { Go } from "../App";
import { api } from "../api";
import { Empty } from "../components/ui";
import { useSim } from "../store";
import type { CacheConfig, ProcessorConfig, Replacement, SchedulerName } from "../types";
import { SCHED_NAME } from "../types";

type Tab = "core" | "l1" | "l2" | "memory" | "bus";
const TABS: { id: Tab; label: string }[] = [
  { id: "core", label: "Core" }, { id: "l1", label: "L1 Cache" }, { id: "l2", label: "L2 Cache" }, { id: "memory", label: "Memory" }, { id: "bus", label: "Bus" },
];
const size = (b: number) => (b >= 1024 ? `${b / 1024} KB` : `${b} B`);
const POW2 = (lo: number, hi: number) => { const o: number[] = []; for (let v = lo; v <= hi; v *= 2) o.push(v); return o; };
const REPL: { v: Replacement; label: string }[] = [{ v: "LRU", label: "LRU" }, { v: "FIFO", label: "FIFO" }, { v: "RANDOM", label: "Random" }];

const CSS = `
.pd { display: flex; flex-direction: column; gap: 26px; min-width: 0; }
.pd-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 18px; flex-wrap: wrap; }
.pd-head h1 { font-size: 40px; font-weight: 800; letter-spacing: -0.02em; margin: 0; line-height: 1.15; }
.pd-head p { font-size: 20px; color: #182C2A; margin: 6px 0 0; }
.pd-actions { display: flex; gap: 22px; flex-wrap: wrap; }
.pd-btn { display: inline-flex; align-items: center; gap: 12px; min-height: 54px; padding: 0 24px; border-radius: 10px; font: inherit;
  font-size: 18px; font-weight: 600; cursor: pointer; border: 2px solid #CCD9D8; background: #FAFDFD; color: #172B29; }
.pd-btn.primary { border: 0; background: #0D9488; color: #F6FBFB; box-shadow: 0 8px 26px rgba(13,148,136,0.3); }
.pd-btn:disabled { opacity: 0.45; cursor: not-allowed; box-shadow: none; }
.pd-grid { display: grid; grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr); gap: 26px; }
.pd-card { border: 1px solid #D9E4E2; border-radius: 16px; background: #F6FBFB; min-width: 0; }
.pd-card-h { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; padding: 16px 22px;
  border-bottom: 1px solid #E7EEED; background: #F3FAF9; border-radius: 16px 16px 0 0; }
.pd-card-h h2 { font-size: 24px; font-weight: 700; margin: 0; }
.pd-pill { padding: 6px 14px; border: 1px solid #CCD9D8; border-radius: 8px; font-size: 17px; color: #182C2A; }
.pd-arch { padding: 22px 26px 18px; display: flex; flex-direction: column; align-items: center; }
.pd-cols { display: grid; gap: 22px; width: 92%; }
.pd-col { display: flex; flex-direction: column; align-items: center; }
.pd-blk { width: 100%; border-radius: 10px; text-align: center; color: #172B29; font: inherit; cursor: pointer; transition: box-shadow .15s, transform .15s; }
.pd-blk:hover { transform: translateY(-1px); }
.pd-blk.sel { box-shadow: 0 0 0 3px #D97706, 0 0 18px rgba(180,113,15,0.5) !important; }
.pd-core { padding: 12px 6px; font-size: 19px; font-weight: 700; border: 2px solid #1A9F92; background: #E6EDEC; box-shadow: 0 0 12px rgba(26,159,146,0.3); }
.pd-l1 { padding: 8px 4px; font-size: 15px; line-height: 1.35; border: 2px solid #3A279F; background: #DFE8E7; box-shadow: 0 0 12px rgba(58,39,159,0.25); }
.pd-l1 b { font-size: 17px; display: block; }
.pd-v { width: 2px; height: 30px; background: #182C2A; flex: none; }
.pd-bus { width: 100%; padding: 10px; font-size: 20px; font-weight: 700; border: 2px solid #1F60A0; background: #DAE4E3; box-shadow: 0 0 14px rgba(31,96,160,0.3); }
.pd-l2 { width: 38%; min-width: 200px; padding: 8px; font-size: 16px; border: 2px solid #3A279F; background: #DFE8E7; box-shadow: 0 0 12px rgba(58,39,159,0.25); }
.pd-mem { width: 44%; min-width: 220px; padding: 8px; font-size: 16px; border: 2px solid #259356; background: #E2F8EF; box-shadow: 0 0 14px rgba(37,147,86,0.3); }
.pd-l2 b, .pd-mem b { display: block; font-size: 19px; }
.pd-cols.compact { gap: 10px; }
.pd-cols.compact .pd-core { font-size: 15px; padding: 10px 2px; }
.pd-cols.compact .pd-l1 { font-size: 12.5px; }
.pd-cols.compact .pd-l1 b { font-size: 14px; }
.pd-cfg { padding: 22px 24px; display: flex; flex-direction: column; }
.pd-cfg h2 { font-size: 28px; font-weight: 700; margin: 0 0 20px; }
.pd-tabs { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 14px; }
.pd-tabs button { padding: 10px 14px; border-radius: 10px; border: 1px solid #CCD9D8; background: #FAFDFD; color: #172B29;
  font: inherit; font-size: 17px; font-weight: 600; cursor: pointer; }
.pd-tabs button.on { background: #0D9488; border-color: #0D9488; color: #F6FBFB; }
.pd-row { display: flex; align-items: center; justify-content: space-between; gap: 16px; min-height: 80px; border-bottom: 1px solid #E3EAEA; font-size: 19px; flex-wrap: wrap; padding: 8px 0; }
.pd-step { display: flex; border: 1px solid #CCD9D8; border-radius: 10px; overflow: hidden; }
.pd-step button { width: 56px; height: 48px; border: 0; background: #EFF4F3; color: #172B29; cursor: pointer; display: grid; place-items: center; }
.pd-step button:disabled { opacity: 0.35; cursor: not-allowed; }
.pd-step input { width: 110px; border: 0; border-left: 1px solid #CCD9D8; border-right: 1px solid #CCD9D8; background: #FDFEFE;
  color: #172B29; text-align: center; font: inherit; font-size: 20px; font-weight: 600; outline: none; }
.pd-radios { display: flex; gap: 44px; }
.pd-radios label { display: flex; align-items: center; gap: 12px; cursor: pointer; font-size: 19px; }
.pd-radios input { appearance: none; width: 26px; height: 26px; border-radius: 50%; border: 2px solid #498882; margin: 0; cursor: pointer; }
.pd-radios input:checked { border-color: #0D9488; background: radial-gradient(circle, #0D9488 0 45%, transparent 50%); box-shadow: 0 0 10px rgba(14,177,161,0.5); }
.pd-radios input:checked + span { font-weight: 700; }
.pd-sel { min-width: 150px; height: 46px; border: 1px solid #CCD9D8; border-radius: 10px; background: #FDFEFE; color: #172B29; font: inherit; font-size: 17px; padding: 0 12px; }
.pd-num { width: 130px; height: 46px; border: 1px solid #CCD9D8; border-radius: 10px; background: #FDFEFE; color: #172B29; font: inherit; font-size: 18px; padding: 0 12px; text-align: right; }
.pd-note { margin-top: 16px; font-size: 16px; color: #305955; line-height: 1.55; }
.pd-bottom { display: grid; grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr); gap: 26px; align-items: start; }
.pd-lat { padding: 18px 22px 22px; }
.pd-lat h2 { font-size: 24px; font-weight: 700; margin: 0 0 14px; }
.pd-lat-row { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 28px; }
.pd-lat-row div { border-radius: 10px; padding: 12px; text-align: center; font-size: 18px; font-weight: 600; }
.pd-lat-row b { display: block; font-size: 22px; margin-top: 4px; }
.pd-info { display: flex; gap: 18px; padding: 20px 24px; border: 1px solid #214A85; border-radius: 16px; background: #F6FBFB; }
.pd-info svg { color: #0F5EB3; flex: none; margin-top: 2px; }
.pd-info b { font-size: 20px; display: block; margin-bottom: 4px; }
.pd-info span { font-size: 17px; color: #182C2A; line-height: 1.5; }
.pd-next { align-self: flex-end; display: inline-flex; align-items: center; gap: 10px; min-height: 58px; padding: 0 30px; margin-top: 22px; border: 0;
  border-radius: 12px; background: #0D9488; color: #F6FBFB; font: inherit; font-size: 20px; font-weight: 700; cursor: pointer; box-shadow: 0 8px 26px rgba(13,148,136,0.3); }
.pd-msg { padding: 12px 18px; border-radius: 10px; font-size: 16px; }
.pd-msg.err { background: rgba(179,19,28,0.12); border: 1px solid #DC2626; color: #970C15; }
.pd-msg.warn { background: rgba(180,113,15,0.10); border: 1px solid #D97706; color: #97610C; }
@media (max-width: 1350px) { .pd-grid, .pd-bottom { grid-template-columns: 1fr; } }
`;

function Row({ label, children }: { label: ReactNode; children: ReactNode }) {
  return <div className="pd-row"><span>{label}</span>{children}</div>;
}

function Radios<T extends string>({ name, value, options, onChange }: { name: string; value: T; options: { v: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="pd-radios" role="radiogroup" aria-label={name}>
      {options.map((o) => (
        <label key={o.v}><input type="radio" name={name} checked={value === o.v} onChange={() => onChange(o.v)} /><span>{o.label}</span></label>
      ))}
    </div>
  );
}

function Stepper({ value, min, max, onChange, label }: { value: number; min: number; max: number; onChange: (v: number) => void; label: string }) {
  const clamp = (v: number) => Math.max(min, Math.min(max, v));
  return (
    <div className="pd-step">
      <button type="button" aria-label={`Decrease ${label}`} disabled={value <= min} onClick={() => onChange(clamp(value - 1))}><Minus size={22} /></button>
      <input aria-label={label} type="number" min={min} max={max} value={value} onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v)) onChange(clamp(Math.round(v))); }} />
      <button type="button" aria-label={`Increase ${label}`} disabled={value >= max} onClick={() => onChange(clamp(value + 1))}><Plus size={22} /></button>
    </div>
  );
}

function CacheRows({ c, sizes, onChange }: { c: CacheConfig; sizes: number[]; onChange: (c: CacheConfig) => void }) {
  const sets = c.size_bytes / (c.line_size * c.associativity);
  return (
    <>
      <Row label="Capacity">
        <select className="pd-sel" value={c.size_bytes} onChange={(e) => onChange({ ...c, size_bytes: Number(e.target.value) })}>
          {sizes.map((v) => <option key={v} value={v}>{size(v)}</option>)}
        </select>
      </Row>
      <Row label="Associativity">
        <select className="pd-sel" value={c.associativity} onChange={(e) => onChange({ ...c, associativity: Number(e.target.value) })}>
          {[1, 2, 4, 8, 16].map((v) => <option key={v} value={v}>{v === 1 ? "Direct-mapped" : `${v}-way`}</option>)}
        </select>
      </Row>
      <Row label="Line size">
        <select className="pd-sel" value={c.line_size} onChange={(e) => onChange({ ...c, line_size: Number(e.target.value) })}>
          {POW2(8, 256).map((v) => <option key={v} value={v}>{v} B</option>)}
        </select>
      </Row>
      <Row label="Access latency (cycles)"><Stepper label="latency" value={c.latency} min={1} max={200} onChange={(latency) => onChange({ ...c, latency })} /></Row>
      <Row label="Replacement"><Radios name="Replacement policy" value={c.replacement} options={REPL} onChange={(replacement) => onChange({ ...c, replacement })} /></Row>
      <div className="pd-note">{Number.isInteger(sets) && sets >= 1 ? <>Shape: <b>{sets} sets × {c.associativity} ways</b> of {c.line_size} B lines.</> : "Capacity must divide evenly into sets of this line size and associativity."}</div>
    </>
  );
}

export default function Designer({ go }: { go: Go }) {
  const { config, call, setConfig, notify } = useSim();
  const [draft, setDraft] = useState<ProcessorConfig | null>(config);
  const [warn, setWarn] = useState<string[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("core");

  useEffect(() => { if (config && !draft) setDraft(config); }, [config, draft]);
  useEffect(() => {
    if (!draft) return;
    const t = setTimeout(() => api.validateConfig(draft).then((r) => { setWarn(r.warnings); setErr(null); }).catch((e) => setErr(e.message)), 200);
    return () => clearTimeout(t);
  }, [draft]);
  if (!draft || !config) return <Empty><div className="spinner" />Loading configuration…</Empty>;

  const dirty = JSON.stringify(draft) !== JSON.stringify(config);
  const set = (p: Partial<ProcessorConfig>) => setDraft({ ...draft, ...p });
  const apply = async () => {
    const r = await call(() => api.putConfig(draft));
    if (r) { setConfig(r.config); setDraft(r.config); notify("Configuration applied. The simulation was reset with the new processor."); }
  };

  const n = draft.num_cores;
  const l2Hit = draft.l1.latency + 2 * draft.bus_delay + draft.l2.latency;
  const dram = l2Hit + draft.memory_latency;
  const cls = (t: Tab, base: string) => `pd-blk ${base}${tab === t ? " sel" : ""}`;

  return (
    <div className="pd">
      <style>{CSS}</style>

      <div className="pd-head">
        <div>
          <h1>Processor Designer</h1>
          <p>Configure your multicore processor.</p>
        </div>
        <div className="pd-actions">
          <button type="button" className="pd-btn" disabled={!dirty} onClick={() => setDraft(config)}><RotateCcw size={22} />Reset</button>
          <button type="button" className="pd-btn primary" disabled={!dirty || !!err} onClick={apply}><Check size={22} />Apply Configuration</button>
        </div>
      </div>

      {err && <div className="pd-msg err">This configuration is invalid: {err}</div>}
      {warn.map((w) => <div key={w} className="pd-msg warn">{w}</div>)}
      {dirty && !err && <div className="pd-msg warn">You have unsaved changes. Applying resets the current simulation.</div>}

      <div className="pd-grid">
        <section className="pd-card" aria-label="Processor architecture">
          <div className="pd-card-h">
            <h2>Processor Architecture</h2>
            <span className="pd-pill">{n} {n === 1 ? "Core" : "Cores"} · {draft.protocol} · {SCHED_NAME[draft.scheduler]}</span>
          </div>
          <div className="pd-arch">
            <div className={`pd-cols${n > 4 ? " compact" : ""}`} style={{ gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` }}>
              {Array.from({ length: n }, (_, i) => (
                <div key={i} className="pd-col">
                  <button type="button" className={cls("core", "pd-core")} onClick={() => setTab("core")}>Core {i}</button>
                  <div className="pd-v" />
                  <button type="button" className={cls("l1", "pd-l1")} onClick={() => setTab("l1")}>
                    <b>L1 Cache</b>{size(draft.l1.size_bytes)}<br />({draft.l1.associativity === 1 ? "direct" : `${draft.l1.associativity}-way`})
                  </button>
                  <div className="pd-v" />
                </div>
              ))}
            </div>
            <button type="button" className={cls("bus", "pd-bus")} onClick={() => setTab("bus")}>Shared Bus (Snooping)</button>
            <div className="pd-v" />
            <button type="button" className={cls("l2", "pd-l2")} onClick={() => setTab("l2")}>
              <b>L2 Cache</b>{size(draft.l2.size_bytes)} ({draft.l2.associativity === 1 ? "direct" : `${draft.l2.associativity}-way`})
            </button>
            <div className="pd-v" />
            <button type="button" className={cls("memory", "pd-mem")} onClick={() => setTab("memory")}>
              <b>Main Memory</b>{draft.memory_latency} cycles
            </button>
          </div>
        </section>

        <section className="pd-card pd-cfg" aria-label="Configuration">
          <h2>Configuration</h2>
          <div className="pd-tabs" role="tablist">
            {TABS.map((t) => <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={tab === t.id ? "on" : ""} onClick={() => setTab(t.id)}>{t.label}</button>)}
          </div>

          {tab === "core" && (
            <>
              <Row label="Number of cores"><Stepper label="number of cores" value={n} min={1} max={8} onChange={(num_cores) => set({ num_cores })} /></Row>
              <Row label="Coherence protocol"><Radios name="Coherence protocol" value={draft.protocol} options={[{ v: "MSI", label: "MSI" }, { v: "MESI", label: "MESI" }]} onChange={(protocol) => set({ protocol })} /></Row>
              <Row label="Scheduling policy"><select className="pd-num" style={{ width: "auto", minWidth: 190 }} aria-label="Scheduling policy" value={draft.scheduler} onChange={(e) => set({ scheduler: e.target.value as SchedulerName })}>{(Object.keys(SCHED_NAME) as SchedulerName[]).map((k) => <option key={k} value={k}>{k === "static" ? "Static (round-robin)" : SCHED_NAME[k]}</option>)}</select></Row>
              <Row label="Atomic RMW extra cycles"><input className="pd-num" type="number" min={0} value={draft.atomic_latency} aria-label="Atomic extra cycles" onChange={(e) => set({ atomic_latency: Math.max(0, Number(e.target.value)) })} /></Row>
              <Row label="Random seed"><input className="pd-num" type="number" value={draft.seed} aria-label="Random seed" onChange={(e) => set({ seed: Number(e.target.value) })} /></Row>
            </>
          )}
          {tab === "l1" && <CacheRows c={draft.l1} sizes={POW2(64, 65536)} onChange={(l1) => set({ l1 })} />}
          {tab === "l2" && <CacheRows c={draft.l2} sizes={POW2(256, 1048576)} onChange={(l2) => set({ l2 })} />}
          {tab === "memory" && (
            <>
              <Row label="Access latency (cycles)"><Stepper label="memory latency" value={draft.memory_latency} min={1} max={1000} onChange={(memory_latency) => set({ memory_latency })} /></Row>
              <Row label="Channel occupancy per block"><Stepper label="channel occupancy" value={draft.memory_occupancy} min={1} max={500} onChange={(memory_occupancy) => set({ memory_occupancy })} /></Row>
              <div className="pd-note">Occupancy limits bandwidth: the DRAM channel moves one block at a time. Dirty L2 blocks are written back through a posted write buffer.</div>
            </>
          )}
          {tab === "bus" && (
            <>
              <Row label="Phase delay (cycles)"><Stepper label="bus delay" value={draft.bus_delay} min={1} max={100} onChange={(bus_delay) => set({ bus_delay })} /></Row>
              <div className="pd-note">Split-transaction snooping bus with oldest-first arbitration (ties go to the lowest core). Every transaction has a command phase, plus a data phase when a block moves. The coherence manager runs {draft.protocol} on each one.</div>
            </>
          )}
        </section>
      </div>

      <div className="pd-bottom">
        <section className="pd-card pd-lat" aria-label="Memory access time">
          <h2>Memory Access Time</h2>
          <div className="pd-lat-row">
            <div style={{ border: "2px solid #248F59", background: "#E3F8EE" }}>L1 Hit<b>{draft.l1.latency} {draft.l1.latency === 1 ? "cycle" : "cycles"}</b></div>
            <div style={{ border: "2px solid #16A899", background: "#E7EEED" }}>L2 Hit<b>~ {l2Hit} cycles</b></div>
            <div style={{ border: "2px solid #A02037", background: "#F7E1EB" }}>DRAM Access<b>≥ {dram} cycles</b></div>
          </div>
        </section>
        <div style={{ display: "flex", flexDirection: "column" }}>
          <div className="pd-info">
            <Info size={30} />
            <div><b>How it works</b><span>Cores access data through L1 (private), then L2 (shared), then main memory. {draft.protocol} keeps data consistent across cores. Click any block in the diagram to edit it.</span></div>
          </div>
          <button type="button" className="pd-next" onClick={() => go("workloads")}>Next: Choose a Workload <ArrowRight size={22} /></button>
        </div>
      </div>
    </div>
  );
}
