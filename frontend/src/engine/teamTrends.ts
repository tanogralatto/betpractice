/** Tendencias de los equipos: cada equipo por separado, con sus últimos partidos de la misma competición.
 *  Son frecuencias de partidos ya jugados (aciertos / partidos), no pronósticos. No gasta consultas. */
import { FT, MatchData, finished } from "./types";
import type { History } from "./analysis";
import { dayMatches, history, leagueReady, loadDay, repo, warmFromCache } from "../data/repo";

/** Un partido visto desde un equipo. hf/ha: goles al descanso (null si contradicen el resultado final). */
export interface Game { id: number; date: string; home: boolean; rival: string; comp: string | null; gf: number; ga: number; hf: number | null; ha: number | null }
export interface Freq { hits: number; n: number }
export type Test = (g: Game) => boolean | null;
export type Venue = "all" | "home" | "away";
export const SIZES = [5, 10, 20] as const;

export function toGame(m: FT, team: number, rival: string, comp: string | null = null): Game {
  const home = m.homeId === team, ok = m.hthg <= m.hg && m.htag <= m.ag;
  return {
    id: m.id, date: m.kickoff, home, rival, comp,
    gf: home ? m.hg : m.ag, ga: home ? m.ag : m.hg,
    hf: ok ? (home ? m.hthg : m.htag) : null, ha: ok ? (home ? m.htag : m.hthg) : null,
  };
}
export function freq(games: Game[], test: Test): Freq {
  const known = games.map(test).filter((v): v is boolean => v !== null);
  return { hits: known.filter(Boolean).length, n: known.length };
}
export const rate = (f: Freq | null): number | null => (f && f.n ? f.hits / f.n : null);
export function mean(games: Game[], value: (g: Game) => number | null): number | null {
  const v = games.map(value).filter((x): x is number => x !== null);
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
}
export const atVenue = (games: Game[], v: Venue) => (v === "all" ? games : games.filter((g) => g.home === (v === "home")));

const all = (g: Game) => g.gf + g.ga;
export const half1 = (g: Game) => (g.hf === null || g.ha === null ? null : g.hf + g.ha);
export const half2 = (g: Game) => { const h = half1(g); return h === null ? null : all(g) - h; };
const above = (v: number | null, line: number) => (v === null ? null : v > line);

// --- mercados y promedios de la ficha del partido -----------------------------------
export interface TeamMarket { key: string; name: string; group: string; test: Test }
export const TEAM_MARKETS: TeamMarket[] = [
  { key: "o15", name: "Over 1.5", group: "Goles del partido", test: (g) => all(g) > 1.5 },
  { key: "o25", name: "Over 2.5", group: "Goles del partido", test: (g) => all(g) > 2.5 },
  { key: "o35", name: "Over 3.5", group: "Goles del partido", test: (g) => all(g) > 3.5 },
  { key: "u25", name: "Under 2.5", group: "Goles del partido", test: (g) => all(g) < 2.5 },
  { key: "btts", name: "Ambos marcan", group: "Goles del partido", test: (g) => g.gf > 0 && g.ga > 0 },
  { key: "gf1", name: "Marca 1 o más", group: "Goles del equipo", test: (g) => g.gf >= 1 },
  { key: "gf2", name: "Marca 2 o más", group: "Goles del equipo", test: (g) => g.gf >= 2 },
  { key: "ga1", name: "Recibe 1 o más", group: "Goles del equipo", test: (g) => g.ga >= 1 },
  { key: "ga2", name: "Recibe 2 o más", group: "Goles del equipo", test: (g) => g.ga >= 2 },
  { key: "clean", name: "Valla invicta", group: "Goles del equipo", test: (g) => g.ga === 0 },
  { key: "ht05", name: "Gol en el 1T", group: "Por tiempos", test: (g) => above(half1(g), 0.5) },
  { key: "ht15", name: "2 o más en el 1T", group: "Por tiempos", test: (g) => above(half1(g), 1.5) },
  { key: "st05", name: "Gol en el 2T", group: "Por tiempos", test: (g) => above(half2(g), 0.5) },
  { key: "st15", name: "2 o más en el 2T", group: "Por tiempos", test: (g) => above(half2(g), 1.5) },
  { key: "win", name: "Gana", group: "Resultado", test: (g) => g.gf > g.ga },
  { key: "draw", name: "Empata", group: "Resultado", test: (g) => g.gf === g.ga },
  { key: "nolose", name: "No pierde", group: "Resultado", test: (g) => g.gf >= g.ga },
];
export const TEAM_MARKET = Object.fromEntries(TEAM_MARKETS.map((m) => [m.key, m])) as Record<string, TeamMarket>;

