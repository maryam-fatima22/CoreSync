import { BarChart3, Boxes, BookOpen, Check, CheckCircle2, Code2, Cpu, Database, GripVertical, Pencil, Play, Plus, Scale, Settings, Share2, SplitSquareHorizontal, Trash2, X, XCircle } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { Go } from "../App";
import { api, hex } from "../api";
import { Loading, NumField, SelField } from "../components/ui";
import { useSim } from "../store";
import type { GeneratorParams, Instruction, Workload } from "../types";

type Op = Instruction["op"];
const OP_WORD: Record<Op, string> = { COMPUTE: "work", READ: "read", WRITE: "write", ATOMIC_ADD: "atomic add", LOCK: "lock", UNLOCK: "unlock", BARRIER: "wait for all" };
const OP_COLOR: Record<Op, string> = { COMPUTE: "#2563EB", READ: "#0D9488", WRITE: "#DC2626", ATOMIC_ADD: "#D97706", LOCK: "#6D28D9", UNLOCK: "#6D28D9", BARRIER: "#417974" };
const OPS = Object.keys(OP_WORD) as Op[];
const MEM_OPS: Op[] = ["READ", "WRITE", "ATOMIC_ADD"];
const LOCK_OPS: Op[] = ["LOCK", "UNLOCK"];

const CATS: { id: string; name: string; sub: string; icon: ReactNode; color: string }[] = [
  { id: "cpu_intensive", name: "Mostly maths", sub: "Rarely touches memory", icon: <Cpu size={22} />, color: "#0D9488" },
  { id: "memory_intensive", name: "Lots of memory", sub: "Many loads and stores", icon: <Database size={22} />, color: "#6D28D9" },
  { id: "read_heavy", name: "Mostly reading", sub: "Shared data nobody changes", icon: <BookOpen size={22} />, color: "#059669" },
  { id: "write_heavy", name: "Mostly writing", sub: "Frequent changes", icon: <Pencil size={22} />, color: "#940F5F" },
  { id: "shared_memory", name: "Shared data", sub: "All cores use the same values", icon: <Share2 size={22} />, color: "#0D9488" },
  { id: "balanced_parallel", name: "Equal work", sub: "Same amount per core", icon: <Scale size={22} />, color: "#0FB5A4" },
  { id: "imbalanced_parallel", name: "Unequal work", sub: "Some cores get much more", icon: <BarChart3 size={22} />, color: "#D97706" },
  { id: "false_sharing", name: "Neighbours", sub: "Separate values side by side", icon: <SplitSquareHorizontal size={22} />, color: "#6C0D96" },
];
const SIZES = [{ id: "small", label: "Small", tasks: 4, ipt: 8 }, { id: "large", label: "Large", tasks: 8, ipt: 40 }];
const SHARED_NAMES = ["x", "y", "z", "u", "v", "w", "p", "q", "r", "s"];
const MAX_LINES = 12;

const insText = (i: Instruction) => {
  switch (i.op) {
    case "COMPUTE": return `COMPUTE ${i.cycles}${i.add ? ` +${i.add}` : ""}`;
    case "WRITE": return `WRITE ${hex(i.addr)}${i.value === null || i.value === undefined ? "" : ` ${i.value}`}`;
    case "ATOMIC_ADD": return `ATOMIC_ADD ${hex(i.addr)} ${i.value ?? 1}`;
    case "BARRIER": return `BARRIER ${i.barrier}`;
    default: return `${i.op} ${hex(i.addr)}`;
  }
};
const toText = (w: Workload) => w.tasks.map((t) => `task ${t.id}${t.depends_on.length ? ` after ${t.depends_on.join(",")}` : ""}\n` + t.instructions.map((i) => "  " + insText(i)).join("\n")).join("\n\n") + "\n";

type VarKind = "hot" | "shared" | "near" | "private" | "lock";
type VarInfo = { name: string; addr: number; kind: VarKind; users: number; writers: number };
const KIND_STYLE: Record<VarKind, { bg: string; fg: string; bd: string }> = {
  hot: { bg: "rgba(179,19,28,.18)", fg: "#970C1B", bd: "#DC2626" },
  shared: { bg: "rgba(5,150,105,.16)", fg: "#1EA972", bd: "#059669" },
  near: { bg: "rgba(180,113,15,.16)", fg: "#975F0C", bd: "#D97706" },
  private: { bg: "#F3FAF9", fg: "#305955", bd: "#CCD9D8" },
  lock: { bg: "rgba(53,12,151,.16)", fg: "#2D0C97", bd: "#6D28D9" },
};

