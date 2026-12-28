// Registro de viaje: lee en loop los sensores de 5 V + contexto, detecta anomalias,
// guarda en el telefono (IndexedDB, solo local) un resumen por viaje y el detalle
// alrededor de cada evento. Solo lectura: todo pasa por Diag.q -> assertSafe.
import { probarOdometro, ODO_KEY } from './odometro.js';
import { crearNivel, litrosHora, consumoReciente } from './combustible.js';
import { ALL, readAny, readVelRpm, supportedSet, extraPids, pidName, readPidAny, readDid, didName, didHint } from './extra.js';
import { parseFrames, dtcStr } from './elm.js';

const RING = 60;          // muestras guardadas antes de cada evento (~70 s: cubre el intervalo de revision de codigos)
const AFTER = 10;         // muestras guardadas despues
const MAX_EVENTS = 60;    // por viaje
const DTC_EVERY_MS = 20000; // revision de codigos y testigo

// ---- almacenamiento local (IndexedDB). No sale del telefono.
// 'trips': resumen y eventos de cada viaje. 'filas': grabacion continua, en bloques de ~1 min
// (clave "<id del viaje>#<nro de bloque>") para no reescribir todo el viaje en cada guardado.
const KEEP_TRIPS_ROWS = 40; // viajes con grabacion continua que se conservan (~0,4 MB por hora)
let dbp = null;
function db() {
  return (dbp ||= new Promise((res, rej) => {
    const r = indexedDB.open('s10diag', 2);
    r.onupgradeneeded = () => {
      if (!r.result.objectStoreNames.contains('trips')) r.result.createObjectStore('trips', { keyPath: 'id' });
      if (!r.result.objectStoreNames.contains('filas')) r.result.createObjectStore('filas', { keyPath: 'k' });
    };
    r.onsuccess = () => res(r.result); r.onerror = () => { dbp = null; rej(r.error); };
  }));
}
async function tx(mode, fn, store = 'trips') {
  const d = await db();
  return new Promise((res, rej) => { const t = d.transaction(store, mode); const out = fn(t.objectStore(store)); t.oncomplete = () => res(out.result ?? out); t.onerror = () => rej(t.error); });
}
export const saveTrip = (trip) => tx('readwrite', (s) => s.put(trip));
export const listTrips = () => tx('readonly', (s) => s.getAll());
export async function clearTrips() { await tx('readwrite', (s) => s.clear()); await tx('readwrite', (s) => s.clear(), 'filas'); }
const saveRows = (id, n, filas) => tx('readwrite', (s) => s.put({ k: `${id}#${String(n).padStart(5, '0')}`, filas }), 'filas');
export const tripRows = async (id) => (await tx('readonly', (s) => s.getAll(IDBKeyRange.bound(id + '#', id + '#\uffff')), 'filas')).flatMap((b) => b.filas);
async function pruneRows() {
  const ids = (await listTrips()).map((t) => t.id).sort().reverse().slice(KEEP_TRIPS_ROWS);
  for (const id of ids) await tx('readwrite', (s) => s.delete(IDBKeyRange.bound(id + '#', id + '#\uffff')), 'filas');
}

// Devuelve null si el ECM no contesto al modo 03: un fallo de lectura no es "codigos borrados".
async function readDtcs(diag) {
  const out = []; let got = false;
  for (const [mode, tag] of [['03', ''], ['07', ' (pend)']]) {
    const resp = parseInt(mode, 16) + 0x40;
    for (const msgs of Object.values(await diag.q(mode, 4000))) for (const m of msgs) if (m[0] === resp) {
      if (mode === '03') got = true;
      const d = m.slice(2); for (let i = 0; i + 1 < d.length; i += 2) if (d[i] || d[i + 1]) out.push(dtcStr(d[i], d[i + 1]) + tag);
    }
  }
  return got ? out.sort() : null;
}
async function readMil(diag) {
  for (const msgs of Object.values(await diag.q('0101'))) for (const m of msgs) if (m[0] === 0x41 && m[1] === 1) return !!(m[2] & 0x80);
  return null;
}

