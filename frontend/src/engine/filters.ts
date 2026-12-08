/** Filtros de rango de Pre partido. Un partido se muestra solo si cumple TODOS. */
import type { Filters, Range, Row } from "../api";

export function inRange(value: number | null | undefined, rng?: Range | null): boolean {
  if (!rng) return true;
  const [lo, hi] = rng;
  if ((lo === null || lo === undefined) && (hi === null || hi === undefined)) return true;
  if (value === null || value === undefined) return false;
  if (lo !== null && lo !== undefined && value < lo) return false;
  if (hi !== null && hi !== undefined && value > hi) return false;
  return true;
}

export const atMax = (cur?: number | null, max?: number | null) => cur != null && max != null && cur >= 1 && cur >= max;

export function rowPasses(row: Row, f?: Filters | null): boolean {
  if (!f) return true;
  for (const [k, x] of Object.entries(f.markets ?? {})) {
    const c = row.markets[k];
    if (!inRange(c?.real, x.real) || !inRange(c?.book, x.book) || !inRange(c?.value, x.value)) return false;
  }
  for (const [k, x] of Object.entries(f.stats ?? {})) {
    const c = row.stats[k];
    // Muestra (n) = mínimo entre la muestra del local y la del visitante
    const n = c ? Math.min(c.n_home ?? 0, c.n_away ?? 0) : null;
    if (!inRange(c?.avg, x.avg) || !inRange(c?.home, x.home) || !inRange(c?.away, x.away) || !inRange(n, x.n)) return false;
    if (!inRange(c?.home_against, x.home_against) || !inRange(c?.away_against, x.away_against)) return false;
  }
  for (const [k, x] of Object.entries(f.streaks ?? {})) {
    const c = row.streaks[k];
    if (!inRange(c?.home, x.home) || !inRange(c?.away, x.away)) return false;
    // "Cualquiera": pasa si el local O el visitante cae en el rango
    if (!inRange(c?.home, x.any) && !inRange(c?.away, x.any)) return false;
    // llega en su racha máxima: la actual igual a la máxima (la máxima incluye la actual, no se puede superar)
    if (x.at_max) {
      const h = atMax(c?.home, c?.home_max), a = atMax(c?.away, c?.away_max);
      if (x.at_max === "home" ? !h : x.at_max === "away" ? !a : !(h || a)) return false;
    }
  }
  if (f.criteria) {
    const c = row.criteria;
    if (f.criteria.pass && !c?.pass) return false;
    // «pocos datos» no cuenta: hay que analizarlo para que entre en el filtro
    const ok = c && !c.weak;
    if (!inRange(ok ? c.avg : null, f.criteria.avg) || !inRange(ok ? c.min : null, f.criteria.min)) return false;
  }
  const misc = f.misc ?? {};
  return inRange(row.home.ppg, misc.ppg_home) && inRange(row.away.ppg, misc.ppg_away) && inRange(row.sample_n, misc.sample_n);
}

/** Cuántos filtros tienen algún valor (un rango vacío o una casilla destildada no cuentan). */
export function countFilters(f?: Filters | null): number {
  if (!f) return 0;
  let n = 0;
  const has = (r?: Range | null) => !!r && ((r[0] !== null && r[0] !== undefined) || (r[1] !== null && r[1] !== undefined));
  for (const sec of ["markets", "stats", "streaks"] as const)
    for (const v of Object.values((f as any)[sec] || {})) for (const r of Object.values(v as any)) if (Array.isArray(r) ? has(r as Range) : !!r) n++;
  for (const r of Object.values(f.misc || {})) if (has(r as Range)) n++;
  if (f.criteria?.pass) n++;
  if (has(f.criteria?.avg)) n++;
  if (has(f.criteria?.min)) n++;
  return n;
}