// Give every address a short name: shared values become x, y, z…; each core's own values a, a2…, b, b2…; locks L, L2…
function nameVars(w: Workload, line: number): Map<number, VarInfo> {
  const users = new Map<number, Map<number, boolean>>(); // addr -> task -> wrote
  const locks = new Set<number>();
  w.tasks.forEach((t, ti) => t.instructions.forEach((i) => {
    if (i.addr == null) return;
    if (LOCK_OPS.includes(i.op)) { locks.add(i.addr); return; }
    if (!MEM_OPS.includes(i.op)) return;
    const m = users.get(i.addr) ?? new Map<number, boolean>();
    m.set(ti, (m.get(ti) ?? false) || i.op !== "READ");
    users.set(i.addr, m);
  }));
  const out = new Map<number, VarInfo>();
  const addrs = [...users.keys()].sort((a, b) => a - b);
  let s = 0;
  const priv = new Map<number, number>();
  for (const a of addrs) {
    const m = users.get(a)!;
    const writers = [...m.values()].filter(Boolean).length;
    if (m.size > 1) {
      const name = s < SHARED_NAMES.length ? SHARED_NAMES[s] : `s${s}`; s++;
      out.set(a, { name, addr: a, kind: writers ? "hot" : "shared", users: m.size, writers });
    } else {
      const ti = [...m.keys()][0];
      const k = (priv.get(ti) ?? 0) + 1; priv.set(ti, k);
      const base = ti < 8 ? "abcdefgh"[ti] : `t${ti}_`;
      out.set(a, { name: k === 1 ? base : `${base}${k}`, addr: a, kind: "private", users: 1, writers });
    }
  }
  // private values of different cores that sit in the same cache line, with at least one written: "neighbours" (false sharing)
  const byLine = new Map<number, VarInfo[]>();
  out.forEach((v) => { const b = v.addr - (v.addr % line); byLine.set(b, [...(byLine.get(b) ?? []), v]); });
  byLine.forEach((vs) => {
    const owners = new Set(vs.filter((v) => v.kind === "private").map((v) => [...users.get(v.addr)!.keys()][0]));
    if (owners.size > 1 && vs.every((v) => v.kind === "private") && vs.some((v) => v.writers)) vs.forEach((v) => { v.kind = "near"; });
  });
  [...locks].sort((a, b) => a - b).forEach((a, i) => out.set(a, { name: i ? `L${i + 1}` : "L", addr: a, kind: "lock", users: 0, writers: 0 }));
  return out;
}

function explain(i: Instruction, v?: VarInfo): string {
  const n = v?.name ?? hex(i.addr);
  switch (i.op) {
    case "COMPUTE": return `The core calculates for ${i.cycles} cycle${i.cycles === 1 ? "" : "s"}. No memory is used.`;
    case "READ": return v?.kind === "near" ? `Reads ${n}. Only this core uses ${n}, but it shares a cache line with another core's value, so the line keeps being taken away.` : v?.kind === "hot" ? `Reads ${n}. Other cores change ${n}, so this copy may have been thrown away and must be fetched again.` : v?.kind === "shared" ? `Reads ${n}. Several cores read it, so each keeps its own copy with no conflict.` : `Reads ${n}, which only this core uses.`;
    case "WRITE": return v?.kind === "hot" ? `Changes ${n}. Every other core holding a copy of ${n} must throw it away.` : `Changes ${n}${i.value == null ? "" : ` to ${i.value}`}.`;
    case "ATOMIC_ADD": return `Adds ${i.value ?? 1} to ${n} in one step that no other core can interrupt.`;
    case "LOCK": return `Takes lock ${n}. If another core holds it, this core waits.`;
    case "UNLOCK": return `Releases lock ${n} so the next waiting core can go.`;
    case "BARRIER": return "Waits here until every core reaches this point.";
  }
}

