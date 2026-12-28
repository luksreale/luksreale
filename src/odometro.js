// Prueba del odometro real: se pide una vez al conectar y se anota que contesta cada modulo.
// Solo servicios de lectura (01, 1A, 22). Ninguno esta confirmado en la S10 2017.

export const ODO_KEY = 0xD0A6; // clave del km leido de la camioneta en lo que se manda al servidor
// En GM el odometro figura como identificador $DF en 1/64 km (foros); 01 A6 es el estandar (desde 2019).
const MODULOS = [['MOTOR 7E0', 0x7E0, 0x7E8], ['CARROCERIA 241', 0x241, 0x641], ['TABLERO 24C', 0x24C, 0x64C]];
const hex = (d) => [...d].map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join('');
const u32 = (d) => d.reduce((a, b) => a * 256 + b, 0);

// creible: un recorrido posible y, si la web tiene km cargados, parecido (15 % o 5.000 km)
export function creible(km, kmWeb) {
  if (!(km >= 100 && km <= 2000000)) return false;
  return kmWeb == null || Math.abs(km - kmWeb) <= Math.max(5000, kmWeb * 0.15);
}

export async function probarOdometro(diag, { kmWeb = null, anotar = () => {}, sup = new Set() } = {}) {
  const hallados = [];
  // una respuesta positiva se traduce a km; el resto se describe tal cual
  const pedir = async (cmd, id, cabeza, divisor, fuente) => {
    const r = await diag.q(cmd, 1500);
    const msgs = id ? r[id] || [] : Object.values(r).flat();
    for (const m of msgs) if (cabeza.every((b, i) => m[i] === b) && m.length > cabeza.length) {
      const d = m.slice(cabeza.length, cabeza.length + 4), km = Math.round((u32(d) / divisor) * 10) / 10;
      const ok = d.length >= 3 && creible(km, kmWeb);
      if (ok) hallados.push({ km, fuente });
      return `${cmd}=${hex(d)} (${km} km${ok ? ', CREIBLE' : ''})`;
    }
    const neg = msgs.find((m) => m[0] === 0x7F);
    return `${cmd}=${neg ? 'rechaza ' + hex(neg.slice(2, 3)) : msgs.length ? 'otra respuesta ' + hex(msgs[0].slice(0, 8)) : 'sin respuesta'}`;
  };
  const falla = diag.e.onFalla;
  diag.e.onFalla = () => {}; // los "NO DATA" de la prueba no cuentan como fallas de lectura
  try {
    anotar(`01A6 ${await pedir('01A6', null, [0x41, 0xA6], 10, '01A6')}${sup.has(0xA6) ? '' : ' (el motor no lo declara)'} | km en la web: ${kmWeb ?? 'sin dato'}`);
    await diag.e.cmd('ATST64');
    for (const [nombre, req, resp] of MODULOS) {
      await diag.target(req, resp);
      const id = resp.toString(16).toUpperCase();
      const a = await pedir('1ADF', id, [0x5A, 0xDF], 64, nombre + ' 1ADF');
      const b = await pedir('2200DF', id, [0x62, 0x00, 0xDF], 64, nombre + ' 2200DF');
      anotar(`${nombre}: ${a} | ${b}`);
    }
  } catch (e) {
    anotar(`prueba interrumpida: ${(e && e.message) || e}`);
  } finally {
    diag.e.onFalla = falla;
    try { await diag.resetTarget(); await diag.e.cmd(diag.st || 'ATST96'); } catch {} // si hubo corte, lo repone setup()
  }
  const r = hallados[0] || null;
  anotar(r ? `resultado: ${r.km} km por ${r.fuente}` : 'resultado: ningun pedido dio un km creible');
  return r;
}