// Reglas de anomalia. Ajustadas con viajes reales de la S10 para no confundir conducir con fallas:
// - un PID que no contesta una vez es un corte del Bluetooth, no del sensor: se marca a la 2da seguida;
// - pedal D/E: solo con el pedal D quieto y si el desacuerdo se repite 2 lecturas (se leen a ~0,1 s);
// - saltos de MAP o rail solo cuentan con el pie quieto (al soltar o cambiar de marcha caen normalmente);
// - con la mariposa cerrada (apagado del motor) el MAP cae a vacio: no es falla;
// - RPM desconocida (null) no se toma como "motor parado".
export function anomalies(s, prev, baro, cur, miss) {
  const a = [];
  for (const [p, v] of Object.entries(s)) {
    const tope = +p === 0x0C || +p === 0x0D ? 6 : 2;
    if (v === null) { miss[p] = (miss[p] || 0) + 1; if (miss[p] === tope) a.push(`${ALL[p][0]} sin respuesta (${tope} lecturas seguidas)`); } else miss[p] = 0;
  }
  const rpm = s[0x0C], mariposa = cur[0x6A] ?? 100;
  const d = s[0x49], e = s[0x4A], pd = prev ? prev[0x49] : null, pe = prev ? prev[0x4A] : null;
  const pieQuieto = d != null && pd != null && Math.abs(d - pd) < 2;
  // desfase D/E: con el pedal D quieto y repetido en 2 lecturas seguidas (no es un desfase de tiempo)
  if (pieQuieto && e != null && Math.abs(e - d / 2) > 6) { miss.pedal = (miss.pedal || 0) + 1; if (miss.pedal === 2) a.push(`Pedal D ${d}% / E ${e}% no concuerdan (pie quieto, 2 lecturas)`); } else if (d != null && e != null) miss.pedal = 0;
  if (d != null && (d < 3 || d > 97)) a.push(`Pedal D en extremo (${d}%)`);
  if (e != null && (e < 1 || e > 97)) a.push(`Pedal E en extremo (${e}%)`);
  const map = s[0x0B];
  // solo con la mariposa abierta (contacto puesto sin arrancar); al apagar el motor la mariposa cierra
  if (map != null && baro && rpm === 0 && (cur[0x0D] ?? 0) === 0 && mariposa > 50 && Math.abs(map - baro) > 10) a.push(`MAP ${map} vs baro ${baro} con motor parado`);
  // > 600 rpm: al apagar el motor las RPM caen por debajo del ralenti y el MAP baja a vacio
  // 2 lecturas seguidas: al apagar el motor la mariposa cierra y el MAP cae a vacio un instante
  // (la mariposa se lee cada varias vueltas y puede figurar abierta todavia)
  if (map != null && rpm != null && rpm > 600 && mariposa > 10 && map < 40) { miss.mapLow = (miss.mapLow || 0) + 1; if (miss.mapLow === 2) a.push(`MAP muy bajo (${map} kPa) en marcha, 2 lecturas`); } else if (map != null) miss.mapLow = 0;
  const rail = s[0x23];
  if (rail != null && rpm != null && rpm > 600 && mariposa > 10 && rail < 15000) a.push(`Presion rail baja (${rail} kPa) en marcha`);
  // solo caidas: una subida brusca de MAP/rail con el pie quieto es el turbo cargando, no una falla.
  // La primera lectura baja queda pendiente y se avisa si la siguiente del mismo dato la repite.
  const caidas = (miss.caidas ||= {});
  for (const [p, lim] of [[0x0B, 60], [0x23, 60000]]) {
    if (s[p] == null) continue;
    const antes = caidas[p]; delete caidas[p];
    if (!pieQuieto || mariposa <= 10) continue;
    if (antes != null) { if (antes - s[p] > lim) a.push(`Caida en ${ALL[p][0]} con el pie quieto: ${antes} -> ${s[p]} (2 lecturas)`); }
    else if (prev && prev[p] != null && prev[p] - s[p] > lim) caidas[p] = prev[p];
  }
  return a;
}

