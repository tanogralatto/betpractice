/** Tendencias: partidos del día ordenados por el % con que se cumplió un mercado en los últimos
 *  partidos de los dos equipos (goles, ambos marcan, corners, amarillas, tiros, faltas). */
import { MatchData, FT } from "./types";
import {
  confirmStatsCoverage, dayMatches, detailsCost, ensureDetails, ensureLeagues, history, leagueReady, loadDay, repo, statsCoverage, warmFromCache,
} from "../data/repo";

export type MetricKey = "goals" | "goals_ht" | "btts" | "corners" | "yellows" | "sot" | "shots" | "fouls";
export interface Metric {
  key: MetricKey; name: string; short: string;
  /** valor del partido (null = sin el dato) */
  value: (m: FT) => number | null;
  lines: number[]; line: number;
  /** necesita estadísticas por partido (se bajan aparte) */
  stats: boolean;
  /** clave del mercado de cuotas (para comparar con la casa), si existe */
  market?: (side: Side, line: number) => string;
}
export type Side = "over" | "under";

const sum = (a: number | null | undefined, b: number | null | undefined) => (a == null || b == null ? null : a + b);
const k1 = (l: number) => String(l).replace(".", "_");

export const METRICS: Metric[] = [
  { key: "goals", name: "Goles", short: "goles", value: (m) => m.hg + m.ag, lines: [0.5, 1.5, 2.5, 3.5, 4.5], line: 2.5, stats: false,
    market: (s, l) => `ou_${s}_${k1(l)}` },
  { key: "btts", name: "Ambos marcan", short: "ambos marcan", value: (m) => (m.hg > 0 && m.ag > 0 ? 1 : 0), lines: [0.5], line: 0.5, stats: false,
    market: (s) => (s === "over" ? "btts_yes" : "btts_no") },
  { key: "goals_ht", name: "Goles 1T", short: "goles 1T", value: (m) => m.hthg + m.htag, lines: [0.5, 1.5, 2.5], line: 0.5, stats: false,
    market: (s, l) => `ou_ht_${s}_${k1(l)}` },
  { key: "corners", name: "Córners", short: "córners", value: (m) => sum(m.hc, m.ac), lines: [7.5, 8.5, 9.5, 10.5, 11.5], line: 9.5, stats: true,
    market: (s, l) => `corners_${s}_${k1(l)}` },
  { key: "yellows", name: "Amarillas", short: "amarillas", value: (m) => sum(m.hy, m.ay), lines: [2.5, 3.5, 4.5, 5.5], line: 3.5, stats: true },
  { key: "sot", name: "Tiros al arco", short: "al arco", value: (m) => sum(m.hsot, m.asot), lines: [5.5, 6.5, 7.5, 8.5, 9.5, 10.5], line: 7.5, stats: true },
  { key: "shots", name: "Tiros", short: "tiros", value: (m) => sum(m.hs, m.as), lines: [18.5, 20.5, 22.5, 24.5, 26.5], line: 22.5, stats: true },
  { key: "fouls", name: "Faltas", short: "faltas", value: (m) => sum(m.hf, m.af), lines: [18.5, 20.5, 22.5, 24.5, 26.5, 28.5], line: 22.5, stats: true },
];
export const METRIC = Object.fromEntries(METRICS.map((m) => [m.key, m])) as Record<MetricKey, Metric>;

/** «Over 2.5 goles», «Ambos marcan · No», «Under 9.5 córners». */
export function marketLabel(metric: Metric, side: Side, line: number): string {
  if (metric.key === "btts") return `Ambos marcan · ${side === "over" ? "Sí" : "No"}`;
  return `${side === "over" ? "Over" : "Under"} ${line} ${metric.short}`;
}

export interface TrendsReq {
  date: string; metric: MetricKey; side: Side; line: number;
  /** cantidad de partidos de cada equipo; 0 = toda la temporada actual */
  last: number;
  /** split = local solo en casa y visita solo fuera; all = todos sus partidos */
  roles: "split" | "all";
  /** null = todas las ligas del día */
  leagues: number[] | null;
}
export interface TeamPart { name: string; hits: number; n: number; avg: number | null; games: { id: number; date: string; rival: string; home: boolean; score: string; value: number; hit: boolean }[] }
export interface TrendRow {
  id: number; kickoff: string; status: string; score: string | null;
  league: { id: number; name: string; country: string; flag: string | null };
  pct: number | null; hits: number; n: number; avg: number | null;
  home: TeamPart; away: TeamPart;
  /** últimos resultados de los dos equipos juntos (más reciente primero): true = se cumplió */
  form: boolean[];
  real: number | null; book: number | null; value: number | null;
  /** la liga no tiene esa estadística en API-Football */
  noStats: boolean;
}
export interface TrendsRes {
  rows: TrendRow[];
  total: number; leaguesTotal: number;
  /** ligas del día sin su temporada bajada (no entran) */
  missingLeagues: number;
  /** consultas para bajar las estadísticas que faltan (solo mercados de estadísticas) */
  statsCost: number; statsLeagues: number;
  demo: boolean;
}

const hitOf = (v: number, side: Side, line: number) => (side === "over" ? v > line : v < line);

function part(name: string, games: FT[], teamId: number, metric: Metric, side: Side, line: number): TeamPart {
  const out: TeamPart["games"] = [];
  for (const m of games) {
    const v = metric.value(m);
    if (v === null) continue;
    const home = m.homeId === teamId;
    out.push({
      id: m.id, date: m.kickoff.slice(0, 10), home, value: v, hit: hitOf(v, side, line),
      rival: repo.teams.get(home ? m.awayId : m.homeId) ?? "?", score: `${m.hg}-${m.ag}`,
    });
  }
  const hits = out.filter((g) => g.hit).length;
  return { name, hits, n: out.length, avg: out.length ? out.reduce((s, g) => s + g.value, 0) / out.length : null, games: out };
}

