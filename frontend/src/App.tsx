import {
  CalendarDays, ChevronsLeft, ChevronsRight, Cpu,  Home, Layers, List, Lock, BarChart3, Play, Share2,
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { useSim } from "./store";
import Coherence from "./pages/Coherence";
import Designer from "./pages/Designer";
import Entry from "./pages/Entry";
import Live from "./pages/Live";
import Memory from "./pages/Memory";
import Overview from "./pages/Overview";
import Performance from "./pages/Performance";
import Scheduler from "./pages/Scheduler";
import SyncLab from "./pages/SyncLab";
import Workloads from "./pages/Workloads";

export const NAV: { id: string; label: string; icon: ReactNode; group?: string }[] = [
  { id: "overview", label: "Overview", icon: <Home size={20} /> },
  { id: "designer", label: "Processor Designer", icon: <Cpu size={20} />, group: "Build & Configure" },
  { id: "workloads", label: "Workload Manager", icon: <List size={20} /> },
  { id: "live", label: "Live Simulation", icon: <Play size={20} />, group: "Simulate & Analyze" },
  { id: "coherence", label: "Cache Coherence", icon: <Share2 size={20} /> },
  { id: "memory", label: "Memory Hierarchy", icon: <Layers size={20} /> },
  { id: "scheduler", label: "Task Scheduler", icon: <CalendarDays size={20} /> },
  { id: "sync", label: "Synchronization Lab", icon: <Lock size={20} />, group: "Labs & Results" },
  { id: "performance", label: "Performance Analyzer", icon: <BarChart3 size={20} /> },
];

const SIDE_CSS = `
.sidebar { gap: 2px; }
.sidebar .grp { font-size: 13.5px; font-weight: 600; color: #4B8C85; padding: 0 12px; margin: 14px 0 4px; }
.sidebar .sep { height: 1px; background: rgba(13,148,136,.16); margin: 10px 8px 0; }
.sidebar.collapsed .grp { display: none; }
.sidebar .nav { min-height: 40px; }
.sidebar .nav.on { background: rgba(13,148,136,.10); border-color: rgba(13,148,136,.75); box-shadow: 0 0 14px rgba(13,148,136,.25); }
`;

export type Go = (page: string) => void;

function useRoute(): [string, string, Go] {
  const parse = () => {
    const h = window.location.hash.replace(/^#\/?/, "");
    const [page, arg] = h.split("/");
    return [page || "", arg || ""] as const;
  };
  const [route, setRoute] = useState(parse);
  useEffect(() => {
    const f = () => { setRoute(parse()); window.scrollTo(0, 0); };
    window.addEventListener("hashchange", f);
    return () => window.removeEventListener("hashchange", f);
  }, []);
  return [route[0], route[1], (p: string) => { window.location.hash = `/${p}`; }];
}

export default function App() {
  const [page, , go] = useRoute();
  const { connected, error, setError, notice } = useSim();
  const [collapsed, setCollapsed] = useState(() => window.innerWidth < 1200);

  if (!page) return <Entry go={go} />;

  const body = (() => {
    switch (page) {
      case "designer": return <Designer go={go} />;
      case "workloads": return <Workloads go={go} />;
      case "live": return <Live />;
      case "coherence": return <Coherence />;
      case "memory": return <Memory />;
      case "scheduler": return <Scheduler />;
      case "sync": return <SyncLab />;
      case "performance": return <Performance go={go} />;
      default: return <Overview go={go} />;
    }
  })();

  return (
    <div className="app">
      <nav className={`sidebar ${collapsed ? "collapsed" : ""}`} aria-label="CoreSync modules">
        <div className="row" style={{ justifyContent: "space-between", alignItems: "flex-start" }}>
          <button type="button" className="brand" onClick={() => go("")} aria-label="CoreSync home">
            <span className="brand-mark"><Cpu size={24} /></span>
            <span className="lbl" style={{ display: "flex", flexDirection: "column", lineHeight: 1.2 }}>
              <span style={{ fontSize: 19, fontWeight: 800 }}>CoreSync</span>
            </span>
          </button>
        </div>
        <style>{SIDE_CSS}</style>
        {NAV.map((n, i) => (
          <div key={n.id}>
            {n.group && <>{i > 0 && <div className="sep" />}<div className="grp">{n.group}</div></>}
            <button type="button" className={`nav ${page === n.id ? "on" : ""}`} onClick={() => go(n.id)} title={collapsed ? n.label : undefined} aria-current={page === n.id ? "page" : undefined}>
              {n.icon}<span className="lbl">{n.label}</span>
            </button>
          </div>
        ))}
        <div className="side-foot">
          {!connected && <div className="row hide-c" style={{ gap: 8, padding: "0 10px", fontSize: 13.5, color: "var(--t2)" }}>
            <span className="dot" style={{ background: connected ? "var(--ok)" : "var(--bad)", boxShadow: `0 0 8px ${connected ? "#059669" : "#DC2626"}` }} />
            Backend offline
          </div>}
          <button type="button" className="nav" onClick={() => setCollapsed(!collapsed)} aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}>
            {collapsed ? <ChevronsRight size={20} /> : <ChevronsLeft size={20} />}<span className="lbl">Collapse</span>
          </button>
        </div>
      </nav>
      <main className="main">
        {!connected && <div className="banner error">Can't reach the simulation backend. Start it with <code className="mono">python -m uvicorn coresync.api.main:app --port 8000</code>. Reconnecting automatically…</div>}
        {error && <div className="banner error" role="alert"><span className="grow">{error}</span><button type="button" className="btn sm ghost" onClick={() => setError(null)}>Dismiss</button></div>}
        {body}
      </main>
      {notice && <div role="status" className="banner ok fadeup" style={{ position: "fixed", bottom: 22, right: 22, zIndex: 70, boxShadow: "0 10px 30px rgba(15,42,42,.10)" }}>{notice}</div>}
    </div>
  );
}
