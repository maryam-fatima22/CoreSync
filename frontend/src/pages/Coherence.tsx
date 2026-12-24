import { Check, Lightbulb, Play, RotateCcw, Undo2 } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { api, hex } from "../api";
import { Loading } from "../components/ui";
import { useSim } from "../store";
import type { ProbeResult, ProbeState, ProtocolName, Transition } from "../types";

const X = 0x2000; // the one shared variable the playground works on
type Move = { core: number; op: "read" | "write"; value?: number };
type St = "M" | "E" | "S" | "I";
const ST_NAME: Record<string, string> = { M: "MODIFIED", E: "EXCLUSIVE", S: "SHARED", I: "INVALID" };
const ST_WORD: Record<string, string> = { M: "Modified", E: "Exclusive", S: "Shared", I: "Invalid" };
const BUS_SAYS: Record<string, string> = {
  BusRd: "“I want to read x”",
  BusRdX: "“I need the only copy”",
  BusUpgr: "“I already have x, everyone else drop yours”",
};

type Challenge = { id: string; title: string; sub: string; mesiOnly?: boolean; test: (r: ProbeResult) => boolean };
const CHALLENGES: Challenge[] = [
  { id: "share", title: "Get two cores to share x", sub: "Two caches in S at the same time", test: (r) => Object.values(r.after).filter((s) => s === "S").length >= 2 },
  { id: "own", title: "Make one core the owner", sub: "A cache reaches M", test: (r) => Object.values(r.after).includes("M") },
  { id: "c2c", title: "Pass x straight between caches", sub: "Cause a cache-to-cache transfer", test: (r) => r.path.some((h) => h.level === "PEER") },
  { id: "excl", title: "Get E without asking anyone", sub: "Read when nobody else has x", mesiOnly: true, test: (r) => Object.values(r.after).includes("E") },
  { id: "upgr", title: "Upgrade without fetching data", sub: "Write while in S (BusUpgr)", test: (r) => r.bus_ops.includes("BusUpgr") },
];

// Plain-language meaning of each arrow in the state diagram (the arrows themselves come from the backend's protocol table)
const ARROW: Record<string, { label: string; title: string; body: string; setup: Move[]; next: Move; side?: number }> = {
  "I>M": { label: "I write", title: "“I write” while Invalid", body: "The core has no copy and wants to write, so it sends BusRdX: fetch the data and tell everyone else to drop their copies. It ends up holding the only, newer copy.", setup: [], next: { core: 0, op: "write" } },
  "I>E": { label: "I read, nobody has it", title: "“I read” and nobody else has x", body: "The core misses and sends BusRd. No other cache answers, so it gets the line Exclusive: it is the only copy, and it still matches memory.", setup: [], next: { core: 0, op: "read" } },
  "I>S": { label: "I read, someone has it", title: "“I read” while another cache has x", body: "The core misses and sends BusRd. Another cache already has x, so both end up Shared. Reading never forces anyone out.", setup: [{ core: 1, op: "read" }], next: { core: 0, op: "read" } },
  "S>M": { label: "I write (BusUpgr)", title: "“I write” while Shared", body: "The core already has the data but others do too. It sends a short BusUpgr (no data needed) so every other copy is invalidated, then writes.", setup: [{ core: 0, op: "read" }, { core: 1, op: "read" }], next: { core: 0, op: "write" } },
  "E>M": { label: "I write · no bus needed", title: "“I write” while Exclusive", body: "Nobody else has a copy, so the core can write immediately with no bus message at all. This silent upgrade is the whole point of the E state.", setup: [{ core: 0, op: "read" }], next: { core: 0, op: "write" } },
  "E>S": { label: "other core reads", title: "Another core reads my Exclusive line", body: "Another core sends BusRd for x. This cache supplies the data directly and both copies become Shared.", setup: [{ core: 0, op: "read" }], next: { core: 1, op: "read" }, side: -1 },
  "M>S": { label: "another core reads", title: "Another core reads my Modified line", body: "This cache has the only up-to-date value. When another core reads, it flushes the data (writes it back) and hands it over, then both are Shared.", setup: [{ core: 0, op: "write" }], next: { core: 1, op: "read" } },
};
// Hand-placed label spots so no two labels or lines collide (layout is fixed per protocol)
const LABEL_AT: Record<string, Record<string, [number, number]>> = {
  MESI: { "E>M": [440, 108], "I>M": [118, 305], "I>S": [440, 506], "E>S": [790, 305], "I>E": [330, 375], "S>M": [560, 380], "M>S": [330, 230] },
  MSI: { "I>M": [250, 290], "I>S": [440, 506], "S>M": [668, 290], "M>S": [470, 345] },
};
const POS: Record<string, Record<string, [number, number]>> = {
  MESI: { M: [190, 140], E: [690, 140], S: [690, 470], I: [190, 470] },
  MSI: { M: [440, 140], S: [690, 470], I: [190, 470] },
};

