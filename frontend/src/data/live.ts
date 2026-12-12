/** En vivo: partidos que se están jugando y su xG, desde API-Football.
 *  Gasto: 1 consulta para la lista (/fixtures?live=all) + 1 consulta cada 20 partidos para las
 *  estadísticas (/fixtures?ids=…, que trae expected_goals, tiros y corners). */
import { LS } from "./storage";
import { getKey, liveGet } from "./apiFootball";

export interface LiveMatch {
  id: number;
  minute: number | null;
  status: string; // 1H, HT, 2H…
  league: { id: number; name: string; country: string };
  home: string;
  away: string;
  hg: number | null;
  ag: number | null;
}
export interface LiveStats {
  hxg: number | null; axg: number | null;
  hsot: number | null; asot: number | null;
  /** tiros desde dentro del área */
  hbox: number | null; abox: number | null;
  hs: number | null; as: number | null;
  hc: number | null; ac: number | null;
}

export interface LiveCfg {
  minFrom: number;
  minTo: number;
  /** null = condición apagada */
  xgMin: number | null;
  sotMin: number | null;
  boxMin: number | null;
  cornersMin: number | null;
  /** any = alcanza con una condición; all = tienen que cumplirse todas las prendidas */
  join: "any" | "all";
  leagues: "all" | "fav" | "custom";
  custom: { id: number; name: string; country: string }[];
  /** segundos entre actualizaciones automáticas */
  every: number;
  /** la actualización automática se apaga sola después de estos minutos */
  stopAfter: number;
  /** tope de partidos a los que se les piden estadísticas por actualización (20 = 1 consulta) */
  maxStats: number;
  sound: boolean;
}

const CFG_KEY = "cr:envivo";
export const DEFAULT_CFG: LiveCfg = {
  minFrom: 10, minTo: 40, xgMin: 0.8, sotMin: 4, boxMin: null, cornersMin: null, join: "any",
  leagues: "all", custom: [], every: 120, stopAfter: 30, maxStats: 20, sound: true,
};
export const loadCfg = (): LiveCfg => ({ ...DEFAULT_CFG, ...LS.get<Partial<LiveCfg>>(CFG_KEY, {}) });
export const saveCfg = (c: LiveCfg) => LS.set(CFG_KEY, c);

const num = (v: unknown): number | null => (v === null || v === undefined || v === "" ? null : Number(v));

export async function liveMatches(): Promise<LiveMatch[]> {
  if (!getKey()) return demoMatches();
  const j = await liveGet("/fixtures", { live: "all" });
  return (j.response ?? []).map((it: any): LiveMatch => ({
    id: it.fixture.id,
    minute: it.fixture?.status?.elapsed ?? null,
    status: it.fixture?.status?.short ?? "",
    league: { id: it.league.id, name: it.league.name, country: it.league.country ?? "" },
    home: it.teams.home.name,
    away: it.teams.away.name,
    hg: it.goals?.home ?? null,
    ag: it.goals?.away ?? null,
  }));
}

export async function liveStats(ids: number[]): Promise<Record<number, LiveStats>> {
  if (!getKey()) return demoStats(ids);
  const out: Record<number, LiveStats> = {};
  for (let i = 0; i < ids.length; i += 20) {
    const j = await liveGet("/fixtures", { ids: ids.slice(i, i + 20).join("-") });
    for (const it of j.response ?? []) {
      const val = (team: number, type: string) => {
        const t = (it.statistics ?? []).find((s: any) => s.team?.id === team);
        return num(t?.statistics?.find((x: any) => x.type === type)?.value);
      };
      const h = it.teams?.home?.id, a = it.teams?.away?.id;
      out[it.fixture.id] = {
        hxg: val(h, "expected_goals"), axg: val(a, "expected_goals"),
        hsot: val(h, "Shots on Goal"), asot: val(a, "Shots on Goal"),
        hbox: val(h, "Shots insidebox"), abox: val(a, "Shots insidebox"),
        hs: val(h, "Total Shots"), as: val(a, "Total Shots"),
        hc: val(h, "Corner Kicks"), ac: val(a, "Corner Kicks"),
      };
    }
  }
  return out;
}

