// Thin typed client for the CoreSync FastAPI backend.
import type { CacheSnap, Experiment, GeneratorParams, ProbeResult, ProbeState, ProcessorConfig, SimEvent, SimState, SweepRow, Transition, Workload } from "./types";

export const API_BASE = (import.meta.env.VITE_API_BASE as string | undefined) ?? "";

export class ApiError extends Error {}

async function req<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(API_BASE + path, {
      method,
      headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError("Cannot reach the CoreSync backend. Is it running on port 8000?");
  }
  if (!res.ok) {
    let msg = `${res.status} ${res.statusText}`;
    try {
      const j = await res.json();
      if (typeof j.detail === "string") msg = j.detail;
      else if (Array.isArray(j.detail))
        msg = j.detail.map((d: { loc: string[]; msg: string }) => `${d.loc.slice(1).join(".")}: ${d.msg}`).join("; ");
    } catch { /* ignore */ }
    throw new ApiError(msg);
  }
  return res.json() as Promise<T>;
}

export interface ConfigResponse {
  config: ProcessorConfig;
  warnings: string[];
  topology: { nodes: { id: string; type: string; core?: number }[]; edges: { source: string; target: string }[] };
}
export interface WorkloadResponse { workload: Workload; text: string; warnings: string[] }

export const api = {
  getConfig: () => req<ConfigResponse>("GET", "/api/config"),
  putConfig: (c: ProcessorConfig) => req<ConfigResponse>("PUT", "/api/config", c),
  validateConfig: (c: ProcessorConfig) => req<ConfigResponse>("POST", "/api/config/validate", c),

  categories: () => req<{ id: string; description: string }[]>("GET", "/api/workloads/categories"),
  generate: (p: Partial<GeneratorParams>) => req<WorkloadResponse>("POST", "/api/workloads/generate", p),
  parse: (text: string, name: string) => req<WorkloadResponse>("POST", "/api/workloads/parse", { text, name }),
  getWorkload: () => req<WorkloadResponse>("GET", "/api/workload"),
  putWorkload: (w: Workload) => req<WorkloadResponse>("PUT", "/api/workload", w),

  init: (body: { config?: ProcessorConfig; workload?: Workload }) => req<SimState>("POST", "/api/simulation/init", body),
  run: (speed?: number) => req<SimState>("POST", "/api/simulation/run", { speed }),
  pause: () => req<SimState>("POST", "/api/simulation/pause"),
  resume: () => req<SimState>("POST", "/api/simulation/resume"),
  step: (mode: "cycle" | "event", count = 1) => req<SimState>("POST", "/api/simulation/step", { mode, count }),
  runTo: (cycle: number) => req<SimState>("POST", "/api/simulation/run-to", { cycle }),
  complete: () => req<SimState>("POST", "/api/simulation/complete"),
  reset: () => req<SimState>("POST", "/api/simulation/reset"),
  setSpeed: (speed: number) => req<{ speed: number }>("PUT", "/api/simulation/speed", { speed }),
  state: () => req<SimState>("GET", "/api/simulation/state"),

  events: (q: Record<string, string | number | boolean | undefined>) => {
    const p = new URLSearchParams();
    Object.entries(q).forEach(([k, v]) => v !== undefined && v !== "" && p.set(k, String(v)));
    return req<{ total: number; recorded: number; dropped: number; events: SimEvent[] }>("GET", `/api/simulation/events?${p}`);
  },
  event: (id: number) => req<{ event: SimEvent; components: string[]; same_cycle: SimEvent[] }>("GET", `/api/simulation/events/${id}`),
  core: (id: number) => req<Record<string, unknown>>("GET", `/api/cores/${id}`),
  cache: (name: string, includeInvalid = false) => req<CacheSnap>("GET", `/api/caches/${name}?include_invalid=${includeInvalid}`),
  cacheLine: (address: number) => req<{
    address: number; l1: { cache: string; state: string; data: number[] | null; base: number }[];
    l2: { present: boolean; dirty: boolean; data: number[] | null }; memory_value: number; coherent_value: number; history: SimEvent[];
  }>("GET", `/api/cache-line?address=${address}`),
  memory: () => req<{ latency: number; reads: number; writes: number; words: { addr: number; value: number }[]; history: { cycle: number; op: string; base: number; core: number | null }[] }>("GET", "/api/memory"),
  timeline: () => req<{
    cycle: number; policy: string; cores: { core: number; segments: [number, number, string, number | null][] }[];
    tasks: { task: number; core: number; start: number; end: number | null; instructions: number }[];
    plan: Record<string, number[]>; assignment: Record<string, number>;
  }>("GET", "/api/simulation/timeline"),
  accessHistory: (limit = 500) => req<{ accesses: { cycle: number; core: number; task: number; op: string; addr: number; outcome: string; latency: number }[] }>("GET", `/api/simulation/access-history?limit=${limit}`),
  protocol: (name: string) => req<{ name: string; states: string[]; transitions: Transition[] }>("GET", `/api/protocols/${name}`),

  syncLab: (body: Record<string, unknown>) => req<Record<string, any>>("POST", "/api/sync-lab", body),
  sweep: (body: Record<string, unknown>) => req<{ sweep: string; rows: SweepRow[] }>("POST", "/api/analysis/sweep", body),

  experiments: () => req<Experiment[]>("GET", "/api/experiments"),
  saveExperiment: (name: string, notes: string) => req<Experiment>("POST", "/api/experiments", { name, notes }),
  deleteExperiment: (id: string) => req<{ deleted: string }>("DELETE", `/api/experiments/${id}`),
  loadExperiment: (id: string) => req<SimState>("POST", `/api/experiments/${id}/load`),
  duplicateExperiment: (id: string) => req<Experiment>("POST", `/api/experiments/${id}/duplicate`),
  probeReset: (protocol?: string, num_cores?: number) => req<ProbeState>("POST", "/api/probe/reset", { protocol, num_cores }),
  probeAccess: (core: number, op: "read" | "write", address: number, value?: number) => req<ProbeResult>("POST", "/api/probe/access", { core, op, address, value }),
  probeState: (address?: number) => req<ProbeState>("GET", `/api/probe/state${address !== undefined ? `?address=${address}` : ""}`),
  probeCache: (name: string, includeInvalid = false) => req<CacheSnap>("GET", `/api/probe/cache/${name}?include_invalid=${includeInvalid}`),
  probeTransitions: () => req<Record<string, number>>("GET", "/api/probe/transitions"),
  compare: (ids: string[]) => req<{ experiments: Experiment[] }>("POST", "/api/experiments/compare", { ids }),
};

export const hex = (n: number | null | undefined) => (n === null || n === undefined ? "—" : "0x" + n.toString(16).padStart(4, "0"));
export const parseAddr = (s: string): number | null => {
  const t = s.trim().toLowerCase();
  if (!t) return null;
  const v = t.startsWith("0x") ? parseInt(t, 16) : parseInt(t, 10);
  return Number.isFinite(v) && v >= 0 ? v : null;
};
export const fmt = (n: number | null | undefined, d = 1) =>
  n === null || n === undefined || Number.isNaN(n) ? "—" : Number.isInteger(n) ? n.toLocaleString() : n.toFixed(d);
