import { useState } from "react";
import { Catalog, Filters, Range } from "../api";
import { Modal, RangeInput, Tabs } from "./common";

type T = "markets" | "stats" | "streaks" | "misc" | "criteria";

export default function FiltersDialog({ catalog, markets, stats, streaks, value, onApply, onClose }: {
  catalog: Catalog; markets: string[]; stats: string[]; streaks: string[];
  value: Filters; onApply: (f: Filters) => void; onClose: () => void;
}) {
  const [tab, setTab] = useState<T>("markets");
  const [f, setF] = useState<Filters>(JSON.parse(JSON.stringify(value || {})));
  const name = (list: { key: string; name: string }[], k: string) => list.find((x) => x.key === k)?.name ?? k;

  function set<S extends keyof Filters>(section: S, key: string, field: string, r: Range) {
    setF((prev) => {
      const next: any = { ...prev, [section]: { ...(prev[section] as any) } };
      if (section === "misc" || section === "criteria") next[section][field] = r;
      else next[section][key] = { ...(next[section][key] || {}), [field]: r };
      return next;
    });
  }
  const get = (section: keyof Filters, key: string, field: string): Range | undefined =>
    section === "misc" || section === "criteria" ? (f[section] as any)?.[field] : (f[section] as any)?.[key]?.[field];

  return (
    <Modal title="Añadir filtros" onClose={onClose} wide>
      <p className="muted small">Cada filtro es un rango “de … a …” (podés dejar un extremo vacío). Se muestran solo los partidos que cumplen todos.</p>
      <Tabs value={tab} onChange={setTab} items={[["markets", "Mercado"], ["stats", "Estadísticas"], ["streaks", "Rachas"], ["misc", "Varios"], ["criteria", "Criterios"]]} />
      <div className="filters-body">
        {tab === "markets" && (markets.length ? markets.map((k) => (
          <fieldset key={k}>
            <legend>{name(catalog.markets, k)}</legend>
            <RangeInput label="Cuota real" value={get("markets", k, "real")} onChange={(r) => set("markets", k, "real", r)} />
            <RangeInput label="Cuota casa" value={get("markets", k, "book")} onChange={(r) => set("markets", k, "book", r)} />
            <RangeInput label="Valor %" step={0.5} value={get("markets", k, "value")} onChange={(r) => set("markets", k, "value", r)} />
          </fieldset>
        )) : <p className="muted">Elegí mercados en el panel izquierdo.</p>)}
        {tab === "stats" && (() => {
          const field = (k: string) => {
            const split = catalog.stats.find((x) => x.key === k)?.split;
            return (
              <fieldset key={k}>
                <legend>{name(catalog.stats, k)}</legend>
                <RangeInput label="Ambos (AVG)" value={get("stats", k, "avg")} onChange={(r) => set("stats", k, "avg", r)} />
                <RangeInput label={split ? "Local hace" : "Local"} value={get("stats", k, "home")} onChange={(r) => set("stats", k, "home", r)} />
                <RangeInput label={split ? "Visitante hace" : "Visitante"} value={get("stats", k, "away")} onChange={(r) => set("stats", k, "away", r)} />
                <RangeInput label="Muestra (n)" step={1} value={get("stats", k, "n")} onChange={(r) => set("stats", k, "n", r)} />
                {split && (<>
                  <RangeInput label="Local recibe" value={get("stats", k, "home_against")} onChange={(r) => set("stats", k, "home_against", r)} />
                  <RangeInput label="Visitante recibe" value={get("stats", k, "away_against")} onChange={(r) => set("stats", k, "away_against", r)} />
                </>)}
              </fieldset>
            );
          };
          // las que no tienen columna también se pueden filtrar (se calculan solo si se usan)
          const others = catalog.stats.map((x) => x.key).filter((k) => !stats.includes(k));
          const used = (k: string) => !!(f.stats as any)?.[k] && Object.values((f.stats as any)[k]).some((r: any) => r && (r[0] != null || r[1] != null));
          return (<>
            {stats.length ? stats.map(field) : <p className="muted">No tenés estadísticas como columna (se eligen en el panel izquierdo).</p>}
            {others.length > 0 && (
              <details className="other-stats" open={others.some(used)}>
                <summary>Filtrar por otras estadísticas (sin columna) · {others.length}</summary>
                <p className="muted small">Filtran igual aunque no se vean en la lista.</p>
                {others.map(field)}
              </details>
            )}
          </>);
        })()}
        {tab === "streaks" && (streaks.length ? streaks.map((k) => (
          <fieldset key={k}>
            <legend>{name(catalog.streaks, k)}</legend>
            <RangeInput label="Racha local" step={1} value={get("streaks", k, "home")} onChange={(r) => set("streaks", k, "home", r)} />
            <RangeInput label="Racha visitante" step={1} value={get("streaks", k, "away")} onChange={(r) => set("streaks", k, "away", r)} />
            <RangeInput label="Cualquiera de los dos" step={1} value={get("streaks", k, "any")} onChange={(r) => set("streaks", k, "any", r)} />
            <div className="at-max-f" role="radiogroup" aria-label={`Llega a su racha máxima: ${name(catalog.streaks, k)}`}>
              <span className="range-label" title="La racha actual es igual a la más larga que tuvo en las temporadas del perfil (y es de al menos 1)">Llega a su racha máxima</span>
              {([["", "No filtrar"], ["home", "Local"], ["away", "Visitante"], ["any", "Cualquiera de los dos"]] as const).map(([v, label]) => (
                <label key={v}>
                  <input type="radio" name={`atmax-${k}`} checked={(f.streaks?.[k]?.at_max ?? "") === v}
                    onChange={() => setF((prev) => {
                      const cur = { ...(prev.streaks?.[k] ?? {}) };
                      if (v) cur.at_max = v; else delete cur.at_max;
                      return { ...prev, streaks: { ...(prev.streaks ?? {}), [k]: cur } };
                    })} /> {label}
                </label>
              ))}
            </div>
          </fieldset>
        )) : <p className="muted">Elegí rachas en el panel izquierdo.</p>)}
        {tab === "criteria" && (
          <fieldset>
            <legend>Criterios (método Escáner)</legend>
            <p className="muted small">Se calculan sobre el mercado principal con los criterios del perfil (se editan en <b>Perfil → Criterios</b>).
              El promedio descriptivo es el promedio de los % de los criterios activos; no es una probabilidad.</p>
            <label className="switch"><input type="checkbox" checked={!!f.criteria?.pass}
              onChange={(e) => setF((prev) => ({ ...prev, criteria: { ...(prev.criteria ?? {}), pass: e.target.checked || undefined } }))} /> Cumple todos los criterios activos</label>
            <RangeInput label="Promedio descriptivo %" step={1} value={get("criteria", "", "avg")} onChange={(r) => set("criteria", "", "avg", r)} />
            <RangeInput label="Criterio más bajo %" step={1} value={get("criteria", "", "min")} onChange={(r) => set("criteria", "", "min", r)} />
          </fieldset>
        )}
        {tab === "misc" && (
          <fieldset>
            <legend>Varios</legend>
            <RangeInput label="PPG local" value={get("misc", "", "ppg_home")} onChange={(r) => set("misc", "", "ppg_home", r)} />
            <RangeInput label="PPG visitante" value={get("misc", "", "ppg_away")} onChange={(r) => set("misc", "", "ppg_away", r)} />
            <RangeInput label="Muestra cuota real (n)" step={1} value={get("misc", "", "sample_n")} onChange={(r) => set("misc", "", "sample_n", r)} />
          </fieldset>
        )}
      </div>
      <div className="row-end">
        <button className="ghost" onClick={() => { onApply({}); onClose(); }}>Quitar todos</button>
        <button className="primary" onClick={() => { onApply(f); onClose(); }}>Aplicar</button>
      </div>
    </Modal>
  );
}

export { countFilters } from "../engine/filters";
