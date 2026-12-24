/**
 * Depósito de datos de la página.
 * - Modo "api": se piden a API-Football los partidos del día y, por liga, las temporadas
 *   necesarias para las muestras; todo queda guardado en el navegador.
 * - Modo "demo": datos de prueba (data/datos.json) cuando no hay clave.
 */
import { History } from "../engine/analysis";
import type { MatchData } from "../engine/types";
import * as AF from "./apiFootball";
import { Cache } from "./storage";
import { peekFixtures, peekOdds, tieredFixtures, tieredOdds } from "./tiered";
import { sharedGet, sharedPut } from "./cloud";

export interface League { id: number; name: string; country: string; flag: string | null }
type Mode = "api" | "demo";

const H = 3600_000;
const listeners = new Set<() => void>();
export const onChange = (fn: () => void) => { listeners.add(fn); return () => listeners.delete(fn); };
const emit = () => listeners.forEach((f) => f());

export const repo = {
  mode: (AF.getKey() ? "api" : "demo") as Mode,
  matches: new Map<number, MatchData>(),
  leagues: new Map<number, League>(),
  teams: new Map<number, string>(),
  odds: {} as AF.OddsMap,
  seasonsLoaded: new Map<number, Set<number>>(), // liga -> temporadas cargadas
  currentSeason: new Map<number, number>(), // liga -> temporada del día consultado
  history: new History([], {}),
  loading: new Set<string>(), // tareas en curso ("L:S", "odds:D:L")
  failed: new Map<string, string>(),
  errors: [] as string[],
  demoMeta: null as null | { generated_at: string; today: string },
};

function add(pack: AF.FixturePack) {
  for (const l of pack.leagues) repo.leagues.set(l.id, { id: l.id, name: l.name, country: l.country, flag: l.flag });
  for (const t of pack.teams) repo.teams.set(t.id, t.name);
  for (const m of pack.matches) { applyStats(m); repo.matches.set(m.id, m); }
}

// --- Corners, tiros y tarjetas (ligas elegidas) -----------------------------------------------
// Se guardan por liga (det:{liga}) en el dispositivo y en la nube compartida: un partido terminado no
// cambia, así que no vencen. Se aplican a los partidos cada vez que se cargan.
const detailMap = new Map<number, AF.MatchStats>();
function applyStats(m: MatchData) {
  const d = detailMap.get(m.id);
  if (d) Object.assign(m, d);
}
const detLoaded = new Set<number>(), detIds = new Map<number, Set<number>>(), detRunning = new Map<string, Promise<number>>();
/** Partidos (ids) a los que les faltan estadísticas para tener los últimos `window` de cada equipo de la liga.
 *  Con `fouls`, también los que se bajaron antes de que se guardaran las faltas. */
function wantedDetails(league: number, window: number): number[] {
  const h = history(), want = new Set<number>(), cur = repo.currentSeason.get(league);
  const teams = new Set<number>();
  for (const m of repo.matches.values()) if (m.leagueId === league && m.seasonId === cur) { teams.add(m.homeId); teams.add(m.awayId); }
  for (const t of teams) for (const m of h.teamMatches(league, t, "9999", "both", null, window)) want.add(m.id);
  return [...want];
}
const lacks = (id: number, fouls: boolean) => { const d = detailMap.get(id); return !d || (fouls && d.hf === undefined); };
/** Consultas que gastaría ensureDetails (sin bajar nada). Las estadísticas guardadas se leen antes. */
export async function detailsCost(league: number, window: number, fouls = false): Promise<number> {
  if (repo.mode !== "api") return 0;
  if (await loadDetailPack(league)) {
    // lo guardado (dispositivo o nube) se aplica ya, sin gastar consultas
    for (const m of repo.matches.values()) if (m.leagueId === league) applyStats(m);
    changed();
  }
  return Math.ceil(wantedDetails(league, window).filter((id) => lacks(id, fouls)).length / 20);
}
async function loadDetailPack(league: number): Promise<boolean> {
  if (detLoaded.has(league)) return false;
  const key = `det:${league}`;
  let pack: Record<string, AF.MatchStats> = {};
  const local = await Cache.get<Record<string, AF.MatchStats>>(key, 3650 * 24 * H);
  if (local) pack = local;
  else { const r = await sharedGet(key, 3650 * 24 * H); if (r) try { pack = JSON.parse(r.v); } catch { /* nada */ } }
  for (const [id, d] of Object.entries(pack)) detailMap.set(Number(id), d);
  detIds.set(league, new Set(Object.keys(pack).map(Number)));
  detLoaded.add(league);
  return true;
}

