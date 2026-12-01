import { useEffect, useMemo, useState } from "react";
import { cloud, listTelegramFavs, setTelegramDests, TG_DEST_NAME, TgDest, TgFav } from "../data/cloud";
import { Tabs } from "../components/common";

/** Grupos que se pueden elegir (el "VIP sin estrategia" solo se muestra si ya estaba). */
export const TG_PICK: TgDest[] = ["common", "aeg"]; // dataGol ya no se ofrece (se ve solo si un partido lo tiene)

const when = (iso: string) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return { day: "", time: "", t: 0 };
  return {
    day: d.toLocaleDateString("es-AR", { timeZone: "America/Argentina/Buenos_Aires", weekday: "short", day: "2-digit", month: "2-digit" }),
    time: d.toLocaleTimeString("es-AR", { timeZone: "America/Argentina/Buenos_Aires", hour: "2-digit", minute: "2-digit", hour12: false }),
    t: d.getTime(),
  };
};

/** Botones de grupo de un partido que sigue el programa de alertas. */
export function TgChips({ fav, onChange }: { fav: TgFav; onChange: (dests: TgDest[]) => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const toggle = async (k: TgDest) => {
    const next = fav.dests.includes(k) ? fav.dests.filter((x) => x !== k) : [...fav.dests, k];
    if (!next.length && !confirm("Sin ningún grupo se quita del seguimiento de Telegram (también del Escáner). ¿Seguir?")) return;
    setBusy(true);
    try { await onChange(next); } finally { setBusy(false); }
  };
  const shown = [...TG_PICK, ...fav.dests.filter((d) => !TG_PICK.includes(d))];
  return (
    <span className="tg-chips">
      {shown.map((k) => (
        <button key={k} disabled={busy} className={`chip ${fav.dests.includes(k) ? "on" : ""}`} onClick={() => toggle(k)}
          title={fav.dests.includes(k) ? "Tocá para sacarlo de este grupo" : "Tocá para mandarlo también a este grupo"}>
          {TG_DEST_NAME[k]}
        </button>
      ))}
    </span>
  );
}

/** Pestaña «📲 Telegram»: lo que sigue el programa de alertas (los ⭐ Favoritos y 💎 VIP del Escáner). */
export default function TelegramPage() {
  const [list, setList] = useState<TgFav[] | null | undefined>(undefined);
  const [tick, setTick] = useState(0);
  const [group, setGroup] = useState<"fav" | "vip">("fav");
  const [period, setPeriod] = useState<"next" | "past">("next");
  const [err, setErr] = useState("");
  useEffect(() => { listTelegramFavs().then(setList).catch(() => setList(null)); }, [tick]);

  const rows = useMemo(() => {
    if (!list) return [];
    const now = Date.now(), cut = now - 2.5 * 3600_000; // un partido «empezado» sigue en Próximos hasta que termina
    return list
      .filter((x) => (group === "fav" ? x.dests.includes("common") : x.dests.some((d) => d !== "common")))
      .filter((x) => { const t = when(x.kickoff).t; return period === "next" ? t >= cut : t < cut && t > now - 14 * 864e5; })
      .sort((a, b) => (period === "next" ? 1 : -1) * (when(a.kickoff).t - when(b.kickoff).t));
  }, [list, group, period]);

  const change = async (f: TgFav, dests: TgDest[]) => {
    setErr("");
    const r = await setTelegramDests(f.id, dests);
    if (r === "denied") setErr("Tu cuenta no puede cambiar el seguimiento de Telegram: tiene que estar aprobada en el Escáner (Accesos).");
    else if (r === "error") setErr("No se pudo guardar. Probá de nuevo.");
    setTick((x) => x + 1);
  };

  if (!cloud.user) return <div className="favorites"><h2>📲 Telegram</h2><div className="notice">Entrá con Google (⚙ Ajustes) para ver y manejar el seguimiento de Telegram.</div></div>;
  if (list === null) return <div className="favorites"><h2>📲 Telegram</h2><div className="notice">Tu cuenta no puede leer el seguimiento de Telegram: tiene que estar <b>aprobada en el Escáner</b> (pestaña Accesos del dueño).</div></div>;

  return (
    <div className="favorites">
      <div className="row-between">
        <h2>📲 Telegram</h2>
        <div className="row">
          <Tabs value={period} onChange={setPeriod} items={[["next", "Próximos"], ["past", "Últimos 14 días"]]} />
          <button className="ghost" onClick={() => setTick((x) => x + 1)}>↻</button>
        </div>
      </div>
      <p className="muted small">
        Los partidos que sigue el programa de alertas: es la misma lista de <b>⭐ Favoritos</b> y <b>💎 Favoritos VIP</b> del Escáner (lo que cambies acá se ve allá).
        Tocá un grupo para mandarlo o sacarlo de ese grupo. Para agregar partidos, tocá ⭐ en un <b>Over 0.5 1T</b> de Pre partido y elegí a dónde mandarlo.
      </p>
      <Tabs value={group} onChange={setGroup} items={[
        ["fav", `⭐ Favoritos (${list ? list.filter((x) => x.dests.includes("common")).length : 0})`],
        ["vip", `💎 Favoritos VIP (${list ? list.filter((x) => x.dests.some((d) => d !== "common")).length : 0})`],
      ]} />
      {err && <div className="error">{err}</div>}
      {list === undefined && <p className="muted">Cargando…</p>}
      {list && !rows.length && <div className="empty">{period === "next" ? "No hay partidos por jugarse en este grupo." : "No hubo partidos en los últimos 14 días en este grupo."}</div>}
      {rows.length > 0 && (
        <div className="table-scroll">
          <table className="grid compact">
            <thead><tr><th>Fecha</th><th className="l">Partido</th><th className="l">Mercado</th><th className="l">Grupos de Telegram</th><th className="l">Perfil / origen</th><th></th></tr></thead>
            <tbody>
              {rows.map((f) => {
                const w = when(f.kickoff);
                return (
                  <tr key={f.id}>
                    <td>{w.day} <b>{w.time}</b></td>
                    <td className="l wrap">{f.home} vs {f.away}<span className="muted small"> · {f.league}</span></td>
                    <td className="l small">{f.market}</td>
                    <td className="l"><TgChips fav={f} onChange={(d) => change(f, d)} /></td>
                    <td className="l small">{f.perfil ? <b>{f.perfil}</b> : null}<span className="muted">{f.perfil ? " · " : ""}{f.origen}{f.guardadoPor ? ` · ${f.guardadoPor.split("@")[0]}` : ""}</span></td>
                    <td><button className="ghost" title="Quitar del seguimiento (también del Escáner)" onClick={() => {
                      if (confirm(`¿Quitar ${f.home} vs ${f.away} del seguimiento de Telegram? También se quita del Escáner.`)) change(f, []);
                    }}>🗑</button></td>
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
