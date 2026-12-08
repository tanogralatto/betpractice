export type Range = [number | null, number | null];

export interface Market { key: string; name: string; group: string; category: string; popular: boolean }
export interface Named { key: string; name: string; /** estadística por equipo (hace / recibe) */ split?: boolean }
export interface Catalog {
  markets: Market[];
  market_categories: Record<string, string>;
  stats: Named[];
  streaks: Named[];
  bookmakers: Named[];
  samples: Named[];
}
export interface LeagueNode { country: string; code: string | null; leagues: { id: number; name: string }[] }

export interface RealOddsProfile { id: number; name: string; sample: string; home_as: string; away_as: string }
export interface PpgProfile { id: number; name: string; home_as: string; away_as: string }
export interface SeasonProfile { id: number; name: string; seasons: string; home_as: string; away_as: string }
export type SubKind = "real_odds" | "ppg" | "stats" | "streaks";

export interface UserProfile {
  id: number;
  name: string;
  is_active: boolean;
  real_odds_profile_id: number | null;
  ppg_profile_id: number | null;
  stats_profile_id: number | null;
  streaks_profile_id: number | null;
  real_odds_profile: RealOddsProfile | null;
  ppg_profile: PpgProfile | null;
  stats_profile: SeasonProfile | null;
  streaks_profile: SeasonProfile | null;
  /** perfil de otra persona (copia que se actualiza sola): «uid_id» y su nombre */
  shared_from?: string;
  shared_owner?: string;
  /** criterios del método Escáner (null = no se usan) */
  criteria_profile_id?: number | null;
  criteria_profile?: CriteriaProfile | null;
  fav_leagues: number[];
  fav_markets: string[];
  fav_stats: string[];
  fav_streaks: string[];
  fav_bookmakers: string[];
}

/** Un criterio del método Escáner: tramo de partidos y mínimos para cumplir. */
export interface CriterionCfg {
  key: string; label: string;
  kind: "home_all" | "home_home" | "away_all" | "away_away" | "h2h";
  enabled: boolean; n: number; min_hits: number; min_valid: number;
}
export interface CriteriaProfile { id: number; name: string; items: CriterionCfg[] }
/** Resultado de los criterios para un partido (sobre el mercado principal). */
export interface CriteriaRow {
  avg: number | null; min: number | null; n: number; pass: boolean;
  /** true = calculado con todas las competiciones («Analizar como el Escáner») */
  exact: boolean;
  items: { key: string; label: string; kind: CriterionCfg["kind"]; hits: number; valid: number; n: number; pct: number | null; status: "ok" | "no" | "ne" | "off" }[];
  /** criterios que llegaron a los partidos válidos (si es 0, no hay promedio) */
  evaluable: number;
  /** copa sin analizar: con los partidos del torneo casi nunca alcanza */
  cup?: boolean;
  /** «pocos datos»: el % sale de muy pocos partidos (se muestra en gris y no cuenta en filtros ni orden) */
  weak?: boolean;
}
/** Bloque de un equipo en la tarjeta del Escáner. */
export interface TeamCard {
  name: string; role: "local" | "visita"; n: number;
  streak: { goal: boolean; cur: number; max_no: number; last: number[] } | null;
  mk: { hits: number; n: number };
  total: number | null; gf: number | null; ga: number | null; ht: number | null;
}
export interface EscanerCard { criteria: CriteriaRow | null; home: TeamCard; away: TeamCard; scope: string }

export interface Filters {
  markets?: Record<string, { real?: Range; book?: Range; value?: Range }>;
  stats?: Record<string, { avg?: Range; home?: Range; away?: Range; n?: Range; home_against?: Range; away_against?: Range }>;
  streaks?: Record<string, { home?: Range; away?: Range; any?: Range;
    /** llega en su racha máxima (actual = máxima de las temporadas del perfil, y de al menos 1) */
    at_max?: "home" | "away" | "any" }>;
  misc?: { ppg_home?: Range; ppg_away?: Range; sample_n?: Range };
  /** criterios del perfil: pass = cumple todos; avg = promedio descriptivo %; min = criterio más bajo % */
  criteria?: { pass?: boolean; avg?: Range; min?: Range };
}

