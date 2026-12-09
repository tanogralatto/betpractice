/**
 * Cuenta de Google (Firebase), la misma que usa la otra app del sitio.
 * Los datos de esta app van en UN documento aparte: tanoapp_v2_datos/{uid}/goles/bets~cuotasreales
 * (las reglas de la base ya permiten que cada usuario lea y escriba solo lo suyo, y el nombre
 * "bets~…" hace que los invitados de la otra app no puedan leerlo). No toca nada de la otra app.
 */
import type { User } from "firebase/auth";
import { isChunkError, recoverFromStaleVersion } from "../recover";

const CONFIG = {
  apiKey: "AIzaSyDL0LkEW3IAdBZcOARMjzAewgB_lh1edjI",
  authDomain: "appuestasclaude.firebaseapp.com",
  projectId: "appuestasclaude",
  storageBucket: "appuestasclaude.firebasestorage.app",
  messagingSenderId: "1020425173076",
  appId: "1:1020425173076:web:4ca5edab0f72c92a7ad5c1",
};
const DOC_ID = "bets~cuotasreales";

export interface CloudData { v: string; ts: number }

let fb: Promise<{
  auth: import("firebase/auth").Auth;
  db: import("firebase/firestore").Firestore;
  A: typeof import("firebase/auth");
  F: typeof import("firebase/firestore");
}> | null = null;

// Firebase se carga recién cuando hace falta (la página abre igual de rápido).
let loadStep = "";
function load() {
  if (!fb) {
    fb = (async () => {
      loadStep = "descargando Firebase";
      const [{ initializeApp }, A, F] = await Promise.all([import("firebase/app"), import("firebase/auth"), import("firebase/firestore")]);
      loadStep = "iniciando la app";
      const app = initializeApp(CONFIG);
      loadStep = "iniciando la sesión de Google";
      // Si el almacenamiento del navegador falla (lleno o bloqueado), se prueba el siguiente: así no se traba.
      let auth: import("firebase/auth").Auth;
      try {
        auth = A.initializeAuth(app, {
          persistence: [A.indexedDBLocalPersistence, A.browserLocalPersistence, A.inMemoryPersistence],
          popupRedirectResolver: A.browserPopupRedirectResolver,
        });
      } catch { auth = A.getAuth(app); }
      loadStep = "conectando la base de datos";
      // En algunos iPhone la conexión normal de Firestore se corta: se detecta y se usa "long polling".
      let db: import("firebase/firestore").Firestore;
      try { db = F.initializeFirestore(app, { experimentalAutoDetectLongPolling: true }); } catch { db = F.getFirestore(app); }
      loadStep = "listo";
      return { auth, db, A, F };
    })();
    fb.catch(() => { fb = null; });
  }
  return fb;
}

/** Corta una espera que puede no terminar nunca (pasa en algunos teléfonos). */
export function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((res, rej) => {
    const t = setTimeout(() => rej(new Error(`timeout:${what}`)), ms);
    p.then((v) => { clearTimeout(t); res(v); }, (e) => { clearTimeout(t); rej(e); });
  });
}

export const cloud = { user: null as User | null, ready: false };
const listeners = new Set<() => void>();
export const onCloud = (fn: () => void) => { listeners.add(fn); return () => listeners.delete(fn); };
const emit = () => listeners.forEach((f) => f());

/** Arranca Firebase si ya se había iniciado sesión antes en este navegador. */
export async function initCloud(): Promise<void> {
  try {
    if (localStorage.getItem("cr:cuenta") !== "1") { cloud.ready = true; emit(); return; }
  } catch { /* nada */ }
  const { auth, A } = await load();
  try { await A.getRedirectResult(auth); } catch { /* nada */ }
  A.onAuthStateChanged(auth, (u) => { cloud.user = u; cloud.ready = true; emit(); });
}

export async function signIn(): Promise<void> {
  const { auth, A } = await load();
  try { localStorage.setItem("cr:cuenta", "1"); } catch { /* nada */ }
  A.onAuthStateChanged(auth, (u) => { cloud.user = u; cloud.ready = true; emit(); });
  const provider = new A.GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  try {
    await A.signInWithPopup(auth, provider);
  } catch (e: any) {
    // en algunos teléfonos la ventana emergente está bloqueada: se usa redirección
    if (/popup|cancelled|operation-not-supported/i.test(e?.code ?? e?.message ?? "")) await A.signInWithRedirect(auth, provider);
    else throw e;
  }
}

export async function signOut(): Promise<void> {
  const { auth, A } = await load();
  await A.signOut(auth);
  try { localStorage.removeItem("cr:cuenta"); } catch { /* nada */ }
  cloud.user = null;
  emit();
}

