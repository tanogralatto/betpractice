/** API de la página: todo se calcula en el navegador con los datos del depósito (data/repo.ts). */
import type {
  TeamGame, TeamMatchesResponse,
  Catalog, LeagueNode, OddsResponse, Preset, PresetConfig, PrematchRequest, PrematchResponse, Row, SampleResponse, SubKind, UserProfile,
} from "../api";
import * as A from "./analysis";
import { BEST, BOOKMAKERS, BOOKMAKER_KEYS, CATEGORIES, MARKETS, MARKETS_BY_KEY, STATS, STATS_BY_KEY, STREAKS, STREAKS_BY_KEY } from "./catalog";
import { countFilters, rowPasses } from "./filters";
import { load as loadStore, newId, save } from "./store";
import { FT, MatchData, finished, ga, gf } from "./types";
import * as AF from "../data/apiFootball";
import { Cache } from "../data/storage";
import { cloud, fetchTelegramAlerts, listSharedFavs, listTelegramFavs, VIP_OFFSET, listSharedPresets, listSharedProfiles, publishSharedFavs, publishSharedPresets, publishSharedProfiles } from "../data/cloud";
import type { SharedFav } from "../data/cloud";
import { confirmLeagueType, confirmStatsCoverage, ensureDetails, h2hGames, h2hKey, isCup, loadLeagueSeasons, notifyChange, peekH2H, peekTeamGames, statsCoverage, teamGames, teamKey } from "../data/repo";
import { hasCopy } from "../data/tiered";
import { evalCriteria, escanerDefault, teamCard } from "./criteria";
import type { CriteriaProfile, EscanerCard } from "../api";
import { warmFromCache } from "../data/repo";
import { LS } from "../data/storage";
import { dayMatches, ensureLeagues, ensureOdds, history, leagueReady, loadDay, onChange, refresh, repo, setMode, warmOdds } from "../data/repo";

export interface Meta { generated_at: string; provider: string; today: string; leagues_synced?: string[] }

/** Más de esta cantidad de ligas sin historial: se pide confirmación antes de gastar consultas. */
const AUTO_LOAD_MAX = 25;

// --- perfiles ---------------------------------------------------------------
function fullProfile(p: ReturnType<typeof loadStore>["profiles"][number]): UserProfile {
  const s = loadStore().subs;
  const f = <T extends { id: number }>(list: T[], id: number | null) => (list.find((x) => x.id === id) ?? null) as any;
  return {
    ...p,
    real_odds_profile: f(s.real_odds, p.real_odds_profile_id), ppg_profile: f(s.ppg, p.ppg_profile_id),
    stats_profile: f(s.stats, p.stats_profile_id), streaks_profile: f(s.streaks, p.streaks_profile_id),
    criteria_profile: f(loadStore().criteria ?? [], p.criteria_profile_id ?? null),
  };
}
const FK: Record<SubKind, keyof UserProfile> = {
  real_odds: "real_odds_profile_id", ppg: "ppg_profile_id", stats: "stats_profile_id", streaks: "streaks_profile_id",
};
const clean = (b: Partial<UserProfile>) => ({
  name: String(b.name ?? "").trim() || "Perfil",
  real_odds_profile_id: b.real_odds_profile_id ?? null, ppg_profile_id: b.ppg_profile_id ?? null,
  stats_profile_id: b.stats_profile_id ?? null, streaks_profile_id: b.streaks_profile_id ?? null,
  criteria_profile_id: b.criteria_profile_id ?? null,
  fav_leagues: b.fav_leagues ?? [], fav_markets: (b.fav_markets ?? []).slice(0, 10), fav_stats: (b.fav_stats ?? []).slice(0, 5),
  fav_streaks: (b.fav_streaks ?? []).slice(0, 3), fav_bookmakers: b.fav_bookmakers ?? [],
});
function getProfile(id: number | null): UserProfile {
  const ps = loadStore().profiles;
  return fullProfile(ps.find((p) => p.id === id) ?? ps.find((p) => p.is_active) ?? ps[0]);
}

// --- Pre partido ------------------------------------------------------------
const r2 = (v: number | null, d = 2) => (v === null ? null : Math.round(v * 10 ** d) / 10 ** d);

function bookPrice(prices: Record<string, number> | undefined, bk: string): [number | null, string | null] {
  if (!prices) return [null, null];
  if (bk === BEST) {
    const best = Object.entries(prices).sort((a, b) => b[1] - a[1])[0];
    return best ? [best[1], best[0]] : [null, null];
  }
  return prices[bk] !== undefined ? [prices[bk], bk] : [null, null];
}

// --- «Analizar como el Escáner»: últimos partidos de cada equipo en todas las competiciones + H2H ---
// (los mismos datos del botón «Partidos»: se guardan 6 h y se comparten). Quedan en memoria por partido.
const exact = new Map<number, { home: FT[]; away: FT[]; h2h: FT[] }>();
function exactSource(m: MatchData) { return exact.get(m.id) ?? null; }
const before = (xs: MatchData[], m: MatchData): FT[] =>
  xs.filter((x): x is FT => finished(x) && x.id !== m.id && x.kickoff < m.kickoff).sort((a, b) => (a.kickoff > b.kickoff ? -1 : 1));
/** Tarjeta del Escáner con lo que ya está calculado (sin gastar consultas), para guardarla en Favoritos:
 *  los criterios como se ven en la lista (exactos si ya se analizó) y el bloque de equipos con la
 *  competición del partido (liga: actual + anterior; copa: esa copa, las temporadas bajadas). */
function snapshotCard(r: Row, profileId: number | null, market?: string): EscanerCard | null {
  const m = repo.matches.get(r.id), p = getProfile(profileId);
  if (!m || !p.criteria_profile || !r.criteria) return null;
  const mk = MARKETS_BY_KEY[market ?? "ou_ht_over_0_5"] ?? MARKETS_BY_KEY.ou_ht_over_0_5;
  const cup = isCup(m.leagueId), back = cup ? 4 : 1;
  const h = history(), win = h.seasonWindow(m.leagueId, m.seasonId, back);
  const ms = (t: number) => h.teamMatches(m.leagueId, t, m.kickoff, "both", win);
  const lg = repo.leagues.get(m.leagueId)?.name ?? "";
  return {
    criteria: r.criteria,
    home: teamCard(r.home.name, "local", m.homeId, ms(m.homeId), mk),
    away: teamCard(r.away.name, "visita", m.awayId, ms(m.awayId), mk),
    scope: cup ? `solo ${lg}` : `solo ${lg} · temporada actual + anterior`,
  };
}

/** Tarjeta como la del Escáner para un partido: analiza como el Escáner (todas las competiciones) y arma
 *  el bloque de cada equipo con su liga (actual + anterior) o, si es copa, con esa copa (últimas 5 temporadas). */
async function escanerCard(id: number, profileId: number | null, market: string): Promise<EscanerCard> {
  const m = repo.matches.get(id);
  if (!m) throw new Error("Partido no encontrado");
  const p = getProfile(profileId), mk = MARKETS_BY_KEY[market] ?? MARKETS_BY_KEY.ou_ht_over_0_5;
  await analyzeExact([id]);
  const cup = await confirmLeagueType(m.leagueId);
  const back = cup ? 4 : 1;
  await loadLeagueSeasons(m.leagueId, back);
  const h = history();
  const win = h.seasonWindow(m.leagueId, m.seasonId, back);
  const ms = (t: number) => h.teamMatches(m.leagueId, t, m.kickoff, "both", win);
  const lg = repo.leagues.get(m.leagueId)?.name ?? "";
  const ex = exactSource(m);
  return {
    criteria: p.criteria_profile && ex ? evalCriteria(p.criteria_profile, ex, m.homeId, m.awayId, mk, true) : null,
    home: teamCard(repo.teams.get(m.homeId) ?? "Local", "local", m.homeId, ms(m.homeId), mk),
    away: teamCard(repo.teams.get(m.awayId) ?? "Visita", "visita", m.awayId, ms(m.awayId), mk),
    scope: cup ? `solo ${lg} · últimas 5 temporadas` : `solo ${lg} · temporada actual + anterior`,
  };
}

