// Lectura estable con un adaptador que falla: respuestas tardias, pedidos perdidos,
// corte de Bluetooth y ELM que se reinicia solo (vuelve con eco y sin cabeceras).
import { ELM, Diag } from '../src/elm.js';
import { TripLogger } from '../src/logger.js';

// IndexedDB de mentira: aca solo importa la lectura
const hecho = (v) => ({ result: v });
const store = { put: () => hecho(), getAll: () => hecho([]), delete: () => hecho(), clear: () => hecho() };
globalThis.IDBKeyRange = { bound: () => null };
globalThis.indexedDB = { open: () => { const r = {}; setTimeout(() => { r.result = { transaction: () => { const t = { objectStore: () => store }; setTimeout(() => t.oncomplete()); return t; } }; r.onsuccess(); }); return r; } };

const DATOS = { '0C': '0BB8', '0D': '46', '0B': '64', 49: '33', '4A': '19', 23: '0C80', '05': '78', '2F': '2D', 42: '3908', '04': '40', 33: '63', '2C': '20', '2D': '80', '6A': '020000B600' };
const enviados = [];
let lista = [], cabeceras = false, roto = false, reinicios = 0, reconexiones = 0, n = 0;
const falla = { tarde: false, perder: false };
const frame = (bytes) => (cabeceras ? '7E8' + (bytes.length / 2).toString(16).padStart(2, '0') : '') + bytes;
function contestar(c) {
  if (c === 'ATI') return 'ELM327 v1.5';
  if (c === 'ATRV') return '14.6V';
  if (c === 'ATH1') { cabeceras = true; return 'OK'; }
  if (c.startsWith('AT')) return 'OK';
  if (c === '0100') return frame('4100983B8013');
  if (c === '0101') return frame('410100000000');
  if (c === '03') return frame('4300');
  if (c === '07') return frame('4700');
  if (c.startsWith('01')) { const p = c.slice(2, 4); return DATOS[p] ? frame('41' + p + DATOS[p]) : 'NO DATA'; }
  return 'NO DATA';
}
const t = {
  write: async (v) => {
    if (roto) throw new Error('Not connected');
    const c = v.trim(), r = contestar(c) + '\r\r>';
    if (c.startsWith('010D')) pedidosVel.push(Date.now());
    n++; enviados.push(c);
    if (falla.perder && c.startsWith('01') && n % 17 === 0) return;           // pedido sin respuesta
    const demora = falla.tarde && c.startsWith('01') && n % 13 === 0 ? 2700 : falla.lento ? 250 : 5; // llega despues del plazo
    setTimeout(() => lista.push(r), demora);
  },
  read: async () => { if (roto) throw new Error('Not connected'); return lista.splice(0).join(''); },
};

const diag = new Diag(new ELM(t));
await diag.init();
diag.sup = { '7E8': new Set([0x0C, 0x0D, 0x0B, 0x49, 0x4A, 0x23, 0x05, 0x2F, 0x42, 0x04, 0x33, 0x2C, 0x2D, 0x6A]) };
const vueltas = [], pedidosVel = [];
const log = new TripLogger(diag, (trip) => vueltas.push({ t: Date.now(), rpm: trip.ultimo?.[0x0C] ?? null, v: trip.ultimo?.[0x0D] ?? null }), {
  reconnect: async () => { if (roto) { reconexiones++; if (reconexiones >= 2) roto = false; else throw new Error('sin adaptador'); } },
});
const fin = log.run();
async function tramo_motor() {
  DATOS['0C'] = '0000'; DATOS['0D'] = '00'; await esperar(6000);
  const antes = enviados.length; await esperar(7000);
  const quietos = enviados.slice(antes).filter((c) => (c.startsWith('01') && c !== '0101') || c.startsWith('22'));
  console.log(`motor parado: ${quietos.length} pedidos en 7 s (${[...new Set(quietos)].join(' ')})`);
  if (quietos.length > 6 || quietos.some((c) => !c.startsWith('010C') || c.startsWith('010C0D'))) problemas.push('con el motor parado sigue pidiendo datos');
  DATOS['0C'] = '0BB8'; DATOS['0D'] = '46'; await esperar(6000);
  if (vueltas.at(-1)?.rpm !== 750 || vueltas.at(-1)?.v !== 70) problemas.push('no vuelve al arrancar el motor');
}
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
const problemas = [];
const tramo = async (nombre, ms, hacer, revisar) => {
  const desde = vueltas.length; hacer(); await esperar(ms);
  const tr = vueltas.slice(desde), malas = tr.filter((x) => (x.rpm != null && x.rpm !== 750) || (x.v != null && x.v !== 70));
  const sinDato = tr.filter((x) => x.rpm == null).length;
  console.log(`${nombre}: ${tr.length} vueltas, ${sinDato} sin RPM, ${malas.length} con valores equivocados`);
  if (malas.length) problemas.push(nombre + ': valores equivocados');
  revisar?.(tr, sinDato);
};
await tramo('normal', 2000, () => {}, (tr, s) => { if (tr.length < 3 || s) problemas.push('normal inestable'); });
// adaptador lento (cuatro pedidos por segundo): la velocidad no puede esperar la vuelta entera
pedidosVel.length = 0;
let kmVistos = 0; log.onKm = (k) => { kmVistos += k; };
await tramo('adaptador lento', 10000, () => { falla.lento = true; });
falla.lento = false;
const hueco = Math.max(...pedidosVel.slice(1).map((x, i) => x - pedidosVel[i]));
console.log(`velocidad: ${pedidosVel.length} pedidos, hueco maximo ${hueco} ms`);
if (hueco > 1500) problemas.push('la velocidad llega a saltos');
console.log(`km en 10 s a 70 km/h: ${kmVistos.toFixed(3)} (esperado ~0.19)`);
if (kmVistos < 0.17 || kmVistos > 0.21) problemas.push('los km no coinciden con la velocidad');
await tramo('respuestas tardias y perdidas', 25000, () => { falla.tarde = falla.perder = true; }, (tr, s) => { if (s) problemas.push('parpadea con respuestas tardias'); });
falla.tarde = falla.perder = false;
await tramo('ELM reiniciado', 20000, () => { cabeceras = false; }, (tr) => { if (tr.at(-1)?.rpm !== 750) problemas.push('no se recupera del reinicio del ELM'); });
await tramo('corte de Bluetooth', 15000, () => { roto = true; }, (tr) => { if (tr.at(-1)?.rpm !== 750) problemas.push('no se recupera del corte'); });
// motor parado con el contacto puesto: deja de pedir datos, y vuelve al arrancar
await tramo_motor();
log.stop = true; await fin;
if (problemas.length) { console.log('FALLA', problemas); process.exit(1); }
console.log('OK lectura estable');
process.exit(0);
