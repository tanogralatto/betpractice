import { useEffect, useMemo, useRef, useState } from "react";
import { api, Catalog, Filters, LeagueNode, Preset, PrematchResponse, Row, UserProfile } from "../api";
import type { OtherPreset } from "../engine/local";
import { CheckList, LeagueTree, Section } from "../components/common";
import FiltersDialog, { countFilters } from "../components/FiltersDialog";
import MarketPicker from "../components/MarketPicker";
import { SampleModal, TeamMatchesModal } from "../components/MatchModals";
import MatchList from "../components/MatchList";
import { ColCfg, ColSort, ColumnsSheet, CompactList, loadColCfg, orderedCols, saveColCfg, sortRows } from "../components/StatColumns";
import Flag from "../components/Flag";
import { WhichMatches } from "../components/EscanerCard";
import SendDialog from "../components/SendDialog";
import StatsExtPanel from "../components/StatsExtPanel";
import { listTelegramFavs, TgFav } from "../data/cloud";

/** true en pantallas de teléfono (la lista compacta) */
function useIsPhone() {
  const q = "(max-width: 900px)";
  const [on, setOn] = useState(() => typeof matchMedia !== "undefined" && matchMedia(q).matches);
  useEffect(() => {
    const m = matchMedia(q); const f = () => setOn(m.matches);
    m.addEventListener("change", f); return () => m.removeEventListener("change", f);
  }, []);
  return on;
}
const DAY = ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"];

const today = () => new Date().toLocaleDateString("en-CA");
const shift = (d: string, n: number) => {
  const x = new Date(`${d}T12:00:00`);
  x.setDate(x.getDate() + n);
  return x.toLocaleDateString("en-CA");
};

