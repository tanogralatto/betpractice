import { Fragment, useEffect, useState } from "react";
import type { Catalog, Row } from "../api";
import EscanerCardModal, { critBand } from "./EscanerCard";
import Flag from "./Flag";

/* Columnas de estadísticas elegidas por el usuario: lista compacta del teléfono,
   colores según el día (verde = de lo más alto de la lista) y orden tocando el título. */

export type ColMode = "lv" | "avg";
export type RightCol = "crit" | "real" | "book" | "value";
export interface ColCfg { order: string[]; mode: Record<string, ColMode>; right: RightCol }
export interface ColSort { id: string; dir: 1 | -1 }
/** id de columna: «s:clave» (estadística) o «k:clave» (racha); «r:right» es la columna fija de la derecha */
export interface Col { id: string; kind: "stat" | "streak"; key: string; name: string }

const CKEY = "cr:columnas-por-perfil";
const DEF: ColCfg = { order: [], mode: {}, right: "crit" };
export function loadColCfg(profileId: number): ColCfg {
  try { return { ...DEF, ...(JSON.parse(localStorage.getItem(CKEY) ?? "{}")[String(profileId)] ?? {}) }; } catch { return DEF; }
}
export function saveColCfg(profileId: number, c: ColCfg) {
  try { const all = JSON.parse(localStorage.getItem(CKEY) ?? "{}"); all[String(profileId)] = c; localStorage.setItem(CKEY, JSON.stringify(all)); } catch { /* nada */ }
}

/** Columnas en el orden elegido (lo que no tiene orden guardado va al final). */
export function orderedCols(stats: string[], streaks: string[], catalog: Catalog, order: string[]): Col[] {
  const sName = Object.fromEntries(catalog.stats.map((m) => [m.key, m.name]));
  const kName = Object.fromEntries(catalog.streaks.map((m) => [m.key, m.name]));
  const all: Col[] = [
    ...stats.map((key) => ({ id: `s:${key}`, kind: "stat" as const, key, name: sName[key] ?? key })),
    ...streaks.map((key) => ({ id: `k:${key}`, kind: "streak" as const, key, name: kName[key] ?? key })),
  ];
  const pos = (id: string) => { const i = order.indexOf(id); return i < 0 ? 999 : i; };
  return all.map((c, i) => [c, i] as const).sort((a, b) => pos(a[0].id) - pos(b[0].id) || a[1] - b[1]).map(([c]) => c);
}

/** Nombre muy corto para el título de la columna en el teléfono. */
export const tinyName = (n: string) => n
  .replace("Goles totales", "Goles").replace("Goles a favor", "G. fav").replace("Goles en contra", "G. contra")
  .replace("Goles 1er tiempo", "Goles 1T").replace("Corners (partido)", "Córn.").replace("Tiros totales (partido)", "Tiros")
  .replace("Tiros al arco (partido)", "Al arco").replace("Ataques peligrosos (equipo)", "At. pelig.").replace("Tarjetas amarillas (partido)", "Amarillas")
  .replace(/^HT Over /, "1T +").replace(/^HT Under /, "1T −").replace(/^Over /, "+").replace(/^Under /, "−")
  .replace("Ambos marcan", "Ambos").replace("Valla invicta", "Invicta").replace("Gana sin recibir", "G. s/rec.");

/** HT Under: el equipo llega con su racha igual a la máxima de las temporadas del perfil (y de al menos 1) */
export const atMax = (key: string, cur: number | null | undefined, max: number | null | undefined) =>
  key.startsWith("ht_under_") && cur != null && max != null && cur >= 1 && cur >= max;
export const MAX_TIP = "🔥 Llega en su racha máxima";

const mean = (a: number | null | undefined, b: number | null | undefined) =>
  a == null && b == null ? null : a == null ? b! : b == null ? a : (a + b) / 2;