function ref(F: typeof import("firebase/firestore"), db: import("firebase/firestore").Firestore) {
  return F.doc(db, "tanoapp_v2_datos", cloud.user!.uid, "goles", DOC_ID);
}

export async function pull(): Promise<CloudData | null> {
  if (!cloud.user) return null;
  const { db, F } = await load();
  const d = await F.getDoc(ref(F, db));
  return d.exists() ? (d.data() as CloudData) : null;
}

export async function push(data: CloudData): Promise<void> {
  if (!cloud.user) return;
  const { db, F } = await load();
  await F.setDoc(ref(F, db), data);
}

// --- Acceso: solo personas habilitadas por el dueño -------------------------------------------
// Se usa la lista de la otra app (acceso_tanoapp/{uid}) con un permiso propio: el campo
// "cuotasreales" (true = habilitado). Aprobar acá NO cambia "estado", que es el acceso a la otra app.
// Las reglas ya permiten: cada uno lee su documento y crea su pedido; el dueño lee y cambia todos.
export type Access = "loading" | "login" | "owner" | "ok" | "none" | "pending" | "blocked" | "error";
export interface AccessUser { uid: string; email: string; nombre: string; cuotasreales?: boolean; solicita?: string; estado?: string; creado?: number; ultimoIngreso?: number }

export const access = { state: "loading" as Access, error: "", step: "" };
let unsubOwn: (() => void) | null = null;
let checkRun = 0;

function setAccess(s: Access, err = "") { access.state = s; access.error = err; emit(); }
function setStep(step: string) { access.step = step; emit(); }

// Último acceso confirmado en este dispositivo: con eso la app abre al instante y se verifica en segundo plano.
const CACHE = "cr:acceso";
const CACHE_DAYS = 14;
function cachedAccess(uid: string): "owner" | "ok" | null {
  try {
    const c = JSON.parse(localStorage.getItem(CACHE) || "null");
    if (c && c.uid === uid && (c.state === "owner" || c.state === "ok") && Date.now() - c.t < CACHE_DAYS * 864e5) return c.state;
  } catch { /* nada */ }
  return null;
}
function saveAccess(uid: string, state: Access) {
  try {
    if (state === "owner" || state === "ok") localStorage.setItem(CACHE, JSON.stringify({ uid, state, t: Date.now() }));
    else if (state === "none" || state === "pending" || state === "blocked" || state === "login") localStorage.removeItem(CACHE);
  } catch { /* nada */ }
}

/** El dueño es la única cuenta que puede leer la lista completa (así lo dicen las reglas). */
async function isOwner(): Promise<boolean> {
  const { db, F } = await load();
  try {
    await withTimeout(F.getDocs(F.query(F.collection(db, "acceso_tanoapp"), F.limit(1))), 12000, "base de datos");
    return true;
  } catch (e: any) {
    if (String(e?.message).startsWith("timeout")) throw e; // no contestó: no se sabe
    return false; // sin permiso: no es el dueño
  }
}

async function checkAccess(): Promise<void> {
  const run = ++checkRun;
  unsubOwn?.(); unsubOwn = null;
  const user = cloud.user;
  if (!user) { saveAccess("", "login"); setAccess("login"); return; }
  const cached = cachedAccess(user.uid);
  // Ya habilitado antes en este dispositivo: entra ya y se verifica sin bloquear la pantalla.
  if (cached) setAccess(cached); else { setAccess("loading"); setStep("Leyendo tus permisos…"); }
  const fail = (msg: string) => {
    if (run !== checkRun) return;
    if (cached) return; // ya está adentro; se vuelve a verificar la próxima vez
    setAccess("error", msg);
  };
  try {
    if (await isOwner()) {
      if (run !== checkRun) return;
      saveAccess(user.uid, "owner"); setAccess("owner"); return;
    }
  } catch {
    fail("La base de datos no responde. Revisá la conexión y tocá Reintentar.");
    return;
  }
  const { db, F } = await load();
  const ref = F.doc(db, "acceso_tanoapp", user.uid);
  let answered = false;
  const timer = setTimeout(() => { if (!answered) fail("La base de datos no responde. Revisá la conexión y tocá Reintentar."); }, 12000);
  unsubOwn = F.onSnapshot(ref, (snap) => {
    answered = true; clearTimeout(timer);
    if (run !== checkRun) return;
    let st: Access;
    if (!snap.exists()) st = "none";
    else {
      const d = snap.data();
      if (d.cuotasreales === true) {
        if (access.state !== "ok") F.updateDoc(ref, { ultimoIngreso: F.serverTimestamp() }).catch(() => undefined);
        st = "ok";
      } else st = d.cuotasreales === false && d.cuotasDecidido ? "blocked" : "pending";
    }
    saveAccess(user.uid, st); setAccess(st);
  }, (e) => { answered = true; clearTimeout(timer); fail(e.message); });
}

