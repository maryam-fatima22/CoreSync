import { HelpCircle, X } from "lucide-react";
import { Fragment, useEffect, type ReactNode } from "react";
import { GLOSSARY } from "../glossary";

export function Tip({ text, children }: { text: string; children?: ReactNode }) {
  return (
    <span className="tipwrap" tabIndex={0}>
      {children ?? <HelpCircle size={15} className="muted" aria-label="More info" />}
      <span className="tip" role="tooltip">{text}</span>
    </span>
  );
}

/** A glossary term with a hover/focus explanation. */
export function Term({ k, children }: { k: string; children?: ReactNode }) {
  const t = GLOSSARY[k];
  if (!t) return <>{children ?? k}</>;
  return <Tip text={t}><span className="term">{children ?? k}</span></Tip>;
}

export function PageHead({ title, sub, children }: { title: string; sub?: ReactNode; children?: ReactNode }) {
  return (
    <div className="topbar">
      <div className="grow">
        <h1 className="title">{title}</h1>
        {sub && <p className="subtitle">{sub}</p>}
      </div>
      {children && <div className="row wrap">{children}</div>}
    </div>
  );
}

export function Kpi({ value, label, color, tip }: { value: ReactNode; label: ReactNode; color?: string; tip?: string }) {
  return (
    <div className="kpi" style={color ? { borderColor: color + "88", boxShadow: `0 0 18px ${color}22` } : undefined}>
      <b style={color ? { color } : undefined}>{value}</b>
      <span className="row" style={{ gap: 6 }}>{label}{tip && <Tip text={tip} />}</span>
    </div>
  );
}

export function StateChip({ s, big }: { s: string; big?: boolean }) {
  return <span className={`st ${s}`} title={GLOSSARY[s] ?? s} style={big ? { minWidth: 34, height: 30, fontSize: 15 } : undefined}>{s}</span>;
}

export function Tabs<T extends string>({ tabs, value, onChange, label }: { tabs: { id: T; label: string }[]; value: T; onChange: (t: T) => void; label?: string }) {
  return (
    <div className="ptabs" role="tablist" aria-label={label}>
      {tabs.map((t) => (
        <button key={t.id} type="button" role="tab" aria-selected={value === t.id} className={`ptab ${value === t.id ? "on" : ""}`} onClick={() => onChange(t.id)}>{t.label}</button>
      ))}
    </div>
  );
}

export function Seg<T extends string | number>({ options, value, onChange, label, full }: { options: { v: T; label: string }[]; value: T; onChange: (v: T) => void; label?: string; full?: boolean }) {
  return (
    <div className="seg" role="group" aria-label={label} style={full ? { width: "100%" } : undefined}>
      {options.map((o) => (
        <button key={String(o.v)} type="button" aria-pressed={o.v === value} className={o.v === value ? "on" : ""} style={full ? { flex: 1 } : undefined} onClick={() => onChange(o.v)}>{o.label}</button>
      ))}
    </div>
  );
}

export function NumField({ label, value, onChange, min, max, step, hint }: { label: ReactNode; value: number; onChange: (v: number) => void; min?: number; max?: number; step?: number; hint?: string }) {
  return (
    <label className="field">
      {label}
      <input className="input mono" type="number" value={value} min={min} max={max} step={step ?? 1}
        onChange={(e) => { const v = Number(e.target.value); if (!Number.isNaN(v)) onChange(v); }} />
      {hint && <span className="label">{hint}</span>}
    </label>
  );
}

export function SelField<T extends string | number>({ label, value, onChange, options }: { label: ReactNode; value: T; onChange: (v: T) => void; options: { v: T; label: string }[] }) {
  return (
    <label className="field">
      {label}
      <select className="input" value={String(value)} onChange={(e) => { const o = options.find((x) => String(x.v) === e.target.value); if (o) onChange(o.v); }}>
        {options.map((o) => <option key={String(o.v)} value={String(o.v)}>{o.label}</option>)}
      </select>
    </label>
  );
}

export function Drawer({ title, onClose, children }: { title: ReactNode; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  return (
    <aside className="drawer" role="dialog" aria-label={typeof title === "string" ? title : "Inspector"}>
      <div className="row" style={{ justifyContent: "space-between", marginBottom: 16 }}>
        <div className="h2">{title}</div>
        <button type="button" className="btn icon ghost" onClick={onClose} aria-label="Close inspector"><X size={18} /></button>
      </div>
      {children}
    </aside>
  );
}

export function Empty({ icon, children, action }: { icon?: ReactNode; children: ReactNode; action?: ReactNode }) {
  return <div className="empty">{icon}<div>{children}</div>{action}</div>;
}

export function Loading({ label = "Simulating…" }: { label?: string }) {
  return <div className="empty"><div className="spinner" /><div>{label}</div></div>;
}

export function KV({ rows }: { rows: [string, ReactNode][] }) {
  return <dl className="kv">{rows.map(([k, v]) => <Fragment key={k}><dt>{k}</dt><dd>{v}</dd></Fragment>)}</dl>;
}

export const ACTIVITY_LABEL: Record<string, string> = {
  compute: "Compute", cache: "L1 hit service", stall: "Memory stall", bus_wait: "Bus wait",
  lock_wait: "Lock wait", barrier_wait: "Barrier wait", dependency_wait: "Dependency wait", idle: "Idle",
};
export const ACT_HEX: Record<string, string> = {
  compute: "#2563EB", cache: "#0D9488", stall: "#D97706", bus_wait: "#DC2626", lock_wait: "#A21CAF",
  barrier_wait: "#6D28D9", dependency_wait: "#529891", idle: "#E8EEEE",
};
export const SERIES = ["#0D9488", "#6D28D9", "#059669", "#D97706", "#DC2626", "#2563EB"];
export const CORE_COLOR = ["#0D9488", "#D97706", "#6D28D9", "#DC2626", "#059669", "#2563EB", "#A21CAF", "#0F766E"];
export const STATUS_BADGE: Record<string, string> = { ready: "info", running: "ok", completed: "ok", deadlock: "bad", error: "bad" };