/** Recupera, sin gastar consultas, el análisis «como el Escáner» de los partidos cuyos datos ya están
 *  guardados (en este dispositivo o en la nube: los analizó cualquiera de ustedes en las últimas horas).
 *  Se intenta una vez por partido y sesión; si recupera alguno, avisa para recalcular la lista. */
const peekedExact = new Set<number>();
async function restoreExact(ms: MatchData[]): Promise<void> {
  const todo = ms.filter((m) => !exact.has(m.id) && !peekedExact.has(m.id)).slice(0, 150);
  if (!todo.length) return;
  todo.forEach((m) => peekedExact.add(m.id));
  let n = 0;
  for (let i = 0; i < todo.length; i += 10) {
    await Promise.all(todo.slice(i, i + 10).map(async (m) => {
      const [th, ta, hh] = await Promise.all([peekTeamGames(m.homeId), peekTeamGames(m.awayId), peekH2H(m.homeId, m.awayId)].map((p) => p.catch(() => null)));
      if (!th || !ta || !hh || exact.has(m.id)) return;
      exact.set(m.id, { home: before(th, m), away: before(ta, m), h2h: before(hh, m) });
      n++;
    }));
  }
  if (n) notifyChange();
}

/** Cuántas consultas gastaría «Analizar como el Escáner» con estos partidos: solo cuenta lo que no está
 *  guardado en este dispositivo ni en la nube compartida (lo que bajó cualquiera de ustedes). */
async function estimateExact(ids: number[]): Promise<number> {
  const keys = new Map<string, number>();
  for (const id of ids) {
    const m = repo.matches.get(id);
    if (!m || exact.has(id)) continue;
    for (const k of [teamKey(m.homeId), teamKey(m.awayId), h2hKey(m.homeId, m.awayId)]) keys.set(k.key, k.ttl);
  }
  const list = [...keys];
  let missing = 0;
  for (let i = 0; i < list.length; i += 20)
    missing += (await Promise.all(list.slice(i, i + 20).map(([k, ttl]) => hasCopy(k, ttl).catch(() => false)))).filter((x) => !x).length;
  return missing;
}

/** Baja (o toma de lo guardado) los datos exactos de estos partidos. Devuelve cuántos quedaron listos. */
async function analyzeExact(ids: number[]): Promise<number> {
  let n = 0;
  const one = async (id: number) => {
    const m = repo.matches.get(id);
    if (!m) return;
    if (exact.has(id)) { n++; return; }
    try {
      const [th, ta, hh] = await Promise.all([teamGames(m.homeId), teamGames(m.awayId), h2hGames(m.homeId, m.awayId)]);
      exact.set(id, { home: before(th.matches, m), away: before(ta.matches, m), h2h: before(hh.matches, m) });
      n++;
    } catch { /* sin datos: queda con los de la liga */ }
  };
  for (let i = 0; i < ids.length; i += 5) await Promise.all(ids.slice(i, i + 5).map(one)); // de a 5 partidos
  return n;
}

function buildRow(m: MatchData, p: UserProfile, markets: string[], stats: string[], streaks: string[], bookmaker: string, ready: boolean): Row {
  const h = history();
  const ro = p.real_odds_profile, pp = p.ppg_profile, sp = p.stats_profile, kp = p.streaks_profile;
  const sample = ro && ready ? A.realOddsSample(h, m, ro.sample, ro.home_as as A.Role, ro.away_as as A.Role) : { home: [], away: [], merged: [] };
  const lg = repo.leagues.get(m.leagueId)!;
  const row: Row = {
    id: m.id, kickoff: m.kickoff, status: m.status, pending: !ready,
    league: { id: lg.id, name: lg.name, country: lg.country, country_code: null, flag: lg.flag },
    home: { id: m.homeId, name: repo.teams.get(m.homeId) ?? "?", ppg: ready ? r2(A.ppg(h, m, m.homeId, (pp?.home_as ?? "both") as A.Role)) : null },
    away: { id: m.awayId, name: repo.teams.get(m.awayId) ?? "?", ppg: ready ? r2(A.ppg(h, m, m.awayId, (pp?.away_as ?? "both") as A.Role)) : null },
    score: (m.status === "FT" || m.status === "LIVE") && m.hg !== null ? { ft: [m.hg, m.ag!], ht: [m.hthg, m.htag] } : null,
    sample_n: sample.merged.length, sample_home_n: sample.home.length, sample_away_n: sample.away.length,
    markets: {}, stats: {}, streaks: {},
  };
  for (const k of markets) {
    const mk = MARKETS_BY_KEY[k];
    if (!mk) continue;
    const res = A.realOdds(sample.merged, mk);
    const [book, bk] = bookPrice(repo.odds[m.id]?.[k], bookmaker);
    row.markets[k] = { real: r2(res.odds), prob: r2(res.prob, 4), hits: res.hits, n: res.n, book, bookmaker: bk, value: r2(A.valuePct(book, res.odds), 1) };
  }
  if (!ready) return row;
  for (const k of stats) {
    const st = STATS_BY_KEY[k];
    if (!st || !sp) continue;
    const [hv, nh] = A.teamStat(h, m, m.homeId, sp.home_as as A.Role, sp.seasons, st);
    const [av, na] = A.teamStat(h, m, m.awayId, sp.away_as as A.Role, sp.seasons, st);
    row.stats[k] = { home: r2(hv), away: r2(av), avg: r2(A.avgOf(hv, av)), n_home: nh, n_away: na };
    if (st.against) {
      // por equipo: además de lo que hace (home/away), lo que le hacen
      const ag = { ...st, value: st.against };
      row.stats[k].home_against = r2(A.teamStat(h, m, m.homeId, sp.home_as as A.Role, sp.seasons, ag)[0]);
      row.stats[k].away_against = r2(A.teamStat(h, m, m.awayId, sp.away_as as A.Role, sp.seasons, ag)[0]);
    }
  }
  for (const k of streaks) {
    const sd = STREAKS_BY_KEY[k];
    if (!sd || !kp) continue;
    row.streaks[k] = {
      home: A.teamStreak(h, m, m.homeId, kp.home_as as A.Role, kp.seasons, sd),
      away: A.teamStreak(h, m, m.awayId, kp.away_as as A.Role, kp.seasons, sd),
      home_max: A.teamStreakMax(h, m, m.homeId, kp.home_as as A.Role, kp.seasons, sd),
      away_max: A.teamStreakMax(h, m, m.awayId, kp.away_as as A.Role, kp.seasons, sd),
    };
  }
  // Criterios (método Escáner) sobre el mercado principal: con los partidos de la liga (gratis) o,
  // si ya se pidió «Analizar como el Escáner», con los de todas las competiciones.
  const cp = p.criteria_profile, mk0 = MARKETS_BY_KEY[markets[0]];
  if (cp && mk0) {
    const ex = exactSource(m);
    // «solo liga» (gratis), siempre; y, si ya se analizó, el del Escáner (todas las competiciones)
    let league = evalCriteria(cp, {
      home: h.teamMatches(m.leagueId, m.homeId, m.kickoff, "both", null),
      away: h.teamMatches(m.leagueId, m.awayId, m.kickoff, "both", null),
      h2h: h.teamMatches(m.leagueId, m.homeId, m.kickoff, "both", null).filter((x) => x.homeId === m.awayId || x.awayId === m.awayId),
    }, m.homeId, m.awayId, mk0, false);
    // en copas, con los partidos del torneo casi nunca alcanza: se pide analizar
    if (isCup(m.leagueId)) league = { ...league, cup: true, weak: true, pass: false };
    if (ex) { row.criteria = evalCriteria(cp, ex, m.homeId, m.awayId, mk0, true); row.criteria_league = league; }
    else row.criteria = league;
  }
  return row;
}

const EXTRA: Record<string, number> = { last_8: 1, current: 0, current_plus_1: 1, current_plus_2: 2, current_plus_3: 3 };
const extraSeasons = (p: UserProfile) =>
  Math.max(EXTRA[p.real_odds_profile?.sample ?? "current_plus_1"] ?? 1, EXTRA[p.stats_profile?.seasons ?? "current"] ?? 0,
    EXTRA[p.streaks_profile?.seasons ?? "current"] ?? 0);

