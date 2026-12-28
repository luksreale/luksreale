// Registro crudo para diagnosticar cortes: respuestas raras del ELM327 con la hora, cortes de
// Bluetooth y ritmo de lectura. Queda solo en el telefono. Lo repetido se cuenta, no se duplica.
const KEY = 'bitacora', MAX = 1500, JUNTAR_MS = 60000;

export function crearBitacora(store = globalThis.localStorage) {
  let lista = [];
  try { lista = JSON.parse(store.getItem(KEY)) || []; } catch {}
  let pendiente = null, oyente = null;
  const guardar = () => { pendiente = null; try { store.setItem(KEY, JSON.stringify(lista)); } catch { lista.splice(0, lista.length >> 1); } };
  return {
    escuchar(fn) { oyente = fn; },
    anotar(que, detalle = '', t = Date.now()) {
      oyente?.(que, detalle);
      for (let i = lista.length - 1; i >= 0 && i >= lista.length - 8; i--) {
        const x = lista[i];
        if (x.q === que && x.d === detalle && t - x.u < JUNTAR_MS) { x.n++; x.u = t; pendiente ||= setTimeout(guardar, 5000); return; }
      }
      lista.push({ t, u: t, q: que, d: detalle, n: 1 });
      if (lista.length > MAX) lista.splice(0, lista.length - MAX);
      pendiente ||= setTimeout(guardar, 5000);
    },
    guardar() { if (pendiente) clearTimeout(pendiente); guardar(); },
    texto() {
      const h = (ms) => { const d = new Date(ms), z = (x, n = 2) => String(x).padStart(n, '0');
        return `${z(d.getDate())}/${z(d.getMonth() + 1)} ${z(d.getHours())}:${z(d.getMinutes())}:${z(d.getSeconds())}.${z(d.getMilliseconds(), 3)}`; };
      return lista.map((x) => `${h(x.t)}  ${x.q}${x.d ? '  ' + x.d : ''}${x.n > 1 ? `  (x${x.n}, hasta ${h(x.u).slice(6)})` : ''}`).join('\n');
    },
    lista: () => lista,
  };
}
