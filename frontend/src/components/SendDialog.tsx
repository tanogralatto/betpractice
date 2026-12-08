import { useState } from "react";
import { api, type Row } from "../api";
import { cloud, sendToTelegram, TG_DEST_NAME, TgDest, TgFav } from "../data/cloud";
import { Modal } from "./common";

/** Grupos VIP que se ofrecen (si un partido ya tiene otro, también se muestra para poder sacarlo). */
export const VIP_OFFER: TgDest[] = ["aeg"];
const LAST = "cr:enviar-a"; // última elección, para proponerla la próxima vez

/** ¿Se puede mandar a Telegram? El programa de alertas sigue Over 0.5 1T por jugarse. */
export const telegramOk = (marketKey: string | null | undefined, status: string) =>
  (marketKey ?? "ou_ht_over_0_5") === "ou_ht_over_0_5" && status === "NS" && !!cloud.user;

/** Ventana «Enviar a» de la ⭐: ⭐ Favoritos (Mis partidos + grupo ⭐ Favoritos de Telegram) y/o 💎 VIP. */
export default function SendDialog({ row, marketKey, marketName, profileName, inFav, inVip = false, tg, onToggleFav, onToggleVip, onClose, onDone }: {
  row: Row; marketKey: string; marketName: string; profileName: string; inFav: boolean; tg: TgFav | null;
  onToggleFav: (on: boolean) => void; onClose: () => void; onDone: () => void;
  /** está en 💎 Favoritos VIP (la lista con tarjeta) y cómo ponerlo / sacarlo */
  inVip?: boolean; onToggleVip?: (on: boolean) => void;
}) {
  const canTg = telegramOk(marketKey, row.status);
  const last = (() => { try { return JSON.parse(localStorage.getItem(LAST) ?? "null"); } catch { return null; } })() as { fav: boolean; vip: TgDest[] } | null;
  const isNew = !inFav && !tg;
  const curVip = (tg?.dests ?? []).filter((d) => d !== "common");
  const [fav, setFav] = useState<boolean>(isNew ? (last?.fav ?? true) : inFav);
  const [vip, setVip] = useState<TgDest[]>(isNew ? (canTg ? last?.vip ?? [] : []) : curVip);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const noTgReason = !cloud.user ? "no entraste con Google (Ajustes → Entrar con Google)."
    : row.status !== "NS" ? "el partido ya empezó."
    : "las alertas son solo para Over 0.5 1T (elegilo como mercado principal en las opciones).";
  const gaps = api.liveOddsGaps(row.league.name, row.league.country);
  const offer = [...VIP_OFFER, ...curVip.filter((d) => !VIP_OFFER.includes(d))];
  const flip = (d: TgDest) => setVip((x) => (x.includes(d) ? x.filter((y) => y !== d) : [...x, d]));

  const save = async () => {
    setBusy(true); setErr("");
    try {
      if (canTg) {
        // grupos de Telegram: ⭐ Favoritos si está en Favoritos, más los VIP elegidos
        const dests: TgDest[] = [...(fav ? (["common"] as TgDest[]) : []), ...vip];
        if (tg || dests.length) {
          const r = await sendToTelegram({
            id: row.id, kickoff: row.kickoff, home: row.home.name, away: row.away.name, league: row.league.name,
            country: row.league.country, profile: profileName,
          }, dests);
          if (r === "denied") { setErr("Tu cuenta no puede mandar a Telegram: tiene que estar aprobada en el Escáner (Accesos)."); return; }
          if (r === "error") { setErr("No se pudo guardar en Telegram. Probá de nuevo."); return; }
        }
      }
      if (fav !== inFav) onToggleFav(fav);
      // 💎 Favoritos VIP (con su tarjeta): está si tiene algún grupo VIP
      const wantVip = vip.length > 0;
      if (onToggleVip && wantVip !== inVip) onToggleVip(wantVip);
      try { localStorage.setItem(LAST, JSON.stringify({ fav, vip })); } catch { /* nada */ }
      onDone();
      onClose();
    } finally { setBusy(false); }
  };

  return (
    <Modal title="Enviar a…" onClose={onClose}>
      <p><b>{row.home.name} vs {row.away.name}</b><br /><span className="muted small">{row.league.country} · {row.league.name} · {row.kickoff.slice(11, 16)} · {marketName} · perfil {profileName}</span></p>
      <div className="send-list">
        <label className="switch"><input type="checkbox" checked={fav} onChange={(e) => setFav(e.target.checked)} /> <b>⭐ Favoritos</b>
          <span className="muted small"> {canTg ? "(con alerta en el grupo ⭐ Favoritos de Telegram)" : "(sin alerta de Telegram)"}</span></label>
        {offer.map((d) => (
          <label key={d} className={`switch ${canTg ? "" : "disabled"}`}><input type="checkbox" disabled={!canTg} checked={vip.includes(d)} onChange={() => flip(d)} /> <b>{TG_DEST_NAME[d]}</b>
            <span className="muted small"> (Favoritos VIP)</span></label>
        ))}
      </div>
      {!canTg && (fav || inFav) && (
        <div className="error" role="alert">
          <b>⚠ Este partido NO va a tener alerta de Telegram</b>: {noTgReason}
          <br /><span className="small">Si lo guardás igual, en el historial va a quedar como «sin alerta» y no cuenta como apuesta.</span>
        </div>
      )}
      {!canTg && !fav && !inFav && <div className="muted small">Telegram: {noTgReason}</div>}
      {canTg && (fav || vip.length > 0) && gaps.gaps > 0 && (
        <div className="notice">
          ⚠ En esta liga, en <b>{gaps.gaps} de {gaps.n}</b> favoritos anteriores no llegó la alerta aunque el 1T terminó 0-0.
          Probablemente API-Football no da la cuota en vivo de esta liga, y sin cuota no hay alerta.
        </div>
      )}
      {tg && !fav && !vip.length && canTg && <p className="muted small">Sin ningún grupo se quita del seguimiento de Telegram.</p>}
      {err && <div className="error">{err}</div>}
      <div className="row-end">
        <button className="ghost" onClick={onClose}>Cancelar</button>
        <button className="primary" disabled={busy} onClick={save}>{busy ? "Guardando…" : !canTg && fav && !inFav ? "Guardar sin alerta" : "Guardar"}</button>
      </div>
    </Modal>
  );
}