const SORTS: Record<string, (a: Row, b: Row) => number> = {
  time: (a, b) => a.kickoff.localeCompare(b.kickoff) || a.league.name.localeCompare(b.league.name),
  league: (a, b) => a.league.country.localeCompare(b.league.country) || a.league.name.localeCompare(b.league.name) || a.kickoff.localeCompare(b.kickoff),
  ppg_home: (a, b) => (b.home.ppg ?? -1) - (a.home.ppg ?? -1) || a.kickoff.localeCompare(b.kickoff),
  ppg_away: (a, b) => (b.away.ppg ?? -1) - (a.away.ppg ?? -1) || a.kickoff.localeCompare(b.kickoff),
};

/** Orden por el mercado principal (el primero elegido). Los partidos sin dato van al final. */
function byMarket(sort: string, main: string | undefined): ((a: Row, b: Row) => number) | null {
  const field = { value: "value", real: "real", book: "book" }[sort] as "value" | "real" | "book" | undefined;
  if (!field || !main) return null;
  const desc = field !== "real"; // valor y cuota de la casa: mayor primero; cuota real: menor primero (más probable)
  return (a, b) => {
    const x = a.markets[main]?.[field] ?? null, y = b.markets[main]?.[field] ?? null;
    if (x === null || y === null) return x === y ? SORTS.time(a, b) : x === null ? 1 : -1;
    return (desc ? y - x : x - y) || SORTS.time(a, b);
  };
}

/** Con un perfil que usa criterios se muestran siempre Goles totales y Goles 1T (estadísticas) y
 *  HT Over / Under 0.5 (rachas), además de los que tenga elegidos (máximo 3 de cada uno). */
const CRIT_STATS = ["goals_total", "goals_ht_total"], CRIT_STREAKS = ["ht_over_0_5", "ht_under_0_5"];
// Con datos reales solo hay goles (la temporada por liga no trae corners, tiros, ataques ni tarjetas):
// esas estadísticas no se ofrecen ni se muestran. Con los datos de prueba sí están.
const GOAL_STATS = new Set(["goals_total", "goals_for", "goals_against", "goals_ht_total"]);
// corners, tiros y amarillas: solo en las ligas elegidas en «Corners, tiros y tarjetas» (ataques peligrosos no los da API-Football)
const DETAIL_STATS = new Set(["corners", "shots", "shots_on_target", "yellow_cards", "corners_team", "shots_team", "sot_team", "yellow_team"]);
const statAvailable = (k: string) => repo.mode !== "api" || GOAL_STATS.has(k) || DETAIL_STATS.has(k);

/** Configuración de «Corners, tiros y tarjetas»: ligas elegidas y cuántos partidos de cada equipo. */
export interface StatsExt { leagues: number[]; window: number }
const SEXT = "cr:estadisticas-extra";
function getStatsExt(): StatsExt {
  try { const x = JSON.parse(localStorage.getItem(SEXT) ?? "null"); if (x && Array.isArray(x.leagues)) return { leagues: x.leagues, window: Number(x.window) || 10 }; } catch { /* nada */ }
  return { leagues: [], window: 10 };
}
function setStatsExt(x: StatsExt): void {
  try { localStorage.setItem(SEXT, JSON.stringify(x)); } catch { /* nada */ }
  for (const l of x.leagues) void confirmStatsCoverage(l); // 1 consulta por liga nueva, queda guardada
  notifyChange();
}
function critColumns(p: UserProfile, statsIn: string[], streaks: string[]): [string[], string[]] {
  const stats = statsIn.filter(statAvailable);
  if (!p.criteria_profile) return [stats.slice(0, 5), streaks.slice(0, 3)];
  return [[...new Set([...CRIT_STATS, ...stats])].slice(0, 5), [...new Set([...CRIT_STREAKS, ...streaks])].slice(0, 3)];
}

/** Orden por criterios: promedio descriptivo o criterio más bajo, de mayor a menor (sin dato al final). */
function byCriteria(sort: string): ((a: Row, b: Row) => number) | null {
  const f = sort === "crit_avg" ? "avg" : sort === "crit_min" ? "min" : null;
  if (!f) return null;
  return (a, b) => {
    const v = (r: Row) => (r.criteria && !r.criteria.weak ? r.criteria[f] : null); // «pocos datos» va al final
    const x = v(a), y = v(b);
    if (x === null || y === null) return x === y ? SORTS.time(a, b) : x === null ? 1 : -1;
    return y - x || SORTS.time(a, b);
  };
}

/** Orden por racha ("streak:<clave>"): primero la racha más alta entre local y visitante, después la suma. */
function byStreak(sort: string): ((a: Row, b: Row) => number) | null {
  if (!sort.startsWith("streak:")) return null;
  const k = sort.slice(7);
  const top = (r: Row) => { const c = r.streaks[k]; return c ? [Math.max(c.home, c.away), c.home + c.away] : [-1, -1]; };
  return (a, b) => { const [x1, x2] = top(a), [y1, y2] = top(b); return y1 - x1 || y2 - x2 || SORTS.time(a, b); };
}

const confirmedAll = new Set<string>(); // días en que el usuario aceptó calcular todas las ligas
const ALWAYS_ALL = "cr:siempre-todas"; // "no volver a preguntar"

// Al abrir la página no se baja nada de la API (salvo la lista del día si no hay ninguna copia):
// se usa lo guardado hasta que el usuario elige ligas, toca ↻ Actualizar o "Calcular todas".
let armed = false;

