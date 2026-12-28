// Mantenimientos: cuanto falta por fecha o por km. Los datos (y los km) se cargan y se llevan en la
// web de mecanica; aca solo se calculan los avisos.
export const ITEMS = [['seguro', 'Seguro'], ['aceite', 'Aceite'], ['filtro', 'Filtro'], ['cubiertas', 'Cubiertas']];
const DIA = 86400e3;
const n = (v) => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : Number(v));

// vehiculo: lo que manda la web { km, mantenimientos: { aceite: { fecha, km } } }
// fecha y km son el PROXIMO vencimiento (lo que dice la oblea o la poliza).
export function estado(vehiculo, hoy = Date.now()) {
  const km = n(vehiculo?.km);
  return ITEMS.map(([id, nombre]) => {
    const it = vehiculo?.mantenimientos?.[id] || {}, f = [];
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
