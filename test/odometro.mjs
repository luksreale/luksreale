// Prueba del odometro: solo pedidos de lectura, interpreta cada respuesta y deja el adaptador como estaba.
import assert from 'node:assert/strict';
import { ELM, Diag, assertSafe } from '../src/elm.js';
import { probarOdometro, creible } from '../src/odometro.js';

const enviados = [];
let cabecera = '7DF', lista = [];
const resp = (c) => {
  if (c.startsWith('ATSH')) cabecera = c.slice(4);
  if (c.startsWith('AT')) return 'OK';
  if (cabecera === '7E0') return c === '1ADF' ? '7E8037F1A31' : 'NO DATA';
  if (cabecera === '241') return c === '1ADF' ? '641065ADF008906C0' : 'NO DATA'; // 0x008906C0 / 64 = 140.315 km
  return 'NO DATA';
};
const t = { write: async (v) => { const c = v.trim(); enviados.push(c); lista.push(resp(c) + '\r\r>'); }, read: async () => lista.splice(0).join('') };
const diag = new Diag(new ELM(t));
const lineas = [];
const r = await probarOdometro(diag, { kmWeb: 140101, anotar: (d) => lineas.push(d) });
assert.deepEqual(r, { km: 140315, fuente: 'CARROCERIA 241 1ADF' });
assert.equal(lineas.length, 5);
assert.match(lineas[1], /1ADF=rechaza 31/);
assert.match(lineas[2], /140315 km, CREIBLE/);
assert.match(lineas[3], /sin respuesta/);
for (const c of enviados) assertSafe(c);
assert.equal(cabecera, '7DF', 'vuelve al pedido general');
assert.equal(diag.dirigido, false);

assert.equal(creible(140315, 140101), true);
assert.equal(creible(9000, 140101), false);
assert.equal(creible(0, null), false);

// corte en medio de la prueba: setup() repone el pedido general
await diag.target(0x241, 0x641);
enviados.length = 0; await diag.setup();
assert.ok(enviados.includes('ATSH7DF') && !diag.dirigido);
console.log('OK odometro');
