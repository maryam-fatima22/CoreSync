import { AlertTriangle, CheckCircle2, Cpu, Database, Info, Lock, Play, ShieldCheck } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api, fmt } from "../api";
import { Empty } from "../components/ui";
import { useSim } from "../store";

type Exp = "race" | "mutex" | "atomic" | "false_sharing";
// Few increments so every lost update can be followed; false sharing is a slowdown, so it needs more work to show up clearly
const ITER = 5, FS_ITER = 20, CORES = 2;
const EXPS: Record<Exp, { name: string; sub: string; code: string; codeDetail: string; why: { bad: string; good: string } }> = {
  race: { name: "Race Condition", sub: "See how concurrent access to shared data can cause a race condition.", code: "x = x + 1", codeDetail: "read x, add 1, write x",
    why: { bad: "Both cores updated x at the same time. Each read the same old value, added 1, and wrote it back, so one update overwrote the other (a race condition).", good: "This time the cores happened not to overlap, so nothing was lost. Run it again: the result can change." } },
  mutex: { name: "Mutex Lock", sub: "A lock lets only one core change the shared data at a time.", code: "lock; x = x + 1; unlock", codeDetail: "only one core inside at a time",
    why: { good: "Only one core can hold the lock, so the read-add-write steps never overlap and every update survives. The price is time: the other core has to wait its turn.", bad: "Some updates were lost even with the lock." } },
  atomic: { name: "Atomic Operations", sub: "One indivisible hardware instruction does the whole read-add-write.", code: "atomic_add(x, 1)", codeDetail: "read + add + write in one step",
    why: { good: "The hardware does the read, add and write as one step that cannot be interrupted, so no update is lost, and there is no lock to wait for.", bad: "Some updates were lost." } },
  false_sharing: { name: "False Sharing", sub: "Two cores update different variables that happen to sit in the same cache line.", code: "my_counter = my_counter + 1", codeDetail: "each core has its own counter",
    why: { bad: "The two counters are different variables, but they live in the same cache line. Every write by one core takes the line away from the other, so they keep fighting over it.", good: "With each counter in its own cache line, the cores never get in each other's way." } },
};
const FIXES: { v: Exp; label: string }[] = [{ v: "mutex", label: "Mutex Lock" }, { v: "atomic", label: "Atomic Operation" }];

