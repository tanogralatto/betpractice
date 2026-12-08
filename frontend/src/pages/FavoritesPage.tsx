import { useEffect, useMemo, useRef, useState } from "react";
import { api, Catalog, Row } from "../api";
import type { FavList, FavSnap, FavoritesResponse } from "../engine/local";
import { access, cloud, listTelegramFavs, sendToTelegram, sharedFavs, TG_DEST_NAME, TgDest, TgFav } from "../data/cloud";
import { telegramOk } from "../components/SendDialog";
import { CardBody, critBand } from "../components/EscanerCard";
import { FAVS_RULES } from "../components/SharedPanel";
import MatchList from "../components/MatchList";
import { SampleModal, TeamMatchesModal } from "../components/MatchModals";
import { Tabs } from "../components/common";
import FavHistory from "../components/FavHistory";

const fmtDay = (d: string) => {
  const t = new Date(`${d}T12:00:00`).toLocaleDateString("es-AR", { weekday: "long", day: "numeric", month: "long" });
  return t.charAt(0).toUpperCase() + t.slice(1);
};
const fmtSaved = (iso: string) =>
  new Date(iso).toLocaleString("es-AR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
const isTgMarket = (m: string | null | undefined) => (m ?? "ou_ht_over_0_5") === "ou_ht_over_0_5";
const pct = (v: number) => `${v > 0 ? "+" : ""}${v.toFixed(1)}%`;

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
  // chips de perfil: solo los de partidos por jugarse (los ya jugados se ven en el historial)
  const profiles = useMemo(() => (data ? [...new Set(Object.values(data.saved).filter((x) => !x.result).map((x) => x.profile ?? "Sin perfil"))].sort() : []), [data]);
  const inProf = (x?: FavSnap) => !prof || (x?.profile ?? "Sin perfil") === prof;
  const rows = useMemo(() => (data ? data.rows.filter((r) => inProf(data.saved[r.id])) : []), [data, prof]); // eslint-disable-line react-hooks/exhaustive-deps
  const history = useMemo(() => (data ? data.history.filter((x) => inProf(x)) : []), [data, prof]); // eslint-disable-line react-hooks/exhaustive-deps
  // ---- que todo favorito de Over 0.5 1T quede seguido por el programa de alertas ----
  const noTg = useMemo(() => (!data || !tg ? [] : data.rows.filter((r) => {
    const sv = data.saved[r.id];
    return sv && telegramOk(sv.market, r.status) && !tg.get(String(r.id))?.dests.some(mineDest);
  })), [data, tg]); // eslint-disable-line react-hooks/exhaustive-deps
  const tgWanted = data ? data.rows.filter((r) => isTgMarket(data.saved[r.id]?.market) && r.status === "NS").length : 0;
  const [fixing, setFixing] = useState(false);
  const [fixErr, setFixErr] = useState("");
  const tried = useRef(new Set<number>());
  /** Manda al grupo ⭐ Favoritos de Telegram los que faltan (sin tocar los grupos VIP que ya tengan). */
  const sendMissing = async (rs: Row[]) => {
    if (vip || !rs.length || !data) return;
    setFixing(true); setFixErr("");
    let bad = "";
    for (const r of rs) {
      const sv = data.saved[r.id];
      if (!sv) continue;
      const cur = tg?.get(String(r.id))?.dests ?? [];
      const res = await sendToTelegram({ id: sv.id, kickoff: sv.kickoff, home: sv.home, away: sv.away, league: sv.league, country: sv.country ?? "", profile: sv.profile },
        [...new Set<TgDest>([...cur, "common"])]);
      if (res === "denied") { bad = "Tu cuenta no puede mandar a Telegram: tiene que estar aprobada en el Escáner (Accesos)."; break; }
      if (res === "error") bad = "No se pudo mandar algún partido a Telegram. Probá de nuevo.";
    }
    setFixErr(bad); setFixing(false); setTgTick((x) => x + 1);
  };
  // arreglo automático: al abrir Favoritos, los que faltan se mandan solos (una vez por visita cada uno)
  useEffect(() => {
    const todo = noTg.filter((r) => !tried.current.has(r.id));
    if (vip || fixing || !todo.length) return;
    todo.forEach((r) => tried.current.add(r.id));
    void sendMissing(todo);
  }, [noTg]); // eslint-disable-line react-hooks/exhaustive-deps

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
          // estado en Telegram: ¿lo sigue el programa de alertas en el grupo de esta lista?
          const t = tg?.get(String(s.id));
          if (t?.dests.some(mineDest)) return <span className="tg-ok small" title="Lo sigue el programa de alertas">✅ En Telegram: {t.dests.map((d) => TG_DEST_NAME[d]).join(" · ")}</span>;
          if (!isTgMarket(s.market)) return <span className="muted small">📲 Sin alerta: las alertas son solo para Over 0.5 1T</span>;
          if (!cloud.user) return <span className="tg-no small">⚠ Sin alerta: no entraste con Google</span>;
          if (!tg) return null;
          if (r.status !== "NS") return <span className="tg-no small">⚠ No quedó en Telegram (ya empezó)</span>;
          return (
            <span className="tg-no small">⚠ No está en Telegram
              {!vip && <> <button className="link" disabled={fixing} onClick={() => sendMissing([r])}>Mandar a Telegram</button></>}
            </span>
          );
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
      {tab === "next" && profiles.length > 1 && (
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
          {data && tgWanted > 0 && (
            !cloud.user ? (
              <div className="error" role="alert">⚠ <b>No entraste con Google</b>: tus favoritos no pueden tener alerta de Telegram. Entrá desde ⚙ Ajustes.</div>
            ) : !tg ? (
              <div className="notice">Revisando que tus favoritos estén en Telegram…</div>
            ) : fixing ? (
              <div className="notice">Mandando a Telegram los favoritos que faltaban…</div>
            ) : noTg.length ? (
              <div className="error" role="alert">
                ⚠ <b>{noTg.length} {noTg.length === 1 ? "favorito no tiene" : "favoritos no tienen"} alerta de Telegram.</b>{" "}
                {vip ? "Volvé a marcarlos con la ⭐ de Pre partido eligiendo el grupo VIP."
                  : <button className="link" onClick={() => sendMissing(noTg)}>Mandar todos a Telegram</button>}
                {fixErr && <><br />{fixErr}</>}
              </div>
            ) : (
              <p className="tg-ok small">✅ Todos tus favoritos por jugarse de Over 0.5 1T están en Telegram.</p>
            )
          )}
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
      {tab === "hist" && data && (
        <FavHistory items={data.history} upcoming={Object.values(data.saved).filter((x) => !x.result)} list={list} strategy={prof} onStrategy={pickProf} />
      )}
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