export interface TeamAvg { key: string; name: string; value: (g: Game) => number | null; good?: "high" | "low" }
export const TEAM_AVGS: TeamAvg[] = [
  { key: "gf", name: "Goles a favor", value: (g) => g.gf, good: "high" },
  { key: "ga", name: "Goles en contra", value: (g) => g.ga, good: "low" },
  { key: "tot", name: "Goles por partido", value: all },
  { key: "ht", name: "Goles en el 1T", value: half1 },
  { key: "st", name: "Goles en el 2T", value: half2 },
  { key: "pts", name: "Puntos por partido", value: (g) => (g.gf > g.ga ? 3 : g.gf === g.ga ? 1 : 0), good: "high" },
];
export const TEAM_AVG = Object.fromEntries(TEAM_AVGS.map((m) => [m.key, m])) as Record<string, TeamAvg>;

// --- tendencia de los dos equipos -----------------------------------------------------
export type Family = "total" | "scores" | "concedes" | "btts" | "result";
export type Dir = "over" | "under";
export interface Pattern {
  family: Family; line: number; dir: Dir;
  name: string; test: Test;
  /** lo que tiene que cumplir el rival: lo mismo (shared) o la contracara (uno marca / el otro recibe) */
  shared: boolean; rivalName: string; rivalTest: Test;
}
export const FAMILIES: { key: Family; name: string; lines: number[]; dirs: [string, string] }[] = [
  { key: "total", name: "Goles del partido", lines: [0.5, 1.5, 2.5, 3.5], dirs: ["Over", "Under"] },
  { key: "scores", name: "Goles que marca", lines: [0.5, 1.5, 2.5, 3.5], dirs: ["Over", "Under"] },
  { key: "concedes", name: "Goles que recibe", lines: [0.5, 1.5, 2.5, 3.5], dirs: ["Over", "Under"] },
  { key: "btts", name: "Ambos marcan", lines: [], dirs: ["Sí", "No"] },
  { key: "result", name: "Resultado", lines: [], dirs: ["Gana", "Pierde"] },
];

export function pattern(family: Family, line: number, dir: Dir): Pattern {
  const over = dir === "over";
  const cmp = (v: number) => (over ? v > line : v < line);
  const side = (what: "Marca" | "Recibe"): [string, Test] => {
    const goals = over ? `${Math.ceil(line)} o más` : line < 1 ? "0" : `${Math.floor(line)} o menos`;
    return [`${what} ${goals}`, what === "Marca" ? (g) => cmp(g.gf) : (g) => cmp(g.ga)];
  };
  const make = (own: [string, Test], rival: [string, Test], shared: boolean): Pattern =>
    ({ family, line, dir, name: own[0], test: own[1], rivalName: rival[0], rivalTest: rival[1], shared });
  switch (family) {
    case "total": { const x: [string, Test] = [`${over ? "Over" : "Under"} ${line} goles`, (g) => cmp(all(g))]; return make(x, x, true); }
    case "btts": { const x: [string, Test] = [`Ambos marcan · ${over ? "Sí" : "No"}`, (g) => (g.gf > 0 && g.ga > 0) === over]; return make(x, x, true); }
    case "scores": return make(side("Marca"), side("Recibe"), false);
    case "concedes": return make(side("Recibe"), side("Marca"), false);
    case "result": {
      const win: [string, Test] = ["Gana", (g) => g.gf > g.ga], lose: [string, Test] = ["Pierde", (g) => g.gf < g.ga];
      return over ? make(win, lose, false) : make(lose, win, false);
    }
  }
}