const CSS = `
.sy { display: flex; flex-direction: column; gap: 24px; min-width: 0; }
.sy-head { display: flex; justify-content: space-between; align-items: center; gap: 18px; flex-wrap: wrap; }
.sy-title { display: flex; gap: 18px; align-items: center; }
.sy-title .ic { width: 64px; height: 64px; border-radius: 16px; display: grid; place-items: center; background: #F5FBFA; border: 1px solid #D9E4E2; color: #0D9488; flex: none; }
.sy-title h1 { margin: 0; font-size: 36px; font-weight: 800; letter-spacing: -.02em; line-height: 1.15; }
.sy-title p { margin: 4px 0 0; font-size: 17px; color: #254642; }
.sy-ctl { display: flex; gap: 16px; align-items: flex-end; flex-wrap: wrap; }
.sy-ctl label { display: flex; flex-direction: column; gap: 6px; font-size: 16px; color: #254642; padding-left: 18px; border-left: 1px solid #D9E4E2; }
.sy-sel { height: 52px; min-width: 240px; border-radius: 12px; border: 1px solid #0D9488; background: #FCFEFD; color: #172B29; font: inherit; font-size: 17px; padding: 0 14px; }
.sy-run { height: 58px; display: inline-flex; align-items: center; gap: 12px; padding: 0 28px; border: 0; border-radius: 14px; background: #0D9488; color: #F6FBFB; font: inherit; font-size: 19px; font-weight: 800; cursor: pointer; box-shadow: 0 8px 26px rgba(13,148,136,.35); }
.sy-run:disabled { opacity: .5; cursor: wait; }
.sy-grid { display: grid; grid-template-columns: minmax(0, 1fr) 380px; gap: 22px; align-items: stretch; }
.sy-card { border: 1px solid #E0E8E7; border-radius: 20px; background: linear-gradient(180deg, #F9FDFC, #FDFEFE); padding: 24px; min-width: 0; }
.sy-stage { display: flex; flex-direction: column; align-items: center; justify-content: center; padding: 40px 24px; min-height: 520px; }
.sy-inner { width: 100%; max-width: 640px; }
.sy-cores { display: grid; grid-template-columns: 1fr 1fr; gap: 60px; }
.sy-core { border-radius: 20px; border: 2px solid var(--c); background: color-mix(in srgb, var(--c) 8%, #FCFEFD); box-shadow: 0 0 26px color-mix(in srgb, var(--c) 30%, transparent); padding: 20px; text-align: center; display: flex; flex-direction: column; align-items: center; gap: 12px; }
.sy-core .nm { display: flex; gap: 12px; align-items: center; font-size: 24px; font-weight: 800; }
.sy-core .nm svg { color: var(--c); }
.sy-code { padding: 10px 18px; border-radius: 12px; border: 1px solid #CCD9D8; background: #F5FBFA; font: 700 19px "JetBrains Mono", monospace; }
.sy-core .cnt { font-size: 17px; color: #182C2A; }
.sy-core .det { font-size: 14px; color: #417974; margin-top: -6px; }
.sy-wire { width: 100%; height: 96px; display: block; }
.sy-var { margin: 0 auto; width: 74%; border-radius: 20px; border: 2px solid #6D28D9; background: rgba(53,12,151,.10); box-shadow: 0 0 26px rgba(53,12,151,.3); padding: 20px; text-align: center; display: flex; flex-direction: column; align-items: center; gap: 10px; }
.sy-var .nm { display: flex; gap: 12px; align-items: center; font-size: 22px; font-weight: 800; }
.sy-var .nm svg { color: #6D28D9; }
.sy-x { font-size: 52px; font-weight: 800; line-height: 1.1; }
.sy-pill { display: inline-flex; gap: 10px; align-items: center; padding: 10px 18px; border-radius: 12px; font-size: 18px; font-weight: 700; }
.sy-pill.bad { background: rgba(179,19,28,.18); border: 1px solid rgba(179,19,28,.5); color: #970C1A; }
.sy-pill.ok { background: rgba(5,150,105,.16); border: 1px solid rgba(5,150,105,.5); color: #1EA972; }
.sy-pill.wait { background: rgba(255,255,255,.05); border: 1px solid #CCD9D8; color: #254642; }
.sy-cl { display: flex; gap: 4px; align-self: stretch; }
.sy-cl > div { flex: 1 1 0; min-width: 0; height: 44px; border-radius: 6px; background: #FEFFFF; border: 1px dashed #B0C4C2; display: grid; place-items: center; font: 700 14px "JetBrains Mono", monospace; color: #71B3AC; }
.sy-res { display: flex; flex-direction: column; gap: 18px; }
.sy-res h2 { margin: 0; font-size: 26px; font-weight: 800; }
.sy-ev { display: grid; grid-template-columns: 1fr 1px 1fr; border-radius: 16px; border: 1px solid #E7EDED; background: #F9FCFC; padding: 18px 8px; text-align: center; }
.sy-ev .sep { background: #D9E4E2; }
.sy-ev span { font-size: 17px; color: #182C2A; }
.sy-ev b { display: block; font-size: 44px; font-weight: 800; margin-top: 4px; }
.sy-why { display: flex; gap: 14px; padding: 18px; border-radius: 16px; border: 1px solid #886422; background: rgba(180,113,15,.06); }
.sy-why .i { width: 34px; height: 34px; border-radius: 50%; background: #D97706; color: #F6FBFB; display: grid; place-items: center; flex: none; }
.sy-why b { display: block; font-size: 20px; margin-bottom: 6px; }
.sy-why span { font-size: 16.5px; line-height: 1.55; color: #182C2A; }
.sy-fix { display: flex; gap: 12px; align-items: center; flex-wrap: wrap; padding: 16px 18px; border-radius: 16px; border: 1px solid #E7EDED; background: #F9FCFC; font-size: 18px; font-weight: 700; }
.sy-fix svg { color: #0D9488; }
.sy-fix select { flex: 1; min-width: 150px; height: 48px; border-radius: 10px; border: 1px solid #CCD9D8; background: #FFFFFF; color: #172B29; font: inherit; font-size: 16px; padding: 0 12px; }
.sy-cmp { display: flex; flex-direction: column; gap: 8px; font-size: 15px; color: #254642; }
.sy-cmp .r { display: grid; grid-template-columns: 110px minmax(0, 1fr) 90px; gap: 10px; align-items: center; }
.sy-cmp .bar { height: 10px; border-radius: 5px; background: #F3FAF9; overflow: hidden; }
.sy-cmp .bar i { display: block; height: 100%; border-radius: 5px; }
.sy-cmp .r b { font-family: "JetBrains Mono", monospace; text-align: right; color: #172B29; }
.sy-hint { font-size: 16px; color: #417974; line-height: 1.55; }
@media (max-width: 1300px) { .sy-grid { grid-template-columns: 1fr; } }
@media (max-width: 700px) { .sy-cores { grid-template-columns: 1fr; gap: 16px; } .sy-wire { display: none; } .sy-var { width: 100%; margin-top: 16px; } }
`;

