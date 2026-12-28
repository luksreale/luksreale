import { registerPlugin } from '@capacitor/core';
import { BleClient, dataViewToText, numbersToDataView } from '@capacitor-community/bluetooth-le';
import { ELM, Diag, reportText, analyzeSnapshot } from './elm.js';
import { esc, deviceItem, vehicleCard, renderReport, renderSimple } from './ui.js';
import { TripLogger, listTrips, clearTrips, tripsText, tripsCsv, analyzeGm, fuelSummary } from './logger.js';
import { crearNivel } from './combustible.js';
import { crearBitacora } from './bitacora.js';
import { ITEMS, estado as estadoMant, kmActual } from './mantenimiento.js';
import { Filesystem, Directory, Encoding } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { createTablero } from './tablero.js';
import { crearTelemetria } from './telemetria.js';
import { App as CapApp } from '@capacitor/app';
import { crearMapa } from './mapa.js';
import { iniciarTema, elegirTema, modoTema } from './tema.js';
import fotoS10 from './assets/s10.png';
import fotoS10Atras from './assets/s10-atras.png';
import './tablero.css';
import { ALL, readAny, extraSnapshot, gmModules, addressingTest, scanDids, DID_RANGES, rangeKey, didHint, fixFuelInReport, ref5vHints, supportedSet, LIVE_5V, LIVE_GENERAL } from './extra.js';

const VERSION = '0.9.15';
const BT = registerPlugin('BluetoothSerial'); // ELM327 Bluetooth clasico (SPP)
const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MAC_RE = /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/;
const bitacora = crearBitacora();
let link = null, elm = null, diag = null, stopLive = false, busy = false, report = '';

const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };

// En segundo plano Android frena la app: los loops esperan a que vuelva a estar visible.
const whileHidden = async () => { while (document.hidden) await new Promise((r) => setTimeout(r, 400)); };
let wakeWanted = false, wakeLock = null;
async function keepAwake(on) {
  wakeWanted = on;
  try { if (on && !wakeLock) { wakeLock = await navigator.wakeLock?.request('screen'); wakeLock?.addEventListener?.('release', () => { wakeLock = null; }); } } catch {}
  if (!on && wakeLock) { try { await wakeLock.release(); } catch {} wakeLock = null; }
}
// el bloqueo de pantalla se libera solo al salir de la app: se vuelve a pedir al regresar
document.addEventListener('visibilitychange', () => { if (document.hidden) bitacora.guardar(); else if (wakeWanted) keepAwake(true); });
function setStatus(t) { $('st').textContent = t; $('st').classList.toggle('on', t.startsWith('Conectado')); }
function prog(t) { $('prog').textContent = t; }
function lock(on) { busy = on; document.body.classList.toggle('busy', on); document.querySelectorAll('#acts button').forEach((b) => (b.disabled = on)); }
function showStop(on) { $('bStop').hidden = !on; document.body.classList.toggle('fabon', on); }
function showOut(html, text) { $('repv').innerHTML = html; $('rep').textContent = text; $('out').hidden = false; }

let kind = store.get('kind') || 'spp'; // 'spp' (clasico) o 'ble'
$('mac').value = store.get('mac') || '';
$('mac').oninput = () => { kind = 'spp'; };
document.querySelector('.foot span').append(` · v${VERSION}`);

function btError(e, pre) {
  const m = String((e && e.message) || e);
  if (/permission/i.test(m)) return 'Falta el permiso. Ajustes > Apps > S10 Diag > Permisos > Dispositivos cercanos: Permitir.';
  if (/disabled|not enabled/i.test(m)) return 'Activá el Bluetooth del teléfono y volvé a intentar.';
  return pre + ': ' + m;
}

// ---- Bluetooth LE: los ELM327 BLE exponen un "puerto serie" con una caracteristica
// notify (respuestas) y otra write (comandos). Se detectan solas; FFF0/FFE0/18F0 primero.
let bleReady = false;
async function bleInit() { if (!bleReady) { await BleClient.initialize({ androidNeverForLocation: true }); bleReady = true; } }
const STD_SVC = /^0000(1800|1801|180a|180f)-/i;
const PREF_SVC = ['fff0', 'ffe0', '18f0'];
const short = (u) => u.slice(4, 8).toLowerCase();