/** Modo con acceso restringido: arranca Firebase siempre y controla quién entra. */
export async function initGate(): Promise<void> {
  setGatedMode(true);
  setStep("Conectando con Google…");
  let fb2;
  try {
    try { fb2 = await withTimeout(load(), 20000, "carga"); }
    catch (e: any) {
      if (String(e?.message).startsWith("timeout")) throw e;
      // falla de descarga puntual: se espera un momento y se intenta una vez más
      await new Promise((r) => setTimeout(r, 1500));
      fb2 = await withTimeout(load(), 20000, "carga");
    }
  }
  catch (e: any) {
    // Archivo de la app que ya no existe (versión vieja guardada): se recarga sola con la versión nueva.
    if (isChunkError(e) && recoverFromStaleVersion()) return;
    const why = String(e?.message ?? e).startsWith("timeout") ? "no terminó a tiempo" : String(e?.message ?? e);
    setAccess("error", `No se pudo cargar el inicio de sesión (paso: ${loadStep || "inicio"} · ${why}).`);
    return;
  }
  const { auth, A } = fb2;
  try { localStorage.setItem("cr:cuenta", "1"); } catch { /* nada */ }
  let heard = false;
  // Primero se escucha la sesión (antes esto esperaba a getRedirectResult, que en algunos iPhone no contesta nunca).
  A.onAuthStateChanged(auth, (u) => { heard = true; cloud.user = u; cloud.ready = true; emit(); void checkAccess(); });
  A.getRedirectResult(auth).catch((e: any) => { access.error = e?.message ?? ""; emit(); });
  setTimeout(() => {
    if (!heard) setAccess("error", "El inicio de sesión de Google no responde. Tocá Reintentar o entrá de nuevo.");
  }, 15000);
}

export async function requestAccess(): Promise<void> {
  const { db, F } = await load();
  const u = cloud.user!;
  await F.setDoc(F.doc(db, "acceso_tanoapp", u.uid), {
    email: u.email ?? "", nombre: u.displayName ?? "", estado: "pendiente", solicita: "cuotasreales",
    creado: F.serverTimestamp(), ultimoIngreso: F.serverTimestamp(),
  });
}

/** Lista para el dueño, en vivo. */
export async function watchAccessList(fn: (users: AccessUser[]) => void, onErr: (m: string) => void): Promise<() => void> {
  const { db, F } = await load();
  return F.onSnapshot(F.collection(db, "acceso_tanoapp"), (snap) => {
    fn(snap.docs.map((d) => {
      const x = d.data();
      return { uid: d.id, email: x.email ?? "", nombre: x.nombre ?? "", cuotasreales: x.cuotasreales, solicita: x.solicita, estado: x.estado, creado: x.creado?.toMillis?.(), ultimoIngreso: x.ultimoIngreso?.toMillis?.() };
    }));
  }, (e) => onErr(e.message));
}

/** Servidor de Fútbol Data Lab: bloquear acá también lo bloquea allá (y habilitar lo devuelve si se quitó así). */
const FDL_ACCESS_URL = "https://replica-futbol-sync.tanogralatto.workers.dev/betpractice-access";

/**
 * Quitar acceso / habilitar. Va junto en las tres apps:
 *  - betpractice: campo «cuotasreales».
 *  - Escáner (misma lista): «estado» = bloqueado; al habilitar vuelve a «aprobado» solo si estaba bloqueado
 *    (a quien nunca se aprobó en el Escáner no se le da acceso).
 *  - Fútbol Data Lab: lo saca de su lista; al habilitar lo vuelve a poner solo si lo había sacado betpractice.
 * Devuelve un resumen de lo que pasó en las otras apps.
 */
export async function setUserAccess(u: AccessUser, on: boolean): Promise<string> {
  const { db, F } = await load();
  const ref = F.doc(db, "acceso_tanoapp", u.uid);
  const upd: Record<string, any> = { cuotasreales: on, cuotasDecidido: F.serverTimestamp() };
  const esc = !on ? "bloqueado" : u.estado === "bloqueado" ? "aprobado" : null;
  if (esc) { upd.estado = esc; upd.decididoEn = F.serverTimestamp(); }
  await F.updateDoc(ref, upd);
  const notes = [`Escáner: ${esc === "bloqueado" ? "bloqueado" : esc === "aprobado" ? "habilitado de nuevo" : "sin cambios (no estaba bloqueado)"}`];
  if (!u.email) return [...notes, "Fútbol Data Lab: sin correo, no se tocó"].join(" · ");
  try {
    const token = await cloud.user!.getIdToken();
    const res = await fetch(FDL_ACCESS_URL, {
      method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ action: on ? "unblock" : "block", email: u.email }),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(j.error ?? `error ${res.status}`);
    notes.push(`Fútbol Data Lab: ${j.changed ? (on ? "habilitado de nuevo" : "bloqueado") : `sin cambios (${j.reason ?? "nada que hacer"})`}`);
  } catch (e: any) {
    notes.push(`Fútbol Data Lab: NO se pudo (${e?.message ?? e}). Hacelo a mano en su pantalla Accesos.`);
  }
  return notes.join(" · ");
}

