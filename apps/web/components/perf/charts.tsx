"use client";

// Settings → Performance's charts (ADR-071): days along the bottom, one scale each. Status
// colors (good, warning, critical) are the theme's success, warning and danger; series take the
// validated categorical slots in order (globals.css).

import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { FORMAT, type Status, type Unit } from "@/lib/perf-series";

export const STATUS_COLOR: Record<Status, string> = {
  good: "var(--success)",
  warning: "var(--warning)",
  critical: "var(--danger)",
};

export interface Ref {
  y: number;
  label: string;
  tone: Status;
}

export interface Series {
  key: string;
  label: string;
  color: string;
}

const axis = {
  fontSize: 11,
  stroke: "var(--muted-foreground)",
  tickLine: false,
  axisLine: false,
} as const;
const tooltip = {
  contentStyle: {
    background: "var(--popover)",
    border: "1px solid var(--border)",
    borderRadius: 8,
    color: "var(--popover-foreground)",
    fontSize: 12,
  },
  cursor: { fill: "var(--muted)", opacity: 0.4 },
};
/** The scale's numbers, short (the card's title names the unit); milliseconds as seconds. */
const tickOf = (unit: Unit) => (v: number) =>
  unit === "ms"
    ? `${Number((v / 1000).toFixed(1))}s`
    : Math.abs(v) >= 100
      ? v.toFixed(0)
      : String(Number(v.toFixed(2)));
/** A round top for the scale: 1, 2, 2.5 or 5 times a power of ten. */
const niceCeil = (x: number) => {
  if (x <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(x));
  return [1, 2, 2.5, 5, 10].map((m) => m * p).find((v) => v >= x)!;
};
/** From zero to the data or the highest budget line, whichever is higher, so every line shows. */
const domainOf = (refs: Ref[]) =>
  [0, (max: number) => niceCeil(Math.max(max, ...refs.map((r) => r.y * 1.05)))] as [
    number,
    (max: number) => number,
  ];

/** "2026-12-07" → "12/7". */
const short = (day: string) => `${Number(day.slice(5, 7))}/${Number(day.slice(8, 10))}`;

function refLines(refs: Ref[]) {
  return refs.map((r) => (
    <ReferenceLine
      key={r.label}
      y={r.y}
      stroke={STATUS_COLOR[r.tone]}
      strokeDasharray="4 4"
      label={{
        value: r.label,
        position: "insideTopRight",
        fontSize: 10,
        fill: "var(--muted-foreground)",
      }}
    />
  ));
}

/** One value a day, each bar colored by how it rates (unrated: the first series color). */
export function StatusBars({
  data,
  unit,
  refs = [],
  name,
}: {
  data: { day: string; value: number | null; status: Status | null }[];
  unit: Unit;
  refs?: Ref[];
  name: string;
}) {
  const format = FORMAT[unit];
  return (
    <div className="h-48 w-full">
      <ResponsiveContainer>
        <BarChart data={data} margin={{ top: 12, right: 8, bottom: 0, left: -14 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
          <XAxis dataKey="day" tickFormatter={short} minTickGap={12} {...axis} />
          <YAxis tickFormatter={tickOf(unit)} domain={domainOf(refs)} width={44} {...axis} />
          <Tooltip
            {...tooltip}
            labelFormatter={(d) => short(String(d))}
            formatter={(v) => [format(Number(v)), name]}
          />
          {refLines(refs)}
          <Bar dataKey="value" name={name} radius={[4, 4, 0, 0]} isAnimationActive={false}>
            {data.map((d) => (
              <Cell key={d.day} fill={d.status ? STATUS_COLOR[d.status] : "var(--chart-1)"} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

/** Lines over days (gaps where a day has no value). */
export function Lines({
  data,
  series,
  unit,
  refs = [],
}: {
  data: Record<string, string | number | null>[];
  series: Series[];
  unit: Unit;
  refs?: Ref[];
}) {
  const format = FORMAT[unit];
  return (
    <div className="h-52 w-full">
      <ResponsiveContainer>
        <LineChart data={data} margin={{ top: 12, right: 8, bottom: 0, left: -14 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
          <XAxis dataKey="day" tickFormatter={short} minTickGap={12} {...axis} />
          <YAxis tickFormatter={tickOf(unit)} domain={domainOf(refs)} width={44} {...axis} />
          <Tooltip
            {...tooltip}
            labelFormatter={(d) => short(String(d))}
            formatter={(v, n) => [format(Number(v)), String(n)]}
          />
          {series.length > 1 && (
            <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 12 }} />
          )}
          {refLines(refs)}
          {series.map((s) => (
            <Line
              key={s.key}
              dataKey={s.key}
              name={s.label}
              stroke={s.color}
              strokeWidth={2}
              dot={{ r: 3, fill: s.color, stroke: "var(--card)", strokeWidth: 1 }}
              connectNulls={false}
              isAnimationActive={false}
            />
          ))}
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

/** Parts of a daily total, stacked. */
export function StackedBars({
  data,
  series,
  unit,
  refs = [],
}: {
  data: Record<string, string | number>[];
  series: Series[];
  unit: Unit;
  refs?: Ref[];
}) {
  const format = FORMAT[unit];
  return (
    <div className="h-48 w-full">
      <ResponsiveContainer>
        <BarChart data={data} margin={{ top: 12, right: 8, bottom: 0, left: -14 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
          <XAxis dataKey="day" tickFormatter={short} minTickGap={12} {...axis} />
          <YAxis tickFormatter={tickOf(unit)} domain={domainOf(refs)} width={44} {...axis} />
          <Tooltip
            {...tooltip}
            labelFormatter={(d) => short(String(d))}
            formatter={(v, n) => [format(Number(v)), String(n)]}
          />
          <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 12 }} />
          {refLines(refs)}
          {series.map((s, i) => (
            <Bar
              key={s.key}
              dataKey={s.key}
              name={s.label}
              stackId="a"
              fill={s.color}
              stroke="var(--card)"
              strokeWidth={1}
              radius={i === series.length - 1 ? [4, 4, 0, 0] : 0}
              isAnimationActive={false}
            />
          ))}
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
