import AccessPanel from "./components/AccessPanel";
import { onStorageError } from "./data/storage";
import ApiCounter from "./components/ApiCounter";
import { useCallback, useEffect, useState } from "react";
import Settings from "./components/Settings";
import { api, Catalog, LeagueNode, Meta, UserProfile } from "./api";
import PrematchPage from "./pages/PrematchPage";
import ProfilePage from "./pages/ProfilePage";
import FavoritesPage from "./pages/FavoritesPage";
import LivePage from "./pages/LivePage";
import TrendsPage from "./pages/TrendsPage";
import { access, cloud, initCloud, initGate, onCloud } from "./data/cloud";
import Gate from "./components/Gate";

// En la página publicada solo entran las personas habilitadas; en la compu de desarrollo no se pide.
const GATED = !["localhost", "127.0.0.1"].includes(location.hostname) && import.meta.env.VITE_SIN_ACCESO !== "1";
import { startSync } from "./data/sync";
import { Cache } from "./data/storage";
import { reload as reloadStore } from "./engine/store";

type Tab = "prematch" | "live" | "trends" | "favorites" | "telegram" | "profile" | "access";


export default function App() {
  const [tab, setTab] = useState<Tab>("prematch");
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [leagues, setLeagues] = useState<LeagueNode[]>([]);
  const [profiles, setProfiles] = useState<UserProfile[]>([]);
  const [meta, setMeta] = useState<Meta | null>(null);
  const [error, setError] = useState("");
  const [showSettings, setShowSettings] = useState(false);
  const [favCount, setFavCount] = useState(() => api.favoriteIds().size);
  const [version, setVersion] = useState(0); // cambia al cambiar de clave o de modo

  // cuenta de Google: al entrar o cuando llegan cambios de otro dispositivo se recargan perfiles y Mis partidos
  const [userEmail, setUserEmail] = useState<string | null>(null);
  const [accessState, setAccessState] = useState(access.state);
  useEffect(() => {
    startSync(() => { reloadStore(); setVersion((v) => v + 1); setFavCount(api.favoriteIds().size); });
    const off = onCloud(() => { setUserEmail(cloud.user?.email ?? null); setAccessState(access.state); });
    void (GATED ? initGate() : initCloud());
    // limpieza de datos viejos guardados, sin apurar la apertura
    const tPrune = setTimeout(() => { void Cache.prune(); }, 8000);
    return () => { off(); clearTimeout(tPrune); };
  }, []);

  // aviso si no se pudo guardar algo (por ejemplo, sin espacio en el navegador)
  const [storageErr, setStorageErr] = useState("");
  useEffect(() => onStorageError(setStorageErr), []);
  const reloadProfiles = useCallback(async () => setProfiles(await api.profiles()), []);
  // perfiles de las demás personas: al abrir (cuando ya hay sesión) y cada vez que se cambia de pestaña
  useEffect(() => {
    const t = setTimeout(() => api.syncSharedProfiles().then((ch) => { if (ch) reloadProfiles(); }).catch(() => undefined), 4000);
    return () => clearTimeout(t);
  }, [tab, reloadProfiles]);

  useEffect(() => {
    Promise.all([api.catalog(), api.profiles(), api.meta()])
      .then(([c, p, m]) => { setCatalog(c); setProfiles(p); setMeta(m); })
      .catch((e) => setError(`No se pudieron cargar los datos: ${e.message}`));
  }, [version]);
  // las ligas conocidas crecen a medida que se bajan datos
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined;
    const upd = () => { clearTimeout(t); t = setTimeout(() => api.leagues().then(setLeagues), 400); };
    upd();
    const off = api.onChange(upd);
    return () => { off(); clearTimeout(t); };
  }, [version]);

  const active = profiles.find((p) => p.is_active);
  // Entran el dueño y las personas que habilitó en la pestaña 🔑 Accesos; los demás ven «En mantenimiento».
  if (GATED && accessState !== "owner" && accessState !== "ok") return <Gate />;

  return (
    <div className="app">
      <header className="topnav">
        <div className="brand">⚽ Cuotas reales</div>
        <nav>
          <button className={tab === "prematch" ? "on" : ""} onClick={() => setTab("prematch")}>Pre partido</button>
          <button className={tab === "live" ? "on" : ""} onClick={() => setTab("live")}>🔴 En vivo</button>
          <button className={tab === "trends" ? "on" : ""} onClick={() => setTab("trends")}>📈 Tendencias</button>
          <button className={tab === "favorites" ? "on" : ""} onClick={() => { setFavCount(api.favoriteIds().size); setTab("favorites"); }}>
            ⭐ Favoritos{favCount > 0 && <span className="badge">{favCount}</span>}
          </button>
          <button className={tab === "telegram" ? "on" : ""} onClick={() => setTab("telegram")}>💎 Favoritos VIP</button>
          <button className={tab === "profile" ? "on" : ""} onClick={() => setTab("profile")}>Perfil</button>
          {accessState === "owner" && <button className={tab === "access" ? "on" : ""} onClick={() => setTab("access")}>🔑 Accesos</button>}
        </nav>
        {meta?.provider === "api_football" && <ApiCounter />}
        <div className="muted small">
          {active && <>Perfil activo: <b>{active.name}</b></>}
          {meta && (
            <span className="tag">
              {meta.provider === "api_football" ? "Datos en vivo (API-Football)" : "Datos de prueba"}
            </span>
          )}
          <button className="ghost settings-btn" onClick={() => setShowSettings(true)} title={userEmail ? `Sincronizado con ${userEmail}` : "Ajustes"}>
            {userEmail ? "☁ " : ""}⚙ Ajustes
          </button>
        </div>
      </header>
      {error && <div className="error">{error}</div>}
      {storageErr && <div className="error">⚠ {storageErr} <button className="link" onClick={() => setStorageErr("")}>Cerrar</button></div>}
      {/* Pre partido queda abierto (oculto) al cambiar de pestaña: así no se pierden preset, ligas, filtros, etc. */}
      {catalog && profiles.length > 0 && (
        <div style={{ display: tab === "prematch" ? undefined : "none" }}>
          <PrematchPage key={version} catalog={catalog} leagues={leagues} profiles={profiles} openSettings={() => setShowSettings(true)}
            onFavCount={setFavCount} visible={tab === "prematch"} />
        </div>
      )}
      {catalog && profiles.length > 0 && (tab === "prematch" ? null : tab === "favorites" ? (
        <FavoritesPage key={version} catalog={catalog} onCount={setFavCount} />
      ) : tab === "trends" ? (
        <TrendsPage favLeagues={active?.fav_leagues ?? []} />
      ) : tab === "live" ? (
        <LivePage favLeagues={active?.fav_leagues ?? []} />
      ) : tab === "access" && accessState === "owner" ? (
        <div className="favorites"><h2>🔑 Accesos</h2><AccessPanel /></div>
      ) : tab === "telegram" ? (
        <FavoritesPage key={`vip-${version}`} catalog={catalog} onCount={() => undefined} list="vip" />
      ) : (
        <ProfilePage catalog={catalog} leagues={leagues} profiles={profiles} reload={reloadProfiles} />
      ))}
      {showSettings && <Settings onClose={() => setShowSettings(false)} onChanged={() => setVersion((v) => v + 1)} />}
    </div>
  );
}
