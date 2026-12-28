// Telemetria al software de mecanica: guarda en el telefono cada punto (GPS + motor) y cada
// evento, y los manda en lotes cuando hay internet. Si no hay senal quedan en cola y salen
// despues, en orden. Cada lote lleva un id: si se reenvia (se corto la respuesta) el servidor
// no lo duplica. El token del vehiculo lo da el superadmin; no va en el codigo.
//
// Muestreo tipo control de flota: en movimiento un punto cada 5 s, o antes si dobla (>= 20 grados)
// o recorrio 100 m; detenido, uno por minuto. Frenadas y aceleraciones bruscas se detectan
// con la velocidad de la camioneta (el GPS solo si falta) y se mandan como eventos.

import { crearManiobras, crearResumenFallas } from './maniobras.js';

export const URL_INGEST = 'https://mecanica.bsynk.com/api/telemetria/v1/ingest'; // tambien en la CSP de index.html
export const URL_VEHICULO = 'https://mecanica.bsynk.com/api/telemetria/v1/vehiculo';
const TOKEN_RE = /^tlm_[A-Za-z0-9_-]{32}$/;
const MAX_COLA = 200000;      // ~2 semanas de uso; despues se descarta lo mas viejo
const POR_LOTE = 500;
const CADA_MS = 10000;        // intento de envio: cada 10 s, para que el mapa del superadmin se vea en vivo
const VEHICULO_MS = 5 * 60e3; // limite, km y mantenimientos cargados en la web
const FALLAS_MS = 60000;      // resumen de fallas de lectura

// ---- cola local (IndexedDB aparte de la de viajes)
let dbp = null;
function db() {
  return (dbp ||= new Promise((res, rej) => {
    const r = indexedDB.open('s10tlm', 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore('cola', { keyPath: 'k', autoIncrement: true });   // { tipo: 'p'|'e', d }
      r.result.createObjectStore('lotes', { keyPath: 'lote' });                     // armados, esperando envio
    };
    r.onsuccess = () => res(r.result); r.onerror = () => { dbp = null; rej(r.error); };
  }));
}
function req(r) { return new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }
async function tx(stores, mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction(stores, mode); let out;
    Promise.resolve(fn(...[].concat(stores).map((s) => t.objectStore(s)))).then((v) => { out = v; }, rej);
    t.oncomplete = () => res(out); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
  });
}

const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : 'l' + Date.now().toString(36) + Math.random().toString(36).slice(2, 12));
const r1 = (v) => (v == null || !Number.isFinite(v) ? undefined : Math.round(v * 10) / 10);
const giro = (a, b) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };

// PIDs del ELM327 que tienen columna propia en el servidor; el resto va en "obd"
const PROPIOS = { 0x0C: 'rpm', 0x0D: 'vobd', 0x05: 'tmot', 0x04: 'carga', 0x2F: 'comb', 0x42: 'volt' };

