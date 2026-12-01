/**
 * Criterios (método del Escáner): 7 tramos de partidos anteriores y, en cada uno, cuántas veces se dio
 * el mercado principal. Un criterio "cumple" si tiene al menos `min_hits` aciertos con al menos
 * `min_valid` partidos válidos; si no llega a los válidos, queda "no evaluable".
 * El promedio descriptivo es el promedio de los % de los criterios activos (no es una probabilidad).
 */
import type { CriteriaProfile, CriteriaRow, CriterionCfg, TeamCard } from "../api";
import type { MarketDef } from "./catalog";
import { usable } from "./analysis";
import { FT } from "./types";

export const CRITERION_KINDS: Record<CriterionCfg["kind"], string> = {
  home_all: "Local · últimos",
  home_home: "Local · en casa",
  away_all: "Visitante · últimos",
  away_away: "Visitante · fuera",
  h2h: "Cruces entre ellos · últimos",
};

/** Los 7 criterios del Escáner con sus valores por defecto. */
export const ESCANER_ITEMS: CriterionCfg[] = [
  { key: "l20", label: "HL20", kind: "home_all", enabled: true, n: 20, min_hits: 14, min_valid: 20 },
  { key: "lc10", label: "HL10H", kind: "home_home", enabled: true, n: 10, min_hits: 7, min_valid: 10 },
  { key: "l6", label: "HL6", kind: "home_all", enabled: true, n: 6, min_hits: 4, min_valid: 6 },
  { key: "v20", label: "AL20", kind: "away_all", enabled: true, n: 20, min_hits: 14, min_valid: 20 },
  { key: "vf10", label: "AL10A", kind: "away_away", enabled: true, n: 10, min_hits: 7, min_valid: 10 },
  { key: "v6", label: "AL6", kind: "away_all", enabled: true, n: 6, min_hits: 4, min_valid: 6 },
  { key: "h2h", label: "H2H", kind: "h2h", enabled: true, n: 8, min_hits: 3, min_valid: 4 },
];
export const escanerDefault = (id: number): CriteriaProfile =>
  ({ id, name: "Escáner estándar", items: ESCANER_ITEMS.map((x) => ({ ...x })) });

/** Partidos de cada tramo, ya ordenados del más nuevo al más viejo y anteriores al partido. */
export interface CriteriaSource { home: FT[]; away: FT[]; h2h: FT[] }

export function evalCriteria(cp: CriteriaProfile, src: CriteriaSource, homeId: number, awayId: number, mk: MarketDef, exact: boolean): CriteriaRow {
  const pick = (c: CriterionCfg): FT[] => {
    const xs = c.kind === "home_all" ? src.home
      : c.kind === "home_home" ? src.home.filter((m) => m.homeId === homeId)
      : c.kind === "away_all" ? src.away
      : c.kind === "away_away" ? src.away.filter((m) => m.awayId === awayId)
      : src.h2h;
    return xs.slice(0, Math.max(0, c.n));
  };
  const items = cp.items.map((c) => {
    const ok = usable(pick(c), mk);
    const hits = ok.filter((m) => mk.check(m)).length, valid = ok.length;
    const pct = valid ? (hits / valid) * 100 : null;
    const status: CriteriaRow["items"][number]["status"] =
      !c.enabled ? "off" : valid < c.min_valid ? "ne" : hits >= c.min_hits ? "ok" : "no";
    return { key: c.key, label: c.label, kind: c.kind, hits, valid, n: c.n, pct, status };
  });
  const on = items.filter((x) => x.status !== "off");
  const evaluable = on.filter((x) => x.status !== "ne").length;
  // como el Escáner, el promedio usa todos los % activos; si ninguno llega a los válidos queda marcado «pocos datos»
  const pcts = on.map((x) => x.pct).filter((x): x is number => x !== null);
  return {
    avg: pcts.length ? Math.round((pcts.reduce((a, b) => a + b, 0) / pcts.length) * 10) / 10 : null,
    min: pcts.length ? Math.round(Math.min(...pcts) * 10) / 10 : null,
    n: pcts.length, pass: on.length > 0 && on.every((x) => x.status === "ok"), exact, items, evaluable, weak: evaluable === 0,
  };
}

/** Bloque de un equipo de la tarjeta del Escáner: racha de gol en el 1T, últimos 10, % del mercado y goles. */
export function teamCard(name: string, role: TeamCard["role"], teamId: number, ms: FT[], mk: MarketDef): TeamCard {
  const ht = (m: FT) => m.hthg + m.htag >= 1;
  let streak: TeamCard["streak"] = null;
  if (ms.length) {
    const goal = ht(ms[0]);
    let cur = 0;
    for (const m of ms) { if (ht(m) === goal) cur++; else break; }
    let maxNo = 0, run = 0;
    for (const m of ms) { if (ht(m)) run = 0; else { run++; if (run > maxNo) maxNo = run; } }
    streak = { goal, cur, max_no: maxNo, last: ms.slice(0, 10).map((m) => (ht(m) ? 1 : 0)) };
  }
  const ok = usable(ms, mk);
  const avg = (f: (m: FT) => number) => (ms.length ? Math.round((ms.reduce((a, m) => a + f(m), 0) / ms.length) * 100) / 100 : null);
  const isHome = (m: FT) => m.homeId === teamId;
  return {
    name, role, n: ms.length, streak, mk: { hits: ok.filter((m) => mk.check(m)).length, n: ok.length },
    total: avg((m) => m.hg + m.ag), gf: avg((m) => (isHome(m) ? m.hg : m.ag)), ga: avg((m) => (isHome(m) ? m.ag : m.hg)),
    ht: avg((m) => m.hthg + m.htag),
  };
}
