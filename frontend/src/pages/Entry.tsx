import { useState } from "react";
import { BarChart3, BookOpen, Cpu, Layers, Play, Settings } from "lucide-react";
import type { Go } from "../App";
import { useSim } from "../store";

const CARDS = [
  { icon: <Settings size={34} />, label: "Design", to: "designer", color: "#0D9488", bg: "rgba(13,148,136,0.06)" },
  { icon: <Play size={34} />, label: "Simulate", to: "live", color: "#6D28D9", bg: "rgba(65,15,180,0.07)" },
  { icon: <Layers size={34} />, label: "Coherence", to: "coherence", color: "#24A259", bg: "rgba(5,150,105,0.06)" },
  { icon: <BarChart3 size={34} />, label: "Performance", to: "performance", color: "#B4570F", bg: "rgba(180,87,15,0.06)" },
];

const CSS = `
.wl { min-height: 100vh; display: flex; flex-direction: column; color: #172B29;
  background: radial-gradient(800px 600px at 0% 100%, rgba(65,15,180,0.16), transparent 60%),
              radial-gradient(800px 600px at 100% 100%, rgba(13,148,136,0.10), transparent 60%),
              linear-gradient(180deg, #F5FBFA 0%, #FCFEFD 100%); }
.wl-top { display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap;
  padding: 18px clamp(20px, 5vw, 80px); border-bottom: 1px solid #DFE8E7; }
.wl-brand { display: flex; align-items: center; gap: 18px; }
.wl-logo { display: flex; align-items: center; gap: 12px; font-size: 32px; font-weight: 800; letter-spacing: -0.02em; }
.wl-logo svg { color: #0D9488; filter: drop-shadow(0 0 8px rgba(13,148,136,0.5)); }
.wl-sep { width: 1px; height: 34px; background: #CCD9D8; }
.wl-tag { font-size: 20px; color: #182C2A; }
.wl-nav { display: flex; gap: 8px; }
.wl-nav button { background: none; border: 0; color: #172B29; font: inherit; font-size: 20px; padding: 10px 22px; border-radius: 10px; cursor: pointer; }
.wl-nav button:hover { background: rgba(13,148,136,0.08); }
.wl-nav button.on { background: #0D9488; color: #FFFFFF; }
.wl-main { flex: 1; display: flex; flex-wrap: wrap; align-items: center; gap: 48px;
  padding: clamp(32px, 6vh, 90px) clamp(20px, 6vw, 110px) 24px; }
.wl-hero { flex: 1 1 480px; min-width: 0; }
.wl-hero h1 { font-size: clamp(44px, 4.8vw, 72px); line-height: 1.1; font-weight: 800; letter-spacing: -0.02em; margin: 0; }
.wl-hero h1 span { color: #0D9488; }
.wl-line { width: 124px; height: 6px; border-radius: 3px; background: #0D9488; margin: 36px 0 54px; box-shadow: 0 0 12px rgba(13,148,136,0.5); }
.wl-btns { display: flex; flex-wrap: wrap; gap: 32px; }
.wl-btn { display: inline-flex; align-items: center; gap: 16px; min-height: 80px; padding: 0 48px; border-radius: 14px;
  font: inherit; font-size: 24px; font-weight: 600; cursor: pointer; transition: transform .15s, box-shadow .15s; }
.wl-btn:hover { transform: translateY(-2px); }
.wl-btn.primary { background: #0D9488; color: #F6FBFB; border: 0; box-shadow: 0 10px 30px rgba(13,148,136,0.3); }
.wl-btn.outline { background: transparent; color: #172B29; border: 2px solid #498882; }
.wl-diagram { flex: 1 1 520px; max-width: 660px; border: 2px solid #DEE7E6; border-radius: 22px; background: rgba(250,253,253,0.6);
  padding: 50px 40px; display: flex; flex-direction: column; align-items: center; }
.wl-cores { display: grid; gap: 28px; width: 100%; }
.wl-core { background: #134E4A; color: #FFFFFF; border: 2px solid #0D9488; border-radius: 12px; padding: 18px 8px; text-align: center;
  font-size: 22px; font-weight: 600; box-shadow: 0 0 14px rgba(39,94,157,0.25); }
.wl-wires { width: 100%; height: 76px; }
.wl-bus { width: 82%; background: #CCFBF1; border: 2px solid #0D9488; border-radius: 12px; padding: 16px; text-align: center;
  font-size: 22px; font-weight: 600; box-shadow: 0 0 16px rgba(33,23,141,0.3); }
.wl-vline { width: 2px; height: 48px; background: #182C2A; }
.wl-mem { width: 66%; background: #ECFDF5; border: 2px solid #059669; border-radius: 12px; padding: 16px; text-align: center;
  font-size: 22px; font-weight: 600; box-shadow: 0 0 16px rgba(40,161,74,0.3); }
.wl-cards { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 36px; max-width: 1300px; width: 100%;
  margin: 0 auto; padding: 40px clamp(20px, 6vw, 110px) 64px; box-sizing: border-box; }
.wl-card { display: flex; flex-direction: column; align-items: center; gap: 16px; padding: 26px 12px; border-radius: 14px;
  border: 2px solid #DEE7E6; color: #172B29; font: inherit; font-size: 26px; font-weight: 600; cursor: pointer;
  transition: transform .15s, border-color .15s; }
.wl-card:hover { transform: translateY(-3px); border-color: var(--c); }
.wl-card svg { color: var(--c); }
.wl-about { margin: 0 clamp(20px, 6vw, 110px); padding: 20px 24px; border: 1px solid #DFE8E7; border-radius: 14px;
  background: #F0F4F4; font-size: 17px; line-height: 1.6; color: #182C2A; }
.wl-resume { margin-top: 28px; display: flex; gap: 12px; align-items: center; background: #F0F4F4; border: 1px solid #DFE8E7;
  border-radius: 12px; padding: 14px 18px; color: inherit; font: inherit; font-size: 16px; cursor: pointer; text-align: left; }
@media (max-width: 1100px) { .wl-cards { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@media (max-width: 700px) { .wl-btn { padding: 0 28px; font-size: 20px; min-height: 64px; } .wl-tag, .wl-sep { display: none; } }
`;

