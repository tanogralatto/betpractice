import { useEffect, useMemo, useState } from "react";
import { cloud, listTelegramFavs, setTelegramDests, TG_DEST_NAME, TgDest, TgFav } from "../data/cloud";
import { Tabs } from "../components/common";
import { VIP_OFFER } from "../components/SendDialog";

const when = (iso: string) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return { day: "", time: "", t: 0 };
  return {
    day: d.toLocaleDateString("es-AR", { timeZone: "America/Argentina/Buenos_Aires", weekday: "short", day: "2-digit", month: "2-digit" }),
    time: d.toLocaleTimeString("es-AR", { timeZone: "America/Argentina/Buenos_Aires", hour: "2-digit", minute: "2-digit", hour12: false }),
    t: d.getTime(),
  };
};
const isVip = (d: TgDest): boolean => d !== "common";

/** Pestaña «💎 Favoritos VIP»: los partidos mandados desde betpractice a grupos VIP de Telegram (VIP AEG…).
 *  Se agregan desde la ⭐ de Pre partido («Enviar a…»). Acá se ven y se pueden sacar. */
export default function VipPage() {
  const [list, setList] = useState<TgFav[] | null | undefined>(undefined);
  const [tick, setTick] = useState(0);
  const [period, setPeriod] = useState<"next" | "past">("next");
  const [err, setErr] = useState("");
  useEffect(() => { listTelegramFavs().then(setList).catch(() => setList(null)); }, [tick]);

  const rows = useMemo(() => {
    if (!list) return [];
    const now = Date.now(), cut = now - 2.5 * 3600_000; // un partido empezado sigue en Próximos hasta que termina
    return list
      .filter((x) => x.origen === "betpractice" && x.dests.some(isVip))
      .filter((x) => { const t = when(x.kickoff).t; return period === "next" ? t >= cut : t < cut && t > now - 14 * 864e5; })
      .sort((a, b) => (period === "next" ? 1 : -1) * (when(a.kickoff).t - when(b.kickoff).t));
  }, [list, period]);

  const setVip = async (f: TgFav, vip: TgDest[]) => {
    setErr("");
    // se conserva ⭐ Favoritos si lo tenía; solo cambian los grupos VIP
    const r = await setTelegramDests(f.id, [...f.dests.filter((d) => !isVip(d)), ...vip]);
    if (r === "denied") setErr("Tu cuenta no puede cambiar el seguimiento de Telegram: tiene que estar aprobada en el Escáner (Accesos).");
    else if (r === "error") setErr("No se pudo guardar. Probá de nuevo.");
    setTick((x) => x + 1);
  };

  const head = <h2>💎 Favoritos VIP</h2>;
  if (!cloud.user) return <div className="favorites">{head}<div className="notice">Entrá con Google (⚙ Ajustes) para ver los Favoritos VIP.</div></div>;
  if (list === null) return <div className="favorites">{head}<div className="notice">Tu cuenta no puede leer el seguimiento de Telegram: tiene que estar <b>aprobada en el Escáner</b> (pestaña Accesos del dueño).</div></div>;

  return (
    <div className="favorites">
      <div className="row-between">
        {head}
        <div className="row">
          <Tabs value={period} onChange={setPeriod} items={[["next", "Próximos"], ["past", "Últimos 14 días"]]} />
          <button className="ghost" onClick={() => setTick((x) => x + 1)}>↻</button>
        </div>
      </div>
      <p className="muted small">
        Partidos mandados desde betpractice a un grupo VIP de Telegram. Para agregar uno, tocá ⭐ en un <b>Over 0.5 1T</b> de Pre partido y tildá <b>💎 VIP AEG</b>.
        Tocá el grupo para sacarlo de ahí.
      </p>
      {err && <div className="error">{err}</div>}
      {list === undefined && <p className="muted">Cargando…</p>}
      {list && !rows.length && <div className="empty">{period === "next" ? "No hay partidos VIP por jugarse." : "No hubo partidos VIP en los últimos 14 días."}</div>}
      {rows.length > 0 && (
        <div className="table-scroll">
          <table className="grid compact">
            <thead><tr><th>Fecha</th><th className="l">Partido</th><th className="l">Grupo VIP</th><th className="l">Perfil</th><th className="l">También en</th></tr></thead>
            <tbody>
              {rows.map((f) => {
                const w = when(f.kickoff), mine = f.dests.filter(isVip);
                const shown = [...VIP_OFFER, ...mine.filter((d) => !VIP_OFFER.includes(d))];
                return (
                  <tr key={f.id}>
                    <td>{w.day} <b>{w.time}</b></td>
                    <td className="l wrap">{f.home} vs {f.away}<span className="muted small"> · {f.league}</span></td>
                    <td className="l">
                      <span className="tg-chips">
                        {shown.map((d) => (
                          <button key={d} className={`chip ${mine.includes(d) ? "on" : ""}`}
                            title={mine.includes(d) ? "Tocá para sacarlo de este grupo" : "Tocá para mandarlo también a este grupo"}
                            onClick={() => {
                              const next = mine.includes(d) ? mine.filter((x) => x !== d) : [...mine, d];
                              if (!next.length && !confirm(`¿Sacar ${f.home} vs ${f.away} de Favoritos VIP?`)) return;
                              setVip(f, next);
                            }}>{TG_DEST_NAME[d]}</button>
                        ))}
                      </span>
                    </td>
                    <td className="l small">{f.perfil ? <b>{f.perfil}</b> : <span className="muted">—</span>}</td>
                    <td className="l small muted">{f.dests.includes("common") ? "⭐ Favoritos" : "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