/** Aviso «alineados»: últimos 10 de la competición, muestra completa y 70% o más en LOS DOS equipos. */
export const ALIGN_SIZE = 10;
export const ALIGN_MIN = 0.7;
/** Muestra mínima cuando no se pide completa. */
export const PARTIAL_MIN = 5;
// en enteros: 7 de 10 es 70 %, sin errores de decimales
const reaches = (f: Freq, min: number) => f.n > 0 && f.hits * 100 >= Math.round(min * 100) * f.n;

export interface Match2 { pattern: Pattern; /** 0 = el local tiene la tendencia principal */ main: 0 | 1; home: Freq; away: Freq; aligned: boolean }
/** Cruza la tendencia en los dos equipos. Las que no son compartidas se miran en los dos sentidos. */
export function cross(home: Game[], away: Game[], p: Pattern, size: number, min: number): Match2[] {
  return (p.shared ? [0] : [0, 1]).map((main) => {
    const h = freq(home.slice(0, size), main === 0 ? p.test : p.rivalTest);
    const a = freq(away.slice(0, size), main === 0 ? p.rivalTest : p.test);
    const need = Math.max(min, ALIGN_MIN);
    return { pattern: p, main: main as 0 | 1, home: h, away: a, aligned: h.n >= size && a.n >= size && reaches(h, need) && reaches(a, need) };
  });
}
const ALERTS: Pattern[] = [
  pattern("total", 3.5, "over"), pattern("total", 2.5, "over"), pattern("total", 1.5, "over"), pattern("total", 2.5, "under"),
  pattern("btts", 0, "over"), pattern("btts", 0, "under"), pattern("scores", 1.5, "over"), pattern("result", 0, "over"),
];
const weaker = (x: Match2) => Math.min(rate(x.home) ?? 0, rate(x.away) ?? 0);
const both = (x: Match2) => (rate(x.home) ?? 0) + (rate(x.away) ?? 0);
/** Tendencias alineadas de un partido, primero la que tiene mejor al equipo más flojo. Un Over más bajo que otro
 *  que también se alinea va al final: ya está incluido. */
export function alignedList(home: Game[], away: Game[], size = ALIGN_SIZE): Match2[] {
  const found = ALERTS.flatMap((p) => cross(home, away, p, size, ALIGN_MIN)).filter((x) => x.aligned);
  const top = Math.max(0, ...found.filter((x) => x.pattern.family === "total" && x.pattern.dir === "over").map((x) => x.pattern.line));
  const extra = (x: Match2) => Number(x.pattern.family === "total" && x.pattern.dir === "over" && x.pattern.line < top);
  return found.sort((a, b) => extra(a) - extra(b) || weaker(b) - weaker(a) || both(b) - both(a));
}
/** «Local marca 2 o más · visita recibe 2 o más» */
export const matchName = (x: Match2) => x.pattern.shared ? x.pattern.name
  : `${x.main === 0 ? "Local" : "Visita"} ${x.pattern.name.toLowerCase()} · ${x.main === 0 ? "visita" : "local"} ${x.pattern.rivalName.toLowerCase()}`;

// --- lectura de lo guardado ---------------------------------------------------------------
const leagueCache = new WeakMap<History, Map<string, FT[]>>();
/** Partidos terminados de la competición en la temporada dada y la anterior, antes de `before`. */
function leagueMatches(league: number, season: number, before: string): FT[] {
  const h = history();
  if (!leagueCache.has(h)) leagueCache.set(h, new Map());
  const cache = leagueCache.get(h)!, key = `${league}:${season}`;
  if (!cache.has(key)) {
    const win = h.seasonWindow(league, season, 1);
    cache.set(key, [...repo.matches.values()].filter((m): m is FT => m.leagueId === league && win.has(m.seasonId) && finished(m)));
  }
  return cache.get(key)!.filter((m) => m.kickoff < before);
}
const teamName = (id: number) => repo.teams.get(id) ?? "?";
/** Partidos del equipo en la competición (temporada actual y anterior), del más nuevo al más viejo. */
export function leagueGames(league: number, season: number, team: number, before: string): Game[] {
  const h = history();
  return h.teamMatches(league, team, before, "both", h.seasonWindow(league, season, 1))
    .map((m) => toGame(m, team, teamName(m.homeId === team ? m.awayId : m.homeId)));
}