/** Números de una celda: local y visitante, y el promedio (para el orden y el modo «un número»). */
export function cellVals(r: Row, c: Col): { home: number | null; away: number | null; avg: number | null } {
  if (c.kind === "stat") {
    const st = r.stats[c.key];
    return { home: st?.home ?? null, away: st?.away ?? null, avg: st?.avg ?? mean(st?.home, st?.away) };
  }
  const k = r.streaks[c.key];
  return { home: k?.home ?? null, away: k?.away ?? null, avg: k ? Math.max(k.home, k.away) : null };
}

/** Valor de la columna fija de la derecha (según el mercado principal). */
export function rightVal(r: Row, right: RightCol, market: string | undefined): number | null {
  if (right === "crit") return r.criteria && !r.criteria.weak ? r.criteria.avg : null;
  const m = market ? r.markets[market] : undefined;
  return m?.[right] ?? null;
}
export const RIGHT_NAME: Record<RightCol, string> = { crit: "Criterios %", real: "Cuota real", book: "Cuota casa", value: "Diferencia %" };
const RIGHT_TINY: Record<RightCol, string> = { crit: "Crit.", real: "Real", book: "Casa", value: "Dif." };

/** Valor con el que se ordena una columna (sin dato: al final). */
export function sortVal(r: Row, id: string, cfgRight: RightCol, market: string | undefined, cols: Col[]): number | null {
  if (id === "r:right") return rightVal(r, cfgRight, market);
  if (id === "c:crit") return rightVal(r, "crit", market);
  const c = cols.find((x) => x.id === id);
  return c ? cellVals(r, c).avg : null;
}
export function sortRows(rows: Row[], s: ColSort | null, cfgRight: RightCol, market: string | undefined, cols: Col[]): Row[] {
  if (!s) return rows;
  return [...rows].sort((a, b) => {
    const x = sortVal(a, s.id, cfgRight, market, cols), y = sortVal(b, s.id, cfgRight, market, cols);
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
    return (x - y) * s.dir;
  });
}
/** Tocar el título: primero mayor a menor, después menor a mayor, después sin ordenar. */
export const nextSort = (s: ColSort | null, id: string): ColSort | null =>
  !s || s.id !== id ? { id, dir: -1 } : s.dir === -1 ? { id, dir: 1 } : null;

/**
 * Color por posición entre los partidos del día: verde lo más alto, rojo lo más bajo
 * (con `low` al revés: para la cuota real, más baja es mejor). Con menos de 3 números distintos no pinta.
 */
export function ranker(vals: (number | null | undefined)[], low = false): (v: number | null | undefined) => string {
  const xs = vals.filter((v): v is number => v != null && Number.isFinite(v)).sort((a, b) => a - b);
  if (new Set(xs).size < 3) return () => "";
  return (v) => {
    if (v == null) return "";
    let lo = 0, hi = xs.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (xs[m] < v) lo = m + 1; else hi = m; }
    let p = lo / (xs.length - 1);
    if (low) p = 1 - p;
    return p >= 0.8 ? "rk5" : p >= 0.6 ? "rk4" : p >= 0.4 ? "rk3" : p >= 0.2 ? "rk2" : "rk1";
  };
}

const fmtN = (v: number | null | undefined, c: Col) => (v == null ? "—" : c.kind === "streak" ? String(Math.round(v)) : v.toFixed(v >= 9.95 ? 0 : 1));
const fmtR = (v: number | null, right: RightCol) => (v == null ? "—" : right === "crit" ? `${Math.round(v)}%` : right === "value" ? `${v > 0 ? "+" : ""}${v.toFixed(0)}%` : v.toFixed(2));

