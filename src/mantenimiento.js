// Mantenimientos: cuanto falta por fecha o por km. Los datos se cargan en Ajustes y quedan en el
// telefono; los km avanzan solos con la velocidad que informa el OBD.
export const ITEMS = [['seguro', 'Seguro'], ['aceite', 'Aceite'], ['filtro', 'Filtro'], ['cubiertas', 'Cubiertas']];
const DIA = 86400e3;
const n = (v) => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : Number(v));

// datos: { km, kmBase: odometro OBD acumulado al cargar ese km, items: { aceite: { fecha, km } } }
// fecha y km son el PROXIMO vencimiento (lo que dice la oblea o la poliza).
export function kmActual(datos, obdAcum) { const k = n(datos?.km); return k == null ? null : Math.round(k + Math.max(0, obdAcum - (datos.kmBase || 0))); }

export function estado(datos, obdAcum, hoy = Date.now()) {
  const km = kmActual(datos, obdAcum);
  return ITEMS.map(([id, nombre]) => {
    const it = datos?.items?.[id] || {}, f = [];
    let nivel = null;
    const subir = (l) => { const o = { ok: 1, warn: 2, bad: 3 }; if (!nivel || o[l] > o[nivel]) nivel = l; };
    if (it.fecha) {
      const d = Math.ceil((Date.parse(it.fecha + 'T23:59:59') - hoy) / DIA) - 1;
      f.push(d < 0 ? `vencido hace ${-d} día${d === -1 ? '' : 's'}` : d === 0 ? 'vence hoy' : `${d} día${d === 1 ? '' : 's'}`);
      subir(d < 0 ? 'bad' : d <= 15 ? 'warn' : 'ok');
    }
    if (n(it.km) != null && km != null) {
      const r = n(it.km) - km;
      f.push(r < 0 ? `pasado ${(-r).toLocaleString('es-AR')} km` : `${r.toLocaleString('es-AR')} km`);
      subir(r < 0 ? 'bad' : r <= 1000 ? 'warn' : 'ok');
    }
    return { id, nombre, texto: f.join(' · ') || 'sin cargar', nivel };
  });
}