export interface LeagueBase { matches: number; freq: (t: Test, v: Venue) => Freq | null; mean: (f: (g: Game) => number | null, v: Venue) => number | null }
const LEAGUE_MIN = 30;
/** Lo habitual de la competición: cada partido visto desde el local y desde la visita. null con menos de 30 partidos. */
export function leagueBase(league: number, season: number, before: string): LeagueBase {
  const ms = leagueMatches(league, season, before);
  const home = ms.map((m) => toGame(m, m.homeId, "")), away = ms.map((m) => toGame(m, m.awayId, ""));
  const pick = (v: Venue) => (v === "home" ? home : v === "away" ? away : [...home, ...away]);
  const enough = ms.length >= LEAGUE_MIN;
  return { matches: ms.length, freq: (t, v) => (enough ? freq(pick(v), t) : null), mean: (f, v) => (enough ? mean(pick(v), f) : null) };
}
/** Equipos con partidos (jugados o por jugar) de la competición en esa temporada. */
export function leagueTeams(league: number, season: number): { id: number; name: string }[] {
  const ids = new Set<number>();
  for (const m of repo.matches.values()) if (m.leagueId === league && m.seasonId === season) { ids.add(m.homeId); ids.add(m.awayId); }
  return [...ids].map((id) => ({ id, name: teamName(id) })).sort((a, b) => a.name.localeCompare(b.name, "es"));
}

// --- partidos del día ---------------------------------------------------------------------
export interface DayGame { m: MatchData; home: string; away: string; league: { id: number; name: string; country: string; flag: string | null }; ready: boolean; hg: Game[]; ag: Game[]; aligned: Match2[] }
export interface DayData { games: DayGame[]; missing: number[] }
export async function teamDay(date: string): Promise<DayData> {
  await loadDay(date, false, true);
  const ms = dayMatches(date).filter((m) => m.status !== "CANC" && m.status !== "PST");
  const ids = [...new Set(ms.map((m) => m.leagueId))];
  await warmFromCache(ids, 1, false); // lo guardado en el dispositivo o la nube, sin gastar
  const missing = ids.filter((l) => !leagueReady(l, 0));
  // mismo corte para todo el día: ningún resultado de ese día cuenta
  const cut = `${date}T00:00`;
  const games = ms.map((m): DayGame => {
    const lg = repo.leagues.get(m.leagueId), ready = !missing.includes(m.leagueId);
    const hg = ready ? leagueGames(m.leagueId, m.seasonId, m.homeId, cut) : [], ag = ready ? leagueGames(m.leagueId, m.seasonId, m.awayId, cut) : [];
    return { m, home: teamName(m.homeId), away: teamName(m.awayId), league: { id: m.leagueId, name: lg?.name ?? "", country: lg?.country ?? "", flag: lg?.flag ?? null }, ready, hg, ag, aligned: alignedList(hg, ag) };
  });
  games.sort((a, b) => a.m.kickoff.localeCompare(b.m.kickoff) || a.m.id - b.m.id);
  return { games, missing };
}