/** Partido 0-0 en el 1er tiempo dentro de la ventana de minutos y de las ligas elegidas. */
export function isCandidate(m: LiveMatch, cfg: LiveCfg, leagueOk: (id: number) => boolean): boolean {
  return m.status === "1H" && m.hg === 0 && m.ag === 0 && m.minute !== null
    && m.minute >= cfg.minFrom && m.minute <= cfg.minTo && leagueOk(m.league.id);
}

const sum = (a: number | null, b: number | null) => (a === null && b === null ? null : (a ?? 0) + (b ?? 0));
export const totals = (s: LiveStats | undefined) => ({
  xg: s ? sum(s.hxg, s.axg) : null,
  sot: s ? sum(s.hsot, s.asot) : null,
  box: s ? sum(s.hbox, s.abox) : null,
  corners: s ? sum(s.hc, s.ac) : null,
});

/** ¿Cumple el umbral? null = no hay datos para ninguna condición prendida. */
export function passes(s: LiveStats | undefined, cfg: LiveCfg): boolean | null {
  const t = totals(s);
  const checks: (boolean | null)[] = [];
  if (cfg.xgMin !== null) checks.push(t.xg === null ? null : t.xg >= cfg.xgMin);
  if (cfg.sotMin !== null) checks.push(t.sot === null ? null : t.sot >= cfg.sotMin);
  if (cfg.boxMin !== null) checks.push(t.box === null ? null : t.box >= cfg.boxMin);
  if (cfg.cornersMin !== null) checks.push(t.corners === null ? null : t.corners >= cfg.cornersMin);
  const known = checks.filter((c): c is boolean => c !== null);
  if (!known.length) return null;
  if (cfg.join === "any") return known.some(Boolean);
  // "todas": una condición sin datos (p. ej. liga sin xG) no cuenta como cumplida
  return checks.every((c) => c === true);
}

/** Consultas por actualización: 1 (lista) + 1 cada 20 partidos con estadísticas. */
export const callsPerRefresh = (candidates: number) => 1 + Math.ceil(candidates / 20);

// --- datos de prueba (sin clave) ----------------------------------------------------
function demoMatches(): LiveMatch[] {
  const t = Math.floor(Date.now() / 60000) % 30;
  const L = (id: number, name: string, country: string) => ({ id, name, country });
  return [
    { id: 9001, minute: 18 + t % 10, status: "1H", league: L(128, "Liga Profesional", "Argentina"), home: "Equipo Rojo", away: "Equipo Azul", hg: 0, ag: 0 },
    { id: 9002, minute: 27, status: "1H", league: L(39, "Premier League", "England"), home: "North City", away: "South United", hg: 0, ag: 0 },
    { id: 9003, minute: 33, status: "1H", league: L(140, "La Liga", "Spain"), home: "Club Atlético del Puerto con nombre muy largo", away: "Deportivo Sierra", hg: 0, ag: 0 },
    { id: 9004, minute: 12, status: "1H", league: L(344, "Primera División", "Bolivia"), home: "Altiplano FC", away: "Valle SC", hg: 0, ag: 0 },
    { id: 9005, minute: 22, status: "1H", league: L(135, "Serie A", "Italy"), home: "Lago", away: "Monte", hg: 1, ag: 0 },
    { id: 9006, minute: 61, status: "2H", league: L(128, "Liga Profesional", "Argentina"), home: "Equipo Verde", away: "Equipo Negro", hg: 0, ag: 0 },
    { id: 9007, minute: 7, status: "1H", league: L(39, "Premier League", "England"), home: "East Rovers", away: "West Town", hg: 0, ag: 0 },
  ];
}
function demoStats(ids: number[]): Record<number, LiveStats> {
  const base: Record<number, LiveStats> = {
    9001: { hxg: 0.62, axg: 0.31, hsot: 3, asot: 1, hbox: 5, abox: 2, hs: 7, as: 4, hc: 4, ac: 1 },
    9002: { hxg: 0.21, axg: 0.18, hsot: 1, asot: 1, hbox: 1, abox: 1, hs: 3, as: 2, hc: 1, ac: 2 },
    9003: { hxg: 0.44, axg: 0.29, hsot: 2, asot: 3, hbox: 3, abox: 4, hs: 6, as: 5, hc: 3, ac: 3 },
    9004: { hxg: null, axg: null, hsot: 2, asot: 0, hbox: 3, abox: 0, hs: 4, as: 1, hc: 2, ac: 0 },
  };
  return Object.fromEntries(ids.filter((i) => base[i]).map((i) => [i, base[i]]));
}
