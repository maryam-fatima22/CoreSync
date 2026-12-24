// Live simulation store: one WebSocket to the backend. Every number the UI
// shows comes from here or from REST calls; the frontend never simulates.
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { API_BASE, api, ApiError } from "./api";
import type { ProcessorConfig, SimEvent, SimState } from "./types";

const MAX_EVENTS = 3000;

export interface Sample { cycle: number; utilization: number; l1_hit_rate: number; bus_transactions: number; coherence_messages: number }

interface Store {
  state: SimState | null;
  events: SimEvent[];
  batch: { id: number; events: SimEvent[] };   // events from the latest update (drives animations)
  config: ProcessorConfig | null;
  connected: boolean;
  error: string | null;
  notice: string | null;
  selectedEvent: SimEvent | null;
  highlight: string[];
  learning: boolean;
  setLearning: (v: boolean) => void;
  setError: (e: string | null) => void;
  notify: (m: string) => void;
  selectEvent: (e: SimEvent | null) => void;
  refreshConfig: () => Promise<void>;
  setConfig: (c: ProcessorConfig) => void;
  call: <T>(fn: () => Promise<T>) => Promise<T | undefined>;
  revision: number;
  history: Sample[];
}

const Ctx = createContext<Store | null>(null);

function wsUrl() {
  const base = API_BASE || window.location.origin;
  return base.replace(/^http/, "ws") + "/ws";
}

const load = (k: string, d: boolean) => {
  try { const v = localStorage.getItem(k); return v === null ? d : v === "1"; } catch { return d; }
};

export function SimProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<SimState | null>(null);
  const [events, setEvents] = useState<SimEvent[]>([]);
  const [batch, setBatch] = useState<{ id: number; events: SimEvent[] }>({ id: 0, events: [] });
  const [config, setConfig] = useState<ProcessorConfig | null>(null);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selectedEvent, setSelectedEvent] = useState<SimEvent | null>(null);
  const [highlight, setHighlight] = useState<string[]>([]);
  const [revision, setRevision] = useState(0);
  const [history, setHistory] = useState<Sample[]>([]);
  const [learning, setLearningState] = useState(() => load("coresync.learning", true));
  const wsRef = useRef<WebSocket | null>(null);
  const noticeTimer = useRef<number | undefined>(undefined);

  const setLearning = (v: boolean) => {
    setLearningState(v);
    try { localStorage.setItem("coresync.learning", v ? "1" : "0"); } catch { /* storage unavailable */ }
  };
  const notify = useCallback((m: string) => {
    setNotice(m);
    window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(null), 3200);
  }, []);

  const refreshConfig = useCallback(async () => {
    try { setConfig((await api.getConfig()).config); } catch (e) { setError((e as Error).message); }
  }, []);

  useEffect(() => {
    let closed = false;
    let retry: number | undefined;
    const connect = () => {
      const ws = new WebSocket(wsUrl());
      wsRef.current = ws;
      ws.onopen = () => { setConnected(true); setError(null); refreshConfig(); };
      ws.onclose = () => { setConnected(false); if (!closed) retry = window.setTimeout(connect, 1500); };
      ws.onerror = () => ws.close();
      ws.onmessage = (m) => {
        const msg = JSON.parse(m.data);
        if (msg.type !== "update") return;
        const st = msg.state as SimState;
        setState(st);
        const sample: Sample = { cycle: st.end_cycle ?? st.cycle, utilization: st.metrics.cpu_utilization, l1_hit_rate: st.metrics.l1_hit_rate,
          bus_transactions: st.metrics.bus_transactions, coherence_messages: st.metrics.coherence_messages };
        setHistory((h) => (msg.reset ? [sample] : h.length && h[h.length - 1].cycle === sample.cycle ? h : [...h, sample].slice(-400)));
        setBatch((b) => ({ id: b.id + 1, events: msg.reset ? [] : msg.events.slice(-60) }));
        if (msg.reset) {
          setEvents(msg.events);
          setSelectedEvent(null);
          setHighlight([]);
          setRevision((r) => r + 1);
          refreshConfig();
        } else if (msg.events.length) {
          setEvents((prev) => {
            const next = prev.concat(msg.events);
            return next.length > MAX_EVENTS ? next.slice(next.length - MAX_EVENTS) : next;
          });
        }
      };
    };
    connect();
    const ping = window.setInterval(() => wsRef.current?.readyState === 1 && wsRef.current.send("ping"), 20000);
    return () => { closed = true; window.clearTimeout(retry); window.clearInterval(ping); wsRef.current?.close(); };
  }, [refreshConfig]);

  const selectEvent = useCallback(async (e: SimEvent | null) => {
    setSelectedEvent(e);
    if (!e) return setHighlight([]);
    try { setHighlight((await api.event(e.id)).components); } catch { setHighlight([]); }
  }, []);

  const call = useCallback(async <T,>(fn: () => Promise<T>) => {
    try {
      const r = await fn();
      setError(null);
      return r;
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
      return undefined;
    }
  }, []);

  return (
    <Ctx.Provider value={{ state, events, batch, config, connected, error, notice, selectedEvent, highlight, learning, setLearning, setError, notify,
      selectEvent, refreshConfig, setConfig, call, revision, history }}>
      {children}
    </Ctx.Provider>
  );
}

export function useSim() {
  const s = useContext(Ctx);
  if (!s) throw new Error("useSim outside provider");
  return s;
}