async function prematch(req: PrematchRequest): Promise<PrematchResponse> {
  if (!pubDone && cloud.user && repo.mode === "api") { schedulePublish(5000); void importShared().catch(() => false); }
  if (!presetsPubDone && cloud.user && repo.mode === "api") schedulePresets(5000);
  if (req.fetch || req.load_all) armed = true;
  await loadDay(req.date, false, !armed);
  const p = getProfile(req.profile_id);
  const markets = req.markets ?? p.fav_markets;
  const [stats, streaks] = critColumns(p, req.stats ?? p.fav_stats, req.streaks ?? p.fav_streaks);
  const bookmaker = req.bookmaker || p.fav_bookmakers[0] || BEST;
  const all = dayMatches(req.date).filter((m) => m.status !== "CANC");
  const countries = new Map<string, { country: string; code: string | null; flag: string | null; count: number; league_ids: Set<number>; per: Map<number, number> }>();
  for (const m of all) {
    const lg = repo.leagues.get(m.leagueId)!;
    const c = countries.get(lg.country) ?? { country: lg.country, code: null, flag: lg.flag, count: 0, league_ids: new Set<number>(), per: new Map<number, number>() };
    c.count++;
    c.league_ids.add(lg.id);
    c.per.set(lg.id, (c.per.get(lg.id) ?? 0) + 1);
    countries.set(lg.country, c);
  }
  const fav = new Set(p.fav_leagues);
  const leagues = new Set(req.leagues);
  const inLeagues = all.filter((m) => !leagues.size || leagues.has(m.leagueId));
  // estado: por jugar / en juego / terminados (postergados y suspendidos solo con «todos»)
  const PHASE: Record<string, (m: MatchData) => boolean> = { ns: (m) => m.status === "NS", live: (m) => m.status === "LIVE", ft: (m) => m.status === "FT" };
  const phase_counts = { ns: inLeagues.filter(PHASE.ns).length, live: inLeagues.filter(PHASE.live).length, ft: inLeagues.filter(PHASE.ft).length };
  const selected = req.phase && PHASE[req.phase] ? inLeagues.filter(PHASE[req.phase]) : inLeagues;

  // Historial y cuotas: se piden solo para las ligas que se están mirando.
  const extra = extraSeasons(p);
  const needed = [...new Set(selected.map((m) => m.leagueId))];
  // lo que ya está guardado en el navegador se usa sin preguntar (no gasta consultas)
  await warmFromCache(needed.filter((l) => !leagueReady(l, extra)), extra, armed);
  const missing = needed.filter((l) => !leagueReady(l, extra));
  if (req.load_all) confirmedAll.add(req.date);
  if (req.load_all === "always") LS.set(ALWAYS_ALL, true);
  const oddsLeagues = [...new Set(selected.filter((m) => m.status === "NS").map((m) => m.leagueId))];
  // "Todos" (sin ligas elegidas) no baja nada solo: hay que elegir países/ligas o aceptar "Calcular todas"
  const auto = armed && ((leagues.size > 0 && missing.length <= AUTO_LOAD_MAX) || confirmedAll.has(req.date) || LS.get(ALWAYS_ALL, false));
  if (!armed) await warmOdds(req.date, oddsLeagues);
  if (auto) {
    // corners, tiros y tarjetas de las ligas elegidas que se están mirando (ya bajadas)
    const sx = getStatsExt();
    for (const l of needed) if (sx.leagues.includes(l) && leagueReady(l, extra) && statsCoverage(l) !== false) void ensureDetails(l, sx.window).catch(() => 0);
    ensureLeagues(missing, extra);
    ensureOdds(req.date, oddsLeagues);
  }

  if (p.criteria_profile && repo.mode === "api") void restoreExact(selected.filter((m) => leagueReady(m.leagueId, extra)));
  // también se calculan las estadísticas que se usan en filtros aunque no tengan columna
  const calcStats = [...new Set([...stats, ...Object.keys(req.filters?.stats ?? {}).filter(statAvailable)])];
  let rows = selected.map((m) => buildRow(m, p, markets, calcStats, streaks, bookmaker, leagueReady(m.leagueId, extra)));
  if (req.hide_without_odds && markets.length) rows = rows.filter((r) => r.markets[markets[0]]?.book != null);
  // solo cuentan los filtros con algún valor (abrir Filtros y dejarlo vacío no esconde nada)
  const hasFilters = countFilters(req.filters) > 0;
  // partidos para «Analizar como el Escáner»: TODOS los que se están mirando, también los que el filtro esconde
  // (si no, un partido con % gratis bajo o «pocos datos» nunca llegaría al % del Escáner)
  const analyze_ids = rows.filter((r) => r.criteria && !r.criteria.exact && !r.pending).map((r) => r.id);
  const before_n = rows.length;
  const hidden_pending = hasFilters ? rows.filter((r) => r.pending).length : 0;
  const hidden_weak = req.filters?.criteria ? rows.filter((r) => !r.pending && r.criteria?.weak && !rowPasses(r, req.filters)).length : 0;
  rows = rows.filter((r) => (r.pending && hasFilters ? false : rowPasses(r, req.filters)));
  const hidden_other = before_n - rows.length - hidden_pending - hidden_weak;
  rows.sort(byMarket(req.sort, markets[0]) ?? byStreak(req.sort) ?? byCriteria(req.sort) ?? SORTS[req.sort] ?? SORTS.time);
  return {
    date: req.date, profile: { id: p.id, name: p.name }, markets, stats, streaks, bookmaker, rows,
    shown: rows.length, shown_leagues: new Set(rows.map((r) => r.league.id)).size,
    total: all.length, total_leagues: new Set(all.map((m) => m.leagueId)).size,
    favorites_count: all.filter((m) => !fav.size || fav.has(m.leagueId)).length,
    countries: [...countries.values()].map(({ per, ...c }) => ({
      ...c, league_ids: [...c.league_ids].sort((a, b) => a - b),
      // ligas del país que juegan ese día, con cuántos partidos (para elegirlas desde la bandera)
      leagues: [...per].map(([id, count]) => ({ id, name: repo.leagues.get(id)?.name ?? String(id), count }))
        .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
    }))
      .sort((a, b) => b.count - a.count || a.country.localeCompare(b.country)),
    loading: repo.loading.size,
    phase_counts, analyze_ids, hidden: { pending: hidden_pending, weak: hidden_weak, other: Math.max(0, hidden_other) },
    pending_leagues: auto || !armed ? 0 : missing.length,
    waiting: !armed && repo.mode === "api",
    waiting_leagues: armed ? 0 : missing.length,
    pending_calls: auto ? 0 : missing.length * (extra + 1) + needed.length,
    errors: [...new Set(repo.errors)],
    mode: repo.mode,
    always_all: LS.get(ALWAYS_ALL, false),
  };
}

async function sample(id: number, profileId: number | null, marketKey: string): Promise<SampleResponse> {
  const m = repo.matches.get(id);
  if (!m) throw new Error("Partido no encontrado");
  const ro = getProfile(profileId).real_odds_profile!;
  const s = A.realOddsSample(history(), m, ro.sample, ro.home_as as A.Role, ro.away_as as A.Role);
  const mk = MARKETS_BY_KEY[marketKey] ?? MARKETS_BY_KEY.ou_ht_over_0_5;
  const res = A.realOdds(s.merged, mk);
  const used = new Set(A.usable(s.merged, mk).map((x) => x.id));
  const hs = new Set(s.home.map((x) => x.id)), as = new Set(s.away.map((x) => x.id));
  const { check, needs, ...market } = mk;
  return {
    match: { id, home: repo.teams.get(m.homeId)!, away: repo.teams.get(m.awayId)!, league: repo.leagues.get(m.leagueId)!.name, kickoff: m.kickoff },
    profile: { name: ro.name, sample: ro.sample, home_as: ro.home_as, away_as: ro.away_as },
    market, real: r2(res.odds), hits: res.hits, n: res.n, n_home: s.home.length, n_away: s.away.length,
    matches: s.merged.map((x) => ({
      id: x.id, date: x.kickoff, home: repo.teams.get(x.homeId)!, away: repo.teams.get(x.awayId)!,
      ft: [x.hg, x.ag], ht: [x.hthg, x.htag], hit: used.has(x.id) ? mk.check(x) : null,
      from: hs.has(x.id) && as.has(x.id) ? "both" : hs.has(x.id) ? "home" : "away",
    })),
  };
}

/** Partidos jugados de cada equipo antes del partido, y los enfrentamientos entre ellos. */
async function teamMatches(id: number, profileId: number | null, marketKey: string, scope: "league" | "all"): Promise<TeamMatchesResponse> {
  const m = repo.matches.get(id);
  if (!m) throw new Error("Partido no encontrado");
  const h = history();
  const mk = MARKETS_BY_KEY[marketKey] ?? MARKETS_BY_KEY.ou_ht_over_0_5;
  const ro = getProfile(profileId).real_odds_profile;
  const inSample = new Set(ro ? A.realOddsSample(h, m, ro.sample, ro.home_as as A.Role, ro.away_as as A.Role).merged.map((x) => x.id) : []);
  const leagueName = (lid: number, extra?: Map<number, string>) => repo.leagues.get(lid)?.name ?? extra?.get(lid) ?? "";
  const teamName = (tid: number, extra?: Map<number, string>) => repo.teams.get(tid) ?? extra?.get(tid) ?? "?";
  const before = (x: MatchData) => finished(x) && x.kickoff < m.kickoff && x.id !== m.id;
  const fmt = (list: MatchData[], team: number | null, ex?: { leagues: Map<number, string>; teams: Map<number, string> }) =>
    list.filter(before).sort((a, b) => b.kickoff.localeCompare(a.kickoff)).map((x) => {
      const f = x as FT;
      const res: TeamGame["result"] = team === null ? null : gf(f, team) > ga(f, team) ? "G" : gf(f, team) === ga(f, team) ? "E" : "P";
      const ok = !(mk.needs === "goals" && x.detail === false) && !(mk.needs === "corners" && x.hc === null);
      return {
        id: x.id, date: x.kickoff, league: leagueName(x.leagueId, ex?.leagues), same_league: x.leagueId === m.leagueId,
        home: teamName(x.homeId, ex?.teams), away: teamName(x.awayId, ex?.teams), home_id: x.homeId, away_id: x.awayId,
        ft: [f.hg, f.ag] as [number, number], ht: [f.hthg, f.htag] as [number, number], result: res,
        hit: ok ? mk.check(f) : null, in_sample: inSample.has(x.id),
      };
    });

  const fromHistory = (team: number) => h.teamMatches(m.leagueId, team, m.kickoff, "both", null);
  let home, away, h2h;
  if (scope === "all" && repo.mode === "api") {
    const [th, ta, hh] = await Promise.all([teamGames(m.homeId), teamGames(m.awayId), h2hGames(m.homeId, m.awayId)]);
    home = fmt(th.matches, m.homeId, th);
    away = fmt(ta.matches, m.awayId, ta);
    h2h = fmt(hh.matches, null, hh);
  } else {
    home = fmt(fromHistory(m.homeId), m.homeId);
    away = fmt(fromHistory(m.awayId), m.awayId);
    h2h = fmt(fromHistory(m.homeId).filter((x) => x.homeId === m.awayId || x.awayId === m.awayId), null);
  }
  const { check, needs, ...market } = mk;
  return {
    match: { id, home: teamName(m.homeId), away: teamName(m.awayId), home_id: m.homeId, away_id: m.awayId,
      league: leagueName(m.leagueId), kickoff: m.kickoff },
    market, scope: repo.mode === "api" ? scope : "league", can_all: repo.mode === "api", home, away, h2h,
  };
}

