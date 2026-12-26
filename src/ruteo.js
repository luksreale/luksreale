// Calcula caminos sobre las calles de Misiones guardadas en la app (rutas.bin, armado de OpenStreetMap al compilar).
// Sin internet: A* por tiempo de viaje, respeta manos unicas y rotondas, y arma las indicaciones giro a giro.
const R = 6371008.8, RAD = Math.PI / 180, VMAX = 110 / 3.6;

export function leerRutas(buf) {
  const dv = new DataView(buf);
  if (dv.getUint32(0, true) !== 0x53313052) throw new Error('rutas.bin no valido');
  const hl = dv.getUint32(4, true);
  const head = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, hl)));
  const { nV, nE, nS } = head;
  let off = 8 + hl + ((4 - (hl % 4)) % 4);
  const take = (T, n) => { const a = new T(buf, off, n); off += a.byteLength + ((4 - (a.byteLength % 4)) % 4); return a; };
  const g = {
    nV, nE, nombres: head.nombres, clases: head.clases,
    vlat: take(Int32Array, nV), vlon: take(Int32Array, nV),
    ea: take(Uint32Array, nE), eb: take(Uint32Array, nE), elen: take(Float32Array, nE), ename: take(Uint32Array, nE),
    eshp: take(Uint32Array, nE), eshpN: take(Uint16Array, nE), ecls: take(Uint8Array, nE), eflag: take(Uint8Array, nE), evel: take(Uint8Array, nE),
  };
  g.slat = take(Int32Array, nS); g.slon = take(Int32Array, nS);
  return preparar(g);
}

function preparar(g) {
  const { nV, nE } = g;
  // adyacencia: +(e+1) recorre el tramo a->b, -(e+1) lo recorre b->a (si no es mano unica)
  const cnt = new Uint32Array(nV + 1), deg = new Uint8Array(nV);
  for (let e = 0; e < nE; e++) { cnt[g.ea[e]]++; if (!(g.eflag[e] & 1)) cnt[g.eb[e]]++; deg[g.ea[e]] = Math.min(255, deg[g.ea[e]] + 1); deg[g.eb[e]] = Math.min(255, deg[g.eb[e]] + 1); }
  const start = new Uint32Array(nV + 1);
  for (let v = 0; v < nV; v++) start[v + 1] = start[v] + cnt[v];
  const adj = new Int32Array(start[nV]), pos = start.slice(0, nV);
  for (let e = 0; e < nE; e++) { adj[pos[g.ea[e]]++] = e + 1; if (!(g.eflag[e] & 1)) adj[pos[g.eb[e]]++] = -(e + 1); }
  g.start = start; g.adj = adj; g.deg = deg;
  g.etime = new Float32Array(nE);
  for (let e = 0; e < nE; e++) g.etime[e] = g.elen[e] / (Math.max(5, g.evel[e]) / 3.6);
  // grilla para encontrar la calle mas cercana a un punto (celdas de unos 500 m)
  const grid = new Map(), C = 0.005;
  const add = (lat, lon, e) => { const k = Math.floor(lat / C) * 100000 + Math.floor(lon / C); let l = grid.get(k); if (!l) grid.set(k, (l = [])); if (l[l.length - 1] !== e) l.push(e); };
  for (let e = 0; e < nE; e++) {
    const p = puntos(g, e);
    for (let i = 0; i < p.length; i++) {
      add(p[i][0], p[i][1], e);
      if (i) { const n = Math.ceil(Math.max(Math.abs(p[i][0] - p[i - 1][0]), Math.abs(p[i][1] - p[i - 1][1])) / (C / 2)); for (let k = 1; k < n; k++) add(p[i - 1][0] + (p[i][0] - p[i - 1][0]) * k / n, p[i - 1][1] + (p[i][1] - p[i - 1][1]) * k / n, e); }
    }
  }
  g.grid = grid; g.C = C;
  return g;
}

// forma del tramo de a hacia b: [[lat, lon], ...]
export function puntos(g, e) {
  const o = [[g.vlat[g.ea[e]] / 1e6, g.vlon[g.ea[e]] / 1e6]];
  for (let i = g.eshp[e], n = i + g.eshpN[e]; i < n; i++) o.push([g.slat[i] / 1e6, g.slon[i] / 1e6]);
  o.push([g.vlat[g.eb[e]] / 1e6, g.vlon[g.eb[e]] / 1e6]);
  return o;
}

export const dist = (a, b) => {
  const dy = (b[0] - a[0]) * RAD, dx = (b[1] - a[1]) * RAD * Math.cos((a[0] + b[0]) / 2 * RAD);
  return R * Math.hypot(dx, dy);
};
export const rumboDe = (a, b) => (Math.atan2((b[1] - a[1]) * Math.cos(a[0] * RAD), b[0] - a[0]) / RAD + 360) % 360;
const vlatlon = (g, v) => [g.vlat[v] / 1e6, g.vlon[v] / 1e6];

