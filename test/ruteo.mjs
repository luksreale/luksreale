// Prueba del navegador sin internet: arma un barrio de juguete en formato OSM y calcula caminos.
import { writeFileSync, readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { leerOpl, armarGrafo, serializar, armarLugares } from '../scripts/rutas.mjs';
import { leerRutas, calcularRuta, progreso, restante, buscar } from '../src/ruteo.js';

let fallas = 0;
const ok = (c, m) => { console.log((c ? 'OK   ' : 'FALLA ') + m); if (!c) fallas++; };
const L0 = -27.37, O0 = -55.90, S = 0.001;
const lines = [];
let nid = 1, wid = 1;
const node = (lat, lon) => { const id = nid++; lines.push(`n${id} T x${lon.toFixed(7)} y${lat.toFixed(7)}`); return id; };
const way = (nds, tags) => lines.push(`w${wid++} T${Object.entries(tags).map(([k, v]) => k + '=' + v.replace(/ /g, '%20%')).join(',')} N${nds.map((n) => 'n' + n).join(',')}`);
// grilla 5x5: calles horizontales (este-oeste) y avenidas verticales
const G = [];
for (let i = 0; i < 5; i++) { G.push([]); for (let j = 0; j < 5; j++) G[i].push(node(L0 + i * S, O0 + j * S)); }
for (let i = 0; i < 5; i++) way(G[i], { highway: 'residential', name: 'Calle ' + i, ...(i === 2 ? { oneway: 'yes' } : {}) });
for (let j = 0; j < 5; j++) way(G.map((r) => r[j]), { highway: j === 2 ? 'primary' : 'residential', name: 'Avenida ' + j });
// rotonda al este: anillo antihorario con 4 brazos (sur, este, norte, oeste)
const cx = O0 + 0.01, cy = L0 + 0.002, r = 0.0003;
const ang = [270, 0, 90, 180]; // sur, este, norte, oeste (grados desde el este, antihorario)
const ring = ang.map((a) => node(cy + r * Math.sin(a * Math.PI / 180), cx + r * Math.cos(a * Math.PI / 180) / 0.888));
way([...ring, ring[0]], { highway: 'primary', junction: 'roundabout' });
const brazo = ring.map((rn, k) => { const a = ang[k] * Math.PI / 180; const far = node(cy + 4 * r * Math.sin(a), cx + 4 * r * Math.cos(a) / 0.888); way([rn, far], { highway: 'secondary', name: ['Sur', 'Este', 'Norte', 'Oeste'][k] }); return far; });
// conectar la grilla con el brazo oeste de la rotonda
way([G[2][4], brazo[3]], { highway: 'secondary', name: 'Oeste' });
// un pedazo suelto que se tiene que podar
way([node(L0 - 0.05, O0), node(L0 - 0.05, O0 + 0.001)], { highway: 'residential', name: 'Suelta' });

const dir = mkdtempSync(join(tmpdir(), 'rt-'));
writeFileSync(join(dir, 'c.opl'), lines.filter((l) => l[0] === 'n').concat(lines.filter((l) => l[0] === 'w')).join('\n') + '\n');
const gr = armarGrafo(await leerOpl(join(dir, 'c.opl')));
const bin = serializar(gr);
const g = leerRutas(bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.byteLength));
ok(g.nombres.includes('Calle 2') && !gr.nombres.slice(0, 0).length, `grafo: ${g.nV} cruces, ${g.nE} tramos`);
ok(![...g.nombres.keys()].some((k) => g.nombres[k] === 'Suelta' && [...g.ename].includes(k + 1)), 'saca calles sueltas');

const P = (i, j) => [L0 + i * S, O0 + j * S];
// 1) camino simple con giro: por Calle 0 hacia el este y luego al norte por Avenida 3
let rt = calcularRuta(g, [L0, O0 + 0.0002], [L0 + 3 * S, O0 + 3 * S + 0.00001]);
ok(rt && rt.dist > 590 && rt.dist < 720, `distancia ${rt && rt.dist.toFixed(0)} m (esperado ~640)`);
ok(rt && rt.man.some((m) => m.tipo === 'izq'), 'gira a la izquierda yendo al este y subiendo al norte: ' + (rt && rt.man.map((m) => m.texto).join(' / ')));
ok(rt && rt.man[rt.man.length - 1].tipo === 'fin', 'termina en destino');
// 2) mano unica: Calle 2 solo hacia el este
const ida = calcularRuta(g, P(2, 0.2), P(2, 3.8)), vuelta = calcularRuta(g, P(2, 3.8), P(2, 0.2));
ok(ida && Math.abs(ida.dist - 360) < 15, `por la mano: ${ida && ida.dist.toFixed(0)} m`);
ok(vuelta && vuelta.dist > 500, `contramano evitada: ${vuelta && vuelta.dist.toFixed(0)} m`);
// 3) rotonda: entrando por el oeste, el este es la 2.ª salida (antihorario: oeste -> sur -> este)
rt = calcularRuta(g, P(2, 3.5), [brazo[1][0] ?? 0, 0].length && [cy, cx + 3.5 * r / 0.888]);
const mr = rt && rt.man.find((m) => m.tipo === 'rot');
ok(mr && mr.n === 2 && /Este/.test(mr.texto), 'rotonda: ' + (mr ? mr.texto : 'sin indicación'));
rt = calcularRuta(g, P(2, 3.5), [cy - 3.5 * r, cx]);
const mr2 = rt && rt.man.find((m) => m.tipo === 'rot');
ok(mr2 && mr2.n === 1 && /Sur/.test(mr2.texto), 'rotonda: ' + (mr2 ? mr2.texto : 'sin indicación'));
// 4) seguimiento: a mitad de camino faltan ~la mitad de metros
rt = calcularRuta(g, P(0, 0.2), P(0, 3.8));
const pr = progreso(rt, P(0.00005, 2));
const rs = restante(rt, pr);
ok(pr.fuera < 10 && Math.abs(rs.dist - 180) < 15, `seguimiento: faltan ${rs.dist.toFixed(0)} m, fuera de ruta ${pr.fuera.toFixed(1)} m`);
ok(progreso(rt, P(0.6, 2)).fuera > 50, 'detecta que se salió del camino');
// 5) buscador
const lug = armarLugares(gr, [{ type: 'Feature', properties: { name: 'Posadas', place: 'city' }, geometry: { type: 'Point', coordinates: [O0, L0] } },
  { type: 'Feature', properties: { name: 'YPF Centro', amenity: 'fuel' }, geometry: { type: 'Point', coordinates: [O0 + 0.002, L0 + 0.001] } }]);
const res = buscar(lug, 'avenida 3', P(0, 0));
ok(res[0] && res[0].n === 'Avenida 3' && res[0].en === 'Posadas', 'buscador de calles: ' + (res[0] && `${res[0].n} (${res[0].en})`));
ok(buscar(lug, 'ypf')[0]?.t === 'estación de servicio', 'buscador de lugares');
console.log(fallas ? `${fallas} FALLAS` : 'navegador ok');
process.exit(fallas ? 1 : 0);