function teamGames(m: MatchData, team: number, role: "home" | "away" | "both", last: number): FT[] {
  const h = history();
  const seasons = last ? null : h.seasonWindow(m.leagueId, m.seasonId, 0);
  return h.teamMatches(m.leagueId, team, m.kickoff, role, seasons, last || null);
}

const best = (prices: Record<string, number> | undefined) => {
  const v = Object.values(prices ?? {}).filter((x) => Number.isFinite(x));
  return v.length ? Math.max(...v) : null;
};

/** Ligas del día que entran (elegidas y con su temporada actual ya bajada). */
function dayLeagues(req: TrendsReq) {
  const all = dayMatches(req.date).filter((m) => m.status !== "CANC" && m.status !== "PST");
  const pick = req.leagues ? new Set(req.leagues) : null;
  const inLeagues = all.filter((m) => !pick || pick.has(m.leagueId));
  const ids = [...new Set(inLeagues.map((m) => m.leagueId))];
  const ready = ids.filter((l) => leagueReady(l, 0));
  return { all, inLeagues, ids, ready };
}

export async function trends(req: TrendsReq): Promise<TrendsRes> {
  // la lista del día: si ya hay una copia guardada no se gasta nada
  await loadDay(req.date, false, true);
  const metric = METRIC[req.metric];
  // ligas guardadas en el dispositivo o la nube: se usan sin gastar consultas
  await warmFromCache(dayLeagues(req).ids.filter((l) => !leagueReady(l, 0)), 1, false);
  const { all, inLeagues, ids, ready } = dayLeagues(req);
  const readySet = new Set(ready);
  const window = req.last || 40;
  // estadísticas: solo se leen las guardadas; bajar las que faltan es con loadTrendStats
  let statsCost = 0, statsLeagues = 0;
  if (metric.stats && repo.mode === "api") {
    for (const l of ready) {
      if (statsCoverage(l) === false) continue;
      const c = await detailsCost(l, window, metric.key === "fouls");
      if (c) { statsCost += c; statsLeagues++; }
    }
  }
  const rows: TrendRow[] = [];
  for (const m of inLeagues) {
    if (!readySet.has(m.leagueId)) continue;
    const split = req.roles === "split";
    const hg = teamGames(m, m.homeId, split ? "home" : "both", req.last);
    const ag = teamGames(m, m.awayId, split ? "away" : "both", req.last);
    const home = part(repo.teams.get(m.homeId) ?? "Local", hg, m.homeId, metric, req.side, req.line);
    const away = part(repo.teams.get(m.awayId) ?? "Visita", ag, m.awayId, metric, req.side, req.line);
    // unión sin repetir (si se enfrentaron entre sí cuenta una vez), como la cuota real
    const merged = new Map<number, TeamPart["games"][number]>();
    for (const g of [...home.games, ...away.games]) if (!merged.has(g.id)) merged.set(g.id, g);
    const games = [...merged.values()].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
    const hits = games.filter((g) => g.hit).length, n = games.length;
    const pct = n ? hits / n : null;
    const real = pct ? 1 / pct : null;
    const mk = metric.market?.(req.side, req.line);
    const book = mk ? best(repo.odds[m.id]?.[mk]) : null;
    const lg = repo.leagues.get(m.leagueId);
    rows.push({
      id: m.id, kickoff: m.kickoff, status: m.status,
      score: m.status !== "NS" && m.hg !== null && m.ag !== null ? `${m.hg}-${m.ag}` : null,
      league: { id: m.leagueId, name: lg?.name ?? "", country: lg?.country ?? "", flag: lg?.flag ?? null },
      pct, hits, n, avg: n ? games.reduce((s, g) => s + g.value, 0) / n : null,
      home, away, form: games.slice(0, 10).map((g) => g.hit),
      real, book, value: book && real ? (book / real - 1) * 100 : null,
      noStats: metric.stats && n === 0 && statsCoverage(m.leagueId) === false,
    });
  }
  rows.sort((a, b) => (b.pct ?? -1) - (a.pct ?? -1) || b.n - a.n || a.kickoff.localeCompare(b.kickoff));
  return {
    rows, total: all.length, leaguesTotal: new Set(all.map((m) => m.leagueId)).size,
    missingLeagues: ids.length - ready.length, statsCost, statsLeagues, demo: repo.mode !== "api",
  };
}

/** Baja las temporadas que faltan de las ligas del día (1 consulta por liga). */
export function loadTrendLeagues(req: TrendsReq): number {
  const { ids, ready } = dayLeagues(req);
  const missing = ids.filter((l) => !ready.includes(l));
  ensureLeagues(missing, 0);
  return missing.length;
}

/** Baja las estadísticas que faltan para el mercado elegido. Devuelve las consultas gastadas. */
export async function loadTrendStats(req: TrendsReq): Promise<number> {
  const metric = METRIC[req.metric];
  if (!metric.stats) return 0;
  const { ready } = dayLeagues(req);
  let calls = 0;
  for (const l of ready) {
    // ¿la liga tiene estadísticas? (1 consulta la primera vez, queda guardado)
    if (statsCoverage(l) === null) await confirmStatsCoverage(l);
    if (statsCoverage(l) === false) continue;
    calls += await ensureDetails(l, req.last || 40, metric.key === "fouls");
  }
  return calls;
}