async function bleOpen(id) {
  await bleInit();
  await BleClient.getDevices([id]).catch(() => {});
  const conectar = () => BleClient.connect(id, () => { if (link && link.id === id) { bitacora.anotar('BLUETOOTH', 'se corto la conexion BLE'); prog('Se cortó la conexión Bluetooth.'); setStatus('Desconectado'); } }, { timeout: 15000 });
  await conectar();
  const svcs = (await BleClient.getServices(id)).filter((s) => !STD_SVC.test(s.uuid))
    .sort((a, b) => ((PREF_SVC.indexOf(short(a.uuid)) + 1 || 99) - (PREF_SVC.indexOf(short(b.uuid)) + 1 || 99)));
  let svc, rx, tx;
  for (const s of svcs) {
    const n = s.characteristics.find((c) => c.properties.notify || c.properties.indicate);
    const w = s.characteristics.find((c) => c.properties.write || c.properties.writeWithoutResponse);
    if (n && w) { svc = s.uuid; rx = n; tx = w; break; }
  }
  if (!svc) { await BleClient.disconnect(id).catch(() => {}); throw new Error('ese equipo BLE no tiene un canal serie de ELM327'); }
  let buf = '';
  const escuchar = () => BleClient.startNotifications(id, svc, rx.uuid, (dv) => { buf += dataViewToText(dv); });
  await escuchar();
  let cerrado = false;
  const noResp = !tx.properties.write;
  return {
    kind: 'ble', id,
    transport: {
      write: async (v) => {
        const bytes = Array.from(v, (c) => c.charCodeAt(0) & 0xff);
        for (let i = 0; i < bytes.length; i += 20) {
          const dv = numbersToDataView(bytes.slice(i, i + 20));
          if (noResp) await BleClient.writeWithoutResponse(id, svc, tx.uuid, dv); else await BleClient.write(id, svc, tx.uuid, dv);
        }
      },
      read: async () => { const x = buf; buf = ''; return x; },
    },
    reconnect: async () => {
      if (cerrado) return;
      await BleClient.disconnect(id).catch(() => {});
      await conectar(); buf = ''; await escuchar();
    },
    close: async () => { cerrado = true; await BleClient.stopNotifications(id, svc, rx.uuid).catch(() => {}); await BleClient.disconnect(id); },
  };
}

async function sppOpen(mac) {
  // el plugin no implementa connectInsecure en Android. Con limite de tiempo: a veces no contesta nunca
  await Promise.race([BT.connect({ address: mac }), sleep(20000).then(() => { throw new Error('el adaptador no contesta'); })])
    .catch(async (e) => { await BT.disconnect({ address: mac }).catch(() => {}); throw e; });
  // Si una lectura/escritura falla (p.ej. se corto el Bluetooth), se reconecta y se reintenta.
  // Una sola reconexion a la vez: varios intentos simultaneos saturaban el telefono.
  // El ELM sigue alimentado por la camioneta, asi que conserva la configuracion AT.
  let reconnecting = null, cerrado = false;
  const reconnect = () => (reconnecting ||= (async () => {
    if (cerrado) throw new Error('desconectado');
    prog('Reconectando Bluetooth...');
    try { await BT.disconnect({ address: mac }); } catch {}
    await BT.connect({ address: mac });
    prog('Reconectado.');
  })().finally(() => { reconnecting = null; }));
  let degraded = false;
  const retry = async (fn) => {
    if (reconnecting) await reconnecting;
    try { const r = await fn(); if (degraded) { degraded = false; prog('Conexión recuperada.'); } return r; } catch (e) {
      degraded = true; bitacora.anotar('BLUETOOTH', String((e && e.message) || e));
      try { await reconnect(); } catch { throw new Error('Se perdió la conexión con el ELM327. Tocá Desconectar y volvé a conectar.'); }
      const r = await fn(); degraded = false; return r;
    }
  };
  return {
    kind: 'spp', id: mac,
    transport: {
      write: (v) => retry(() => BT.write({ address: mac, value: v })),
      read: () => retry(async () => (await BT.read({ address: mac })).value || ''),
    },
    reconnect,
    close: () => { cerrado = true; return BT.disconnect({ address: mac }); },
  };
}

const looksElm = (n) => /obd|elm|v-?link|vgate|veepeak|kiwi|icar|konnwei/i.test(n || '');
function bleScan(ms) {
  return new Promise(async (res) => {
    const found = new Map();
    try {
      await bleInit();
      await BleClient.requestLEScan({}, (r) => { const d = r.device; if (d && d.deviceId) found.set(d.deviceId, { kind: 'ble', id: d.deviceId, name: d.name || r.localName || '' }); });
    } catch (e) { return res({ list: [], err: e }); }
    setTimeout(async () => { await BleClient.stopLEScan().catch(() => {}); res({ list: [...found.values()] }); }, ms);
  });
}

