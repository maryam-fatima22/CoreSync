import { BarChart3, Check, Cpu, Crosshair, LayoutGrid, Layers, List, MemoryStick, Play, RotateCcw, Users, X } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { api, fmt, hex, parseAddr } from "../api";
import { Empty } from "../components/ui";
import { useSim } from "../store";
import type { CacheSnap, ProbeResult, ProbeState, ProbeStep } from "../types";

const kb = (b: number) => (b >= 1024 ? `${b / 1024} KB` : `${b} B`);
type Src = "L1" | "PEER" | "L2" | "MEM";
const sourceOf = (r: ProbeStep): Src =>
  r.path[0]?.result === "hit" || r.bus_ops.includes("BusUpgr") ? "L1" : r.path.some((h) => h.level === "PEER") ? "PEER" : r.path.some((h) => h.level === "MEM") ? "MEM" : "L2";
const SRC_NAME: Record<Src, string> = { L1: "L1 Cache", PEER: "another core's L1", L2: "L2 Cache", MEM: "Main Memory" };
const C = { L1: "#14B8A6", L2: "#0F766E", MEM: "#134E4A", hit: "#059669", miss: "#DC2626" };

const CSS = `
.mx { display: flex; flex-direction: column; gap: 22px; min-width: 0; }
.mx-head { display: flex; justify-content: space-between; align-items: center; gap: 18px; flex-wrap: wrap; }
.mx-title { display: flex; gap: 18px; align-items: center; }
.mx-title svg { color: #0D9488; filter: drop-shadow(0 0 10px rgba(13,148,136,.55)); flex: none; }
.mx-title h1 { margin: 0; font-size: 36px; font-weight: 800; letter-spacing: -.02em; line-height: 1.15; }
.mx-title p { margin: 4px 0 0; font-size: 17px; color: #254642; }
.mx-ctl { display: flex; gap: 12px; align-items: flex-end; flex-wrap: wrap; padding: 14px 18px; border-radius: 18px; border: 1px solid #D9E4E2; background: #FCFEFD; }
.mx-ctl label, .mx-ctl .f { display: flex; flex-direction: column; gap: 8px; font-size: 16px; color: #182C2A; }
.mx-ctl select, .mx-ctl input { height: 50px; border-radius: 10px; border: 1px solid #D9E4E2; background: #FFFFFF; color: #172B29; font: inherit; font-size: 17px; padding: 0 14px; }
.mx-ctl input { font-family: "JetBrains Mono", monospace; width: 140px; }
.mx-ctl input.v { width: 90px; }
.mx-seg { display: inline-flex; height: 50px; border-radius: 10px; border: 1px solid #D9E4E2; overflow: hidden; }
.mx-seg button { border: 0; background: #FFFFFF; color: #182C2A; font: inherit; font-size: 17px; padding: 0 20px; cursor: pointer; }
.mx-seg button.on { background: #0D9488; color: #FFFFFF; box-shadow: inset 0 0 0 1px #0D9488; }
.mx-send { height: 52px; display: inline-flex; align-items: center; gap: 10px; padding: 0 24px; border: 0; border-radius: 10px; background: #0D9488; color: #F6FBFB; font: inherit; font-size: 17px; font-weight: 700; cursor: pointer; box-shadow: 0 8px 24px rgba(13,148,136,.35); }
.mx-send:disabled { opacity: .45; cursor: not-allowed; box-shadow: none; }
.mx-card { border: 1px solid #E0E8E7; border-radius: 20px; background: linear-gradient(180deg, #F9FDFC, #FDFEFE); padding: 22px 26px; min-width: 0; box-shadow: inset 0 1px 0 rgba(13,148,136,.08); }
.mx-card h2 { margin: 0 0 14px; font-size: 24px; font-weight: 800; }
.mx-row1 { display: grid; grid-template-columns: minmax(0, 0.85fr) minmax(0, 1.15fr); gap: 22px; }
.mx-row2 { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 22px; align-items: start; }
.mx-pyr { display: flex; flex-direction: column; align-items: center; gap: 12px; padding-top: 4px; }
.mx-tier { display: flex; align-items: center; justify-content: center; gap: 16px; color: #FFFFFF; text-align: left; transition: filter .3s, opacity .3s; }
.mx-tier b { display: block; font-size: 19px; }
.mx-tier span { font-size: 16px; opacity: .92; }
.mx-tier.dim { opacity: .45; }
.mx-tier.lit { animation: mxpop .45s ease-out; }
@keyframes mxpop { 0% { transform: scale(.96); } 60% { transform: scale(1.03); } 100% { transform: scale(1); } }
.mx-flow { display: grid; grid-template-columns: minmax(0, 1fr) 34px minmax(0, 1fr) 34px minmax(0, 1fr); align-items: center; }
.mx-flow .arr { display: grid; place-items: center; color: #5F7B77; font-size: 22px; }
.mx-lv { border-radius: 12px; border: 2px solid var(--c); background: color-mix(in srgb, var(--c) 12%, #FCFEFD); text-align: center; overflow: hidden; transition: opacity .3s; }
.mx-lv .top { padding: 9px 6px 6px; display: flex; flex-direction: column; align-items: center; gap: 3px; }
.mx-lv .top b { font-size: 16px; }
.mx-lv .bot { display: flex; align-items: center; justify-content: center; gap: 10px; padding: 6px; background: color-mix(in srgb, var(--c) 10%, #FFFFFF); border-top: 1px solid color-mix(in srgb, var(--c) 25%, transparent); font-size: 15px; font-weight: 700; min-height: 34px; }
.mx-lv .ico { width: 22px; height: 22px; border-radius: 50%; display: grid; place-items: center; }
.mx-lv.hit { box-shadow: 0 0 24px color-mix(in srgb, var(--c) 45%, transparent); }
.mx-lv.skip { opacity: .4; }
.mx-banner { margin-top: 14px; display: flex; gap: 12px; align-items: flex-start; padding: 12px 16px; border-radius: 12px; border: 1px solid var(--c); background: color-mix(in srgb, var(--c) 9%, #FCFEFD); }
.mx-banner .ico { width: 34px; height: 34px; border-radius: 50%; display: grid; place-items: center; background: var(--c); color: #F6FBFB; flex: none; }
.mx-banner b { display: block; font-size: 16.5px; margin-bottom: 2px; }
.mx-banner span { font-size: 14.5px; line-height: 1.5; color: #3B5653; }
.mx-steps { display: flex; flex-direction: column; gap: 10px; position: relative; padding-left: 40px; }
.mx-steps::before { content: ""; position: absolute; left: 12px; top: 26px; bottom: 26px; width: 2px; background: #21835D; opacity: .6; }
.mx-step { position: relative; display: flex; align-items: center; gap: 16px; padding: 12px 16px; border-radius: 12px; animation: mxin .35s ease-out backwards; }
.mx-step::before { content: ""; position: absolute; left: -35px; width: 16px; height: 16px; border-radius: 50%; background: #218361; box-shadow: 0 0 8px rgba(5,150,105,.6); }
.mx-step.miss { background: rgba(179,19,28,.13); border: 1px solid rgba(179,19,28,.25); }
.mx-step.hit { background: rgba(5,150,105,.13); border: 1px solid rgba(5,150,105,.35); }
.mx-step.info { background: rgba(180,113,15,.10); border: 1px solid rgba(180,113,15,.3); }
.mx-step .n { width: 40px; height: 40px; border-radius: 50%; display: grid; place-items: center; font-weight: 800; font-size: 17px; color: #F6FBFB; flex: none; }
.mx-step b { display: block; font-size: 18px; }
.mx-step span { font-size: 16px; color: #182C2A; }
@keyframes mxin { from { opacity: 0; transform: translateX(-8px); } to { opacity: 1; transform: none; } }
.mx-stats { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 14px; }
.mx-stat { display: flex; gap: 16px; align-items: center; padding: 16px 18px; border-radius: 14px; border: 1px solid #E7EDED; background: #F9FCFC; }
.mx-stat span { font-size: 17px; color: #182C2A; display: block; }
.mx-stat b { font-size: 32px; font-weight: 800; }
.mx-tabs { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); margin-top: 18px; border-radius: 14px; border: 1px solid #E7EDED; background: #FCFEFD; overflow: hidden; }
.mx-tabs button { display: inline-flex; align-items: center; justify-content: center; gap: 10px; padding: 14px 8px; border: 0; background: none; color: #172B29; font: inherit; font-size: 17px; font-weight: 700; cursor: pointer; }
.mx-tabs button.on { background: #E8EFEE; box-shadow: inset 0 0 0 2px #0D9488; border-radius: 14px; }
.mx-pane { margin-top: 14px; max-height: 300px; overflow-y: auto; }
.mx-tbl { width: 100%; border-collapse: collapse; font-size: 15px; }
.mx-tbl th { text-align: left; color: #417974; font-weight: 600; padding: 8px; border-bottom: 1px solid #E7EDED; position: sticky; top: 0; background: #FCFEFD; }
.mx-tbl td { padding: 8px; border-bottom: 1px solid #F0F4F4; }
.mx-tbl .mono { font-family: "JetBrains Mono", monospace; }
.mx-set { display: grid; grid-template-columns: 60px repeat(var(--w), minmax(0, 1fr)); gap: 6px; align-items: center; margin-bottom: 6px; }
.mx-set .lbl { font: 700 13px "JetBrains Mono", monospace; color: #59A59D; }
.mx-slot { height: 34px; border-radius: 8px; display: grid; place-items: center; font: 700 13px "JetBrains Mono", monospace; border: 1px solid #E7EEED; background: #FDFEFE; color: #B4C6C4; }
.mx-slot.v { background: rgba(13,148,136,.12); border-color: #22877D; color: #0C9789; }
.mx-slot.d { background: rgba(180,113,15,.14); border-color: #886422; color: #975F0C; }
.mx-kv { display: grid; grid-template-columns: minmax(0, 1fr) auto; font-size: 16px; }
.mx-kv > * { padding: 9px 4px; border-bottom: 1px solid #F0F4F4; }
.mx-kv dd { margin: 0; font-weight: 700; font-family: "JetBrains Mono", monospace; }
.mx-empty { color: #417974; font-size: 16px; line-height: 1.55; padding: 8px 0; }
.mx-ghost { display: inline-flex; gap: 8px; align-items: center; padding: 8px 12px; border-radius: 10px; border: 1px solid #CCD9D8; background: #FAFDFD; color: #182C2A; font: inherit; font-size: 14.5px; font-weight: 600; cursor: pointer; }
@media (max-width: 1400px) { .mx-row1, .mx-row2 { grid-template-columns: 1fr; } }
@media (max-width: 760px) { .mx-flow { grid-template-columns: 1fr; } .mx-flow .arr { transform: rotate(90deg); height: 36px; } .mx-stats { grid-template-columns: 1fr; } }
`;

