// Processor topology with React Flow, styled like the design. Structure comes
// from the backend configuration. Live text and flashes come only from backend
// state and from the events of the latest WebSocket batch.
import { Background, Handle, Position, ReactFlow, type Edge, type Node, type NodeProps, type ReactFlowInstance } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { Cpu } from "lucide-react";
import { useEffect, useMemo, useRef } from "react";
import { hex } from "../api";
import type { ProcessorConfig, SimEvent, SimState } from "../types";

type HwData = { kind: string; title: string; lines: string[]; chip?: string; fx?: string; fxKey?: number; sel?: boolean; active?: boolean; color?: string; width: number };

const kb = (b: number) => (b >= 1024 ? `${b / 1024} KB` : `${b} B`);

function HwNode({ data }: NodeProps<Node<HwData>>) {
  const cls = `hwn ${data.kind === "bus" ? "bus" : data.kind === "l2" ? "l2" : data.kind === "memory" ? "mem" : data.kind === "coherence" ? "coh" : ""} ${data.sel ? "sel" : ""} ${data.active ? "active" : ""}`;
  return (
    <div key={data.fxKey} className={`${cls} ${data.fx ?? ""}`} style={{ width: data.width, ...(data.color ? { borderColor: data.color, boxShadow: `0 0 18px ${data.color}66` } : {}) }}>
      <Handle type="target" position={Position.Top} />
      <div className="t" style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 6 }}>
        {data.kind === "core" && <Cpu size={16} color={data.color ?? "#0D9488"} />}{data.title}
        {data.chip && <span className={`st ${data.chip}`} style={{ marginLeft: 4 }}>{data.chip}</span>}
      </div>
      {data.lines.map((l, i) => <div className="s" key={i} style={i === 0 && data.kind === "core" ? { color: data.color, fontWeight: 800, letterSpacing: ".03em" } : undefined}>{l}</div>)}
      <Handle type="source" position={Position.Bottom} />
    </div>
  );
}

const nodeTypes = { hw: HwNode };
const COL = 190;

/** Map the latest batch of events to a flash effect per component. */
export function effectsFor(events: SimEvent[]): Record<string, string> {
  const fx: Record<string, string> = {};
  for (const e of events) {
    const l1 = e.core !== null ? `l1-${e.core}` : "";
    if (e.type === "L1_HIT") fx[l1] = "fx-hit";
    else if (e.type === "L1_MISS") fx[l1] = "fx-miss";
    else if (e.type === "INVALIDATION" || e.type === "BACK_INVALIDATION") fx[l1] = "fx-inv";
    else if (e.type === "BUS_TRANSACTION" || e.type === "C2C_TRANSFER") { fx.bus = "fx-bus"; fx.coherence = "fx-inv"; }
    else if (e.type === "L2_HIT" || e.type === "L2_MISS") fx.l2 = e.type === "L2_HIT" ? "fx-hit" : "fx-miss";
    else if (e.type === "MEM_READ" || e.type === "MEM_WRITE") fx.memory = "fx-hit";
  }
  return fx;
}

