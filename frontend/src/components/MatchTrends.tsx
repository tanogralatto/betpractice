import { ReactNode, useEffect, useMemo, useState } from "react";
import { Tabs } from "./common";
import Flag from "./Flag";
import { loadLeagueSeasons, notifyChange, peekTeamPack, repo, teamGames } from "../data/repo";
import type { Extra } from "../data/repo";
import { finished } from "../engine/types";
import {
  ALIGN_SIZE, DayGame, Game, LeagueBase, Match2, SIZES, TEAM_AVG, TEAM_MARKET, TEAM_MARKETS, Test, Venue,
  alignedList, atVenue, freq, half1, half2, leagueBase, leagueGames, leagueTeams, matchName, mean, rate, rolling, streakOf, strengths, toGame, ROLL,
} from "../engine/teamTrends";
import type { Freq } from "../engine/teamTrends";

export const pct = (v: number | null) => (v === null ? "—" : `${Math.round(v * 100)}%`);
export const dec = (v: number | null) => (v === null ? "—" : v.toFixed(2));
export const dm = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
export const FreqTxt = ({ f }: { f: Freq }) => (f.n ? <><b>{pct(rate(f))}</b> <small className="muted">{f.hits}/{f.n}</small></> : <span className="muted">—</span>);
const VENUE_TXT: Record<Venue, string> = { all: "en general", home: "de local", away: "de visitante" };

/** Escudo del equipo (imagen pública de API-Football: no gasta consultas). Con datos de prueba, las iniciales. */
export function Crest({ id, name, size = 18 }: { id: number; name: string; size?: number }) {
  const [bad, setBad] = useState(false);
  if (repo.mode !== "api" || bad) return <span className="tt-crest" style={{ width: size, height: size, fontSize: size * 0.42 }} aria-hidden="true">{name.split(/\s+/).map((w) => w[0]).join("").slice(0, 2)}</span>;
  return <img className="tt-crest-img" src={`https://media.api-sports.io/football/teams/${id}.png`} alt="" width={size} height={size} loading="lazy" onError={() => setBad(true)} />;
}
export function Form({ games }: { games: Game[] }) {
  return <span className="tt-form">{games.map((g) => { const r = g.gf > g.ga ? "G" : g.gf === g.ga ? "E" : "P"; return <i key={g.id} className={r} title={`${dm(g.date)} ${g.rival} ${g.gf}-${g.ga}`}>{r}</i>; })}</span>;
}
/** Partidos de un equipo con ✔ / ✘ en lo que se mide. */
export function Sample({ games, test }: { games: Game[]; test: Test }) {
  return (
    <table className="tr-gl"><tbody>{games.map((g) => { const ok = test(g); return (
      <tr key={g.id}><td className="muted">{dm(g.date)}</td><td className="muted">{g.home ? "L" : "V"}</td><td className="tr-riv">{g.rival}</td><td>{g.gf}-{g.ga}</td>
        <td className={ok ? "pos" : "neg"}>{ok === null ? "—" : ok ? "✔" : "✘"}</td></tr>); })}</tbody></table>
  );
}

type View = "resumen" | "mercados" | "condicion" | "evolucion" | "tiempos" | "partidos";
const VIEWS: [View, string][] = [["resumen", "Resumen"], ["mercados", "Mercados"], ["condicion", "Local y visita"], ["evolucion", "Evolución y rachas"], ["tiempos", "Tiempos"], ["partidos", "Partidos"]];
type Cond = "all" | "fixture" | "home" | "away";
interface Team { side: 0 | 1; id: number; name: string; venue: Venue; every: Game[]; games: Game[] }

