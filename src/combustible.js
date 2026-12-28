// Gasoil: nivel filtrado, consumo estimado y autonomia. Funciones puras (sin DOM ni adaptador).

// El sensor de nivel se mueve con el gasoil: en marcha no se usa. Con la camioneta quieta se
// promedian varios minutos. Una carga solo cuenta si el promedio sube mas de CARGA % estando parada.
export const QUIETO_MS = 20000;   // al frenar se espera a que el gasoil se calme
export const PROMEDIO_MS = 120000; // lo minimo que hay que estar parado para dar por buena la medicion
export const PROVISORIO_MS = 5000; // a los pocos segundos ya se muestra un valor, sin confirmar
const VENTANA_MS = 600000, MIN_MUESTRAS = 6, CARGA = 5;
const NULOS = 6; // lecturas de velocidad perdidas seguidas (~3 s) para dejar de darla por quieta

const promedio = (a) => { // sin el 20 % mas alto y mas bajo
  const b = [...a].sort((x, y) => x - y), k = Math.floor(b.length * 0.2), c = b.slice(k, b.length - k);
  return c.reduce((s, x) => s + x, 0) / c.length;
};

export function crearNivel(guardado = null) {
  let nivel = Number.isFinite(guardado) ? guardado : null;
  let desde = null, m = [], base = nivel, cargado = false;
  let provisorio = null, pm = [], nulos = 0;
  const cortar = () => { desde = null; m = []; pm = []; base = nivel; cargado = false; };
  return {
    // una lectura perdida no corta la parada; varias seguidas si (no se sabe si esta quieta)
    velocidad(kmh) {
      if (kmh == null) { if (++nulos >= NULOS) cortar(); return; }
      nulos = 0;
      if (kmh > 0) cortar();
    },
    // devuelve { carga: [antes, despues] } la vez que detecta una carga
    muestra(pct, t) {
      if (pct == null) return null;
      if (desde == null) { desde = t; base = nivel; }
      if (t - desde >= PROVISORIO_MS) { // mediana de las ultimas, para lo que se muestra mientras tanto
        pm.push(pct); if (pm.length > 9) pm.shift();
        provisorio = [...pm].sort((a, b) => a - b)[Math.floor(pm.length / 2)];
      }
      if (t - desde < QUIETO_MS) return null;
      m.push([t, pct]);
      while (m.length && t - m[0][0] > VENTANA_MS) m.shift();
      if (m.length < MIN_MUESTRAS || t - m[0][0] < PROMEDIO_MS - QUIETO_MS) return null;
      const p = promedio(m.map((x) => x[1]));
      let carga = null;
      if (base == null || p <= base) nivel = p;
      else if (p > base + CARGA) { if (!cargado) carga = [base, p]; cargado = true; nivel = p; }
      else nivel = base + (p - base) * 0.2; // subida chica: ruido o pendiente, se corrige de a poco
      return carga ? { carga } : null;
    },
    // nivel confirmado; si todavia no hubo una parada larga, el provisorio de la ultima parada
    valor() { const v = nivel ?? provisorio; return v != null ? Math.round(v * 10) / 10 : null; },
    confirmado: () => nivel,
  };
}

// Relacion aire/gasoil de un diesel segun la carga del motor (muy pobre en ralenti, ~18 a fondo).
const AFR = [[0, 85], [15, 60], [35, 30], [60, 23], [100, 18]];
export function afr(carga) {
  for (let i = 1; i < AFR.length; i++) {
    const [a, x] = AFR[i - 1], [b, y] = AFR[i];
    if (carga <= b) return x + (y - x) * (Math.max(a, carga) - a) / (b - a);
  }
  return AFR[AFR.length - 1][1];
}

// Litros por hora. Usa el caudal de aire (MAF); si el ECM no lo da, lo calcula con la presion de
// admision y las vueltas (motor 2.8, rendimiento volumetrico 0,85, aire a 40 C). Es una estimacion.
export function litrosHora({ rpm, carga, maf, map, kmh, directo }) {
  if (rpm == null || rpm < 300) return 0;
  if (directo != null) return directo;
  if (carga == null) return null;
  if (carga < 3 && (kmh ?? 0) > 20) return 0; // frenando con el motor no inyecta
  const aire = maf ?? (map != null ? (map * 1000 * 0.0028 * 0.85 * (rpm / 120)) / (287 * 313) * 1000 : null);
  return aire == null ? null : (aire / afr(carga)) * 3600 / 835; // 835 g por litro
}

// Consumo promedio de los viajes de los ultimos dias (los que tienen litros estimados).
export function consumoReciente(trips, ahora = Date.now(), dias = 7, minKm = 20) {
  let km = 0, litros = 0;
  for (const t of trips) if (t.litros > 0 && t.km > 0 && ahora - Date.parse(t.inicio) <= dias * 86400e3) { km += t.km; litros += t.litros; }
  return km >= minKm ? (litros / km) * 100 : null;
}
