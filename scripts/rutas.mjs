// Arma las rutas de Misiones para navegar sin internet, a partir de OpenStreetMap.
// Entrada: calles en formato OPL (osmium cat -f opl) y lugares en GeoJSON por lineas (osmium export).
// Salida: public/mapa/rutas.bin (grafo de calles) y public/mapa/lugares.json (buscador).
// Uso: node scripts/rutas.mjs calles.opl lugares.geojsonseq public/mapa
import { createReadStream, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createInterface } from 'node:readline';

// velocidad tipica (km/h) por tipo de calle
export const VEL = { motorway: 100, trunk: 90, primary: 70, secondary: 60, tertiary: 50, unclassified: 40, residential: 30, living_street: 15,
  motorway_link: 50, trunk_link: 50, primary_link: 40, secondary_link: 40, tertiary_link: 35, service: 15, road: 30, track: 15 };
export const CLASES = Object.keys(VEL);
const unesc = (s) => s.replace(/%([0-9a-fA-F]+)%/g, (_, h) => String.fromCodePoint(parseInt(h, 16)));

function tagsOf(t) {
  const o = {};
  if (!t) return o;
  for (const kv of t.split(',')) { const i = kv.indexOf('='); if (i > 0) o[unesc(kv.slice(0, i))] = unesc(kv.slice(i + 1)); }
  return o;
}

export async function leerOpl(path) {
  const nodes = new Map(), ways = [];
  const rl = createInterface({ input: createReadStream(path), crlfDelay: Infinity });
  for await (const line of rl) {
    if (line[0] === 'n') {
      const id = +line.slice(1, line.indexOf(' '));
      const x = / x(-?[\d.]+)/.exec(line), y = / y(-?[\d.]+)/.exec(line);
      if (x && y) nodes.set(id, [+y[1], +x[1]]);
    } else if (line[0] === 'w') {
      const t = / T(\S*)/.exec(line), n = / N(\S*)/.exec(line);
      if (!n || !n[1]) continue;
      ways.push({ tags: tagsOf(t && t[1]), nds: n[1].split(',').map((s) => +s.slice(1)) });
    }
  }
  return { nodes, ways };
}

const R = 6371008.8, rad = Math.PI / 180;
export const dist = (a, b) => {
  const dy = (b[0] - a[0]) * rad, dx = (b[1] - a[1]) * rad * Math.cos((a[0] + b[0]) / 2 * rad);
  return R * Math.hypot(dx, dy);
};

function apta(tg) {
  const h = tg.highway;
  if (!(h in VEL)) return false;
  if (h === 'service' && /parking_aisle|drive-through/.test(tg.service || '')) return false;
  if (h === 'track' && !/grade1|grade2/.test(tg.tracktype || '')) return false;
  const acc = tg.motor_vehicle || tg.vehicle || tg.access || '';
  if (/^(no|private|agricultural|forestry)$/.test(acc)) return false;
  if (tg.area === 'yes') return false;
  return true;
}