// --- Alertas de Telegram (solo lectura) ------------------------------------------------------
// Las guarda el programa de alertas de la otra app cuando la cuota en vivo de +0,5 1T llega al
// mínimo (1,50). Acá SOLO se leen: nunca se crean, cambian ni borran. Las pueden leer el dueño y
// las personas aprobadas en la otra app (reglas actuales de Firebase).
export interface TgAlert {
  odd: number | null; minute: number | null; result: "won" | "lost" | "push" | "pending";
  estimated: boolean; doubtful: boolean; manual: boolean; group: string | null;
}

/** De los documentos de alertas, elige por partido la de +0,5 1T (sin las de la papelera; si hay varias, la primera). */
export function pickAlerts(docs: any[]): Map<number, TgAlert> {
  const best = new Map<number, { a: any; t: number }>();
  for (const a of docs) {
    if (a.market_type !== "over05" || a.hidden === true) continue;
    const id = Number(a.fixture_id), t = a.created_at?.toMillis?.() ?? 0;
    const prev = best.get(id);
    if (!prev || t < prev.t) best.set(id, { a, t });
  }
  const out = new Map<number, TgAlert>();
  for (const [id, { a }] of best) {
    const odd = Number(a.entry_odd ?? a.odd);
    const r = String(a.result_status ?? "pending");
    out.set(id, {
      odd: Number.isFinite(odd) && odd > 1 ? odd : null,
      minute: Number.isFinite(Number(a.minute)) && a.minute !== null ? Number(a.minute) : null,
      result: (["won", "lost", "push"].includes(r) ? r : "pending") as TgAlert["result"],
      estimated: !!(a.entry_estimated || a.odd_estimated), doubtful: !!a.entry_doubtful, manual: !!a.manual,
      group: a.favorite_group ?? null,
    });
  }
  return out;
}

/** Devuelve, por id de partido, la alerta de +0,5 1T (o null si no hubo). null si no hay permiso. */
export async function fetchTelegramAlerts(ids: number[]): Promise<Map<number, TgAlert | null> | null> {
  if (!cloud.user || !ids.length) return null;
  const { db, F } = await load();
  const out = new Map<number, TgAlert | null>(ids.map((id) => [id, null]));
  try {
    for (let i = 0; i < ids.length; i += 30) {
      const snap = await F.getDocs(F.query(F.collection(db, "tanoapp_telegram_alerts"), F.where("fixture_id", "in", ids.slice(i, i + 30))));
      for (const [id, a] of pickAlerts(snap.docs.map((d) => d.data()))) out.set(id, a);
    }
    return out;
  } catch {
    return null; // sin permiso (no aprobado en la otra app) o sin conexión
  }
}

// --- Seguimiento en Telegram: enviar partidos a ⭐ Favoritos de la otra app ----------------------
// El programa de alertas solo sigue los partidos de tanoapp_favoritos. Se crea el favorito con el mismo
// formato que la otra app (destino "common") y marcado como enviado desde betpractice. Nunca se pisa
// un favorito que ya existe ni se borra uno que no haya creado betpractice.
export type Follow = "created" | "exists" | "denied" | "error";
export interface FollowInfo { id: number; kickoff: string; home: string; away: string; league: string; country: string; profile?: string; dests?: TgDest[] }

export async function followInTelegram(m: FollowInfo): Promise<Follow> {
  if (!cloud.user) return "denied";
  const { db, F } = await load();
  const ref = F.doc(db, "tanoapp_favoritos", String(m.id));
  try {
    if ((await F.getDoc(ref)).exists()) return "exists";
    const iso = `${m.kickoff.slice(0, 16)}:00-03:00`; // hora de Argentina, como guarda la otra app
    const [d, t] = [m.kickoff.slice(0, 10).split("-"), m.kickoff.slice(11, 16)];
    // «desde betpractice · perfil X»: así se ve en el Escáner (y en el mensaje si el programa muestra la liga)
    const ln = `${m.league} · desde betpractice${m.profile ? ` · perfil ${m.profile}` : ""}`;
    const now = Date.now();
    await F.setDoc(ref, {
      id: String(m.id), sources: ["betpractice"], origen: "betpractice",
      home: m.home, away: m.away, league: `${m.country} · ${ln}`,
      kickoff: iso, dateText: `${d[2]}/${d[1]} · ${t}`,
      market: "Más de 0,5 goles al descanso",
      fixture: { id: String(m.id), hn: m.home, an: m.away, iso, lc: m.country, ln, st: "NS" },
      analysis: null, poisson: null, strategyAnalysis: null,
      ...withTgDests({}, m.dests?.length ? m.dests : ["common"]), perfil: m.profile ?? null,
      savedAt: now, updatedAt: now, guardadoPor: cloud.user.email ?? "", actualizado: now,
    });
    return "created";
  } catch (e: any) {
    return /permission/i.test(e?.code ?? e?.message ?? "") ? "denied" : "error";
  }
}

