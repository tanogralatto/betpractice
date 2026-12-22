import { useEffect, useState } from "react";
import { AccessUser, setUserAccess, watchAccessList } from "../data/cloud";

/** «hoy 14:32», «ayer 09:10», «3 dic 20:05» o «nunca». */
export function lastLogin(ms?: number, now = Date.now()): string {
  if (!ms) return "nunca";
  const d = new Date(ms), n = new Date(now);
  const hm = d.toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit", hour12: false });
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(n) - day(d)) / 86400000);
  if (diff === 0) return `hoy ${hm}`;
  if (diff === 1) return `ayer ${hm}`;
  const opts: Intl.DateTimeFormatOptions = { day: "numeric", month: "short" };
  if (d.getFullYear() !== n.getFullYear()) opts.year = "numeric";
  return `${d.toLocaleDateString("es-AR", opts).replace(".", "")} ${hm}`;
}

/** Solo para el dueño: habilitar o quitar el acceso a esta app. */
export default function AccessPanel() {
  const [users, setUsers] = useState<AccessUser[] | null>(null);
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");
  const [showOthers, setShowOthers] = useState(false);
  useEffect(() => {
    let off: (() => void) | undefined;
    watchAccessList(setUsers, setErr).then((f) => { off = f; });
    return () => off?.();
  }, []);
  const toggle = async (u: AccessUser, on: boolean) => {
    setNote("");
    try { setNote(`${u.email || u.nombre}: ${on ? "habilitado" : "acceso quitado"} en betpractice · ${await setUserAccess(u, on)}`); }
    catch (e: any) { setErr(e.message); }
  };
  const asked = (users ?? []).filter((u) => u.solicita === "cuotasreales" && u.cuotasreales === undefined);
  const enabled = (users ?? []).filter((u) => u.cuotasreales === true);
  const others = (users ?? []).filter((u) => !asked.includes(u) && !enabled.includes(u));
  const Item = ({ u }: { u: AccessUser }) => (
    <li className="access-item">
      <span><b>{u.nombre || "Sin nombre"}</b><br /><span className="muted small">{u.email}</span>
        <br /><span className="muted small">Último ingreso: {lastLogin(u.ultimoIngreso)}</span>
        {u.cuotasreales === false && <><br /><span className="neg small">Acceso quitado en betpractice</span></>}</span>
      {u.cuotasreales === true
        ? <button onClick={() => toggle(u, false)}>Quitar acceso</button>
        : <button className="primary" onClick={() => toggle(u, true)}>Habilitar</button>}
    </li>
  );
  return (
    <div>
      <h4>Personas con acceso</h4>
      <p className="muted small">
        Entran solo vos y las personas <b>habilitadas</b>. A las demás (y a quien le quites el acceso) les aparece «Estamos en mantenimiento»
        y no pueden entrar. Para que alguien nuevo pida acceso: abre la app, toca 5 veces el ícono 🛠️, entra con Google y toca «Pedir acceso».
        Quitar el acceso acá también lo bloquea en el Escáner y en Fútbol Data Lab (si lo saca mientras está adentro, lo echa).
        «Habilitar» se lo devuelve en esas apps solo si se lo habías quitado desde acá: a alguien nuevo no le da acceso a las otras.
      </p>
      {err && <div className="error">{err}</div>}
      {note && <div className="notice small" role="status">{note}</div>}
      {!users && !err && <p className="muted">Cargando…</p>}
      {users && (
        <>
          {asked.length > 0 && <><div className="group-title">Pidieron acceso ({asked.length})</div><ul className="access-list">{asked.map((u) => <Item key={u.uid} u={u} />)}</ul></>}
          <div className="group-title">Habilitados ({enabled.length})</div>
          {enabled.length ? <ul className="access-list">{enabled.map((u) => <Item key={u.uid} u={u} />)}</ul> : <p className="muted small">Todavía no habilitaste a nadie.</p>}
          {others.length > 0 && (
            <>
              <button className="link" onClick={() => setShowOthers(!showOthers)}>
                {showOthers ? "▾" : "▸"} Otras cuentas de tu otra app ({others.length})
              </button>
              {showOthers && <ul className="access-list">{others.map((u) => <Item key={u.uid} u={u} />)}</ul>}
            </>
          )}
        </>
      )}
    </div>
  );
}