// punto de la calle mas cercano: { e, along (m desde a), pt, d (m) }
export function enganchar(g, ll, rumbo = null) {
  const C = g.C, cy = Math.floor(ll[0] / C), cx = Math.floor(ll[1] / C), k = Math.cos(ll[0] * RAD);
  for (let r = 1; r <= 6; r++) {
    let best = null;
    for (let y = cy - r; y <= cy + r; y++) for (let x = cx - r; x <= cx + r; x++) {
      const l = g.grid.get(y * 100000 + x); if (!l) continue;
      for (const e of l) {
        const p = puntos(g, e); let acc = 0;
        for (let i = 1; i < p.length; i++) {
          const ax = (p[i - 1][1] - ll[1]) * k, ay = p[i - 1][0] - ll[0], bx = (p[i][1] - ll[1]) * k, by = p[i][0] - ll[0];
          const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
          const t = L2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L2)) : 0;
          let d = Math.hypot(ax + dx * t, ay + dy * t) * RAD * R;
          const seg = dist(p[i - 1], p[i]);
          if (rumbo != null) {
            const rb = rumboDe(p[i - 1], p[i]); let dif = Math.abs(((rumbo - rb + 540) % 360) - 180);
            if (g.eflag[e] & 1) { if (dif > 90) d += 25; } else dif = Math.min(dif, 180 - dif);
            d += dif / 6;
          }
          if (!best || d < best.d) best = { e, along: acc + seg * t, pt: [p[i - 1][0] + (p[i][0] - p[i - 1][0]) * t, p[i - 1][1] + (p[i][1] - p[i - 1][1]) * t], d };
          acc += seg;
        }
      }
    }
    if (best && (best.d < r * C * 111000 * 0.5 || r === 6)) {
      best.along = Math.min(best.along, g.elen[best.e]);
      best.d = dist(ll, best.pt);
      return best;
    }
  }
  return null;
}

class Heap {
  constructor() { this.k = []; this.v = []; }
  push(k, v) { const K = this.k, V = this.v; let i = K.length; K.push(k); V.push(v); while (i) { const p = (i - 1) >> 1; if (K[p] <= k) break; K[i] = K[p]; V[i] = V[p]; i = p; } K[i] = k; V[i] = v; }
  pop() {
    const K = this.k, V = this.v, top = V[0], lk = K.pop(), lv = V.pop(), n = K.length;
    if (n) { let i = 0; for (;;) { let c = 2 * i + 1; if (c >= n) break; if (c + 1 < n && K[c + 1] < K[c]) c++; if (K[c] >= lk) break; K[i] = K[c]; V[i] = V[c]; i = c; } K[i] = lk; V[i] = lv; }
    return top;
  }
  get size() { return this.v.length; }
  get min() { return this.k[0]; }
}