// --- Mis partidos (favoritos, historial y apuestas) ---------------------------------
export interface FavResult { ft: [number, number]; ht: [number | null, number | null]; hit: boolean | null }
export interface FavSnap {
  id: number; date: string; kickoff: string; league: string; country?: string; home: string; away: string; saved_at: string;
  market: string | null; real: number | null; real_n?: number; book: number | null; bookmaker: string | null; value: number | null;
  /** monto apostado (null = no aposté) y cuota a la que se tomó */
  stake?: number | null; odds_taken?: number | null;
  /** resultado guardado cuando terminó (queda en el historial aunque ya no se puedan bajar los datos) */
  result?: FavResult | null;
  /** cruce con las alertas de Telegram (+0,5 1T): found = la cuota en vivo llegó al mínimo */
  /** envío al seguimiento de Telegram (⭐ Favoritos de la otra app): created/exists = lo sigue el programa de alertas */
  tg_follow?: "created" | "exists" | "denied" | "error" | null;
  tg?: { checked_at: number; found: boolean; odd: number | null; minute: number | null;
    result: "won" | "lost" | "push" | "pending" | null; doubtful: boolean; estimated: boolean } | null;
  updated_at?: number;
  /** lo agregó otra persona (lista compartida) */
  added_by?: string;
  /** perfil con el que se marcó (para separar los métodos en Mis partidos) y criterios de ese momento */
  profile?: string;
  /** id del perfil (propio) con el que se marcó: si se le cambia el nombre, la etiqueta se actualiza */
  profile_id?: number;
  crit?: { avg: number | null; pass: boolean; exact: boolean; weak?: boolean } | null;
  /** tarjeta del Escáner tal como se vio al marcar ⭐ (solo si el perfil usa criterios) */
  card?: EscanerCard | null;
}
const OLD_PROFILE = "GOL 1er TIEMPO"; // los favoritos de antes de las etiquetas
const OLD_PROFILE_ID = 10; // id del perfil «GOL 1er TIEMPO» que viene de fábrica
/** Pone en mis favoritos el nombre actual de su perfil (si se le cambió el nombre). Devuelve si cambió algo. */
function retagProfiles(f: Record<string, FavSnap>): boolean {
  const names = new Map(loadStore().profiles.map((p) => [p.id, p.name]));
  let changed = false;
  for (const x of Object.values(f)) {
    if (x.added_by) continue; // los que agregó otra persona llevan el nombre de su perfil
    if (x.profile_id == null && x.profile === OLD_PROFILE && names.has(OLD_PROFILE_ID)) x.profile_id = OLD_PROFILE_ID;
    const now = x.profile_id != null ? names.get(x.profile_id) : undefined;
    if (now && now !== x.profile) { x.profile = now; x.updated_at = Date.now(); changed = true; }
  }
  return changed;
}
const FAVS = "cr:favoritos", DELETED = "cr:favoritos-borrados";
// 💎 Favoritos VIP: lista aparte, con la misma forma (y su propio historial y ROI)
export type FavList = "fav" | "vip";
const VIPS = "cr:favoritos-vip", VIP_DELETED = "cr:favoritos-vip-borrados";
const keyOf = (l: FavList) => (l === "vip" ? VIPS : FAVS), delOf = (l: FavList) => (l === "vip" ? VIP_DELETED : DELETED);
const favMap = (l: FavList = "fav") => LS.get<Record<string, FavSnap>>(keyOf(l), {});
// Mis favoritos también se publican en «👥 Compartidos» (sin monto ni cuota tomada).
// La primera vez que se puede, se publican todos los que ya había (así aparecen los anteriores).
let pubTimer: ReturnType<typeof setTimeout> | undefined, pubDone = false;
// Presets: los míos se publican para que los vean las demás personas (nunca se borra uno guardado).
let presetsTimer: ReturnType<typeof setTimeout> | undefined, presetsPubDone = false;
function schedulePresets(ms = 2000) {
  clearTimeout(presetsTimer);
  presetsTimer = setTimeout(() => {
    void publishSharedPresets(loadStore().presets).then((ran) => { if (ran) presetsPubDone = true; });
    // mis perfiles (no las copias de los de otra persona), con toda su configuración
    const own = loadStore().profiles.filter((p) => !p.shared_from).map((p) => {
      const f = fullProfile(p);
      return { id: p.id, name: p.name, config: {
        name: p.name, fav_leagues: p.fav_leagues, fav_markets: p.fav_markets, fav_stats: p.fav_stats,
        fav_streaks: p.fav_streaks, fav_bookmakers: p.fav_bookmakers,
        real_odds: f.real_odds_profile, ppg: f.ppg_profile, stats: f.stats_profile, streaks: f.streaks_profile, criteria: f.criteria_profile ?? null,
      } };
    });
    void publishSharedProfiles(own);
  }, ms);
}

/** Trae los perfiles de las demás personas como copias que se actualizan solas («Nombre (Juan)»).
 *  Sus sub-perfiles se buscan entre los míos con la misma configuración; si no hay, se agregan.
 *  Nunca se tocan mis perfiles. Devuelve si cambió algo. */