// Velocidad y RPM se leen en cada paso (cada ~0,5 s). En el mismo paso va UN turno de lo demas:
// los turnos se reparten asi los datos del tablero no frenan a la velocidad.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// El pedal va en el mismo turno que MAP y rail: las reglas de caida comparan con el pie quieto.
export const TURNOS = [[0x0B, 0x49], [0x10, 0x04], [0x23, 0x49], [0x0B, 0x49], [0x10, 0x04], [0x49, 0x4A]];
export const SLOW = [0x05, 0x42, 0x2F, 0x6A, 0x33, 0x5E];
const CADA_NIVEL = 6; // quieta, el nivel de gasoil se pide seguido (~3 s)
const CADA_NIVEL_MARCHA = 40; // en marcha se sigue leyendo cada ~20 s: se graba, pero no entra al filtro
const REF5V_DID = 0x20D9, CADA_REF5V = 10, CAIDA_REF5V = 5; // referencia de 5 V del ECM (GM 2220D9), cada ~5 s
const SIN_MOTOR_PASOS = 6, SIN_MOTOR_MS = 3000; // motor parado: solo se pregunta si arranco
const CADA_LENTO = 3, CADA_EXTRA = 8; // cada tantos pasos: un dato lento / un PID extra o de GM
export const CADA_MS = 500;
const HUECO_KM_MS = 30000; // hueco maximo entre dos velocidades para sumar distancia
// Un pedido sin respuesta no borra el dato en pantalla: se mantiene el ultimo bueno hasta esta
// antiguedad. Pasado ese tiempo se muestra "sin dato" (y no se manda como actual a la telemetria).
export const VIGENCIA = { rapido: 8000, lento: 45000 };
const median = (a) => { if (!a.length) return null; const b = [...a].sort((x, y) => x - y); return b[Math.floor(b.length / 2)]; };