// Grafo: vertices en cruces y puntas; cada tramo guarda su forma.
export function armarGrafo({ nodes, ways }) {
  const uso = new Map();
  const ok = ways.filter((w) => apta(w.tags) && w.nds.every((id) => nodes.has(id)) && w.nds.length > 1);
  for (const w of ok) w.nds.forEach((id, i) => uso.set(id, (uso.get(id) || 0) + (i === 0 || i === w.nds.length - 1 ? 2 : 1)));
  const vid = new Map(), vlat = [], vlon = [];
  const vert = (id) => { let v = vid.get(id); if (v == null) { v = vlat.length; vid.set(id, v); const p = nodes.get(id); vlat.push(p[0]); vlon.push(p[1]); } return v; };
  const nombres = [], nidx = new Map();
  const nom = (s) => { if (!s) return 0; let i = nidx.get(s); if (i == null) { i = nombres.length + 1; nidx.set(s, i); nombres.push(s); } return i; };
  const E = { a: [], b: [], len: [], cls: [], flag: [], name: [], vel: [], shp: [], shpN: [] }, sLat = [], sLon = [];
  for (const w of ok) {
    const tg = w.tags;
    let ow = 0; // 1: solo hacia adelante, 2: solo hacia atras
    const o = tg.oneway || '';
    if (o === 'yes' || o === '1' || o === 'true' || tg.junction === 'roundabout' || tg.junction === 'circular' || tg.highway === 'motorway') ow = 1;
    if (o === '-1' || o === 'reverse') ow = 2;
    if (o === 'no') ow = 0;
    const rot = tg.junction === 'roundabout' || tg.junction === 'circular' ? 4 : 0;
    let vel = VEL[tg.highway];
    const ms = parseInt(tg.maxspeed, 10);
    if (ms > 5 && ms < 140) vel = Math.min(vel * 1.3, ms * 0.9);
    const nm = nom(tg.name || tg.ref || '');
    let ini = 0;
    for (let i = 1; i < w.nds.length; i++) {
      const id = w.nds[i];
      if (i < w.nds.length - 1 && uso.get(id) < 2) continue;
      const tramo = w.nds.slice(ini, i + 1);
      let len = 0;
      for (let k = 1; k < tramo.length; k++) len += dist(nodes.get(tramo[k - 1]), nodes.get(tramo[k]));
      let a = vert(tramo[0]), b = vert(tramo[tramo.length - 1]), mid = tramo.slice(1, -1);
      let f = ow;
      if (ow === 2) { [a, b] = [b, a]; mid = mid.reverse(); f = 1; }
      if (a !== b || len > 1) {
        E.a.push(a); E.b.push(b); E.len.push(len); E.cls.push(CLASES.indexOf(tg.highway)); E.flag.push(f | rot); E.name.push(nm); E.vel.push(Math.round(vel));
        E.shp.push(sLat.length); E.shpN.push(mid.length);
        for (const id of mid) { const p = nodes.get(id); sLat.push(p[0]); sLon.push(p[1]); }
      }
      ini = i;
    }
  }
  return podar({ vlat, vlon, E, sLat, sLon, nombres });
}

// saca pedazos sueltos de calles (menos de 200 cruces) que no se conectan con el resto
function podar(g) {
  const n = g.vlat.length, par = new Int32Array(n).map((_, i) => i);
  const find = (x) => { while (par[x] !== x) { par[x] = par[par[x]]; x = par[x]; } return x; };
  for (let e = 0; e < g.E.a.length; e++) { const ra = find(g.E.a[e]), rb = find(g.E.b[e]); if (ra !== rb) par[ra] = rb; }
  const tam = new Map();
  for (let i = 0; i < n; i++) { const r = find(i); tam.set(r, (tam.get(r) || 0) + 1); }
  const minimo = Math.min(200, Math.max(...tam.values()));
  const nuevo = new Int32Array(n).fill(-1); const vlat = [], vlon = [];
  for (let i = 0; i < n; i++) if (tam.get(find(i)) >= minimo) { nuevo[i] = vlat.length; vlat.push(g.vlat[i]); vlon.push(g.vlon[i]); }
  const E = { a: [], b: [], len: [], cls: [], flag: [], name: [], vel: [], shp: [], shpN: [] };
  for (let e = 0; e < g.E.a.length; e++) {
    if (nuevo[g.E.a[e]] < 0) continue;
    for (const k of Object.keys(E)) E[k].push(g.E[k][e]);
    E.a[E.a.length - 1] = nuevo[g.E.a[e]]; E.b[E.b.length - 1] = nuevo[g.E.b[e]];
  }
  return { ...g, vlat, vlon, E };
}

export function serializar(g) {
  const nV = g.vlat.length, nE = g.E.a.length, nS = g.sLat.length;
  const head = new TextEncoder().encode(JSON.stringify({ v: 1, nV, nE, nS, clases: CLASES, nombres: g.nombres }));
  const partes = [
    Int32Array.from(g.vlat, (x) => Math.round(x * 1e6)), Int32Array.from(g.vlon, (x) => Math.round(x * 1e6)),
    Uint32Array.from(g.E.a), Uint32Array.from(g.E.b), Float32Array.from(g.E.len), Uint32Array.from(g.E.name), Uint32Array.from(g.E.shp),
    Uint16Array.from(g.E.shpN, (x) => Math.min(x, 65535)), Uint8Array.from(g.E.cls), Uint8Array.from(g.E.flag), Uint8Array.from(g.E.vel),
  ];
  const sl = Int32Array.from(g.sLat, (x) => Math.round(x * 1e6)), so = Int32Array.from(g.sLon, (x) => Math.round(x * 1e6));
  // todo alineado a 4 bytes
  const pad = (n) => (4 - (n % 4)) % 4;
  let total = 8 + head.length + pad(head.length);
  for (const p of [...partes, sl, so]) total += p.byteLength + pad(p.byteLength);
  const out = new Uint8Array(total), dv = new DataView(out.buffer);
  dv.setUint32(0, 0x53313052, true); dv.setUint32(4, head.length, true);
  out.set(head, 8);
  let off = 8 + head.length + pad(head.length);
  for (const p of [...partes, sl, so]) { out.set(new Uint8Array(p.buffer), off); off += p.byteLength + pad(p.byteLength); }
  return out;
}