export default function SyncLab() {
  const { config, call } = useSim();
  const [exp, setExp] = useState<Exp>("race");
  const [res, setRes] = useState<Record<string, any> | null>(null);
  const [runs, setRuns] = useState<Partial<Record<Exp, number>>>({}); // cycles of each experiment run so far, for the comparison
  const [busy, setBusy] = useState(false);
  const [shown, setShown] = useState(0);
  const raf = useRef<number | undefined>(undefined);

  const run = async (e: Exp = exp) => {
    setBusy(true); setRes(null); setShown(0);
    const r = await call(() => api.syncLab({ experiment: e, iterations: e === "false_sharing" ? FS_ITER : ITER, num_cores: CORES, compute_cycles: 1, protocol: config?.protocol ?? "MESI", config }));
    if (r) {
      setRes(r);
      if (e !== "false_sharing") setRuns((x) => ({ ...x, [e]: r.metrics.total_cycles }));
      // count x up to its final value so the result lands visibly
      const target = e === "false_sharing" ? FS_ITER : r.final_value;
      const start = performance.now();
      const tick = (now: number) => { const p = Math.min(1, (now - start) / 1200); setShown(Math.round(target * p)); if (p < 1) raf.current = requestAnimationFrame(tick); };
      cancelAnimationFrame(raf.current!); raf.current = requestAnimationFrame(tick);
    }
    setBusy(false);
  };
  useEffect(() => () => cancelAnimationFrame(raf.current!), []);
  const choose = (e: Exp, go = false) => { setExp(e); setRes(null); setShown(0); if (go) run(e); };
  if (!config) return <Empty><div className="spinner" />Connecting…</Empty>;

  const info = EXPS[exp];
  const fs = exp === "false_sharing";
  const expected = ITER * CORES;
  const ok = res ? (fs ? true : res.correct) : null;
  const lost = res && !fs ? res.lost_updates : 0;
  const fsSlow = fs && res ? res.slowdown as number : null;
  const fsU = fs && res ? res.variants.unpadded.metrics : null, fsP = fs && res ? res.variants.padded.metrics : null;
  const coreColor = ["#0D9488", "#DC2626"];
  const ran = Object.keys(runs).length;

  return (
    <div className="sy">
      <style>{CSS}</style>
      <div className="sy-head">
        <div className="sy-title">
          <div className="ic"><Lock size={34} /></div>
          <div><h1>Synchronization Laboratory</h1><p>{info.sub}</p></div>
        </div>
        <div className="sy-ctl">
          <label>Experiment
            <select className="sy-sel" value={exp} onChange={(e) => choose(e.target.value as Exp)}>
              {(Object.keys(EXPS) as Exp[]).map((k) => <option key={k} value={k}>{EXPS[k].name}</option>)}
            </select>
          </label>
          <button type="button" className="sy-run" onClick={() => run()} disabled={busy}><Play size={22} fill="currentColor" />{busy ? "Running…" : "Run Experiment"}</button>
        </div>
      </div>

      <div className="sy-grid">
        <section className="sy-card sy-stage" aria-label="Experiment">
          <div className="sy-inner">
            <div className="sy-cores">
              {[0, 1].map((c) => (
                <div key={c} className="sy-core" style={{ ["--c" as string]: coreColor[c] }}>
                  <div className="nm"><Cpu size={32} />Core {c}</div>
                  <div className="sy-code">{fs ? `counter[${c}] += 1` : info.code}</div>
                  <div className="cnt">{fs ? FS_ITER : ITER} increments</div>
                  <div className="det">{info.codeDetail}</div>
                </div>
              ))}
            </div>
            <svg className="sy-wire" viewBox="0 0 640 96" preserveAspectRatio="none" aria-hidden="true">
              <path d="M145 0 C145 60, 320 30, 320 88" fill="none" stroke="#6D28D9" strokeWidth="3" vectorEffect="non-scaling-stroke" />
              <path d="M495 0 C495 60, 320 30, 320 88" fill="none" stroke="#6D28D9" strokeWidth="3" vectorEffect="non-scaling-stroke" />
              <path d="M310 78 L320 92 L330 78" fill="none" stroke="#6D28D9" strokeWidth="3" vectorEffect="non-scaling-stroke" />
            </svg>
            {!fs ? (
              <div className="sy-var">
                <div className="nm"><Database size={30} />Shared Variable</div>
                <div className="sy-x" style={{ color: res ? (ok ? "#25935D" : "#DC2626") : "#172B29" }}>x = {res ? shown : busy ? "…" : 0}</div>
                {res ? (ok ? <span className="sy-pill ok"><CheckCircle2 size={22} />All {expected} updates kept</span>
                  : <span className="sy-pill bad"><AlertTriangle size={22} />{lost} updates lost</span>)
                  : <span className="sy-pill wait">Expected {expected} after {CORES} × {ITER} increments</span>}
              </div>
            ) : (
              <div className="sy-var">
                <div className="nm"><Database size={30} />One cache line (32 bytes)</div>
                <div className="sy-cl" aria-label="Cache line with both counters">
                  {Array.from({ length: 8 }, (_, k) => (
                    <div key={k} style={k < 2 ? { flex: "2 1 0", background: k === 0 ? "rgba(13,148,136,.25)" : "rgba(179,19,28,.25)", color: "#172B29", border: `1px solid ${coreColor[k]}` } : undefined}>
                      {k < 2 ? `c${k}=${res ? shown : 0}` : "·"}
                    </div>
                  ))}
                </div>
                {res && fsSlow != null ? <span className="sy-pill bad"><AlertTriangle size={22} />{fmt(fsSlow, 1)}× slower than padded</span>
                  : <span className="sy-pill wait">Both counters share one line</span>}
              </div>
            )}
          </div>
        </section>

        <section className="sy-card sy-res" aria-label="Result">
          <h2>Result</h2>
          {!res ? (
            <div className="sy-hint">{busy ? "Running on the simulator…" : <>Press <b>Run Experiment</b>. Before you do, guess: will x end up at {expected}?</>}</div>
          ) : fs ? (
            <>
              <div className="sy-ev">
                <div><span>Same line</span><b style={{ color: "#DC2626" }}>{fmt(fsU.total_cycles)}</b><span>cycles</span></div><div className="sep" />
                <div><span>Padded</span><b style={{ color: "#25935D" }}>{fmt(fsP.total_cycles)}</b><span>cycles</span></div>
              </div>
              <div className="sy-why"><span className="i"><Info size={20} /></span><div><b>Why?</b><span>{info.why.bad} Same line: {fsU.invalidations} invalidations; padded: {fsP.invalidations}. Both versions get the right counts.</span></div></div>
            </>
          ) : (
            <>
              <div className="sy-ev">
                <div><span>Expected</span><b>{res.expected_value}</b></div><div className="sep" />
                <div><span>Observed</span><b style={{ color: ok ? "#25935D" : "#DC2626" }}>{res.final_value}</b></div>
              </div>
              <div className="sy-why"><span className="i"><Info size={20} /></span><div><b>Why?</b><span>{ok ? info.why.good : info.why.bad}</span></div></div>
              {exp === "race" && (
                <div className="sy-fix">
                  <ShieldCheck size={26} />Try a Fix
                  <select defaultValue="" onChange={(e) => e.target.value && choose(e.target.value as Exp, true)} aria-label="Try a fix">
                    <option value="" disabled>Choose…</option>
                    {FIXES.map((f) => <option key={f.v} value={f.v}>{f.label}</option>)}
                  </select>
                </div>
              )}
              {ran >= 2 && (
                <div className="sy-cmp" aria-label="Time taken">
                  <b style={{ color: "#172B29", fontSize: 16 }}>Time taken so far</b>
                  {(["race", "mutex", "atomic"] as const).filter((k) => runs[k]).map((k) => {
                    const max = Math.max(...Object.values(runs) as number[]);
                    return <div key={k} className="r"><span>{EXPS[k].name.split(" ")[0]}</span><div className="bar"><i style={{ width: `${(runs[k]! / max) * 100}%`, background: k === "race" ? "#DC2626" : k === "mutex" ? "#6D28D9" : "#D97706" }} /></div><b>{fmt(runs[k])} cyc</b></div>;
                  })}
                  {runs.mutex && runs.atomic && <span>Both fixes are correct. The lock is slower because the cores wait for each other.</span>}
                </div>
              )}
              {exp !== "race" && ran < 2 && <div className="sy-hint">Switch back to <b>Race Condition</b> to compare how long each version takes.</div>}
            </>
          )}
        </section>
      </div>
    </div>
  );
}