/** Baja lo que falte para tener las estadísticas de los últimos `window` partidos de cada equipo de la
 *  liga (en esa liga). Devuelve cuántas consultas gastó. Requiere la liga ya bajada. */
export function ensureDetails(league: number, window: number, fouls = false): Promise<number> {
  const run = `${league}:${window}:${fouls}`;
  if (repo.mode !== "api") return Promise.resolve(0);
  if (detRunning.has(run)) return detRunning.get(run)!;
  const p = (async () => {
    const key = `det:${league}`;
    // ¿hay algo nuevo para recalcular?
    let fresh = await loadDetailPack(league);
    // lo guardado de esta liga (no el de las demás)
    const pack: Record<string, AF.MatchStats> = {};
    for (const id of detIds.get(league) ?? []) { const d = detailMap.get(id); if (d) pack[id] = d; }
    const missing = wantedDetails(league, window).filter((id) => lacks(id, fouls));
    let calls = 0;
    if (missing.length) {
      fresh = true;
      const got = await AF.fixtureStats(missing);
      calls = Math.ceil(missing.length / 20);
      for (const [id, d] of Object.entries(got)) { detailMap.set(Number(id), d); pack[id] = d; detIds.get(league)?.add(Number(id)); }
      // para no volver a pedir los que la API no devolvió
      for (const id of missing) if (!(id in got)) { const d = { hc: null, ac: null, hs: null, as: null, hsot: null, asot: null, hy: null, ay: null, hf: null, af: null }; detailMap.set(id, d); pack[id] = d; }
      const own: Record<string, AF.MatchStats> = {};
      for (const m of repo.matches.values()) if (m.leagueId === league && detailMap.has(m.id)) own[m.id] = detailMap.get(m.id)!;
      for (const id of Object.keys(pack)) if (!own[id]) own[id] = pack[id];
      const t = Date.now();
      await Cache.set(key, own, t);
      void sharedPut(key, JSON.stringify(own), t);
    }
    if (fresh) {
      for (const m of repo.matches.values()) if (m.leagueId === league) applyStats(m);
      changed(); // solo si cambió algo: si no, la lista se recalcularía sin fin
    }
    return calls;
  })();
  detRunning.set(run, p);
  p.finally(() => detRunning.delete(run));
  return p;
}

// ¿Tiene API-Football estadísticas para esta liga? (se pregunta una vez y queda guardado)
const COVER = "cr:cobertura-estadisticas";
const covers = (): Record<string, boolean> => { try { return JSON.parse(localStorage.getItem(COVER) ?? "{}"); } catch { return {}; } };
export const statsCoverage = (league: number): boolean | null => (league in covers() ? covers()[league] : null);
export async function confirmStatsCoverage(league: number): Promise<boolean | null> {
  if (repo.mode !== "api") return null;
  if (league in covers()) return covers()[league];
  try {
    const c = await AF.leagueCoverage(league);
    if (c.stats !== null) { const all = covers(); all[league] = c.stats; localStorage.setItem(COVER, JSON.stringify(all)); }
    if (c.type) { const t = ltypes(); t[league] = c.type; localStorage.setItem(LTYPE, JSON.stringify(t)); }
    return c.stats;
  } catch { return null; }
}

let historyDirty = true;
function rebuild() {
  const order: Record<number, number[]> = {};
  for (const [l, ss] of repo.seasonsLoaded) order[l] = [...ss].sort((a, b) => a - b);
  // las temporadas del día también cuentan para ordenar aunque no estén completas
  for (const [l, s] of repo.currentSeason) if (!order[l]?.includes(s)) order[l] = [...(order[l] ?? []), s].sort((a, b) => a - b);
  repo.history = new History([...repo.matches.values()], order);
  historyDirty = false;
}
export function history(): History {
  if (historyDirty) rebuild();
  return repo.history;
}
function changed() { historyDirty = true; emit(); }

