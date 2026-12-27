// Claro u oscuro en toda la app. En "auto" cambia solo con la salida y la puesta del sol
// del lugar donde esta la camioneta (Posadas hasta tener GPS).
let lugar = [-27.367, -55.896], modo = 'auto', claro = false;
const oyentes = new Set();

// Altura del sol (formulas aproximadas, error menor a un par de minutos): de dia si esta sobre el horizonte
export function esDeDia(fecha = new Date(), lat = lugar[0], lon = lugar[1]) {
  const rad = Math.PI / 180, d = fecha.getTime() / 86400000 - 10957.5; // dias desde el 1/1/2000 12:00 UTC
  const g = (357.529 + 0.98560028 * d) * rad, q = 280.459 + 0.98564736 * d;
  const l = (q + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * rad, e = 23.439 * rad;
  const ar = Math.atan2(Math.cos(e) * Math.sin(l), Math.cos(l)), dec = Math.asin(Math.sin(e) * Math.sin(l));
  const h = (18.697374558 + 24.06570982441908 * d) * 15 * rad + lon * rad - ar;
  return Math.asin(Math.sin(lat * rad) * Math.sin(dec) + Math.cos(lat * rad) * Math.cos(dec) * Math.cos(h)) > -0.833 * rad;
}

export const temaClaro = () => claro;
export const modoTema = () => modo;
export const alCambiarTema = (fn) => { oyentes.add(fn); return () => oyentes.delete(fn); };
export function actualizarTema() {
  const nuevo = modo === 'auto' ? esDeDia() : modo === 'claro';
  if (typeof document !== 'undefined') document.documentElement.classList.toggle('claro', nuevo);
  if (nuevo !== claro) { claro = nuevo; oyentes.forEach((fn) => fn(claro)); }
}
export function elegirTema(m) {
  modo = ['claro', 'oscuro'].includes(m) ? m : 'auto';
  try { localStorage.setItem('tema', modo); } catch {}
  actualizarTema();
}
export function ubicacionTema(lat, lon) { lugar = [lat, lon]; }
export function iniciarTema() {
  try { modo = localStorage.getItem('tema') || 'auto'; } catch {}
  actualizarTema();
  setInterval(actualizarTema, 60000);
}