export function crearTelemetria({ version, onEstado = () => {}, onVehiculo = () => {} } = {}) {
  const ls = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };
  const st = { activa: ls.get('tlmOn') === '1', token: ls.get('tlmToken') || '', pendientes: 0, ultimoEnvio: Number(ls.get('tlmUlt')) || null,
    error: null, enviando: false, esperaHasta: 0, reintentos: 0 };
  let motor = null, motorT = 0, ultPunto = null, ultGps = null, milPrev = null, obdSinGps = 0, avisoT = 0;
  const maniobras = crearManiobras(), fallas = crearResumenFallas();
  let fallasT = Date.now(), vehiculoT = 0;
  // lo ultimo que dijo la web, para mostrarlo tambien sin senal
  let vehiculo = (() => { try { return JSON.parse(ls.get('vehiculoWeb')); } catch { return null; } })();
  // codigos conocidos entre viajes: al conectar solo se avisan los que cambiaron desde la ultima vez
  let dtcPrev = (() => { try { const v = JSON.parse(ls.get('tlmDtc')); return Array.isArray(v) ? new Set(v) : null; } catch { return null; } })();

  const avisar = () => onEstado({ ...st, token: st.token ? st.token.slice(0, 8) + '…' : '' });
  async function contar() {
    try {
      const enLotes = (await tx('lotes', 'readonly', (l) => req(l.getAll()))).reduce((a, x) => a + x.puntos.length + x.eventos.length, 0);
      st.pendientes = enLotes + await tx('cola', 'readonly', (c) => req(c.count()));
    } catch {}
    avisar();
  }

  async function encolar(tipo, d) {
    try {
      await tx('cola', 'readwrite', (c) => { c.add({ tipo, d }); });
      st.pendientes++;
      if (Date.now() - avisoT > 2000) { avisoT = Date.now(); avisar(); }
      if (st.pendientes > MAX_COLA + 1000) await recortar();
    } catch {}
  }
  async function recortar() {
    await tx('cola', 'readwrite', async (c) => {
      const n = await req(c.count()); let sobra = n - MAX_COLA; if (sobra <= 0) return;
      const cur = c.openCursor();
      await new Promise((res) => { cur.onsuccess = () => { const x = cur.result; if (!x || sobra-- <= 0) return res(); x.delete(); x.continue(); }; cur.onerror = res; });
    });
    contar();
  }

  // ---- muestreo
  function motorFresco() { return motor && Date.now() - motorT < 10000 ? motor : null; }
  function punto(ts, gps) {
    const p = { t: ts };
    if (gps) Object.assign(p, { lat: Math.round(gps.lat * 1e6) / 1e6, lon: Math.round(gps.lon * 1e6) / 1e6, vel: r1(gps.vel), rumbo: gps.rumbo == null ? undefined : Math.round(gps.rumbo),
      prec: gps.prec == null ? undefined : Math.round(gps.prec), alt: gps.alt == null ? undefined : Math.round(gps.alt) });
    const m = motorFresco();
    if (m) {
      const obd = {};
      for (const [k, v] of Object.entries(m)) {
        const pid = Number(k); if (!Number.isFinite(pid) || typeof v !== 'number' || !Number.isFinite(v)) continue;
        if (PROPIOS[pid]) p[PROPIOS[pid]] = r1(v); else obd[pid.toString(16).toUpperCase().padStart(2, '0')] = Math.round(v * 1000) / 1000;
      }
      if (Object.keys(obd).length) p.obd = obd;
      if (m[0x0C] != null) p.motor = m[0x0C] > 300 ? 1 : 0;
    }
    return p;
  }

  function maniobra(e, pos) {
    if (e) encolar('e', { ...e, ...(pos ? { lat: pos.lat, lon: pos.lon } : {}) });
  }
  // velocidad de la camioneta, en cada lectura
  function velocidad(kmh, ts = Date.now()) {
    if (st.activa) maniobra(maniobras.obd(kmh, ts), ultGps && ts - ultGps.ts < 15000 ? ultGps : null);
  }

  // fallas de lectura y cortes: se mandan resumidos para verlos sin el telefono
  function registro(que, detalle) { if (st.activa) fallas.anotar(que, detalle); }
  function volcarFallas() {
    fallasT = Date.now();
    fallas.vaciar().forEach((x, i) => encolar('e', { t: fallasT + i, tipo: 'registro', codigo: x.codigo, det: x.det }));
  }

  function guardarVehiculo(v) {
    vehiculo = v; ls.set('vehiculoWeb', JSON.stringify(v)); onVehiculo(v);
  }
  async function leerVehiculo() {
    if (!st.activa || !TOKEN_RE.test(st.token)) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    vehiculoT = Date.now();
    const token = st.token, ctl = new AbortController(), to = setTimeout(() => ctl.abort(), 15000);
    try {
      const r = await fetch(`${URL_VEHICULO}?equipo=${encodeURIComponent(equipo)}`, { signal: ctl.signal, cache: 'no-store', credentials: 'omit', headers: { Authorization: `Bearer ${token}` } });
      if (token !== st.token) return;
      if (r.status === 401 || r.status === 409) return guardarVehiculo(null);
      const j = r.ok ? await r.json() : null;
      if (j?.ok) guardarVehiculo({ nombre: j.nombre, patente: j.patente, limite_velocidad: j.limite_velocidad, km: j.km, mantenimientos: j.mantenimientos || {}, leido: Date.now() });
    } catch {} finally { clearTimeout(to); } // sin senal: queda lo ultimo leido
  }

  // posicion del GPS de la tablet (cada fix, ~1 por segundo)
  function posicion(c, ts = Date.now()) {
    if (!st.activa || !c || !Number.isFinite(c.latitude)) return;
    const vel = c.speed != null && c.speed >= 0 ? c.speed * 3.6 : null;
    const g = { lat: c.latitude, lon: c.longitude, vel, rumbo: c.heading != null && !Number.isNaN(c.heading) && (vel ?? 0) > 3 ? c.heading : null, prec: c.accuracy, alt: c.altitude, ts };
    // maniobras bruscas: solo si falta la velocidad de la camioneta (ver maniobras.js)
    maniobra(maniobras.gps(vel, c.accuracy, ts), g);
    ultGps = g;
    if ((c.accuracy ?? 0) > 150) return; // fix muy malo: no se guarda como punto
    const mov = (vel ?? 0) >= 5;
    let guardar = !ultPunto;
    if (ultPunto) {
      const dt = ts - ultPunto.ts;
      if (mov) {
        const dist = Math.hypot((g.lat - ultPunto.lat) * 110540, (g.lon - ultPunto.lon) * 111320 * Math.cos(g.lat * Math.PI / 180));
        guardar = dt >= 5000 || (dt >= 1000 && (dist >= 100 || (g.rumbo != null && ultPunto.rumbo != null && giro(g.rumbo, ultPunto.rumbo) >= 20)));
      } else guardar = dt >= 60000 || (ultPunto.vel ?? 0) >= 5; // al detenerse se guarda el punto donde paro
    }
    if (guardar) { ultPunto = g; encolar('p', punto(ts, g)); }
  }

  // datos del motor (TripLogger) y eventos del registro de viaje
  function obd(trip, motivo) {
    if (!st.activa || !trip) return;
    const ts = Date.now();
    // solo cuenta como dato del motor si trae alguna lectura vigente (ver VIGENCIA en logger.js)
    if (trip.ultimo) { motor = Object.entries(trip.ultimo).some(([k, v]) => Number.isFinite(Number(k)) && typeof v === 'number') ? trip.ultimo : null; motorT = ts; }
    // sin GPS (o GPS apagado): igual se guarda el motor cada 10 s
    if ((!ultGps || ts - ultGps.ts > 15000) && motor && ts - obdSinGps >= 10000) { obdSinGps = ts; encolar('p', punto(ts, null)); }
    const pos = ultGps && ts - ultGps.ts < 15000 ? { lat: ultGps.lat, lon: ultGps.lon } : {};
    // codigos de falla: avisa los nuevos y los que se borraron. Solo con una lectura confirmada
    // (dtc_actual): dtc_inicio queda vacio tambien cuando el ECM no contesto.
    const dtc = trip.dtc_actual;
    if (Array.isArray(dtc)) {
      const ahora = new Set(dtc);
      const det = (c) => (/pend/.test(c) ? 'pendiente' : 'confirmado');
      for (const c of ahora) if (!dtcPrev || !dtcPrev.has(c)) encolar('e', { t: ts, tipo: 'dtc_nuevo', codigo: c.split(' ')[0], det: det(c), ...pos });
      if (dtcPrev) for (const c of dtcPrev) if (!ahora.has(c)) encolar('e', { t: ts, tipo: 'dtc_borrado', codigo: c.split(' ')[0], det: det(c), ...pos });
      dtcPrev = ahora; ls.set('tlmDtc', JSON.stringify([...ahora]));
    }
    const mil = trip.mil_actual;
    if (typeof mil === 'boolean' && mil !== milPrev) { if (milPrev !== null || mil) encolar('e', { t: ts, tipo: mil ? 'mil_on' : 'mil_off', ...pos }); milPrev = mil; }
    if (motivo && !/^Codigos cambiaron|^Testigo MIL/.test(motivo)) encolar('e', { t: ts, tipo: 'anomalia', det: String(motivo).slice(0, 480), ...pos });
  }
  function finViaje() { milPrev = null; motor = null; volcarFallas(); }

  // ---- envio
  async function armarLote() {
    return tx(['cola', 'lotes'], 'readwrite', async (c, l) => {
      const items = await req(c.getAll(null, POR_LOTE));
      if (!items.length) return null;
      const lote = { lote: uuid(), creado: Date.now(), puntos: items.filter((x) => x.tipo === 'p').map((x) => x.d), eventos: items.filter((x) => x.tipo === 'e').map((x) => x.d) };
      l.put(lote);
      c.delete(IDBKeyRange.bound(items[0].k, items.at(-1).k));
      return lote;
    });
  }
  // identifica esta instalacion: el token queda atado al primer celular que lo usa
  let equipo = ls.get('tlmEquipo');
  if (!equipo) { equipo = uuid(); ls.set('tlmEquipo', equipo); }
  async function cuerpo(lote) {
    const json = JSON.stringify({ v: 1, lote: lote.lote, enviado: Date.now(), disp: { app: 's10diag', ver: version, equipo }, puntos: lote.puntos, eventos: lote.eventos });
    if (typeof CompressionStream === 'function') {
      try { return { body: await new Response(new Blob([json]).stream().pipeThrough(new CompressionStream('gzip'))).blob(), gzip: true }; } catch {}
    }
    return { body: json, gzip: false };
  }
  async function enviar(forzar = false) {
    if (st.enviando || !st.activa || !TOKEN_RE.test(st.token)) return;
    if (!forzar && Date.now() < st.esperaHasta) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    st.enviando = true; avisar();
    try {
      for (let vueltas = 0; vueltas < 20; vueltas++) {
        let lote = (await tx('lotes', 'readonly', (l) => req(l.getAll(null, 1))))[0];
        if (!lote) lote = await armarLote();
        if (!lote) break;
        const { body, gzip } = await cuerpo(lote);
        const ctl = new AbortController(), to = setTimeout(() => ctl.abort(), 30000);
        let r;
        try {
          r = await fetch(URL_INGEST, { method: 'POST', body, signal: ctl.signal, cache: 'no-store', credentials: 'omit',
            headers: { Authorization: `Bearer ${st.token}`, 'Content-Type': 'application/json', ...(gzip ? { 'Content-Encoding': 'gzip' } : {}) } });
        } finally { clearTimeout(to); }
        if (r.ok || r.status === 400) {
          // 400 = el servidor no acepta ese lote (formato): no se reintenta para no trabar la cola
          await tx('lotes', 'readwrite', (l) => { l.delete(lote.lote); });
          st.error = r.ok ? null : 'El servidor rechazó un lote por formato'; st.reintentos = 0;
          if (r.ok) { st.ultimoEnvio = Date.now(); ls.set('tlmUlt', String(st.ultimoEnvio)); }
          continue;
        }
        if (r.status === 413) { // demasiado grande: se parte en dos
          await tx('lotes', 'readwrite', (l) => {
            const m = Math.ceil(lote.puntos.length / 2);
            l.delete(lote.lote);
            l.put({ ...lote, lote: uuid(), puntos: lote.puntos.slice(0, m) });
            l.put({ ...lote, lote: uuid(), puntos: lote.puntos.slice(m), eventos: [] });
          });
          continue;
        }
        if (r.status === 401) { st.error = 'Token inválido o vehículo desactivado: pedí un token nuevo en el software de mecánica'; st.esperaHasta = Date.now() + 10 * 60e3; break; }
        if (r.status === 409) { st.error = 'Este token ya está vinculado a otro celular: pedí uno nuevo en el software de mecánica'; st.esperaHasta = Date.now() + 10 * 60e3; break; }
        throw new Error(`el servidor respondió ${r.status}`);
      }
    } catch (e) {
      st.reintentos++;
      st.error = navigator.onLine === false ? null : `Sin envío (${e.name === 'AbortError' ? 'tardó demasiado' : e.message || 'sin conexión'}); se reintenta solo`;
      // sin senal (no hubo respuesta): se prueba cada 30 s como mucho, para mandar apenas vuelve.
      // Si el servidor contesto con un error, se le da mas aire.
      const sinRespuesta = e.name === 'AbortError' || e.name === 'TypeError';
      st.esperaHasta = Date.now() + Math.min(sinRespuesta ? 30e3 : 10 * 60e3, CADA_MS * 2 ** Math.min(st.reintentos, 5));
    } finally { st.enviando = false; await contar(); }
  }

  const timer = setInterval(() => {
    if (Date.now() - fallasT >= FALLAS_MS) volcarFallas();
    if (Date.now() - vehiculoT >= VEHICULO_MS) leerVehiculo();
    enviar();
  }, CADA_MS);
  if (typeof window !== 'undefined') window.addEventListener('online', () => { st.esperaHasta = 0; enviar(); leerVehiculo(); });
  contar();
  leerVehiculo();

  return {
    posicion, obd, velocidad, registro, finViaje, leerVehiculo, vehiculo: () => vehiculo, enviar: () => enviar(true),
    configurar({ activa, token } = {}) {
      if (token !== undefined) {
        const nuevo = String(token).trim();
        if (nuevo !== st.token) guardarVehiculo(null); // el dato guardado era de otro movil
        st.token = nuevo; ls.set('tlmToken', st.token); st.error = null; st.esperaHasta = 0;
      }
      if (activa !== undefined) { st.activa = !!activa; ls.set('tlmOn', st.activa ? '1' : '0'); }
      if (st.activa && st.token && !TOKEN_RE.test(st.token)) st.error = 'El token no tiene el formato correcto (empieza con tlm_)';
      avisar(); if (st.activa) { enviar(true); leerVehiculo(); }
    },
    estado: () => ({ ...st }),
    detener() { clearInterval(timer); },
  };
}