// --- demo -------------------------------------------------------------------
let demoLoaded: Promise<void> | null = null;
function loadDemo(): Promise<void> {
  if (!demoLoaded) {
    demoLoaded = (async () => {
      const r = await fetch(`${import.meta.env.BASE_URL}data/datos.json`, { cache: "no-cache" });
      if (!r.ok) throw new Error("No se encontraron los datos de prueba.");
      const raw = await r.json();
      const n = (v: unknown) => (v === null || v === undefined ? null : Number(v));
      const seasonYear = new Map<number, [number, number]>(); // seasonId -> [liga, año]
      for (const [id, lg, year] of raw.seasons) seasonYear.set(id, [lg, year]);
      for (const [id, name, country, code] of raw.leagues)
        repo.leagues.set(id, { id, name, country, flag: code ? `emoji:${code}` : null });
      for (const [id, name] of Object.entries(raw.teams)) repo.teams.set(Number(id), String(name));
      for (const x of raw.matches) {
        const m: MatchData = {
          id: Number(x[0]), leagueId: Number(x[1]), seasonId: Number(x[2]), kickoff: String(x[3]),
          homeId: Number(x[4]), awayId: Number(x[5]), status: String(x[6]),
          hg: n(x[7]), ag: n(x[8]), hthg: n(x[9]), htag: n(x[10]),
          hc: n(x[11]), ac: n(x[12]), hs: n(x[13]), as: n(x[14]), hsot: n(x[15]), asot: n(x[16]),
          hda: n(x[17]), ada: n(x[18]), hy: n(x[19]), ay: n(x[20]), detail: true,
          goals: x[21] ? String(x[21]).split(" ").map((g) => {
            const mt = /^(\d+)([ha])(\d)$/.exec(g)!;
            return { minute: Number(mt[1]), side: mt[2] === "h" ? "home" : "away", half: Number(mt[3]) } as const;
          }) : [],
        };
        repo.matches.set(m.id, m);
        const s = repo.seasonsLoaded.get(m.leagueId) ?? new Set<number>();
        s.add(m.seasonId);
        repo.seasonsLoaded.set(m.leagueId, s);
      }
      for (const [mid, o] of Object.entries(raw.odds)) repo.odds[Number(mid)] = o as any;
      repo.demoMeta = raw.meta;
      changed();
    })();
    demoLoaded.catch(() => { demoLoaded = null; });
  }
  return demoLoaded;
}

// --- api: partidos del día ---------------------------------------------------
const dayPromises = new Map<string, Promise<void>>();
/** `cacheOnly`: usa la lista guardada aunque sea vieja (al abrir, sin gastar consultas);
 *  solo va a la API si no hay ninguna copia. */
export function loadDay(day: string, force = false, cacheOnly = false): Promise<void> {
  if (repo.mode === "demo") return loadDemo();
  const key = cacheOnly ? `cache:${day}` : day;
  if (!force && dayPromises.has(day)) return dayPromises.get(day)!;
  if (!force && dayPromises.has(key)) return dayPromises.get(key)!;
  const p = (async () => {
    const today = new Date().toLocaleDateString("en-CA", { timeZone: AF.TZ });
    const ttl = day < today ? 24 * H : 10 * 60_000;
    const peek = cacheOnly && !force ? await peekFixtures(`day:${day}`, 2 * 24 * H) : null;
    const pack = peek?.pack ?? await tieredFixtures(`day:${day}`, ttl, () => AF.fixturesByDate(day), force);
    add(pack);
    for (const l of pack.leagues) repo.currentSeason.set(l.id, l.season);
    changed();
  })();
  dayPromises.set(key, p);
  p.catch(() => dayPromises.delete(key));
  return p;
}

export function dayMatches(day: string): MatchData[] {
  return [...repo.matches.values()].filter((m) => m.kickoff.startsWith(day));
}

// --- api: historial por liga y temporada -----------------------------------
const seasonPromises = new Map<string, Promise<void>>();
function loadSeason(league: number, season: number): Promise<void> {
  const k = `${league}:${season}`;
  if (seasonPromises.has(k)) return seasonPromises.get(k)!;
  const p = (async () => {
    repo.loading.add(k);
    emit();
    try {
      const isCurrent = season >= (repo.currentSeason.get(league) ?? season);
      const pack = await tieredFixtures(`fx:${k}`, isCurrent ? 3 * H : 60 * 24 * H, () => AF.fixturesBySeason(league, season));
      add(pack);
      const s = repo.seasonsLoaded.get(league) ?? new Set<number>();
      s.add(season);
      repo.seasonsLoaded.set(league, s);
      repo.failed.delete(k);
    } catch (e: any) {
      repo.failed.set(k, e.message);
      seasonPromises.delete(k);
      if (e.fatal) repo.errors.push(e.message);
    } finally {
      repo.loading.delete(k);
      changed();
    }
  })();
  seasonPromises.set(k, p);
  return p;
}

