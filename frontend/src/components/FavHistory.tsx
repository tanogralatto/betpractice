import { useMemo, useState } from "react";
import { api } from "../api";
import { noLiveOdds, type FavList, type FavSnap } from "../engine/local";
import { Tabs } from "./common";

/* Historial de Favoritos como panel: cada favorito cuenta como una apuesta de monto fijo (en U),
   validada por la alerta de Telegram:
   - llegó la alerta y hubo gol → ganada: monto × (cuota de la alerta − 1)
   - llegó la alerta y no hubo gol → perdida: − monto
   - no llegó la alerta → no apostado (no suma ni resta) */

export type BetStatus = "won" | "lost" | "push" | "pending" | "noalert" | "nolive" | "nofollow" | "nodata";
const followed = (f: FavSnap) => f.tg_follow === "created" || f.tg_follow === "exists";

export function betStatus(f: FavSnap, list: FavList): BetStatus {
  if (!f.result) return "pending";
  if (!f.tg) return "nodata";
  if (!f.tg.found) return list === "fav" && !followed(f) ? "nofollow" : noLiveOdds(f) ? "nolive" : "noalert";
  const r = f.tg.result;
  return r === "won" || r === "lost" || r === "push" ? r : "pending";
}
export const betOdds = (f: FavSnap) => f.tg?.odd ?? 1.5;
/** Unidades ganadas/perdidas por una apuesta (null = no cuenta como apuesta o todavía no se sabe). */
export function betUnits(f: FavSnap, list: FavList, stakeU: number): number | null {
  const s = betStatus(f, list);
  if (s === "won") return stakeU * (betOdds(f) - 1);
  if (s === "lost") return -stakeU;
  if (s === "push") return 0;
  return null;
}

interface Cfg { bank: number; unit: number; stakeU: number }
const DEF: Cfg = { bank: 10000, unit: 100, stakeU: 1 };
const cfgKey = (l: FavList) => `cr:historial-bank:${l}`;
function loadCfg(l: FavList): Cfg {
  try { return { ...DEF, ...JSON.parse(localStorage.getItem(cfgKey(l)) ?? "{}") }; } catch { return DEF; }
}

const nf = (v: number, d = 2) => Math.abs(v).toLocaleString("es-AR", { minimumFractionDigits: d, maximumFractionDigits: d });
const sign = (v: number) => (v > 0 ? "+" : v < 0 ? "−" : "");
const fmtU = (v: number) => `${sign(v)}${nf(v)}U`;
const fmtMoney = (v: number, signed = false) => `${signed ? sign(v) : v < 0 ? "−" : ""}$ ${nf(v, 0)}`;
const fmtPct = (v: number) => `${sign(v)}${nf(v, 1)}%`;
const cls = (v: number) => (v > 0 ? "pos" : v < 0 ? "neg" : "");
const ddmm = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
const monthName = (ym: string) => {
  const t = new Date(`${ym}-15T12:00:00`).toLocaleDateString("es-AR", { month: "short", year: "2-digit" });
  return t.replace(".", "");
};

type Period = "7" | "30" | "month" | "all";
type Chart = "acc" | "day" | "month";
type Filter = "all" | "won" | "lost" | "noalert" | "pending";

const STATUS_LABEL: Record<BetStatus, string> = {
  won: "Ganada", lost: "Perdida", push: "Devuelta", pending: "Pendiente", noalert: "Sin alerta", nolive: "Sin cuota en vivo", nofollow: "Sin seguimiento", nodata: "Sin datos",
};
const STATUS_CLS: Record<BetStatus, string> = { won: "w", lost: "l", push: "x", pending: "p", noalert: "x", nolive: "nl", nofollow: "x", nodata: "x" };
const STATUS_TIP: Partial<Record<BetStatus, string>> = {
  noalert: "El programa de alertas lo siguió y la cuota en vivo no llegó al mínimo: no se apostó (no suma ni resta)",
  nolive: "El 1T terminó 0-0 y no llegó la alerta: la cuota tuvo que pasar 1,50, así que casi seguro API-Football no daba la cuota en vivo (o falló el programa de alertas). No suma ni resta",
  nofollow: "El programa de alertas no seguía este partido (no se mandó a Telegram): no suma ni resta",
  nodata: "Sin datos de alertas (otro mercado, datos de prueba o tu cuenta no puede leer las alertas): no suma ni resta",
  pending: "Todavía no terminó o falta el resultado de la alerta",
  push: "Devuelta: no suma ni resta",
};

