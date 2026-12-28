// Gasoil filtrado, consumo, mantenimientos y bitacora.
import assert from 'node:assert/strict';
import { crearNivel, litrosHora, consumoReciente } from '../src/combustible.js';
import { estado, kmActual } from '../src/mantenimiento.js';
import { crearBitacora } from '../src/bitacora.js';

const parado = (n, pct, desde, ms = 200000, ruido = 0) => { let r = null; for (let t = 0; t <= ms; t += 3000) r = n.muestra(pct + (t % 6000 ? ruido : -ruido), desde + t) || r; return r; };
let n = crearNivel();
n.velocidad(0); parado(n, 50, 0, 200000, 4);
assert.ok(Math.abs(n.confirmado() - 50) <= 2, 'promedia la parada');
n.velocidad(60); // en marcha no se toca
assert.ok(Math.abs(n.confirmado() - 50) <= 2);
n.velocidad(0); parado(n, 30, 1e6, 60000);
assert.ok(n.confirmado() > 45, 'una parada corta no cambia el nivel');
n.velocidad(10); n.velocidad(0);
assert.equal(parado(n, 53, 2e6), null, 'subir 3 % no es carga');
assert.ok(n.confirmado() < 52);
n.velocidad(10); n.velocidad(0);
const carga = parado(n, 90, 3e6);
assert.ok(carga && carga.carga[1] === 90, 'detecta la carga');

const ralenti = litrosHora({ rpm: 750, carga: 17, map: 90, kmh: 0 });
const ruta = litrosHora({ rpm: 1800, carga: 35, maf: 50, kmh: 100 });
assert.ok(ralenti > 0.5 && ralenti < 1.6, 'ralenti ' + ralenti);
assert.ok(ruta > 5 && ruta < 10, 'ruta ' + ruta);
assert.equal(litrosHora({ rpm: 1500, carga: 0, maf: 40, kmh: 60 }), 0);
assert.equal(litrosHora({ rpm: 0, carga: 0 }), 0);
assert.equal(consumoReciente([{ inicio: new Date().toISOString(), km: 100, litros: 9 }]), 9);
assert.equal(consumoReciente([{ inicio: new Date().toISOString(), km: 5, litros: 1 }]), null);

const datos = { km: '100000', kmBase: 10, items: { aceite: { km: '100500' }, seguro: { fecha: '2026-01-01' } } };
assert.equal(kmActual(datos, 60), 100050);
const e = estado(datos, 60, Date.parse('2026-01-11T12:00:00'));
assert.equal(e.find((x) => x.id === 'aceite').texto, '450 km');
assert.equal(e.find((x) => x.id === 'aceite').nivel, 'warn');
assert.equal(e.find((x) => x.id === 'seguro').nivel, 'bad');
assert.equal(e.find((x) => x.id === 'filtro').texto, 'sin cargar');

const mem = {}; const b = crearBitacora({ getItem: (k) => mem[k] ?? null, setItem: (k, v) => { mem[k] = v; } });
b.anotar('ELM 010D', 'NO DATA', 1000); b.anotar('ELM 010D', 'NO DATA', 2000); b.anotar('CORTE', 'x', 3000); b.guardar();
assert.equal(b.lista().length, 2); assert.equal(b.lista()[0].n, 2);
assert.match(b.texto(), /NO DATA/);
console.log('OK viaje');
process.exit(0);