// camino de ll1 a ll2. rumbo: hacia donde va la camioneta (grados) o null.
export function calcularRuta(g, ll1, ll2, rumbo = null) {
  const s = enganchar(g, ll1, rumbo), d = enganchar(g, ll2);
  if (!s || !d) return null;
  const nV = g.nV, gs = new Float64Array(nV).fill(Infinity), prev = new Int32Array(nV), heap = new Heap();
  const dpt = d.pt, h = (v) => dist(vlatlon(g, v), dpt) / VMAX;
  const vel = (e) => g.elen[e] ? g.etime[e] / g.elen[e] : 0; // segundos por metro
  const fwd = (e) => true, back = (e) => !(g.eflag[e] & 1);
  const giroPen = (e, haciaB) => {
    if (rumbo == null) return 0;
    const p = puntos(g, e), r = haciaB ? rumboDe(p[0], p[p.length - 1]) : rumboDe(p[p.length - 1], p[0]);
    return Math.abs(((rumbo - r + 540) % 360) - 180) > 100 ? 45 : 0;
  };
  const se = s.e, de = d.e;
  if (fwd(se)) { const c = (g.elen[se] - s.along) * vel(se) + giroPen(se, true); gs[g.eb[se]] = c; prev[g.eb[se]] = 0; heap.push(c + h(g.eb[se]), g.eb[se]); }
  if (back(se)) { const c = s.along * vel(se) + giroPen(se, false); if (c < gs[g.ea[se]]) { gs[g.ea[se]] = c; prev[g.ea[se]] = 0; heap.push(c + h(g.ea[se]), g.ea[se]); } }
  let best = Infinity, fin = null;
  // mismo tramo
  if (se === de) {
    if (d.along >= s.along && fwd(se)) { best = (d.along - s.along) * vel(se) + giroPen(se, true); fin = { directo: 1 }; }
    else if (d.along < s.along && back(se)) { best = (s.along - d.along) * vel(se) + giroPen(se, false); fin = { directo: -1 }; }
  }
  while (heap.size && heap.min < best) {
    const u = heap.pop(), gu = gs[u];
    if (u === g.ea[de] && fwd(de)) { const c = gu + d.along * vel(de); if (c < best) { best = c; fin = { v: u, dir: 1 }; } }
    if (u === g.eb[de] && back(de)) { const c = gu + (g.elen[de] - d.along) * vel(de); if (c < best) { best = c; fin = { v: u, dir: -1 }; } }
    for (let i = g.start[u], n = g.start[u + 1]; i < n; i++) {
      const se2 = g.adj[i], e = Math.abs(se2) - 1, w = se2 > 0 ? g.eb[e] : g.ea[e];
      const c = gu + g.etime[e];
      if (c < gs[w]) { gs[w] = c; prev[w] = se2; heap.push(c + h(w), w); }
    }
  }
  if (!fin) return null;
  // reconstruir: lista de [tramo, sentido, desde, hasta] (desde/hasta en metros sobre el tramo)
  const tramos = [];
  if (fin.directo) tramos.push([se, fin.directo, s.along, d.along]);
  else {
    tramos.push([de, fin.dir, fin.dir > 0 ? 0 : g.elen[de], d.along]);
    let v = fin.v;
    while (prev[v]) { const se2 = prev[v], e = Math.abs(se2) - 1; tramos.push([e, se2 > 0 ? 1 : -1, se2 > 0 ? 0 : g.elen[e], se2 > 0 ? g.elen[e] : 0]); v = se2 > 0 ? g.ea[e] : g.eb[e]; }
    tramos.push(v === g.eb[se] ? [se, 1, s.along, g.elen[se]] : [se, -1, s.along, 0]);
    tramos.reverse();
  }
  return armar(g, tramos, s, d, best);
}

// recorta la forma de un tramo entre dos distancias (en el sentido de marcha)
function corte(g, e, dir, desde, hasta) {
  const p = puntos(g, e), L = g.elen[e];
  const cum = [0]; for (let i = 1; i < p.length; i++) cum.push(cum[i - 1] + dist(p[i - 1], p[i]));
  const k = cum[cum.length - 1] / (L || 1), at = (m) => {
    m *= k; let i = 1; while (i < p.length - 1 && cum[i] < m) i++;
    const t = cum[i] - cum[i - 1] ? (m - cum[i - 1]) / (cum[i] - cum[i - 1]) : 0;
    return [p[i - 1][0] + (p[i][0] - p[i - 1][0]) * t, p[i - 1][1] + (p[i][1] - p[i - 1][1]) * t];
  };
  const a = Math.min(desde, hasta), b = Math.max(desde, hasta);
  const o = [at(a)]; for (let i = 1; i < p.length - 1; i++) if (cum[i] > a * k && cum[i] < b * k) o.push(p[i]); o.push(at(b));
  return dir > 0 ? o : o.reverse();
}

const nombre = (g, e) => (g.ename[e] ? g.nombres[g.ename[e] - 1] : '');
const ROT = 4;