/** Quita de ⭐ Favoritos de la otra app solo si lo había creado betpractice. */
export async function unfollowInTelegram(id: number): Promise<void> {
  if (!cloud.user) return;
  const { db, F } = await load();
  const ref = F.doc(db, "tanoapp_favoritos", String(id));
  try {
    const snap = await F.getDoc(ref);
    if (snap.exists() && snap.data().origen === "betpractice") await F.deleteDoc(ref);
  } catch { /* sin permiso o sin conexión: no se hace nada */ }
}

// --- Datos compartidos entre las personas habilitadas (partidos, temporadas y cuotas) --------------
// Lo que baja una persona queda en cuotasreales_cache/{clave} y los demás lo leen sin gastar consultas
// de API-Football. Requiere las reglas de Firebase del README ("Datos compartidos").
const SHARED = "cuotasreales_cache";
export const shared = { disabled: false, reason: "", hits: 0, writes: 0 };
const sharedKey = (k: string) => k.replace(/[:/]/g, "_");
const sharedReady = () => !!cloud.user && !shared.disabled && (access.state === "owner" || access.state === "ok" || !gatedMode);
let gatedMode = false;
export const setGatedMode = (v: boolean) => { gatedMode = v; };

function disableShared(e: any) {
  if (/permission|insufficient/i.test(e?.code ?? e?.message ?? "")) {
    shared.disabled = true;
    shared.reason = "Faltan las reglas de Firebase para compartir (ver Ajustes).";
    emit();
  }
}

/** Lee un dato compartido si existe y no está vencido. Devuelve { v, t } o null. */
export async function sharedGet(key: string, maxAgeMs: number): Promise<{ v: string; t: number } | null> {
  if (!sharedReady()) return null;
  try {
    const { db, F } = await load();
    const d = await withTimeout(F.getDoc(F.doc(db, SHARED, sharedKey(key))), 8000, "compartido");
    if (!d.exists()) return null;
    const x = d.data() as { v: string; t: number };
    if (typeof x.v !== "string" || !x.t || Date.now() - x.t > maxAgeMs) return null;
    shared.hits++;
    return x;
  } catch (e) {
    disableShared(e);
    return null;
  }
}

/** Deja un dato bajado de la API para que lo usen los demás (si no es demasiado grande). */
export async function sharedPut(key: string, json: string, t = Date.now()): Promise<void> {
  if (!sharedReady() || json.length > 900_000) return;
  try {
    const { db, F } = await load();
    await withTimeout(F.setDoc(F.doc(db, SHARED, sharedKey(key)), { v: json, t, by: cloud.user!.uid, n: json.length }), 10000, "compartido");
    shared.writes++;
  } catch (e) {
    disableShared(e);
  }
}

// --- Favoritos compartidos («👥 Compartidos» en Mis partidos) ------------------------------------
// Cada persona publica sus favoritos en cuotasreales_compartidos/{uid}_{partido} (sin monto ni cuota
// tomada, que son personales) y todas las habilitadas los leen. Requiere las reglas FAVS_RULES.
const SHARED_FAVS = "cuotasreales_compartidos";
export const sharedFavs = { disabled: false, published: 0 };
export interface SharedFav {
  by: string; name: string; id: number; date: string; kickoff: string; league: string; country: string;
  home: string; away: string; market: string | null; real: number | null; book: number | null;
  bookmaker: string | null; value: number | null; saved_at: string;
  result: { ft: [number, number]; ht: [number | null, number | null]; hit: boolean | null } | null; t: number;
  /** true = lo quitó esta persona (para que se quite también a las demás) */
  deleted?: boolean;
  /** "vip" = de 💎 Favoritos VIP (si falta, ⭐ Favoritos) */
  list?: "vip";
  /** perfil con el que se marcó y criterios de ese momento */
  profile?: string;
  card?: unknown;
  crit?: { avg: number | null; pass: boolean; exact: boolean; weak?: boolean } | null;
}
/** Los de 💎 Favoritos VIP van con el id corrido (no chocan con el mismo partido en ⭐ Favoritos). */
export const VIP_OFFSET = 1_000_000_000;
type FavIn = Omit<SharedFav, "by" | "name" | "t" | "country" | "result"> & { country?: string; result?: SharedFav["result"] | null; updated_at?: number };
const PUB = "cr:compartidos-publicado"; // id -> versión publicada (para no reescribir lo que no cambió)
const favsReady = () => !!cloud.user && !sharedFavs.disabled && (access.state === "owner" || access.state === "ok" || !gatedMode);
const isDenied = (e: any) => /permission|insufficient/i.test(e?.code ?? e?.message ?? "");
const myName = () => cloud.user?.displayName?.split(" ")[0] || cloud.user?.email?.split("@")[0] || "alguien";