// Buscador: lugares (ciudades, barrios, estaciones, hospitales...) y calles con la localidad mas cercana.
export function armarLugares(g, feats) {
  const TIPO = (p) => p.place ? (/city|town/.test(p.place) ? 'ciudad' : /village|hamlet/.test(p.place) ? 'pueblo' : 'barrio')
    : p.amenity === 'fuel' ? 'estación de servicio' : /hospital|clinic/.test(p.amenity || '') ? 'salud' : p.amenity === 'police' ? 'policía'
    : p.amenity === 'pharmacy' ? 'farmacia' : p.shop ? 'supermercado' : p.tourism === 'hotel' ? 'hotel' : p.tourism ? 'turismo' : p.amenity || 'lugar';
  const lugares = [];
  for (const f of feats) {
    const p = f.properties || {}, n = p.name;
    if (!n || !f.geometry) continue;
    const c = centro(f.geometry);
    if (c) lugares.push({ n, t: TIPO(p), y: +c[1].toFixed(5), x: +c[0].toFixed(5) });
  }
  const pueblos = lugares.filter((l) => l.t === 'ciudad' || l.t === 'pueblo');
  const cerca = (y, x) => { let m = null, md = Infinity; for (const l of pueblos) { const d = (l.y - y) ** 2 + ((l.x - x) * 0.89) ** 2; if (d < md) { md = d; m = l.n; } } return m; };
  for (const l of lugares) if (l.t !== 'ciudad' && l.t !== 'pueblo') l.en = cerca(l.y, l.x) || undefined;
  // calles: un punto por calle y localidad (agrupa tramos a menos de 3 km)
  const porNombre = new Map();
  for (let e = 0; e < g.E.a.length; e++) {
    const nm = g.E.name[e]; if (!nm) continue;
    const y = (g.vlat[g.E.a[e]] + g.vlat[g.E.b[e]]) / 2, x = (g.vlon[g.E.a[e]] + g.vlon[g.E.b[e]]) / 2;
    let gr = porNombre.get(nm); if (!gr) porNombre.set(nm, (gr = []));
    let c = gr.find((q) => (q.y - y) ** 2 + ((q.x - x) * 0.89) ** 2 < 0.027 ** 2);
    if (!c) gr.push((c = { y, x, k: 0, sy: 0, sx: 0 }));
    c.k++; c.sy += y; c.sx += x;
  }
  for (const [nm, gr] of porNombre) for (const c of gr) {
    const y = c.sy / c.k, x = c.sx / c.k;
    lugares.push({ n: g.nombres[nm - 1], t: 'calle', y: +y.toFixed(5), x: +x.toFixed(5), en: cerca(y, x) || undefined });
  }
  return lugares;
}

function centro(geo) {
  if (geo.type === 'Point') return geo.coordinates;
  const pts = geo.type === 'Polygon' ? geo.coordinates[0] : geo.type === 'MultiPolygon' ? geo.coordinates[0][0] : geo.type === 'LineString' ? geo.coordinates : null;
  if (!pts || !pts.length) return null;
  let x = 0, y = 0; for (const p of pts) { x += p[0]; y += p[1]; }
  return [x / pts.length, y / pts.length];
}

if (process.argv[1] && process.argv[1].endsWith('rutas.mjs')) {
  const [opl, geo, dir] = process.argv.slice(2);
  const g = armarGrafo(await leerOpl(opl));
  const bin = serializar(g);
  writeFileSync(`${dir}/rutas.bin`, bin);
  const feats = existsSync(geo) ? readFileSync(geo, 'utf8').split('\n').map((l) => l.replace(/^\x1e/, '').trim()).filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) : [];
  const lug = armarLugares(g, feats);
  writeFileSync(`${dir}/lugares.json`, JSON.stringify(lug));
  console.log(`rutas: ${g.vlat.length} cruces, ${g.E.a.length} tramos, ${g.sLat.length} puntos de forma, ${(bin.length / 1e6).toFixed(1)} MB; lugares: ${lug.length}`);
}