export function Architecture({ config, state, highlight = [], onSelect, height = 560, fx = {}, fxKey = 0, selected, lastLine }: {
  config: ProcessorConfig; state?: SimState | null; highlight?: string[]; onSelect?: (id: string) => void; height?: number;
  fx?: Record<string, string>; fxKey?: number; selected?: string; lastLine?: Record<number, { s: string; a: number }>;
}) {
  const { nodes, edges } = useMemo(() => {
    const n = config.num_cores;
    const width = Math.max(n * COL, 3 * COL);
    const x0 = (width - n * COL) / 2;
    const nodes: Node<HwData>[] = [];
    const edges: Edge[] = [];
    const busOwner = state?.bus.busy ? state.bus.owner : null;
    const hl = (id: string) => highlight.includes(id) || selected === id;
    const statusColor = (s?: string) => (s === "busy" ? "#0D9488" : s === "waiting" ? "#D97706" : s === "idle" || s === "done" ? "#74B4AE" : undefined);
    for (let i = 0; i < n; i++) {
      const c = state?.cores[i];
      const word = c ? (c.status === "busy" ? (c.activity === "compute" ? "EXECUTE" : "ACCESS") : c.status === "waiting" ? (c.activity === "stall" ? "MEM WAIT" : c.activity === "bus_wait" ? "BUS WAIT" : "WAIT") : "IDLE") : "";
      nodes.push({
        id: `core-${i}`, type: "hw", position: { x: x0 + i * COL, y: 0 },
        data: { kind: "core", title: `Core ${i}`, width: 160, sel: hl(`core-${i}`), color: statusColor(c?.status),
          lines: c ? [word, c.instruction ?? "—", c.task !== null ? `T${c.task} · pc ${c.pc}/${c.task_length}` : c.reason] : ["in-order", "1 acc register"] },
      });
      const ll = lastLine?.[i];
      nodes.push({
        id: `l1-${i}`, type: "hw", position: { x: x0 + i * COL, y: 132 },
        data: { kind: "l1", title: "L1 Cache", width: 160, sel: hl(`l1-${i}`), fx: fx[`l1-${i}`], fxKey, chip: ll?.s,
          lines: c ? [ll ? `${hex(ll.a)}` : `${kb(config.l1.size_bytes)} · ${config.l1.associativity}-way`, `hit ${c.l1.hit_rate.toFixed(0)}% · ${c.l1.hits}/${c.l1.hits + c.l1.misses}`]
            : [`${kb(config.l1.size_bytes)} · ${config.l1.associativity}-way`, `${config.l1.line_size} B · ${config.l1.latency} cyc`] },
      });
      edges.push({ id: `e-c${i}`, source: `core-${i}`, target: `l1-${i}`, style: { stroke: statusColor(c?.status) ?? "#0D9488", strokeWidth: 2 } });
      edges.push({ id: `e-l${i}`, source: `l1-${i}`, target: "bus", animated: busOwner === i,
        style: { stroke: busOwner === i ? "#0D9488" : "rgba(13,148,136,0.45)", strokeWidth: busOwner === i ? 3 : 2, filter: busOwner === i ? "drop-shadow(0 0 4px #0D9488)" : undefined } });
    }
    const q = state?.bus.queue ?? [];
    nodes.push({
      id: "bus", type: "hw", position: { x: 0, y: 262 },
      data: { kind: "bus", title: "Shared Snooping Bus", width, sel: hl("bus"), active: !!state?.bus.busy, fx: fx.bus, fxKey,
        lines: [state?.bus.busy ? `${state.bus.op} ${hex(state.bus.addr)} · core ${state.bus.owner} · until ${state.bus.busy_until}${q.length ? ` · queue ${q.map((x) => "C" + x.core).join(" ")}` : ""}`
          : `${q.length ? `queue ${q.map((x) => "C" + x.core).join(" ")}` : "idle"} · ${config.bus_delay} cycles / phase`] },
    });
    const mid = width / 2;
    nodes.push({
      id: "coherence", type: "hw", position: { x: mid - 130 - 40 - 210, y: 360 }, data: { kind: "coherence", title: "Coherence Manager", width: 200, sel: hl("coherence"), fx: fx.coherence, fxKey,
        lines: state ? [`${config.protocol} · ${state.metrics.invalidations} inval`, `${state.metrics.c2c_transfers} cache-to-cache`] : [`${config.protocol} snooping`, "tracks every L1 copy"] },
    });
    nodes.push({
      id: "l2", type: "hw", position: { x: mid - 130, y: 360 }, data: { kind: "l2", title: "Shared L2 Cache", width: 260, sel: hl("l2"), fx: fx.l2, fxKey,
        lines: state ? [`${kb(config.l2.size_bytes)} · ${config.l2.latency} cyc · inclusive`, `hit ${state.metrics.l2_hit_rate.toFixed(0)}% · ${state.l2.hits}/${state.l2.hits + state.l2.misses}`]
          : [`${kb(config.l2.size_bytes)} · ${config.l2.associativity}-way`, `${config.l2.latency} cycles · inclusive`] },
    });
    nodes.push({
      id: "memory", type: "hw", position: { x: mid - 110, y: 470 }, data: { kind: "memory", title: "Main Memory", width: 220, sel: hl("memory"), fx: fx.memory, fxKey,
        lines: state ? [`${state.memory.reads} reads · ${state.memory.writes} writes`, `${config.memory_latency} cycles`] : [`${config.memory_latency} cycles`, `${config.memory_occupancy} cyc / block`] },
    });
    edges.push({ id: "e-bc", source: "bus", target: "coherence", style: { stroke: "#A21CAF", strokeWidth: 2 } });
    edges.push({ id: "e-bl2", source: "bus", target: "l2", style: { stroke: "#6D28D9", strokeWidth: 2 } });
    edges.push({ id: "e-l2m", source: "l2", target: "memory", style: { stroke: "#059669", strokeWidth: 2 } });
    return { nodes, edges };
  }, [config, state, highlight, fx, fxKey, selected, lastLine]);

  const rfRef = useRef<ReactFlowInstance<Node<HwData>> | null>(null);
  useEffect(() => {
    let t: number | undefined;
    const refit = () => { window.clearTimeout(t); t = window.setTimeout(() => rfRef.current?.fitView({ padding: 0.06 }), 120); };
    window.addEventListener("resize", refit);
    return () => { window.removeEventListener("resize", refit); window.clearTimeout(t); };
  }, []);
  return (
    <div className="grid-bg" style={{ height, overflow: "hidden" }}>
      <ReactFlow key={config.num_cores} nodes={nodes} edges={edges} nodeTypes={nodeTypes} fitView fitViewOptions={{ padding: 0.08 }}
        nodesDraggable={false} nodesConnectable={false} elementsSelectable={false} zoomOnScroll={false} panOnDrag={false} preventScrolling={false}
        onNodeClick={(_, nd) => onSelect?.(nd.id)} proOptions={{ hideAttribution: true }} minZoom={0.3} maxZoom={1.25}
        onInit={(rf: ReactFlowInstance<Node<HwData>>) => { rfRef.current = rf; window.setTimeout(() => rf.fitView({ padding: 0.06 }), 60); }}>
        <Background color="transparent" />
      </ReactFlow>
    </div>
  );
}