export class TripLogger {
  constructor(diag, ui, opts = {}) { this.diag = diag; this.ui = ui; this.stop = false; this.dids = opts.dids || []; this.reconnect = opts.reconnect; this.onLink = opts.onLink || (() => {}); this.onRapido = opts.onRapido || (() => {}); this.cadaMs = opts.cadaMs ?? CADA_MS; this.nivel = opts.nivel || crearNivel(); this.onNivel = opts.onNivel || (() => {}); this.onKm = opts.onKm || (() => {}); this.onBitacora = opts.onBitacora || (() => {}); this.vigencia = opts.vigencia || VIGENCIA; this.version = opts.version; this.kmWeb = opts.kmWeb ?? null; this.probarOdo = opts.odometro !== false; }
  async run() {
    const sup = supportedSet(this.diag);
    const turnos = TURNOS.map((g) => g.filter((p) => sup.has(p))).filter((g) => g.length);
    const slow = SLOW.filter((p) => sup.has(p));
    const rotan = slow.filter((p) => p !== 0x2F); // el nivel va aparte, solo con la camioneta quieta
    const pids = [...new Set([0x0C, 0x0D, ...turnos.flat(), ...slow])].filter((p) => sup.has(p));
    // grabacion continua: ademas, los PIDs que el ECM ofrezca y los PIDs GM (22) encontrados con
    // "Explorar". Van de a uno y cada varios pasos: no hacen falta para el tablero.
    const extra = [...extraPids(this.diag, pids).map((p) => ({ k: 'p' + p, name: pidName(p), read: () => readPidAny(this.diag, p) })),
      ...[...new Set([...(this.dids || []), REF5V_DID])].map((d) => ({ k: 'd' + d, name: didName(d), read: () => readDid(this.diag, d) }))];
    const cols = [...pids.map((p) => ALL[p][0]), ...extra.map((x) => x.name), 'Tension adaptador (ATRV)'];
    const t0 = Date.now();
    const trip = { id: new Date(t0).toISOString(), inicio: new Date(t0).toISOString(), pids: pids.map((p) => ALL[p][0]),
      muestras: 0, columnas: ['ms', ...pids.map((p) => ALL[p][0])], stats: {}, eventos: [], dtc_inicio: [], dtc_fin: [], mil_inicio: null, mil_fin: null,
      km: 0, litros: 0, nivel_inicio: null, nivel_fin: null, cargas: [], ultimo: {}, columnas_filas: ['ms', ...cols], filas: 0, version: this.version };
    await pruneRows().catch(() => {});
    const xv = {};
    let rows = [], block = 0, rv = null;
    const flushRows = async () => { if (!rows.length) return; const r = rows; rows = []; trip.filas += r.length; await saveRows(trip.id, block++, r).catch(() => {}); };
    const pushRow = (vals, now) => rows.push([now - t0, ...pids.map((p) => vals[p] ?? null), ...extra.map((x) => xv[x.k] ?? null), rv]);
    const ring = []; let prev = null, pend = []; let lastSave = Date.now();
    const cur = {}; // ultimo valor conocido de cada PID
    const miss = {}; // lecturas sin respuesta seguidas por PID
    const visto = {}; // cuando se leyo bien por ultima vez
    const anotar = (vals) => { const t = Date.now(); for (const [p, v] of Object.entries(vals)) if (v !== null) { cur[p] = v; visto[p] = t; } };
    const vencer = () => { const t = Date.now(); for (const p of pids) if (cur[p] != null && t - visto[p] > (p === 0x0D || p === 0x0C || TURNOS.flat().includes(p) ? this.vigencia.rapido : this.vigencia.lento)) cur[p] = null; };

    // velocidad y RPM: cada vez que llegan suman distancia y actualizan el velocimetro
    let lastSpeed = null, lastSpeedT = 0, ritmo = { n: 0, max: 0, desde: Date.now() };
    const fresh = {};
    let sinMotor = 0;
    const rapidas = async () => {
      if (this.stop) return;
      // con el motor parado solo se pregunta por las RPM
      const r = sinMotor >= SIN_MOTOR_PASOS ? { 0x0C: await readAny(this.diag, 0x0C), 0x0D: null } : await readVelRpm(this.diag), now = Date.now();
      if (r[0x0D] === 255) r[0x0D] = null; // valor invalido que manda el ECM al cortar contacto
      for (const p of [0x0D, 0x0C]) {
        fresh[p] = r[p];
        if (r[p] !== null) { anotar({ [p]: r[p] }); this.onRapido(p, r[p], now); }
      }
      const v = r[0x0D];
      const parado = !(r[0x0C] > 0) && !(v > 0);
      if (!parado && sinMotor >= SIN_MOTOR_PASOS) this.onBitacora('MOTOR', 'arranco: vuelve la lectura completa');
      sinMotor = parado ? sinMotor + 1 : 0;
      if (sinMotor === SIN_MOTOR_PASOS) this.onBitacora('MOTOR', 'parado o sin respuesta: solo se consultan las RPM');
      if (sinMotor < SIN_MOTOR_PASOS) this.nivel.velocidad(v); // en la espera no se sabe la velocidad y no se corta la parada
      if (v === null) return;
      const dt = now - lastSpeedT;
      if (lastSpeed != null && dt < HUECO_KM_MS) {
        const km = ((v + lastSpeed) / 2) * dt / 3600000;
        trip.km += km; this.onKm(km);
        ritmo.n++; ritmo.max = Math.max(ritmo.max, dt);
      }
      lastSpeed = v; lastSpeedT = now;
    };
    const leer = async (p) => { const v = await readAny(this.diag, p); fresh[p] = v; return v; };

    trip.dtc_inicio = (await readDtcs(this.diag).catch(() => null)) ?? []; trip.mil_inicio = await readMil(this.diag).catch(() => null);
    let lastDtc = trip.dtc_inicio.join(','), lastMil = trip.mil_inicio, nextDtc = Date.now() + DTC_EVERY_MS;
    let mudas = 0; // pasos seguidos sin que la camioneta conteste nada
    try {
      this.diag.st = 'ATST32'; await this.diag.e.cmd('ATST32'); // espera maxima corta: el ECM contesta en < 50 ms
      await this.diag.probarRapido?.();
      for (const p of slow) anotar({ [p]: await readAny(this.diag, p) });
    } catch {} // si fallo, el bucle reconecta
    // una sola vez por conexion: que contesta la camioneta si se le pide el odometro
    const odo = this.probarOdo ? await probarOdometro(this.diag, { kmWeb: this.kmWeb, sup, anotar: (d) => this.onBitacora('ODOMETRO', d) }) : null;
    if (odo) trip.odometro = odo;
    this.onBitacora('LECTURA', `respuesta unica: ${this.diag.rapido ? 'si' : 'no'}, velocidad y RPM juntas: ${this.diag.doble ? 'si' : 'no'}`);
    const baro = cur[0x33] ?? null;
    // el mismo motivo (sin contar los numeros) dentro de 30 s no se repite
    let lastEvKey = '', lastEvT = 0;
    const event = (motivo) => {
      if (trip.eventos.length >= MAX_EVENTS) return;
      const key = motivo.replace(/[\d.,-]+/g, '#');
      if (key === lastEvKey && Date.now() - lastEvT < 30000) return;
      lastEvKey = key; lastEvT = Date.now();
      const ev = { t: new Date().toISOString(), seg: Math.round((Date.now() - t0) / 1000), motivo, antes: ring.slice(), despues: [] };
      trip.eventos.push(ev); pend.push(ev); this.ui(trip, motivo);
    };
    const ref = { v: null, base: [] };
    const leerRef = async () => {
      const v = await readDid(this.diag, REF5V_DID);
      ref.v = typeof v === 'number' ? v : null;
      if (ref.v == null) return;
      xv['d' + REF5V_DID] = ref.v;
      if (ref.base.length < 5) { ref.base.push(ref.v); return; }
      const base = median(ref.base);
      if (ref.v <= base - CAIDA_REF5V) event(`Posible caida de referencia 5 V: ${didName(REF5V_DID)} ${base} -> ${ref.v} (~${(ref.v * 5 / 255).toFixed(2)} V)`);
    };
    // lo que ve el tablero y la telemetria: el nivel de gasoil filtrado, no el que salta
    // 0xC02F: nivel sin filtrar; REF5V_DID: valor crudo de la referencia. Los dos viajan al servidor.
    const publicar = () => { const hay = Object.values(cur).some((v) => v != null);
      trip.ultimo = { ...cur, baro, 0x2F: hay ? this.nivel.valor() : null, 0xC02F: cur[0x2F] ?? null, [REF5V_DID]: hay ? ref.v : null, [ODO_KEY]: hay ? odo?.km ?? null : null }; trip.velT = visto[0x0D]; this.ui(trip); };
    let fallos = 0, lowV = false, keyOff = false, paso = 0, ti = 0, si = 0, xi = 0, nextRv = 0, ultFila = 0, ultComb = Date.now();
    while (!this.stop) {
      // En segundo plano (p.ej. WhatsApp) se pausa la lectura; al volver se sigue.
      if (typeof document !== 'undefined' && document.hidden) {
        trip.pausas = (trip.pausas || 0) + 1;
        this.onBitacora('APP', 'quedo en segundo plano: lectura en pausa');
        while (document.hidden && !this.stop) await sleep(400);
        this.onBitacora('APP', 'volvio a la pantalla');
        continue;
      }
      const inicio = Date.now();
      for (const k of Object.keys(fresh)) delete fresh[k];
      try {
        await rapidas();
        paso++;
        if (sinMotor < SIN_MOTOR_PASOS) {
          if (paso % CADA_EXTRA === 0 && extra.length) { const x = extra[xi++ % extra.length]; if (x.k !== 'd' + REF5V_DID) { const v = await x.read(); if (v != null) xv[x.k] = v; } }
          else if (paso % CADA_LENTO === 0 && rotan.length) await leer(rotan[si++ % rotan.length]);
          else if (turnos.length) for (const p of turnos[ti++ % turnos.length]) await leer(p);
          if (slow.includes(0x2F) && (cur[0x0D] === 0 ? paso % CADA_NIVEL === 1 : paso % CADA_NIVEL_MARCHA === 1)) await leer(0x2F);
          if (paso % CADA_REF5V === 2 && !this.stop) await leerRef();
        }
        if (Date.now() > nextRv && !this.stop) { nextRv = Date.now() + 10000; const v = parseFloat(String((await this.diag.e.cmd('ATRV')).join(''))); rv = Number.isFinite(v) ? v : null; }
        if (fallos) { fallos = 0; this.onLink(true); }
      } catch (e) {
        // Corte del Bluetooth o adaptador colgado: se guarda lo grabado, se reconecta y se
        // reconfigura. No se abandona el viaje: se insiste hasta que vuelva o se toque Detener.
        if (this.stop) break;
        fallos++;
        if (fallos === 1) this.onBitacora('CORTE', String((e && e.message) || e));
        await flushRows(); await saveTrip(trip).catch(() => {});
        this.onLink(false);
        vencer(); publicar();
        await sleep(Math.min(1000 * fallos, 8000));
        if (this.stop) break;
        try { await this.reconnect?.(); await this.diag.setup?.(); } catch (e2) { this.onBitacora('RECONEXION', String((e2 && e2.message) || e2)); }
        continue;
      }
      if (this.stop) break;
      // Contacto cortado: tension del modulo < 5 V o nada contesta. El ECM sigue respondiendo unos
      // segundos mientras se apaga, con valores que no sirven para alarmas, estadisticas ni codigos.
      if (fresh[0x42] != null) lowV = fresh[0x42] < 5;
      const mudo = Object.values(fresh).every((x) => x === null);
      keyOff = lowV || mudo;
      mudas = mudo ? mudas + 1 : 0;
      const now = Date.now();
      if (keyOff) {
        trip.contacto_cortado = (trip.contacto_cortado || 0) + 1;
        if (now - ultFila >= 1000) { ultFila = now; pushRow({ ...cur, ...fresh }, now); } // se graba igual (sirve ver como se apagan los sensores)
        vencer(); publicar(); ultComb = now; lastSpeed = null;
        // nada contesta: contacto cortado o adaptador reiniciado. Reconfigurarlo no molesta al auto.
        if (mudas === 3 || (mudas && mudas % 15 === 0)) { try { await this.diag.setup?.(); } catch {} }
        await sleep(Math.max(0, this.cadaMs - (Date.now() - inicio)));
        continue;
      }
      anotar(fresh); vencer();
      trip.muestras++;
      // gasoil: consumo con el aire y la carga; nivel solo con la camioneta quieta
      const lh = litrosHora({ rpm: cur[0x0C], carga: cur[0x04], maf: cur[0x10], map: cur[0x0B], kmh: cur[0x0D], directo: cur[0x5E] });
      if (lh != null && now - ultComb < HUECO_KM_MS) trip.litros += lh * (now - ultComb) / 3600000;
      ultComb = now;
      if (fresh[0x2F] != null && cur[0x0D] === 0) {
        const r = this.nivel.muestra(fresh[0x2F], now);
        if (r?.carga) { trip.cargas.push({ t: new Date(now).toISOString(), de: Math.round(r.carga[0]), a: Math.round(r.carga[1]) }); this.onBitacora('CARGA', `gasoil ${Math.round(r.carga[0])}% -> ${Math.round(r.carga[1])}%`); }
        if (this.nivel.confirmado() != null) this.onNivel(this.nivel.confirmado());
      }
      trip.nivel_inicio ??= this.nivel.valor(); trip.nivel_fin = this.nivel.valor() ?? trip.nivel_fin;
      for (const [p, val] of Object.entries(fresh)) { const st = (trip.stats[ALL[p][0]] ||= { min: null, max: null, sin_resp: 0 });
        if (val === null) st.sin_resp++; else { st.min = st.min === null ? val : Math.min(st.min, val); st.max = st.max === null ? val : Math.max(st.max, val); } }
      // una fila por segundo alcanza para revisar despues
      if (now - ultFila >= 1000) {
        ultFila = now;
        const row = [now - t0, ...pids.map((p) => cur[p] ?? null)];
        pushRow(cur, now);
        for (const ev of pend) ev.despues.push(row);
        pend = pend.filter((ev) => ev.despues.length < AFTER);
        ring.push(row); if (ring.length > RING) ring.shift();
      }
      // "sin respuesta" solo cuenta para lo leido en este paso
      const an = anomalies(fresh, prev, baro, cur, miss);
      if (an.length) event(an.join('; '));
      prev = { ...cur };
      if (now - ritmo.desde >= 60000) {
        if (ritmo.n) this.onBitacora('RITMO', `velocidad cada ${Math.round((now - ritmo.desde) / ritmo.n)} ms (peor ${ritmo.max} ms)`);
        ritmo = { n: 0, max: 0, desde: now };
      }
      publicar();
      if (now > nextDtc) {
        nextDtc = now + DTC_EVERY_MS;
        try {
          const dt = await readDtcs(this.diag); await rapidas(); const mil = await readMil(this.diag);
          if (dt !== null && dt.join(',') !== lastDtc) event(`Codigos cambiaron: [${lastDtc}] -> [${dt.join(',')}]`);
          if (mil !== null && mil !== lastMil) event(`Testigo MIL ${mil ? 'ENCENDIO' : 'se apago'}`);
          if (dt !== null) { lastDtc = dt.join(','); trip.dtc_actual = dt; }
          if (mil !== null) { lastMil = mil; trip.mil_actual = mil; }
        } catch {} // si fue un corte, el proximo paso reconecta
      }
      if (now - lastSave > 30000) { trip.fin = new Date().toISOString(); await flushRows(); await saveTrip(trip).catch(() => {}); lastSave = now; }
      await sleep(Math.max(0, (sinMotor < SIN_MOTOR_PASOS ? this.cadaMs : SIN_MOTOR_MS) - (Date.now() - inicio)));
    }
    // con el contacto cortado el ECM contesta "sin codigos" y testigo apagado aunque no sea asi:
    // en ese caso valen los ultimos leidos con el contacto puesto
    const known = trip.dtc_actual || trip.dtc_inicio, knownMil = trip.mil_actual ?? trip.mil_inicio;
    if (keyOff) { trip.dtc_fin = known; trip.mil_fin = knownMil; }
    else { trip.dtc_fin = (await readDtcs(this.diag).catch(() => null)) ?? known; trip.mil_fin = (await readMil(this.diag).catch(() => null)) ?? knownMil; }
    this.diag.st = null; await this.diag.e?.cmd('ATST96').catch(() => {});
    trip.fin = new Date().toISOString(); trip.duracion_min = Math.round((Date.now() - t0) / 600) / 100;
    trip.km = Math.round(trip.km * 100) / 100; trip.litros = Math.round(trip.litros * 100) / 100;
    await flushRows();
    await saveTrip(trip);
    return trip;
  }
}

