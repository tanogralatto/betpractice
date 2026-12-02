import { useState } from "react";
import { api, LeagueNode } from "../api";
import { LeagueTree } from "./common";

const WINDOWS = [5, 10, 15, 20];

/** «Corners, tiros y tarjetas»: en qué ligas bajarlas y con cuántos partidos de cada equipo.
 *  Se bajan de a 20 partidos por consulta y quedan guardadas y compartidas (no vencen). */
export default function StatsExtPanel({ tree, onChange }: { tree: LeagueNode[]; onChange: () => void }) {
  const [cfg, setCfg] = useState(() => api.getStatsExt());
  const [picking, setPicking] = useState(false);
  const save = (x: typeof cfg) => { setCfg(x); api.setStatsExt(x); onChange(); };
  const names = new Map(tree.flatMap((c) => c.leagues.map((l) => [l.id, { name: l.name, country: c.country }] as const)));
  // una liga de 20 equipos: unos window×10 partidos, de a 20 por consulta
  const perLeague = Math.ceil((cfg.window * 10) / 20);

  return (
    <div className="stats-ext">
      <div className="stats-ext-h">Corners, tiros y tarjetas</div>
      <label className="row small">Últimos
        <select value={cfg.window} onChange={(e) => save({ ...cfg, window: Number(e.target.value) })}>
          {WINDOWS.map((w) => <option key={w} value={w}>{w}</option>)}
        </select> partidos de cada equipo</label>
      <div className="chips">
        {cfg.leagues.map((id) => {
          const n = names.get(id), cov = api.statsCoverage(id);
          return (
            <span key={id} className={`chip ${cov === false ? "warn" : "on"}`}
              title={cov === false ? "API-Football no tiene estadísticas de esta liga: no se baja nada" : "Tocá ✕ para sacarla"}>
              {n ? `${n.name} · ${n.country}` : `Liga ${id}`}{cov === false ? " ⚠" : ""}
              <button className="chip-more" onClick={() => save({ ...cfg, leagues: cfg.leagues.filter((x) => x !== id) })}>✕</button>
            </span>
          );
        })}
        <button className="chip" onClick={() => setPicking(!picking)}>{picking ? "Listo" : "＋ Agregar ligas"}</button>
      </div>
      {picking && <LeagueTree tree={tree} value={cfg.leagues} onChange={(v) => save({ ...cfg, leagues: v })} />}
      <p className="muted small">
        ≈ {perLeague} consultas por liga la primera vez; después ~1 por fecha. Quedan guardadas y se comparten.
        Se bajan al mirar esa liga (elegí su país). {cfg.leagues.some((id) => api.statsCoverage(id) === false) && "⚠ = esa liga no tiene estadísticas en API-Football."}
      </p>
    </div>
  );
}