const CSS = `
.wm { display: flex; flex-direction: column; gap: 22px; min-width: 0; }
.wm-head { display: flex; justify-content: space-between; align-items: center; gap: 16px; flex-wrap: wrap; }
.wm-head h1 { margin: 0; font-size: 36px; font-weight: 800; letter-spacing: -.02em; }
.wm-head p { margin: 4px 0 0; font-size: 16px; color: #3B5653; }
.wm-title { display: flex; align-items: center; gap: 16px; }
.wm-title svg { color: #0D9488; flex: none; }
.wm-acts { display: flex; gap: 10px; flex-wrap: wrap; }
.wm-btn { display: inline-flex; align-items: center; gap: 8px; min-height: 46px; padding: 0 16px; border-radius: 12px; border: 1px solid #CCD9D8; background: #FAFDFD; color: #172B29; font: inherit; font-size: 15.5px; font-weight: 700; cursor: pointer; }
.wm-btn.on { border-color: #0D9488; color: #0C9789; }
.wm-btn.primary { border: 0; background: #0D9488; color: #F6FBFB; font-size: 16.5px; padding: 0 22px; box-shadow: 0 8px 24px rgba(13,148,136,.3); }
.wm-btn:disabled { opacity: .45; cursor: not-allowed; box-shadow: none; }
.wm-step { display: flex; align-items: center; gap: 12px; font-size: 21px; font-weight: 800; margin: 0; }
.wm-step .n { width: 30px; height: 30px; border-radius: 50%; background: #0D9488; color: #F6FBFB; display: grid; place-items: center; font-size: 15px; flex: none; }
.wm-bar { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; margin-bottom: 14px; }
.wm-seg { display: inline-flex; padding: 3px; border-radius: 11px; border: 1px solid #D9E4E2; background: #FCFEFD; gap: 3px; }
.wm-seg button { padding: 7px 16px; border-radius: 8px; border: 0; background: none; color: #254642; font: inherit; font-size: 15px; font-weight: 700; cursor: pointer; }
.wm-seg button.on { background: #0D9488; color: #FFFFFF; box-shadow: inset 0 0 0 1px #0D9488; }
.wm-cards { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; }
.wm-card { display: flex; gap: 12px; align-items: center; padding: 12px 14px; border-radius: 14px; border: 1px solid #D9E4E2; background: #FAFDFD; color: #172B29; font: inherit; cursor: pointer; text-align: left; }
.wm-card:hover { border-color: #AABFBC; }
.wm-card .ic { width: 40px; height: 40px; border-radius: 10px; display: grid; place-items: center; flex: none; background: rgba(255,255,255,.05); color: var(--c); }
.wm-card b { display: block; font-size: 16px; }
.wm-card span { font-size: 13.5px; color: #417974; }
.wm-card.on { border: 2px solid #0D9488; background: #EEF2F2; box-shadow: 0 0 18px rgba(13,148,136,.3); }
.wm-panel { border-radius: 18px; border: 1px solid #E0E8E7; background: linear-gradient(180deg, #F9FDFC, #FDFEFE); padding: 20px 22px; min-width: 0; }
.wm-vars { display: flex; gap: 10px; flex-wrap: wrap; margin-bottom: 14px; }
.wm-var { display: inline-flex; gap: 8px; align-items: center; padding: 7px 12px; border-radius: 10px; background: #FCFEFD; border: 1px solid #E7EEED; font-size: 15px; color: #182C2A; }
.wm-chip { display: inline-flex; align-items: center; font: 700 14px "JetBrains Mono", monospace; padding: 2px 8px; border-radius: 7px; border: 1px solid; }
.wm-cols { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 12px; }
.wm-col { border-radius: 14px; border: 1px solid #D9E4E2; background: #FCFEFD; overflow: hidden; display: flex; flex-direction: column; min-width: 0; }
.wm-col-h { display: flex; justify-content: space-between; align-items: center; padding: 11px 14px; border-bottom: 1px solid #E7EEED; background: #F5FBFA; }
.wm-col-h b { font-size: 16.5px; }
.wm-col-h small { color: #417974; font-size: 13.5px; }
.wm-line { display: flex; align-items: center; gap: 10px; padding: 7px 14px; font-size: 15.5px; border: 0; border-bottom: 1px solid #F3FAF9; background: none; color: #172B29; font-family: inherit; text-align: left; cursor: pointer; width: 100%; min-height: 40px; }
.wm-line:hover { background: #F4FAFA; }
.wm-line.on { background: #EBF0F0; box-shadow: inset 3px 0 0 #FFFFFF; }
.wm-line .k { width: 8px; height: 20px; border-radius: 3px; flex: none; }
.wm-line .op { font-weight: 700; min-width: 50px; }
.wm-more { padding: 8px 14px; font-size: 14px; color: #0C9789; background: none; border: 0; font: inherit; cursor: pointer; text-align: left; }
.wm-work { padding: 10px 14px 12px; margin-top: auto; border-top: 1px solid #E7EEED; }
.wm-work span { display: block; height: 6px; border-radius: 3px; background: #F3FAF9; overflow: hidden; }
.wm-work i { display: block; height: 100%; border-radius: 3px; background: #D97706; }
.wm-explain { margin-top: 14px; display: flex; gap: 12px; align-items: center; padding: 12px 16px; border-radius: 12px; border: 1px solid #0D9488; background: rgba(13,148,136,.07); font-size: 15.5px; line-height: 1.5; }
.wm-expect { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 12px; }
.wm-ex { border-radius: 14px; padding: 14px 16px; background: #FCFEFD; border-left: 5px solid var(--c); font-size: 15px; line-height: 1.5; color: #182C2A; }
.wm-ex b { display: block; font-size: 16.5px; color: #172B29; margin-bottom: 2px; }
.wm-foot { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; padding: 12px 18px; border-radius: 14px; font-size: 15.5px; }
.wm-foot.ok { border: 1px solid #21835D; background: rgba(5,150,105,.08); }
.wm-foot.bad { border: 1px solid #8A2230; background: rgba(179,19,28,.08); }
.wm-params { display: flex; flex-wrap: wrap; gap: 14px; align-items: flex-end; }
.wm-erow { display: flex; align-items: center; gap: 6px; padding: 6px 8px; border-bottom: 1px solid #F3FAF9; font-size: 14px; flex-wrap: nowrap; white-space: nowrap; }
.wm-erow.drag { opacity: .4; }
.wm-erow.over { box-shadow: inset 0 2px 0 #0D9488; }
.wm-erow .h { color: #B4C6C4; cursor: grab; display: grid; place-items: center; }
.wm-erow select, .wm-erow input { height: 32px; border-radius: 8px; border: 1px solid #CCD9D8; background: #FFFFFF; color: #172B29; font: inherit; font-size: 14px; font-weight: 700; padding: 0 6px; }
.wm-erow select:first-of-type { width: 96px; }
.wm-erow select + select { width: 62px; }
.wm-erow input { width: 46px; font-family: "JetBrains Mono", monospace; }
.wm-erow .del { margin-left: auto; background: none; border: 0; color: #970C1B; cursor: pointer; display: grid; place-items: center; padding: 4px; }
.wm-add { margin: 10px; padding: 8px; border-radius: 10px; border: 1px dashed #AABFBC; background: none; color: #0C9789; font: inherit; font-weight: 700; font-size: 14.5px; cursor: pointer; }
.wm-x { background: none; border: 0; color: #970C1B; font: inherit; font-size: 13.5px; cursor: pointer; display: inline-flex; gap: 4px; align-items: center; }
.wm-x:disabled { opacity: .35; cursor: not-allowed; }
@media (max-width: 1250px) { .wm-cards { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
`;

