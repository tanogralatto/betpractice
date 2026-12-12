import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  LiveCfg, LiveMatch, LiveStats, callsPerRefresh, isCandidate, liveMatches, liveStats, loadCfg, passes, saveCfg, totals, DEFAULT_CFG,
} from "../data/live";
import { getKey } from "../data/apiFootball";

const f2 = (v: number | null) => (v === null ? "—" : v.toFixed(2));
const pair = (a: number | null, b: number | null) => (a === null && b === null ? "—" : `${a ?? 0}-${b ?? 0}`);
const hhmm = (t: number) => new Date(t).toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit", second: "2-digit" });

function beep() {
  try {
    const ctx = new AudioContext();
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.frequency.value = 880;
    g.gain.setValueAtTime(0.15, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.6);
    o.connect(g).connect(ctx.destination);
    o.start();
    o.stop(ctx.currentTime + 0.6);
  } catch { /* sin audio */ }
}

/** Campo numérico: vacío = condición apagada (null). */
function NumField({ label, value, onChange, step = 1, min = 0, max, optional, hint }: {
  label: string; value: number | null; onChange: (v: number | null) => void;
  step?: number; min?: number; max?: number; optional?: boolean; hint?: string;
}) {
  const [txt, setTxt] = useState(value === null ? "" : String(value));
  useEffect(() => { setTxt(value === null ? "" : String(value)); }, [value]);
  return (
    <label className="live-field">
      <span>{label}</span>
      <input type="number" inputMode="decimal" step={step} min={min} max={max} value={txt}
        placeholder={optional ? "apagado" : undefined}
        onChange={(e) => {
          setTxt(e.target.value);
          const t = e.target.value.replace(",", ".");
          if (t === "") { if (optional) onChange(null); return; }
          const n = Number(t);
          if (Number.isFinite(n)) onChange(n);
        }} />
      {hint && <small className="muted">{hint}</small>}
    </label>
  );
}