$('bScan').onclick = async () => {
  // scan() / initialize() piden el permiso "Dispositivos cercanos" si falta.
  $('bScan').disabled = true;
  autoOff = true; await intento;
  if (link) { $('bScan').disabled = false; return; }
  try {
    prog('Buscando Bluetooth LE (5 s)... El ELM tiene que estar enchufado y con contacto puesto.');
    const ble = await bleScan(5000);
    prog('Buscando Bluetooth clásico (5 s)...');
    let spp = [], sppErr = null;
    try { spp = ((await BT.scan()).devices || []).filter((d) => d.address).map((d) => ({ kind: 'spp', id: d.address, name: d.name || '' })); }
    catch (e) { sppErr = e; }
    const list = [...ble.list, ...spp].filter((d) => d.name)
      .sort((a, b) => looksElm(b.name) - looksElm(a.name));
    $('devs').innerHTML = list.length ? list.map((d) => deviceItem(d, looksElm)).join('')
      : '<p>No se encontró ningún adaptador. Verificá que esté enchufado y con contacto, y probá de nuevo.</p>';
    document.querySelectorAll('.dev').forEach((el) => (el.onclick = () => {
      document.querySelectorAll('.dev').forEach((x) => x.classList.remove('sel'));
      el.classList.add('sel'); $('mac').value = el.dataset.a; kind = el.dataset.k;
    }));
    const elms = list.filter((d) => looksElm(d.name));
    if (elms.length) document.querySelector('.dev').click();
    const err = ble.err || sppErr;
    prog(err && !list.length ? btError(err, 'Error buscando')
      : list.length ? 'Elegí tu adaptador (suele llamarse OBDII) y tocá Conectar.' : '');
    // un solo adaptador a la vista: se conecta sin pedir nada mas
    if (elms.length === 1) await $('bConn').onclick();
  } catch (e) { prog(btError(e, 'Error buscando')); }
  finally { $('bScan').disabled = false; if (!link && !$('devs').querySelector('.dev')) autoConectar(); }
};

// ---- Conexion. Con un adaptador ya usado la app se conecta sola y sigue intentando
// (p.ej. si se abre antes de poner el contacto). "Desconectar" corta los intentos.
let autoOff = false, autoActivo = false, intento = null;
const ESPERAS = [3, 5, 8, 12, 20, 30]; // segundos entre intentos
function conectar(mac, tipo, auto) {
  return (intento ||= hacerConexion(mac, tipo, auto).finally(() => { intento = null; }));
}
async function hacerConexion(mac, tipo, auto) {
  try {
    prog(auto ? 'Buscando tu adaptador...' : `Conectando (${tipo === 'ble' ? 'BLE' : 'clásico'})...`);
    setStatus('Conectando'); tb.setLink('Conectando…', false);
    link = tipo === 'ble' ? await bleOpen(mac) : await sppOpen(mac);
    store.set('mac', mac); store.set('kind', tipo);
    elm = new ELM(link.transport);
    elm.onFalla = (cmd, resp, ms) => bitacora.anotar('ELM ' + cmd, `${resp} [${ms} ms]`);
    diag = new Diag(elm, prog);
    lock(true);
    await diag.init();
    await diag.supported();
    try { await diag.info(); } catch {}
    $('veh').innerHTML = vehicleCard(diag.r);
    setStatus('Conectado'); tb.setLink('ELM327', true); bitacora.anotar('CONEXION', 'ELM327 conectado');
    $('conn').hidden = true; $('acts').hidden = false;
    prog('');
  } catch (e) {
    const m = btError(e, 'No se pudo conectar');
    bitacora.anotar('CONEXION', m);
    if (link) { try { await link.close(); } catch {} link = null; }
    setStatus('Desconectado'); tb.setLink(auto ? 'Buscando ELM327…' : 'Desconectado', false);
    prog(auto ? `${m}. Reintento solo en unos segundos.`
      : tipo === 'spp' && /failed to connect/i.test(m)
        ? 'No se pudo conectar por Bluetooth clásico. Si tu ELM es BLE, tocá Buscar y elegí el que dice BLE; si es clásico, vinculalo en Ajustes > Bluetooth con PIN 1234 (o 0000).' : m);
    lock(false);
    return false;
  }
  lock(false); abrirAjustes(false); startTrip();
  return true;
}
async function autoConectar() {
  autoOff = false;
  if (autoActivo) return;
  autoActivo = true;
  for (let i = 0; !autoOff && !link; i++) {
    await whileHidden();
    const mac = store.get('mac');
    if (!mac || autoOff || link) break;
    if (await conectar(mac, store.get('kind') || 'spp', true)) break;
    const espera = ESPERAS[Math.min(i, ESPERAS.length - 1)] * 5;
    for (let j = 0; j < espera && !autoOff && !link; j++) await sleep(200);
  }
  autoActivo = false;
  if (!link) tb.setLink('Desconectado', false);
}

