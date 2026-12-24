import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import { LS } from "../data/storage";
import Flag from "../components/Flag";
import MatchTrends, { AlignedRow, Crest, FreqTxt, Sample, dm, pct } from "../components/MatchTrends";
import { ensureLeagues } from "../data/repo";
import {
  ALIGN_SIZE, DayData, DayGame, Dir, FAMILIES, Family, Filter, RankRow, SIZES, dayRows, matchName, pattern, rankTeams, teamDay,
} from "../engine/teamTrends";

export type TeamTab = "games" | "aligned" | "rank";
const TZ = "America/Argentina/Buenos_Aires";
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: TZ });
const shift = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const fold = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const PAGE = 40;

interface Cfg extends Filter { only: boolean }
const KEY = "cr:tendencias-equipos";
const DEF: Cfg = { family: "total", line: 2.5, dir: "over", size: 10, min: 0.7, full: true, only: false };

export default function TeamTrends({ tab }: { tab: TeamTab }) {
  const [day, setDay] = useState(today);
  const [data, setData] = useState<DayData | null>(null);
  const [err, setErr] = useState("");
  const [tick, setTick] = useState(0);
  const [phone] = useState(() => matchMedia("(max-width: 900px)").matches);
  const [q, setQ] = useState("");
  const [league, setLeague] = useState(0);
  const [onlyAl, setOnlyAl] = useState(false);
  const [limit, setLimit] = useState(PAGE);
  const [open, setOpen] = useState<{ id: number; markets: boolean } | null>(null);
  const [row, setRow] = useState<string | null>(null);
  const [cfg, setCfgState] = useState<Cfg>(() => ({ ...DEF, ...LS.get<Partial<Cfg>>(KEY, {}) }));
  const set = (p: Partial<Cfg>) => { setLimit(PAGE); setRow(null); setCfgState((c) => { const n = { ...c, ...p }; LS.set(KEY, n); return n; }); };

  // cuando llegan datos nuevos (ligas bajadas) se recalcula
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined;
    const off = api.onChange(() => { clearTimeout(t); t = setTimeout(() => setTick((x) => x + 1), 400); });
    return () => { off(); clearTimeout(t); };
  }, []);
  useEffect(() => {
    let alive = true;
    teamDay(day).then((d) => { if (alive) { setData(d); setErr(""); } }).catch((e) => { if (alive) setErr(e?.message ?? String(e)); });
    return () => { alive = false; };
  }, [day, tick]);
  const go = (d: string) => { if (!d) return; setDay(d); setData(null); setOpen(null); setLimit(PAGE); setLeague(0); setRow(null); };

  // el botón «atrás» del teléfono cierra la ficha en vez de salir de la app
  const scroll = useRef(0);
  const openMatch = (id: number, markets = false) => { scroll.current = window.scrollY; window.history.pushState({ ficha: id }, ""); setOpen({ id, markets }); };
  useEffect(() => {
    if (!open) return;
    const back = () => { setOpen(null); setTimeout(() => window.scrollTo(0, scroll.current), 0); };
    window.addEventListener("popstate", back);
    return () => window.removeEventListener("popstate", back);
  }, [open]);

  const words = fold(q.trim());
  const games = data?.games ?? [];
  const leagues = useMemo(() => {
    const m = new Map<number, string>();
    for (const g of games) m.set(g.league.id, `${g.league.country} · ${g.league.name}`);
    return [...m].sort((a, b) => a[1].localeCompare(b[1], "es"));
  }, [data]); // eslint-disable-line react-hooks/exhaustive-deps
  const inLeague = (id: number) => !league || league === id;
  const hit = (g: DayGame) => inLeague(g.league.id) && (!words || fold(`${g.home} ${g.away} ${g.league.name} ${g.league.country}`).includes(words));
  const fam = FAMILIES.find((f) => f.key === cfg.family)!, pat = pattern(cfg.family, cfg.line, cfg.dir);
  const dayRes = useMemo(() => (tab === "aligned" && data ? dayRows(data.games.filter((g) => !league || g.league.id === league), cfg) : null), [data, cfg, tab, league]);
  const ranking = useMemo(() => (tab === "rank" && data ? rankTeams(cfg, `${today()}T00:00`) : []), [data, cfg, tab]);
  const rankLeagues = useMemo(() => [...new Map(ranking.map((r) => [r.league.id, `${r.league.country} · ${r.league.name}`]))].sort((a, b) => a[1].localeCompare(b[1], "es")), [ranking]);

  const current = open && games.find((g) => g.m.id === open.id);
  if (current) return <MatchTrends key={current.m.id} g={current} first={open.markets ? "mercados" : undefined} onBack={() => window.history.back()} />;

  const missing = data?.missing.length ?? 0;
  const more = (n: number) => n > limit && <button className="tt-more" onClick={() => setLimit((l) => l + PAGE)}>Ver {Math.min(PAGE, n - limit)} más ({n - limit})</button>;
  const list = games.filter((g) => hit(g) && (!onlyAl || g.aligned.length > 0));
  const dRows = (dayRes?.rows ?? []).filter((r) => hit(r.g) && (!cfg.only || r.best.aligned));
  const rRows = ranking.filter((r) => (!cfg.only || r.aligned) && inLeague(r.league.id) && (!words || fold(r.name).includes(words)));
  const search = <label className="tr-sel tt-q"><span>Buscar</span><input type="search" value={q} placeholder={tab === "rank" ? "Equipo…" : "Equipo, liga o país…"} onChange={(e) => { setQ(e.target.value); setLimit(PAGE); }} /></label>;
  const leagueSel = (opts: [number, string][]) => <label className="tr-sel"><span>Competición</span><select value={opts.some(([id]) => id === league) ? league : 0} onChange={(e) => { setLeague(Number(e.target.value)); setLimit(PAGE); }}><option value={0}>Todas</option>{opts.map(([id, n]) => <option key={id} value={id}>{n}</option>)}</select></label>;

  return (
    <>
      {tab !== "rank" && (
        <div className="row tt-day">
          <button aria-label="Día anterior" onClick={() => go(shift(day, -1))}>◀</button>
          <input type="date" aria-label="Fecha" value={day} onChange={(e) => go(e.target.value)} />
          <button aria-label="Día siguiente" onClick={() => go(shift(day, 1))}>▶</button>
          <button className={day === today() ? "on" : ""} onClick={() => go(today())}>Hoy</button>
        </div>
      )}
      {err && <div className="error" role="alert">{err} <button className="link" onClick={() => setTick((x) => x + 1)}>Reintentar</button></div>}
      {missing > 0 && (
        <div className="tr-warn">{plural(missing, "liga")} del día sin bajar: sus partidos no tienen tendencias.{" "}
          <button className="link" onClick={() => ensureLeagues(data!.missing, 0)}>Bajar todas (≈ {plural(missing, "consulta")})</button></div>
      )}

      {tab === "games" && (
        <>
          <div className="tr-opts">{search}{leagueSel(leagues)}
            <label className="tt-check"><input type="checkbox" checked={onlyAl} onChange={(e) => { setOnlyAl(e.target.checked); setLimit(PAGE); }} /> Solo con tendencias alineadas</label></div>
          <p className="muted small">Tocá un partido para ver el análisis. <b>Alineada</b>: los dos equipos, cada uno por su lado, llegan al 70% en sus últimos {ALIGN_SIZE} partidos de la competición.</p>
          {!data && !err && <p className="muted" role="status">Calculando…</p>}
          {data && list.length === 0 && <div className="fav-summary muted">{games.length === 0 ? "No hay partidos este día." : "Ningún partido coincide con lo elegido."}</div>}
          <ul className="tt-list">
            {list.slice(0, limit).map((g) => (
              <li key={g.m.id} className={`tt-item ${g.aligned.length ? "al" : ""}`}>
                <button className="tt-open" onClick={() => openMatch(g.m.id)}>
                  <span className="tr-lg"><b>{g.m.status !== "NS" && g.m.hg !== null ? `${g.m.hg}-${g.m.ag}` : g.m.kickoff.slice(11, 16)}</b> · <Flag flag={g.league.flag} title={g.league.country} /> {g.league.name}</span>
                  <span className="tt-tm"><Crest id={g.m.homeId} name={g.home} /> {g.home}</span>
                  <span className="tt-tm"><Crest id={g.m.awayId} name={g.away} /> {g.away}</span>
                </button>
                {!g.ready ? <p className="muted small">Liga sin bajar.</p> : g.aligned.length > 0 && (
                  <div className="tt-note2"><div className="tt-tag">✓ {g.aligned.length === 1 ? "TENDENCIA ALINEADA" : `${g.aligned.length} TENDENCIAS ALINEADAS`}</div>
                    <ul className="tt-al">{g.aligned.slice(0, 2).map((x) => <AlignedRow key={matchName(x)} x={x} />)}</ul>
                    <button className="link small" onClick={() => openMatch(g.m.id, true)}>{g.aligned.length > 2 ? `Ver las ${g.aligned.length}` : "Ver detalle"}</button></div>)}
              </li>
            ))}
          </ul>
          {more(list.length)}
        </>
      )}

      {tab !== "games" && (
        <>
          <details className="tr-more" open={!phone}>
          <summary>⚙ {pat.name} · últimos {cfg.size} · {cfg.min ? `mín. ${pct(cfg.min)}` : "sin mínimo"}{cfg.only ? " · solo alineados" : ""}</summary>
          <div className="tr-opts">
            <label className="tr-sel"><span>Mercado</span><select value={cfg.family} onChange={(e) => { const f = e.target.value as Family; set({ family: f, line: f === "scores" || f === "concedes" ? 1.5 : 2.5 }); }}>{FAMILIES.map((f) => <option key={f.key} value={f.key}>{f.name}</option>)}</select></label>
            <div className="tabs" role="radiogroup" aria-label="Sentido">{(["over", "under"] as Dir[]).map((d, i) => <button key={d} role="radio" aria-checked={cfg.dir === d} className={cfg.dir === d ? "on" : ""} onClick={() => set({ dir: d })}>{fam.dirs[i]}</button>)}</div>
            {fam.lines.length > 0 && <label className="tr-sel"><span>Línea</span><select value={cfg.line} onChange={(e) => set({ line: Number(e.target.value) })}>{fam.lines.map((l) => <option key={l} value={l}>{l}</option>)}</select></label>}
            <label className="tr-sel"><span>Muestra</span><select value={cfg.size} onChange={(e) => set({ size: Number(e.target.value) })}>{SIZES.map((n) => <option key={n} value={n}>Últimos {n}</option>)}</select></label>
            <label className="tr-sel"><span>Mínimo</span><select value={cfg.min} onChange={(e) => set({ min: Number(e.target.value) })}>{[0, 0.5, 0.6, 0.7, 0.8, 0.9, 1].map((n) => <option key={n} value={n}>{n ? pct(n) : "Sin mínimo"}</option>)}</select></label>
            {leagueSel(tab === "rank" ? rankLeagues : leagues)}{search}
            <label className="tt-check"><input type="checkbox" checked={cfg.full} onChange={(e) => set({ full: e.target.checked })} /> Solo muestra completa</label>
            <label className="tt-check"><input type="checkbox" checked={cfg.only} onChange={(e) => set({ only: e.target.checked })} /> <b>Solo alineados</b></label>
          </div>
          </details>
          <p className="muted small">{pat.shared ? <>Alineado: los dos cumplen <b>{pat.name}</b></> : <>Alineado: uno <b>{pat.name.toLowerCase()}</b> y el rival <b>{pat.rivalName.toLowerCase()}</b></>}, cada uno en el {pct(Math.max(cfg.min, 0.7))} o más de sus últimos {cfg.size} de la competición.</p>
          {!data && !err && <p className="muted" role="status">Calculando…</p>}
        </>
      )}

      {tab === "aligned" && data && dayRes && (
        <>
          <div className="tt-cov">{([[league ? games.filter((g) => inLeague(g.league.id)).length : games.length, "partidos"], [dayRes.withData, "con datos"], [dayRes.full, "muestra completa"], [dayRes.rows.length, "con la tendencia"], [dayRes.aligned, "alineados"]] as [number, string][]).map(([n, t]) => <div key={t}><b>{n}</b><span>{t}</span></div>)}</div>
          {dRows.length === 0 ? <div className="fav-summary muted">{cfg.only ? "Ningún partido alineado con estas opciones." : "Ningún partido con esta tendencia."}</div> : (
            <ol className="tr-list">{dRows.slice(0, limit).map((r, i) => {
              const { g, best } = r, isOpen = row === `d${g.m.id}`, name = [best.main === 0 ? pat.name : pat.rivalName, best.main === 0 ? pat.rivalName : pat.name], test = [best.main === 0 ? pat.test : pat.rivalTest, best.main === 0 ? pat.rivalTest : pat.test];
              return (
                <li key={g.m.id} className={`tr-card ${isOpen ? "open" : ""}`}>
                  <button className="tt-row" aria-expanded={isOpen} onClick={() => setRow(isOpen ? null : `d${g.m.id}`)}>
                    <span className="tr-rk">{i + 1}</span>
                    <span className="tt-body">
                      <span className="tr-lg"><Flag flag={g.league.flag} title={g.league.country} /> {g.league.name} · {g.m.kickoff.slice(11, 16)}</span>
                      {[0, 1].map((s) => <span key={s} className="tt-line"><span className="tt-tm"><Crest id={s ? g.m.awayId : g.m.homeId} name={s ? g.away : g.home} /> {s ? g.away : g.home}</span><span className={(s ? r.awayOk : r.homeOk) ? "ok" : ""}><small className="muted">{name[s]}</small> <FreqTxt f={s ? best.away : best.home} /></span></span>)}
                    </span>
                  </button>
                  <div className="tt-foot">{best.aligned ? <span className="tt-tag">✓ ALINEADO</span> : <span className="muted small">Solo {r.homeOk && r.awayOk ? "por separado, sin muestra completa" : r.homeOk ? "el local" : "la visita"}</span>}
                    <button className="link small" onClick={() => openMatch(g.m.id)}>Abrir análisis</button></div>
                  {isOpen && <div className="tr-games">{[g.hg, g.ag].map((x, s) => <div key={s}><div className="tr-gt">{s ? g.away : g.home} · {name[s]}</div><Sample games={x.slice(0, cfg.size)} test={test[s]} /></div>)}</div>}
                </li>);
            })}</ol>)}
          {more(dRows.length)}
        </>
      )}

      {tab === "rank" && data && (
        <>
          <p className="muted small">{plural(rRows.length, "equipo")} de las competiciones que ya tenés bajadas · datos anteriores a hoy.</p>
          {rRows.length === 0 ? <div className="fav-summary muted">Ningún equipo cumple estas opciones.</div> : (
            <ol className="tr-list">{rRows.slice(0, limit).map((r, i) => { const k = `${r.league.id}:${r.team}`; return <Fragment key={k}><RankCard r={r} n={i + 1} rival={pat.rivalName} name={pat.name} size={cfg.size} open={row === k} onToggle={() => setRow(row === k ? null : k)} tests={[pat.test, pat.rivalTest]} /></Fragment>; })}</ol>)}
          {more(rRows.length)}
        </>
      )}
    </>
  );
}

