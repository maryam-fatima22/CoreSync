import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { SERIES } from "./ui";

const tip = { background: "#FEFFFE", border: "1px solid #0D9488", borderRadius: 10, fontSize: 13.5, color: "#172B29" };
const axis = { stroke: "rgba(13,148,136,0.3)", tick: { fill: "#294D4A", fontSize: 13 }, tickLine: false };
const num = (v: unknown) => (typeof v === "number" ? (Number.isInteger(v) ? v.toLocaleString() : v.toFixed(2)) : String(v));

export interface SeriesDef { key: string; name: string; color?: string; dashed?: boolean }

export function LinesChart({ data, x, series, height = 300, unit }: { data: object[]; x: string; series: SeriesDef[]; height?: number; unit?: string }) {
  return (
    <ResponsiveContainer width="100%" height={height}>
      <LineChart data={data} margin={{ top: 16, right: 20, left: 0, bottom: 4 }}>
        <CartesianGrid stroke="rgba(13,148,136,0.1)" vertical={false} />
        <XAxis dataKey={x} {...axis} />
        <YAxis {...axis} unit={unit} width={60} />
        <Tooltip contentStyle={tip} formatter={num} />
        {series.length > 1 && <Legend wrapperStyle={{ fontSize: 13.5, color: "#294D4A" }} />}
        {series.map((s, i) => (
          <Line key={s.key} type="linear" dataKey={s.key} name={s.name} stroke={s.color ?? SERIES[i % 6]} strokeWidth={s.dashed ? 2 : 3}
            strokeDasharray={s.dashed ? "7 6" : undefined} dot={s.dashed ? false : { r: 6, strokeWidth: 3, stroke: "#F6FBFB", fill: s.color ?? SERIES[i % 6] }}
            isAnimationActive={false} style={s.dashed ? undefined : { filter: `drop-shadow(0 0 6px ${s.color ?? SERIES[i % 6]})` }} />
        ))}
      </LineChart>
    </ResponsiveContainer>
  );
}

export function BarsChart({ data, x, series, height = 280, unit, stacked }: { data: object[]; x: string; series: SeriesDef[]; height?: number; unit?: string; stacked?: boolean }) {
  return (
    <ResponsiveContainer width="100%" height={height}>
      <BarChart data={data} margin={{ top: 16, right: 16, left: 0, bottom: 4 }} barGap={3}>
        <CartesianGrid stroke="rgba(13,148,136,0.1)" vertical={false} />
        <XAxis dataKey={x} {...axis} interval={0} />
        <YAxis {...axis} unit={unit} width={60} />
        <Tooltip contentStyle={tip} cursor={{ fill: "rgba(13,148,136,0.06)" }} formatter={num} />
        {series.length > 1 && <Legend wrapperStyle={{ fontSize: 13.5, color: "#294D4A" }} />}
        {series.map((s, i) => (
          <Bar key={s.key} dataKey={s.key} name={s.name} fill={s.color ?? SERIES[i % 6]} radius={stacked ? 0 : [5, 5, 0, 0]} maxBarSize={52}
            stackId={stacked ? "a" : undefined} stroke="#F6FBFB" strokeWidth={stacked ? 1 : 0} isAnimationActive={false} />
        ))}
      </BarChart>
    </ResponsiveContainer>
  );
}