function Chip({ v, children }: { v?: VarInfo; children?: ReactNode }) {
  const s = KIND_STYLE[v?.kind ?? "private"];
  return <span className="wm-chip" style={{ background: s.bg, color: s.fg, borderColor: s.bd }}>{children ?? v?.name ?? "?"}</span>;
}

export default function Workloads({ go }: { go: Go }) {
  const { config, call, notify } = useSim();
  const [mode, setMode] = useState<"view" | "edit">("view");
  const [asText, setAsText] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [cat, setCat] = useState("shared_memory");
  const [p, setP] = useState<Partial<GeneratorParams>>({ num_tasks: 4, instructions_per_task: 8, shared_fraction: 0.2, read_ratio: 0.7, dependencies: "none", padded: false });
  const [w, setW] = useState<Workload | null>(null);
  const [text, setText] = useState("");
  const [sel, setSel] = useState<[number, number] | null>(null);
  const [open, setOpen] = useState<Set<number>>(new Set());
  const [status, setStatus] = useState<{ ok: boolean; msg: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const [drag, setDrag] = useState<{ ti: number; ii: number } | null>(null);
  const [over, setOver] = useState<{ ti: number; ii: number } | null>(null);
  const line = config?.l1.line_size ?? 32;

  useEffect(() => { api.getWorkload().then((r) => { setW(r.workload); setCat(r.workload.category); }).catch(() => {}); }, []);
  // Every change is checked by the real backend parser
  useEffect(() => {
    if (!w) return;
    const t = setTimeout(() => api.parse(toText(w), w.name)
      .then((r) => setStatus({ ok: true, msg: `${r.workload.tasks.length} cores · ${r.workload.tasks.reduce((s, x) => s + x.instructions.length, 0)} steps` }))
      .catch((e) => setStatus({ ok: false, msg: e.message })), 250);
    return () => clearTimeout(t);
  }, [w]);

  const vars = useMemo(() => (w ? nameVars(w, line) : new Map<number, VarInfo>()), [w, line]);
  const varOf = (i: Instruction) => (i.addr != null ? vars.get(i.addr) : undefined);

  // Predictions, worked out from the instructions
  const expect = useMemo(() => {
    if (!w || !config) return [];
    const out: { c: string; t: string; d: string }[] = [];
    const all = [...vars.values()];
    const hot = all.filter((v) => v.kind === "hot");
    const shared = all.filter((v) => v.kind === "shared");
    const names = (vs: VarInfo[]) => vs.slice(0, 3).map((v) => v.name).join(", ") + (vs.length > 3 ? "…" : "");
    // values in the same cache line used by different cores, with no value actually shared
    const lines = new Map<number, Set<number>>();
    const lineWrites = new Map<number, boolean>();
    w.tasks.forEach((t, ti) => t.instructions.forEach((i) => {
      if (i.addr == null || !MEM_OPS.includes(i.op)) return;
      const b = i.addr - (i.addr % line);
      lines.set(b, (lines.get(b) ?? new Set()).add(ti));
      if (i.op !== "READ") lineWrites.set(b, true);
    }));
    const fsLines = [...lines.entries()].filter(([b, ts]) => ts.size > 1 && lineWrites.get(b) && all.some((v) => v.kind === "near" && v.addr - (v.addr % line) === b));
    if (hot.length) out.push({ c: "#DC2626", t: `Caches will fight over ${names(hot)}`, d: "Cores change values that others also use, so copies keep being thrown away." });
    if (fsLines.length) out.push({ c: "#D97706", t: "Neighbours get in each other's way", d: "Different cores change separate values that sit in the same cache line." });
    if (!hot.length && shared.length) out.push({ c: "#059669", t: `${names(shared)} shared safely`, d: "Shared values are only read, so every core keeps a copy." });
    let comp = 0, mem = 0;
    const work = w.tasks.map((t) => t.instructions.reduce((s, i) => { if (i.op === "COMPUTE") { comp++; return s + (i.cycles ?? 1); } if (MEM_OPS.includes(i.op)) mem++; return s + 1; }, 0));
    const total = comp + mem || 1;
    if (comp / total >= 0.6) out.push({ c: "#2563EB", t: "Mostly calculation", d: "Cores rarely wait for memory." });
    else if (mem / total >= 0.45) out.push({ c: "#0D9488", t: "Memory decides the speed", d: "Many steps use memory, so cache hits matter most." });
    const mx = Math.max(...work), mn = Math.min(...work);
    if (w.tasks.length > 1 && mx > 1.5 * mn) out.push({ c: "#D97706", t: "Work is uneven", d: "Some cores finish early and sit idle." });
    else if (w.tasks.length > 1) out.push({ c: "#059669", t: "Work is evenly spread", d: "No core should sit idle for long." });
    if (w.tasks.some((t) => t.instructions.some((i) => i.op === "LOCK"))) out.push({ c: "#6D28D9", t: "Locks make cores wait", d: "Only one core at a time gets past a lock." });
    if (w.tasks.length > config.num_cores) out.push({ c: "#417974", t: `${w.tasks.length} programs on ${config.num_cores} cores`, d: "They queue up and the scheduler decides the order." });
    return out.slice(0, 3);
  }, [w, vars, config, line]);

  const generate = async (category = cat, params = p) => {
    setLoading(true);
    const r = await call(() => api.generate({ ...params, category, line_size: line, seed: params.seed ?? 42 }));
    if (r) { setW(r.workload); setSel(null); setOpen(new Set()); }
    setLoading(false);
  };
  const parseText = async () => {
    const r = await call(() => api.parse(text, w?.name ?? "Custom workload"));
    if (r) { setW(r.workload); setAsText(false); notify("Text checked and applied."); }
  };
  const load = async () => {
    if (!w) return;
    const r = await call(() => api.putWorkload(w));
    if (r) { notify(`Loaded “${w.name}” into the simulator.`); go("live"); }
  };

  // ---- editing helpers ----
  const custom = (tasks: Workload["tasks"]) => setW((cur) => (cur ? { ...cur, tasks, category: "custom", name: cur.category === "custom" ? cur.name : `${cur.name} (edited)` } : cur));
  const setIns = (ti: number, ii: number, ins: Instruction) => w && custom(w.tasks.map((t, k) => (k !== ti ? t : { ...t, instructions: t.instructions.map((x, j) => (j === ii ? ins : x)) })));
  const delIns = (ti: number, ii: number) => w && w.tasks[ti].instructions.length > 1 && custom(w.tasks.map((t, k) => (k !== ti ? t : { ...t, instructions: t.instructions.filter((_, j) => j !== ii) })));
  const addIns = (ti: number) => w && custom(w.tasks.map((t, k) => (k !== ti ? t : { ...t, instructions: [...t.instructions, { op: "COMPUTE", cycles: 2, add: 0 }] })));
  const moveIns = (ti: number, from: number, to: number) => {
    if (!w || from === to) return;
    const list = [...w.tasks[ti].instructions];
    const [x] = list.splice(from, 1);
    list.splice(to > from ? to - 1 : to, 0, x);
    custom(w.tasks.map((t, k) => (k !== ti ? t : { ...t, instructions: list })));
  };
  const addTask = () => {
    if (!w) return;
    const id = Math.max(-1, ...w.tasks.map((t) => t.id)) + 1;
    custom([...w.tasks, { id, name: `T${id}`, instructions: [{ op: "COMPUTE", cycles: 2, add: 0 }], depends_on: [] }]);
  };
  const removeTask = (ti: number) => {
    if (!w || w.tasks.length <= 1) return;
    const gone = w.tasks[ti].id;
    custom(w.tasks.filter((_, i) => i !== ti).map((t) => ({ ...t, depends_on: t.depends_on.filter((d) => d !== gone) })));
  };
  // a fresh address on its own cache line, so a new value never accidentally shares a line
  const freshAddr = () => {
    const used = [...vars.keys()];
    const top = used.length ? Math.max(...used) : 0x2000;
    return (Math.floor(top / line) + 1) * line;
  };
  const changeOp = (ti: number, ii: number, op: Op) => {
    const cur = w!.tasks[ti].instructions[ii];
    const memVars = [...vars.values()].filter((v) => v.kind !== "lock");
    const lockVars = [...vars.values()].filter((v) => v.kind === "lock");
    let ins: Instruction;
    if (op === "COMPUTE") ins = { op, cycles: 2, add: 0 };
    else if (op === "BARRIER") ins = { op, barrier: 0 };
    else if (LOCK_OPS.includes(op)) ins = { op, addr: LOCK_OPS.includes(cur.op) ? cur.addr : lockVars[0]?.addr ?? freshAddr() };
    else ins = { op, addr: MEM_OPS.includes(cur.op) ? cur.addr : memVars[0]?.addr ?? freshAddr(), value: op === "WRITE" ? 1 : op === "ATOMIC_ADD" ? 1 : undefined };
    setIns(ti, ii, ins);
  };

  const sizeNow = w && SIZES.find((z) => w.tasks.length === z.tasks && w.tasks.every((t) => t.instructions.length === z.ipt))?.id;
  const shownVars = [...vars.values()].filter((v) => v.kind === "hot" || v.kind === "shared").slice(0, 4);
  const hasPrivate = [...vars.values()].some((v) => v.kind === "private");
  const near = [...vars.values()].filter((v) => v.kind === "near");
  const work = w ? w.tasks.map((t) => t.instructions.reduce((s, i) => s + (i.op === "COMPUTE" ? (i.cycles ?? 1) : 1), 0)) : [];
  const maxWork = Math.max(1, ...work);
  const selIns = w && sel ? w.tasks[sel[0]]?.instructions[sel[1]] : null;

  return (
    <div className="wm">
      <style>{CSS}</style>
      <div className="wm-head">
        <div>
          <div className="wm-title"><Boxes size={50} /><h1>{mode === "edit" ? "Edit Workload" : "Workload Builder"}</h1></div>
          {mode === "edit" && <p>Change any step in its column. Changes are checked as you go.</p>}
        </div>
        <div className="wm-acts">
          {mode === "view" ? (
            <>
              <button type="button" className="wm-btn" onClick={() => { setMode("edit"); setSel(null); }}><Pencil size={17} />Edit</button>
              <button type="button" className={`wm-btn ${showSettings ? "on" : ""}`} onClick={() => setShowSettings(!showSettings)}><Settings size={17} />Settings</button>
              <button type="button" className="wm-btn primary" disabled={!w || status?.ok === false} onClick={load}><Play size={18} fill="currentColor" />Load into Simulator</button>
            </>
          ) : (
            <>
              <button type="button" className={`wm-btn ${asText ? "on" : ""}`} onClick={() => { if (!asText && w) setText(toText(w)); setAsText(!asText); }}><Code2 size={17} />Edit as text</button>
              <button type="button" className="wm-btn" onClick={addTask} disabled={asText}><Plus size={17} />Add a core's program</button>
              <button type="button" className="wm-btn primary" onClick={() => { setMode("view"); setAsText(false); }}><Check size={18} />Done editing</button>
            </>
          )}
        </div>
      </div>

      {mode === "view" && showSettings && (
        <section className="wm-panel">
          <div className="wm-params">
            <NumField label="Programs (cores)" value={p.num_tasks ?? 4} min={1} max={64} onChange={(v) => setP({ ...p, num_tasks: v })} />
            <NumField label="Steps per program" value={p.instructions_per_task ?? 8} min={1} max={5000} onChange={(v) => setP({ ...p, instructions_per_task: v })} />
            <NumField label="Shared fraction" value={p.shared_fraction ?? 0.2} min={0} max={1} step={0.05} onChange={(v) => setP({ ...p, shared_fraction: v })} />
            <NumField label="Read ratio" value={p.read_ratio ?? 0.7} min={0} max={1} step={0.05} onChange={(v) => setP({ ...p, read_ratio: v })} />
            <SelField label="Dependencies" value={p.dependencies ?? "none"} onChange={(v) => setP({ ...p, dependencies: v })} options={[{ v: "none", label: "None" }, { v: "chain", label: "Chain" }, { v: "fork_join", label: "Fork–join" }]} />
            {cat === "false_sharing" && <label className="field">Padding<span className="row" style={{ minHeight: 42 }}><input type="checkbox" checked={!!p.padded} onChange={(e) => setP({ ...p, padded: e.target.checked })} />one value per line</span></label>}
            <button type="button" className="wm-btn primary" onClick={() => generate()}>Apply</button>
          </div>
        </section>
      )}

      {mode === "view" && (
        <section>
          <div className="wm-bar">
            <h2 className="wm-step"><span className="n">1</span>Pick a kind of work</h2>
            <div className="wm-seg" role="group" aria-label="Size">
              {SIZES.map((z) => (
                <button key={z.id} type="button" aria-pressed={sizeNow === z.id} className={sizeNow === z.id ? "on" : ""}
                  onClick={() => { const np = { ...p, num_tasks: z.tasks, instructions_per_task: z.ipt }; setP(np); generate(cat === "custom" ? "shared_memory" : cat, np); }}>
                  {z.label}
                </button>
              ))}
            </div>
          </div>
          <div className="wm-cards" role="radiogroup" aria-label="Kind of work">
            {CATS.map((c) => (
              <button key={c.id} type="button" role="radio" aria-checked={cat === c.id} className={`wm-card ${cat === c.id ? "on" : ""}`} style={{ ["--c" as string]: c.color }}
                onClick={() => { setCat(c.id); generate(c.id); }}>
                <span className="ic">{c.icon}</span><div><b>{c.name}</b><span>{c.sub}</span></div>
              </button>
            ))}
          </div>
        </section>
      )}

      {loading || !w ? <Loading label="Preparing workload…" /> : mode === "edit" && asText ? (
        <section className="wm-panel" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <span style={{ color: "#417974", fontSize: 14.5 }}>One instruction per line: COMPUTE n · READ a · WRITE a [v] · ATOMIC_ADD a k · LOCK a · UNLOCK a · BARRIER id</span>
          <textarea className="input" value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} aria-label="Workload as text" style={{ minHeight: 420 }} />
          <div><button type="button" className="wm-btn primary" onClick={parseText}><Check size={17} />Check &amp; apply</button></div>
        </section>
      ) : (
        <section className={mode === "view" ? "wm-panel" : ""}>
          {mode === "view" && <div className="wm-bar"><h2 className="wm-step"><span className="n">2</span>What each core will do</h2></div>}
          {(shownVars.length > 0 || hasPrivate || near.length > 0) && (
            <div className="wm-vars">
              {shownVars.map((v) => (
                <span key={v.addr} className="wm-var"><Chip v={v} />{v.kind === "hot" ? `shared by ${v.users}, changed by ${v.writers}` : `shared by ${v.users}, only read`}</span>
              ))}
              {near.length > 0 && <span className="wm-var"><Chip v={{ ...near[0], name: near.slice(0, 3).map((v) => v.name).join(" ") + (near.length > 3 ? " …" : "") }} />separate, but in the same cache line</span>}
              {hasPrivate && <span className="wm-var"><Chip v={{ name: "a b c", addr: 0, kind: "private", users: 1, writers: 0 }} />each core's own</span>}
            </div>
          )}

          <div className="wm-cols">
            {w.tasks.map((t, ti) => {
              const expanded = open.has(ti) || mode === "edit";
              const list = expanded ? t.instructions : t.instructions.slice(0, MAX_LINES);
              return (
                <div key={t.id} className="wm-col">
                  <div className="wm-col-h">
                    <b>Core {ti}</b>
                    {mode === "view" ? <small>{t.instructions.length} steps</small>
                      : <button type="button" className="wm-x" disabled={w.tasks.length <= 1} onClick={() => removeTask(ti)}><X size={14} />remove</button>}
                  </div>
                  {mode === "view" ? (
                    <>
                      {list.map((ins, ii) => {
                        const v = varOf(ins);
                        return (
                          <button key={ii} type="button" className={`wm-line ${sel?.[0] === ti && sel?.[1] === ii ? "on" : ""}`} onClick={() => setSel([ti, ii])}>
                            <span className="k" style={{ background: OP_COLOR[ins.op] }} />
                            <span className="op">{OP_WORD[ins.op]}</span>
                            {ins.op === "COMPUTE" ? <span>{ins.cycles} cycle{ins.cycles === 1 ? "" : "s"}</span> : ins.op === "BARRIER" ? null : <Chip v={v} />}
                            {ins.op === "WRITE" && ins.value != null && <span>= {ins.value}</span>}
                            {ins.op === "ATOMIC_ADD" && <span>+ {ins.value ?? 1}</span>}
                          </button>
                        );
                      })}
                      {t.instructions.length > MAX_LINES && (
                        <button type="button" className="wm-more" onClick={() => setOpen((o) => { const n = new Set(o); if (n.has(ti)) n.delete(ti); else n.add(ti); return n; })}>
                          {open.has(ti) ? "Show less" : `+ ${t.instructions.length - MAX_LINES} more`}
                        </button>
                      )}
                      <div className="wm-work" title="Amount of work"><span><i style={{ width: `${(work[ti] / maxWork) * 100}%` }} /></span></div>
                    </>
                  ) : (
                    <>
                      {t.instructions.map((ins, ii) => {
                        const memVars = [...vars.values()].filter((v) => (LOCK_OPS.includes(ins.op) ? v.kind === "lock" : v.kind !== "lock"));
                        return (
                          <div key={ii} className={`wm-erow ${drag?.ti === ti && drag.ii === ii ? "drag" : ""} ${over?.ti === ti && over.ii === ii ? "over" : ""}`}
                            draggable onDragStart={() => setDrag({ ti, ii })} onDragEnd={() => { setDrag(null); setOver(null); }}
                            onDragOver={(e) => { if (drag?.ti === ti) { e.preventDefault(); setOver({ ti, ii }); } }}
                            onDrop={() => { if (drag?.ti === ti) moveIns(ti, drag.ii, ii); setDrag(null); setOver(null); }}>
                            <span className="h" aria-hidden="true"><GripVertical size={15} /></span>
                            <select aria-label="Operation" value={ins.op} onChange={(e) => changeOp(ti, ii, e.target.value as Op)} style={{ color: ins.op === "WRITE" ? "#970C1B" : undefined }}>
                              {OPS.map((o) => <option key={o} value={o}>{OP_WORD[o]}</option>)}
                            </select>
                            {ins.op === "COMPUTE" && <><input type="number" min={1} aria-label="Cycles" value={ins.cycles ?? 1} onChange={(e) => setIns(ti, ii, { ...ins, cycles: Math.max(1, Number(e.target.value) || 1) })} />cycles</>}
                            {ins.op !== "COMPUTE" && ins.op !== "BARRIER" && (
                              <select aria-label="Value" value={ins.addr ?? ""} style={{ color: KIND_STYLE[varOf(ins)?.kind ?? "private"].fg }}
                                onChange={(e) => setIns(ti, ii, { ...ins, addr: e.target.value === "new" ? freshAddr() : Number(e.target.value) })}>
                                {memVars.map((v) => <option key={v.addr} value={v.addr}>{v.name}</option>)}
                                <option value="new">+ new</option>
                              </select>
                            )}
                            {ins.op === "WRITE" && <>=<input type="number" aria-label="Value written" value={ins.value ?? ""} placeholder="reg" onChange={(e) => setIns(ti, ii, { ...ins, value: e.target.value === "" ? null : Number(e.target.value) })} /></>}
                            {ins.op === "ATOMIC_ADD" && <>+<input type="number" aria-label="Amount" value={ins.value ?? 1} onChange={(e) => setIns(ti, ii, { ...ins, value: Number(e.target.value) })} /></>}
                            <button type="button" className="del" aria-label="Delete step" disabled={t.instructions.length <= 1} onClick={() => delIns(ti, ii)}><Trash2 size={15} /></button>
                          </div>
                        );
                      })}
                      <button type="button" className="wm-add" onClick={() => addIns(ti)}>+ add a step</button>
                    </>
                  )}
                </div>
              );
            })}
          </div>

          {mode === "view" && selIns && sel && (
            <div className="wm-explain">
              <span className="wm-chip" style={{ background: OP_COLOR[selIns.op], color: "#F6FBFB", borderColor: OP_COLOR[selIns.op] }}>{OP_WORD[selIns.op]}</span>
              <span><b>Core {sel[0]}, step {sel[1] + 1}.</b> {explain(selIns, varOf(selIns))}</span>
            </div>
          )}
        </section>
      )}

      {w && !loading && !(mode === "edit" && asText) && expect.length > 0 && (
        <section className={mode === "view" ? "wm-panel" : ""}>
          {mode === "view" && <div className="wm-bar"><h2 className="wm-step"><span className="n">3</span>What to expect</h2></div>}
          <div className="wm-expect">
            {expect.map((e) => <div key={e.t} className="wm-ex" style={{ ["--c" as string]: e.c }}><b>{e.t}</b>{e.d}</div>)}
          </div>
        </section>
      )}

      {status && (
        <div className={`wm-foot ${status.ok ? "ok" : "bad"}`} role="status">
          <span style={{ display: "inline-flex", gap: 10, alignItems: "center" }}>
            {status.ok ? <CheckCircle2 size={22} color="#059669" /> : <XCircle size={22} color="#DC2626" />}
            <b style={{ color: status.ok ? "#25935D" : "#DC2626" }}>{status.ok ? "Ready" : "Not valid yet"}</b>{status.msg}
          </span>
          {status.ok && mode === "view" && <span style={{ color: "#254642" }}>Next: Load into Simulator →</span>}
        </div>
      )}
    </div>
  );
}