function stats(xs: FavSnap[], list: FavList, stakeU: number) {
  const bets = xs.filter((x) => betUnits(x, list, stakeU) !== null);
  const settled = bets.filter((x) => betStatus(x, list) !== "push");
  const won = settled.filter((x) => betStatus(x, list) === "won").length;
  const lost = settled.length - won;
  const units = bets.reduce((a, x) => a + (betUnits(x, list, stakeU) ?? 0), 0);
  const staked = bets.length * stakeU;
  const odds = bets.map(betOdds);
  const mins = bets.map((x) => x.tg?.minute).filter((m): m is number => m != null);
  return {
    bets: bets.length, won, lost, units, staked,
    rate: settled.length ? (100 * won) / settled.length : null,
    yield: staked ? (100 * units) / staked : null,
    avgOdds: odds.length ? odds.reduce((a, b) => a + b, 0) / odds.length : null,
    avgMin: mins.length ? Math.round(mins.reduce((a, b) => a + b, 0) / mins.length) : null,
  };
}

/** Campo editable (bank, 1U, monto): se guarda al salir o con Enter. */
function EditNum({ label, value, prefix = "", suffix = "", onSave }: { label: string; value: number; prefix?: string; suffix?: string; onSave: (v: number) => void }) {
  const [v, setV] = useState<string | null>(null);
  const save = () => {
    if (v === null) return;
    const n = Number(v.replace(/\./g, "").replace(",", "."));
    if (Number.isFinite(n) && n > 0) onSave(n);
    setV(null);
  };
  return (
    <label className="hd-edit">
      <span>{label}</span>
      <span className="hd-edit-box">
        {prefix}
        <input inputMode="decimal" aria-label={label} value={v ?? value.toLocaleString("es-AR")} onFocus={(e) => { setV(value.toLocaleString("es-AR")); e.target.select(); }}
          onChange={(e) => setV(e.target.value)} onBlur={save} onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} />
        {suffix}<i aria-hidden="true">✎</i>
      </span>
    </label>
  );
}