export default function PrematchPage({ catalog, leagues: tree, profiles, openSettings, onFavCount, visible = true }: {
  catalog: Catalog; leagues: LeagueNode[]; profiles: UserProfile[]; openSettings: () => void; onFavCount: (n: number) => void; visible?: boolean;
}) {
  const active = profiles.find((p) => p.is_active) ?? profiles[0];
  const [profileId, setProfileId] = useState<number>(active.id);
  const profile = profiles.find((p) => p.id === profileId) ?? active;

  const [date, setDate] = useState(today());
  const [leagues, setLeagues] = useState<number[]>(profile.fav_leagues);
  const [markets, setMarkets] = useState<string[]>(profile.fav_markets);
  const [stats, setStats] = useState<string[]>(profile.fav_stats);
  const [streaks, setStreaks] = useState<string[]>(profile.fav_streaks);
  const [bookmaker, setBookmaker] = useState(profile.fav_bookmakers[0] ?? "best");
  const [hide, setHide] = useState(false);
  const [sort, setSort] = useState("time");
  // cada perfil recuerda sus filtros (en este navegador): al cambiar de perfil se cargan los suyos
  const FKEY = "cr:filtros-por-perfil";
  const savedFilters = (): Record<string, Filters> => { try { return JSON.parse(localStorage.getItem(FKEY) ?? "{}"); } catch { return {}; } };
  const [filters, setFiltersState] = useState<Filters>(() => savedFilters()[String(active.id)] ?? {});
  const profileRef = useRef<number>(active.id);
  const setFilters = (f: Filters) => {
    setFiltersState(f);
    try { const all = savedFilters(); all[String(profileRef.current)] = f; localStorage.setItem(FKEY, JSON.stringify(all)); } catch { /* nada */ }
  };
  // columnas elegidas (orden, L/V o un número, columna fija): por perfil, en este navegador
  const [colCfg, setColCfgState] = useState<ColCfg>(() => loadColCfg(active.id));
  const setColCfg = (c: ColCfg) => { setColCfgState(c); saveColCfg(profileRef.current, c); };
  const [colSort, setColSort] = useState<ColSort | null>(null);
  const [showCols, setShowCols] = useState(false);
  const phone = useIsPhone();
  const [data, setData] = useState<PrematchResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState("");
  const [showFilters, setShowFilters] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false); // solo en celular
  const [tick, setTick] = useState(0); // llegan datos nuevos (historiales, cuotas)
  const [loadAll, setLoadAll] = useState<boolean | "always">(false);
  const [refreshing, setRefreshing] = useState(false);
  const [exacting, setExacting] = useState(false);
  // por jugar / en juego / terminados (se recuerda)
  const [phase, setPhaseState] = useState<"" | "ns" | "live" | "ft">(() => { try { return (localStorage.getItem("cr:estado") as any) ?? ""; } catch { return ""; } });
  const setPhase = (v: "" | "ns" | "live" | "ft") => { setPhaseState(v); try { localStorage.setItem("cr:estado", v); } catch { /* nada */ } };
  // no se consulta la API hasta que el usuario elige ligas o toca ↻ Actualizar
  const [armed, setArmed] = useState(false);
  const pickLeagues = (l: number[]) => { setArmed(true); setLeagues(l); };
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined;
    const off = api.onChange(() => { clearTimeout(t); t = setTimeout(() => setTick((x) => x + 1), 500); });
    return () => { off(); clearTimeout(t); };
  }, []);
  useEffect(() => setLoadAll(false), [date]);
  const [sampleRow, setSampleRow] = useState<Row | null>(null);
  // lista de países plegable (se recuerda si quedó abierta)
  const [countriesOpen, setCountriesOpen] = useState<boolean>(() => { try { return localStorage.getItem("cr:paises-abiertos") === "1"; } catch { return false; } });
  const toggleCountries = (v: boolean) => { setCountriesOpen(v); try { localStorage.setItem("cr:paises-abiertos", v ? "1" : "0"); } catch { /* nada */ } };
  const [countryQ, setCountryQ] = useState("");
  const [favs, setFavs] = useState<Set<number>>(() => api.allFavoriteIds());
  // al volver a la pestaña: las ⭐ pueden haber cambiado en Mis partidos
  useEffect(() => { if (visible) setFavs(api.allFavoriteIds()); }, [visible]);
  // seguimiento de Telegram (lista del Escáner) y ventana «Enviar a» de la ⭐
  const [tg, setTg] = useState<Map<string, TgFav>>(new Map());
  const [tgTick, setTgTick] = useState(0);
  useEffect(() => { if (visible) listTelegramFavs().then((l) => setTg(new Map((l ?? []).map((x) => [x.id, x])))); }, [visible, tgTick]);
  const [sendRow, setSendRow] = useState<Row | null>(null);
  const [vips, setVips] = useState<Set<number>>(() => api.vipIds());
  useEffect(() => { if (visible) setVips(api.vipIds()); }, [visible]);
  const [teamsRow, setTeamsRow] = useState<Row | null>(null);
  const [presets, setPresets] = useState<Preset[]>([]);
  const [presetName, setPresetName] = useState("");
  const [presetSel, setPresetSel] = useState<number | "">("");
  // presets de las demás personas (solo para cargarlos)
  const [others, setOthers] = useState<OtherPreset[]>([]);
  const [otherSel, setOtherSel] = useState("");
  useEffect(() => { if (visible) api.sharedPresets().then(setOthers).catch(() => undefined); }, [visible]);
  const [presetSaved, setPresetSaved] = useState<number | null>(null); // "✓ Guardado" hasta el próximo cambio

  // Al cambiar de perfil se cargan sus favoritos
  useEffect(() => {
    setLeagues(profile.fav_leagues);
    setMarkets(profile.fav_markets);
    setStats(profile.fav_stats);
    setStreaks(profile.fav_streaks);
    setBookmaker(profile.fav_bookmakers[0] ?? "best");
    profileRef.current = profileId;
    setColCfgState(loadColCfg(profileId));
    setFiltersState(savedFilters()[String(profileId)] ?? {});
  }, [profileId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { api.presets().then(setPresets); }, []);

  useEffect(() => {
    setLoading(true);
    const t = setTimeout(() => {
      api.prematch({ date, profile_id: profileId, leagues, markets, stats, streaks, bookmaker, hide_without_odds: hide, sort, filters, load_all: loadAll, fetch: armed, phase })
        .then((d) => { setData(d); setErr(""); })
        .catch((e) => setErr(e.message))
        .finally(() => setLoading(false));
    }, 150);
    return () => clearTimeout(t);
  }, [date, profileId, leagues, markets, stats, streaks, bookmaker, hide, sort, filters, tick, loadAll, armed, phase]);

  const mName = useMemo(() => Object.fromEntries(catalog.markets.map((m) => [m.key, m.name])), [catalog]);
  const bkName = (k: string | null) => catalog.bookmakers.find((b) => b.key === k)?.name ?? "";
  const sameSet = (a: number[], b: number[]) => a.length === b.length && a.every((x) => b.includes(x));
  const nFilters = countFilters(filters);
  // ★ Favoritos marcado: sus países no se repiten como chips (ya entran por las favoritas)
  const favOn = !!profile.fav_leagues.length && sameSet(leagues, profile.fav_leagues);
  // países elegidos: todos sus torneos están en la selección (se pueden elegir varios)
  const countryOn = (ids: number[]) => leagues.length > 0 && ids.every((id) => leagues.includes(id));
  const selectedCountries = data?.countries.filter((c) => countryOn(c.league_ids)) ?? [];
  const countryPart = (ids: number[]) => !countryOn(ids) && ids.some((id) => leagues.includes(id));
  const [openCountry, setOpenCountry] = useState<string | null>(null);
  const toggleLeague = (id: number) => pickLeagues(leagues.includes(id) ? leagues.filter((x) => x !== id) : [...leagues, id]);
  const toggleCountry = (ids: number[]) =>
    pickLeagues(countryOn(ids) ? leagues.filter((id) => !ids.includes(id)) : [...new Set([...leagues, ...ids])]);

  const presetConfig = () => ({ leagues, markets, stats, streaks, bookmaker, hide_without_odds: hide, sort, filters, phase });
  useEffect(() => setPresetSaved(null), [leagues, markets, stats, streaks, bookmaker, hide, sort, filters, presetSel]);
  const loadPreset = (p: Preset) => {
    const c = p.config;
    pickLeagues(c.leagues ?? []); setMarkets(c.markets ?? []); setStats(c.stats ?? []); setStreaks(c.streaks ?? []);
    setBookmaker(c.bookmaker ?? "best"); setHide(!!c.hide_without_odds); setSort(c.sort ?? "time"); setFilters(c.filters ?? {}); setPhase(c.phase ?? "");
  };
  const favBookmakers = [...profile.fav_bookmakers, ...catalog.bookmakers.map((b) => b.key).filter((k) => !profile.fav_bookmakers.includes(k))];

  return (
    <div className="prematch">
      <div className="days only-cel" role="tablist" aria-label="Día">
        {[-1, 0, 1, 2, 3].map((n) => {
          const d = shift(today(), n);
          const label = n === 0 ? "Hoy" : n === 1 ? "Mañana" : DAY[new Date(`${d}T12:00:00`).getDay()];
          return (
            <button key={n} role="tab" aria-selected={date === d} className={date === d ? "on" : ""} onClick={() => setDate(d)}>
              {label}<small>{d.slice(8)}/{d.slice(5, 7)}</small>
            </button>
          );
        })}
        <label className={`days-cal ${[-1, 0, 1, 2, 3].some((n) => shift(today(), n) === date) ? "" : "on"}`} title="Otro día" aria-label="Elegir otro día">📅
          <input type="date" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} />
        </label>
      </div>
      <div className="datebar">
        <button className="hide-cel" onClick={() => setDate(shift(date, -1))}>◀</button>
        <input className="hide-cel" type="date" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} />
        <button className="hide-cel" onClick={() => setDate(shift(date, 1))}>▶</button>
        <button className={`hide-cel ${date === today() ? "on" : ""}`} onClick={() => setDate(today())}>Hoy</button>
        {data?.mode === "api" && (
          <button title="Volver a pedir partidos y cuotas del día" disabled={refreshing}
            onClick={async () => { setArmed(true); setRefreshing(true); try { await api.refresh(date); } finally { setRefreshing(false); setTick((x) => x + 1); } }}>
            {refreshing ? "Actualizando…" : "↻ Actualizar"}
          </button>
        )}
        <div className="chips">
          <span className={`chip ${!leagues.length ? "on" : ""}`} onClick={() => setLeagues([])}
            title="Ver todos los partidos del día (no baja datos: elegí países para calcular)">Todos <b>{data?.total ?? 0}</b></span>
          <span className={`chip ${favOn ? "on" : ""}`}
            onClick={() => pickLeagues(profile.fav_leagues)}>★ Favoritos <b>{data?.favorites_count ?? 0}</b></span>
          {/* con la lista plegada se ven igual los países elegidos */}
          {!countriesOpen && !favOn && selectedCountries.map((c) => (
            <span key={c.country} className="chip on" onClick={() => toggleCountry(c.league_ids)} title="Quitar este país">
              <Flag flag={c.flag} /> {c.country} <b>{c.count}</b> ✕
            </span>
          ))}
          {!!data?.countries.length && (
            <button className={`chip chip-toggle ${countriesOpen ? "on" : ""}`} onClick={() => toggleCountries(!countriesOpen)}>
              🌍 Países <b>{data.countries.length}</b> {countriesOpen ? "▴" : "▾"}
            </button>
          )}
        </div>
        <div className="chips phase-chips" title="Estado del partido">
          {([["ns", "⏳ Por jugar"], ["live", "🔴 En juego"], ["ft", "✔ Terminados"]] as const).map(([k, label]) => (
            <span key={k} className={`chip ${phase === k ? "on" : ""}`} onClick={() => setPhase(phase === k ? "" : k)}
              title={phase === k ? "Tocá de nuevo para ver todos" : ""}>
              {label} <b>{data?.phase_counts?.[k] ?? 0}</b>
            </span>
          ))}
        </div>
      </div>
      {countriesOpen && !!data?.countries.length && (
        <div className="countries-panel">
          <input className="search" placeholder="Buscar país…" value={countryQ} onChange={(e) => setCountryQ(e.target.value)} />
          <div className="chips">
            {data.countries
              .filter((c) => !countryQ || c.country.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
                .includes(countryQ.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")))
              .map((c) => (
                <span key={c.country} className={`chip ${countryOn(c.league_ids) ? "on" : countryPart(c.league_ids) ? "part" : ""}`}
                  onClick={() => toggleCountry(c.league_ids)} title="Tocá para sumar o quitar este país">
                  <Flag flag={c.flag} /> {c.country} <b>{c.count}</b>
                  {(c.leagues?.length ?? 0) > 1 && (
                    <button className="chip-more" title="Elegir ligas de este país"
                      onClick={(e) => { e.stopPropagation(); setOpenCountry(openCountry === c.country ? null : c.country); }}>
                      {openCountry === c.country ? "▴" : "▾"}
                    </button>
                  )}
                </span>
              ))}
          </div>
          {(() => {
            const c = data.countries.find((x) => x.country === openCountry);
            if (!c?.leagues) return null;
            return (
              <div className="country-leagues">
                <div className="row">
                  <b><Flag flag={c.flag} /> {c.country}</b>
                  <span className="muted small">ligas que juegan este día</span>
                  <button className="link" onClick={() => pickLeagues([...new Set([...leagues, ...c.league_ids])])}>Todas</button>
                  <button className="link" onClick={() => pickLeagues(leagues.filter((id) => !c.league_ids.includes(id)))}>Ninguna</button>
                  <button className="link" onClick={() => setOpenCountry(null)}>Cerrar</button>
                </div>
                <div className="country-leagues-list">
                  {c.leagues.map((l) => (
                    <label key={l.id}>
                      <input type="checkbox" checked={leagues.includes(l.id)} onChange={() => toggleLeague(l.id)} /> {l.name} <span className="muted">({l.count})</span>
                    </label>
                  ))}
                </div>
              </div>
            );
          })()}
        </div>
      )}

      <div className="which-top"><WhichMatches /></div>

      <div className="layout">
        <div className="pills only-cel">
          <button className={panelOpen ? "on" : ""} onClick={() => setPanelOpen(!panelOpen)}>⚙ Opciones {panelOpen ? "▴" : "▾"}</button>
          <button onClick={() => setShowFilters(true)}>Filtros{nFilters > 0 && <span className="badge">{nFilters}</span>}</button>
          <button onClick={() => setShowCols(true)}>▦ Columnas</button>
          {colSort && <button className="on" onClick={() => setColSort(null)} title="Volver al orden de antes">Orden ✕</button>}
        </div>
        <aside className={`sidebar ${panelOpen ? "open" : ""}`}>
          <Section title="Ligas" open={false}><LeagueTree tree={tree} value={leagues} onChange={pickLeagues} /></Section>
          <Section title={`Mercados (${markets.length})`}>
            <MarketPicker catalog={catalog} value={markets} onChange={setMarkets} favorites={profile.fav_markets} />
          </Section>
          <Section title={`Estadísticas (${stats.length}/5)`} open={false}>
            <CheckList items={catalog.stats} value={stats} onChange={setStats} max={5} />
            {data?.mode === "api" && <StatsExtPanel tree={tree} onChange={() => { setArmed(true); setTick((x) => x + 1); }} />}
          </Section>
          <Section title={`Rachas (${streaks.length}/3)`} open={false}>
            <CheckList items={catalog.streaks} value={streaks} onChange={setStreaks} max={3} />
          </Section>
          <Section title="Casa de apuestas">
            <select value={bookmaker} onChange={(e) => setBookmaker(e.target.value)}>
              {favBookmakers.map((k) => <option key={k} value={k}>{bkName(k)}</option>)}
            </select>
            <label className="switch"><input type="checkbox" checked={hide} onChange={(e) => setHide(e.target.checked)} /> Ocultar partidos sin cuota del mercado principal</label>
          </Section>
          <Section title="Ordenar">
            {["value", "real", "book"].includes(sort) && markets[0] && <div className="muted small">Según {mName[markets[0]]} (mercado principal)</div>}
            {sort.startsWith("streak:") && <div className="muted small">Primero la racha más alta entre local y visitante</div>}
            <select value={sort} onChange={(e) => setSort(e.target.value)}>
              <option value="time">Por hora</option>
              <option value="league">Por liga</option>
              <option value="ppg_home">PPG local</option>
              <option value="ppg_away">PPG visitante</option>
              <option value="value">Valor % (mayor primero)</option>
              <option value="real">Cuota real (menor primero)</option>
              <option value="book">Cuota de la casa (mayor primero)</option>
              {profile.criteria_profile_id != null && <option value="crit_avg">Criterios: promedio descriptivo (mayor primero)</option>}
              {profile.criteria_profile_id != null && <option value="crit_min">Criterios: criterio más bajo (mayor primero)</option>}
              {streaks.map((k) => (
                <option key={k} value={`streak:${k}`}>Racha {catalog.streaks.find((s) => s.key === k)?.name ?? k} (mayor primero)</option>
              ))}
            </select>
          </Section>
          <Section title="Perfil">
            <select value={profileId} onChange={(e) => setProfileId(Number(e.target.value))}>
              {profiles.map((p) => <option key={p.id} value={p.id}>{p.name}{p.is_active ? " (activo)" : ""}</option>)}
            </select>
            {profile.real_odds_profile && <div className="muted small">Cuota real: {profile.real_odds_profile.name}</div>}
          </Section>
          <Section title="Presets" open={false}>
            <div className="row">
              <select value={presetSel !== "" ? String(presetSel) : otherSel ? `o:${otherSel}` : ""} onChange={(e) => {
                const v = e.target.value;
                if (v.startsWith("o:")) { setOtherSel(v.slice(2)); setPresetSel(""); }
                else { setOtherSel(""); setPresetSel(v ? Number(v) : ""); }
              }}>
                <option value="">— elegir —</option>
                {others.length > 0 ? <optgroup label="Míos">{presets.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</optgroup>
                  : presets.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                {[...new Set(others.map((o) => o.owner))].map((owner) => (
                  <optgroup key={owner} label={`De ${owner}`}>
                    {others.filter((o) => o.owner === owner).map((o) => <option key={o.key} value={`o:${o.key}`}>{o.preset.name} ({owner})</option>)}
                  </optgroup>
                ))}
              </select>
              <button disabled={presetSel === "" && !otherSel} onClick={() => {
                const p = otherSel ? others.find((o) => o.key === otherSel)?.preset : presets.find((x) => x.id === presetSel);
                if (p) loadPreset(p);
              }}>Cargar</button>
              <button className="ghost" disabled={presetSel === ""} onClick={async () => {
                const p = presets.find((x) => x.id === presetSel);
                if (!p || !confirm(`¿Borrar el preset «${p.name}»?`)) return;
                await api.deletePreset(p.id); setPresetSel(""); setPresets(await api.presets());
              }}>🗑</button>
            </div>
            {otherSel && (() => {
              const o = others.find((x) => x.key === otherSel);
              return o && <div className="muted small">Es de {o.owner}: no se puede borrar ni cambiar. Para modificarlo, cargalo y guardalo abajo con otro nombre (queda como tuyo).</div>;
            })()}
            {presetSel !== "" && (() => {
              const p = presets.find((x) => x.id === presetSel);
              return p && (
                <button className="block" title="Guarda en este preset las ligas, mercados, filtros y orden que tenés ahora"
                  onClick={async () => { await api.savePreset(p.name, presetConfig()); setPresets(await api.presets()); setPresetSaved(p.id); }}>
                  {presetSaved === p.id ? "✓ Guardado" : `Guardar cambios en «${p.name}»`}
                </button>
              );
            })()}
            <div className="row">
              <input placeholder="Nombre del preset" value={presetName} onChange={(e) => setPresetName(e.target.value)} />
              <button disabled={!presetName.trim()} onClick={async () => {
                const p = await api.savePreset(presetName.trim(), presetConfig());
                setPresets(await api.presets()); setPresetSel(p.id); setPresetName("");
              }}>Guardar</button>
            </div>
          </Section>
          <button className="primary block" onClick={() => setShowFilters(true)}>
            ＋ Añadir filtros {nFilters > 0 && <span className="badge">{nFilters}</span>}
          </button>
          {nFilters > 0 && <button className="link" onClick={() => setFilters({})}>Quitar filtros</button>}
        </aside>

        <main className="content">
          <div className="summary">
            {data && <>Mostrando <b>{data.shown}</b> partidos en <b>{data.shown_leagues}</b> ligas (de un total de {data.total} partidos en {data.total_leagues} ligas)</>}
            {loading && <span className="muted"> · calculando…</span>}
            {!!data?.loading && <span className="muted"> · bajando datos de API-Football ({data.loading})…</span>}
            {data && <span className="muted"> · perfil {data.profile.name}</span>}
          </div>
          {err && <div className="error">{err}</div>}
          {data?.errors?.map((e) => <div key={e} className="error">API-Football: {e}</div>)}
          {data?.mode === "demo" && (
            <div className="notice">
              Estás viendo <b>datos de prueba</b>. Para ver los partidos reales de cada día, cargá tu clave de API-Football en{" "}
              <button className="link" onClick={openSettings}>⚙ Ajustes</button>.
            </div>
          )}
          {data?.waiting && (
            <div className="notice">Elegí uno o varios países en <b>🌍 Países</b> para calcular cuotas y rachas.</div>
          )}
          {data?.hidden && nFilters > 0 && (data.hidden.pending > 0 || data.hidden.weak > 0) && (
            <div className="notice small">
              Además de los que no cumplen los filtros ({data.hidden.other}), están ocultos:
              {data.hidden.pending > 0 && <> <b>{data.hidden.pending}</b> de ligas que todavía no se bajaron (elegí sus países o esperá a que terminen);</>}
              {data.hidden.weak > 0 && <> <b>{data.hidden.weak}</b> con criterios de «pocos datos» (copas o pocos partidos): analizalos como el Escáner para que cuenten.</>}
            </div>
          )}
          {data?.mode === "api" && (data.analyze_ids?.length ?? 0) > 0 && (() => {
            const todo = data.analyze_ids!;
            return (
              <div className="row crit-banner">
                <span className="muted small">Criterios calculados con los partidos de cada liga{nFilters > 0 ? " (el análisis incluye también los que el filtro esconde)" : ""}.</span>
                <button disabled={exacting} onClick={async () => {
                  setExacting(true);
                  // cuenta solo lo que falta: lo que ya bajó cualquiera de ustedes no gasta
                  const need = await api.estimateExact(todo).catch(() => todo.length * 3);
                  if (need > 0 && !confirm(`Analizar como el Escáner ${todo.length} partidos (últimos partidos de cada equipo en todas las competiciones y el H2H).\n\nVa a gastar unas ${need} consultas: lo demás ya está bajado (por vos o por tu amigo). ¿Seguir?`)) { setExacting(false); return; }
                  setArmed(true);
                  try { await api.analyzeExact(todo); } finally { setExacting(false); setTick((x) => x + 1); }
                }}>{exacting ? "Analizando…" : `Analizar como el Escáner (${todo.length})`}</button>
              </div>
            );
          })()}
          {!!data?.pending_leagues && (
            <div className="notice">
              Hay <b>{data.pending_leagues}</b> ligas que todavía no se bajaron. Bajarlas todas gasta ≈{data.pending_calls} consultas
              de API-Football (una sola vez: después quedan guardadas en este dispositivo).
              <div className="row">
                <button onClick={() => setLoadAll(true)}>Calcular todas ahora</button>
                <button onClick={() => setLoadAll("always")}>Calcular siempre todas (no volver a preguntar)</button>
              </div>
              <div className="small">O elegí tus ligas favoritas en <b>Perfil → Favoritos · Ligas</b> y tocá el chip <b>★ Favoritos</b>.</div>
            </div>
          )}
          {(() => {
            const sh = data?.stats ?? stats, sk = data?.streaks ?? streaks;
            const cols = orderedCols(sh, sk, catalog, colCfg.order);
            const rows = sortRows(data?.rows ?? [], colSort, colCfg.right, markets[0], cols);
            const isFav = (id: number) => favs.has(id) || vips.has(id) || tg.has(String(id));
            const onAnalyzed = () => { setArmed(true); setTick((x) => x + 1); };
            const empty = data ? "No hay partidos que cumplan los filtros para esta fecha." : "";
            return phone
              ? <CompactList rows={rows} cols={cols} cfg={colCfg} sort={colSort} onSort={setColSort} markets={markets} catalog={catalog}
                  grouped={!colSort && (sort === "time" || sort === "league")}
                  isFav={isFav} onFav={(r) => setSendRow(r)} onTeams={setTeamsRow} onSample={setSampleRow}
                  profileId={profileId} onAnalyzed={onAnalyzed} empty={empty} />
              : <MatchList rows={rows} markets={markets} stats={sh} streaks={sk} catalog={catalog}
                  isFav={isFav} onFav={(r) => setSendRow(r)} onTeams={setTeamsRow} onSample={setSampleRow}
                  profileId={profileId} onAnalyzed={onAnalyzed} sort={colSort} onSort={setColSort} empty={empty} />;
          })()}
        </main>
      </div>

      {sendRow && (
        <SendDialog row={sendRow} marketKey={markets[0]} marketName={mName[markets[0]] ?? markets[0]} profileName={profile.name}
          inFav={favs.has(sendRow.id)} inVip={vips.has(sendRow.id)} tg={tg.get(String(sendRow.id)) ?? null}
          onToggleFav={() => { setFavs(api.toggleFavorite(sendRow, markets[0], profile.id)); onFavCount(api.favoriteIds().size); }}
          onToggleVip={(on) => setVips(api.setVip(sendRow, on, markets[0], profile.id))}
          onDone={() => setTgTick((x) => x + 1)} onClose={() => setSendRow(null)} />
      )}
      {showCols && (
        <ColumnsSheet catalog={catalog} stats={stats} streaks={streaks} cfg={colCfg}
          shownStats={data?.stats ?? stats} shownStreaks={data?.streaks ?? streaks}
          onChange={(st, sk, c) => { setStats(st); setStreaks(sk); setColCfg(c); }}
          onSaveProfile={async () => { await api.saveProfile(profileId, { fav_stats: stats, fav_streaks: streaks }); }}
          onClose={() => setShowCols(false)} />
      )}
      {showFilters && (
        <FiltersDialog catalog={catalog} markets={markets} stats={stats} streaks={streaks} value={filters}
          onApply={setFilters} onClose={() => setShowFilters(false)} />
      )}
      {sampleRow && <SampleModal row={sampleRow} markets={markets} profileId={profileId} catalog={catalog} onClose={() => setSampleRow(null)} />}
      {teamsRow && <TeamMatchesModal row={teamsRow} markets={markets} profileId={profileId} catalog={catalog} onClose={() => setTeamsRow(null)} />}
    </div>
  );
}
