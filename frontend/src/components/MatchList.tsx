import { ReactNode, useState } from "react";
import type { Catalog, CriteriaRow, Row } from "../api";
import Flag from "./Flag";
import { Modal } from "./common";

const fmt = (v: number | null | undefined, d = 2) => (v === null || v === undefined ? "—" : v.toFixed(d));

/** PPG con color: verde alto, naranja medio, rojo bajo. */
export function Ppg({ v }: { v: number | null }) {
  if (v === null || v === undefined) return <span className="ppg-badge none">—</span>;
  return <span className={`ppg-badge ${v >= 2 ? "hi" : v >= 1.3 ? "mid" : "lo"}`}>{v.toFixed(2)}</span>;
}
const BOOK_TAG: Record<string, string> = { bet365: "365", pinnacle: "PIN", "1xbet": "1X" };
export function BookTag({ bk, name }: { bk: string | null; name: string }) {
  if (!bk) return <span className="bk-tag none">—</span>;
  return <span className={`bk-tag bk-${bk}`} title={name}>{BOOK_TAG[bk] ?? bk}</span>;
}

/** Color del promedio, como en el Escáner: ≥85 muy alto, ≥70 alto, ≥55 medio, menos bajo. */
export const critBand = (p: number | null) => (p === null ? "h0" : p >= 85 ? "h4" : p >= 70 ? "h3" : p >= 55 ? "h2" : "h1");
const DOT: Record<string, string> = { ok: "●", no: "○", ne: "◌", off: "·" };
const STATUS: Record<string, string> = { ok: "Cumple", no: "No cumple", ne: "No evaluable", off: "Inactivo" };