export default function LivePage({ favLeagues }: { favLeagues: number[] }) {
  const [cfg, setCfgState] = useState<LiveCfg>(loadCfg);
  const setCfg = (patch: Partial<LiveCfg>) => setCfgState((c) => { const n = { ...c, ...patch }; saveCfg(n); return n; });

  const [matches, setMatches] = useState<LiveMatch[] | null>(null);
  const [stats, setStats] = useState<Record<number, LiveStats>>({});
  const [statsIds, setStatsIds] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [lastAt, setLastAt] = useState<number | null>(null);
  const [calls, setCalls] = useState(0);
  const [autoUntil, setAutoUntil] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now());
  const [q, setQ] = useState("");
  const alerted = useRef(new Set<number>());
  const busyRef = useRef(false);
  const demo = !getKey();

  const leagueOk = useCallback((id: number) =>
    cfg.leagues === "all" ? true : cfg.leagues === "fav" ? favLeagues.includes(id) : cfg.custom.some((l) => l.id === id),
  [cfg.leagues, cfg.custom, favLeagues]);

  const refresh = useCallback(async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setErr("");
    try {
      const ms = await liveMatches();
      let used = 1;
      const cand = ms.filter((m) => isCandidate(m, cfg, leagueOk))
        .sort((a, b) => (b.minute ?? 0) - (a.minute ?? 0))
        .slice(0, Math.max(0, cfg.maxStats));
      let st: Record<number, LiveStats> = {};
      if (cand.length) {
        st = await liveStats(cand.map((m) => m.id));
        used += Math.ceil(cand.length / 20);
      }
      setMatches(ms);
      setStats(st);
      setStatsIds(new Set(cand.map((m) => m.id)));
      setLastAt(Date.now());
      if (!demo) setCalls((c) => c + used);
      const fresh = cand.filter((m) => passes(st[m.id], cfg) === true && !alerted.current.has(m.id));
      fresh.forEach((m) => alerted.current.add(m.id));
      if (fresh.length && cfg.sound) beep();
    } catch (e: any) {
      setErr(e?.message ?? String(e));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, [cfg, leagueOk, demo]);

  // actualización automática: solo con la pestaña a la vista y hasta que se cumpla el tiempo elegido
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  useEffect(() => {
    if (autoUntil === null) return;
    const tick = () => {
      if (Date.now() >= autoUntil) { setAutoUntil(null); return; }
      if (document.visibilityState === "visible") void refreshRef.current();
    };
    const t = setInterval(tick, Math.max(60, cfg.every) * 1000);
    return () => clearInterval(t);
  }, [autoUntil, cfg.every]);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const startAuto = () => {
    setAutoUntil(Date.now() + Math.max(1, cfg.stopAfter) * 60000);
    void refresh();
  };

  const cand = useMemo(() => (matches ?? []).filter((m) => isCandidate(m, cfg, leagueOk)), [matches, cfg, leagueOk]);
  const rows = useMemo(() => cand.map((m) => ({ m, s: stats[m.id], t: totals(stats[m.id]), ok: statsIds.has(m.id) ? passes(stats[m.id], cfg) : null, asked: statsIds.has(m.id) }))
    .sort((a, b) => Number(b.ok === true) - Number(a.ok === true) || (b.t.xg ?? -1) - (a.t.xg ?? -1) || (b.m.minute ?? 0) - (a.m.minute ?? 0)),
  [cand, stats, statsIds, cfg]);
  const others00 = (matches ?? []).filter((m) => m.status === "1H" && m.hg === 0 && m.ag === 0 && leagueOk(m.league.id) && !isCandidate(m, cfg, leagueOk));
  const hits = rows.filter((r) => r.ok === true).length;

  // ligas para elegir: las que están en vivo ahora + las ya elegidas
  const leagueOptions = useMemo(() => {
    const map = new Map<number, { id: number; name: string; country: string; live: number }>();
    for (const l of cfg.custom) map.set(l.id, { ...l, live: 0 });
    for (const m of matches ?? []) {
      const cur = map.get(m.league.id) ?? { ...m.league, live: 0 };
      cur.live++;
      map.set(m.league.id, cur);
    }
    return [...map.values()]
      .filter((l) => `${l.country} ${l.name}`.toLowerCase().includes(q.toLowerCase()))
      .sort((a, b) => a.country.localeCompare(b.country) || a.name.localeCompare(b.name));
  }, [cfg.custom, matches, q]);
  const toggleLeague = (l: { id: number; name: string; country: string }) =>
    setCfg({ custom: cfg.custom.some((x) => x.id === l.id) ? cfg.custom.filter((x) => x.id !== l.id) : [...cfg.custom, { id: l.id, name: l.name, country: l.country }] });

  const perRefresh = callsPerRefresh(Math.min(cand.length || 1, cfg.maxStats));
  const perHour = Math.round(perRefresh * 3600 / Math.max(60, cfg.every));
  const autoLeft = autoUntil ? Math.max(0, Math.ceil((autoUntil - now) / 60000)) : 0;

  return (
    <div className="favorites live">
      <h2>🔴 En vivo · 0-0 en el 1er tiempo</h2>
      <p className="muted small">
        Muestra los partidos que van 0-0 en el primer tiempo dentro de la ventana de minutos, con su xG, tiros al arco, tiros en el área y corners.
        No baja nada solo: tocá <b>Actualizar ahora</b> o prendé la actualización automática.
        {demo && <> <b>Sin clave de API-Football: estás viendo datos de prueba.</b></>}
      </p>

      <details className="panel-section live-settings" open={!matchMedia("(max-width: 900px)").matches}>
        <summary className="panel-title">⚙ Ajustes: ventana {cfg.minFrom}'–{cfg.minTo}' · umbral · ligas</summary>
        <div className="panel-content live-cfg">
          <fieldset>
            <legend>Ventana</legend>
            <NumField label="Desde el minuto" value={cfg.minFrom} min={0} max={45} onChange={(v) => setCfg({ minFrom: v ?? 0 })} />
            <NumField label="Hasta el minuto" value={cfg.minTo} min={0} max={50} onChange={(v) => setCfg({ minTo: v ?? 45 })} />
          </fieldset>
          <fieldset>
            <legend>Umbral (vacío = no se usa)</legend>
            <NumField label="xG total ≥" value={cfg.xgMin} step={0.05} optional onChange={(v) => setCfg({ xgMin: v })} />
            <NumField label="Tiros al arco ≥" value={cfg.sotMin} optional onChange={(v) => setCfg({ sotMin: v })} />
            <NumField label="Tiros en el área ≥" value={cfg.boxMin} optional onChange={(v) => setCfg({ boxMin: v })} />
            <NumField label="Corners ≥" value={cfg.cornersMin} optional onChange={(v) => setCfg({ cornersMin: v })} />
            <label className="live-field">
              <span>Se cumple con</span>
              <select value={cfg.join} onChange={(e) => setCfg({ join: e.target.value as LiveCfg["join"] })}>
                <option value="any">cualquiera</option>
                <option value="all">todas</option>
              </select>
            </label>
          </fieldset>
          <fieldset>
            <legend>Consultas</legend>
            <NumField label="Actualizar cada (seg)" value={cfg.every} min={60} step={30} onChange={(v) => setCfg({ every: Math.max(60, v ?? 120) })} hint="mínimo 60" />
            <NumField label="Apagar sola a los (min)" value={cfg.stopAfter} min={1} step={5} onChange={(v) => setCfg({ stopAfter: Math.max(1, v ?? 30) })} />
            <NumField label="Máx. partidos con estadísticas" value={cfg.maxStats} min={0} max={100} step={20} onChange={(v) => setCfg({ maxStats: Math.max(0, v ?? 20) })} hint="20 = 1 consulta" />
            <label className="live-field live-check">
              <input type="checkbox" checked={cfg.sound} onChange={(e) => setCfg({ sound: e.target.checked })} />
              <span>Sonido cuando uno pasa el umbral</span>
            </label>
          </fieldset>
          <fieldset>
            <legend>Ligas</legend>
            <div className="tabs" role="radiogroup" aria-label="Ligas">
              {([["all", "Todas"], ["fav", `Favoritas del perfil (${favLeagues.length})`], ["custom", `Elegidas (${cfg.custom.length})`]] as const).map(([k, label]) => (
                <button key={k} role="radio" aria-checked={cfg.leagues === k} className={cfg.leagues === k ? "on" : ""} onClick={() => setCfg({ leagues: k })}>{label}</button>
              ))}
            </div>
            {cfg.leagues === "fav" && favLeagues.length === 0 && (
              <div className="muted small">Tu perfil activo no tiene ligas favoritas: no se va a mostrar ningún partido. Elegilas en Perfil.</div>
            )}
            {cfg.leagues === "custom" && (
              <>
                <input className="search" type="search" placeholder="Buscar liga o país…" aria-label="Buscar liga" value={q} onChange={(e) => setQ(e.target.value)} />
                {leagueOptions.length === 0 ? (
                  <div className="muted small">{matches ? "No hay ligas que coincidan." : "Tocá Actualizar ahora para ver las ligas que se están jugando."}</div>
                ) : (
                  <div className="checklist">
                    {leagueOptions.map((l) => (
                      <label key={l.id}>
                        <input type="checkbox" checked={cfg.custom.some((x) => x.id === l.id)} onChange={() => toggleLeague(l)} />
                        {l.country} · {l.name}{l.live ? <span className="muted small"> ({l.live} en vivo)</span> : null}
                      </label>
                    ))}
                  </div>
                )}
              </>
            )}
          </fieldset>
        </div>
        <div className="panel-content row-between">
          <button className="link small" onClick={() => setCfgState(() => { const n = { ...DEFAULT_CFG, custom: cfg.custom }; saveCfg(n); return n; })}>Volver a los valores por defecto</button>
          <span className="muted small">
            Cada actualización gasta ≈ <b>{perRefresh}</b> consulta{perRefresh > 1 ? "s" : ""} (1 por la lista + 1 cada 20 partidos).
            En automático: ≈ <b>{perHour}</b> por hora.
          </span>
        </div>
      </details>

      <div className="row live-actions">
        <button className="primary" onClick={() => void refresh()} disabled={busy} aria-busy={busy}>{busy ? "Actualizando…" : "↻ Actualizar ahora"}</button>
        {autoUntil ? (
          <button onClick={() => setAutoUntil(null)}>⏸ Parar automático ({autoLeft} min)</button>
        ) : (
          <button onClick={startAuto} disabled={busy}>▶ Automático cada {Math.max(60, cfg.every)} s por {cfg.stopAfter} min</button>
        )}
        <span className="muted small" role="status">
          {lastAt ? <>Última: {hhmm(lastAt)}</> : "Todavía no se actualizó"}
          {!demo && <> · Consultas en esta sesión: <b>{calls}</b></>}
        </span>
      </div>
      {autoUntil && <div className="muted small">El automático se pausa si la pestaña del navegador queda en segundo plano o si te vas de En vivo.</div>}
      {err && <div className="error" role="alert">No se pudo actualizar: {err} <button className="link" onClick={() => void refresh()}>Reintentar</button></div>}

      {matches && (
        <>
          <div className="summary muted small">
            {matches.length} partidos en vivo · <b>{cand.length}</b> van 0-0 entre el minuto {cfg.minFrom} y {cfg.minTo}
            {cand.length > cfg.maxStats && <> (estadísticas solo de {cfg.maxStats}: subí el máximo si querés ver todos)</>}
            {" · "}<span className={hits ? "pos" : ""}>{hits} {hits === 1 ? "pasa" : "pasan"} el umbral</span>
          </div>
          {rows.length === 0 ? (
            <div className="fav-summary muted">
              Ahora no hay partidos 0-0 en esa ventana{cfg.leagues !== "all" ? " en las ligas elegidas" : ""}.
              {others00.length > 0 && <> Hay {others00.length} 0-0 fuera de la ventana (abajo).</>}
            </div>
          ) : (
            <div className="table-wrap">
              <table className="grid live-grid">
                <thead>
                  <tr>
                    <th scope="col">Min</th>
                    <th scope="col" className="l">Partido</th>
                    <th scope="col">xG total</th>
                    <th scope="col">Señal</th>
                    <th scope="col">xG local</th>
                    <th scope="col">xG visita</th>
                    <th scope="col">Al arco</th>
                    <th scope="col" title="Tiros desde dentro del área">En el área</th>
                    <th scope="col">Tiros</th>
                    <th scope="col">Corners</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map(({ m, s, t, ok, asked }) => (
                    <tr key={m.id} className={ok ? "live-hit" : undefined}>
                      <td className="c b">{m.minute}'</td>
                      <td className="l live-match">
                        <div>{m.home} <span className="muted">vs</span> {m.away}</div>
                        <div className="muted small">{m.league.country} · {m.league.name}</div>
                      </td>
                      <td className="c b">{f2(t.xg)}</td>
                      <td className="c">
                        {!asked ? <span className="muted small" title="Quedó afuera por el máximo de partidos con estadísticas">sin pedir</span>
                          : ok === true ? <span className="pos">✔ pasa</span>
                          : ok === false ? <span className="muted">no</span>
                          : <span className="muted small" title="La liga no tiene esas estadísticas en API-Football">sin datos</span>}
                      </td>
                      <td className="c">{f2(s?.hxg ?? null)}</td>
                      <td className="c">{f2(s?.axg ?? null)}</td>
                      <td className="c">{pair(s?.hsot ?? null, s?.asot ?? null)}</td>
                      <td className="c">{pair(s?.hbox ?? null, s?.abox ?? null)}</td>
                      <td className="c">{pair(s?.hs ?? null, s?.as ?? null)}</td>
                      <td className="c">{pair(s?.hc ?? null, s?.ac ?? null)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {others00.length > 0 && (
            <details className="live-others">
              <summary className="muted small">Otros 0-0 del 1er tiempo fuera de la ventana ({others00.length}) — sin estadísticas, no gastan consultas</summary>
              <ul>
                {others00.map((m) => (
                  <li key={m.id}><b>{m.minute}'</b> {m.home} vs {m.away} <span className="muted small">· {m.league.country} · {m.league.name}</span></li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
    </div>
  );
}