/** Carga desde el navegador (sin consultas) las temporadas ya guardadas. Devuelve cuántas cargó. */
export async function warmFromCache(leagueIds: number[], extraSeasons: number, renewStale = true): Promise<number> {
  if (repo.mode !== "api") return 0;
  let n = 0;
  await Promise.all(leagueIds.flatMap((l) => {
    const cur = repo.currentSeason.get(l);
    if (cur === undefined) return [];
    return Array.from({ length: extraSeasons + 1 }, async (_, i) => {
      const season = cur - i, k = `${l}:${season}`;
      if (repo.seasonsLoaded.get(l)?.has(season)) return;
      // si está guardada en el dispositivo o en la nube compartida (aunque sea vieja) se usa ya;
      // la temporada actual se renueva en segundo plano
      const found = await peekFixtures(`fx:${k}`, 365 * 24 * H);
      if (!found) return;
      add(found.pack);
      const s = repo.seasonsLoaded.get(l) ?? new Set<number>();
      s.add(season);
      repo.seasonsLoaded.set(l, s);
      n++;
      if (renewStale && i === 0 && !(await Cache.get(`fx:${k}`, 3 * H))) void loadSeason(l, season);
    });
  }));
  if (n) historyDirty = true;
  return n;
}

/** Temporadas que hacen falta según la muestra más amplia que usan los perfiles. */
export function ensureLeagues(leagueIds: number[], extraSeasons: number): void {
  if (repo.mode !== "api") return;
  for (const l of leagueIds) {
    const cur = repo.currentSeason.get(l);
    if (cur === undefined) continue;
    for (let i = 0; i <= extraSeasons; i++) if (!repo.failed.has(`${l}:${cur - i}`)) void loadSeason(l, cur - i);
  }
}

export const leagueReady = (league: number, extraSeasons: number) => {
  if (repo.mode !== "api") return true;
  const cur = repo.currentSeason.get(league);
  if (cur === undefined) return false;
  const s = repo.seasonsLoaded.get(league);
  for (let i = 0; i <= extraSeasons; i++) if (!s?.has(cur - i) && !repo.failed.has(`${league}:${cur - i}`)) return false;
  return true;
};

// --- api: cuotas -------------------------------------------------------------
/** Cuotas ya guardadas (dispositivo o nube), aunque tengan algunas horas. No gasta consultas. */
const oddsPeeked = new Set<string>();
export async function warmOdds(day: string, leagueIds: number[]): Promise<void> {
  if (repo.mode !== "api") return;
  await Promise.all(leagueIds.map(async (l) => {
    const k = `odds:${day}:${l}`;
    if (oddsPeeked.has(k) || oddsPromises.has(k)) return;
    oddsPeeked.add(k);
    const o = await peekOdds(k, 24 * H);
    if (o) Object.assign(repo.odds, o);
  }));
}

const oddsPromises = new Map<string, Promise<void>>();
const forceOdds = new Set<string>(); // después de ↻ Actualizar: no se usa ninguna copia guardada
export function ensureOdds(day: string, leagueIds: number[]): void {
  if (repo.mode !== "api") return;
  for (const l of leagueIds) {
    const season = repo.currentSeason.get(l);
    const k = `odds:${day}:${l}`;
    if (season === undefined || oddsPromises.has(k)) continue;
    const p = (async () => {
      repo.loading.add(k);
      try {
        const o = await tieredOdds(k, 30 * 60_000, () => AF.oddsByDate(day, l, season), forceOdds.has(k));
        forceOdds.delete(k);
        Object.assign(repo.odds, o);
      } catch (e: any) {
        oddsPromises.delete(k);
        if (e.fatal) repo.errors.push(e.message);
      } finally {
        repo.loading.delete(k);
        changed();
      }
    })();
    oddsPromises.set(k, p);
  }
}

