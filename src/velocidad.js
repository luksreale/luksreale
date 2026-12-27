// Una sola velocidad para toda la pantalla. Manda la de la camioneta (ELM327) mientras sea reciente;
// si falta, la del GPS, filtrada: el GPS salta, y con poca precision o quieto inventa velocidad.
const VIGENTE = 4000, PREC_MAX = 30, MAX_CAMBIO = 20; // ms, metros, km/h por segundo

function filtro() {
  let v = null, t = 0, dudoso = null;
  return {
    meter(x, ts) {
      if (v !== null && ts <= t) return;
      // un salto imposible se ignora, salvo que la lectura siguiente lo confirme
      if (v !== null && ts - t < 5000 && Math.abs(x - v) > 6 + MAX_CAMBIO * Math.max(0.2, (ts - t) / 1000)
        && (dudoso === null || Math.abs(x - dudoso) > 10)) { dudoso = x; return; }
      dudoso = null; v = x; t = ts;
    },
    ver: (ahora) => (v !== null && ahora - t <= VIGENTE ? v : null),
    borrar() { v = null; t = 0; dudoso = null; },
  };
}

export function crearVelocidad() {
  const obd = filtro(), gps = filtro();
  let ultimas = [], gpsT = 0;
  return {
    obd(kmh, ts = Date.now()) { if (kmh != null && kmh >= 0 && kmh < 255) obd.meter(kmh, ts); },
    gps(kmh, precision, ts = Date.now()) {
      if (kmh == null || kmh < 0 || (precision ?? 0) > PREC_MAX) return;
      if (ts - gpsT > VIGENTE) ultimas = [];
      gpsT = ts;
      ultimas.push(kmh < 4 ? 0 : kmh); if (ultimas.length > 3) ultimas.shift();
      gps.meter([...ultimas].sort((a, b) => a - b)[Math.floor(ultimas.length / 2)], ts);
    },
    valor(ahora = Date.now()) { return obd.ver(ahora) ?? gps.ver(ahora); },
    borrar() { obd.borrar(); gps.borrar(); ultimas = []; },
  };
}