const CSS = `
.co { display: flex; flex-direction: column; gap: 18px; min-width: 0; }
.co-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; flex-wrap: wrap; }
.co-head h1 { margin: 0; font-size: 36px; font-weight: 800; letter-spacing: -.02em; line-height: 1.15; }
.co-head p { margin: 6px 0 0; font-size: 17px; color: #254642; }
.co-segs { display: flex; gap: 12px; flex-wrap: wrap; }
.co-seg { display: inline-flex; padding: 4px; border-radius: 12px; border: 1px solid #D9E4E2; background: #FCFEFD; gap: 4px; }
.co-seg button { padding: 10px 18px; border-radius: 9px; border: 0; background: none; font: inherit; font-weight: 700; font-size: 16px; color: #254642; cursor: pointer; }
.co-seg button.on { background: #0D9488; color: #FFFFFF; box-shadow: inset 0 0 0 1px #0D9488; }
.co-row { display: grid; grid-template-columns: minmax(0, 1fr) 380px; gap: 18px; align-items: start; }
.co-card { border: 1px solid #D9E4E2; border-radius: 18px; background: #FAFDFD; padding: 20px; min-width: 0; }
.co-card h2 { margin: 0; font-size: 20px; font-weight: 700; display: flex; justify-content: space-between; align-items: center; gap: 10px; }
.co-stage { padding: 22px 24px 24px; background: radial-gradient(900px 400px at 50% 0%, rgba(13,148,136,.07), transparent 70%), #FAFDFD; }
.co-stage-top { display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; margin-bottom: 16px; }
.co-addr { font: 700 15px "JetBrains Mono", monospace; color: #0D9488; padding: 7px 12px; border: 1px solid #D9E4E2; border-radius: 8px; }
.co-tool { display: inline-flex; gap: 8px; align-items: center; padding: 8px 14px; border-radius: 10px; border: 1px solid #CCD9D8; background: #FAFDFD; color: #172B29; font: inherit; font-weight: 600; font-size: 15px; cursor: pointer; }
.co-tool:disabled { opacity: .4; cursor: not-allowed; }
.co-hint { display: flex; gap: 10px; align-items: center; padding: 10px 14px; margin-bottom: 14px; border-radius: 12px; border: 1px solid #886422; background: rgba(180,113,15,.08); font-size: 15.5px; }
.co-hint svg { color: #D97706; flex: none; }
.co-cores, .co-wires { display: grid; gap: 18px; }
.co-core { border-radius: 16px; border: 1px solid #D9E4E2; background: #FCFEFD; padding: 14px 12px; display: flex; flex-direction: column; align-items: center; gap: 10px; transition: border-color .2s, box-shadow .2s; min-width: 0; }
.co-core.act { border-color: var(--a); box-shadow: 0 0 24px color-mix(in srgb, var(--a) 30%, transparent); }
.co-core .nm { font-weight: 800; font-size: 18px; }
.co-chg { font: 700 12.5px "JetBrains Mono", monospace; padding: 2px 8px; border-radius: 6px; min-height: 22px; }
.co-tile { width: 108px; height: 108px; border-radius: 18px; display: grid; place-items: center; font: 700 54px "JetBrains Mono", monospace; position: relative; }
.co-tile small { position: absolute; bottom: 8px; font: 700 12px Inter, sans-serif; letter-spacing: .05em; }
.co-tile.pop { animation: copop .45s ease-out; }
@keyframes copop { 0% { transform: scale(.82); } 60% { transform: scale(1.07); } 100% { transform: scale(1); } }
.tM { background: rgba(179,19,28,.16); color: #970C17; border: 2px solid #DC2626; box-shadow: 0 0 28px rgba(179,19,28,.45); }
.tE { background: rgba(53,12,151,.15); color: #320C97; border: 2px solid #6D28D9; box-shadow: 0 0 22px rgba(53,12,151,.35); }
.tS { background: rgba(5,150,105,.14); color: #1FA072; border: 2px solid #059669; box-shadow: 0 0 22px rgba(5,150,105,.35); }
.tI { background: #F9FCFC; color: #A1B8B6; border: 2px dashed #CCD9D8; }
.co-val { font-size: 14px; color: #305955; text-align: center; min-height: 20px; }
.co-val b { font-family: "JetBrains Mono", monospace; color: #FFFFFF; }
.co-btns { display: flex; gap: 8px; width: 100%; }
.co-btns button { flex: 1; padding: 10px 0; border-radius: 10px; font: inherit; font-weight: 700; font-size: 16px; background: #F5FBFA; cursor: pointer; }
.co-btns .r { border: 1px solid #0D9488; color: #0C9789; }
.co-btns .w { border: 1px solid #DC2626; color: #970C1A; }
.co-btns .r:hover { background: #0D9488; color: #F6FBFB; }
.co-btns .w:hover { background: #DC2626; color: #F9E7EC; }
.co-btns button.hot { animation: cohot 1.2s ease-in-out infinite; }
@keyframes cohot { 50% { box-shadow: 0 0 0 4px rgba(180,113,15,.6), 0 0 18px rgba(180,113,15,.6); } }
.co-btns button:disabled { opacity: .5; cursor: wait; }
.co-cores.compact .co-tile { width: 76px; height: 76px; font-size: 36px; }
.co-cores.compact .co-tile small { display: none; }
.co-cores.compact .co-btns { flex-direction: column; }
.co-wires { height: 44px; }
.co-wires div { display: flex; justify-content: center; position: relative; }
.co-wires div::before { content: ""; width: 3px; height: 100%; background: #D9E4E2; border-radius: 2px; }
.co-wires div.src::before { background: var(--a); box-shadow: 0 0 10px var(--a); }
.co-wires div.inv::before { background: #DC2626; box-shadow: 0 0 10px #DC2626; }
.co-wires div.sup::before { background: #059669; box-shadow: 0 0 10px #059669; }
.co-wires .x { position: absolute; top: 10px; left: calc(50% + 10px); font-size: 12px; font-weight: 800; border-radius: 6px; padding: 2px 6px; white-space: nowrap; animation: cofade .4s ease-out; }
.co-wires .x.inv { color: #970C1B; background: #F8E5EF; border: 1px solid #DC2626; }
.co-wires .x.sup { color: #188C76; background: #E5F9F4; border: 1px solid #059669; }
.co-bus { position: relative; min-height: 64px; border-radius: 14px; background: linear-gradient(90deg, #EEF3F2, #DAE4E3, #EEF3F2); border: 2px solid #1F60A0; box-shadow: 0 0 22px rgba(31,96,160,.3);
  display: flex; align-items: center; padding: 8px 18px; gap: 14px; }
.co-bus > b { font-size: 16px; color: #182C2A; flex: none; }
.co-pill { margin: 0 auto; display: flex; align-items: center; gap: 10px; padding: 9px 18px; border-radius: 999px; font-weight: 800; font-size: 15.5px; animation: coslide .5s ease-out; text-align: center; }
.co-pill code { font-family: "JetBrains Mono", monospace; }
.co-pill.quiet { background: #EEF2F2; color: #254642; font-weight: 600; border: 1px dashed #AABFBC; }
@keyframes coslide { from { transform: translateX(-60px); opacity: 0; } to { transform: none; opacity: 1; } }
@keyframes cofade { from { opacity: 0; transform: translateY(-4px); } to { opacity: 1; } }
.co-down { display: flex; justify-content: center; height: 28px; } .co-down::before { content: ""; width: 3px; background: #D9E4E2; }
.co-mem { display: flex; justify-content: center; }
.co-mbox { min-width: 320px; border-radius: 14px; padding: 12px 18px; text-align: center; font-size: 15px; border: 2px solid #3A279F; background: #EDF2F1; }
.co-mbox b.t { display: block; font-size: 17px; margin-bottom: 2px; }
.co-mbox code { font-family: "JetBrains Mono", monospace; font-weight: 700; }
.co-side { display: flex; flex-direction: column; gap: 18px; min-width: 0; }
.co-pred { border-color: #886422; background: linear-gradient(180deg, rgba(180,113,15,.08), #FAFDFD 60%); }
.co-pred .q { font-size: 17px; font-weight: 700; line-height: 1.45; margin: 10px 0 12px; }
.co-opts { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; }
.co-opts button { padding: 12px 0; border-radius: 10px; font: 700 20px "JetBrains Mono", monospace; cursor: pointer; box-shadow: none !important; }
.co-opts button:disabled { opacity: .25; cursor: not-allowed; }
.co-verdict { margin-top: 12px; font-size: 15px; line-height: 1.45; padding: 10px 12px; border-radius: 10px; }
.co-ch { display: flex; gap: 12px; align-items: center; padding: 10px 12px; border-radius: 12px; background: #FCFEFD; border: 1px solid #E7EEED; margin-top: 8px; font-size: 15.5px; }
.co-ch small { display: block; color: #4B8C85; font-size: 13px; margin-top: 2px; }
.co-ch .c { width: 26px; height: 26px; border-radius: 50%; display: grid; place-items: center; font-size: 14px; font-weight: 800; flex: none; border: 2px solid #CCD9D8; color: #A1B8B6; }
.co-ch.done { border-color: #21835D; } .co-ch.done .c { background: #059669; border-color: #059669; color: #E8F9F3; }
.co-ch.now { border-color: #D97706; box-shadow: 0 0 14px rgba(180,113,15,.2); } .co-ch.now .c { border-color: #D97706; color: #D97706; }
.co-ch.off { opacity: .45; }
.co-story { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 560px); gap: 18px; }
.co-what { border-left: 5px solid var(--a); }
.co-what .k { font-size: 13px; font-weight: 800; letter-spacing: .08em; color: var(--a); }
.co-what h3 { margin: 6px 0 8px; font-size: 22px; }
.co-what p { margin: 0 0 12px; font-size: 16.5px; line-height: 1.55; color: #182C2A; }
.co-trans { display: flex; gap: 10px; flex-wrap: wrap; }
.co-trans span { display: inline-flex; align-items: center; gap: 8px; padding: 7px 12px; border-radius: 10px; background: #FCFEFD; border: 1px solid #D9E4E2; font-size: 15px; }
.co-st { font: 700 14px "JetBrains Mono", monospace; padding: 1px 8px; border-radius: 6px; box-shadow: none !important; }
.co-hist { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin-top: 10px; max-height: 108px; overflow-y: auto; }
.co-hist button { padding: 7px 12px; border-radius: 9px; font: 700 14px "JetBrains Mono", monospace; background: #FCFEFD; border: 1px solid #D9E4E2; color: #172B29; cursor: pointer; }
.co-hist button.on { border-color: var(--a); color: var(--a); }
.co-counters { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin-top: 14px; }
.co-counters div { padding: 10px 12px; border-radius: 10px; background: #FCFEFD; border: 1px solid #E7EEED; font-size: 14px; color: #305955; }
.co-counters b { display: block; font-size: 22px; color: #FFFFFF; }
.co-empty { color: #417974; font-size: 15.5px; line-height: 1.55; }
.co-fsm { width: 100%; height: auto; }
.co-fsm .arrow { cursor: pointer; outline: none; }
.co-fsm .arrow:hover .vis { stroke: #182C2A; }
.co-banner { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; margin-top: 8px; padding: 12px 14px; border-radius: 12px; background: #F8E5EF; border: 1px solid #DC2626; font-size: 16px; }
@media (max-width: 1350px) { .co-row, .co-story { grid-template-columns: 1fr !important; } .co-side { display: grid; grid-template-columns: 1fr 1fr; align-items: start; } }
@media (max-width: 1000px) { .co-side { grid-template-columns: 1fr; } }
@media (prefers-reduced-motion: reduce) { .co-tile.pop, .co-pill, .co-btns button.hot, .co-wires .x { animation: none; } }
`;