// --- api: partidos de un equipo (todas las competiciones) y H2H ----------------------------
// No se mezclan con el historial de la cuota real: solo se muestran en "Partidos".
export interface Extra { matches: MatchData[]; leagues: Map<number, string>; teams: Map<number, string> }
const extraPromises = new Map<string, Promise<Extra>>();
function extra(k: string, ttl: number, fetcher: () => Promise<AF.FixturePack>): Promise<Extra> {
  if (extraPromises.has(k)) return extraPromises.get(k)!;
  const p = (async () => {
    const pack = await tieredFixtures(k, ttl, fetcher);
    return {
      matches: pack.matches,
      leagues: new Map(pack.leagues.map((l) => [l.id, l.name])),
      teams: new Map(pack.teams.map((t) => [t.id, t.name])),
    };
  })();
  extraPromises.set(k, p);
  p.catch(() => extraPromises.delete(k));
  return p;
}
export const teamGames = (team: number) => extra(`team:${team}`, 24 * H, () => AF.teamLast(team));
/** Claves y vigencia de lo que baja «Analizar como el Escáner» (para calcular cuánto falta bajar). */
export const teamKey = (team: number) => ({ key: `team:${team}`, ttl: 24 * H });
/** Partidos de un equipo / H2H ya guardados (dispositivo o nube compartida), sin gastar consultas. */
export async function peekTeamGames(team: number): Promise<MatchData[] | null> {
  const k = teamKey(team), f = await peekFixtures(k.key, k.ttl);
  return f ? f.pack.matches : null;
}
export async function peekH2H(a: number, b: number): Promise<MatchData[] | null> {
  const k = h2hKey(a, b), f = await peekFixtures(k.key, k.ttl);
  return f ? f.pack.matches : null;
}
/** Todas las competiciones de un equipo, solo si ya están guardadas (con los nombres de rivales y ligas). */
export async function peekTeamPack(team: number): Promise<Extra | null> {
  const k = teamKey(team), f = await peekFixtures(k.key, k.ttl);
  return f ? { matches: f.pack.matches, leagues: new Map(f.pack.leagues.map((l) => [l.id, l.name])), teams: new Map(f.pack.teams.map((t) => [t.id, t.name])) } : null;
}
/** Avisa que hay datos nuevos para recalcular (la página vuelve a pedir la lista). */
export const notifyChange = () => emit();
export const h2hKey = (a: number, b: number) => { const [x, y] = [a, b].sort((m, n) => m - n); return { key: `h2h:${x}-${y}`, ttl: 24 * H }; };
export const h2hGames = (a: number, b: number) => {
  const [x, y] = [a, b].sort((m, n) => m - n);
  return extra(`h2h:${x}-${y}`, 24 * H, () => AF.headToHead(x, y));
};

/** Vuelve a pedir el día y sus cuotas (botón Actualizar). */
export async function refresh(day: string): Promise<void> {
  if (repo.mode !== "api") return;
  await Cache.clear(`odds:${day}`);
  // las cuotas del día se piden de nuevo a la API (no se usa la copia compartida) y quedan para los demás
  for (const k of [...oddsPromises.keys()]) if (k.startsWith(`odds:${day}`)) { oddsPromises.delete(k); forceOdds.add(k); }
  for (const k of [...seasonPromises.keys()]) {
    const [l, s] = k.split(":").map(Number);
    if (repo.currentSeason.get(l) === s) { seasonPromises.delete(k); await Cache.clear(`fx:${k}`); }
  }
  await loadDay(day, true);
}

export function setMode(m: Mode) {
  repo.mode = m;
  repo.matches.clear(); repo.leagues.clear(); repo.teams.clear(); repo.odds = {};
  repo.seasonsLoaded.clear(); repo.currentSeason.clear(); repo.failed.clear(); repo.errors = [];
  dayPromises.clear(); seasonPromises.clear(); oddsPromises.clear(); extraPromises.clear(); demoLoaded = null;
  changed();
}

/** Baja (o toma de lo guardado) la temporada actual y `back` anteriores de un torneo, y espera a que estén. */
export async function loadLeagueSeasons(league: number, back: number): Promise<void> {
  if (repo.mode !== "api") return;
  const cur = repo.currentSeason.get(league);
  if (cur === undefined) return;
  await Promise.all(Array.from({ length: back + 1 }, (_, i) => loadSeason(league, cur - i).catch(() => undefined)));
}

// Tipo de torneo (liga o copa): se pregunta una vez a la API y queda guardado en el navegador.
const LTYPE = "cr:tipo-torneo";
const CUP_NAME = /cup|copa|coupe|coppa|pokal|beker|ta[cç]a|kupa|puchar|pohar|cupa|trophy|shield|supercopa|super ?cup|champions league|europa league|conference league|libertadores|sudamericana|concacaf|afc |caf |friendl/i;
function ltypes(): Record<string, string> {
  try { return JSON.parse(localStorage.getItem(LTYPE) ?? "{}"); } catch { return {}; }
}
/** ¿Es copa? Usa lo que dijo la API si ya se preguntó; si no, el nombre del torneo. */
export function isCup(league: number): boolean {
  const t = ltypes()[league];
  if (t) return t === "Cup";
  return CUP_NAME.test(repo.leagues.get(league)?.name ?? "");
}
export async function confirmLeagueType(league: number): Promise<boolean> {
  if (repo.mode === "api" && !ltypes()[league]) {
    try {
      const t = await AF.leagueType(league);
      if (t) { const all = ltypes(); all[league] = t; localStorage.setItem(LTYPE, JSON.stringify(all)); }
    } catch { /* se queda con el nombre */ }
  }
  return isCup(league);
}