/** Publica (o borra) mis favoritos en la lista compartida. Solo escribe lo que cambió. */
export async function publishSharedFavs(favs: FavIn[]): Promise<boolean> {
  if (!favsReady()) return false;
  const uid = cloud.user!.uid;
  let pub: Record<string, number> = {};
  try { pub = JSON.parse(localStorage.getItem(`${PUB}:${uid}`) ?? "{}"); } catch { /* nada */ }
  try {
    const { db, F } = await load();
    const now = new Set<string>();
    for (const f of favs) {
      const vip = (f as any).list === "vip";
      const k = String(vip ? VIP_OFFSET + f.id : f.id), ver = f.updated_at ?? Date.parse(f.saved_at) ?? 0;
      now.add(k);
      if (pub[k] === ver) continue;
      const doc: SharedFav = {
        by: uid, name: myName(), id: f.id, date: f.date, kickoff: f.kickoff, league: f.league, country: f.country ?? "",
        home: f.home, away: f.away, market: f.market, real: f.real, book: f.book, bookmaker: f.bookmaker, value: f.value,
        saved_at: f.saved_at, result: f.result ? { ft: f.result.ft, ht: f.result.ht, hit: f.result.hit } : null, t: Date.now(),
        profile: f.profile, crit: f.crit ?? null, card: (f as any).card ?? null, ...(vip ? { list: "vip" as const } : {}),
      };
      // sin campos undefined (Firestore no los acepta)
      await withTimeout(F.setDoc(F.doc(db, SHARED_FAVS, `${uid}_${k}`), JSON.parse(JSON.stringify(doc))), 10000, "compartidos");
      pub[k] = ver;
      sharedFavs.published++;
    }
    // los que quité: aviso «quitado» (no se borra el documento) para que se quiten también a los demás
    for (const k of Object.keys(pub)) {
      if (now.has(k) || pub[k] === -1) continue;
      await withTimeout(F.setDoc(F.doc(db, SHARED_FAVS, `${uid}_${k}`), { by: uid, name: myName(), id: Number(k), deleted: true, t: Date.now() }), 10000, "compartidos");
      pub[k] = -1;
    }
  } catch (e) {
    if (isDenied(e)) { sharedFavs.disabled = true; emit(); }
  } finally {
    try { localStorage.setItem(`${PUB}:${uid}`, JSON.stringify(pub)); } catch { /* nada */ }
  }
  return true;
}

/** Favoritos de todas las personas habilitadas. null = sin permiso (faltan las reglas) o sin sesión. */
export async function listSharedFavs(): Promise<SharedFav[] | null> {
  if (!cloud.user) return null;
  try {
    const { db, F } = await load();
    const snap = await withTimeout(F.getDocs(F.query(F.collection(db, SHARED_FAVS), F.orderBy("t", "desc"), F.limit(500))), 12000, "compartidos");
    sharedFavs.disabled = false;
    return snap.docs.map((d) => d.data() as SharedFav);
  } catch (e) {
    if (isDenied(e)) sharedFavs.disabled = true;
    return null;
  }
}

// --- Presets compartidos ------------------------------------------------------------------------
// Cada persona publica sus presets en cuotasreales_presets/{uid}_{id}; las demás los ven (solo para
// cargarlos: no se pueden borrar ni cambiar los de otro). Nunca se borra un preset guardado en el
// navegador: solo se publica o se quita de la nube el documento propio. Requiere PRESETS_RULES.
const SHARED_PRESETS = "cuotasreales_presets";
export interface SharedPreset { by: string; name: string; id: number; preset_name: string; config: unknown; t: number; kind?: "profile" }
const PUBP = "cr:presets-publicado";