/** Detalle de los criterios de un partido. */
export function CriteriaModal({ row, market, onExact, onClose }: { row: Row; market: string; onExact?: (r: Row) => Promise<void>; onClose: () => void }) {
  const c = row.criteria as CriteriaRow;
  const [busy, setBusy] = useState(false);
  return (
    <Modal title={`Criterios · ${row.home.name} vs ${row.away.name}`} onClose={onClose}>
      <p className="muted small">
        Mercado: <b>{market}</b> · {c.exact ? "con todas las competiciones (como el Escáner)" : "solo con partidos de esta liga"} ·
        promedio descriptivo <b className={`crit-avg ${critBand(c.avg)}`}>{c.avg === null ? "—" : `${Math.round(c.avg)}%`}</b>
        {c.pass ? <span className="pos"> · cumple todos</span> : <span className="neg"> · no cumple todos</span>}
      </p>
      <table className="grid compact">
        <thead><tr><th className="l">Criterio</th><th>Aciertos</th><th>%</th><th className="l">Estado</th></tr></thead>
        <tbody>
          {c.items.map((x) => (
            <tr key={x.key} className={x.status === "off" ? "muted" : ""}>
              <td className="l">{x.label}</td>
              <td className="c">{x.hits}/{x.valid}{x.valid < x.n ? <span className="muted small"> (de {x.n})</span> : null}</td>
              <td className="c">{x.pct === null ? "—" : `${Math.round(x.pct)}%`}</td>
              <td className={`l crit-${x.status}`}>{DOT[x.status]} {STATUS[x.status]}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {!c.exact && onExact && (
        <div className="row-end">
          <span className="muted small">Usa los últimos partidos de cada equipo en todas las competiciones y el H2H (hasta 3 consultas, se comparten).</span>
          <button disabled={busy} onClick={async () => { setBusy(true); try { await onExact(row); } finally { setBusy(false); } }}>
            {busy ? "Analizando…" : "Analizar como el Escáner"}
          </button>
        </div>
      )}
    </Modal>
  );
}

/** Lista de partidos (tarjeta + bloques de mercados, estadísticas y rachas). */
export default function MatchList({ rows, markets, stats, streaks, catalog, isFav, onFav, onTeams, onSample, extra, empty, onExact }: {
  rows: Row[]; markets: string[]; stats: string[]; streaks: string[]; catalog: Catalog;
  isFav: (id: number) => boolean; onFav: (r: Row) => void; onTeams: (r: Row) => void; onSample: (r: Row) => void;
  extra?: (r: Row) => ReactNode; empty: string;
  /** «Analizar como el Escáner» desde el detalle de criterios */
  onExact?: (r: Row) => Promise<void>;
}) {
  const [critRow, setCritRow] = useState<Row | null>(null);
  const hasCrit = rows.some((r) => r.criteria);
  const mName: Record<string, string> = Object.fromEntries(catalog.markets.map((m) => [m.key, m.name]));
  const sName: Record<string, string> = Object.fromEntries(catalog.stats.map((m) => [m.key, m.name]));
  const kName: Record<string, string> = Object.fromEntries(catalog.streaks.map((m) => [m.key, m.name]));
  const bkName = (k: string | null) => catalog.bookmakers.find((b) => b.key === k)?.name ?? "";
  // columnas: tarjeta del partido, un bloque por mercado/estadística/racha y acciones
  const gridCols = `minmax(260px, 330px) ${markets.map(() => "minmax(150px, 180px)").join(" ")} ${[...stats, ...streaks].map(() => "minmax(110px, 140px)").join(" ")}${hasCrit ? " minmax(120px, 150px)" : ""} 1fr`;
  return (
          <div className="matches" style={{ ["--cols" as any]: gridCols }}>
            <div className="m-head">
              <span>Partido</span>
              {markets.map((k, i) => <span key={k} className={i === 0 ? "main" : ""}>{mName[k] ?? k}</span>)}
              {stats.map((k) => <span key={k}>{sName[k]}</span>)}
              {streaks.map((k) => <span key={k}>{kName[k]}</span>)}
              {hasCrit && <span>Criterios</span>}
              <span></span>
            </div>
            {rows.map((r) => (
              <div className="m-row" key={r.id}>
                <div className="m-card">
                  <div className="m-card-h">
                    <span className="m-league"><Flag flag={r.league.flag} title={r.league.country} /> <b>{r.league.name}</b></span>
                    <span className="m-right">
                    <button className={`star ${isFav(r.id) ? "on" : ""}`} title={isFav(r.id) ? "Quitar de Mis partidos" : "Guardar en Mis partidos"}
                      onClick={() => onFav(r)}>{isFav(r.id) ? "★" : "☆"}</button>
                    {r.score
                      ? <span className="score" title={`Entretiempo ${r.score.ht[0]}-${r.score.ht[1]}`}>{r.score.ft[0]}-{r.score.ft[1]} <span className="muted small">({r.score.ht[0]}-{r.score.ht[1]})</span></span>
                      : <b className="m-time">{r.kickoff.slice(11, 16)}</b>}
                    </span>
                  </div>
                  <div className="m-team"><span>{r.home.name}</span><Ppg v={r.home.ppg} /></div>
                  <div className="m-vs">vs</div>
                  <div className="m-team"><span>{r.away.name}</span><Ppg v={r.away.ppg} /></div>
                  <div className="m-country muted small">{r.league.country}</div>
                </div>
                {markets.map((k, i) => {
                  const c = r.markets[k];
                  return (
                    <div key={k} className="m-block m-odds">
                      <span className={`m-title ${i === 0 ? "main" : ""}`}>{mName[k] ?? k}</span>
                      {r.pending ? <span className="muted">calculando…</span> : (
                        <>
                          <div title={c ? `${c.hits} aciertos de ${c.n} partidos` : ""}>
                            <span className="r-badge">R</span> <span className="m-real">{fmt(c?.real)}</span> <span className="muted small">({c?.n ?? 0})</span>
                          </div>
                          <div>
                            <BookTag bk={c?.bookmaker ?? null} name={bkName(c?.bookmaker ?? null)} /> {fmt(c?.book)}{" "}
                            {c?.value != null && <span className={`m-val ${c.value > 0 ? "pos" : c.value < 0 ? "neg" : ""}`}>{c.value > 0 ? "+" : ""}{c.value.toFixed(1)}%</span>}
                          </div>
                        </>
                      )}
                    </div>
                  );
                })}
                {stats.map((k) => {
                  const st = r.stats[k];
                  return (
                    <div key={k} className="m-block">
                      <span className="m-title">{sName[k]}</span>
                      <div className="m-mini"><span>L</span><b>{fmt(st?.home)}</b><span>V</span><b>{fmt(st?.away)}</b><span>AVG</span><b>{fmt(st?.avg)}</b></div>
                    </div>
                  );
                })}
                {streaks.map((k) => (
                  <div key={k} className="m-block">
                    <span className="m-title">{kName[k]}</span>
                    <div className="m-mini">
                      <span>L</span><b>{r.streaks[k]?.home ?? "—"}{r.streaks[k]?.home_max != null && <small className="m-max" title="Racha máxima en las temporadas del perfil"> (máx {r.streaks[k].home_max})</small>}</b>
                      <span>V</span><b>{r.streaks[k]?.away ?? "—"}{r.streaks[k]?.away_max != null && <small className="m-max" title="Racha máxima en las temporadas del perfil"> (máx {r.streaks[k].away_max})</small>}</b>
                    </div>
                  </div>
                ))}
                {hasCrit && (
                  <div className="m-block">
                    <span className="m-title">Criterios</span>
                    {r.criteria ? (
                      <button className="crit-cell" title="Ver el detalle de los criterios" onClick={() => setCritRow(r)}>
                        <b className={`crit-avg ${critBand(r.criteria.avg)}`}>{r.criteria.avg === null ? "—" : `${Math.round(r.criteria.avg)}%`}</b>
                        <span className="crit-dots">{r.criteria.items.filter((x) => x.status !== "off").map((x) => <i key={x.key} className={`crit-${x.status}`}>{DOT[x.status]}</i>)}</span>
                        {r.criteria.exact && <small className="muted">Escáner</small>}
                      </button>
                    ) : <span className="muted">—</span>}
                  </div>
                )}
                <div className="m-actions">
                  <button title="Partidos jugados de cada equipo" onClick={() => onTeams(r)}>Partidos</button>
                  <button title="Partidos usados en la cuota real" onClick={() => onSample(r)}>Muestra</button>
                </div>
                {extra && <div className="m-extra">{extra(r)}</div>}
              </div>
            ))}
            {!rows.length && <div className="empty">{empty}</div>}
            {critRow && (() => {
              const cur = rows.find((x) => x.id === critRow.id) ?? critRow;
              return cur.criteria ? <CriteriaModal row={cur} market={mName[markets[0]] ?? markets[0]} onExact={onExact} onClose={() => setCritRow(null)} /> : null;
            })()}
          </div>
  );
}