export default function Memory() {
  const { config, call } = useSim();
  const [ps, setPs] = useState<ProbeState | null>(null);
  const [last, setLast] = useState<ProbeResult | null>(null);
  const [core, setCore] = useState(0);
  const [op, setOp] = useState<"read" | "write">("read");
  const [addrS, setAddrS] = useState("0x1040");
  const [value, setValue] = useState(42);
  const [tab, setTab] = useState<"trace" | "contents" | "stats">("trace");
  const [cache, setCache] = useState<CacheSnap | null>(null);
  const [busy, setBusy] = useState(false);

  const cfg = ps?.config ?? config;
  const reset = async () => {
    if (!config) return;
    const s = await call(() => api.probeReset(config.protocol, config.num_cores));
    if (s) { setPs(s); setLast(null); }
  };
  useEffect(() => { if (config) reset(); }, [config?.num_cores, config?.protocol]); // eslint-disable-line react-hooks/exhaustive-deps
  const viewCore = last?.core ?? core;
  useEffect(() => { if (tab === "contents") api.probeCache(`L1-${viewCore}`, true).then(setCache).catch(() => {}); }, [tab, ps, viewCore]);
  if (!cfg || !ps) return <Empty><div className="spinner" />Preparing the memory sandbox…</Empty>;

  const addr = parseAddr(addrS);
  const addrOk = addr !== null && addr % 4 === 0;
  const send = async () => {
    if (!addrOk) return;
    setBusy(true);
    const r = await call(() => api.probeAccess(core, op, addr!, op === "write" ? value : undefined));
    if (r) { setLast(r); setPs(r.state); }
    setBusy(false);
  };

  const src = last ? sourceOf(last) : null;
  const m = ps.metrics;

  // Status of each level for the Access Result row
  type St = "hit" | "miss" | "skip" | "idle";
  const st = (lv: "L1" | "L2" | "MEM"): St => {
    if (!src) return "idle";
    if (lv === "L1") return src === "L1" ? "hit" : "miss";
    if (lv === "L2") return src === "L1" ? "skip" : src === "L2" || src === "PEER" ? "hit" : "miss";
    return src === "MEM" ? "hit" : "skip";
  };
  const badge = (s: St) => s === "hit" ? <><span className="ico" style={{ background: C.hit }}><Check size={17} color="#F6FBFB" strokeWidth={3} /></span>Hit</>
    : s === "miss" ? <><span className="ico" style={{ background: C.miss }}><X size={17} color="#FFFFFF" strokeWidth={3} /></span>Miss</>
    : s === "skip" ? <span style={{ color: "#417974", fontWeight: 600 }}>Not needed</span> : <span style={{ color: "#59A59D", fontWeight: 600 }}>—</span>;

  // Access Steps, built from the simulator's path for this access
  const steps: { kind: "hit" | "miss" | "info"; title: string; text: string }[] = [];
  if (last && src) {
    steps.push(src === "L1" ? { kind: "hit", title: `Check L1 (Core ${last.core})`, text: last.bus_ops.includes("BusUpgr") ? "Found, but other cores also had copies, so it asked them to drop theirs before writing" : "Found (hit)" } : { kind: "miss", title: `Check L1 (Core ${last.core})`, text: "Not found (miss)" });
    if (src === "PEER") steps.push({ kind: "hit", title: "Ask the other cores", text: "Another core's L1 had it and sent it over directly" });
    if (src === "L2" || src === "MEM") steps.push(src === "L2" ? { kind: "hit", title: "Check L2", text: "Found (hit) and copied into L1" } : { kind: "miss", title: "Check L2", text: "Not found (miss)" });
    if (src === "MEM") steps.push({ kind: "hit", title: "Access Main Memory", text: "Data found (hit) and loaded into L2 and L1" });
    for (const h of last.path.filter((x) => x.level === "SIDE")) {
      if (h.result === "eviction") steps.push({ kind: "info", title: "Make room", text: `L1 was full in that spot, so it evicted ${h.detail.match(/evicts (0x[0-9a-f]+)/i)?.[1] ?? "an older line"}` });
      else if (h.result === "writeback") steps.push({ kind: "info", title: "Write back", text: "A changed (dirty) line was copied back down before being replaced" });
      else if (h.result === "invalidation") steps.push({ kind: "info", title: "Invalidate other copies", text: h.detail.replace(/^L1-(\d+)/, "Core $1's L1") });
    }
  }
  const stepColor = { hit: C.hit, miss: C.miss, info: "#D97706" };

  const tiers: { lv: "L1" | "L2" | "MEM"; w: string; h: number; clip: string; grad: string; glow: string; icon: ReactNode; t: string; s: string }[] = [
    { lv: "L1", w: "46%", h: 132, clip: "polygon(50% 0, 100% 100%, 0 100%)", grad: "#2DD4BF, #14B8A6", glow: C.L1, icon: <Cpu size={34} />, t: "L1 Cache", s: `${kb(cfg.l1.size_bytes)} • ${cfg.l1.latency} cycle${cfg.l1.latency === 1 ? "" : "s"}` },
    { lv: "L2", w: "74%", h: 100, clip: "polygon(12% 0, 88% 0, 100% 100%, 0 100%)", grad: "#0F766E, #115E59", glow: C.L2, icon: <Layers size={40} />, t: "L2 Cache (Shared)", s: `${kb(cfg.l2.size_bytes)} • ${cfg.l2.latency} cycles` },
    { lv: "MEM", w: "100%", h: 100, clip: "polygon(9% 0, 91% 0, 100% 100%, 0 100%)", grad: "#134E4A, #0F3B38", glow: C.MEM, icon: <MemoryStick size={44} />, t: "Main Memory", s: `${cfg.memory_latency} cycles` },
  ];
  const tierLit = (lv: "L1" | "L2" | "MEM") => !!src && (lv === "L1" ? src === "L1" : lv === "L2" ? src === "L2" || src === "PEER" : src === "MEM");

  return (
    <div className="mx">
      <style>{CSS}</style>
      <div className="mx-head">
        <div className="mx-title">
          <Layers size={56} />
          <div><h1>Memory Hierarchy Explorer</h1></div>
        </div>
        <div className="mx-ctl">
          <label>Core<select value={core} onChange={(e) => setCore(Number(e.target.value))}>{Array.from({ length: cfg.num_cores }, (_, i) => <option key={i} value={i}>Core {i}</option>)}</select></label>
          <div className="f">Operation
            <div className="mx-seg" role="group" aria-label="Operation">
              <button type="button" className={op === "read" ? "on" : ""} aria-pressed={op === "read"} onClick={() => setOp("read")}>Read</button>
              <button type="button" className={op === "write" ? "on" : ""} aria-pressed={op === "write"} onClick={() => setOp("write")}>Write</button>
            </div>
          </div>
          <label>Address<input value={addrS} onChange={(e) => setAddrS(e.target.value)} aria-invalid={!addrOk} style={addrOk ? undefined : { borderColor: C.miss }} /></label>
          {op === "write" && <label>Value<input className="v" type="number" value={value} onChange={(e) => setValue(Number(e.target.value))} /></label>}
          <button type="button" className="mx-send" disabled={!addrOk || busy} onClick={send}><Play size={20} fill="currentColor" />Send Access</button>
        </div>
      </div>
      {!addrOk && <div style={{ color: "#970C1B", marginTop: -10 }}>Enter a hex address that is a multiple of 4, for example 0x1040.</div>}

      <div className="mx-row1">
        <section className="mx-card" aria-label="Memory hierarchy">
          <h2>Memory Hierarchy</h2>
          <div className="mx-pyr">
            {tiers.map((t) => (
              <div key={t.lv + (last?.step ?? 0)} className={`mx-tier ${tierLit(t.lv) ? "lit" : src ? "dim" : ""}`}
                style={{ width: t.w, height: t.h, clipPath: t.clip, background: `linear-gradient(180deg, ${t.grad})`, paddingTop: t.lv === "L1" ? 30 : 0,
                  filter: `drop-shadow(0 0 ${tierLit(t.lv) ? 22 : 8}px ${t.glow})` }}>
                <span style={{ opacity: .95 }}>{t.icon}</span>
                <div><b>{t.t}</b><span>{t.s}</span></div>
              </div>
            ))}
          </div>
        </section>

        <section className="mx-card" aria-label="Access result">
          <h2>Access Result</h2>
          <div className="mx-flow">
            {([["L1", "L1", C.L1, <Cpu key="a" size={20} />], ["L2", src === "PEER" ? "Other core" : "L2", C.L2, <Layers key="b" size={20} />], ["MEM", "Memory", C.MEM, <MemoryStick key="c" size={20} />]] as const).map(([lv, name, c, icon], i) => (
              <div key={lv} style={{ display: "contents" }}>
                {i > 0 && <div className="arr">→</div>}
                <div className={`mx-lv ${st(lv)}`} style={{ ["--c" as string]: st(lv) === "hit" ? C.hit : c }}>
                  <div className="top"><span style={{ color: c }}>{icon}</span><b>{name}</b></div>
                  <div className="bot">{badge(st(lv))}</div>
                </div>
              </div>
            ))}
          </div>
          {last && src ? (
            <div className="mx-banner" style={{ ["--c" as string]: src === "MEM" ? C.hit : src === "L1" ? C.L1 : C.L2 }}>
              <span className="ico"><Check size={20} strokeWidth={3} /></span>
              <div>
                <b>Result: {last.op === "write" ? "Written in" : "Data from"} {SRC_NAME[src]} · {last.latency} cycle{last.latency === 1 ? "" : "s"}</b>
                <span>{src === "L1" ? `Core ${last.core} already had this data in its own L1 cache, so it was ready almost immediately.`
                  : src === "PEER" ? `Core ${last.core}'s L1 missed, but another core's L1 had the data and passed it over directly.`
                  : src === "L2" ? `The data was not in L1, but the shared L2 had it. It was copied into Core ${last.core}'s L1 for next time.`
                  : `The data was not in L1 or L2, so it was fetched from main memory and loaded into the caches.`}
                  {last.op === "read" ? ` Value read: ${last.result}.` : ` The cache now holds the new value ${last.value}; memory is updated later.`}</span>
              </div>
            </div>
          ) : (
            <div className="mx-banner" style={{ ["--c" as string]: "#0D9488" }}>
              <span className="ico"><Play size={17} fill="currentColor" /></span>
              <div><b>Send your first access</b><span>Press <b style={{ display: "inline", fontSize: "inherit" }}>Send Access</b> to read {hex(addr ?? 0x1040)}. Then send it again, and compare where the data comes from.</span></div>
            </div>
          )}
        </section>
      </div>

      <div className="mx-row2">
        <section className="mx-card" aria-label="Access steps">
          <h2>Access Steps</h2>
          {steps.length ? (
            <div className="mx-steps" key={last?.step}>
              {steps.map((s, i) => (
                <div key={i} className={`mx-step ${s.kind}`} style={{ animationDelay: `${i * 0.15}s` }}>
                  <span className="n" style={{ background: stepColor[s.kind] }}>{i + 1}</span>
                  <div><b>{s.title}</b><span>{s.text}</span></div>
                </div>
              ))}
            </div>
          ) : <div className="mx-empty">The steps of your access appear here: which levels were checked, where the data was found, and anything that had to make room.</div>}
        </section>

        <section className="mx-card" aria-label="Quick stats">
          <h2 style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>Quick Stats
            <button type="button" className="mx-ghost" onClick={reset} disabled={busy}><RotateCcw size={15} />Empty caches</button></h2>
          <div className="mx-stats">
            <div className="mx-stat"><Users size={40} color={C.L1} /><div><span>Accesses</span><b>{ps.history.length}</b></div></div>
            <div className="mx-stat"><Crosshair size={40} color={C.hit} /><div><span>Hits</span><b>{m.l1_hits}</b></div></div>
            <div className="mx-stat"><X size={40} color={C.miss} /><div><span>Misses</span><b>{m.l1_misses}</b></div></div>
          </div>
          <div className="mx-tabs" role="tablist">
            {([["trace", "Access Trace", <List key="t" size={22} />], ["contents", "Cache Contents", <LayoutGrid key="c" size={22} />], ["stats", "Statistics", <BarChart3 key="s" size={22} />]] as const).map(([id, label, icon]) => (
              <button key={id} type="button" role="tab" aria-selected={tab === id} className={tab === id ? "on" : ""} onClick={() => setTab(id)}>{icon}{label}</button>
            ))}
          </div>
          <div className="mx-pane">
            {tab === "trace" && (ps.history.length === 0 ? <div className="mx-empty">No accesses yet.</div> : (
              <table className="mx-tbl"><thead><tr><th>#</th><th>Core</th><th>Op</th><th>Address</th><th>Found in</th><th>Cycles</th></tr></thead>
                <tbody>{ps.history.slice().reverse().map((h) => { const s = sourceOf(h); return (
                  <tr key={h.step}><td>{h.step}</td><td className="mono">C{h.core}</td><td>{h.op === "read" ? "Read" : "Write"}</td><td className="mono">{hex(h.address)}</td>
                    <td style={{ color: s === "L1" ? C.hit : s === "MEM" ? "#D97706" : C.L2, fontWeight: 700 }}>{s === "PEER" ? "Other L1" : s === "MEM" ? "Memory" : s}</td><td className="mono">{h.latency}</td></tr>); })}</tbody></table>
            ))}
            {tab === "contents" && (!cache ? <div className="mx-empty">Loading…</div> : (
              <>
                <div className="mx-empty" style={{ paddingTop: 0 }}>Core {viewCore}'s L1: {cache.num_sets} sets × {cache.ways} ways. Amber lines were written and are newer than memory.</div>
                {Array.from({ length: cache.num_sets }, (_, s) => (
                  <div key={s} className="mx-set" style={{ ["--w" as string]: cache.ways }}>
                    <span className="lbl">set {s}</span>
                    {cache.lines.filter((l) => l.set === s).sort((a, b) => a.way - b.way).map((l) => { const d = l.dirty || l.state === "M"; return (
                      <div key={l.way} className={`mx-slot ${l.valid ? (d ? "d" : "v") : ""}`} title={l.valid ? `state ${l.state}` : "empty"}>{l.valid ? hex(l.base) : "empty"}</div>); })}
                  </div>
                ))}
              </>
            ))}
            {tab === "stats" && (
              <dl className="mx-kv" style={{ margin: 0 }}>
                <dt>L1 hit rate</dt><dd>{m.l1_hits + m.l1_misses ? `${fmt(m.l1_hit_rate, 0)}%` : "—"}</dd>
                <dt>L2 hit rate</dt><dd>{m.l2_hits + m.l2_misses ? `${fmt(m.l2_hit_rate, 0)}%` : "—"}</dd>
                <dt>Reads from main memory</dt><dd>{m.main_memory_reads}</dd>
                <dt>Write-backs</dt><dd>{m.writebacks}</dd>
                <dt>Cache-to-cache transfers</dt><dd>{m.c2c_transfers}</dd>
                <dt>Average cycles per access</dt><dd>{ps.history.length ? fmt(ps.history.reduce((a, h) => a + h.latency, 0) / ps.history.length, 1) : "—"}</dd>
              </dl>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
