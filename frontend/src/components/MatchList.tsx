import { ReactNode, useState } from "react";
import type { Catalog, Row } from "../api";
import Flag from "./Flag";
import EscanerCardModal, { critBand } from "./EscanerCard";
import { atMax, ColSort, MAX_TIP, nextSort, ranker } from "./StatColumns";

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

/** Nombre corto de una estadística para columnas compactas (el completo queda en el título). */
const shortStat = (n: string) => n.replace("Goles totales", "Goles tot.").replace("Goles 1er tiempo", "Goles 1T")
  .replace("Tarjetas amarillas", "Amarillas").replace("Tiros al arco", "T. al arco").replace("Tiros totales", "Tiros")
  .replace(" (equipo)", " (eq.)").replace(" (partido)", " (part.)");
const DOT: Record<string, string> = { ok: "●", no: "○", ne: "◌", off: "·" };

/** Lista de partidos (tarjeta + bloques de mercados, estadísticas y rachas). */
export default function MatchList({ rows, markets, stats, streaks, catalog, isFav, onFav, onTeams, onSample, extra, empty, profileId = null, onAnalyzed, onDelete, sort, onSort }: {
  rows: Row[]; markets: string[]; stats: string[]; streaks: string[]; catalog: Catalog;
  isFav: (id: number) => boolean; onFav: (r: Row) => void; onTeams: (r: Row) => void; onSample: (r: Row) => void;
  extra?: (r: Row) => ReactNode; empty: string;
  /** perfil con el que se calcula la tarjeta del Escáner y aviso cuando terminó de analizar */
  profileId?: number | null; onAnalyzed?: () => void;
  /** botón 🗑 en la tarjeta (Favoritos) */
  onDelete?: (r: Row) => void;
  /** Pre partido: colores según el día y orden tocando el título de la columna */
  sort?: ColSort | null; onSort?: (s: ColSort | null) => void;
}) {
  const [critRow, setCritRow] = useState<Row | null>(null);
  const hasCrit = rows.some((r) => r.criteria);
  const mName: Record<string, string> = Object.fromEntries(catalog.markets.map((m) => [m.key, m.name]));
  const sName: Record<string, string> = Object.fromEntries(catalog.stats.map((m) => [m.key, m.name]));
  const splitStat = new Set(catalog.stats.filter((m) => m.split).map((m) => m.key));
  const kName: Record<string, string> = Object.fromEntries(catalog.streaks.map((m) => [m.key, m.name]));
  const bkName = (k: string | null) => catalog.bookmakers.find((b) => b.key === k)?.name ?? "";
  // columnas: tarjeta del partido, un bloque por mercado/estadística/racha y acciones
  // estadísticas compactas (hasta 5): las «por equipo» (hace / recibe) un poco más anchas
  const statW = (k: string) => (splitStat.has(k) ? "minmax(96px, 138px)" : "minmax(60px, 108px)");
  // con muchas columnas, mínimos más chicos para que entre sin deslizar hacia el costado
  const many = stats.length + streaks.length + (hasCrit ? 1 : 0) > 5;
  const gridCols = `minmax(${many ? 186 : 260}px, 330px) ${markets.map(() => `minmax(${many ? 108 : 150}px, 180px)`).join(" ")} ${stats.map(statW).join(" ")} ${streaks.map(() => `minmax(${many ? 80 : 110}px, 140px)`).join(" ")}${hasCrit ? " minmax(110px, 150px)" : ""} 1fr`;
  // colores por posición entre los partidos de la lista (solo donde se puede ordenar: Pre partido)
  const paint = !!onSort;
  const rk = (vals: (number | null | undefined)[]) => (paint ? ranker(vals) : () => "");
  const sRank = Object.fromEntries(stats.map((k) => [k, {
    lv: rk(rows.flatMap((r) => [r.stats[k]?.home, r.stats[k]?.away])),
    ag: rk(rows.flatMap((r) => [r.stats[k]?.home_against, r.stats[k]?.away_against])),
    avg: rk(rows.map((r) => r.stats[k]?.avg)),
  }]));
  const kRank = Object.fromEntries(streaks.map((k) => [k, rk(rows.flatMap((r) => [r.streaks[k]?.home, r.streaks[k]?.away]))]));
  const head = (id: string, label: string, title?: string) => {
    if (!onSort) return <span key={id} title={title}>{label}</span>;
    const on = sort?.id === id;
    return <button key={id} className={`m-hbtn ${on ? "on" : ""}`} title={`${title ?? label}: tocá para ordenar`}
      onClick={() => onSort(nextSort(sort ?? null, id))}>{label}{on ? (sort!.dir === -1 ? " ▾" : " ▴") : ""}</button>;
  };
  return (
          <div className={`matches ${many ? "many" : ""}`} style={{ ["--cols" as any]: gridCols }}>
            <div className="m-head">
              <span>Partido</span>
              {markets.map((k, i) => <span key={k} className={i === 0 ? "main" : ""}>{mName[k] ?? k}</span>)}
              {stats.map((k) => head(`s:${k}`, shortStat(sName[k]), sName[k]))}
              {streaks.map((k) => head(`k:${k}`, kName[k]))}
              {hasCrit && head("c:crit", "Criterios")}
              <span></span>
            </div>
            {rows.map((r) => (
              <div className="m-row" key={r.id}>
                <div className="m-card">
                  <div className="m-card-h">
                    <span className="m-league"><Flag flag={r.league.flag} title={r.league.country} /> <b>{r.league.name}</b></span>
                    <span className="m-right">
                    <button className={`star ${isFav(r.id) ? "on" : ""}`} title={isFav(r.id) ? "En Favoritos: tocá para cambiar a dónde está" : "Enviar a Favoritos o Favoritos VIP"}
                      onClick={() => onFav(r)}>{isFav(r.id) ? "★" : "☆"}</button>
                    {onDelete && <button className="ghost trash" title="Eliminar de Favoritos" onClick={() => onDelete(r)}>🗑</button>}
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
                      <span className="m-title" title={sName[k]}>{shortStat(sName[k])}</span>
                      {splitStat.has(k) ? (
                        // por equipo: lo que hace y lo que le hacen
                        <div className="m-mini m-split"><span></span><i>hace</i><i>recibe</i>
                          <span>L</span><b className={sRank[k].lv(st?.home)}>{fmt(st?.home)}</b><b className={sRank[k].ag(st?.home_against)}>{fmt(st?.home_against)}</b>
                          <span>V</span><b className={sRank[k].lv(st?.away)}>{fmt(st?.away)}</b><b className={sRank[k].ag(st?.away_against)}>{fmt(st?.away_against)}</b></div>
                      ) : (
                        <div className="m-mini m-compact"><span>L</span><b className={sRank[k].lv(st?.home)}>{fmt(st?.home)}</b><span>V</span><b className={sRank[k].lv(st?.away)}>{fmt(st?.away)}</b><span title="Promedio de los dos">Ø</span><b className={sRank[k].avg(st?.avg)}>{fmt(st?.avg)}</b></div>
                      )}
                    </div>
                  );
                })}
                {streaks.map((k) => (
                  <div key={k} className="m-block">
                    <span className="m-title">{kName[k]}</span>
                    <div className="m-mini">
                      <span>L</span><b className={`${kRank[k](r.streaks[k]?.home)} ${atMax(k, r.streaks[k]?.home, r.streaks[k]?.home_max) ? "at-max" : ""}`} title={atMax(k, r.streaks[k]?.home, r.streaks[k]?.home_max) ? MAX_TIP : undefined}>{atMax(k, r.streaks[k]?.home, r.streaks[k]?.home_max) && <i aria-hidden="true">🔥</i>}{r.streaks[k]?.home ?? "—"}{r.streaks[k]?.home_max != null && <small className="m-max" title="Racha máxima en las temporadas del perfil"> (máx {r.streaks[k].home_max})</small>}</b>
                      <span>V</span><b className={`${kRank[k](r.streaks[k]?.away)} ${atMax(k, r.streaks[k]?.away, r.streaks[k]?.away_max) ? "at-max" : ""}`} title={atMax(k, r.streaks[k]?.away, r.streaks[k]?.away_max) ? MAX_TIP : undefined}>{atMax(k, r.streaks[k]?.away, r.streaks[k]?.away_max) && <i aria-hidden="true">🔥</i>}{r.streaks[k]?.away ?? "—"}{r.streaks[k]?.away_max != null && <small className="m-max" title="Racha máxima en las temporadas del perfil"> (máx {r.streaks[k].away_max})</small>}</b>
                    </div>
                  </div>
                ))}
                {hasCrit && (
                  <div className="m-block">
                    <span className="m-title">Criterios</span>
                    {r.criteria ? (
                      <button className="crit-cell" title="Ver la tarjeta como en el Escáner" onClick={() => setCritRow(r)}>
                        {r.criteria.exact ? (<>
                          {/* analizado: los dos números, el del Escáner primero */}
                          <span><b className={`crit-avg ${r.criteria.weak ? "h0" : critBand(r.criteria.avg)}`}>{r.criteria.avg === null ? "—" : `${Math.round(r.criteria.avg)}%`}</b> <small className="crit-src exact">Escáner</small></span>
                          {r.criteria_league && (
                            <span title="Gratis: solo partidos de esta competición">
                              <b className={`crit-avg ${r.criteria_league.weak ? "h0" : critBand(r.criteria_league.avg)}`}>{r.criteria_league.avg === null ? "—" : `${Math.round(r.criteria_league.avg)}%`}</b>
                              {" "}<small className="crit-src">solo liga{r.criteria_league.weak ? " · pocos datos" : ""}</small>
                            </span>
                          )}
                        </>) : r.criteria.weak
                          ? <span><b className="crit-avg h0">{r.criteria.avg === null ? "—" : `${Math.round(r.criteria.avg)}%`}</b> <small className="crit-hint">· pocos datos{r.criteria.cup ? " (copa)" : ""}</small></span>
                          : <b className={`crit-avg ${critBand(r.criteria.avg)}`}>{r.criteria.avg === null ? "—" : `${Math.round(r.criteria.avg)}%`}</b>}
                        <span className="crit-dots">{r.criteria.items.filter((x) => x.status !== "off").map((x) => <i key={x.key} className={`crit-${x.status}`}>{DOT[x.status]}</i>)}</span>
                        {!r.criteria.exact && <small className="crit-src" title="Gratis: solo partidos de esta competición">solo liga · tocá para Escáner</small>}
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
            {critRow && (
              <EscanerCardModal row={critRow} market={markets[0]} marketName={mName[markets[0]] ?? markets[0]} profileId={profileId}
                onAnalyzed={onAnalyzed} onClose={() => setCritRow(null)} />
            )}
          </div>
  );
}