// Resumen de viajes guardados: km, litros estimados y consumo de los ultimos dias.
export function fuelSummary(trips, ahora = Date.now()) {
  const km = trips.reduce((a, t) => a + (t.km || 0), 0), litros = trips.reduce((a, t) => a + (t.litros || 0), 0);
  return { km: Math.round(km * 10) / 10, litros: Math.round(litros * 10) / 10, viajes: trips.length, l100: consumoReciente(trips, ahora) };
}

export function tripsText(trips) {
  const f = fuelSummary(trips);
  const head = `RESUMEN: ${f.viajes} viajes, ${f.km} km, ~${f.litros} L estimados -> ${f.l100 ? f.l100.toFixed(1) : 'faltan km (min 20 en 7 dias)'} L/100km\n\n`;
  return head + trips.sort((a, b) => a.id.localeCompare(b.id)).map((t) => [
    `=== VIAJE ${t.inicio} (${t.duracion_min ?? '?'} min, ${t.muestras} muestras) ===`,
    `Km: ${t.km ?? '?'} | Litros estimados: ${t.litros ?? '?'} | Nivel tanque inicio ${t.nivel_inicio ?? '?'}% fin ${t.nivel_fin ?? '?'}%`,
    `Codigos inicio: ${t.dtc_inicio.join(', ') || '-'} | fin: ${(t.dtc_fin || []).join(', ') || '-'} | MIL inicio ${t.mil_inicio ? 'ON' : 'off'} fin ${t.mil_fin ? 'ON' : 'off'}`,
    ...Object.entries(t.stats).map(([k, s]) => `  ${k}: min ${s.min ?? '-'} max ${s.max ?? '-'}${s.sin_resp ? ` (${s.sin_resp} sin resp.)` : ''}`),
    `Eventos: ${t.eventos.length}`,
    ...t.eventos.map((e) => `  [+${e.seg}s ${e.t}] ${e.motivo}\n    columnas: ${(t.columnas || []).join('|')}\n    antes: ${JSON.stringify(e.antes)}\n    despues: ${JSON.stringify(e.despues)}`),
  ].join('\n')).join('\n\n');
}

