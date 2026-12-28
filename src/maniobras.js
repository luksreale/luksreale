// Frenadas y aceleraciones bruscas, y resumen de fallas para mandar al servidor. Funciones puras.

export const FRENADA = -12, ACELERACION = 9; // km/h por segundo (~3,3 y 2,5 m/s2)
const IMPOSIBLE = 40;                         // mas que esto (~1,1 g) es una lectura mala
const SIN_OBD_MS = 5000, ENTRE_MS = 10000, CONFIRMA_MS = 2500, MARGEN = 3;

// Manda la velocidad de la camioneta; el GPS solo si falta, y sin contar arranques (quieto informa
// 0 y despues salta). Cada maniobra se avisa recien cuando la lectura siguiente la sostiene.
export function crearManiobras() {
  const obd = [], gps = [];
  let pendiente = null, ultimo = -Infinity, obdT = -Infinity;
  const meter = (lista, v, t, minimoPrevio) => {
    if (pendiente && pendiente.lista === lista) {
      const p = pendiente; pendiente = null;
      if (t - p.t <= CONFIRMA_MS && (p.tipo === 'frenada_brusca' ? v <= p.v + MARGEN : v >= p.v - MARGEN)) { ultimo = p.t; lista.push({ v, t }); return p.evento; }
    }
    while (lista.length && t - lista[0].t > CONFIRMA_MS) lista.shift();
    const antes = lista.at(-1); // tras un salto imposible se empieza de nuevo
    if (antes && Math.abs(v - antes.v) / (Math.max(500, t - antes.t) / 1000) > IMPOSIBLE) lista.length = 0;
    // referencia: la lectura mas vieja que tenga al menos 0,8 s (el OBD redondea a 1 km/h)
    const ref = lista.find((x) => t - x.t >= 800);
    lista.push({ v, t });
    if (!ref || t - ultimo <= ENTRE_MS || ref.v < minimoPrevio) return null;
    const a = (v - ref.v) / ((t - ref.t) / 1000);
    const tipo = a <= FRENADA && ref.v > 20 ? 'frenada_brusca' : a >= ACELERACION ? 'aceleracion_brusca' : null;
    if (tipo) pendiente = { lista, tipo, v, t, evento: { t, tipo, det: `${Math.round(ref.v)} a ${Math.round(v)} km/h (${a.toFixed(1)} km/h por segundo)` } };
    return null;
  };
  return {
    obd(v, t = Date.now()) {
      if (v == null || v < 0 || v >= 255) return null;
      obdT = t; gps.length = 0; if (pendiente?.lista === gps) pendiente = null;
      return meter(obd, v, t, 0);
    },
    gps(v, precision, t = Date.now()) {
      if (v == null || (precision ?? 99) >= 25 || t - obdT <= SIN_OBD_MS) return null;
      return meter(gps, v, t, 10);
    },
  };
}

// Junta las fallas repetidas de un periodo (la misma respuesta cuenta una vez, con la cantidad).
export function crearResumenFallas(max = 20) {
  let m = new Map(), descartadas = 0;
  return {
    anotar(que, detalle = '') {
      const det = `${que} ${detalle}`.replace(/ \[\d+ ms\]/g, '').trim().slice(0, 460);
      const x = m.get(det);
      if (x) x.n++;
      else if (m.size < max) m.set(det, { codigo: String(que).split(' ')[0].slice(0, 20), det, n: 1 });
      else descartadas++;
    },
    vaciar() {
      const out = [...m.values()].map((x) => ({ codigo: x.codigo, det: x.n > 1 ? `${x.det} (x${x.n})` : x.det }));
      if (descartadas) out.push({ codigo: 'OTRAS', det: `${descartadas} fallas distintas mas sin detallar` });
      m = new Map(); descartadas = 0;
      return out;
    },
  };
}