export default function Entry({ go }: { go: Go }) {
  const { state, config } = useSim();
  const [about, setAbout] = useState(false);
  // Diagram shows the processor that is actually configured (falls back to 4 before the backend answers)
  const n = Math.max(1, Math.min(8, config?.num_cores ?? 4));
  const cores = Array.from({ length: n }, (_, i) => i);
  const perRow = Math.min(n, 4);
  const resumable = state && state.status !== "ready";

  return (
    <div className="wl">
      <style>{CSS}</style>

      <header className="wl-top">
        <div className="wl-brand">
          <div className="wl-logo"><Cpu size={46} strokeWidth={1.8} /><span style={{ color: "#172B29" }}>Core<span style={{ color: "#0D9488" }}>Sync</span></span></div>
          <div className="wl-sep" />
          <div className="wl-tag">Multicore Architecture Lab</div>
        </div>
        <nav className="wl-nav">
          <button type="button" className={about ? "" : "on"} onClick={() => setAbout(false)}>Home</button>
          <button type="button" onClick={() => go("overview")}>Modules</button>
          <button type="button" className={about ? "on" : ""} onClick={() => setAbout(true)}>About</button>
        </nav>
      </header>

      {about && (
        <div className="wl-about" style={{ marginTop: 24 }}>
          <b>CoreSync</b> is a CS-339 Computer Architecture lab. A Python discrete-event engine simulates in-order cores with private L1
          caches, a shared L2, main memory and a snooping bus running MSI or MESI coherence. Everything you see in the app comes from that
          engine in real time.
        </div>
      )}

      <main className="wl-main">
        <section className="wl-hero">
          <h1>Multicore <span>Processor</span><br />Simulator</h1>
          <div className="wl-line" />
          <div className="wl-btns">
            <button type="button" className="wl-btn primary" onClick={() => go("live")}><Play size={26} fill="currentColor" />Start Simulation</button>
            <button type="button" className="wl-btn outline" onClick={() => go("overview")}><BookOpen size={28} />Explore Modules</button>
          </div>
          {resumable && (
            <button type="button" className="wl-resume" onClick={() => go("live")}>
              <span style={{ width: 10, height: 10, borderRadius: 5, background: "#D97706", boxShadow: "0 0 8px #D97706" }} />
              <span><b>Resume your last session</b> · {state.num_cores} cores · {state.protocol} · cycle {state.end_cycle ?? state.cycle}</span>
              <span style={{ color: "#0D9488" }}>→</span>
            </button>
          )}
        </section>

        <section className="wl-diagram" aria-label={`${n}-core processor diagram`}>
          <div className="wl-cores" style={{ gridTemplateColumns: `repeat(${perRow}, minmax(0, 1fr))` }}>
            {cores.map((i) => <div key={i} className="wl-core">Core {i}</div>)}
          </div>
          <svg className="wl-wires" viewBox="0 0 100 76" preserveAspectRatio="none" aria-hidden="true">
            {cores.slice(0, perRow).map((i) => {
              const x = ((i + 0.5) / perRow) * 100;
              return <line key={i} x1={x} y1="0" x2={x} y2="38" stroke="#182C2A" strokeWidth="2" vectorEffect="non-scaling-stroke" />;
            })}
            <line x1={(0.5 / perRow) * 100} y1="38" x2={((perRow - 0.5) / perRow) * 100} y2="38" stroke="#182C2A" strokeWidth="2" vectorEffect="non-scaling-stroke" />
            <line x1="50" y1="38" x2="50" y2="76" stroke="#182C2A" strokeWidth="2" vectorEffect="non-scaling-stroke" />
          </svg>
          <div className="wl-bus">Shared Bus</div>
          <div className="wl-vline" />
          <div className="wl-mem">Main Memory</div>
        </section>
      </main>

      <div className="wl-cards">
        {CARDS.map((c) => (
          <button key={c.label} type="button" className="wl-card" style={{ ["--c" as string]: c.color, background: c.bg }} onClick={() => go(c.to)}>
            {c.icon}{c.label}
          </button>
        ))}
      </div>
    </div>
  );
}