function armar(g, tramos, s, d, tiempo) {
  const coords = [], cumD = [], cumT = [], man = [];
  let D = 0, T = 0;
  const finTramo = [];
  for (const [e, dir, a, b] of tramos) {
    const pts = corte(g, e, dir, a, b), segT = g.elen[e] ? g.etime[e] / g.elen[e] : 0;
    for (let i = 0; i < pts.length; i++) {
      if (coords.length && i === 0) continue;
      if (coords.length) { const dd = dist(coords[coords.length - 1], pts[i]); D += dd; T += dd * segT; }
      coords.push(pts[i]); cumD.push(D); cumT.push(T);
    }
    finTramo.push(coords.length - 1);
  }
  man.push({ i: 0, tipo: 'ini', calle: nombre(g, tramos[0][0]), texto: 'Salí' + (nombre(g, tramos[0][0]) ? ' por ' + nombre(g, tramos[0][0]) : '') });
  for (let j = 0; j < tramos.length - 1; j++) {
    const [e1, dir1] = tramos[j], [e2] = tramos[j + 1], idx = finTramo[j];
    const v = dir1 > 0 ? g.eb[e1] : g.ea[e1];
    const rot1 = g.eflag[e1] & ROT, rot2 = g.eflag[e2] & ROT;
    if (rot1 && rot2) continue;
    if (!rot1 && rot2) {
      // entrada a rotonda: contar salidas hasta la que tomamos
      let n = 0, k = j + 1, sale = '';
      for (; k < tramos.length; k++) {
        const [ek, dk] = tramos[k];
        if (!(g.eflag[ek] & ROT)) { sale = nombre(g, ek); break; }
        const w = dk > 0 ? g.eb[ek] : g.ea[ek];
        for (let i = g.start[w]; i < g.start[w + 1]; i++) { const e = Math.abs(g.adj[i]) - 1; if (!(g.eflag[e] & ROT)) { n++; break; } }
      }
      n = Math.max(1, n);
      man.push({ i: idx, tipo: 'rot', n, calle: sale, texto: `En la rotonda, tomá la ${n}.ª salida` + (sale ? ' hacia ' + sale : '') });
      continue;
    }
    if (rot1 && !rot2) continue;
    const a = coords[Math.max(0, idx - 1)], b = coords[idx], c = coords[Math.min(coords.length - 1, idx + 1)];
    if (!a || !c || a === b || b === c) continue;
    const giro = ((rumboDe(b, c) - rumboDe(a, b) + 540) % 360) - 180, ag = Math.abs(giro);
    const n1 = nombre(g, e1), n2 = nombre(g, e2), cambia = n2 && n2 !== n1;
    if (g.deg[v] <= 2 && !cambia) continue;
    if (ag <= 30) { if (cambia && g.deg[v] > 2) man.push({ i: idx, tipo: 'recto', calle: n2, texto: 'Seguí por ' + n2 }); continue; }
    if (g.deg[v] <= 2 && ag < 60) continue;
    const lado = giro > 0 ? 'der' : 'izq', L = giro > 0 ? 'derecha' : 'izquierda';
    const tipo = ag > 165 ? 'u' : ag > 135 ? 'fuerte-' + lado : ag > 60 ? lado : 'leve-' + lado;
    const verbo = tipo === 'u' ? 'Pegá la vuelta' : ag > 135 ? 'Girá cerrado a la ' + L : ag > 60 ? 'Girá a la ' + L : 'Doblá levemente a la ' + L;
    man.push({ i: idx, tipo, calle: n2, texto: verbo + (n2 ? ' en ' + n2 : '') });
  }
  man.push({ i: coords.length - 1, tipo: 'fin', calle: '', texto: 'Llegaste a destino' });
  for (const m of man) { m.d = cumD[m.i]; }
  return { coords, cumD, cumT, man, dist: D, tiempo: T, desde: s, hasta: d };
}

// donde estoy sobre la ruta: { i (segmento), along (m), fuera (m) }
export function progreso(r, ll, desde = 0) {
  let best = null;
  const k = Math.cos(ll[0] * RAD), lo = Math.max(0, desde - 3), hi = Math.min(r.coords.length - 1, desde === 0 ? r.coords.length - 1 : desde + 400);
  for (let i = lo; i < hi; i++) {
    const p = r.coords[i], q = r.coords[i + 1];
    const ax = (p[1] - ll[1]) * k, ay = p[0] - ll[0], bx = (q[1] - ll[1]) * k, by = q[0] - ll[0];
    const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy, t = L2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L2)) : 0;
    const d = Math.hypot(ax + dx * t, ay + dy * t) * RAD * R;
    if (!best || d < best.fuera - 0.5) best = { i, along: r.cumD[i] + (r.cumD[i + 1] - r.cumD[i]) * t, fuera: d, t };
  }
  return best;
}

export function restante(r, pr) {
  const tAt = r.cumT[pr.i] + (r.cumT[pr.i + 1] - r.cumT[pr.i]) * pr.t;
  const prox = r.man.find((m) => m.d > pr.along + 3) || r.man[r.man.length - 1];
  return { dist: r.dist - pr.along, tiempo: r.tiempo - tAt, prox, falta: prox.d - pr.along };
}

// Buscador: sin tildes ni mayusculas, todas las palabras; primero lo que empieza igual y lo mas cerca.
export const normal = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9ñ ]/g, ' ');
const PESO = { ciudad: 0, pueblo: 1, barrio: 2, calle: 4 };
export function buscar(lugares, texto, cerca, max = 30) {
  const pal = normal(texto).split(/\s+/).filter(Boolean);
  if (!pal.length) return [];
  const out = [];
  for (const l of lugares) {
    const nn = l._n || (l._n = normal(l.n)), full = l._f || (l._f = nn + ' ' + normal(l.en));
    if (!pal.every((p) => full.includes(p))) continue;
    let sc = (PESO[l.t] ?? 3) * 2;
    if (nn.startsWith(pal[0])) sc -= 4; else if ((' ' + nn).includes(' ' + pal[0])) sc -= 2;
    if (cerca) sc += Math.min(10, dist(cerca, [l.y, l.x]) / 5000);
    out.push([sc, l]);
  }
  return out.sort((a, b) => a[0] - b[0]).slice(0, max).map((x) => x[1]);
}
