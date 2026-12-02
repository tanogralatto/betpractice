import { useEffect, useMemo, useState } from "react";
import { api, Catalog, Row } from "../api";
import type { FavList, FavSnap, FavoritesResponse } from "../engine/local";
import { access, cloud, listTelegramFavs, sendToTelegram, sharedFavs, TG_DEST_NAME, TgDest, TgFav } from "../data/cloud";
import { telegramOk } from "../components/SendDialog";
import { CardBody, critBand } from "../components/EscanerCard";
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
function BetBox({ snap, compact, list = "fav" }: { snap: FavSnap; compact?: boolean; list?: FavList }) {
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
      api.setBet(snap.id, Number.isFinite(s as number) ? s : null, Number.isFinite(o as number) && (o as number) > 1 ? o : null, list);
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

function History({ items, catalog, favList = "fav" }: { items: FavSnap[]; catalog: Catalog; favList?: FavList }) {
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
                      <td className="l wrap">{x.home} vs {x.away}<span className="muted small"> · {x.league}{x.profile ? ` · ${x.profile}` : ""}{x.crit?.avg != null ? ` · criterios ${Math.round(x.crit.avg)}%` : ""}</span></td>
                      <td className="small">{mName(x.market)}</td>
                      <td className="c">{x.real?.toFixed(2) ?? "—"}</td>
                      <td className="c">{x.book?.toFixed(2) ?? "—"}</td>
                      <td className="c">{x.result!.ft[0]}-{x.result!.ft[1]} <span className="muted">({x.result!.ht[0]}-{x.result!.ht[1]})</span></td>
                      <td className={`c ${hit ? "pos" : hit === false ? "neg" : "muted"}`}>{hit ? "✔" : hit === false ? "✘" : "?"}</td>
                      {hasTg && <td className="c"><TgCell f={x} /></td>}
                      <td><BetBox snap={x} compact list={favList} /></td>
                      <td className={`c ${g == null ? "muted" : g > 0 ? "pos" : g < 0 ? "neg" : ""}`}>{g == null ? "—" : money(g)}</td>
                      <td><button className="ghost" title="Borrar del historial" onClick={() => { if (confirm("¿Borrar este partido del historial?")) api.deleteFavorite(x.id, favList); }}>🗑</button></td>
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

/** ⭐ Favoritos (list="fav") o 💎 Favoritos VIP (list="vip"): misma pantalla, listas separadas. */
export default function FavoritesPage({ catalog, onCount, list = "fav" }: { catalog: Catalog; onCount: (n: number) => void; list?: FavList }) {
  const vip = list === "vip";
  // grupos de Telegram de esta lista: ⭐ Favoritos = "common"; VIP = los demás
  const mineDest = (d: TgDest) => (vip ? d !== "common" : d === "common");
  const [tab, setTab] = useState<"next" | "hist">("next");
  // perfil con el que se marcó cada favorito ("" = todos)
  const [prof, setProf] = useState<string>(() => { try { return localStorage.getItem("cr:mis-partidos-perfil") ?? ""; } catch { return ""; } });
  const pickProf = (v: string) => { setProf(v); try { localStorage.setItem("cr:mis-partidos-perfil", v); } catch { /* nada */ } };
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
    api.favorites(list).then((d) => { setData(d); setErr(""); onCount(d.rows.length + d.missing.length); }).catch((e) => setErr(e.message));
  }, [tick, onCount]);

  const mName = (k: string | null) => catalog.markets.find((m) => m.key === k)?.name ?? k ?? "";
  const refresh = () => setTick((x) => x + 1);
  // seguimiento de Telegram (la lista del Escáner), para elegir los grupos de cada partido
  const [tg, setTg] = useState<Map<string, TgFav> | null>(null);
  const [tgTick, setTgTick] = useState(0);
  useEffect(() => { listTelegramFavs().then((l) => setTg(l ? new Map(l.map((x) => [x.id, x])) : null)); }, [tgTick]);
  /** ⭐ Favoritos = grupo ⭐ Favoritos de Telegram: al sacar un partido de acá se saca también de ese grupo
   *  (si estaba en VIP, sigue en VIP). */
  const toggle = async (r: Row) => {
    const s = data?.saved[r.id];
    if (vip) api.setVip(r, false); else api.toggleFavorite(r, data?.markets[0]);
    const t = tg?.get(String(r.id));
    if (s && t?.dests.some(mineDest)) {
      await sendToTelegram({ id: s.id, kickoff: s.kickoff, home: s.home, away: s.away, league: s.league, country: s.country ?? "", profile: s.profile },
        t.dests.filter((d: TgDest) => !mineDest(d)));
      setTgTick((x) => x + 1);
    }
    refresh();
  };
  /** 🗑 de la tarjeta: borra el partido de Favoritos (y del grupo ⭐ Favoritos de Telegram si estaba). */
  const remove = async (s: FavSnap) => {
    if (!confirm(`¿Eliminar ${s.home} vs ${s.away} de ${vip ? "Favoritos VIP" : "Favoritos"}?`)) return;
    api.deleteFavorite(s.id, list);
    const t = tg?.get(String(s.id));
    if (t?.dests.some(mineDest)) {
      await sendToTelegram({ id: s.id, kickoff: s.kickoff, home: s.home, away: s.away, league: s.league, country: s.country ?? "", profile: s.profile },
        t.dests.filter((d: TgDest) => !mineDest(d)));
      setTgTick((x) => x + 1);
    }
    refresh();
  };
  const profiles = useMemo(() => (data ? [...new Set(Object.values(data.saved).map((x) => x.profile ?? "Sin perfil"))].sort() : []), [data]);
  const inProf = (x?: FavSnap) => !prof || (x?.profile ?? "Sin perfil") === prof;
  const rows = useMemo(() => (data ? data.rows.filter((r) => inProf(data.saved[r.id])) : []), [data, prof]); // eslint-disable-line react-hooks/exhaustive-deps
  const history = useMemo(() => (data ? data.history.filter((x) => inProf(x)) : []), [data, prof]); // eslint-disable-line react-hooks/exhaustive-deps
  const days = useMemo(() => [...new Set(rows.map((r) => r.kickoff.slice(0, 10)))], [rows]);

  const extra = (r: Row) => {
    const s = data?.saved[r.id];
    if (!s) return null;
    return (
      <div className="fav-extra">
        {s.added_by && <span className="fav-other">⭐ Lo agregó {s.added_by}</span>}
        {s.profile && <span className="tag">{s.profile}</span>}
        {s.crit && s.crit.avg != null && (
          <span className="muted small" title="Foto de los criterios del momento en que se guardó (no se recalcula)">
            Al guardar: criterios <b>{Math.round(s.crit.avg)}%</b>{s.crit.weak ? " (pocos datos)" : ""}{s.crit.pass ? " ✔" : ""}
            {" · "}{s.crit.exact ? "Escáner" : "solo liga"}{s.added_by ? ` · ${s.added_by}` : ""}, {fmtSaved(s.saved_at)}
          </span>
        )}
        <span className="muted">
          Guardado {fmtSaved(s.saved_at)}{s.market ? ` · ${mName(s.market)}` : ""}: Real <b>{s.real?.toFixed(2) ?? "—"}</b> · Casa <b>{s.book?.toFixed(2) ?? "—"}</b>
          {s.value != null && <> · <span className={s.value > 0 ? "pos" : "neg"}>{pct(s.value)}</span></>}
        </span>
        <BetBox snap={s} list={list} />
        {s.card && (
          // tarjeta del Escáner tal como se vio al marcar ⭐ (perfil con criterios): línea resumida que se despliega
          <details className="fav-card">
            <summary>
              <span>📋 Tarjeta del Escáner</span>
              <span className="muted small"> · {s.profile ?? ""} · guardada {fmtSaved(s.saved_at)}</span>
              <b className={`crit-avg ${s.card.criteria?.weak ? "h0" : critBand(s.card.criteria?.avg ?? null)}`}>
                {s.card.criteria?.avg == null ? "—" : `${Math.round(s.card.criteria.avg)}%`}</b>
            </summary>
            <CardBody card={s.card} marketName={mName(s.market)} />
          </details>
        )}
        {(() => {
          // estado en Telegram: en qué grupos está (se elige con la ⭐ de Pre partido)
          const t = tg?.get(String(s.id));
          if (t?.dests.length) return <span className="tg-ok small" title="Lo sigue el programa de alertas">📲 {t.dests.map((d) => TG_DEST_NAME[d]).join(" · ")}</span>;
          if (tg && cloud.user && telegramOk(s.market, r.status)) return <span className="muted small">📲 Sin alerta de Telegram (mandalo con la ⭐ de Pre partido)</span>;
          return null;
        })()}
        {s.tg_follow === "denied" && <span className="muted small" title="Tu cuenta no puede escribir en Favoritos de la otra app">Sin permiso para el seguimiento Telegram</span>}
        {s.tg_follow === "error" && <span className="tg-no" title="Volvé a marcar la estrella para reintentar">No se pudo enviar a Telegram</span>}
      </div>
    );
  };

  return (
    <div className="favorites">
      <div className="row-between">
        <h2>{vip ? "💎 Favoritos VIP" : "⭐ Favoritos"}</h2>
        <Tabs value={tab} onChange={setTab} items={[["next", `Próximos (${rows.length + (data?.missing.filter((m) => inProf(m)).length ?? 0)})`], ["hist", `Historial (${history.length})`]]} />
      </div>
      {profiles.length > 1 && (
        <div className="chips fav-profiles">
          <span className="muted small">Perfil:</span>
          <span className={`chip ${!prof ? "on" : ""}`} onClick={() => pickProf("")}>Todos</span>
          {profiles.map((p) => <span key={p} className={`chip ${prof === p ? "on" : ""}`} onClick={() => pickProf(p)}>{p}</span>)}
        </div>
      )}
      {err && <div className="error">{err}</div>}
      {tab === "next" && (
        <>
          {sharedFavs.disabled && access.state === "owner" && <FavsRules />}
          {!!data?.loading && <p className="muted">Bajando datos de API-Football…</p>}
          {data && !rows.length && !data.missing.filter((m) => inProf(m)).length && (
            <div className="empty">No tenés partidos guardados por jugarse. En <b>Pre partido</b> tocá la estrella ☆ de un partido para guardarlo acá.
              Cuando terminan pasan al <b>Historial</b>.</div>
          )}
          {days.map((d) => (
            <section key={d}>
              <h3 className="fav-day">{fmtDay(d)}</h3>
              <MatchList rows={rows.filter((r) => r.kickoff.startsWith(d))} markets={data!.markets} stats={data!.stats} streaks={data!.streaks}
                catalog={catalog} isFav={() => true} onFav={toggle} onDelete={(r) => { const s = data?.saved[r.id]; if (s) remove(s); }} onTeams={setTeamsRow} onSample={setSampleRow} extra={extra} empty="" />
            </section>
          ))}
          {!!data?.missing.filter((m) => inProf(m)).length && (
            <div className="muted small">Sin datos por ahora:{" "}
              {data.missing.filter((m) => inProf(m)).map((m) => (
                <span key={m.id} className="missing-fav">{m.home} vs {m.away} ({m.date})
                  <button className="ghost trash" title="Eliminar de Favoritos" onClick={() => remove(m)}>🗑</button></span>
              ))}
            </div>
          )}
        </>
      )}
      {tab === "hist" && data && <History items={history} catalog={catalog} favList={list} />}
      {teamsRow && <TeamMatchesModal row={teamsRow} markets={data?.markets ?? []} profileId={null} catalog={catalog} onClose={() => setTeamsRow(null)} />}
      {sampleRow && <SampleModal row={sampleRow} markets={data?.markets ?? []} profileId={null} catalog={catalog} onClose={() => setSampleRow(null)} />}
    </div>
  );
}


/** Aviso para el dueño: falta la regla de Firebase para compartir los favoritos. */
function FavsRules() {
  const [copied, setCopied] = useState(false);
  return (
    <div className="notice">
      Para que los favoritos se compartan entre ustedes (como en el Escáner), falta agregar <b>una regla en Firebase</b> (una sola vez).
      <div className="rules-box">
        <p className="small">
          Firebase (proyecto <b>appuestasclaude</b>) → <b>Firestore Database</b> → pestaña <b>Reglas</b>.
          Pegá este texto <b>justo debajo del bloque <code>match /cuotasreales_cache/{"{key}"}</code></b>, sin borrar nada,
          tocá <b>Publicar</b> y recargá betpractice.
        </p>
        <pre>{FAVS_RULES}</pre>
        <button onClick={async () => { try { await navigator.clipboard.writeText(FAVS_RULES); setCopied(true); } catch { setCopied(false); } }}>
          {copied ? "✔ Copiado" : "Copiar regla"}
        </button>
      </div>
    </div>
  );
}