function RankCard({ r, n, name, rival, size, open, onToggle, tests }: { r: RankRow; n: number; name: string; rival: string; size: number; open: boolean; onToggle: () => void; tests: [ReturnType<typeof pattern>["test"], ReturnType<typeof pattern>["test"]] }) {
  return (
    <li className={`tr-card ${open ? "open" : ""}`}>
      <button className="tr-main" aria-expanded={open} onClick={onToggle}>
        <span className="tr-rk">{n}</span>
        <span className="tr-mid"><span className="tt-tm"><Crest id={r.team} name={r.name} size={22} /> {r.name}</span><span className="tr-lg"><Flag flag={r.league.flag} title={r.league.country} /> {r.league.name}{r.base !== null && <> · habitual {pct(r.base)}</>}</span></span>
        <span className={`tr-pct ${r.own.hits >= r.own.n * 0.75 ? "t5" : r.own.hits >= r.own.n * 0.65 ? "t4" : r.own.hits >= r.own.n * 0.5 ? "t3" : "t1"}`}>{pct(r.own.hits / r.own.n)}<small>{r.own.hits}/{r.own.n}</small></span>
      </button>
      <div className="tr-det">{r.next && r.rival ? <span>Próximo: <b>{dm(r.next.kickoff)} {r.nextHome ? "vs" : "en"} {r.rival}</b> · {rival.toLowerCase()} {r.rivalFreq && <FreqTxt f={r.rivalFreq} />}</span> : <span>Sin próximo partido en el calendario guardado</span>}{r.aligned && <span className="tt-tag">✓ ALINEADO</span>}</div>
      {open && <div className="tr-games"><div><div className="tr-gt">{r.name} · {name}</div><Sample games={r.games.slice(0, size)} test={tests[0]} /></div>{r.rival && <div><div className="tr-gt">{r.rival} · {rival}</div>{r.rivalGames.length ? <Sample games={r.rivalGames.slice(0, size)} test={tests[1]} /> : <div className="muted small">Sin partidos guardados.</div>}</div>}</div>}
    </li>
  );
}