export interface Filter { family: Family; line: number; dir: Dir; size: number; min: number; full: boolean }
export interface DayRow { g: DayGame; best: Match2; /** cada equipo llega por su lado al mínimo en lo que se le pide */ homeOk: boolean; awayOk: boolean }
/** Partidos con la tendencia elegida: primero los alineados, después por el equipo más flojo de los dos. */
export function dayRows(games: DayGame[], f: Filter): { rows: DayRow[]; full: number; withData: number; aligned: number } {
  const p = pattern(f.family, f.line, f.dir), need = f.full ? f.size : Math.min(PARTIAL_MIN, f.size);
  let full = 0, withData = 0;
  const rows: DayRow[] = [];
  for (const g of games) {
    if (!g.hg.length || !g.ag.length) continue;
    withData++;
    if (g.hg.length >= f.size && g.ag.length >= f.size) full++;
    const ok = (x: Freq) => x.n >= need && reaches(x, f.min);
    // al menos un equipo tiene la tendencia principal
    const opts = cross(g.hg, g.ag, p, f.size, f.min).filter((x) => (p.shared ? ok(x.home) || ok(x.away) : ok(x.main === 0 ? x.home : x.away)));
    if (!opts.length) continue;
    const best = opts.sort((a, b) => Number(b.aligned) - Number(a.aligned) || weaker(b) - weaker(a) || both(b) - both(a))[0];
    rows.push({ g, best, homeOk: ok(best.home), awayOk: ok(best.away) });
  }
  rows.sort((a, b) => Number(b.best.aligned) - Number(a.best.aligned) || weaker(b.best) - weaker(a.best) || both(b.best) - both(a.best) || a.g.m.kickoff.localeCompare(b.g.m.kickoff));
  return { rows, full, withData, aligned: rows.filter((r) => r.best.aligned).length };
}

// --- ranking de equipos --------------------------------------------------------------------
export interface RankRow { team: number; name: string; league: DayGame["league"]; own: Freq; base: number | null; games: Game[]; next: MatchData | null; nextHome: boolean; rival: string | null; rivalFreq: Freq | null; rivalGames: Game[]; aligned: boolean }
/** Equipos de las competiciones ya bajadas, por frecuencia. El próximo rival sale del calendario guardado. */
export function rankTeams(f: Filter, now: string): RankRow[] {
  const p = pattern(f.family, f.line, f.dir), need = f.full ? f.size : Math.min(PARTIAL_MIN, f.size), h = history();
  const next = new Map<string, MatchData>(), latest = new Map<number, number>();
  for (const m of repo.matches.values()) {
    if (!repo.seasonsLoaded.has(m.leagueId)) continue;
    const order = h.seasonOrder[m.leagueId] ?? [], cur = latest.get(m.leagueId);
    if (cur === undefined || order.indexOf(m.seasonId) > order.indexOf(cur)) latest.set(m.leagueId, m.seasonId);
    if (m.status !== "NS" || m.kickoff < now) continue;
    for (const t of [m.homeId, m.awayId]) { const k = `${m.leagueId}:${t}`, old = next.get(k); if (!old || m.kickoff < old.kickoff) next.set(k, m); }
  }
  const out: RankRow[] = [];
  for (const [lid, season] of latest) {
    const lg = repo.leagues.get(lid), league = { id: lid, name: lg?.name ?? "", country: lg?.country ?? "", flag: lg?.flag ?? null };
    if (/friendl|amistos/i.test(league.name)) continue;
    const base = rate(leagueBase(lid, season, now).freq(p.test, "all"));
    const games = new Map(leagueTeams(lid, season).map((t) => [t.id, { name: t.name, g: leagueGames(lid, season, t.id, now) }]));
    for (const [team, { name, g }] of games) {
      const own = freq(g.slice(0, f.size), p.test);
      if (own.n < need || !reaches(own, f.min)) continue;
      const nx = next.get(`${lid}:${team}`) ?? null, nextHome = nx?.homeId === team, rid = nx ? (nextHome ? nx.awayId : nx.homeId) : null;
      const rg = rid === null ? [] : games.get(rid)?.g ?? leagueGames(lid, season, rid, now), rf = rid === null ? null : freq(rg.slice(0, f.size), p.rivalTest), min = Math.max(f.min, ALIGN_MIN);
      out.push({ team, name, league, own, base, games: g, next: nx, nextHome, rival: rid === null ? null : teamName(rid), rivalFreq: rf, rivalGames: rg,
        aligned: !!rf && own.n >= f.size && rf.n >= f.size && reaches(own, min) && reaches(rf, min) });
    }
  }
  return out.sort((a, b) => (rate(b.own) ?? 0) - (rate(a.own) ?? 0) || b.own.n - a.own.n || a.name.localeCompare(b.name, "es"));
}