async function syncSharedProfiles(): Promise<boolean> {
  if (repo.mode !== "api") return false;
  const list = await listSharedProfiles();
  if (!list) return false; // no se pudo leer: no se borra nada
  const s = loadStore();
  s.criteria = s.criteria ?? [];
  const same = (a: any, b: any) => { const { id: _a, name: _b, ...x } = a ?? {}; const { id: _c, name: _d, ...y } = b ?? {}; return JSON.stringify(x) === JSON.stringify(y); };
  const sub = (k: SubKind, o: any, owner: string): number | null => {
    if (!o) return null;
    const found = (s.subs[k] as any[]).find((x) => same(x, o));
    if (found) return found.id;
    const n = { ...o, id: newId(s), name: `${o.name} (${owner})` };
    (s.subs[k] as any[]).push(n);
    return n.id;
  };
  const crit = (o: CriteriaProfile | null, owner: string): number | null => {
    if (!o) return null;
    const found = s.criteria!.find((x) => JSON.stringify(x.items) === JSON.stringify(o.items));
    if (found) return found.id;
    const n = { ...o, id: newId(s), name: `${o.name} (${owner})` };
    s.criteria!.push(n);
    return n.id;
  };
  let changed = false;
  const keys = new Set<string>();
  for (const d of list) {
    const key = `${d.by}_${d.id}`, c = d.config as any;
    keys.add(key);
    const fields = {
      name: `${c.name} (${d.name})`, shared_from: key, shared_owner: d.name,
      real_odds_profile_id: sub("real_odds", c.real_odds, d.name), ppg_profile_id: sub("ppg", c.ppg, d.name),
      stats_profile_id: sub("stats", c.stats, d.name), streaks_profile_id: sub("streaks", c.streaks, d.name),
      criteria_profile_id: crit(c.criteria, d.name),
      fav_leagues: c.fav_leagues ?? [], fav_markets: c.fav_markets ?? [], fav_stats: c.fav_stats ?? [],
      fav_streaks: c.fav_streaks ?? [], fav_bookmakers: c.fav_bookmakers ?? [],
    };
    const cur = s.profiles.find((p) => p.shared_from === key);
    if (!cur) { s.profiles.push({ id: newId(s), is_active: false, ...fields }); changed = true; }
    else if (JSON.stringify({ ...cur, id: 0, is_active: false }) !== JSON.stringify({ ...cur, ...fields, id: 0, is_active: false })) { Object.assign(cur, fields); changed = true; }
  }
  // los que esa persona borró
  const gone = s.profiles.filter((p) => p.shared_from && !keys.has(p.shared_from));
  if (gone.length) {
    const wasActive = gone.some((p) => p.is_active);
    s.profiles = s.profiles.filter((p) => !gone.includes(p));
    if (wasActive || !s.profiles.some((p) => p.is_active)) s.profiles[0].is_active = true;
    changed = true;
  }
  if (changed) save(s);
  return changed;
}
/** Presets de las demás personas, para cargarlos (no se pueden borrar ni cambiar). */
export interface OtherPreset { key: string; owner: string; preset: Preset }
async function sharedPresetList(): Promise<OtherPreset[]> {
  if (repo.mode !== "api") return [];
  const list = await listSharedPresets();
  return list.map((x) => ({ key: `${x.by}_${x.id}`, owner: x.name, preset: { id: x.id, name: x.preset_name, config: x.config as PresetConfig } }))
    .sort((a, b) => a.owner.localeCompare(b.owner) || a.preset.name.localeCompare(b.preset.name));
}
function schedulePublish(ms = 3000) {
  clearTimeout(pubTimer);
  pubTimer = setTimeout(() => {
    void publishSharedFavs([...Object.values(favMap()), ...Object.values(favMap("vip")).map((x) => ({ ...x, list: "vip" as const }))])
      .then((ran) => { if (ran) pubDone = true; });
  }, ms);
}
const saveFavs = (f: Record<string, FavSnap>, l: FavList = "fav") => {
  LS.set(keyOf(l), f);
  schedulePublish();
  try { window.dispatchEvent(new Event("cr:favs")); } catch { /* nada */ }
};
function favoriteIds(): Set<number> {
  return new Set(Object.values(favMap()).filter((x) => !x.result).map((x) => x.id));
}
const allFavoriteIds = () => new Set(Object.keys(favMap()).map(Number));
function markDeleted(id: number, l: FavList = "fav") {
  const d = LS.get<Record<string, number>>(delOf(l), {});
  d[id] = Date.now();
  LS.set(delOf(l), d);
}
/** Foto de un partido para Favoritos / Favoritos VIP (cuotas, perfil, criterios y tarjeta de ese momento). */
function snapOf(r: Row, market?: string, profileId?: number): FavSnap {
  const c = market ? r.markets[market] : undefined;
  return {
    id: r.id, date: r.kickoff.slice(0, 10), kickoff: r.kickoff, league: r.league.name, country: r.league.country,
    home: r.home.name, away: r.away.name, saved_at: new Date().toISOString(), market: market ?? null,
    real: c?.real ?? null, real_n: c?.n, book: c?.book ?? null, bookmaker: c?.bookmaker ?? null, value: c?.value ?? null,
    stake: null, odds_taken: c?.book ?? null, result: null, updated_at: Date.now(),
    profile: getProfile(profileId ?? null).name, profile_id: getProfile(profileId ?? null).id,
    crit: r.criteria ? { avg: r.criteria.avg, pass: r.criteria.pass, exact: r.criteria.exact, weak: r.criteria.weak } : null,
    card: snapshotCard(r, profileId ?? null, market),
  };
}
/** Pone o saca un partido de 💎 Favoritos VIP. */
function setVip(r: Row, on: boolean, market?: string, profileId?: number): Set<number> {
  const f = favMap("vip");
  if (on && !f[r.id]) f[r.id] = snapOf(r, market, profileId);
  if (!on && f[r.id]) { delete f[r.id]; markDeleted(r.id, "vip"); }
  saveFavs(f, "vip");
  return new Set(Object.keys(f).map(Number));
}
const vipIds = () => new Set(Object.keys(favMap("vip")).map(Number));
/** Agrega o quita un partido de Mis partidos. Al agregarlo guarda las cuotas de ese momento. */
function toggleFavorite(r: Row, market?: string, profileId?: number): Set<number> {
  const f = favMap();
  if (f[r.id]) {
    const was = f[r.id];
    delete f[r.id]; markDeleted(r.id);
    void was; // Telegram se maneja aparte (ventana «Enviar a» y pestaña 📲 Telegram)
  } else {
    const c = market ? r.markets[market] : undefined;
    f[r.id] = {
      id: r.id, date: r.kickoff.slice(0, 10), kickoff: r.kickoff, league: r.league.name, country: r.league.country,
      home: r.home.name, away: r.away.name, saved_at: new Date().toISOString(), market: market ?? null,
      real: c?.real ?? null, real_n: c?.n, book: c?.book ?? null, bookmaker: c?.bookmaker ?? null, value: c?.value ?? null,
      stake: null, odds_taken: c?.book ?? null, result: null, updated_at: Date.now(),
      profile: getProfile(profileId ?? null).name, profile_id: getProfile(profileId ?? null).id,
      crit: r.criteria ? { avg: r.criteria.avg, pass: r.criteria.pass, exact: r.criteria.exact, weak: r.criteria.weak } : null,
      card: snapshotCard(r, profileId ?? null, market),
    };
  }
  saveFavs(f);
  return allFavoriteIds();
}
function deleteFavorite(id: number, l: FavList = "fav"): void {
  const f = favMap(l);
  delete f[id];
  markDeleted(id, l);
  saveFavs(f, l);
}
/** Anota cuánto se apostó y a qué cuota (stake null = no aposté). */
function setBet(id: number, stake: number | null, oddsTaken: number | null, l: FavList = "fav"): void {
  const f = favMap(l);
  if (!f[id]) return;
  f[id] = { ...f[id], stake, odds_taken: oddsTaken, updated_at: Date.now() };
  saveFavs(f, l);
}

/** Mercado que valida el programa de alertas de Telegram. */
export const TG_MARKET = "ou_ht_over_0_5";
let tgChecking = false;
/** Cruza los partidos terminados de +0,5 1T con las alertas de Telegram (solo lectura, pocas lecturas). */
async function checkTelegram(f: Record<string, FavSnap>, l: FavList = "fav"): Promise<void> {
  if (repo.mode !== "api" || !cloud.user || tgChecking) return;
  const now = Date.now(), recent = new Date(now - 3 * 864e5).toLocaleDateString("en-CA");
  const todo = Object.values(f).filter((x) => x.result && (x.market ?? TG_MARKET) === TG_MARKET && (
    !x.tg || // nunca se miró
    // sin alerta o sin resultado: se vuelve a mirar cada 2 h durante 3 días (alertas cargadas a mano, resultados pendientes)
    ((!x.tg.found || x.tg.result === "pending") && x.date >= recent && now - x.tg.checked_at > 2 * 3600_000)));
  if (!todo.length) return;
  tgChecking = true;
  try {
    const alerts = await fetchTelegramAlerts(todo.map((x) => x.id));
    if (!alerts) return; // sin permiso: quedan "sin datos de alertas"
    const cur = favMap(l);
    for (const x of todo) {
      if (!cur[x.id]) continue;
      const a = alerts.get(x.id) ?? null;
      cur[x.id] = {
        ...cur[x.id], updated_at: now,
        tg: { checked_at: now, found: !!a, odd: a?.odd ?? null, minute: a?.minute ?? null, result: a?.result ?? null,
          doubtful: !!a?.doubtful, estimated: !!a?.estimated },
      };
    }
    saveFavs(cur, l);
  } finally {
    tgChecking = false;
  }
}
/** ¿Se vio la cuota en vivo? Si el 1T terminó 0-0 y no llegó la alerta, la cuota tuvo que pasar 1,50:
 *  casi seguro API-Football no daba la cuota en vivo de ese partido (o falló el programa de alertas). */
export const noLiveOdds = (x: FavSnap) => !!x.tg && !x.tg.found && x.result?.ht[0] === 0 && x.result.ht[1] === 0;
/** En una liga: cuántos favoritos terminados se cruzaron con las alertas y en cuántos no se vio la cuota en vivo. */
function liveOddsGaps(league: string, country: string): { n: number; gaps: number } {
  let n = 0, gaps = 0;
  for (const l of ["fav", "vip"] as FavList[])
    for (const x of Object.values(favMap(l))) {
      if (!x.result || !x.tg || x.league !== league || (x.country && country && x.country !== country)) continue;
      n++; if (noLiveOdds(x)) gaps++;
    }
  return { n, gaps };
}
export const telegramAvailable = () => repo.mode === "api" && !!cloud.user;

export interface FavoritesResponse {
  rows: Row[]; markets: string[]; stats: string[]; streaks: string[];
  saved: Record<number, FavSnap>; history: FavSnap[]; missing: FavSnap[]; loading: number;

}