/** Ficha del partido: los dos equipos comparados. */
export default function MatchTrends({ g, first, onBack }: { g: DayGame; first?: View; onBack: () => void }) {
  const own: [number, number] = [g.m.homeId, g.m.awayId];
  const [view, setView] = useState<View>(first ?? "resumen");
  const [size, setSize] = useState<number>(10);
  const [cond, setCond] = useState<Cond>("all");
  const [scope, setScope] = useState<"league" | "all">("league");
  const [ids, setIds] = useState(own);
  const [packs, setPacks] = useState<(Extra | null)[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const { leagueId: lid, seasonId: season, kickoff } = g.m;
  const swapped = ids[0] !== own[0] || ids[1] !== own[1];

  useEffect(() => { window.scrollTo(0, 0); }, []);
  // todas las competiciones: primero lo guardado, sin gastar
  useEffect(() => {
    if (scope !== "all" || packs) return;
    let alive = true;
    if (repo.mode !== "api") { setPacks([null, null]); return; }
    Promise.all(own.map(peekTeamPack)).then((p) => { if (alive) setPacks(p); }).catch(() => { if (alive) setPacks([null, null]); });
    return () => { alive = false; };
  }, [scope]); // eslint-disable-line react-hooks/exhaustive-deps
  const lack = (packs ?? []).filter((p) => !p).length;
  const run = async (fn: () => Promise<void>) => { setBusy(true); setErr(""); try { await fn(); } catch (e: any) { setErr(e?.message ?? String(e)); } finally { setBusy(false); } };

  // `g` cambia cuando llegan datos nuevos: con eso se recalcula
  const teams = useMemo(() => ([0, 1] as const).map((side): Team => {
    const id = ids[side], venue: Venue = cond === "fixture" ? (side === 0 ? "home" : "away") : cond;
    let every: Game[];
    if (scope === "league") every = leagueGames(lid, season, id, kickoff);
    else {
      const p = packs?.[side];
      every = (p?.matches ?? []).filter(finished).filter((m) => m.kickoff < kickoff && !/friendl|amistos/i.test(p!.leagues.get(m.leagueId) ?? ""))
        .sort((a, b) => b.kickoff.localeCompare(a.kickoff)).map((m) => toGame(m, id, p!.teams.get(m.homeId === id ? m.awayId : m.homeId) ?? "?", p!.leagues.get(m.leagueId) ?? null));
    }
    return { side, id, venue, name: id === own[side] ? (side === 0 ? g.home : g.away) : repo.teams.get(id) ?? "?", every, games: atVenue(every, venue) };
  }) as [Team, Team], [g, ids, cond, scope, packs]); // eslint-disable-line react-hooks/exhaustive-deps
  const base = useMemo(() => (scope === "league" ? leagueBase(lid, season, kickoff) : null), [g, scope]); // eslint-disable-line react-hooks/exhaustive-deps
  const options = useMemo(() => leagueTeams(lid, season), [g]); // eslint-disable-line react-hooks/exhaustive-deps
  const strong = useMemo(() => teams.map((t) => (scope === "league"
    ? strengths(new Map(options.map((o) => [o.id, atVenue(leagueGames(lid, season, o.id, kickoff), t.venue).slice(0, size)])), t.id) : [])), [teams, options, size]); // eslint-disable-line react-hooks/exhaustive-deps

  const both = (fn: (t: Team) => ReactNode) => <div className="tt-two">{teams.map((t) => <section key={t.side} className={`tt-card s${t.side}`}><h3><i className="tt-dot" /> {t.name} <small>{t.side === 0 ? "LOCAL" : "VISITA"}</small></h3>{fn(t)}</section>)}</div>;
  const prevMissing = scope === "league" && repo.mode === "api" && (() => { const cur = repo.currentSeason.get(lid); return cur !== undefined && !repo.seasonsLoaded.get(lid)?.has(cur - 1) && !repo.failed.has(`${lid}:${cur - 1}`); })();
  const short = teams.filter((t) => t.games.length < (view === "mercados" ? 20 : size));
  const empty = teams.every((t) => !t.every.length);

  return (
    <div className="tt-match">
      <button className="tt-back" onClick={onBack}>◀ Volver a la lista</button>
      <div className="tt-vs">
        {teams.map((t) => (
          <div key={t.side} className={`tt-side s${t.side}`}>
            <Crest key={t.id} id={t.id} name={t.name} size={38} />
            <div>
              <small className="muted">{t.side === 0 ? "LOCAL" : "VISITA"}</small>
              {scope === "league" && options.length > 2
                ? <select aria-label={t.side === 0 ? "Equipo local" : "Equipo visitante"} value={t.id} onChange={(e) => setIds(t.side === 0 ? [Number(e.target.value), ids[1]] : [ids[0], Number(e.target.value)])}>
                    {!options.some((o) => o.id === t.id) && <option value={t.id}>{t.name}</option>}
                    {options.map((o) => <option key={o.id} value={o.id} disabled={o.id === ids[1 - t.side]}>{o.name}</option>)}</select>
                : <b>{t.name}</b>}
              <Form games={t.games.slice(0, 5)} />
            </div>
          </div>
        ))}
        <div className="tt-mid"><b>{kickoff.slice(11, 16)}</b><small className="muted">{dm(kickoff)} · <Flag flag={g.league.flag} title={g.league.country} /> {g.league.name}</small>
          {swapped && <button className="link small" onClick={() => setIds(own)}>Volver a los equipos del partido</button>}</div>
      </div>
      <div className="tr-opts">
        {view !== "mercados" && <label className="tr-sel"><span>Partidos</span><select value={size} onChange={(e) => setSize(Number(e.target.value))}>{SIZES.map((n) => <option key={n} value={n}>Últimos {n}</option>)}</select></label>}
        {view !== "condicion" && <label className="tr-sel"><span>Condición</span><select value={cond} onChange={(e) => setCond(e.target.value as Cond)}>
          <option value="all">General</option><option value="fixture">Local en casa · Visita fuera</option><option value="home">Los dos de local</option><option value="away">Los dos de visitante</option></select></label>}
        <label className="tr-sel"><span>Datos</span><select value={scope} onChange={(e) => { setScope(e.target.value as "league" | "all"); setIds(own); }}><option value="league">Esta competición</option><option value="all">Todas las competiciones</option></select></label>
      </div>
      <div className="tt-tabs"><Tabs value={view} onChange={setView} items={VIEWS} /></div>
      {err && <div className="error" role="alert">{err}</div>}
      {scope === "all" && packs && lack > 0 && (repo.mode === "api"
        ? <div className="tr-warn">Falta bajar los partidos de {lack === 2 ? "los dos equipos" : "un equipo"} en todas las competiciones.{" "}
            <button className="primary" disabled={busy} onClick={() => run(async () => { const r = []; for (let i = 0; i < 2; i++) r.push(packs[i] ?? await teamGames(own[i])); setPacks(r); })}>{busy ? "Bajando…" : `Bajar (${lack} consulta${lack === 1 ? "" : "s"})`}</button></div>
        : <div className="tr-warn">Los datos de prueba solo tienen partidos de esta competición.</div>)}
      {!empty && short.length > 0 && (
        <div className="muted small tt-note">Muestra corta: {short.map((t) => `${t.name} tiene ${t.games.length} partido${t.games.length === 1 ? "" : "s"} ${VENUE_TXT[t.venue]}`).join(" · ")}.
          {prevMissing && <> <button className="link" disabled={busy} onClick={() => run(async () => { await loadLeagueSeasons(lid, 1); notifyChange(); })}>{busy ? "Bajando…" : "Bajar la temporada anterior (1 consulta)"}</button></>}</div>
      )}
      {scope === "all" && !packs ? <p className="muted" role="status">Leyendo lo guardado…</p>
        : empty ? <div className="fav-summary muted">No hay partidos guardados de estos equipos con esa selección.</div> : (
          <>
            {view === "resumen" && <Summary teams={teams} size={size} base={base} strong={strong} both={both} />}
            {view === "mercados" && <><AlignedBox teams={teams} />{both((t) => <Markets t={t} base={base} />)}</>}
            {view === "condicion" && both((t) => <Venues t={t} size={size} />)}
            {view === "evolucion" && <><Evolution teams={teams} size={size} base={base} />{both((t) => <Streaks t={t} size={size} />)}</>}
            {view === "tiempos" && both((t) => <Halves t={t} size={size} base={base} />)}
            {view === "partidos" && both((t) => <Games t={t} size={size} />)}
          </>
        )}
      <p className="muted small">Cuenta partidos ya jugados antes de este: describe el pasado, no es un pronóstico.{base && <> Fuente: {base.matches} partidos guardados de {g.league.name}, temporada actual y anterior.</>}</p>
    </div>
  );
}

const DUEL: { name: string; share?: boolean; v: (g: Game[]) => number | null; note?: (g: Game[]) => string; league: (b: LeagueBase) => number | null }[] = [
  ...["gf", "ga", "tot", "ht", "pts"].map((k) => { const a = TEAM_AVG[k]; return { name: a.name, v: (g: Game[]) => mean(g, a.value), league: (b: LeagueBase) => b.mean(a.value, "all") }; }),
  ...["o25", "btts", "ht05", "clean"].map((k) => { const m = TEAM_MARKET[k]; return { name: m.name, share: true, v: (g: Game[]) => rate(freq(g, m.test)), note: (g: Game[]) => { const f = freq(g, m.test); return `${f.hits}/${f.n}`; }, league: (b: LeagueBase) => rate(b.freq(m.test, "all")) }; }),
];
function Summary({ teams, size, base, strong, both }: { teams: [Team, Team]; size: number; base: LeagueBase | null; strong: ReturnType<typeof strengths>[]; both: (fn: (t: Team) => ReactNode) => ReactNode }) {
  const cut = teams.map((t) => t.games.slice(0, size));
  // la racha vigente más llamativa: larga y poco común en la competición
  const top = (t: Team) => TEAM_MARKETS.filter((m) => m.key !== "o15" && m.key !== "nolose").map((m) => ({ m, s: streakOf(t.games, m.test), usual: rate(base?.freq(m.test, t.venue) ?? null) ?? 0.5 }))
    .filter((x) => x.s.on && x.s.current >= 3).sort((a, b) => b.s.current * (1 - b.usual) - a.s.current * (1 - a.usual))[0];
  return (
    <>
      <section className="tt-card">
        <h3>Lectura rápida</h3>
        <ul className="tt-read">
          {teams.map((t) => { const x = top(t); return <li key={t.side}><b>{t.name}</b>: {x ? <>{x.s.current} partidos seguidos con «{x.m.name}»</> : "sin rachas de 3 partidos o más"}.</li>; })}
          <li>Over 2.5: {teams.map((t, i) => { const f = freq(cut[i], TEAM_MARKET.o25.test); return <span key={i}>{i ? " y " : ""}<b>{f.hits} de {f.n}</b> en {t.name}</span>; })}{base && rate(base.freq(TEAM_MARKET.o25.test, "all")) !== null && <>. Lo habitual en la competición: <b>{pct(rate(base.freq(TEAM_MARKET.o25.test, "all")))}</b></>}.</li>
        </ul>
      </section>
      <section className="tt-card">
        <h3>Comparación</h3>
        <div className="tt-legend"><span className="s0"><i className="tt-dot" /> {teams[0].name}</span><span className="s1"><i className="tt-dot" /> {teams[1].name}</span></div>
        {DUEL.map((d) => {
          const [a, b] = cut.map(d.v), max = d.share ? 1 : Math.max(3, a ?? 0, b ?? 0), show = d.share ? pct : dec, l = base ? d.league(base) : null;
          const val = (v: number | null, i: number) => <span className="v"><b>{show(v)}</b>{d.note && <small className="muted">{d.note(cut[i])}</small>}</span>;
          return (
            <div key={d.name} className="tt-duel">
              {val(a, 0)}<span className="bar s0"><i style={{ width: `${((a ?? 0) / max) * 100}%` }} /></span>
              <span className="n">{d.name}<small className="muted">{l === null ? "" : `liga ${show(l)}`}</small></span>
              <span className="bar s1"><i style={{ width: `${((b ?? 0) / max) * 100}%` }} /></span>{val(b, 1)}
            </div>
          );
        })}
      </section>
      {both((t) => {
        const g = cut[t.side], rec = [g.filter((x) => x.gf > x.ga), g.filter((x) => x.gf === x.ga), g.filter((x) => x.gf < x.ga)].map((x) => x.length), s = strong[t.side];
        return (
          <>
            <p>Ganó <b>{rec[0]}</b> · empató <b>{rec[1]}</b> · perdió <b>{rec[2]}</b> <span className="muted">({g.length} partidos)</span></p>
            {s.length === 0 ? <p className="muted small">Sin fortalezas ni debilidades marcadas frente a su competición con esta muestra.</p>
              : (["strong", "weak"] as const).map((k) => { const list = s.filter((x) => x.kind === k); return list.length > 0 && (
                <div key={k}><div className="group-title">{k === "strong" ? "Fortalezas" : "Debilidades"}</div>
                  <ul className="tt-str">{list.slice(0, 4).map((x) => <li key={x.name}><span>{x.name}</span><span className={k === "strong" ? "pos" : "neg"}>{k === "strong" ? "▲" : "▼"} {x.place}.º de {x.teams}</span><b>{x.pct ? pct(x.value) : dec(x.value)}</b></li>)}</ul></div>); })}
          </>
        );
      })}
    </>
  );
}

function AlignedBox({ teams }: { teams: [Team, Team] }) {
  const list = alignedList(teams[0].games, teams[1].games);
  return (
    <section className="tt-card">
      <h3>Tendencias alineadas</h3>
      <p className="muted small">Los dos equipos, cada uno por su lado, llegan al 70% en sus últimos {ALIGN_SIZE} partidos.</p>
      {list.length === 0 ? <p>Ninguna con esta selección.</p> : <ul className="tt-al">{list.map((x) => <AlignedRow key={matchName(x)} x={x} />)}</ul>}
    </section>
  );
}
export const AlignedRow = ({ x }: { x: Match2 }) => <li><b>{matchName(x)}</b><span className="muted">Local <b>{x.home.hits}/{x.home.n}</b> · Visita <b>{x.away.hits}/{x.away.n}</b></span></li>;

function Diff({ a, b }: { a: number | null; b: number | null }) {
  if (a === null || b === null) return <span className="muted">—</span>;
  const d = Math.round((a - b) * 100);
  return <span className={d >= 10 ? "pos" : d <= -10 ? "neg" : ""}>{d > 0 ? "+" : ""}{d}</span>;
}
function Markets({ t, base }: { t: Team; base: LeagueBase | null }) {
  return (
    <div className="table-wrap tt-tw"><table className="grid compact">
      <thead><tr><th className="l">Mercado</th>{SIZES.map((n) => <th key={n}>Últ. {n}</th>)}<th title="Lo habitual en la competición, en la misma condición">Liga</th><th title="Últimos 20 menos lo habitual en la competición, en puntos">Dif.</th></tr></thead>
      {[...new Set(TEAM_MARKETS.map((m) => m.group))].map((group) => (
        <tbody key={group}><tr><th className="l tt-g" colSpan={6} scope="colgroup">{group}</th></tr>
          {TEAM_MARKETS.filter((m) => m.group === group).map((m) => { const l = rate(base?.freq(m.test, t.venue) ?? null); return (
            <tr key={m.key}><td className="l">{m.name}</td>{SIZES.map((n) => <td key={n} className="c"><FreqTxt f={freq(t.games.slice(0, n), m.test)} /></td>)}<td className="c">{pct(l)}</td><td className="c"><Diff a={rate(freq(t.games.slice(0, 20), m.test))} b={l} /></td></tr>); })}
        </tbody>))}
    </table></div>
  );
}
function Venues({ t, size }: { t: Team; size: number }) {
  const cols = (["all", "home", "away"] as Venue[]).map((v) => atVenue(t.every, v).slice(0, size));
  return (
    <div className="table-wrap tt-tw"><table className="grid compact">
      <thead><tr><th className="l">Últimos {size}</th><th>General</th><th>Local</th><th>Visita</th></tr></thead>
      <tbody>
        <tr><td className="l muted">Partidos</td>{cols.map((g, i) => <td key={i} className="c muted">{g.length}</td>)}</tr>
        {["gf", "ga", "tot", "pts"].map((k) => <tr key={k}><td className="l">{TEAM_AVG[k].name}</td>{cols.map((g, i) => <td key={i} className="c"><b>{dec(mean(g, TEAM_AVG[k].value))}</b></td>)}</tr>)}
        {["win", "gf1", "clean", "o25", "btts", "ht05"].map((k) => <tr key={k}><td className="l">{TEAM_MARKET[k].name}</td>{cols.map((g, i) => <td key={i} className="c"><FreqTxt f={freq(g, TEAM_MARKET[k].test)} /></td>)}</tr>)}
      </tbody>
    </table></div>
  );
}
function Evolution({ teams, size, base }: { teams: [Team, Team]; size: number; base: LeagueBase | null }) {
  const [key, setKey] = useState("tot");
  const [small] = useState(() => matchMedia("(max-width: 900px)").matches);
  const a = TEAM_AVG[key], W = small ? 340 : 860, H = 220, L = 26, R = 42, T = 12, B = 22;
  const lines = teams.map((t) => rolling(t.games, a.value, size)), n = Math.max(...lines.map((l) => l.length));
  const ref = base?.mean(a.value, "all") ?? null, max = Math.ceil(Math.max(2, ref ?? 0, ...lines.flat().map((p) => p.v)));
  const x = (i: number) => L + (i * (W - L - R)) / Math.max(1, n - 1), y = (v: number) => H - B - (v / max) * (H - B - T);
  const ends = lines.map((l) => l[l.length - 1]?.v ?? null), tight = ends[0] !== null && ends[1] !== null && Math.abs(y(ends[0]) - y(ends[1])) < 13;
  return (
    <section className="tt-card">
      <div className="row-between"><h3>Evolución</h3>
        <label className="small">Dato <select value={key} onChange={(e) => setKey(e.target.value)}>{["tot", "gf", "ga", "ht"].map((k) => <option key={k} value={k}>{TEAM_AVG[k].name}</option>)}</select></label></div>
      <div className="tt-legend">{teams.map((t) => <span key={t.side} className={`s${t.side}`}><i className="tt-dot" /> {t.name}</span>)}{ref !== null && <span className="muted">┄ liga {dec(ref)}</span>}</div>
      {n < 2 ? <p className="muted">Hacen falta al menos {ROLL + 1} partidos.</p> : (
        <svg className="tt-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${a.name}: ${teams.map((t, i) => `${t.name} termina en ${dec(ends[i])}`).join(", ")}`}>
          {Array.from({ length: max + 1 }, (_, i) => <g key={i}><line className="gr" x1={L} x2={W - R} y1={y(i)} y2={y(i)} /><text x={L - 7} y={y(i) + 4} textAnchor="end">{i}</text></g>)}
          {ref !== null && <line className="ref" x1={L} x2={W - R} y1={y(ref)} y2={y(ref)} />}
          {lines.map((l, k) => l.length > 0 && (
            <g key={k} className={`ln s${k}`}>
              <polyline points={l.map((p, i) => `${x(i + n - l.length)},${y(p.v)}`).join(" ")} />
              {l.map((p, i) => <circle key={i} cx={x(i + n - l.length)} cy={y(p.v)} r={i === l.length - 1 ? 4 : 2.5}><title>{`${teams[k].name}: ${dec(p.v)} · hasta ${dm(p.g.date)}, ${p.g.rival} ${p.g.gf}-${p.g.ga}`}</title></circle>)}
              <text className="end" x={W - R + 8} y={y(ends[k]!) + 4 + (tight ? (ends[k]! > ends[1 - k]! || (ends[k] === ends[1 - k] && k === 0) ? -7 : 7) : 0)}>{dec(ends[k])}</text>
            </g>))}
          <text x={L} y={H - 5}>más viejo</text><text x={W - R} y={H - 5} textAnchor="end">último</text>
        </svg>)}
      <p className="muted small">Cada punto es el promedio de {ROLL} partidos seguidos.</p>
    </section>
  );
}
function Streaks({ t, size }: { t: Team; size: number }) {
  const g = t.games.slice(0, size);
  return <>{["o25", "btts", "ht05", "gf1", "ga1", "win"].map((k) => { const m = TEAM_MARKET[k], s = streakOf(t.games, m.test), f = freq(g, m.test); return (
    <div key={k} className="tt-streak">
      <div className="row-between"><b>{m.name} <small className="muted">{f.hits}/{f.n}</small></b><span>{s.n === 0 ? "—" : s.on ? <b className="pos">{s.current} seguido{s.current === 1 ? "" : "s"}</b> : <>{s.current} sin darse</>} <small className="muted">máx {s.best}</small></span></div>
      <div className="tr-form tt-f">{[...g].reverse().map((x) => <i key={x.id} className={m.test(x) ? "y" : ""} title={`${dm(x.date)} ${x.rival} ${x.gf}-${x.ga}`} />)}</div>
    </div>); })}<p className="muted small">Del más viejo al más nuevo. El máximo sale de todos los partidos guardados ({t.games.length}).</p></>;
}
function Halves({ t, size, base }: { t: Team; size: number; base: LeagueBase | null }) {
  const g = t.games.slice(0, size).filter((x) => x.hf !== null && x.ha !== null) as (Game & { hf: number; ha: number })[];
  if (!g.length) return <p className="muted">Sin resultados por tiempo.</p>;
  const sum = (f: (x: Game & { hf: number; ha: number }) => number) => g.reduce((s, x) => s + f(x), 0);
  const bar = (name: string, a: number, b: number) => <div className="tt-half"><span>{name} <b>{a + b}</b></span><div role="img" aria-label={`${a} en el primer tiempo, ${b} en el segundo`}>{a > 0 && <i style={{ flex: a }}>{a}</i>}{b > 0 && <i className="b" style={{ flex: b }}>{b}</i>}</div></div>;
  const rows: [string, Test, Test][] = [
    ["Hay gol", TEAM_MARKET.ht05.test, TEAM_MARKET.st05.test], ["Hay 2 o más", TEAM_MARKET.ht15.test, TEAM_MARKET.st15.test],
    ["El equipo marca", (x) => x.hf! > 0, (x) => x.gf - x.hf! > 0], ["El equipo recibe", (x) => x.ha! > 0, (x) => x.ga - x.ha! > 0]];
  const lead: [string, number][] = [["Ganando al descanso", 1], ["Empatando", 0], ["Perdiendo", -1]];
  return (
    <>
      <p className="muted small">Goles en {g.length} partidos · <span className="tt-k1">■</span> 1T <span className="tt-k2">■</span> 2T</p>
      {bar("Marcados", sum((x) => x.hf), sum((x) => x.gf - x.hf))}{bar("Recibidos", sum((x) => x.ha), sum((x) => x.ga - x.ha))}
      <div className="table-wrap tt-tw"><table className="grid compact"><thead><tr><th className="l"></th><th>1T</th><th>2T</th></tr></thead><tbody>
        {rows.map(([n, a, b]) => <tr key={n}><td className="l">{n}</td><td className="c"><FreqTxt f={freq(g, a)} /></td><td className="c"><FreqTxt f={freq(g, b)} /></td></tr>)}
        <tr><td className="l">Goles por partido</td><td className="c"><b>{dec(mean(g, half1))}</b></td><td className="c"><b>{dec(mean(g, half2))}</b></td></tr>
        {base && <tr><td className="l muted">Habitual en la liga</td><td className="c muted">{dec(base.mean(half1, "all"))}</td><td className="c muted">{dec(base.mean(half2, "all"))}</td></tr>}
      </tbody></table></div>
      <ul className="tt-str">{lead.map(([n, s]) => { const l = g.filter((x) => Math.sign(x.hf - x.ha) === s); return <li key={n}><span>{n}</span><span>{l.length ? <>terminó ganando <b>{l.filter((x) => x.gf > x.ga).length}</b> de {l.length}</> : <span className="muted">no se dio</span>}</span></li>; })}</ul>
    </>
  );
}
function Games({ t, size }: { t: Team; size: number }) {
  return (
    <div className="table-wrap tt-tw"><table className="grid compact"><thead><tr><th>Fecha</th><th className="l">Rival</th><th>L/V</th><th>Final</th><th>1T</th><th></th></tr></thead><tbody>
      {t.games.slice(0, size).map((g) => <tr key={g.id}><td className="c">{dm(g.date)}</td><td className="l tt-riv">{g.rival}{g.comp && <small className="muted"> · {g.comp}</small>}</td><td className="c">{g.home ? "L" : "V"}</td><td className="c"><b>{g.gf}-{g.ga}</b></td><td className="c">{g.hf === null ? "—" : `${g.hf}-${g.ha}`}</td><td className="c"><Form games={[g]} /></td></tr>)}
    </tbody></table></div>
  );
}