// --- fortalezas, rachas y evolución ---------------------------------------------------------
const STRENGTHS: { name: string; pct?: boolean; low?: boolean; value: (g: Game[]) => number | null }[] = [
  { name: "Goles a favor", value: (g) => mean(g, (x) => x.gf) },
  { name: "Goles en contra", low: true, value: (g) => mean(g, (x) => x.ga) },
  { name: "Puntos por partido", value: (g) => mean(g, TEAM_AVG.pts.value) },
  { name: "Partidos marcando", pct: true, value: (g) => rate(freq(g, TEAM_MARKET.gf1.test)) },
  { name: "Vallas invictas", pct: true, value: (g) => rate(freq(g, TEAM_MARKET.clean.test)) },
  { name: "Goles a favor en el 1T", value: (g) => mean(g, (x) => x.hf) },
  { name: "Goles en contra en el 1T", low: true, value: (g) => mean(g, (x) => x.ha) },
  { name: "Goles a favor en el 2T", value: (g) => mean(g, (x) => (x.hf === null ? null : x.gf - x.hf)) },
  { name: "Goles en contra en el 2T", low: true, value: (g) => mean(g, (x) => (x.ha === null ? null : x.ga - x.ha)) },
];
export interface Strength { name: string; pct: boolean; value: number; place: number; teams: number; kind: "strong" | "weak" }
/** Puesto del equipo en su competición. Solo se informa el mejor y el peor tercio (mínimo 8 partidos y 6 equipos). */
export function strengths(teams: Map<number, Game[]>, team: number): Strength[] {
  const pool = [...teams].filter(([, g]) => g.length >= 8);
  if (pool.length < 6 || !pool.some(([id]) => id === team)) return [];
  return STRENGTHS.flatMap((s): Strength[] => {
    const v = pool.map(([id, g]) => ({ id, v: s.value(g) })).filter((x): x is { id: number; v: number } => x.v !== null);
    const own = v.find((x) => x.id === team)?.v;
    if (own === undefined || v.length < 6) return [];
    const better = v.filter((x) => (s.low ? x.v < own - 1e-9 : x.v > own + 1e-9)).length;
    const worse = v.filter((x) => (s.low ? x.v > own + 1e-9 : x.v < own - 1e-9)).length;
    // con empates se cuenta el puesto menos favorable, para no exagerar
    const kind = v.length - worse <= v.length / 3 ? "strong" : v.length - better <= v.length / 3 ? "weak" : null;
    return kind ? [{ name: s.name, pct: !!s.pct, value: own, place: better + 1, teams: v.length, kind }] : [];
  });
}
/** Racha vigente (se cumple o no) y la más larga que se cumplió, en los partidos dados. */
export function streakOf(games: Game[], test: Test): { on: boolean; current: number; best: number; n: number } {
  const seq = games.map(test).filter((v): v is boolean => v !== null);
  let current = 0, best = 0, run = 0;
  while (current < seq.length && seq[current] === seq[0]) current++;
  for (const v of seq) { run = v ? run + 1 : 0; best = Math.max(best, run); }
  return { on: seq[0] ?? false, current, best, n: seq.length };
}
export const ROLL = 5;
/** Promedio de cada 5 partidos seguidos, del más viejo al más nuevo (hasta `points` puntos). */
export function rolling(games: Game[], value: (g: Game) => number | null, points: number): { v: number; g: Game }[] {
  const list = games.map((g) => ({ g, v: value(g) })).filter((x): x is { g: Game; v: number } => x.v !== null).slice(0, points + ROLL - 1).reverse();
  return list.slice(ROLL - 1).map((x, i) => ({ g: x.g, v: list.slice(i, i + ROLL).reduce((s, y) => s + y.v, 0) / ROLL }));
}