/** Próximos (recalculados con el perfil activo) e historial de los ya terminados. */
// Lista compartida (como ⭐ Favoritos del Escáner): lo que agrega o quita cualquiera de las personas
// habilitadas se agrega o quita también acá. Cada uno conserva solo su monto apostado y su cuota tomada.
let sharedRead = 0;
async function importShared(force = false): Promise<boolean> {
  if (repo.mode !== "api" || !cloud.user) return false;
  if (!force && Date.now() - sharedRead < 60_000) return false;
  sharedRead = Date.now();
  const list = await listSharedFavs();
  if (!list) return false;
  let any = false;
  for (const l of ["fav", "vip"] as FavList[]) if (importList(l, list, cloud.user.uid)) any = true;
  return any;
}
function importList(l: FavList, list: SharedFav[], uid: string): boolean {
  const f = favMap(l), del = LS.get<Record<string, number>>(delOf(l), {});
  // por partido, lo más reciente de las demás personas (en VIP también lo mío de otro dispositivo)
  const last = new Map<number, SharedFav>();
  for (const x0 of list) {
    // los avisos «quitado» de VIP vienen con el id corrido
    const isVip = x0.list === "vip" || x0.id >= VIP_OFFSET;
    if (isVip !== (l === "vip")) continue;
    const x = x0.id >= VIP_OFFSET ? { ...x0, id: x0.id - VIP_OFFSET } : x0;
    if (x.by === uid && l !== "vip") continue;
    const cur = last.get(x.id);
    if (!cur || x.t > cur.t) last.set(x.id, x);
  }
  let changed = false;
  for (const [id, x] of last) {
    const mine = f[id];
    const mineT = mine ? (mine.updated_at ?? Date.parse(mine.saved_at)) : 0;
    if (x.deleted) {
      // lo quitó otra persona después de que lo tuve: se quita (lo terminado queda en el historial)
      if (mine && !mine.result && x.t > mineT) { delete f[id]; del[id] = x.t; changed = true; }
      continue;
    }
    // si lo agregó esa persona y lo cambió después (por ejemplo, le cambió el nombre a su perfil), se actualiza la etiqueta
    if (mine && mine.added_by && mine.added_by === x.name && x.t > mineT && (x.profile !== mine.profile || JSON.stringify(x.crit ?? null) !== JSON.stringify(mine.crit ?? null))) {
      f[id] = { ...mine, profile: x.profile ?? mine.profile, crit: x.crit ?? mine.crit ?? null, updated_at: x.t };
      changed = true;
      continue;
    }
    if (mine || (del[id] ?? 0) >= x.t) continue; // ya lo tengo, o lo quité yo después
    f[id] = {
      id, date: x.date, kickoff: x.kickoff, league: x.league, country: x.country, home: x.home, away: x.away,
      saved_at: x.saved_at, market: x.market, real: x.real, book: x.book, bookmaker: x.bookmaker, value: x.value,
      stake: null, odds_taken: x.book, result: x.result ?? null, added_by: x.by === uid ? undefined : x.name, updated_at: x.t,
      profile: x.profile ?? OLD_PROFILE, crit: x.crit ?? null, card: (x.card as EscanerCard | null) ?? null,
    };
    changed = true;
  }
  if (changed) { LS.set(delOf(l), del); saveFavs(f, l); }
  return changed;
}

/** Los que se mandaron desde betpractice a un grupo VIP antes de que existiera la lista 💎 Favoritos VIP
 *  (o desde otra cuenta sin esta versión) se suman a la lista, para que tengan su tarjeta. Una vez por sesión. */
let vipAdopted = false;
async function adoptTelegramVip(): Promise<boolean> {
  if (vipAdopted || repo.mode !== "api" || !cloud.user) return false;
  vipAdopted = true;
  const tg = await listTelegramFavs();
  if (!tg) return false;
  const f = favMap("vip"), del = LS.get<Record<string, number>>(VIP_DELETED, {});
  let n = 0;
  for (const x of tg) {
    const id = Number(x.id);
    if (x.origen !== "betpractice" || !x.dests.some((d) => d !== "common") || f[id] || del[id] || !Number.isFinite(id)) continue;
    const fx = x.raw?.fixture ?? {};
    const kickoff = new Date(x.kickoff).toLocaleString("sv-SE", { timeZone: AF.TZ, hour12: false }).slice(0, 16).replace(" ", "T");
    f[id] = {
      id, date: kickoff.slice(0, 10), kickoff, league: String(fx.ln ?? x.league).split(" · desde betpractice")[0], country: fx.lc ?? "",
      home: x.home, away: x.away, saved_at: new Date(Number(x.raw?.savedAt) || Date.now()).toISOString(), market: "ou_ht_over_0_5",
      real: null, book: null, bookmaker: null, value: null, stake: null, odds_taken: null, result: null, updated_at: Date.now(),
      profile: x.perfil ?? OLD_PROFILE,
    };
    n++;
  }
  if (n) saveFavs(f, "vip");
  return n > 0;
}

async function favorites(l: FavList = "fav"): Promise<FavoritesResponse> {
  await importShared().catch(() => false);
  if (l === "vip") await adoptTelegramVip().catch(() => false);
  const f = favMap(l);
  const save = (x: Record<string, FavSnap>) => saveFavs(x, l);
  // los de antes de las etiquetas de perfil pasan a «GOL 1er TIEMPO» (una sola vez)
  if (l === "fav" && !LS.get("cr:favs-perfil-migrado", false)) {
    let n = 0;
    for (const x of Object.values(f)) if (!x.profile) { x.profile = OLD_PROFILE; x.updated_at = Date.now(); n++; }
    if (n) save(f);
    LS.set("cr:favs-perfil-migrado", true);
  }
  if (retagProfiles(f)) save(f);
  const pending = Object.values(f).filter((x) => !x.result);
  await Promise.all([...new Set(pending.map((x) => x.date))].map((d) => loadDay(d).catch(() => undefined)));
  // los que terminaron pasan al historial con su resultado
  let changed = false;
  for (const x of pending) {
    const m = repo.matches.get(x.id);
    if (!m || !finished(m)) continue;
    const mk = MARKETS_BY_KEY[x.market ?? "ou_ht_over_0_5"];
    const ok = mk && !(mk.needs === "goals" && m.detail === false) && !(mk.needs === "corners" && m.hc === null);
    f[x.id] = { ...x, result: { ft: [m.hg, m.ag], ht: [m.hthg, m.htag], hit: ok ? mk.check(m) : null }, updated_at: Date.now() };
    changed = true;
  }
  if (changed) save(f);
  await checkTelegram(f, l); Object.assign(f, favMap(l)); // con lo que se anotó de Telegram (en ⭐ y en 💎 VIP)

  const p = getProfile(null);
  const markets = p.fav_markets;
  const [stats, streaks] = critColumns(p, p.fav_stats, p.fav_streaks);
  const bookmaker = p.fav_bookmakers[0] || BEST;
  const upcoming = Object.values(f).filter((x) => !x.result);
  const found = upcoming.map((x) => repo.matches.get(x.id)).filter((m): m is MatchData => !!m);
  const extra = extraSeasons(p);
  const leagues = [...new Set(found.map((m) => m.leagueId))];
  await warmFromCache(leagues, extra);
  ensureLeagues(leagues.filter((l) => !leagueReady(l, extra)), extra);
  for (const d of new Set(found.filter((m) => m.status === "NS").map((m) => m.kickoff.slice(0, 10))))
    ensureOdds(d, [...new Set(found.filter((m) => m.kickoff.startsWith(d)).map((m) => m.leagueId))]);
  if (p.criteria_profile) void restoreExact(found.filter((m) => leagueReady(m.leagueId, extra)));
  const rows = found.map((m) => buildRow(m, p, markets, stats, streaks, bookmaker, leagueReady(m.leagueId, extra)))
    .sort((a, b) => a.kickoff.localeCompare(b.kickoff));
  return {
    rows, markets, stats, streaks, saved: f as unknown as Record<number, FavSnap>,
    history: Object.values(f).filter((x) => x.result).sort((a, b) => b.kickoff.localeCompare(a.kickoff)),
    missing: upcoming.filter((x) => !repo.matches.has(x.id)), loading: repo.loading.size,
  };
}