// CSV de la grabacion continua: separador ';' y coma decimal (abre bien en Excel en castellano).
const local = (ms) => { const d = new Date(ms), z = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())} ${z(d.getHours())}:${z(d.getMinutes())}:${z(d.getSeconds())}`; };
export async function tripsCsv(trips) {
  const ts = [...trips].filter((t) => t.columnas_filas).sort((a, b) => a.id.localeCompare(b.id));
  const cols = []; for (const t of ts) for (const c of t.columnas_filas.slice(1)) if (!cols.includes(c)) cols.push(c);
  const cell = (v) => (v == null ? '' : typeof v === 'number' ? String(v).replace('.', ',') : String(v).replace(/[;\n"]/g, ' '));
  const out = ['\ufeff' + ['viaje', 'hora', 'seg', ...cols].join(';')];
  let n = 0;
  for (const t of ts) {
    const idx = cols.map((c) => t.columnas_filas.indexOf(c)), t0 = Date.parse(t.inicio);
    for (const r of await tripRows(t.id)) {
      out.push([local(t0).slice(0, 16), local(t0 + r[0]).slice(11), cell(Math.round(r[0] / 100) / 10),
        ...idx.map((i) => (i < 0 ? '' : cell(r[i])))].join(';'));
      n++;
    }
  }
  return { csv: out.join('\n'), filas: n, viajes: ts.length };
}

// ---- Identificar PIDs GM: compara cada PID GM grabado con los datos OBD estandar del mismo
// momento (RPM, temperaturas, presiones, pedal...). Si sigue a uno casi exactamente (r >= 0,95),
// es el mismo dato con otra escala: se informa la conversion (valor = bruto x a + b).
const pearson = (xs, ys) => {
  const n = xs.length; if (n < 20) return null;
  let sx = 0, sy = 0; for (let i = 0; i < n; i++) { sx += xs[i]; sy += ys[i]; }
  const mx = sx / n, my = sy / n; let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) { const a = xs[i] - mx, b = ys[i] - my; sxy += a * b; sxx += a * a; syy += b * b; }
  if (!sxx || !syy) return null;
  const slope = sxy / sxx; return { r: sxy / Math.sqrt(sxx * syy), a: slope, b: my - slope * mx };
};
const sig = (x) => (Math.abs(x) < 1e-9 ? '0' : String(Number(x.toPrecision(3))).replace('.', ','));
export async function analyzeGm(trips) {
  const ts = trips.filter((t) => (t.columnas_filas || []).some((c) => c.startsWith('GM 22')));
  const series = {}; // nombre -> [[gm, std...]] por fila
  const pairs = {}; let filas = 0;
  for (const t of ts) {
    const cols = t.columnas_filas, gm = cols.map((c, i) => [c, i]).filter(([c]) => c.startsWith('GM 22'));
    const std = cols.map((c, i) => [c, i]).filter(([c]) => !c.startsWith('GM 22') && !c.startsWith('PID 01') && c !== 'ms');
    const rows = await tripRows(t.id); filas += rows.length;
    let prev = {};
    for (const r of rows) for (const [g, gi] of gm) {
      const v = r[gi]; if (typeof v !== 'number') continue;
      (series[g] ||= []).push(v);
      if (prev[g] === v && Math.random() < 0.7) continue; // menos peso a los valores repetidos (lectura vieja)
      prev[g] = v;
      for (const [s, si] of std) { const w = r[si]; if (typeof w === 'number') { const p = ((pairs[g] ||= {})[s] ||= [[], []]); p[0].push(v); p[1].push(w); } }
    }
  }
  const out = [];
  for (const [g, vs] of Object.entries(series)) {
    const min = Math.min(...vs), max = Math.max(...vs), dist = new Set(vs).size;
    let best = null;
    for (const [s, [x, y]] of Object.entries(pairs[g] || {})) { const f = pearson(x, y); if (f && (!best || Math.abs(f.r) > Math.abs(best.r))) best = { ...f, s }; }
    let txt;
    if (dist <= 1) txt = `fijo en ${min}`;
    else if (best && Math.abs(best.r) >= 0.95) txt = `= ${best.s} (r ${sig(best.r)}): valor = bruto x ${sig(best.a)} + ${sig(best.b)}`;
    else if (best && Math.abs(best.r) >= 0.8) txt = `relacionado con ${best.s} (r ${sig(best.r)})`;
    else txt = `varia sola (no sigue a ningun dato estandar)`;
    const h = didHint(parseInt(g.slice(5, 9), 16)); if (h) txt += ` [${h}]`;
    out.push({ g, min, max, dist, n: vs.length, txt, r: best ? Math.abs(best.r) : 0 });
  }
  const order = (o) => (o.dist <= 1 ? 3 : o.r >= 0.95 ? 1 : o.r >= 0.8 ? 2 : 0);
  out.sort((a, b) => order(a) - order(b) || a.g.localeCompare(b.g));
  return { viajes: ts.length, filas, pids: out };
}
