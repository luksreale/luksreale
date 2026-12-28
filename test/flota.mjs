// Maniobras bruscas, resumen de fallas, alertas de MAP y lectura de la configuracion de la web.
import assert from 'node:assert/strict';
import { crearManiobras, crearResumenFallas } from '../src/maniobras.js';
import { anomalies } from '../src/logger.js';

const correr = (m, serie, paso = 1000, de = 0) => serie.map((v, i) => m.obd(v, de + i * paso)).filter(Boolean);
assert.equal(correr(crearManiobras(), [0, 4, 9, 13, 18, 22]).length, 0, 'arranque normal');
assert.equal(correr(crearManiobras(), [0, 0, 30, 0, 0]).length, 0, 'un salto suelto no cuenta');
assert.equal(correr(crearManiobras(), [0, 0, 60, 60, 60]).length, 0, 'un salto imposible no cuenta');
const fuerte = correr(crearManiobras(), [0, 12, 24, 30]);
assert.equal(fuerte.length, 1); assert.equal(fuerte[0].tipo, 'aceleracion_brusca');
assert.equal(correr(crearManiobras(), [60, 60, 45, 30, 20])[0]?.tipo, 'frenada_brusca');
assert.equal(correr(crearManiobras(), [60, 57, 54, 52, 49, 46], 500).length, 0, 'frenada suave a 0,5 s');
// GPS: no cuenta arranques, ni nada mientras llega la velocidad de la camioneta
const g = crearManiobras();
assert.equal([0, 15, 16, 17].map((v, i) => g.gps(v, 5, i * 1000)).filter(Boolean).length, 0);
const gf = crearManiobras();
assert.equal([60, 45, 30, 25].map((v, i) => gf.gps(v, 5, i * 1000)).filter(Boolean)[0]?.tipo, 'frenada_brusca');
const con = crearManiobras(); con.obd(60, 0);
assert.equal([60, 45, 30, 25].map((v, i) => con.gps(v, 5, i * 1000)).filter(Boolean).length, 0);

const f = crearResumenFallas(2);
f.anotar('ELM 010D', 'NO DATA [12 ms]'); f.anotar('ELM 010D', 'NO DATA [40 ms]'); f.anotar('CORTE', 'x'); f.anotar('APP', 'y');
const r = f.vaciar();
assert.deepEqual(r[0], { codigo: 'ELM', det: 'ELM 010D NO DATA (x2)' });
assert.equal(r.length, 3); assert.equal(r[2].codigo, 'OTRAS');
assert.equal(f.vaciar().length, 0);

// MAP: la caida con el pie quieto se avisa recien a la segunda lectura
const base = { 0x0B: 154, 0x49: 20 };
const paso = (miss, map, prev) => anomalies({ 0x0B: map, 0x49: 20 }, prev, 99, { 0x6A: 50 }, miss).filter((x) => x.startsWith('Caida'));
let miss = {};
assert.equal(paso(miss, 89, base).length, 0);
assert.equal(paso(miss, 90, { ...base, 0x0B: 89 }).length, 1);
miss = {};
assert.equal(paso(miss, 89, base).length, 0);
assert.equal(paso(miss, 150, { ...base, 0x0B: 89 }).length, 0, 'se recupero: no se avisa');

// La app solo lee de la web: limite, km y mantenimientos
const mem = { tlmOn: '1', tlmToken: 'tlm_' + 'a'.repeat(32) };
globalThis.localStorage = { getItem: (k) => mem[k] ?? null, setItem: (k, v) => { mem[k] = String(v); } };
globalThis.indexedDB = { open: () => { throw new Error('sin base en la prueba'); } };
const pedidos = [];
let respuesta = { status: 200, ok: true, json: async () => ({ ok: true, nombre: 'S10', limite_velocidad: 120, km: 140101, mantenimientos: { aceite: { km: 150000 } } }) };
globalThis.fetch = async (url, o) => { pedidos.push([url, o]); return respuesta; };
const { crearTelemetria } = await import('../src/telemetria.js');
let visto;
const t = crearTelemetria({ version: 'prueba', onVehiculo: (v) => { visto = v; } });
await new Promise((res) => setTimeout(res, 50));
assert.equal(t.vehiculo().limite_velocidad, 120); assert.equal(visto.km, 140101);
assert.match(pedidos[0][0], /\/v1\/vehiculo\?equipo=/);
assert.equal(pedidos[0][1].method, undefined, 'solo lectura');
respuesta = { status: 404, ok: false };
await t.leerVehiculo(); assert.equal(t.vehiculo().limite_velocidad, 120, 'servidor sin la ruta: queda lo ultimo leido');
respuesta = { status: 401, ok: false };
await t.leerVehiculo(); assert.equal(t.vehiculo(), null, 'token dado de baja: se borra');
t.detener();
// pedido combinado: si falla se piden por separado, y tras 3 fallas se deja un rato
const { readVelRpm } = await import('../src/extra.js');
const cmds = [];
const diag = { doble: true, rapido: false, q: async (c) => { cmds.push(c); return { '7E8': c === '010D' ? [[0x41, 0x0D, 50]] : c === '010C' ? [[0x41, 0x0C, 0x0B, 0xB8]] : [] }; } };
for (let i = 0; i < 4; i++) assert.deepEqual(await readVelRpm(diag), { 0x0D: 50, 0x0C: 750 });
assert.equal(cmds.filter((c) => c === '010C0D').length, 3);
console.log('OK flota');
process.exit(0);
