import { useEffect, useMemo, useState } from "react";
import { api, Catalog, Row } from "../api";
import type { FavSnap, FavoritesResponse, SharedGroup } from "../engine/local";
import { access, sharedFavs } from "../data/cloud";
import { FAVS_RULES } from "../components/SharedPanel";
import MatchList from "../components/MatchList";
import { SampleModal, TeamMatchesModal } from "../components/MatchModals";
import { Tabs } from "../components/common";

const fmtDay = (d: string) => {
  const t = new Date(`${d}T12:00:00`).toLocaleDateString("es-AR", { weekday: "long", day: "numeric", month: "long" });
  return t.charAt(0).toUpperCase() + t.slice(1);
};
const fmtSaved = (iso: string) =>
  new Date(iso).toLocaleString("es-AR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
const fmtShort = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString("es-AR", { day: "2-digit", month: "2-digit", year: "2-digit" });
const money = (v: number) => (v < 0 ? "−" : "") + "$" + Math.abs(v).toLocaleString("es-AR", { maximumFractionDigits: 0 });
const pct = (v: number) => `${v > 0 ? "+" : ""}${v.toFixed(1)}%`;

type Mode = "all" | "valid";
/** Resultado y cuota según la vista: pre partido (lo guardado) o validado por Telegram (la alerta). */
function effective(f: FavSnap, mode: Mode): { hit: boolean | null; odds: number | null } {
  if (mode === "valid") {
    const r = f.tg?.result;
    return { hit: r === "won" ? true : r === "lost" ? false : null, odds: f.tg?.odd ?? 1.5 };
  }
  return { hit: f.result?.hit ?? null, odds: f.odds_taken ?? null };
}
/** Ganancia de un partido apostado: monto × (cuota − 1) si se cumplió, −monto si no (0 si fue devolución). */
export function profit(f: FavSnap, mode: Mode = "all"): number | null {
  if (!f.stake || !f.result) return null;
  if (mode === "valid" && f.tg?.result === "push") return 0;
  const { hit, odds } = effective(f, mode);
  if (hit === null) return null;
  return hit ? f.stake * ((odds ?? 1) - 1) : -f.stake;
}

/** Celda con la validación de Telegram. */
/** ¿El programa de alertas seguía este partido? (estaba en ⭐ Favoritos de la otra app) */
const followed = (f: FavSnap) => f.tg_follow === "created" || f.tg_follow === "exists";
function TgCell({ f }: { f: FavSnap }) {
  if (!f.tg) return <span className="muted" title="Sin datos de alertas (no aplica a este mercado, o tu cuenta no puede leer las alertas)">—</span>;
  if (!f.tg.found && !followed(f))
    return <span className="muted" title="El programa de alertas no seguía este partido (no estaba en ⭐ Favoritos de la otra app), así que no se sabe si la cuota llegó a 1,50">Sin seguimiento</span>;
  if (!f.tg.found) return <span className="tg-no" title="El programa lo seguía y no hubo alerta: la cuota en vivo no llegó al mínimo">No válido</span>;
  return (
    <span className="tg-ok" title={`Alerta de Telegram${f.tg.minute != null ? ` en el minuto ${f.tg.minute}` : ""}${f.tg.estimated ? " (estimada)" : ""}${f.tg.doubtful ? " · dudosa" : ""}`}>
      ✅ {f.tg.odd?.toFixed(2) ?? "1.50"}{f.tg.minute != null ? ` · ${f.tg.minute}'` : ""}{f.tg.doubtful ? " ⚠" : ""}
    </span>
  );
}

/** Monto y cuota de la apuesta (se guarda al salir del campo). */
function BetBox({ snap, compact }: { snap: FavSnap; compact?: boolean }) {
  const [stake, setStake] = useState(snap.stake != null ? String(snap.stake) : "");
  const [odds, setOdds] = useState(snap.odds_taken != null ? String(snap.odds_taken) : "");
  useEffect(() => {
    setStake(snap.stake != null ? String(snap.stake) : "");
    setOdds(snap.odds_taken != null ? String(snap.odds_taken) : "");
  }, [snap.stake, snap.odds_taken]);
  const save = () => {
    const s = stake.trim() === "" ? null : Math.max(0, Number(stake.replace(",", ".")));
    const o = odds.trim() === "" ? null : Number(odds.replace(",", "."));
    if ((s ?? null) !== (snap.stake ?? null) || (o ?? null) !== (snap.odds_taken ?? null))
      api.setBet(snap.id, Number.isFinite(s as number) ? s : null, Number.isFinite(o as number) && (o as number) > 1 ? o : null);
  };
  return (
    <span className={`bet-box ${compact ? "compact" : ""}`}>
      {!compact && <span className="muted">Aposté</span>}
      <span className="bet-in">$<input inputMode="decimal" placeholder="monto" value={stake} onChange={(e) => setStake(e.target.value)} onBlur={save} /></span>
      <span className="muted">a</span>
      <input className="bet-odds" inputMode="decimal" placeholder="cuota" value={odds} onChange={(e) => setOdds(e.target.value)} onBlur={save} />
    </span>
  );
}

type Period = "7" | "30" | "all";

function History({ items, catalog }: { items: FavSnap[]; catalog: Catalog }) {
  const [period, setPeriod] = useState<Period>("30");
  const hasTg = api.telegramAvailable() || items.some((x) => x.tg);
  const [mode, setMode] = useState<Mode>("all");
  const [onlyBets, setOnlyBets] = useState(false);
  const mName = (k: string | null) => catalog.markets.find((m) => m.key === k)?.name ?? k ?? "";
  const since = period === "all" ? "" : new Date(Date.now() - Number(period) * 864e5).toLocaleDateString("en-CA");
  const inPeriod = items.filter((x) => (!since || x.date >= since) && (!onlyBets || (x.stake ?? 0) > 0));
  const list = mode === "valid" ? inPeriod.filter((x) => x.tg?.found) : inPeriod;
  const invalid = inPeriod.filter((x) => x.tg && !x.tg.found && followed(x)).length;
  const unfollowed = inPeriod.filter((x) => x.tg && !x.tg.found && !followed(x)).length;

  const summarize = (xs: FavSnap[]) => {
    const known = xs.filter((x) => effective(x, mode).hit !== null);
    const won = known.filter((x) => effective(x, mode).hit).length;
    const bets = xs.filter((x) => (x.stake ?? 0) > 0 && profit(x, mode) !== null);
    const staked = bets.reduce((a, x) => a + (x.stake ?? 0), 0);
    const gain = bets.reduce((a, x) => a + (profit(x, mode) ?? 0), 0);
    return { n: xs.length, known: known.length, won, rate: known.length ? (100 * won) / known.length : null, bets: bets.length, staked, gain, roi: staked ? (100 * gain) / staked : null };
  };
  const total = summarize(list);
  const groupBy = (key: (x: FavSnap) => string) => {
    const m = new Map<string, FavSnap[]>();
    for (const x of list) { const k = key(x); m.set(k, [...(m.get(k) ?? []), x]); }
    return [...m.entries()].map(([k, xs]) => ({ k, ...summarize(xs) })).sort((a, b) => b.n - a.n);
  };
  const range = (x: FavSnap) => {
    const r = x.real;
    if (r == null) return "sin dato";
    return r < 1.3 ? "menos de 1.30" : r < 1.5 ? "1.30 a 1.49" : r < 1.8 ? "1.50 a 1.79" : "1.80 o más";
  };
  const month = (x: FavSnap) => {
    const t = new Date(`${x.date}T12:00:00`).toLocaleDateString("es-AR", { month: "long", year: "numeric" });
    return t.charAt(0).toUpperCase() + t.slice(1);
  };

  const Breakdown = ({ title, rows }: { title: string; rows: ReturnType<typeof groupBy> }) => (
    <div className="hist-box">
      <h4>{title}</h4>
      <table className="grid compact">
        <thead><tr><th className="l"></th><th>Partidos</th><th>Aciertos</th><th>Apostado</th><th>Ganancia</th><th>ROI</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.k}>
              <td className="l wrap">{r.k}</td><td className="c">{r.n}</td>
              <td className="c">{r.rate == null ? "—" : `${r.won}/${r.known} (${Math.round(r.rate)}%)`}</td>
              <td className="c">{r.bets ? money(r.staked) : "—"}</td>
              <td className={`c ${r.gain > 0 ? "pos" : r.gain < 0 ? "neg" : ""}`}>{r.bets ? money(r.gain) : "—"}</td>
              <td className={`c ${(r.roi ?? 0) > 0 ? "pos" : (r.roi ?? 0) < 0 ? "neg" : ""}`}>{r.roi == null ? "—" : pct(r.roi)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

  return (
    <div>
      <div className="row">
        <Tabs value={period} onChange={setPeriod} items={[["7", "Últimos 7 días"], ["30", "Últimos 30 días"], ["all", "Todo"]]} />
        <label className="switch"><input type="checkbox" checked={onlyBets} onChange={(e) => setOnlyBets(e.target.checked)} /> Solo los que aposté</label>
      </div>
      {hasTg && (
        <div className="row">
          <Tabs value={mode} onChange={setMode} items={[["all", "Todos (cuota pre partido)"], ["valid", "Solo válidos (Telegram)"]]} />
          {mode === "valid" && (
            <span className="muted small">
              Cuentan solo los Over 0,5 1T con alerta de Telegram (la cuota en vivo llegó al mínimo), con la cuota y el resultado de la alerta.
              {invalid > 0 && <> No válidos en el período: <b>{invalid}</b>.</>}
              {unfollowed > 0 && <> Sin seguimiento (no estaban en ⭐ Favoritos de la otra app): <b>{unfollowed}</b>.</>}
            </span>
          )}
        </div>
      )}
      <div className="kpis">
        <div><span>Partidos</span><b>{total.n}</b></div>
        <div><span>Aciertos</span><b>{total.rate == null ? "—" : `${Math.round(total.rate)}%`}</b><small>{total.won} de {total.known}</small></div>
        <div><span>Apostado</span><b>{money(total.staked)}</b><small>{total.bets} apuestas</small></div>
        <div><span>Ganancia</span><b className={total.gain > 0 ? "pos" : total.gain < 0 ? "neg" : ""}>{money(total.gain)}</b></div>
        <div><span>ROI</span><b className={(total.roi ?? 0) > 0 ? "pos" : (total.roi ?? 0) < 0 ? "neg" : ""}>{total.roi == null ? "—" : pct(total.roi)}</b></div>
      </div>
      {!list.length && <div className="empty">{mode === "valid" ? "No hay partidos validados por Telegram en este período." : "No hay partidos terminados en este período."}</div>}
      {list.length > 0 && (
        <>
          <div className="table-scroll">
            <table className="grid compact hist-table">
              <thead><tr><th>Fecha</th><th className="l">Partido</th><th>Mercado</th><th>Real</th><th>Casa</th><th>Resultado</th><th></th>{hasTg && <th>Telegram</th>}<th>Apuesta</th><th>Ganancia</th><th></th></tr></thead>
              <tbody>
                {list.map((x) => {
                  const g = profit(x, mode);
                  const hit = effective(x, mode).hit;
                  return (
                    <tr key={x.id}>
                      <td>{fmtShort(x.date)}</td>
                      <td className="l wrap">{x.home} vs {x.away}<span className="muted small"> · {x.league}</span></td>
                      <td className="small">{mName(x.market)}</td>
                      <td className="c">{x.real?.toFixed(2) ?? "—"}</td>
                      <td className="c">{x.book?.toFixed(2) ?? "—"}</td>
                      <td className="c">{x.result!.ft[0]}-{x.result!.ft[1]} <span className="muted">({x.result!.ht[0]}-{x.result!.ht[1]})</span></td>
                      <td className={`c ${hit ? "pos" : hit === false ? "neg" : "muted"}`}>{hit ? "✔" : hit === false ? "✘" : "?"}</td>
                      {hasTg && <td className="c"><TgCell f={x} /></td>}
                      <td><BetBox snap={x} compact /></td>
                      <td className={`c ${g == null ? "muted" : g > 0 ? "pos" : g < 0 ? "neg" : ""}`}>{g == null ? "—" : money(g)}</td>
                      <td><button className="ghost" title="Borrar del historial" onClick={() => { if (confirm("¿Borrar este partido del historial?")) api.deleteFavorite(x.id); }}>🗑</button></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="hist-grid">
            <Breakdown title="Por rango de cuota real" rows={groupBy(range)} />
            <Breakdown title="Por liga" rows={groupBy((x) => x.league)} />
            <Breakdown title="Por mes" rows={groupBy(month)} />
          </div>
        </>
      )}
    </div>
  );
}

export default function FavoritesPage({ catalog, onCount }: { catalog: Catalog; onCount: (n: number) => void }) {
  const [tab, setTab] = useState<"next" | "hist" | "shared">("next");
  const [data, setData] = useState<FavoritesResponse | null>(null);
  const [err, setErr] = useState("");
  const [tick, setTick] = useState(0);
  const [teamsRow, setTeamsRow] = useState<Row | null>(null);
  const [sampleRow, setSampleRow] = useState<Row | null>(null);

  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined;
    const off = api.onChange(() => { clearTimeout(t); t = setTimeout(() => setTick((x) => x + 1), 500); });
    const onStore = () => setTick((x) => x + 1);
    window.addEventListener("cr:favs", onStore);
    return () => { off(); clearTimeout(t); window.removeEventListener("cr:favs", onStore); };
  }, []);
  useEffect(() => {
    api.favorites().then((d) => { setData(d); setErr(""); onCount(d.rows.length + d.missing.length); }).catch((e) => setErr(e.message));
  }, [tick, onCount]);

  const mName = (k: string | null) => catalog.markets.find((m) => m.key === k)?.name ?? k ?? "";
  const refresh = () => setTick((x) => x + 1);
  const toggle = (r: Row) => { api.toggleFavorite(r, data?.markets[0]); refresh(); };
  const days = useMemo(() => (data ? [...new Set(data.rows.map((r) => r.kickoff.slice(0, 10)))] : []), [data]);

  const extra = (r: Row) => {
    const s = data?.saved[r.id];
    if (!s) return null;
    return (
      <div className="fav-extra">
        <span className="muted">
          Guardado {fmtSaved(s.saved_at)}{s.market ? ` · ${mName(s.market)}` : ""}: Real <b>{s.real?.toFixed(2) ?? "—"}</b> · Casa <b>{s.book?.toFixed(2) ?? "—"}</b>
          {s.value != null && <> · <span className={s.value > 0 ? "pos" : "neg"}>{pct(s.value)}</span></>}
        </span>
        <BetBox snap={s} />
        {s.tg_follow === "created" && <span className="tg-ok small" title="Agregado a ⭐ Favoritos de la otra app: el programa de alertas lo sigue">📲 En seguimiento Telegram</span>}
        {s.tg_follow === "exists" && <span className="tg-ok small" title="Ya estaba en ⭐ Favoritos de la otra app">📲 Ya estaba en seguimiento</span>}
        {s.tg_follow === "denied" && <span className="muted small" title="Tu cuenta no puede escribir en Favoritos de la otra app">Sin permiso para el seguimiento Telegram</span>}
        {s.tg_follow === "error" && <span className="tg-no" title="Volvé a marcar la estrella para reintentar">No se pudo enviar a Telegram</span>}
      </div>
    );
  };

  return (
    <div className="favorites">
      <div className="row-between">
        <h2>★ Mis partidos</h2>
        <Tabs value={tab} onChange={setTab} items={[["next", `Próximos (${data ? data.rows.length + data.missing.length : 0})`], ["hist", `Historial (${data?.history.length ?? 0})`], ["shared", "👥 Compartidos"]]} />
      </div>
      {err && <div className="error">{err}</div>}
      {tab === "next" && (
        <>
          {!!data?.loading && <p className="muted">Bajando datos de API-Football…</p>}
          {data && !data.rows.length && !data.missing.length && (
            <div className="empty">No tenés partidos guardados por jugarse. En <b>Pre partido</b> tocá la estrella ☆ de un partido para guardarlo acá.
              Cuando terminan pasan al <b>Historial</b>.</div>
          )}
          {days.map((d) => (
            <section key={d}>
              <h3 className="fav-day">{fmtDay(d)}</h3>
              <MatchList rows={data!.rows.filter((r) => r.kickoff.startsWith(d))} markets={data!.markets} stats={data!.stats} streaks={data!.streaks}
                catalog={catalog} isFav={() => true} onFav={toggle} onTeams={setTeamsRow} onSample={setSampleRow} extra={extra} empty="" />
            </section>
          ))}
          {!!data?.missing.length && (
            <div className="muted small">Sin datos por ahora: {data.missing.map((m) => `${m.home} vs ${m.away} (${m.date})`).join(" · ")}</div>
          )}
        </>
      )}
      {tab === "hist" && data && <History items={data.history} catalog={catalog} />}
      {tab === "shared" && <Shared catalog={catalog} onAdded={refresh} />}
      {teamsRow && <TeamMatchesModal row={teamsRow} markets={data?.markets ?? []} profileId={null} catalog={catalog} onClose={() => setTeamsRow(null)} />}
      {sampleRow && <SampleModal row={sampleRow} markets={data?.markets ?? []} profileId={null} catalog={catalog} onClose={() => setSampleRow(null)} />}
    </div>
  );
}

/** «👥 Compartidos»: los favoritos de todas las personas habilitadas (sin montos apostados). */
function Shared({ catalog, onAdded }: { catalog: Catalog; onAdded: () => void }) {
  const [list, setList] = useState<SharedGroup[] | null | undefined>(undefined);
  const [tick, setTick] = useState(0);
  const [copied, setCopied] = useState(false);
  useEffect(() => { api.sharedFavorites().then(setList).catch(() => setList(null)); }, [tick]);
  const mName = (k: string | null) => catalog.markets.find((m) => m.key === k)?.name ?? k ?? "";
  if (list === undefined) return <p className="muted">Cargando…</p>;
  if (list === null) {
    const isOwner = access.state === "owner";
    return (
      <div className="notice">
        {sharedFavs.disabled
          ? <>Para ver los favoritos de los dos {isOwner ? "falta agregar una regla en Firebase (abajo)." : "el dueño tiene que agregar una regla en Firebase."}</>
          : <>Entrá con Google (⚙ Ajustes) para ver los favoritos compartidos.</>}
        {isOwner && sharedFavs.disabled && (
          <div className="rules-box">
            <p className="small">
              <b>Una sola vez:</b> Firebase (proyecto <b>appuestasclaude</b>) → <b>Firestore Database</b> → pestaña <b>Reglas</b>.
              Pegá este texto <b>justo debajo del bloque <code>match /cuotasreales_cache/{"{key}"}</code></b> (el que agregaste para los datos
              compartidos), sin borrar nada, y tocá <b>Publicar</b>. Después recargá betpractice.
            </p>
            <pre>{FAVS_RULES}</pre>
            <button onClick={async () => { try { await navigator.clipboard.writeText(FAVS_RULES); setCopied(true); } catch { setCopied(false); } }}>
              {copied ? "✔ Copiado" : "Copiar regla"}
            </button>
          </div>
        )}
      </div>
    );
  }
  const now = new Date().toISOString().slice(0, 10);
  const next = list.filter((g) => !g.fav.result && g.fav.date >= now).sort((a, b) => a.fav.kickoff.localeCompare(b.fav.kickoff));
  const done = list.filter((g) => !next.includes(g)).sort((a, b) => b.fav.kickoff.localeCompare(a.fav.kickoff)).slice(0, 100);
  const table = (rows: SharedGroup[], finished: boolean) => (
    <div className="table-scroll">
      <table className="grid compact hist-table">
        <thead><tr><th>Fecha</th><th className="l">Partido</th><th>Mercado</th><th>Real</th><th>Casa</th>{finished && <th>Resultado</th>}<th className="l">Lo marcó</th><th></th></tr></thead>
        <tbody>
          {rows.map((g) => {
            const x = g.fav;
            return (
              <tr key={g.id}>
                <td>{fmtShort(x.date)} <span className="muted small">{x.kickoff.slice(11, 16)}</span></td>
                <td className="l wrap">{x.home} vs {x.away}<span className="muted small"> · {x.league}</span></td>
                <td className="small">{mName(x.market)}</td>
                <td className="c">{x.real?.toFixed(2) ?? "—"}</td>
                <td className="c">{x.book?.toFixed(2) ?? "—"}</td>
                {finished && (
                  <td className="c">{x.result ? <>{x.result.ft[0]}-{x.result.ft[1]} <span className="muted">({x.result.ht[0]}-{x.result.ht[1]})</span> {x.result.hit === true ? "✅" : x.result.hit === false ? "❌" : ""}</> : "—"}</td>
                )}
                <td className="l small">⭐ {g.who.join(", ")}</td>
                <td>
                  {g.inMine ? <span className="muted small">En mis partidos</span>
                    : <button className="small" onClick={() => { api.addFromShared(x); setTick((t) => t + 1); onAdded(); }}>＋ A mis partidos</button>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
  return (
    <div>
      <p className="muted small">Los partidos que marcó cualquiera de ustedes con ⭐ (sin lo que apostó cada uno). Con «＋ A mis partidos» lo pasás a tu lista.</p>
      <h3 className="fav-day">Próximos ({next.length})</h3>
      {next.length ? table(next, false) : <div className="empty">No hay partidos compartidos por jugarse.</div>}
      <h3 className="fav-day">Terminados ({done.length})</h3>
      {done.length ? table(done, true) : <div className="empty">Todavía no hay partidos compartidos terminados.</div>}
    </div>
  );
}
