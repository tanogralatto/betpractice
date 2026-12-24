import { useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { LS } from "../data/storage";
import Flag from "../components/Flag";
import { Tabs } from "../components/common";
import TeamTrends, { TeamTab } from "./TeamTrends";
import {
  METRICS, METRIC, MetricKey, Side, TrendRow, TrendsReq, TrendsRes, loadTrendLeagues, loadTrendStats, marketLabel, trends,
} from "../engine/trends";

interface Cfg { metric: MetricKey; side: Side; lines: Partial<Record<MetricKey, number>>; last: number; roles: "split" | "all"; min: number; leagues: "all" | "fav" }
const KEY = "cr:tendencias";
const DEF: Cfg = { metric: "goals", side: "over", lines: {}, last: 10, roles: "split", min: 0, leagues: "all" };
const loadCfg = (): Cfg => ({ ...DEF, ...LS.get<Partial<Cfg>>(KEY, {}) });

const TZ = "America/Argentina/Buenos_Aires";
const dayStr = (offset: number) => new Date(Date.now() + offset * 86400000).toLocaleDateString("en-CA", { timeZone: TZ });
const DAYS: [number, string][] = [[0, "Hoy"], [1, "Mañana"], [2, "Pasado"]];
const pctTxt = (p: number | null) => (p === null ? "—" : `${Math.round(p * 100)}%`);
const band = (p: number | null) => (p === null ? "" : p >= 0.75 ? "t5" : p >= 0.65 ? "t4" : p >= 0.5 ? "t3" : "t1");
const avgTxt = (v: number | null) => (v === null ? "—" : v.toFixed(1));
const sampleTxt = (last: number) => (last ? `últimos ${last}` : "temporada");

function Card({ r, rank, label, split, open, onToggle }: { r: TrendRow; rank: number; label: string; split: boolean; open: boolean; onToggle: () => void }) {
  const where = (home: boolean) => (split ? (home ? " en casa" : " fuera") : "");
  return (
    <li className={`tr-card ${open ? "open" : ""}`}>
      <button className="tr-main" aria-expanded={open} onClick={onToggle}
        aria-label={`${r.home.name} contra ${r.away.name}: ${label} ${pctTxt(r.pct)}`}>
        <span className="tr-rk">{rank}</span>
        <span className="tr-mid">
          <span className="tr-lg"><Flag flag={r.league.flag} title={r.league.country} /> {r.league.name} · {r.score ? <b>{r.score}</b> : r.kickoff.slice(11, 16)}</span>
          <span className="tr-tm">{r.home.name}</span>
          <span className="tr-tm">{r.away.name}</span>
        </span>
        <span className={`tr-pct ${band(r.pct)}`}>{pctTxt(r.pct)}<small>{r.n ? `${r.hits}/${r.n}` : "sin datos"}</small></span>
      </button>
      <div className="tr-det">
        <span>Local <b>{r.home.hits}/{r.home.n}</b>{where(true)}</span>
        <span>Visita <b>{r.away.hits}/{r.away.n}</b>{where(false)}</span>
        <span>Prom. <b>{avgTxt(r.avg)}</b> por partido</span>
      </div>
      {(r.real !== null || r.book !== null) && (
        <div className="tr-det">
          <span>Real <b>{r.real?.toFixed(2) ?? "—"}</b></span>
          <span>Casa <b>{r.book?.toFixed(2) ?? "—"}</b>{r.value !== null && <> <span className={r.value > 0 ? "pos" : "neg"}>{r.value > 0 ? "+" : ""}{r.value.toFixed(0)}%</span></>}</span>
        </div>
      )}
      {r.noStats && <div className="tr-det muted">Esta liga no tiene esa estadística en API-Football.</div>}
      {r.form.length > 0 && (
        <div className="tr-form" aria-label={`Últimos ${r.form.length}: ${r.form.filter(Boolean).length} se cumplieron`}>
          {r.form.map((h, i) => <i key={i} className={h ? "y" : ""} />)}
        </div>
      )}
      {open && (
        <div className="tr-games">
          {[r.home, r.away].map((t, k) => (
            <div key={k}>
              <div className="tr-gt">{t.name} · {t.hits}/{t.n} · prom. {avgTxt(t.avg)}</div>
              {t.games.length === 0 ? <div className="muted small">Sin partidos con ese dato.</div> : (
                <table className="tr-gl">
                  <tbody>
                    {t.games.map((g) => (
                      <tr key={g.id}>
                        <td className="muted">{g.date.slice(8, 10)}/{g.date.slice(5, 7)}</td>
                        <td className="muted">{g.home ? "L" : "V"}</td>
                        <td className="tr-riv">{g.rival}</td>
                        <td>{g.score}</td>
                        <td className={g.hit ? "pos" : "neg"}>{g.value} {g.hit ? "✔" : "✘"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          ))}
        </div>
      )}
    </li>
  );
}

type Sec = TeamTab | "market";
const SECS: [Sec, string][] = [["games", "Partidos"], ["aligned", "Alineados"], ["rank", "Ranking"], ["market", "Por mercado"]];
const SEC_KEY = "cr:tendencias-seccion";
/** 📈 Tendencias: los equipos por separado (partidos, alineados, ranking) y el % por mercado de los dos juntos. */
export default function TrendsPage({ favLeagues }: { favLeagues: number[] }) {
  const [sec, setSec] = useState<Sec>(() => { const s = LS.get<Sec>(SEC_KEY, "games"); return SECS.some(([k]) => k === s) ? s : "games"; });
  return (
    <div className="favorites trends">
      <h2>📈 Tendencias</h2>
      <div className="tt-secs"><Tabs value={sec} onChange={(s) => { setSec(s); LS.set(SEC_KEY, s); }} items={SECS} /></div>
      {sec === "market" ? <MarketTrends favLeagues={favLeagues} /> : <TeamTrends key="equipos" tab={sec} />}
    </div>
  );
}

function MarketTrends({ favLeagues }: { favLeagues: number[] }) {
  const [cfg, setCfgState] = useState<Cfg>(loadCfg);
  const setCfg = (patch: Partial<Cfg>) => setCfgState((c) => { const n = { ...c, ...patch }; LS.set(KEY, n); return n; });
  const [day, setDay] = useState(0);
  const [res, setRes] = useState<TrendsRes | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState("");
  const [tick, setTick] = useState(0);
  const [open, setOpen] = useState<number | null>(null);

  const metric = METRIC[cfg.metric];
  const line = metric.lines.includes(cfg.lines[cfg.metric] ?? NaN) ? cfg.lines[cfg.metric]! : metric.line;
  const req: TrendsReq = useMemo(() => ({
    date: dayStr(day), metric: cfg.metric, side: cfg.side, line, last: cfg.last, roles: cfg.roles,
    leagues: cfg.leagues === "fav" ? favLeagues : null,
  }), [day, cfg.metric, cfg.side, line, cfg.last, cfg.roles, cfg.leagues, favLeagues]);

  // recalcular cuando llegan datos nuevos (temporadas, cuotas, estadísticas)
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined;
    const off = api.onChange(() => { clearTimeout(t); t = setTimeout(() => setTick((x) => x + 1), 400); });
    return () => { off(); clearTimeout(t); };
  }, []);
  useEffect(() => {
    let alive = true;
    trends(req).then((r) => { if (alive) { setRes(r); setErr(""); } }).catch((e) => alive && setErr(e?.message ?? String(e)));
    return () => { alive = false; };
  }, [req, tick]);

  const label = marketLabel(metric, cfg.side, line);
  const rows = (res?.rows ?? []).filter((r) => r.pct !== null && r.pct * 100 >= cfg.min);
  const noData = (res?.rows ?? []).filter((r) => r.pct === null).length;

  const getStats = async () => {
    setBusy("stats"); setNote("");
    try { const c = await loadTrendStats(req); setNote(`Listo: se gastaron ${c} consulta${c === 1 ? "" : "s"}. Quedan guardadas para la próxima.`); }
    catch (e: any) { setErr(e?.message ?? String(e)); }
    finally { setBusy(""); setTick((x) => x + 1); }
  };
  const getLeagues = () => { const n = loadTrendLeagues(req); setNote(`Bajando ${n} liga${n === 1 ? "" : "s"}…`); };

  return (
    <div>
      <p className="muted small">Partidos del día ordenados por cuántas veces se cumplió el mercado en los últimos partidos de los dos equipos.</p>

      <div className="tr-chips" role="radiogroup" aria-label="Estadística">
        {METRICS.map((m) => (
          <button key={m.key} role="radio" aria-checked={cfg.metric === m.key} className={cfg.metric === m.key ? "on" : ""}
            onClick={() => { setCfg({ metric: m.key }); setOpen(null); }}>{m.name}</button>
        ))}
      </div>
      <details className="tr-more" open={!matchMedia("(max-width: 900px)").matches}>
        <summary>⚙ {label} · {sampleTxt(cfg.last)} · {DAYS.find(([d]) => d === day)?.[1]}{cfg.min ? ` · mín. ${cfg.min}%` : ""}</summary>
      <div className="tr-opts">
        <div className="tabs" role="radiogroup" aria-label="Over o Under">
          {(["over", "under"] as Side[]).map((s) => (
            <button key={s} role="radio" aria-checked={cfg.side === s} className={cfg.side === s ? "on" : ""} onClick={() => setCfg({ side: s })}>
              {metric.key === "btts" ? (s === "over" ? "Sí" : "No") : s === "over" ? "Over" : "Under"}
            </button>
          ))}
        </div>
        {metric.lines.length > 1 && (
          <label className="tr-sel"><span>Línea</span>
            <select value={line} onChange={(e) => setCfg({ lines: { ...cfg.lines, [cfg.metric]: Number(e.target.value) } })}>
              {metric.lines.map((l) => <option key={l} value={l}>{l}</option>)}
            </select>
          </label>
        )}
        <label className="tr-sel"><span>Muestra</span>
          <select value={cfg.last} onChange={(e) => setCfg({ last: Number(e.target.value) })}>
            {[5, 10, 20].map((n) => <option key={n} value={n}>Últimos {n}</option>)}
            <option value={0}>Temporada</option>
          </select>
        </label>
        <label className="tr-sel"><span>Equipos</span>
          <select value={cfg.roles} onChange={(e) => setCfg({ roles: e.target.value as Cfg["roles"] })}>
            <option value="split">Local casa · Visita fuera</option>
            <option value="all">Todos sus partidos</option>
          </select>
        </label>
        <label className="tr-sel"><span>Mínimo</span>
          <select value={cfg.min} onChange={(e) => setCfg({ min: Number(e.target.value) })}>
            {[0, 50, 60, 70, 80].map((n) => <option key={n} value={n}>{n ? `${n}%` : "Sin mínimo"}</option>)}
          </select>
        </label>
        <label className="tr-sel"><span>Ligas</span>
          <select value={cfg.leagues} onChange={(e) => setCfg({ leagues: e.target.value as Cfg["leagues"] })}>
            <option value="all">Todas</option>
            <option value="fav">Favoritas del perfil ({favLeagues.length})</option>
          </select>
        </label>
        <div className="tabs" role="radiogroup" aria-label="Día">
          {DAYS.map(([d, l]) => <button key={d} role="radio" aria-checked={day === d} className={day === d ? "on" : ""} onClick={() => setDay(d)}>{l}</button>)}
        </div>
      </div>
      </details>

      {err && <div className="error" role="alert">{err}</div>}
      {note && <div className="muted small" role="status">{note}</div>}
      {res?.demo && <div className="tr-warn">Estás viendo <b>datos de prueba</b>. Con tu clave de API-Football se usan los partidos reales.</div>}
      {res && res.missingLeagues > 0 && (
        <div className="tr-warn">
          {res.missingLeagues} liga{res.missingLeagues === 1 ? "" : "s"} del día todavía no {res.missingLeagues === 1 ? "está bajada" : "están bajadas"} y no {res.missingLeagues === 1 ? "entra" : "entran"}.{" "}
          <button className="link" onClick={getLeagues}>Bajarlas (≈ {res.missingLeagues} consulta{res.missingLeagues === 1 ? "" : "s"})</button>
          <span className="muted"> · o elegilas en Pre partido.</span>
        </div>
      )}
      {res && metric.stats && res.statsCost > 0 && (
        <div className="tr-warn">
          Faltan estadísticas de {metric.name.toLowerCase()} en {res.statsLeagues} liga{res.statsLeagues === 1 ? "" : "s"}.{" "}
          <button className="primary" onClick={getStats} disabled={busy === "stats"} aria-busy={busy === "stats"}>
            {busy === "stats" ? "Bajando…" : `Bajar (≈ ${res.statsCost} consulta${res.statsCost === 1 ? "" : "s"})`}
          </button>
          {metric.key === "fouls" && <div className="muted small">Las faltas son nuevas: la primera vez se vuelven a bajar las estadísticas de cada liga.</div>}
        </div>
      )}

      {!res && !err && <p className="muted" role="status">Calculando…</p>}
      {res && (
        <>
          <div className="summary muted small">
            <b>{label}</b> · {sampleTxt(cfg.last)}{cfg.roles === "split" ? " (local en casa, visita fuera)" : ""} · {rows.length} partido{rows.length === 1 ? "" : "s"}
            {noData > 0 && <> · {noData} sin datos</>}
          </div>
          {rows.length === 0 ? (
            <div className="fav-summary muted">
              {res.total === 0 ? "No hay partidos para este día."
                : cfg.min ? `Ningún partido llega a ${cfg.min}%. Bajá el mínimo.`
                : metric.stats ? "Todavía no hay estadísticas para estos partidos." : "Todavía no hay partidos con datos: bajá las ligas del día."}
            </div>
          ) : (
            <ol className="tr-list">
              {rows.map((r, i) => (
                <Card key={r.id} r={r} rank={i + 1} label={label} split={cfg.roles === "split"} open={open === r.id} onToggle={() => setOpen(open === r.id ? null : r.id)} />
              ))}
            </ol>
          )}
          {res.total > 0 && <div className="muted small tr-foot">{res.total} partidos en {res.leaguesTotal} ligas este día.</div>}
        </>
      )}
    </div>
  );
}