const tileCls = (s: string) => `t${s in ST_NAME ? s : "I"}`;
const coreOf = (src?: string) => (src && src.startsWith("L1-") ? Number(src.slice(3)) : null);

function explainStep(r: ProbeResult, n: number): { head: string; body: ReactNode; accent: string } {
  const me = `Core ${r.core}`;
  const b = r.before[String(r.core)], a = r.after[String(r.core)];
  const inv = Object.keys(r.after).filter((k) => Number(k) !== r.core && r.before[k] !== "I" && r.after[k] === "I").map((k) => `Core ${k}`);
  const peer = r.path.find((h) => h.level === "PEER");
  const supplier = coreOf(peer?.source);
  const flushed = r.path.some((h) => h.level === "SIDE" && h.result === "writeback");
  const list = (xs: string[]) => xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`;
  if (r.op === "read") {
    if (!r.bus_ops.length) return { head: `${me} read x: cache hit`, accent: "#0D9488", body: <>{me} already had a valid copy (<b>{ST_WORD[b]}</b>), so it read x = {r.result} straight from its own cache. No bus message, {r.latency} cycle{r.latency === 1 ? "" : "s"}.</> };
    if (a === "E") return { head: `${me} read x and got it Exclusive`, accent: "#6D28D9", body: <>{me} missed and asked the bus (<b>BusRd</b>). No other cache had x, so it was fetched from {r.path.some((h) => h.level === "MEM") ? "memory" : "L2"} and {me} became <b style={{ color: "#320C97" }}>Exclusive</b>: the only copy, still equal to memory. It can now write without telling anyone.</> };
    if (supplier != null) return { head: `${me} read x from Core ${supplier}'s cache`, accent: "#059669", body: <>{me} missed and sent <b>BusRd</b>. Core {supplier} had x {r.before[String(supplier)] === "M" ? <>with the newest value (<b>Modified</b>), so it flushed it back to L2 and</> : "and"} passed it over directly (cache-to-cache). Now both are <b style={{ color: "#1FA072" }}>Shared</b>.{flushed ? "" : ""}</> };
    return { head: `${me} read x and now shares it`, accent: "#059669", body: <>{me} missed and sent <b>BusRd</b>. {n > 1 ? "Other caches may also hold x, so" : "So"} {me} keeps a <b style={{ color: "#1FA072" }}>Shared</b> copy. Reading never forces anyone else out.</> };
  }
  if (!r.bus_ops.length) return { head: `${me} wrote x = ${r.value}${b === "E" ? " silently" : ""}`, accent: "#DC2626", body: b === "E"
    ? <>{me} was <b>Exclusive</b>, so it knew nobody else had x. It wrote immediately with <b>no bus message</b> and is now <b style={{ color: "#970C17" }}>Modified</b>. That is the saving MESI's E state buys.</>
    : <>{me} already owned x (<b>Modified</b>), so the write stayed inside its cache. No bus message needed.</> };
  if (r.bus_ops.includes("BusUpgr")) return { head: `${me} upgraded and wrote x = ${r.value}`, accent: "#DC2626", body: <>{me} had a Shared copy but others did too. It sent a short <b>BusUpgr</b> (no data needed){inv.length ? <>, so {list(inv)} dropped {inv.length > 1 ? "their copies" : "its copy"}</> : ""}. {me} is now <b style={{ color: "#970C17" }}>Modified</b>: its value is newer than memory.</> };
  return { head: `${me} wrote x = ${r.value}`, accent: "#DC2626", body: <>To write, a core must hold the <b>only</b> copy. {me} broadcast <b>BusRdX</b>{inv.length ? <>, so {list(inv)} threw {inv.length > 1 ? "their copies" : "its copy"} away</> : <> but nobody else had a copy</>}{supplier != null ? <>, and Core {supplier} handed over the data first</> : ""}. {me} is now <b style={{ color: "#970C17" }}>Modified</b>: its value is newer than memory.</> };
}