export async function publishSharedPresets(presets: { id: number; name: string; config: unknown }[]): Promise<boolean> {
  if (!favsReady()) return false;
  const uid = cloud.user!.uid;
  let pub: Record<string, string> = {};
  try { pub = JSON.parse(localStorage.getItem(`${PUBP}:${uid}`) ?? "{}"); } catch { /* nada */ }
  try {
    const { db, F } = await load();
    const now = new Set<string>();
    for (const p of presets) {
      const k = String(p.id), ver = JSON.stringify([p.name, p.config]);
      now.add(k);
      if (pub[k] === ver) continue;
      const doc: SharedPreset = { by: uid, name: myName(), id: p.id, preset_name: p.name, config: p.config, t: Date.now() };
      await withTimeout(F.setDoc(F.doc(db, SHARED_PRESETS, `${uid}_${k}`), JSON.parse(JSON.stringify(doc))), 10000, "presets");
      pub[k] = ver;
    }
    // solo se quitan de la nube los que publicó este dispositivo y ya no están (los borró el dueño)
    for (const k of Object.keys(pub)) {
      if (now.has(k)) continue;
      await withTimeout(F.deleteDoc(F.doc(db, SHARED_PRESETS, `${uid}_${k}`)), 10000, "presets");
      delete pub[k];
    }
  } catch (e) {
    if (isDenied(e)) { sharedPresets.disabled = true; emit(); }
  } finally {
    try { localStorage.setItem(`${PUBP}:${uid}`, JSON.stringify(pub)); } catch { /* nada */ }
  }
  return true;
}
export const sharedPresets = { disabled: false };

/** Presets de las demás personas. [] sin sesión o sin permiso. */
export async function listSharedPresets(): Promise<SharedPreset[]> {
  if (!cloud.user) return [];
  try {
    const { db, F } = await load();
    const snap = await withTimeout(F.getDocs(F.collection(db, SHARED_PRESETS)), 12000, "presets");
    sharedPresets.disabled = false;
    return snap.docs.map((d) => d.data() as SharedPreset).filter((x) => x.by !== cloud.user!.uid && x.kind !== "profile");
  } catch (e) {
    if (isDenied(e)) sharedPresets.disabled = true;
    return [];
  }
}

// --- Perfiles compartidos -------------------------------------------------------------------------
// Van en la misma colección que los presets (misma regla de Firebase), con kind "profile" y el id
// corrido en PROFILE_OFFSET para no chocar con los presets.
export const PROFILE_OFFSET = 1_000_000;
const PUBF = "cr:perfiles-publicado";
export async function publishSharedProfiles(profiles: { id: number; name: string; config: unknown }[]): Promise<boolean> {
  if (!favsReady()) return false;
  const uid = cloud.user!.uid;
  let pub: Record<string, string> = {};
  try { pub = JSON.parse(localStorage.getItem(`${PUBF}:${uid}`) ?? "{}"); } catch { /* nada */ }
  try {
    const { db, F } = await load();
    const now = new Set<string>();
    for (const p of profiles) {
      const k = String(PROFILE_OFFSET + p.id), ver = JSON.stringify([p.name, p.config]);
      now.add(k);
      if (pub[k] === ver) continue;
      const doc: SharedPreset = { by: uid, name: myName(), id: PROFILE_OFFSET + p.id, preset_name: p.name, config: p.config, t: Date.now(), kind: "profile" };
      await withTimeout(F.setDoc(F.doc(db, SHARED_PRESETS, `${uid}_${k}`), JSON.parse(JSON.stringify(doc))), 10000, "perfiles");
      pub[k] = ver;
    }
    for (const k of Object.keys(pub)) {
      if (now.has(k)) continue;
      await withTimeout(F.deleteDoc(F.doc(db, SHARED_PRESETS, `${uid}_${k}`)), 10000, "perfiles");
      delete pub[k];
    }
  } catch (e) {
    if (isDenied(e)) { sharedPresets.disabled = true; emit(); }
  } finally {
    try { localStorage.setItem(`${PUBF}:${uid}`, JSON.stringify(pub)); } catch { /* nada */ }
  }
  return true;
}
/** Perfiles de las demás personas. null = no se pudo leer (sin sesión, sin permiso o sin conexión). */
export async function listSharedProfiles(): Promise<SharedPreset[] | null> {
  if (!cloud.user) return null;
  try {
    const { db, F } = await load();
    const snap = await withTimeout(F.getDocs(F.collection(db, SHARED_PRESETS)), 12000, "perfiles");
    return snap.docs.map((d) => d.data() as SharedPreset).filter((x) => x.by !== cloud.user!.uid && x.kind === "profile");
  } catch {
    return null;
  }
}