function ProfitChart({ xs, list, stakeU, mode }: { xs: FavSnap[]; list: FavList; stakeU: number; mode: Chart }) {
  const bets = xs.filter((x) => betUnits(x, list, stakeU) !== null).sort((a, b) => (a.kickoff < b.kickoff ? -1 : 1));
  if (!bets.length) return <div className="empty">Todavía no hay apuestas resueltas en este período.</div>;
  const W = 800, H = 260, L = 48, R = 12, T = 12, B = 28;
  let pts: { label: string; v: number }[];
  if (mode === "acc") {
    let acc = 0;
    pts = [{ label: bets[0].date, v: 0 }, ...bets.map((x) => ({ label: x.date, v: (acc += betUnits(x, list, stakeU) ?? 0) }))];
  } else {
    const m = new Map<string, number>();
    for (const x of bets) { const k = mode === "day" ? x.date : x.date.slice(0, 7); m.set(k, (m.get(k) ?? 0) + (betUnits(x, list, stakeU) ?? 0)); }
    pts = [...m.entries()].map(([label, v]) => ({ label, v }));
  }
  const vals = pts.map((p) => p.v);
  let max = Math.max(0, ...vals), min = Math.min(0, ...vals);
  if (max === min) max = min + 1;
  // escala con números redondos (0,5 · 1 · 2 · 5 · 10 …)
  const raw = (max - min) / 4, mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((k) => k * mag).find((k) => k >= raw) ?? 10 * mag;
  max = Math.ceil(max / step) * step; min = Math.floor(min / step) * step;
  const y = (v: number) => T + (H - T - B) * (1 - (v - min) / (max - min));
  const ticks: number[] = [];
  for (let t = min; t <= max + step / 2; t += step) ticks.push(+t.toFixed(6));
  const fmtLabel = (s: string) => (s.length === 7 ? monthName(s) : ddmm(s));
  const nLab = Math.min(pts.length, 5);
  const labIdx = [...new Set(Array.from({ length: nLab }, (_, i) => Math.round((i * (pts.length - 1)) / Math.max(1, nLab - 1))))];
  const grid = ticks.map((t) => (
    <g key={t}><line x1={L} x2={W - R} y1={y(t)} y2={y(t)} className="hd-gridline" /><text x={L - 8} y={y(t) + 4} textAnchor="end">{nf(t, step % 1 ? (step % 0.5 ? 2 : 1) : 0)}U</text></g>
  ));
  if (mode === "acc") {
    const x = (i: number) => L + (i * (W - L - R)) / Math.max(1, pts.length - 1);
    const line = pts.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.v).toFixed(1)}`).join("");
    const last = pts[pts.length - 1].v;
    const color = last >= 0 ? "var(--pos)" : "var(--neg)";
    return (
      <svg viewBox={`0 0 ${W} ${H}`} className="hd-chart" role="img" aria-label={`Beneficio acumulado: ${fmtU(last)}`}>
        <defs><linearGradient id="hd-area" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor={color} stopOpacity=".32" /><stop offset="1" stopColor={color} stopOpacity="0" /></linearGradient></defs>
        {grid}
        <line x1={L} x2={W - R} y1={y(0)} y2={y(0)} className="hd-zero" />
        <path d={`${line}L${x(pts.length - 1)},${y(0)}L${x(0)},${y(0)}Z`} fill="url(#hd-area)" />
        <path d={line} fill="none" stroke={color} strokeWidth="2.5" strokeLinejoin="round" />
        <circle cx={x(pts.length - 1)} cy={y(last)} r="4" fill={color} />
        {labIdx.map((i) => <text key={i} x={x(i)} y={H - 8} textAnchor={i === 0 ? "start" : i === pts.length - 1 ? "end" : "middle"}>{fmtLabel(pts[i].label)}</text>)}
      </svg>
    );
  }
  const bw = (W - L - R) / pts.length;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="hd-chart" role="img" aria-label="Beneficio por período">
      {grid}
      <line x1={L} x2={W - R} y1={y(0)} y2={y(0)} className="hd-zero" />
      {pts.map((p, i) => (
        <rect key={p.label} x={L + i * bw + bw * 0.15} width={Math.max(2, bw * 0.7)} y={Math.min(y(p.v), y(0))} height={Math.max(1, Math.abs(y(p.v) - y(0)))}
          rx="3" fill={p.v >= 0 ? "var(--pos)" : "var(--neg)"}><title>{`${fmtLabel(p.label)}: ${fmtU(p.v)}`}</title></rect>
      ))}
      {labIdx.map((i) => <text key={i} x={L + i * bw + bw / 2} y={H - 8} textAnchor="middle">{fmtLabel(pts[i].label)}</text>)}
    </svg>
  );
}

export default function FavHistory({ items, upcoming, list, strategy, onStrategy }: {
  items: FavSnap[]; upcoming: FavSnap[]; list: FavList; strategy: string; onStrategy: (s: string) => void;
}) {
  const [cfg, setCfg] = useState<Cfg>(() => loadCfg(list));
  const saveCfg = (c: Partial<Cfg>) => {
    const n = { ...cfg, ...c };
    setCfg(n);
    try { localStorage.setItem(cfgKey(list), JSON.stringify(n)); } catch { /* sin espacio: queda en esta sesión */ }
  };
  const [period, setPeriod] = useState<Period>("30");
  const [chart, setChart] = useState<Chart>("acc");
  const [filter, setFilter] = useState<Filter>("all");
  const [limit, setLimit] = useState(20);
  const { stakeU } = cfg;
  const strat = (x: FavSnap) => x.profile ?? "Sin perfil";

  const today = new Date().toLocaleDateString("en-CA");
  const since = period === "all" ? "" : period === "month" ? `${today.slice(0, 7)}-01` : new Date(Date.now() - Number(period) * 864e5).toLocaleDateString("en-CA");
  const inPeriod = useMemo(() => items.filter((x) => !since || x.date >= since), [items, since]);
  const strategies = useMemo(() => {
    const names = [...new Set([...items, ...upcoming].map(strat))].sort();
    return names.map((k) => ({ k, ...stats(inPeriod.filter((x) => strat(x) === k), list, stakeU) }));
  }, [items, upcoming, inPeriod, list, stakeU]);
  const sel = strategy && strategies.some((s) => s.k === strategy) ? strategy : "";
  const mine = (x: FavSnap) => !sel || strat(x) === sel;
  const xs = inPeriod.filter(mine);
  const all = stats(inPeriod, list, stakeU);
  const s = stats(xs, list, stakeU);
  const total = stats(items.filter(mine), list, stakeU); // para el saldo: todo el historial
  const pending = upcoming.filter(mine).length + xs.filter((x) => betStatus(x, list) === "pending").length;
  const noLive = xs.filter((x) => betStatus(x, list) === "nolive").length;
  const noBet = xs.filter((x) => ["noalert", "nolive", "nofollow", "nodata"].includes(betStatus(x, list)));

  // rachas (en orden de partido)
  const seq = xs.filter((x) => ["won", "lost"].includes(betStatus(x, list))).sort((a, b) => (a.kickoff < b.kickoff ? -1 : 1)).map((x) => betStatus(x, list) === "won");
  let best = 0, run = 0;
  for (const w of seq) { run = w ? run + 1 : 0; best = Math.max(best, run); }
  let cur = 0;
  for (let i = seq.length - 1; i >= 0 && seq[i] === seq[seq.length - 1]; i--) cur++;
  const curSigned = seq.length ? (seq[seq.length - 1] ? cur : -cur) : 0;
  const last12 = seq.slice(-12);

  const shown = xs
    .filter((x) => {
      const st = betStatus(x, list);
      return filter === "all" || (filter === "noalert" ? ["noalert", "nolive", "nofollow", "nodata"].includes(st) : st === filter);
    })
    .sort((a, b) => (a.kickoff < b.kickoff ? 1 : -1));
  const periodLabel = period === "all" ? "en todo el historial" : period === "month" ? "en este mes" : `en los últimos ${period} días`;
  const r = 64, circ = 2 * Math.PI * r;

  return (
    <div className="hd">
      <div className="row-between hd-top">
        <Tabs value={period} onChange={setPeriod} items={[["7", "7 días"], ["30", "30 días"], ["month", "Este mes"], ["all", "Todo"]]} />
      </div>

      <div className="hd-strats" role="tablist" aria-label="Estrategia">
        {[{ k: "", ...all }, ...strategies].map((x) => (
          <button key={x.k || "*"} role="tab" aria-selected={sel === x.k} className={`hd-strat ${sel === x.k ? "on" : ""}`} onClick={() => onStrategy(x.k)}>
            <b>{x.k || "Todas"}</b>
            <span className={`hd-strat-u ${cls(x.units)}`}>{fmtU(x.units)}</span> <small>{x.bets} {x.bets === 1 ? "apuesta" : "apuestas"}</small>
          </button>
        ))}
      </div>

      <div className="hd-cfg">
        <EditNum label="Bank inicial" prefix="$ " value={cfg.bank} onSave={(bank) => saveCfg({ bank })} />
        <EditNum label="1U =" prefix="$ " value={cfg.unit} onSave={(unit) => saveCfg({ unit })} />
        <EditNum label="Monto por apuesta" suffix="U" value={cfg.stakeU} onSave={(v) => saveCfg({ stakeU: v })} />
      </div>

      <div className="hd-kpis">
        <div className="hd-kpi"><div className="h"><span className="ic" style={{ background: "#0d2a3d" }}>🎯</span>Tasa de acierto</div>
          <div className="v acc">{s.rate == null ? "—" : `${nf(s.rate, 1)}%`}</div><div className="s">{s.won} ganadas · {s.lost} perdidas</div></div>
        <div className="hd-kpi"><div className="h"><span className="ic" style={{ background: "#12361c" }}>%</span>Yield</div>
          <div className={`v ${cls(s.yield ?? 0)}`}>{s.yield == null ? "—" : fmtPct(s.yield)}</div>
          <div className={`s ${cls(s.yield ?? 0)}`}>{s.yield == null ? "sin apuestas" : s.yield > 0 ? "↗ Rentable" : s.yield < 0 ? "↘ En pérdida" : "En cero"}</div></div>
        <div className="hd-kpi"><div className="h"><span className="ic" style={{ background: "#2a1d40" }}>◆</span>Unidades</div>
          <div className={`v ${cls(s.units)}`}>{fmtU(s.units)}</div><div className="s">{nf(s.staked)}U apostadas</div></div>
        <div className="hd-kpi"><div className="h"><span className="ic" style={{ background: "#2b230c" }}>📲</span>Cuota media alerta</div>
          <div className="v">{s.avgOdds == null ? "—" : nf(s.avgOdds)}</div><div className="s">{s.avgMin == null ? "—" : `minuto medio ${s.avgMin}'`}</div></div>
        <div className="hd-kpi"><div className="h"><span className="ic" style={{ background: "#0d2a3d" }}>🏦</span>Bank inicial</div>
          <div className="v">{fmtMoney(cfg.bank)}</div><div className="s">1U = {fmtMoney(cfg.unit)}</div></div>
        <div className="hd-kpi"><div className="h"><span className="ic" style={{ background: "#12361c" }}>↗</span>Beneficio</div>
          <div className={`v ${cls(s.units)}`}>{fmtMoney(s.units * cfg.unit, true)}</div><div className="s">{periodLabel}</div></div>
        <div className="hd-kpi"><div className="h"><span className="ic" style={{ background: "#2b230c" }}>💼</span>Saldo</div>
          <div className="v">{fmtMoney(cfg.bank + total.units * cfg.unit)}</div><div className="s">bank + beneficio de todo el historial</div></div>
        <div className="hd-kpi"><div className="h"><span className="ic" style={{ background: "#2a1d40" }}>⏳</span>Sin alerta</div>
          <div className="v muted">{noBet.length}</div><div className="s">no apostados (no suman ni restan){noLive ? <><br /><span className="hd-nl">{noLive} sin cuota en vivo</span></> : null}</div></div>
      </div>

      <div className="hd-grid">
        <section className="hd-card">
          <div className="hd-card-h">
            <h3>Beneficio <span className={`hd-pill ${s.units < 0 ? "neg" : ""}`}>{fmtU(s.units)} · {fmtMoney(s.units * cfg.unit, true)}</span></h3>
            <div className="hd-seg" role="tablist" aria-label="Tipo de gráfico">
              {([["acc", "Acumulado"], ["day", "Diario"], ["month", "Mensual"]] as [Chart, string][]).map(([k, t]) => (
                <button key={k} role="tab" aria-selected={chart === k} className={chart === k ? "on" : ""} onClick={() => setChart(k)}>{t}</button>
              ))}
            </div>
          </div>
          <ProfitChart xs={xs} list={list} stakeU={stakeU} mode={chart} />
        </section>
        <section className="hd-card">
          <div className="hd-card-h"><h3>Rendimiento</h3></div>
          <div className="hd-ring">
            <svg viewBox="0 0 160 160" width="170" height="170" role="img" aria-label={`Tasa de acierto ${s.rate == null ? "sin datos" : Math.round(s.rate) + "%"}`}>
              <defs><linearGradient id="hd-ring"><stop offset="0" stopColor="#3fb6ff" /><stop offset="1" stopColor="#3fb950" /></linearGradient></defs>
              <circle cx="80" cy="80" r={r} stroke="var(--border)" strokeWidth="12" fill="none" />
              {s.rate != null && <circle cx="80" cy="80" r={r} stroke="url(#hd-ring)" strokeWidth="12" fill="none" strokeLinecap="round"
                strokeDasharray={`${(circ * s.rate) / 100} ${circ}`} transform="rotate(-90 80 80)" />}
              <text x="80" y="84" textAnchor="middle" className="hd-ring-v">{s.rate == null ? "—" : `${Math.round(s.rate)}%`}</text>
              <text x="80" y="106" textAnchor="middle" className="hd-ring-s"><tspan className="pos">{s.won}G</tspan> · <tspan className="neg">{s.lost}P</tspan></text>
            </svg>
          </div>
          <div className="hd-wlp">
            <div><b className="pos">{s.won}</b><small>● GANADAS</small></div>
            <div><b className="neg">{s.lost}</b><small>● PERDIDAS</small></div>
            <div><b className="hd-main">{pending}</b><small>● PENDIENTES</small></div>
          </div>
          <div className="hd-mini">
            <div><b className="hd-main">{s.avgOdds == null ? "—" : nf(s.avgOdds)}</b><small>Cuota media</small></div>
            <div><b>{best ? `+${best}` : "—"}</b><small>Mejor racha</small></div>
            <div><b className={cls(curSigned)}>{curSigned ? `${curSigned > 0 ? "+" : "−"}${Math.abs(curSigned)}` : "—"}</b><small>Racha actual</small></div>
          </div>
          {last12.length > 0 && (
            <>
              <div className="hd-streak" aria-label={`Últimas ${last12.length}: ${last12.map((w) => (w ? "G" : "P")).join(" ")}`}>
                {last12.map((w, i) => <i key={i} className={w ? "w" : "l"} />)}
              </div>
              <div className="hd-note c">últimas {last12.length} apuestas</div>
            </>
          )}
        </section>
      </div>

      <div className="hd-grid">
        <section className="hd-card">
          <div className="hd-card-h">
            <h3>Partidos</h3>
            <div className="hd-seg" role="tablist" aria-label="Filtrar partidos">
              {([["all", "Todos"], ["won", "Ganadas"], ["lost", "Perdidas"], ["noalert", "Sin alerta"], ["pending", "Pendientes"]] as [Filter, string][]).map(([k, t]) => (
                <button key={k} role="tab" aria-selected={filter === k} className={filter === k ? "on" : ""} onClick={() => setFilter(k)}>{t}</button>
              ))}
            </div>
          </div>
          {!shown.length ? <div className="empty">No hay partidos para mostrar en este período.</div> : (
            <div className="hd-table-wrap">
              <table className="hd-table">
                <thead><tr><th className="hide-cel">Fecha</th><th>Partido</th>{!sel && <th className="hide-cel">Estrategia</th>}<th className="n hide-cel">Alerta</th><th>Resultado</th><th className="n">Unidades</th><th><span className="sr-only">Borrar</span></th></tr></thead>
                <tbody>
                  {shown.slice(0, limit).map((x) => {
                    const st = betStatus(x, list), u = betUnits(x, list, stakeU);
                    return (
                      <tr key={x.id}>
                        <td className="hide-cel">{ddmm(x.date)}</td>
                        <td className="hd-match">{x.home} vs {x.away}
                          <span className="hd-note">{x.league}{x.result ? ` · 1T ${x.result.ht[0]}-${x.result.ht[1]} · FT ${x.result.ft[0]}-${x.result.ft[1]}` : ""}</span>
                          <span className="hd-note only-cel">{ddmm(x.date)}{x.tg?.found ? ` · alerta ${nf(betOdds(x))}${x.tg.minute != null ? ` · ${x.tg.minute}'` : ""}` : ""}{!sel ? ` · ${strat(x)}` : ""}</span></td>
                        {!sel && <td className="hide-cel"><span className="tag">{strat(x)}</span></td>}
                        <td className="n hide-cel">{x.tg?.found
                          ? <span title={`${x.tg.estimated ? "Cuota estimada" : "Cuota de la alerta"}${x.tg.doubtful ? " · dudosa" : ""}`}>{nf(betOdds(x))}{x.tg.minute != null ? ` · ${x.tg.minute}'` : ""}{x.tg.doubtful || x.tg.estimated ? " ⚠" : ""}</span>
                          : <span className="muted">—</span>}</td>
                        <td><span className={`hd-res ${STATUS_CLS[st]}`} title={STATUS_TIP[st]}>{STATUS_LABEL[st]}</span></td>
                        <td className={`n ${u == null ? "muted" : cls(u)}`}>{u == null ? "—" : fmtU(u)}</td>
                        <td><button className="ghost trash" aria-label={`Borrar ${x.home} vs ${x.away} del historial`}
                          onClick={() => { if (confirm(`¿Borrar ${x.home} vs ${x.away} del historial?`)) api.deleteFavorite(x.id, list); }}>🗑</button></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {shown.length > limit && (
                <button className="block" onClick={() => setLimit(limit + 30)}>Ver más ({shown.length - limit} restantes)</button>
              )}
            </div>
          )}
        </section>
        <section className="hd-card">
          <div className="hd-card-h"><h3>Por estrategia</h3></div>
          <table className="hd-table">
            <thead><tr><th>Estrategia</th><th className="n">Apuestas</th><th className="n">Acierto</th><th className="n">Yield</th></tr></thead>
            <tbody>
              {strategies.map((x) => (
                <tr key={x.k} className={sel === x.k ? "hd-sel" : ""}>
                  <td>{x.k}</td><td className="n">{x.bets}</td>
                  <td className="n">{x.rate == null ? "—" : `${Math.round(x.rate)}%`}</td>
                  <td className={`n ${cls(x.yield ?? 0)}`}>{x.yield == null ? "—" : fmtPct(x.yield)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="hd-note">Tocá una estrategia de arriba para ver solo su historial. Cada favorito cuenta como una apuesta de {nf(stakeU, stakeU % 1 ? 2 : 0)}U a la cuota de la alerta de Telegram; sin alerta no suma ni resta.</p>
        </section>
      </div>
    </div>
  );
}