export default function Coherence() {
  const { config, call, notify } = useSim();
  const [tab, setTab] = useState<"play" | "how">("play");
  const [ps, setPs] = useState<ProbeState | null>(null);
  const [results, setResults] = useState<ProbeResult[]>([]);
  const [shown, setShown] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Set<string>>(new Set());
  const [hint, setHint] = useState<{ text: string; move: Move } | null>(null);
  const [sugg, setSugg] = useState<{ move: Move; watch: number } | null>(null);
  const [verdict, setVerdict] = useState<{ ok: boolean; text: string } | null>(null);
  const [score, setScore] = useState({ right: 0, total: 0 });
  const [proto, setProto] = useState<{ states: string[]; transitions: Transition[] } | null>(null);
  const [observed, setObserved] = useState<Record<string, number>>({});
  const [sel, setSel] = useState("I>M");

  const protocol = ps?.protocol ?? config?.protocol ?? "MESI";
  const n = ps?.num_cores ?? config?.num_cores ?? 4;
  const line = ps?.line;

  const newSuggestion = (cores = n) => {
    const core = Math.floor(Math.random() * cores);
    let watch = Math.floor(Math.random() * cores);
    if (cores > 1 && Math.random() < 0.6) while (watch === core) watch = Math.floor(Math.random() * cores);
    setSugg({ move: { core, op: Math.random() < 0.55 ? "read" : "write" }, watch });
  };

  const access = async (m: Move) => {
    const value = m.op === "write" ? m.value ?? ((line?.coherent_value ?? 0) + 1) : undefined;
    return api.probeAccess(m.core, m.op, X, value);
  };
  const absorb = (rs: ProbeResult[], all: ProbeResult[]) => {
    setDone((d) => { const nd = new Set(d); rs.forEach((r) => CHALLENGES.forEach((c) => { if ((!c.mesiOnly || protocol === "MESI") && c.test(r)) nd.add(c.id); })); return nd; });
    setResults(all);
    setShown(all.length ? all.length - 1 : null);
  };
  const refresh = async () => { const st = await api.probeState(X); setPs(st); api.probeTransitions().then(setObserved).catch(() => {}); return st; };

  const reset = async (p: ProtocolName = protocol, keepHint = false) => {
    setBusy(true);
    const st = await call(() => api.probeReset(p));
    if (st) {
      await refresh();
      setResults([]); setShown(null); setVerdict(null);
      if (!keepHint) setHint(null);
      newSuggestion(st.num_cores);
    }
    setBusy(false);
  };
  useEffect(() => { reset(config?.protocol ?? "MESI"); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { api.protocol(protocol).then(setProto).catch(() => {}); if (protocol === "MSI" && sel.includes("E")) setSel("I>M"); }, [protocol]); // eslint-disable-line react-hooks/exhaustive-deps

  const run = async (m: Move) => {
    if (busy) return;
    setBusy(true);
    const r = await call(() => access(m));
    if (r) {
      absorb([r], [...results, r]);
      await refresh();
      if (hint && hint.move.core === m.core && hint.move.op === m.op) setHint(null);
    }
    setBusy(false);
    return r;
  };

  const predict = async (guess: St) => {
    if (!sugg) return;
    const r = await run(sugg.move);
    if (!r) return;
    const actual = r.after[String(sugg.watch)];
    const ok = actual === guess;
    setVerdict({ ok, text: ok ? `Correct! Core ${sugg.watch} is ${ST_WORD[actual]}.` : `Not quite: you said ${ST_WORD[guess]}, but Core ${sugg.watch} is ${ST_WORD[actual]}. Read “What just happened” to see why.` });
    setScore((s) => ({ right: s.right + (ok ? 1 : 0), total: s.total + 1 }));
    newSuggestion();
  };

  const undo = async () => {
    if (!results.length) return;
    setBusy(true);
    const keep = results.slice(0, -1);
    const st = await call(() => api.probeReset(protocol));
    if (st) {
      const replayed: ProbeResult[] = [];
      for (const r of keep) replayed.push(await api.probeAccess(r.core, r.op, X, r.value ?? undefined));
      setResults(replayed); setShown(replayed.length ? replayed.length - 1 : null);
      await refresh();
    }
    setBusy(false);
  };

  const switchProto = async (p: ProtocolName) => {
    if (p === protocol) return;
    await reset(p);
    notify(`Switched to ${p}. The caches were cleared so you can replay your moves.`);
  };

  const tryArrow = async (key: string) => {
    const a = ARROW[key];
    if (!a) return;
    setTab("play");
    setBusy(true);
    const st = await call(() => api.probeReset(protocol));
    if (st) {
      const rs: ProbeResult[] = [];
      for (const m of a.setup) rs.push(await access(m));
      absorb(rs, rs);
      await refresh();
      setHint({ text: `Set up for ${key.replace(">", " → ")}. Now press Core ${a.next.core} → ${a.next.op === "read" ? "Read" : "Write"} and watch ${a.next.core === 0 ? "its" : "Core 0's"} state.`, move: a.next });
      setVerdict(null);
    }
    setBusy(false);
  };

  const show = shown != null ? results[shown] : null;
  const latest = results.length ? results[results.length - 1] : null;
  const ex = show ? explainStep(show, n) : null;

  // Wire decorations for the latest move
  const wire = (k: number) => {
    if (!latest) return { cls: "", tag: null as ReactNode };
    const sup = coreOf(latest.path.find((h) => h.level === "PEER")?.source);
    if (k === latest.core) return { cls: "src", tag: null };
    if (latest.before[String(k)] !== "I" && latest.after[String(k)] === "I") return { cls: "inv", tag: <span className="x inv">✕ invalidate</span> };
    if (sup === k) return { cls: "sup", tag: <span className="x sup">→ sends data</span> };
    return { cls: "", tag: null };
  };
  const accent = latest?.op === "write" ? "#DC2626" : "#0D9488";
  const anyM = line?.l1.some((l) => l.state === "M");
  const m = ps?.metrics;
  const visibleCh = CHALLENGES.filter((c) => !c.mesiOnly || protocol === "MESI");
  const nextCh = visibleCh.find((c) => !done.has(c.id));

  // Diagram arrows: every state change in the backend's protocol table, minus self-loops and the "→ I" snoops (summarised in the banner)
  const arrows = useMemo(() => {
    if (!proto) return [];
    const seen = new Set<string>();
    return proto.transitions.filter((t) => t.from !== t.to && t.to !== "I" && POS[protocol]?.[t.from] && POS[protocol]?.[t.to]).filter((t) => {
      const k = `${t.from}>${t.to}`; if (seen.has(k)) return false; seen.add(k); return true;
    });
  }, [proto, protocol]);
  const selT = proto?.transitions.find((t) => `${t.from}>${t.to}` === sel);
  const allKeys = useMemo(() => { const s = new Set<string>(); proto?.transitions.forEach((t) => { if (t.from !== t.to) s.add(`${t.from}>${t.to}`); }); return [...s]; }, [proto]);

  if (!ps || !line) return <Loading label="Preparing the coherence sandbox…" />;

  return (
    <div className="co">
      <style>{CSS}</style>
      <div className="co-head">
        <div>
          <h1>Cache Coherence Playground</h1>
        </div>
        <div className="co-segs">
          <div className="co-seg" role="tablist" aria-label="View">
            <button type="button" role="tab" aria-selected={tab === "play"} className={tab === "play" ? "on" : ""} onClick={() => setTab("play")}>Playground</button>
            <button type="button" role="tab" aria-selected={tab === "how"} className={tab === "how" ? "on" : ""} onClick={() => setTab("how")}>How it works</button>
          </div>
          <div className="co-seg" role="group" aria-label="Protocol">
            {(["MSI", "MESI"] as ProtocolName[]).map((p) => <button key={p} type="button" aria-pressed={protocol === p} className={protocol === p ? "on" : ""} disabled={busy} onClick={() => switchProto(p)}>{p}</button>)}
          </div>
        </div>
      </div>

      {tab === "play" ? (
        <>
          <div className="co-row">
            <section className="co-card co-stage" aria-label="Caches">
              <div className="co-stage-top">
                <h2>One shared variable, {n} private caches</h2>
                <div className="row" style={{ gap: 10 }}>
                  <span className="co-addr">x @ {hex(X)}</span>
                  <button type="button" className="co-tool" onClick={() => reset()} disabled={busy}><RotateCcw size={16} />Reset</button>
                  <button type="button" className="co-tool" onClick={undo} disabled={busy || !results.length}><Undo2 size={16} />Undo</button>
                </div>
              </div>
              {hint && <div className="co-hint"><Lightbulb size={20} />{hint.text}</div>}
              <div className={`co-cores ${n > 4 ? "compact" : ""}`} style={{ gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` }}>
                {line.l1.map((l) => {
                  const before = latest?.before[String(l.core)];
                  const changed = latest && before !== undefined && before !== l.state;
                  const me = latest?.core === l.core;
                  return (
                    <div key={l.core} className={`co-core ${me ? "act" : ""}`} style={{ ["--a" as string]: accent }}>
                      <div className="nm">Core {l.core}</div>
                      <span className="co-chg" style={changed ? { background: l.state === "I" ? "#F8E5EF" : "#EEF2F2", color: l.state === "I" ? "#970C1B" : "#182C2A", border: `1px solid ${l.state === "I" ? "#DC2626" : "#AABFBC"}` } : { visibility: "hidden" }}>
                        {changed ? `${before} → ${l.state}` : "–"}
                      </span>
                      <div key={`${l.core}-${results.length}-${l.state}`} className={`co-tile ${tileCls(l.state)} ${changed ? "pop" : ""}`} aria-label={`Core ${l.core} state ${ST_WORD[l.state] ?? l.state}`}>
                        {l.state}<small>{ST_NAME[l.state]}</small>
                      </div>
                      <div className="co-val">{l.state === "I" ? (changed ? "copy dropped" : "no copy") : <>x = <b>{l.value}</b>{l.state === "M" ? " (newest)" : l.state === "E" ? " (only copy)" : ""}</>}</div>
                      <div className="co-btns">
                        <button type="button" className={`r ${hint?.move.core === l.core && hint.move.op === "read" ? "hot" : ""}`} disabled={busy} onClick={() => run({ core: l.core, op: "read" })}>Read</button>
                        <button type="button" className={`w ${hint?.move.core === l.core && hint.move.op === "write" ? "hot" : ""}`} disabled={busy} onClick={() => run({ core: l.core, op: "write" })}>Write</button>
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className="co-wires" style={{ gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` }}>
                {line.l1.map((l) => { const w = wire(l.core); return <div key={`${l.core}-${results.length}`} className={w.cls} style={{ ["--a" as string]: accent }}>{w.tag}</div>; })}
              </div>
              <div className="co-bus">
                <b>Shared bus</b>
                {latest ? (latest.bus_ops.length ? (
                  <span key={results.length} className="co-pill" style={{ background: accent, color: "#F6FBFB", boxShadow: `0 0 26px ${accent}99` }}>
                    Core {latest.core} → <code>{latest.bus_ops.join(" + ")} {hex(X)}</code> {BUS_SAYS[latest.bus_ops[0]] ?? ""}
                  </span>
                ) : <span key={results.length} className="co-pill quiet">Quiet: Core {latest.core} didn't need the bus</span>) : <span className="co-pill quiet">Waiting for your first move</span>}
              </div>
              <div className="co-down" />
              <div className="co-mem">
                <div className="co-mbox">
                  <b className="t">L2 / Memory</b>
                  {line.l2.present ? <>L2: x = <code>{line.l2.value}</code></> : <>L2: not cached yet</>} · Memory: x = <code>{line.memory_value}</code>
                  {anyM && <div style={{ color: "#D97706", marginTop: 4 }}>Out of date: Core {line.l1.find((l) => l.state === "M")!.core} has the newest value ({line.coherent_value})</div>}
                </div>
              </div>
            </section>

            <div className="co-side">
              <section className="co-card co-pred" aria-label="Predict">
                <h2>Predict first <span style={{ fontSize: 14, color: "#D97706" }}>Score {score.right} / {score.total}</span></h2>
                {sugg && (
                  <>
                    <div className="q">Next: <span style={{ color: sugg.move.op === "read" ? "#0C9789" : "#970C1A" }}>Core {sugg.move.core} {sugg.move.op === "read" ? "reads" : "writes"} x</span>.<br />What state will Core {sugg.watch} end up in?</div>
                    <div className="co-opts">
                      {(["M", "E", "S", "I"] as St[]).map((s) => (
                        <button key={s} type="button" className={tileCls(s)} disabled={busy || (s === "E" && protocol === "MSI")} onClick={() => predict(s)} aria-label={`Predict ${ST_WORD[s]}`}>{s}</button>
                      ))}
                    </div>
                  </>
                )}
                {verdict ? <div className="co-verdict" style={{ background: verdict.ok ? "rgba(5,150,105,.1)" : "rgba(179,19,28,.1)", border: `1px solid ${verdict.ok ? "#21835D" : "#8A2230"}` }}>{verdict.text}</div>
                  : <div className="co-empty" style={{ fontSize: 14.5, marginTop: 12 }}>Pick a state and the move runs on the real simulator.</div>}
              </section>
              <section className="co-card" aria-label="Challenges">
                <h2>Challenges <span style={{ fontSize: 14, color: "#4B8C85" }}>{visibleCh.filter((c) => done.has(c.id)).length} / {visibleCh.length}</span></h2>
                {CHALLENGES.map((c, i) => {
                  const off = c.mesiOnly && protocol === "MSI";
                  const ok = done.has(c.id) && !off;
                  return (
                    <div key={c.id} className={`co-ch ${ok ? "done" : nextCh?.id === c.id ? "now" : ""} ${off ? "off" : ""}`}>
                      <span className="c">{ok ? <Check size={15} strokeWidth={3} /> : i + 1}</span>
                      <div>{c.title}<small>{off ? "MESI only: switch protocol to try it" : c.sub}</small></div>
                    </div>
                  );
                })}
              </section>
            </div>
          </div>

          <div className="co-story">
            <section className="co-card co-what" style={{ ["--a" as string]: ex?.accent ?? "#0D9488" }} aria-label="What just happened">
              {show && ex ? (
                <>
                  <div className="k">WHAT {shown === results.length - 1 ? "JUST HAPPENED" : "HAPPENED"} · MOVE {(shown ?? 0) + 1}</div>
                  <h3>{ex.head}</h3>
                  <p>{ex.body}</p>
                  <div className="co-trans">
                    {Object.keys(show.after).filter((k) => show.before[k] !== show.after[k]).map((k) => (
                      <span key={k}>Core {k} <i className={`co-st ${tileCls(show.before[k])}`}>{show.before[k]}</i>→<i className={`co-st ${tileCls(show.after[k])}`}>{show.after[k]}</i></span>
                    ))}
                    <span>Latency <b className="mono">{show.latency} cycle{show.latency === 1 ? "" : "s"}</b></span>
                  </div>
                </>
              ) : (
                <>
                  <div className="k" style={{ color: "#0D9488" }}>START HERE</div>
                  <h3>Every cache starts empty (I)</h3>
                  <p>Press <b>Read</b> on any core to bring x into its cache, then try reading it from a second core, and then writing from a third. Each move is explained here.</p>
                </>
              )}
            </section>
            <section className="co-card" aria-label="Your moves">
              <h2>Your moves</h2>
              {results.length ? (
                <div className="co-hist">
                  {results.map((r, i) => (
                    <button key={i} type="button" className={shown === i ? "on" : ""} style={{ ["--a" as string]: r.op === "write" ? "#970C1A" : "#0C9789" }} onClick={() => setShown(i)}>
                      {i + 1} · C{r.core} {r.op === "read" ? "Read" : `Write ${r.value}`}
                    </button>
                  ))}
                </div>
              ) : <div className="co-empty" style={{ marginTop: 10 }}>No moves yet. Click a move here later to replay its explanation.</div>}
              <div className="co-counters">
                <div><b>{m?.bus_transactions ?? 0}</b>bus messages</div>
                <div><b style={{ color: "#970C17" }}>{m?.invalidations ?? 0}</b>invalidations</div>
                <div><b style={{ color: "#1FA072" }}>{m?.c2c_transfers ?? 0}</b>cache-to-cache</div>
                <div><b>{m?.flushes ?? 0}</b>data flushes</div>
              </div>
            </section>
          </div>
        </>
      ) : (
        <div className="co-row" style={{ gridTemplateColumns: "minmax(0, 1.7fr) minmax(0, 1fr)" }}>
          <section className="co-card co-stage" aria-label="State diagram">
            <div className="co-stage-top"><h2>{protocol === "MESI" ? "Four" : "Three"} states of one cache line (one core's view)</h2><span className="co-tool" style={{ cursor: "default" }}>Click any arrow</span></div>
            <svg className="co-fsm" viewBox="0 0 880 600" role="img" aria-label={`${protocol} state diagram`}>
              <defs>
                <marker id="coa" markerWidth="12" markerHeight="12" refX="10" refY="6" orient="auto" markerUnits="userSpaceOnUse"><path d="M0,0 L12,6 L0,12 z" fill="#3E736E" /></marker>
                <marker id="coah" markerWidth="14" markerHeight="14" refX="11" refY="7" orient="auto" markerUnits="userSpaceOnUse"><path d="M0,0 L14,7 L0,14 z" fill="#D97706" /></marker>
              </defs>
              {arrows.map((t) => {
                const key = `${t.from}>${t.to}`;
                const [x1, y1] = POS[protocol][t.from], [x2, y2] = POS[protocol][t.to];
                const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy), ux = dx / len, uy = dy / len;
                const both = arrows.some((o) => o.from === t.to && o.to === t.from);
                const off = both ? 16 : 0, px = -uy * off, py = ux * off;
                const R = 88;
                const sx = x1 + ux * R + px, sy = y1 + uy * R + py, ex2 = x2 - ux * (R + 4) + px, ey2 = y2 - uy * (R + 4) + py;
                const f = both ? 0.22 : 0.5;
                const label = ARROW[key]?.label ?? t.trigger;
                const on = sel === key;
                const w = label.length * 9 + 22;
                // push the label clear of its own line, whatever the line's angle
                const sd = (ARROW[key]?.side ?? 1) * (Math.abs(uy) * (w / 2) + Math.abs(ux) * 18 + (both ? 18 : 8));
                const fixed = LABEL_AT[protocol]?.[key];
                const lx = fixed ? fixed[0] : sx + (ex2 - sx) * f - uy * sd, ly = fixed ? fixed[1] : sy + (ey2 - sy) * f + ux * sd;
                return (
                  <g key={key} className="arrow" onClick={() => setSel(key)} role="button" tabIndex={0} aria-label={`${t.from} to ${t.to}: ${label}`} onKeyDown={(e) => { if (e.key === "Enter") setSel(key); }}>
                    <line x1={sx} y1={sy} x2={ex2} y2={ey2} stroke="transparent" strokeWidth={22} />
                    <line className="vis" x1={sx} y1={sy} x2={ex2} y2={ey2} stroke={on ? "#D97706" : "#3E736E"} strokeWidth={on ? 4.5 : 2.5} markerEnd={`url(#${on ? "coah" : "coa"})`} strokeDasharray={t.kind === "snoop" ? "8 6" : undefined} />
                    <rect x={lx - w / 2} y={ly - 17} width={w} height={32} rx={8} fill={on ? "#F8F4E5" : "#FAFDFD"} stroke={on ? "#D97706" : "none"} />
                    <text x={lx} y={ly + 5} textAnchor="middle" fontSize={17} fontWeight={600} fill={on ? "#975F0C" : "#182C2A"}>{label}</text>
                  </g>
                );
              })}
              {Object.entries(POS[protocol]).map(([s, [x, y]]) => {
                const on = sel.split(">").includes(s);
                return (
                  <g key={s} style={on ? { filter: "drop-shadow(0 0 12px rgba(180,113,15,.55))" } : undefined}>
                    <circle cx={x} cy={y} r={80} fill={{ M: "#F4FAFA", E: "#E6EDEC", S: "#E3F8F4", I: "#F9FCFC" }[s]} stroke={on ? "#D97706" : { M: "#DC2626", E: "#6D28D9", S: "#059669", I: "#A1B8B6" }[s]} strokeWidth={on ? 4 : 3} />
                    <text x={x} y={y + 12} textAnchor="middle" fontSize={48} fontWeight={700} fontFamily="JetBrains Mono, monospace" fill={{ M: "#970C17", E: "#320C97", S: "#1FA072", I: "#4B8C85" }[s]}>{s}</text>
                    <text x={x} y={y + 46} textAnchor="middle" fontSize={17} fill="#254642">{ST_WORD[s]}</text>
                  </g>
                );
              })}
            </svg>
            <div className="co-banner"><b style={{ color: "#970C1B" }}>Any state → I</b><span style={{ color: "#182C2A" }}>whenever <b>another</b> core writes the line. That one rule keeps every cache honest.</span></div>
          </section>
          <div className="co-side">
            <section className="co-card" style={{ borderColor: "#886422" }} aria-label="Selected transition">
              <div style={{ fontSize: 13, fontWeight: 800, letterSpacing: ".08em", color: "#D97706" }}>SELECTED · {sel.replace(">", " → ")}</div>
              <h3 style={{ margin: "8px 0", fontSize: 22 }}>{ARROW[sel]?.title ?? sel}</h3>
              <p style={{ margin: "0 0 12px", fontSize: 16.5, lineHeight: 1.55, color: "#182C2A" }}>{ARROW[sel]?.body ?? selT?.note}</p>
              <div className="co-trans">
                <span>Bus message <b className="mono">{selT?.bus ?? "none"}</b></span>
                <span>Seen in your session <b className="mono">{observed[sel] ?? 0}×</b></span>
              </div>
              {ARROW[sel] && <button type="button" className="co-tool" style={{ marginTop: 14, borderColor: "#0D9488", color: "#0C9789" }} onClick={() => tryArrow(sel)}><Play size={16} />Try it in the Playground</button>}
            </section>
            <section className="co-card" aria-label="Seen in your session">
              <h2>Seen in your session</h2>
              {allKeys.map((k) => {
                const c = observed[k] ?? 0;
                return (
                  <div key={k} className={`co-ch ${c ? "done" : ""}`} style={{ cursor: ARROW[k] ? "pointer" : "default" }} onClick={() => ARROW[k] && setSel(k)}>
                    <span className="c">{c}</span>
                    <div>{k.replace(">", " → ")}<small>{proto?.transitions.find((t) => `${t.from}>${t.to}` === k)?.note}</small></div>
                  </div>
                );
              })}
            </section>
            <section className="co-card" style={{ fontSize: 15.5, lineHeight: 1.5, color: "#254642" }}>
              <b style={{ color: "#FFFFFF" }}>MSI vs MESI in one line:</b> MESI adds <b style={{ color: "#320C97" }}>E</b>, so a core that reads data nobody else has can later write it without any bus message.
            </section>
          </div>
        </div>
      )}
    </div>
  );
}