async function odds(id: number, markets: string[]): Promise<OddsResponse> {
  const om = repo.odds[id] ?? {};
  const keys = markets.length ? markets : MARKETS.map((m) => m.key).filter((k) => om[k]);
  return {
    bookmakers: BOOKMAKER_KEYS,
    rows: keys.map((k) => {
      const prices = om[k] ?? {};
      const vals = Object.values(prices);
      const { check, needs, ...market } = MARKETS_BY_KEY[k] ?? { key: k, name: k, group: "", category: "", popular: false, check: null, needs: undefined };
      return { market, prices: Object.fromEntries(BOOKMAKER_KEYS.map((b) => [b, prices[b] ?? null])), best: vals.length ? Math.max(...vals) : null };
    }),
  };
}

// --- API local ----------------------------------------------------------------
const ok = <T,>(v: T) => Promise.resolve(v);
const strip = <T extends { check: unknown; needs?: unknown }>({ check, needs, ...rest }: T) => rest;

export const localApi = {
  meta: async (): Promise<Meta> => repo.mode === "api"
    ? { provider: "api_football", generated_at: new Date().toISOString(), today: new Date().toLocaleDateString("en-CA") }
    : { provider: "seed", generated_at: repo.demoMeta?.generated_at ?? new Date().toISOString(), today: repo.demoMeta?.today ?? "" },
  catalog: (): Promise<Catalog> => ok({
    markets: MARKETS.map(strip), market_categories: CATEGORIES,
    stats: STATS.filter((s) => statAvailable(s.key)).map(({ key, name, against }) => ({ key, name, split: !!against })), streaks: STREAKS.map(({ key, name }) => ({ key, name })),
    bookmakers: [{ key: BEST, name: "Mejor cuota" }, ...BOOKMAKERS],
    samples: [
      { key: "last_8", name: "Últimos 8" }, { key: "current", name: "Temporada actual" },
      { key: "current_plus_1", name: "Actual + 1 anterior" }, { key: "current_plus_2", name: "Actual + 2 anteriores" },
      { key: "current_plus_3", name: "Actual + 3 anteriores" },
    ],
  }),
  leagues: async (): Promise<LeagueNode[]> => {
    const out = new Map<string, LeagueNode>();
    for (const lg of [...repo.leagues.values()].sort((a, b) => a.country.localeCompare(b.country) || a.name.localeCompare(b.name))) {
      if (!out.has(lg.country)) out.set(lg.country, { country: lg.country, code: null, leagues: [] });
      out.get(lg.country)!.leagues.push({ id: lg.id, name: lg.name });
    }
    return [...out.values()];
  },
  health: async () => ({ ok: true, provider: repo.mode === "api" ? "api_football" : "seed" }),
  onChange,
  refresh,
  settings: {
    keySource: AF.keySource,
    hasKey: () => !!AF.getKey(),
    mode: () => repo.mode,
    async saveKey(k: string) {
      const st = await AF.trySetKey(k);
      setMode("api");
      return st;
    },
    removeKey() { AF.setKey(""); setMode(AF.getKey() ? "api" : "demo"); },
    status: AF.status,
    usage: () => ({ ...AF.usage }),
    alwaysAll: () => LS.get(ALWAYS_ALL, false),
    setAlwaysAll: (v: boolean) => LS.set(ALWAYS_ALL, v),
    useDemo(on: boolean) { setMode(on || !AF.getKey() ? "demo" : "api"); },
    async clearCache() { await Cache.clear(); setMode(repo.mode); },
  },
  profiles: () => ok(loadStore().profiles.map(fullProfile)),
  createProfile: (b: Partial<UserProfile>) => {
    const s = loadStore();
    const p = { id: newId(s), is_active: false, ...clean(b) };
    s.profiles.push(p);
    save(s);
    schedulePresets();
    return ok(fullProfile(p));
  },
  saveProfile: (id: number, b: Partial<UserProfile>) => {
    const s = loadStore();
    const p = s.profiles.find((x) => x.id === id);
    if (!p) return Promise.reject(new Error("Perfil no encontrado"));
    Object.assign(p, clean(b));
    save(s);
    schedulePresets(); // los demás ven el cambio
    // si cambió el nombre, mis favoritos marcados con este perfil pasan al nombre nuevo
    const f = favMap();
    if (retagProfiles(f)) saveFavs(f);
    return ok(fullProfile(p));
  },
  activateProfile: (id: number) => {
    const s = loadStore();
    s.profiles.forEach((p) => (p.is_active = p.id === id));
    save(s);
    return ok(fullProfile(s.profiles.find((p) => p.id === id)!));
  },
  deleteProfile: (id: number) => {
    const s = loadStore();
    if (s.profiles.length <= 1) return Promise.reject(new Error("No se puede borrar el único perfil"));
    const was = s.profiles.find((p) => p.id === id)?.is_active;
    s.profiles = s.profiles.filter((p) => p.id !== id);
    if (was) s.profiles[0].is_active = true;
    save(s);
    schedulePresets();
    return ok({ ok: true });
  },
  // criterios (método Escáner)
  criteriaProfiles: () => ok(loadStore().criteria ?? []),
  saveCriteria: (c: CriteriaProfile) => {
    const s = loadStore();
    s.criteria = s.criteria ?? [];
    const name = String(c.name ?? "").trim();
    if (!name) return Promise.reject(new Error("Falta el nombre"));
    const o: CriteriaProfile = { ...c, name, id: c.id || newId(s) };
    const i = s.criteria.findIndex((x) => x.id === o.id);
    if (i < 0) s.criteria.push(o); else s.criteria[i] = o;
    save(s);
    return ok(o);
  },
  deleteCriteria: (id: number) => {
    const s = loadStore();
    const using = s.profiles.filter((p) => p.criteria_profile_id === id).map((p) => p.name);
    if (using.length) return Promise.reject(new Error(`Está en uso por: ${using.join(", ")}`));
    s.criteria = (s.criteria ?? []).filter((x) => x.id !== id);
    if (!s.criteria.length) s.criteria.push(escanerDefault(newId(s)));
    save(s);
    return ok({ ok: true });
  },
  analyzeExact,
  getStatsExt,
  setStatsExt,
  statsCoverage,
  estimateExact,
  escanerCard,
  subprofiles: <T,>(k: SubKind) => ok(loadStore().subs[k] as unknown as T[]),
  createSub: <T,>(k: SubKind, b: any) => {
    const s = loadStore();
    if (!String(b.name ?? "").trim()) return Promise.reject(new Error("Falta el nombre"));
    const o = { ...b, name: String(b.name).trim(), id: newId(s) };
    s.subs[k].push(o);
    save(s);
    return ok(o as T);
  },
  updateSub: <T,>(k: SubKind, id: number, b: any) => {
    const s = loadStore();
    const i = s.subs[k].findIndex((x) => x.id === id);
    if (i < 0) return Promise.reject(new Error("No encontrado"));
    s.subs[k][i] = { ...b, name: String(b.name).trim(), id };
    save(s);
    return ok(s.subs[k][i] as unknown as T);
  },
  deleteSub: (k: SubKind, id: number) => {
    const s = loadStore();
    const using = s.profiles.filter((p) => p[FK[k] as "ppg_profile_id"] === id).map((p) => p.name);
    if (using.length) return Promise.reject(new Error(`Está en uso por: ${using.join(", ")}`));
    s.subs[k] = s.subs[k].filter((x) => x.id !== id) as any;
    save(s);
    return ok({ ok: true });
  },
  prematch,
  sample,
  teamMatches,
  favoriteIds,
  allFavoriteIds,
  toggleFavorite,
  setVip,
  vipIds,
  deleteFavorite,
  setBet,
  favorites,
  telegramAvailable,
  liveOddsGaps,
  odds,
  presets: () => ok([...loadStore().presets].sort((a, b) => a.name.localeCompare(b.name))),
  savePreset: (name: string, config: PresetConfig) => {
    const s = loadStore();
    let p = s.presets.find((x) => x.name === name);
    if (!p) s.presets.push((p = { id: newId(s), name, config }));
    p.config = config;
    save(s);
    schedulePresets();
    return ok(p as Preset);
  },
  sharedPresets: sharedPresetList,
  syncSharedProfiles,
  deletePreset: (id: number) => {
    const s = loadStore();
    s.presets = s.presets.filter((p) => p.id !== id);
    save(s);
    schedulePresets();
    return ok({ ok: true });
  },
};
