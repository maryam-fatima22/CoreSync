import { useMemo, useState } from "react";
import { fmt } from "../api";
import { Architecture, effectsFor } from "../components/Architecture";
import { ComponentInspector, EventDetail, EventRow, RunBadge, Transport } from "../components/sim";
import { Drawer, Empty, PageHead, Seg, StateChip } from "../components/ui";
import { explain, INTERESTING } from "../explain";
import { useSim } from "../store";
import type { SimEvent } from "../types";

const FILTERS = [{ v: "all", label: "All" }, { v: "cache", label: "Cache" }, { v: "bus", label: "Bus" }, { v: "coherence", label: "Coherence" }, { v: "sync", label: "Sync" }];

export default function Live() {
  const { state, config, events, batch, highlight, selectedEvent, selectEvent, learning } = useSim();
  const [inspect, setInspect] = useState<string | null>(null);
  const [detail, setDetail] = useState<SimEvent | null>(null);
  const [filter, setFilter] = useState("all");

  const fx = useMemo(() => effectsFor(batch.events), [batch]);
  const lastLine = useMemo(() => {
    const m: Record<number, { s: string; a: number }> = {};
    for (const e of events) {
      if (e.core === null || e.address === null) continue;
      if (e.type === "STATE_TRANSITION" || e.type === "INVALIDATION" || e.type === "SNOOP" || e.type === "BACK_INVALIDATION") m[e.core] = { s: e.new_state ?? "I", a: e.address };
      else if (e.type === "L1_HIT" && e.new_state) m[e.core] = { s: e.new_state, a: e.address - (e.address % (config?.l1.line_size ?? 32)) };
    }
    return m;
  }, [events, config]);
  const focus = useMemo(() => {
    if (selectedEvent) return selectedEvent;
    for (let i = events.length - 1; i >= 0 && i > events.length - 200; i--) if (INTERESTING.has(events[i].type)) return events[i];
    return null;
  }, [events, selectedEvent]);

  if (!state || !config) return <Empty><div className="spinner" />Connecting…</Empty>;
  const list = (filter === "all" ? events : events.filter((e) => e.category === filter)).slice(-120).reverse();
  const x = focus ? explain(focus) : null;
  const m = state.metrics;

  return (
    <>
      <PageHead title="Live Simulation" >
        <RunBadge />
      </PageHead>
      {state.error && <div className="banner error">{state.error}</div>}
      {state.warnings.map((w) => <div key={w} className="banner warn">{w}</div>)}

      <div className="cols" style={{ flex: 1 }}>
        <section style={{ flex: "999 1 620px" }} aria-label="Processor in action">
          <Architecture config={config} state={state} fx={fx} fxKey={batch.id} highlight={highlight} onSelect={setInspect} lastLine={lastLine} height={600} />
          <div className="row wrap" style={{ marginTop: 12, gap: 10 }}>
            {[["Bus transactions", m.bus_transactions], ["Invalidations", m.invalidations], ["Cache-to-cache", m.c2c_transfers], ["Writebacks", m.writebacks], ["L1 hit rate", `${fmt(m.l1_hit_rate, 0)}%`], ["Bus wait", m.bus_wait_cycles]].map(([k, v]) => (
              <span key={k as string} className="chip" style={{ minHeight: 34 }}>{k} <b className="mono" style={{ color: "var(--t1)" }}>{typeof v === "number" ? fmt(v) : v}</b></span>
            ))}
          </div>
        </section>

        <aside className="col" style={{ flex: "1 1 330px", maxWidth: 420, gap: 14 }}>
          {learning && (
            <section className="panel violet col" style={{ gap: 8 }} aria-live="polite">
              <div className="row" style={{ justifyContent: "space-between" }}>
                <span className="eyebrow" style={{ color: "#400C97" }}>Learning mode · {selectedEvent ? "selected event" : "what just happened"}</span>
                {focus && <span className="label mono">cycle {focus.cycle}</span>}
              </div>
              {x && focus ? (
                <>
                  <div style={{ fontSize: 17, fontWeight: 700, lineHeight: 1.35 }} key={focus.id} className="fadeup">{x.headline}</div>
                  {x.body && <div style={{ fontSize: 15, color: "var(--t2)", lineHeight: 1.5 }}>{x.body}</div>}
                  {x.why && <div style={{ fontSize: 14.5, color: "#320C97", lineHeight: 1.5 }}><b>Why it matters: </b>{x.why}</div>}
                  <div className="row wrap" style={{ gap: 6 }}>{x.tags.filter(Boolean).map((t) => <span key={t} className="chip">{t}</span>)}
                    {focus.prev_state && focus.new_state && <span className="row" style={{ gap: 4 }}><StateChip s={focus.prev_state} />→<StateChip s={focus.new_state} /></span>}</div>
                  <button type="button" className="btn ghost sm" style={{ alignSelf: "flex-start" }} onClick={() => setDetail(focus)}>All event details</button>
                </>
              ) : <div style={{ fontSize: 15, color: "var(--t2)" }}>Press Run or Step and I'll explain each important event in plain words.</div>}
            </section>
          )}
          <section className="panel col" style={{ flex: 1, gap: 8, padding: 16, minHeight: 360 }}>
            <div className="secttl">Event Stream</div>
            <Seg label="Filter events" options={FILTERS} value={filter} onChange={setFilter} />
            <div className="scroll col" style={{ gap: 2, maxHeight: learning ? 420 : 640 }}>
              {list.length === 0 ? <Empty>No events yet. Press Run, or step one event at a time.</Empty> :
                list.map((e) => <EventRow key={e.id} e={e} selected={selectedEvent?.id === e.id} onClick={() => selectEvent(selectedEvent?.id === e.id ? null : e)} />)}
            </div>
            {selectedEvent && <div className="label">Highlighted on the processor: {highlight.join(", ") || "—"}</div>}
          </section>
        </aside>
      </div>
      <Transport />
      {inspect && <ComponentInspector id={inspect} onClose={() => setInspect(null)} />}
      {detail && <Drawer title={`Event #${detail.id}`} onClose={() => setDetail(null)}><EventDetail e={detail} /></Drawer>}
    </>
  );
}