/** Lista compacta para el teléfono: una fila por partido con hasta 4 columnas elegidas y la columna fija. */
export function CompactList({ rows, cols, cfg, sort, onSort, markets, catalog, grouped, isFav, onFav, onTeams, onSample, profileId, onAnalyzed, empty }: {
  rows: Row[]; cols: Col[]; cfg: ColCfg; sort: ColSort | null; onSort: (s: ColSort | null) => void;
  markets: string[]; catalog: Catalog; grouped: boolean;
  isFav: (id: number) => boolean; onFav: (r: Row) => void; onTeams: (r: Row) => void; onSample: (r: Row) => void;
  profileId: number | null; onAnalyzed?: () => void; empty: string;
}) {
  const [open, setOpen] = useState<number | null>(null);
  const [critRow, setCritRow] = useState<Row | null>(null);
  const show = cols.slice(0, 4);
  const main = markets[0];
  const mName: Record<string, string> = Object.fromEntries(catalog.markets.map((m) => [m.key, m.name]));
  // un ranking por columna con todos los números del día (local y visitante juntos)
  const rank = Object.fromEntries(show.map((c) => {
    const all = rows.flatMap((r) => { const v = cellVals(r, c); return cfg.mode[c.id] === "avg" ? [v.avg] : [v.home, v.away]; });
    return [c.id, ranker(all)];
  }));
  const rRank = ranker(rows.map((r) => rightVal(r, cfg.right, main)), cfg.right === "real");
  // agrupadas por liga en el orden en que aparece cada una (con un orden por columna, sin agrupar)
  const groups: { key: string; rows: Row[] }[] = [];
  if (grouped) {
    const at = new Map<number, number>();
    for (const r of rows) {
      if (!at.has(r.league.id)) { at.set(r.league.id, groups.length); groups.push({ key: String(r.league.id), rows: [] }); }
      groups[at.get(r.league.id)!].rows.push(r);
    }
  } else groups.push({ key: "all", rows });
  const gridCols = `minmax(0, 1fr) ${show.map(() => "46px").join(" ")} 50px`;
  const head = (id: string, label: string, title: string) => {
    const on = sort?.id === id;
    return (
      <button key={id} className={`cl-h ${on ? "on" : ""}`} title={`${title}: tocá para ordenar`} aria-label={`Ordenar por ${title}`}
        onClick={() => onSort(nextSort(sort, id))}>{label}{on ? (sort!.dir === -1 ? " ▾" : " ▴") : ""}</button>
    );
  };
  return (
    <div className="cl" style={{ ["--cl-cols" as any]: gridCols }}>
      <div className="cl-head">
        <span className="cl-h0">Partido</span>
        {show.map((c) => head(c.id, tinyName(c.name), c.name))}
        {head("r:right", RIGHT_TINY[cfg.right], RIGHT_NAME[cfg.right])}
      </div>
      {groups.map((g) => (
        <Fragment key={g.key}>
          {grouped && g.rows[0] && (
            <div className="cl-lg"><Flag flag={g.rows[0].league.flag} title={g.rows[0].league.country} /> <b>{g.rows[0].league.name}</b> <span className="muted">· {g.rows[0].league.country}</span></div>
          )}
          {g.rows.map((r) => {
            const isOpen = open === r.id;
            const rv = rightVal(r, cfg.right, main);
            return (
              <div key={r.id} className={`cl-item ${isOpen ? "open" : ""}`}>
                <button className="cl-row" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : r.id)}>
                  <span className="cl-match">
                    <span className="cl-time">
                      {r.score ? <b className="score">{r.score.ft[0]}-{r.score.ft[1]}</b> : <b>{r.kickoff.slice(11, 16)}</b>}
                      {isFav(r.id) && <span className="cl-star" aria-label="En Favoritos">★</span>}
                      {!grouped && <span className="cl-lgmini"><Flag flag={r.league.flag} /> {r.league.name}</span>}
                    </span>
                    <span className="cl-team">{r.home.name}</span>
                    <span className="cl-team">{r.away.name}</span>
                  </span>
                  {show.map((c) => {
                    const v = cellVals(r, c), rk = rank[c.id];
                    if (r.pending) return <span key={c.id} className="cl-v muted">…</span>;
                    const k = c.kind === "streak" ? r.streaks[c.key] : undefined;
                    const mh = !!k && atMax(c.key, k.home, k.home_max), ma = !!k && atMax(c.key, k.away, k.away_max);
                    const cell = (val: number | null, cls: string, hot: boolean, who: string) => (
                      <b className={`${cls} ${hot ? "at-max" : ""}`} title={hot ? `${MAX_TIP} (${who})` : undefined}>{hot && <i aria-hidden="true">🔥</i>}{fmtN(val, c)}</b>
                    );
                    return cfg.mode[c.id] === "avg"
                      ? <span key={c.id} className="cl-v one">{cell(v.avg, rk(v.avg), mh || ma, mh && ma ? "los dos" : mh ? "local" : "visitante")}</span>
                      : <span key={c.id} className="cl-v">{cell(v.home, rk(v.home), mh, "local")}{cell(v.away, rk(v.away), ma, "visitante")}</span>;
                  })}
                  <span className="cl-v one cl-right">
                    <b className={cfg.right === "crit" ? (r.criteria?.weak ? "h0" : r.criteria ? critBand(r.criteria.avg) : "") : rRank(rv)}>{fmtR(rv, cfg.right)}</b>
                  </span>
                </button>
                {isOpen && (
                  <div className="cl-more">
                    {markets.slice(0, 3).map((k) => {
                      const m = r.markets[k];
                      return (
                        <div key={k} className="cl-odds">
                          <span className="muted">{mName[k] ?? k}</span>
                          <span>Real <b>{m?.real?.toFixed(2) ?? "—"}</b> <span className="muted">({m?.n ?? 0})</span></span>
                          <span>Casa <b>{m?.book?.toFixed(2) ?? "—"}</b></span>
                          {m?.value != null && <span className={`m-val ${m.value > 0 ? "pos" : m.value < 0 ? "neg" : ""}`}>{m.value > 0 ? "+" : ""}{m.value.toFixed(1)}%</span>}
                        </div>
                      );
                    })}
                    {cols.length > 4 && (
                      <div className="cl-rest">
                        {cols.slice(4).map((c) => { const v = cellVals(r, c); return <span key={c.id}>{tinyName(c.name)} <b>{fmtN(v.home, c)}</b>/<b>{fmtN(v.away, c)}</b></span>; })}
                      </div>
                    )}
                    <div className="cl-actions">
                      <button className={isFav(r.id) ? "on" : ""} onClick={() => onFav(r)}>{isFav(r.id) ? "★ Favorito" : "☆ Favorito"}</button>
                      <button onClick={() => onTeams(r)}>Partidos</button>
                      <button onClick={() => onSample(r)}>Muestra</button>
                      {r.criteria && <button onClick={() => setCritRow(r)}>Escáner</button>}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </Fragment>
      ))}
      {!rows.length && <div className="empty">{empty}</div>}
      {critRow && (
        <EscanerCardModal row={critRow} market={main} marketName={mName[main] ?? main} profileId={profileId}
          onAnalyzed={onAnalyzed} onClose={() => setCritRow(null)} />
      )}
    </div>
  );
}

/** Ventana «▦ Columnas»: elegir, ordenar, L/V o un número, y la columna fija de la derecha. */
export function ColumnsSheet({ catalog, stats, streaks, shownStats, shownStreaks, cfg, onChange, onSaveProfile, onClose }: {
  catalog: Catalog; stats: string[]; streaks: string[];
  /** lo que se ve de verdad: el perfil de criterios agrega columnas fijas */
  shownStats: string[]; shownStreaks: string[]; cfg: ColCfg;
  onChange: (stats: string[], streaks: string[], cfg: ColCfg) => void; onSaveProfile: () => Promise<void>; onClose: () => void;
}) {
  const [saved, setSaved] = useState(false);
  useEffect(() => setSaved(false), [stats, streaks]);
  const cols = orderedCols(shownStats, shownStreaks, catalog, cfg.order);
  const fixed = (c: Col) => !(c.kind === "stat" ? stats : streaks).includes(c.key);
  const nStats = shownStats.length, nStreaks = shownStreaks.length;
  const setOrder = (ids: string[]) => onChange(stats, streaks, { ...cfg, order: ids });
  const move = (i: number, d: -1 | 1) => {
    const ids = cols.map((c) => c.id); const j = i + d;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]]; setOrder(ids);
  };
  const remove = (c: Col) => c.kind === "stat"
    ? onChange(stats.filter((k) => k !== c.key), streaks, cfg)
    : onChange(stats, streaks.filter((k) => k !== c.key), cfg);
  const add = (kind: "stat" | "streak", key: string) => {
    const id = `${kind === "stat" ? "s" : "k"}:${key}`;
    const order = [...cols.map((c) => c.id), id];
    if (kind === "stat") onChange([...stats, key], streaks, { ...cfg, order });
    else onChange(stats, [...streaks, key], { ...cfg, order });
  };
  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal cols-sheet" role="dialog" aria-label="Columnas" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head"><b>▦ Columnas</b><button className="ghost" aria-label="Cerrar" onClick={onClose}>✕</button></div>
        <div className="modal-body">
          <div className="muted small">En el teléfono se ven las 4 primeras; en la computadora, todas. Son las mismas del perfil (hasta 5 estadísticas y 3 rachas).</div>
          <ol className="cs-list">
            {cols.map((c, i) => (
              <li key={c.id} className={i >= 4 ? "off" : ""}>
                <span className="cs-move">
                  <button className="ghost" disabled={i === 0} aria-label={`Subir ${c.name}`} onClick={() => move(i, -1)}>▲</button>
                  <button className="ghost" disabled={i === cols.length - 1} aria-label={`Bajar ${c.name}`} onClick={() => move(i, 1)}>▼</button>
                </span>
                <span className="cs-name">{c.name}<small className="muted">{c.kind === "streak" ? " · racha" : ""}{fixed(c) ? " · fija por criterios" : ""}{i >= 4 ? " · solo en compu" : ""}</small></span>
                <select aria-label={`Cómo mostrar ${c.name}`} value={cfg.mode[c.id] ?? "lv"}
                  onChange={(e) => onChange(stats, streaks, { ...cfg, mode: { ...cfg.mode, [c.id]: e.target.value as ColMode } })}>
                  <option value="lv">Local / Visitante</option>
                  <option value="avg">{c.kind === "streak" ? "Un número (el más alto)" : "Un número (promedio)"}</option>
                </select>
                {fixed(c) ? <span className="cs-fixed" title="La agrega el perfil de criterios">🔒</span>
                  : <button className="ghost" aria-label={`Quitar ${c.name}`} onClick={() => remove(c)}>✕</button>}
              </li>
            ))}
            {!cols.length && <li className="muted">Ninguna elegida todavía.</li>}
          </ol>
          <div className="cs-add">
            <select value="" disabled={nStats >= 5} onChange={(e) => e.target.value && add("stat", e.target.value)} aria-label="Agregar estadística">
              <option value="">{nStats >= 5 ? "Estadísticas: ya hay 5" : "＋ Estadística…"}</option>
              {catalog.stats.filter((s) => !shownStats.includes(s.key)).map((s) => <option key={s.key} value={s.key}>{s.name}</option>)}
            </select>
            <select value="" disabled={nStreaks >= 3} onChange={(e) => e.target.value && add("streak", e.target.value)} aria-label="Agregar racha">
              <option value="">{nStreaks >= 3 ? "Rachas: ya hay 3" : "＋ Racha…"}</option>
              {catalog.streaks.filter((s) => !shownStreaks.includes(s.key)).map((s) => <option key={s.key} value={s.key}>{s.name}</option>)}
            </select>
          </div>
          <label className="cs-right">Columna fija a la derecha
            <select value={cfg.right} onChange={(e) => onChange(stats, streaks, { ...cfg, right: e.target.value as RightCol })}>
              {(Object.keys(RIGHT_NAME) as RightCol[]).map((k) => <option key={k} value={k}>{RIGHT_NAME[k]}</option>)}
            </select>
          </label>
          <div className="muted small">Colores: verde = de los más altos de los partidos que estás viendo, rojo = de los más bajos{cfg.right === "real" ? " (en la cuota real, al revés: más baja es mejor)" : ""}. Tocá el título de una columna para ordenar.</div>
        </div>
        <div className="modal-foot row">
          <button onClick={async () => { await onSaveProfile(); setSaved(true); }} title="Que el perfil arranque siempre con estas columnas">{saved ? "✓ Guardado en el perfil" : "Guardar en el perfil"}</button>
          <button className="primary" onClick={onClose}>Listo</button>
        </div>
      </div>
    </div>
  );
}