$('bConn').onclick = async () => {
  const mac = $('mac').value.trim().toUpperCase();
  if (!MAC_RE.test(mac)) return prog('MAC inválida.');
  autoOff = true; await intento;
  if (link) return;
  if (!(await conectar(mac, kind, false))) autoConectar();
};

$('bFull').onclick = async () => {
  if (busy) return; lock(true);
  try {
    diag.r = { fecha: new Date().toISOString(), adaptador: diag.r.adaptador, bateria: (await elm.cmd('ATRV')).join(' '), protocolo: diag.r.protocolo };
    // Igual que Diag.full() pero con la busqueda de modulos de extra.js (el ECM no responde a 3E00)
    // y con los PIDs extra que ofrece este ECM.
    await diag.adapterTest(); await diag.info(); await diag.supported(); await diag.status();
    await diag.obdDtcs(); await diag.freeze(); await diag.snapshot();
    Object.assign(diag.r.valores_actuales['7E8'], await extraSnapshot(diag));
    fixFuelInReport(diag.r);
    prog('Probando direccionamiento del adaptador...');
    const dir = await addressingTest(diag);
    diag.r.test_adaptador.direccionamiento = dir.txt;
    if (dir.ok) diag.r.modulos = await gmModules(diag, prog);
    else {
      diag.r.test_adaptador.veredicto = 'Limitado: solo datos OBD del ECM (no puede dirigirse a otros modulos)';
      diag.r.modulos = { '-': { nombre: 'busqueda omitida: este adaptador no puede dirigirse a modulos individuales', codigos: [], nota: 'hace falta un adaptador que respete ATSH/ATCRA (p.ej. OBDLink o un ELM327 de calidad)' } };
    }
    diag.r.hallazgos = [...ref5vHints(diag.r), ...analyzeSnapshot(diag.r)];
    report = reportText(diag.r);
    showOut(renderReport(diag.r), report); $('veh').innerHTML = vehicleCard(diag.r); prog('Diagnóstico terminado.');
    $('out').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (e) { prog('Error: ' + e.message); }
  finally { lock(false); }
};

$('bTest').onclick = async () => {
  if (busy) return; lock(true);
  try {
    const t = await diag.adapterTest();
    const dir = await addressingTest(diag); t.direccionamiento = dir.txt;
    if (!dir.ok) t.veredicto = 'Limitado: solo datos OBD del ECM (no puede dirigirse a otros modulos)';
    report = Object.entries(t).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join('\n');
    showOut(renderSimple('Prueba del adaptador', report.split('\n')), report); prog('Prueba terminada.');
  } catch (e) { prog('Error: ' + e.message); }
  finally { lock(false); }
};

async function live(want, title) {
  if (busy) return; lock(true); stopLive = false;
  const sup = supportedSet(diag);
  const pids = want.filter((p) => sup.has(p) && ALL[p]);
  const st = {}; let vueltas = 0;
  showStop(true); $('live').hidden = false; $('out').hidden = true;
  $('live').innerHTML = '<div class="g">' + pids.map((p) => `<div class="v"><small>${esc(ALL[p][0])}</small><b id="p${p}">-</b><small>${esc(ALL[p][1])} · <span id="m${p}">min - / max -</span></small></div>`).join('') + '</div>';
  prog(`${title}: leyendo... (min/max se registran hasta que toques Detener)`);
  try {
    while (!stopLive) {
      await whileHidden();
      for (const p of pids) {
        if (stopLive) break;
        const v = await readAny(diag, p);
        const s = (st[p] ||= { min: null, max: null, sinResp: 0, n: 0 });
        if (v === null) s.sinResp++; else { s.n++; s.min = s.min === null ? v : Math.min(s.min, v); s.max = s.max === null ? v : Math.max(s.max, v); }
        const el = $('p' + p); if (el) el.textContent = v ?? '-';
        const mm = $('m' + p); if (mm) mm.textContent = `min ${s.min ?? '-'} / max ${s.max ?? '-'}` + (s.sinResp ? ` / ${s.sinResp} sin resp.` : '');
      }
      vueltas++;
    }
  } catch (e) { prog('Error: ' + e.message); }
  report = [`${title} - ${new Date().toISOString()} - ${vueltas} vueltas`, ...pids.map((p) => { const s = st[p] || {};
    return `${ALL[p][0]}: min ${s.min ?? '-'} / max ${s.max ?? '-'} ${ALL[p][1]} (${s.n || 0} lecturas, ${s.sinResp || 0} sin respuesta)`; })].join('\n');
  showOut(renderSimple(`${title}: mínimos y máximos`, report.split('\n').slice(1)), report);
  showStop(false); lock(false); prog('Detenido. Abajo tenés el resumen de mínimos y máximos.');
}
$('bLive').onclick = () => live(LIVE_GENERAL, 'Datos en vivo');
$('b5v').onclick = () => live(LIVE_5V, 'Sensores 5V');
$('bStop').onclick = () => { stopLive = true; };

$('bDisc').onclick = async () => {
  autoOff = true; stopLive = true; if (trip) trip.stop = true;
  try { if (link) await link.close(); } catch {}
  link = null; $('acts').hidden = true; $('conn').hidden = false; $('live').hidden = true; $('out').hidden = true; showStop(false); setStatus('Desconectado'); prog('');
  tb.setLink('Desconectado', false);
  if (!trip) tb.reset();
};

async function copy(text) {
  try { await navigator.clipboard.writeText(text); prog('Copiado. Pegalo en el chat con Claude.'); }
  catch { prog('No se pudo copiar automáticamente: mantené apretado el texto para copiarlo.'); }
}
$('bCopy').onclick = () => copy(report);
$('bRaw').onclick = () => copy(`${bitacora.texto()}\n\nULTIMOS COMANDOS\n${JSON.stringify(elm ? elm.log.slice(-600) : [])}`);

// ---- Registro de viaje + tablero
let trip = null;
const tankL = () => { const v = parseFloat(store.get('tank')); return v > 20 && v < 200 ? v : 76; };
$('tank').value = tankL();
$('tank').onchange = () => { store.set('tank', String(parseFloat($('tank').value) || 76)); $('tank').value = tankL(); refreshTrips(); };
let semana = { km: 0, litros: 0 }, savedTrips = [];
async function refreshTrips() {
  try {
    const t = await listTrips(); const n = t.length;
    $('bTrips').textContent = `Copiar · ${n} viaje${n === 1 ? '' : 's'}`;
    savedTrips = t; semana = fuelSummary(t, tankL());
  } catch {}
}
refreshTrips();

const fmt = (v, d = 0) => (v == null || Number.isNaN(v) ? '-' : v.toFixed(d).replace('.', ','));
// Tablero: consumo de este viaje, y promedio de los ultimos dias para la autonomia
function fuelNow(t) {
  const f = fuelSummary([...savedTrips.filter((x) => x.id !== t.id), t]);
  return { l100: f.l100, viaje: t.km >= 2 && t.litros > 0 ? t.litros / t.km * 100 : null };
}

// ---- Gasoil filtrado, limite de velocidad y mantenimientos (todo queda en el telefono)
const num = (k) => { const v = parseFloat(store.get(k)); return Number.isFinite(v) ? v : null; };
const nivel = crearNivel(num('nivel'));
const limite = () => num('limite') || 120;
const odo = () => num('odoObd') || 0;
const mant = () => { try { return JSON.parse(store.get('mant')) || {}; } catch { return {}; } };
function sumarKm(km) { store.set('odoObd', String(odo() + km)); }
function mantenimiento() { const d = mant(); return { km: kmActual(d, odo()), items: estadoMant(d, odo()) }; }
{
  $('limite').value = limite();
  $('limite').onchange = () => { const v = parseFloat($('limite').value); if (v >= 20 && v <= 250) store.set('limite', String(v)); $('limite').value = limite(); };
  const d = mant();
  $('mantKm').value = kmActual(d, odo()) ?? '';
  $('mantItems').innerHTML = ITEMS.map(([id, n]) => `<div class="mant"><b>${n}</b><label>Vence el<input type="date" id="mf_${id}" value="${esc(d.items?.[id]?.fecha || '')}"></label><label>o a los km<input type="number" inputmode="numeric" id="mk_${id}" value="${esc(d.items?.[id]?.km || '')}"></label></div>`).join('');
  $('bMant').onclick = () => {
    store.set('mant', JSON.stringify({ km: $('mantKm').value, kmBase: odo(), items: Object.fromEntries(ITEMS.map(([id]) => [id, { fecha: $('mf_' + id).value, km: $('mk_' + id).value }])) }));
    tb.pintarMant(); prog('Mantenimientos guardados.');
  };
}
// ---- Telemetria al software de mecanica (opcional, apagada hasta cargar el token)
const tlm = crearTelemetria({ version: VERSION, onEstado: pintarTlm });
function pintarTlm(s) {
  const el = $('tlmSt'); if (!el) return;
  const ult = s.ultimoEnvio ? new Date(s.ultimoEnvio).toLocaleString('es-AR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : 'nunca';
  el.textContent = !s.activa ? 'Apagada: no se guarda ni se envía nada.'
    : `${s.enviando ? 'Enviando… ' : ''}${s.pendientes.toLocaleString('es-AR')} datos por enviar · último envío: ${ult}${s.error ? ' · ' + s.error : ''}`;
  el.classList.toggle('mal', !!s.error);
}
{
  const s = tlm.estado(); $('tlmOn').checked = s.activa; if (s.token) $('tlmTok').placeholder = s.token.slice(0, 8) + '… (guardado)';
  $('bTlmOk').onclick = () => {
    const tok = $('tlmTok').value.trim();
    tlm.configurar({ activa: $('tlmOn').checked, ...(tok ? { token: tok } : {}) });
    if (tok) { $('tlmTok').value = ''; $('tlmTok').placeholder = tok.slice(0, 8) + '… (guardado)'; }
    prog($('tlmOn').checked ? 'Telemetría activada.' : 'Telemetría apagada.');
  };
  $('bTlmYa').onclick = () => tlm.enviar();
  pintarTlm(s);
}
// Enlace del QR de Flota: pide confirmacion y deja la telemetria cargada y activada.
function vincular(url) {
  const tok = /^s10diag:\/\/telemetria\/?\?t=(tlm_[A-Za-z0-9_-]{32})$/.exec(url || '')?.[1];
  if (!tok || tok === tlm.estado().token && tlm.estado().activa) return;
  if (!confirm('¿Activar la telemetria en este equipo? Va a enviar ubicacion y datos del motor al software de mecanica mientras la app este en pantalla.')) return;
  tlm.configurar({ activa: true, token: tok });
  $('tlmOn').checked = true; $('tlmTok').value = ''; $('tlmTok').placeholder = tok.slice(0, 8) + '… (guardado)';
  prog('Telemetría activada.');
}
CapApp.addListener('appUrlOpen', (e) => vincular(e.url));
CapApp.getLaunchUrl().then((r) => vincular(r?.url)).catch(() => {});

// La app abre directo en el tablero (en cero hasta conectar). El engranaje abre la conexion y los ajustes.
let tb = null;
const abrirAjustes = (on) => { $('cfg').hidden = !on; };
iniciarTema();
$('tema').value = modoTema();
$('tema').onchange = () => elegirTema($('tema').value);
function nuevoTablero() {
  tb = createTablero($('dash'), { tankL, fuel: fuelNow, limite, mant: mantenimiento, mapa: true, foto: fotoS10, fotoAtras: fotoS10Atras, onAjustes: () => abrirAjustes(true),
    onStop: () => { stopLive = true; if (trip) trip.stop = true; } });
  tb.setLink('Desconectado', false);
  // navegador a la derecha: mapa de Misiones dentro de la app + GPS de la tablet
  // (cada posicion tambien va a la telemetria, si esta activada)
  crearMapa(tb.mapSlot, { onVelocidad: (v, p) => tb.velGps(v, p), onPosicion: (c, ts) => tlm.posicion(c, ts) });
}
nuevoTablero();
$('bBack').onclick = () => abrirAjustes(false);

// Registro de viaje: lee el ELM327 y alimenta el tablero. Arranca solo al conectar.
async function startTrip() {
  if (busy || !diag) return; lock(true); stopLive = false;
  await keepAwake(true);
  await refreshTrips();
  tb.setGrabando(true);
  trip = new TripLogger(diag, (t, ev) => { tb.update(t, ev); tlm.obd(t, ev); }, { dids: savedDids().filter((d) => d.bytes <= 4 && parseInt(d.did, 16) >= 0x100).map((d) => parseInt(d.did, 16)), version: VERSION,
    nivel, onNivel: (v) => store.set('nivel', String(v)), onKm: sumarKm, onBitacora: (q, d) => bitacora.anotar(q, d),
    reconnect: () => link?.reconnect(),
    onRapido: (p, v, t) => tb.rapido(p, v, t),
    onLink: (ok) => { if (!link) return; setStatus(ok ? 'Conectado' : 'Reconectando'); tb.setLink(ok ? 'ELM327' : 'Reconectando…', ok); prog(ok ? 'Conexión recuperada.' : 'Se cortó la conexión con el adaptador. Reintentando solo…'); } });
  $('bStop').onclick = () => { stopLive = true; if (trip) trip.stop = true; };
  prog('Grabando viaje: dejá la app abierta, en pantalla y con cargador. Tocá Detener al llegar.');
  try { const t = await trip.run();
    prog(`Viaje guardado: ${fmt(t.km, 1)} km, ${t.duracion_min} min, ${t.eventos.length} eventos.`); }
  catch (e) { prog('Error en registro (lo grabado hasta ahora quedó guardado): ' + e.message); }
  bitacora.guardar(); tb.pintarMant();
  await keepAwake(false);
  tb.setGrabando(false);
  trip = null; showStop(false); $('bStop').onclick = () => { stopLive = true; };
  tlm.finViaje(); tlm.enviar();
  lock(false); refreshTrips();
  if (!link) { tb.reset(); tb.setLink('Desconectado', false); } // desconectado: el tablero vuelve a cero
}
$('bTrip').onclick = () => { abrirAjustes(false); if (!trip) startTrip(); };

$('bTrips').onclick = async () => {
  try { const t = await listTrips(); if (!t.length) return prog('No hay viajes guardados.'); await copy(tripsText(t)); } catch (e) { prog('Error leyendo registros: ' + e.message); }
};
// Exportar la grabacion continua como archivo CSV + resumen, con el menu Compartir de Android
// (WhatsApp, Drive, mail...). El archivo queda en la cache privada de la app; la app no usa internet.
$('bCsv').onclick = async () => {
  try {
    prog('Armando el archivo...');
    const t = await listTrips(); if (!t.length) return prog('No hay viajes guardados.');
    const { csv, filas, viajes } = await tripsCsv(t);
    if (!filas) return prog('Todavía no hay grabación continua (empieza con la versión 0.8.0).');
    const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
    const files = [];
    for (const [name, data] of [[`s10_datos_${stamp}.csv`, csv], [`s10_resumen_${stamp}.txt`, tripsText(t)], [`s10_log_${stamp}.txt`, bitacora.texto() || 'sin fallas registradas']]) {
      const w = await Filesystem.writeFile({ path: `export/${name}`, data, directory: Directory.Cache, encoding: Encoding.UTF8, recursive: true });
      files.push(w.uri);
    }
    prog(`Archivo listo: ${filas} filas de ${viajes} viaje(s), ${(csv.length / 1048576).toFixed(1).replace('.', ',')} MB.`);
    await Share.share({ title: 'S10 Diag - datos', files, dialogTitle: 'Compartir datos de la S10' });
  } catch (e) { if (!/cancel/i.test(String(e && e.message))) prog('Error al exportar: ' + (e.message || e)); }
};

// ---- Explorar PIDs GM (servicio 22): busca que identificadores contesta el ECM. Se guardan y
// el registro de viaje los graba en forma continua para despues identificar que mide cada uno.
function savedDids() { try { return JSON.parse(store.get('dids') || '[]'); } catch { return []; } }
$('bDid').onclick = async () => {
  if (busy) return; lock(true); stopLive = false; showStop(true); await keepAwake(true);
  $('out').hidden = true;
  // solo los rangos que todavia no se exploraron (los resultados se suman a los anteriores)
  let done = []; try { done = JSON.parse(store.get('didsDone') || '[]'); } catch {}
  // exploracion hecha con la 0.8.1-0.8.4: esos 5 rangos ya estan (falta solo 0000-00FF)
  if (store.get('didsDone') == null && savedDids().length) done = DID_RANGES.slice(1).map(rangeKey);
  let ranges = DID_RANGES.filter((rg) => !done.includes(rangeKey(rg)));
  if (!ranges.length) { ranges = DID_RANGES; done = []; }
  const total = ranges.reduce((a, [x, y]) => a + y - x + 1, 0);
  prog(`Explorando ${total} identificadores GM. Tarda unos minutos: contacto puesto (mejor con motor en marcha).`);
  const t0 = Date.now(); let total2 = 0;
  try {
    const { out: nuevos, sinServicio } = await scanDids(diag, { ranges,
      stop: () => stopLive,
      progress: (i, n, f) => prog(`Explorando PIDs GM ${i}/${n} · encontrados ${f} · ${Math.round((Date.now() - t0) / 1000)} s`),
    });
    if (sinServicio) { report = 'El ECM no contesta el servicio 22 (ni siquiera "no soportado").'; showOut(renderSimple('PIDs GM', [report]), report); }
    else {
      const prev = done.length ? savedDids() : [];
      const out = [...prev.filter((d) => !nuevos.some((n) => n.did === d.did)), ...nuevos].sort((a, b) => a.did.localeCompare(b.did));
      if (out.length) store.set('dids', JSON.stringify(out));
      if (!stopLive) store.set('didsDone', JSON.stringify([...done, ...ranges.map(rangeKey)]));
      const cans = [...new Set(nuevos.map((d) => d.can))].join(' / ') || '-';
      const num = out.filter((d) => d.bytes <= 4).length; total2 = out.length;
      report = [`PIDs GM (servicio 22) en el ECM - ${new Date().toISOString()} - ${stopLive ? 'exploracion cortada' : 'exploracion completa'}`,
        `Encontrados: ${out.length} en total, ${nuevos.length} en esta exploracion (${num} numericos se graban en el registro de viaje)`,
        `Contesto: ${cans} (7E8 = ECM)`,
        ...out.map((d) => `22${d.did}${didHint(parseInt(d.did, 16)) ? ' (' + didHint(parseInt(d.did, 16)) + ')' : ''}: ${d.bytes} bytes = ${d.hex}${d.bytes <= 4 ? ' (' + d.valor + ')' : ''}`)].join('\n');
      showOut(renderSimple(`PIDs GM encontrados: ${out.length}`, report.split('\n').slice(1, 60)), report);
    }
    prog(total2 ? 'Listo. Desde ahora el Tablero graba también estos PIDs. Copiá el reporte y pasámelo.' : 'Listo.');
  } catch (e) { prog('Error explorando: ' + e.message); }
  await keepAwake(false); showStop(false); lock(false);
};

// Identificar PIDs GM con los viajes grabados
$('bGm').onclick = async () => {
  try {
    prog('Analizando los PIDs GM de los viajes grabados...');
    const a = await analyzeGm(await listTrips());
    if (!a.viajes) return prog('Primero: "Explorar PIDs GM" y despues un viaje con el Tablero.');
    const grp = (f) => a.pids.filter(f);
    const solos = grp((p) => p.dist > 1 && p.r < 0.8), iguales = grp((p) => p.r >= 0.95 && p.dist > 1), rel = grp((p) => p.dist > 1 && p.r >= 0.8 && p.r < 0.95), fijos = grp((p) => p.dist <= 1);
    const line = (p) => `${p.g}: ${p.min} a ${p.max} (${p.dist} valores) - ${p.txt}`;
    report = [`Identificacion de PIDs GM - ${new Date().toISOString()} - ${a.viajes} viaje(s), ${a.filas} filas`,
      `VARIAN SOLOS (datos propios de GM, los mas interesantes): ${solos.length}`, ...solos.map(line),
      `IGUALES A UN DATO ESTANDAR: ${iguales.length}`, ...iguales.map(line),
      `RELACIONADOS: ${rel.length}`, ...rel.map(line),
      `FIJOS EN ESTOS VIAJES: ${fijos.length}`, ...fijos.map(line)].join('\n');
    showOut(renderSimple('PIDs GM identificados', report.split('\n').slice(1, 80)), report);
    prog('Listo. Copiá el reporte y pasámelo.');
  } catch (e) { prog('Error analizando: ' + e.message); }
};

$('bClr').onclick = async () => {
  if (!confirm('¿Borrar todos los viajes guardados?')) return;
  try { await clearTrips(); prog('Registros borrados.'); refreshTrips(); } catch (e) { prog('Error: ' + e.message); }
};
autoConectar();
