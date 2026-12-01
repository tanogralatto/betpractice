import { useState } from "react";
import type { Row } from "../api";
import { cloud, sendToTelegram, TG_DEST_NAME, TgDest, TgFav } from "../data/cloud";
import { Modal } from "./common";

/** Grupos de Telegram que se ofrecen (los que ya tenga un partido se muestran igual, para poder sacarlo). */
export const TG_OFFER: TgDest[] = ["common", "aeg"];
const LAST = "cr:enviar-a"; // última elección, para proponerla la próxima vez

/** Ventana «Enviar a» de la ⭐ (como en el Escáner): grupos de Telegram y/o Mis partidos. */
export default function SendDialog({ row, marketKey, marketName, profileName, inMine, tg, onToggleMine, onClose, onDone }: {
  row: Row; marketKey: string; marketName: string; profileName: string; inMine: boolean; tg: TgFav | null;
  onToggleMine: (on: boolean) => void; onClose: () => void; onDone: () => void;
}) {
  // Telegram: solo Over 0.5 1T por jugarse (el programa de alertas sigue ese mercado) y con sesión iniciada
  const canTg = marketKey === "ou_ht_over_0_5" && row.status === "NS" && !!cloud.user;
  const last = (() => { try { return JSON.parse(localStorage.getItem(LAST) ?? "null"); } catch { return null; } })() as { dests: TgDest[]; mine: boolean } | null;
  const isNew = !inMine && !tg;
  const [dests, setDests] = useState<TgDest[]>(tg ? tg.dests : isNew && canTg ? (last?.dests ?? ["common"]) : []);
  const [mine, setMine] = useState<boolean>(isNew ? (last?.mine ?? true) : inMine);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const offer = [...TG_OFFER, ...(tg?.dests ?? []).filter((d) => !TG_OFFER.includes(d))];
  const flip = (d: TgDest) => setDests((x) => (x.includes(d) ? x.filter((y) => y !== d) : [...x, d]));

  const save = async () => {
    setBusy(true); setErr("");
    try {
      if (canTg && (tg || dests.length)) {
        const r = await sendToTelegram({
          id: row.id, kickoff: row.kickoff, home: row.home.name, away: row.away.name, league: row.league.name,
          country: row.league.country, profile: profileName,
        }, dests);
        if (r === "denied") { setErr("Tu cuenta no puede mandar a Telegram: tiene que estar aprobada en el Escáner (Accesos)."); return; }
        if (r === "error") { setErr("No se pudo guardar en Telegram. Probá de nuevo."); return; }
      }
      if (mine !== inMine) onToggleMine(mine);
      try { localStorage.setItem(LAST, JSON.stringify({ dests, mine })); } catch { /* nada */ }
      onDone();
      onClose();
    } finally { setBusy(false); }
  };

  return (
    <Modal title="Enviar a…" onClose={onClose}>
      <p><b>{row.home.name} vs {row.away.name}</b><br /><span className="muted small">{row.league.country} · {row.league.name} · {row.kickoff.slice(11, 16)} · {marketName} · perfil {profileName}</span></p>
      <div className="send-list">
        <div className="muted small">📲 Telegram (los avisa el programa de alertas)</div>
        {canTg ? offer.map((d) => (
          <label key={d} className="switch"><input type="checkbox" checked={dests.includes(d)} onChange={() => flip(d)} /> {TG_DEST_NAME[d]}</label>
        )) : (
          <div className="muted small">{!cloud.user ? "Entrá con Google para mandar a Telegram." : row.status !== "NS" ? "El partido ya empezó." : "Solo para Over 0.5 1T (elegilo como mercado principal)."}</div>
        )}
        <div className="muted small" style={{ marginTop: 8 }}>📒 betpractice</div>
        <label className="switch"><input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} /> Mis partidos <span className="muted small">(apuestas, resultado y ROI por perfil)</span></label>
      </div>
      {tg && !dests.length && canTg && <p className="muted small">Sin grupos de Telegram se quita del seguimiento (también del Escáner).</p>}
      {err && <div className="error">{err}</div>}
      <div className="row-end">
        <button className="ghost" onClick={onClose}>Cancelar</button>
        <button className="primary" disabled={busy} onClick={save}>{busy ? "Guardando…" : "Guardar"}</button>
      </div>
    </Modal>
  );
}
