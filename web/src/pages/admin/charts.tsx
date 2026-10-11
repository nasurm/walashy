import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useA } from "./ui";

// Charts follow the dataviz skill: one series per chart (no dual axes), 2px line with a ~10% area wash,
// hairline solid grid, crosshair that snaps to the nearest point with a tooltip (also on keyboard),
// values in text colours (never the series colour), and a table view for every chart.

function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.round(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

/** Clean axis ticks: 0, then round steps (1, 2, 2.5, 5 × 10^n) up past the max. */
function niceTicks(max: number, count = 4) {
  if (max <= 0) return [0, 1];
  const raw = max / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const top = Math.ceil(max / step) * step;
  return Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);
}

export type Point = { label: string; value: number };

export function LineChart({ points, format, axisFormat, title }: { points: Point[]; format: (v: number) => string; axisFormat?: (v: number) => string; title: string }) {
  const { ta } = useA();
  const [wrap, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const tableId = useId();
  const H = 240, padL = 56, padR = 16, padT = 16, padB = 28;
  const max = Math.max(0, ...points.map((p) => p.value));
  const ticks = niceTicks(max);
  const top = ticks[ticks.length - 1] || 1;
  const innerW = Math.max(1, width - padL - padR);
  const innerH = H - padT - padB;
  const x = (i: number) => padL + (points.length <= 1 ? innerW / 2 : (i / (points.length - 1)) * innerW);
  const y = (v: number) => padT + innerH - (v / top) * innerH;
  const line = points.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join("");
  const area = points.length ? `${line}L${x(points.length - 1).toFixed(1)},${padT + innerH}L${x(0).toFixed(1)},${padT + innerH}Z` : "";
  const labelEvery = Math.max(1, Math.ceil(points.length / Math.max(2, Math.floor(innerW / 90))));
  const fmtAxis = axisFormat ?? format;
  const allZero = points.every((p) => p.value === 0);

  const onMove = (clientX: number) => {
    const el = wrap.current;
    if (!el || !points.length) return;
    const r = el.getBoundingClientRect();
    const rel = (clientX - r.left - padL) / innerW;
    setHover(Math.max(0, Math.min(points.length - 1, Math.round(rel * (points.length - 1)))));
  };
  const onKey = (e: KeyboardEvent) => {
    if (!points.length) return;
    if (e.key === "ArrowRight") setHover((h) => Math.min(points.length - 1, (h ?? -1) + 1));
    else if (e.key === "ArrowLeft") setHover((h) => Math.max(0, (h ?? points.length) - 1));
    else return;
    e.preventDefault();
  };
  const h = hover != null ? points[hover] : null;

  return (
    <figure className="chart">
      <div
        ref={wrap}
        className="chart-plot"
        dir="ltr"
        tabIndex={0}
        role="img"
        aria-label={`${title}. ${ta("showTable")}.`}
        aria-describedby={tableId}
        onPointerMove={(e) => onMove(e.clientX)}
        onPointerLeave={() => setHover(null)}
        onKeyDown={onKey}
        onBlur={() => setHover(null)}
      >
        {width > 0 && (
          <svg width={width} height={H} aria-hidden>
            {ticks.map((t) => (
              <g key={t}>
                <line x1={padL} x2={width - padR} y1={y(t)} y2={y(t)} className="grid" />
                <text x={padL - 8} y={y(t)} dy="0.32em" textAnchor="end" className="axis">{fmtAxis(t)}</text>
              </g>
            ))}
            {points.map((p, i) => (i % labelEvery === 0 || i === points.length - 1) && (
              <text key={i} x={x(i)} y={H - 8} textAnchor={i === 0 ? "start" : i === points.length - 1 ? "end" : "middle"} className="axis">{p.label}</text>
            ))}
            {!allZero && <path d={area} className="area" />}
            <path d={line} className="line" />
            {points.length > 0 && <circle cx={x(points.length - 1)} cy={y(points[points.length - 1].value)} r={4.5} className="dot" />}
            {h && hover != null && (
              <g>
                <line x1={x(hover)} x2={x(hover)} y1={padT} y2={padT + innerH} className="crosshair" />
                <circle cx={x(hover)} cy={y(h.value)} r={4.5} className="dot" />
              </g>
            )}
          </svg>
        )}
        {h && hover != null && width > 0 && (
          <div className="chart-tip" style={{ left: Math.min(Math.max(x(hover), 70), width - 70), top: Math.max(0, y(h.value) - 64) }}>
            <b>{format(h.value)}</b>
            <span>{h.label}</span>
          </div>
        )}
        {allZero && <p className="chart-empty">{ta("emptyChart")}</p>}
      </div>
      <details className="chart-table">
        <summary>{ta("showTable")}</summary>
        <table className="data" id={tableId}>
          <tbody>
            {points.map((p, i) => <tr key={i}><th scope="row">{p.label}</th><td className="end num">{format(p.value)}</td></tr>)}
          </tbody>
        </table>
      </details>
    </figure>
  );
}

/** Ranked horizontal bars: label, bar, value at the tip. Bars grow from the reading start (right in Arabic). */
export function BarList({ items, format, empty }: { items: { label: ReactNode; value: number; sub?: ReactNode; key: string }[]; format: (v: number) => string; empty?: string }) {
  const { ta } = useA();
  const max = Math.max(0, ...items.map((i) => i.value));
  if (!items.length || max === 0) return <p className="chart-empty static">{empty ?? ta("emptyChart")}</p>;
  return (
    <ul className="barlist">
      {items.map((it) => (
        <li key={it.key} tabIndex={0} aria-label={`${typeof it.label === "string" ? it.label : it.key}: ${format(it.value)}`}>
          <span className="bl-label" dir="auto">{it.label}{it.sub && <span className="bl-sub">{it.sub}</span>}</span>
          <span className="bl-track"><span className="bl-bar" style={{ inlineSize: `${Math.max(2, (it.value / max) * 100)}%` }} /></span>
          <span className="bl-value num">{format(it.value)}</span>
        </li>
      ))}
    </ul>
  );
}