// --- Telegram: la lista que sigue el programa de alertas (⭐ Favoritos / 💎 VIP del Escáner) -------
// Misma colección y mismo formato que el Escáner (tanoapp_favoritos): destinations = grupos a los que
// se manda la alerta ('common' = ⭐ Favoritos, 'aeg' / 'datagol' = 💎 VIP, 'vip' = VIP anterior).
// group / vipStrategy se completan como el Escáner, por compatibilidad.
export const TG_DESTS = ["common", "aeg", "datagol", "vip"] as const;
export type TgDest = (typeof TG_DESTS)[number];
export const TG_DEST_NAME: Record<TgDest, string> = { common: "⭐ Favoritos", aeg: "💎 VIP AEG", datagol: "💎 VIP dataGol", vip: "💎 VIP (sin estrategia)" };
export interface TgFav {
  id: string; home: string; away: string; league: string; kickoff: string; market: string;
  dests: TgDest[]; origen: string; guardadoPor: string; raw: Record<string, any>;
  /** perfil de betpractice desde el que se mandó (si vino de betpractice) */
  perfil?: string;
}
/** Grupos de un favorito, como los calcula el Escáner (también para lo guardado con el formato viejo). */
function tgDests(f: any): TgDest[] {
  if (Array.isArray(f?.destinations) && f.destinations.length) return TG_DESTS.filter((k) => f.destinations.includes(k));
  if (String(f?.group ?? "common").toLowerCase() === "vip") {
    const s = String(f?.vipStrategy ?? "").toLowerCase();
    if (s === "aegprueba") return [];
    return [s === "aeg" || s === "datagol" ? s : "vip"];
  }
  return ["common"];
}
function withTgDests(f: any, dests: TgDest[]) {
  const d = TG_DESTS.filter((k) => dests.includes(k));
  const vip = d.find((k) => k !== "common");
  return { ...f, destinations: d, group: d.includes("common") || !vip ? "common" : "vip", vipStrategy: vip && vip !== "vip" ? vip : null, updatedAt: Date.now() };
}
/** Lo que sigue el programa de alertas. null = sin permiso (hay que estar aprobado en el Escáner) o sin sesión. */
export async function listTelegramFavs(): Promise<TgFav[] | null> {
  if (!cloud.user) return null;
  try {
    const { db, F } = await load();
    const snap = await withTimeout(F.getDocs(F.collection(db, "tanoapp_favoritos")), 12000, "telegram");
    return snap.docs.map((d) => {
      const x = d.data() as any;
      return {
        id: d.id, home: x.home ?? x.fixture?.hn ?? "", away: x.away ?? x.fixture?.an ?? "", league: x.league ?? x.fixture?.ln ?? "",
        kickoff: x.kickoff ?? x.fixture?.iso ?? "", market: x.market ?? "", dests: tgDests(x),
        origen: x.origen === "betpractice" || (x.sources ?? []).includes("betpractice") ? "betpractice" : "Escáner",
        guardadoPor: x.guardadoPor ?? "", raw: x, perfil: x.perfil ?? undefined,
      };
    }).filter((x) => x.dests.length);
  } catch {
    return null;
  }
}
/** Cambia los grupos de un partido que ya sigue el programa (sin grupos = se quita del seguimiento). */
export async function setTelegramDests(id: string, dests: TgDest[]): Promise<"ok" | "denied" | "error"> {
  if (!cloud.user) return "denied";
  try {
    const { db, F } = await load();
    const ref = F.doc(db, "tanoapp_favoritos", id);
    if (!dests.length) { await withTimeout(F.deleteDoc(ref), 10000, "telegram"); return "ok"; }
    const cur = await F.getDoc(ref);
    if (!cur.exists()) return "error";
    const next = withTgDests(cur.data(), dests);
    await withTimeout(F.setDoc(ref, JSON.parse(JSON.stringify({ ...next, guardadoPor: cloud.user.email ?? "", actualizado: Date.now() }))), 10000, "telegram");
    return "ok";
  } catch (e: any) {
    return /permission/i.test(e?.code ?? e?.message ?? "") ? "denied" : "error";
  }
}

/** Manda (o actualiza) un partido al seguimiento de Telegram con los grupos elegidos; sin grupos, lo quita. */
export async function sendToTelegram(m: FollowInfo, dests: TgDest[]): Promise<"ok" | "denied" | "error"> {
  if (!cloud.user) return "denied";
  try {
    const { db, F } = await load();
    const exists = (await F.getDoc(F.doc(db, "tanoapp_favoritos", String(m.id)))).exists();
    if (exists) return await setTelegramDests(String(m.id), dests);
    if (!dests.length) return "ok";
    const r = await followInTelegram({ ...m, dests });
    return r === "created" || r === "exists" ? "ok" : r;
  } catch (e: any) {
    return /permission/i.test(e?.code ?? e?.message ?? "") ? "denied" : "error";
  }
}
