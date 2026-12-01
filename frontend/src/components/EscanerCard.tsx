import { useEffect, useState } from "react";
import { api, CriteriaRow, EscanerCard, Row, TeamCard } from "../api";
import { Modal } from "./common";

/** Color del promedio, como en el Escáner: ≥85 muy alto, ≥70 alto, ≥55 medio, menos bajo. */
export const critBand = (p: number | null) => (p === null ? "h0" : p >= 85 ? "h4" : p >= 70 ? "h3" : p >= 55 ? "h2" : "h1");
const num = (v: number | null) => (v === null ? "—" : v.toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const pct = (v: number | null) => (v === null ? "—" : `${Math.round(v)}%`);
const TILE: Record<string, string> = { home_all: "LOCAL · ÚLT.", home_home: "LOCAL · CASA", away_all: "VISITA · ÚLT.", away_away: "VISITA · FUERA", h2h: "H2H · ÚLT." };
const STATUS: Record<string, string> = { ok: "Cumple", no: "No cumple", ne: "No evaluable", off: "Inactivo" };

function TeamCol({ t, market }: { t: TeamCard; market: string }) {
  const s = t.streak;
  const kv = (k: string, v: string) => <div className="tc-kv"><span>{k}</span><b>{v}</b></div>;
  return (
    <div className="tc-col">
      <div className="tc-name">{t.name}</div>
      <div className="tc-role muted">{t.role}</div>
      {s ? (
        <>
          <div className="tc-label">RACHA ACTUAL</div>
          <div className="tc-streak">
            <span className={`tc-big ${s.goal ? "ok" : "no"}`}>{s.cur}</span>
            <span className={`streak-tag ${s.goal ? "ok" : "no"}`}>{s.goal ? "CON" : "SIN"} gol 1T</span>
          </div>
          <div className="tc-dots" title={`Últimos ${s.last.length} partidos, el más nuevo a la izquierda`}>
            {s.last.map((v, i) => <i key={i} className={v ? "on" : "off"} />)}
          </div>
        </>
      ) : <div className="muted small">Racha: sin datos</div>}
      {kv(market, t.mk.n ? `${t.mk.hits}/${t.mk.n} · ${pct((t.mk.hits / t.mk.n) * 100)}` : "—")}
      {s && kv("Récord sin gol 1T", String(s.max_no))}
      {kv("Goles x partido", num(t.total))}
      {kv("A favor", num(t.gf))}
      {kv("En contra", num(t.ga))}
      {kv("Goles 1T", num(t.ht))}
    </div>
  );
}

function Tiles({ c }: { c: CriteriaRow }) {
  return (
    <div className="crit-tiles">
      {c.items.filter((x) => x.status !== "off").map((x) => (
        <div key={x.key} className={`crit-tile st-${x.status}`} title={`${x.label}: ${STATUS[x.status]}`}>
          <span className="crit-tile-h">{TILE[x.kind] ?? x.label} {x.n}</span>
          <b className={`crit-avg ${critBand(x.pct)}`}>{pct(x.pct)}</b>
          <span className="crit-tile-f">{x.hits}/{x.valid}{x.status === "ne" ? " · no evaluable" : x.status === "no" ? " · no cumple" : ""}</span>
          <span className="crit-bar"><span className={critBand(x.pct)} style={{ width: `${x.pct ?? 0}%` }} /></span>
        </div>
      ))}
    </div>
  );
}

/** Tarjeta como la del Escáner: equipos (racha, %, récord, goles) y los criterios con todas las competiciones. */
export default function EscanerCardModal({ row, market, marketName, profileId, onClose, onAnalyzed }: {
  row: Row; market: string; marketName: string; profileId: number | null; onClose: () => void; onAnalyzed?: () => void;
}) {
  const [card, setCard] = useState<EscanerCard | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    api.escanerCard(row.id, profileId, market)
      .then((c) => { setCard(c); onAnalyzed?.(); })
      .catch((e) => setErr(e.message));
  }, [row.id, profileId, market]); // eslint-disable-line react-hooks/exhaustive-deps
  const c = card?.criteria;
  return (
    <Modal title={`${row.home.name} vs ${row.away.name}`} onClose={onClose} wide>
      <div className="row-between">
        <span className="muted small">{row.kickoff.slice(8, 10)}/{row.kickoff.slice(5, 7)} · {row.kickoff.slice(11, 16)} · {row.league.country} · {row.league.name} · {marketName}</span>
        {c && <b className={`crit-big ${c.weak ? "h0" : critBand(c.avg)}`} title={c.weak ? "Pocos datos: ningún criterio llega a los partidos mínimos" : ""}>{pct(c.avg)}</b>}
      </div>
      {err && <div className="error">{err}</div>}
      {!card && !err && <p className="muted">Analizando como el Escáner… (la primera vez, hasta 7 consultas; lo ya bajado por vos o tu amigo no gasta)</p>}
      {card && (
        <>
          {c ? <p className="muted small">Promedio descriptivo · {c.n} de {c.items.filter((x) => x.status !== "off").length} indicadores{c.pass ? " · cumple todos" : ""}</p>
            : <p className="muted small">Este perfil no usa criterios: elegilos en Perfil → Criterios (método Escáner).</p>}
          <div className="tc-cols">
            <TeamCol t={card.home} market={marketName} />
            <TeamCol t={card.away} market={marketName} />
          </div>
          <div className="muted small tc-note">● con gol en el 1T · ○ sin gol · el más nuevo a la izquierda · todo con {card.scope}</div>
          {c && <Tiles c={c} />}
          {c && <p className="muted small">Criterios con los últimos partidos de cada equipo en todas las competiciones y los cruces entre ellos, como el Escáner.</p>}
        </>
      )}
    </Modal>
  );
}