export interface MarketCell { real: number | null; prob: number | null; hits: number; n: number; book: number | null; bookmaker: string | null; value: number | null }
export interface Row {
  id: number;
  kickoff: string;
  status: string;
  league: { id: number; name: string; country: string; country_code: string | null; flag?: string | null };
  pending?: boolean; // todavía se está bajando el historial de la liga
  home: { id: number; name: string; ppg: number | null };
  away: { id: number; name: string; ppg: number | null };
  score: { ft: [number, number]; ht: [number | null, number | null] } | null;
  sample_n: number;
  sample_home_n: number;
  sample_away_n: number;
  markets: Record<string, MarketCell>;
  stats: Record<string, { home: number | null; away: number | null; avg: number | null; n_home: number; n_away: number; home_against?: number | null; away_against?: number | null }>;
  streaks: Record<string, { home: number; away: number; home_max?: number; away_max?: number }>;
  criteria?: CriteriaRow | null;
  /** con criterios del Escáner: el cálculo «solo liga», para mostrar los dos */
  criteria_league?: CriteriaRow | null;
}
export interface PrematchResponse {
  date: string;
  profile: { id: number; name: string };
  markets: string[];
  stats: string[];
  streaks: string[];
  bookmaker: string;
  rows: Row[];
  shown: number;
  shown_leagues: number;
  total: number;
  total_leagues: number;
  favorites_count: number;
  countries: { country: string; code: string | null; flag?: string | null; count: number; league_ids: number[]; leagues?: { id: number; name: string; count: number }[] }[];
  loading?: number;
  pending_leagues?: number;
  /** cuántos partidos hay por jugar, en juego y terminados (con las ligas elegidas) */
  phase_counts?: { ns: number; live: number; ft: number };
  /** partidos que se pueden analizar como el Escáner (también los que el filtro esconde) */
  analyze_ids?: number[];
  /** escondidos por los filtros: sin datos bajados todavía, con «pocos datos», o que no cumplen */
  hidden?: { pending: number; weak: number; other: number };
  waiting?: boolean;
  waiting_leagues?: number;
  pending_calls?: number;
  errors?: string[];
  mode?: "api" | "demo";
  always_all?: boolean;
}
export interface PrematchRequest {
  date: string;
  profile_id: number | null;
  leagues: number[];
  markets: string[];
  stats: string[];
  streaks: string[];
  bookmaker: string;
  hide_without_odds: boolean;
  sort: string;
  filters: Filters;
  load_all?: boolean | "always";
  /** estado del partido: por jugar, en juego o terminados (vacío = todos) */
  phase?: "" | "ns" | "live" | "ft";
  /** el usuario ya pidió datos (eligió ligas, ↻ Actualizar…): se puede consultar la API */
  fetch?: boolean;
}
export interface SampleResponse {
  match: { id: number; home: string; away: string; league: string; kickoff: string };
  profile: { name: string; sample: string; home_as: string; away_as: string };
  market: Market | null;
  real: number | null;
  hits: number;
  n: number;
  n_home: number;
  n_away: number;
  matches: { id: number; date: string; home: string; away: string; ft: [number, number]; ht: [number, number]; hit: boolean | null; from: string }[];
}
export interface TeamGame {
  id: number; date: string; league: string; same_league: boolean;
  home: string; away: string; home_id: number; away_id: number;
  ft: [number, number]; ht: [number, number];
  result: "G" | "E" | "P" | null; hit: boolean | null; in_sample: boolean;
}
export interface TeamMatchesResponse {
  match: { id: number; home: string; away: string; home_id: number; away_id: number; league: string; kickoff: string };
  market: Market;
  scope: "league" | "all";
  can_all: boolean;
  home: TeamGame[];
  away: TeamGame[];
  h2h: TeamGame[];
}
export interface OddsResponse { bookmakers: string[]; rows: { market: Market; prices: Record<string, number | null>; best: number | null }[] }
export interface Preset { id: number; name: string; config: PresetConfig }
export interface PresetConfig {
  leagues: number[]; markets: string[]; stats: string[]; streaks: string[];
  bookmaker: string; hide_without_odds: boolean; sort: string; filters: Filters;
  phase?: "" | "ns" | "live" | "ft";
}

// Toda la lógica corre en el navegador: los datos salen de public/data/datos.json
// (lo genera la acción "Actualizar datos" de GitHub o `python -m app.export_static`).
export { localApi as api } from "./engine/local";
export type { Meta } from "./engine/local";

export const ROLE_LABEL: Record<string, string> = { home: "Local", away: "Visitante", both: "Ambos", ignore: "Ignorar" };
export const SEASONS_LABEL: Record<string, string> = {
  last_8: "Últimos 8", current: "Temporada actual", current_plus_1: "Actual + 1",
  current_plus_2: "Actual + 2", current_plus_3: "Actual + 3",
};
