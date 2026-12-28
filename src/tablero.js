import { crearVelocidad } from './velocidad.js';
// Tablero digital S10 Diag, estilo pantalla de auto electrico: minimalista, oscuro, para tablet horizontal.
// Modulo sin dependencias: lo usa main.js con los datos de TripLogger, o el simulador
// cuando no hay ELM327. Solo dibuja: no habla con el adaptador.
//
//   const tb = createTablero(el, { tankL: 76, fuel: () => ({ l100, km }), onStop });
//   tb.update(trip, motivoEvento);   // trip = objeto de TripLogger (trip.ultimo = {pid: valor})
//   tb.destroy();

const RPM_MAX = 4500, RPM_RED = 4000;
const TANK_DEF = 76;


// Descripciones SAE de los codigos que mas aparecen en un diesel common rail.
const DTC = {
  P0087: 'Presión de rail baja', P0088: 'Presión de rail alta', P0101: 'Caudalímetro MAF fuera de rango',
  P0117: 'Sensor de temperatura de motor, señal baja', P0118: 'Sensor de temperatura de motor, señal alta',
  P0234: 'Sobrepresión del turbo', P0299: 'Turbo con poca presión', P0401: 'Flujo de EGR insuficiente',
  P0562: 'Tensión del sistema baja', P0641: 'Referencia 5 V del sensor A', P0651: 'Referencia 5 V del sensor B',
  P0697: 'Referencia 5 V del sensor C', P06A6: 'Referencia 5 V del sensor D',
  P2002: 'Filtro de partículas con baja eficiencia', P2463: 'Filtro de partículas con mucho hollín',
};

const fmt = (v, d = 0) => (v == null || !Number.isFinite(v) ? '–' : v.toLocaleString('es-AR', { minimumFractionDigits: d, maximumFractionDigits: d }));
export const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Iconos de linea simples (24x24)
const IC = {
  truck: '<path d="M2 15V9.5L4.5 6H11v4h9.5l1.5 3v2h-2"/><path d="M11 6v9H7"/><circle cx="5.5" cy="16" r="2"/><circle cx="17.5" cy="16" r="2"/><path d="M15 15H9"/>',
  nav: '<path d="M4 11l16-7-7 16-2-7z"/>',
  cam: '<path d="M3 8h4l2-2.5h6L17 8h4v11H3z"/><circle cx="12" cy="13.5" r="3.5"/>',
  temp: '<path d="M12 3v11"/><circle cx="12" cy="17.5" r="3"/><path d="M15 6h3M15 9h3M15 12h2"/>',
  turbo: '<circle cx="12" cy="12" r="8"/><path d="M12 12l4.5-4.5M12 4v2M4 12h2M18 12h2"/>',
  volt: '<rect x="4" y="7" width="16" height="12" rx="1.5"/><path d="M8 7V5M16 7V5M7.5 12.5h3M14 12.5h3M15.5 11v3"/>',
  mil: '<path d="M5 9h2V7h6l2 2h2v2h2v-2h1v7h-1v-2h-2v3h-3l-2 2H8l-1-2H5z" fill="currentColor" stroke="none"/>',
  link: '<path d="M7 8l10 8-5 4V4l5 4L7 16"/>',
  gear: '<circle cx="12" cy="12" r="3"/><circle cx="12" cy="12" r="6.5"/><path d="M12 3v2.5M12 18.5V21M3 12h2.5M18.5 12H21M5.6 5.6l1.8 1.8M16.6 16.6l1.8 1.8M5.6 18.4l1.8-1.8M16.6 7.4l1.8-1.8"/>',
  stop: '<rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor" stroke="none"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
};
const ic = (n) => `<svg viewBox="0 0 24 24" class="ic" aria-hidden="true">${IC[n]}</svg>`;

// S10 doble cabina (High Country) vista desde atras, sobre su carril. Dibujo propio, sin logos.
const REAR = `
<svg class="tb-rear" viewBox="0 0 300 260" aria-hidden="true">
  <defs><radialGradient id="tbg" cx="50%" cy="70%" r="50%"><stop offset="0" stop-color="#fff" stop-opacity=".14"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>
  <linearGradient id="tbl" x1="0" y1="1" x2="0" y2="0"><stop offset="0" stop-color="#5aa7ff"/><stop offset="1" stop-color="#5aa7ff" stop-opacity="0"/></linearGradient>
  <linearGradient id="tbb" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f6f7f8"/><stop offset=".6" stop-color="#dcdfe3"/><stop offset="1" stop-color="#b3b8bf"/></linearGradient>
  <linearGradient id="tbc" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f0f2f4"/><stop offset=".5" stop-color="#a3a9b0"/><stop offset="1" stop-color="#d2d5d9"/></linearGradient></defs>
  <path d="M18 260L138 20M282 260L162 20" class="ln"/>
  <path d="M70 260L144 20M230 260L156 20" stroke="url(#tbl)" class="lane"/>
  <ellipse cx="150" cy="204" rx="118" ry="40" fill="url(#tbg)"/>
  <g class="trk">
    <ellipse cx="150" cy="238" rx="86" ry="8" class="sh"/>
    <rect x="68" y="204" width="32" height="32" rx="6" class="wh"/><rect x="200" y="204" width="32" height="32" rx="6" class="wh"/>
    <path d="M102 112l7-40q2-7 10-7h62q8 0 10 7l7 40z" class="bod"/>
    <path d="M113 108l5-30q1-4 5-4h54q4 0 5 4l5 30z" class="win"/>
    <path d="M100 100l-20-4-3 12 21 3zM200 100l20-4 3 12-21 3z" class="mir"/>
    <path d="M108 64h84M112 64v-4M188 64v-4" class="rail"/>
    <rect x="138" y="68" width="24" height="3" rx="1.5" class="stop"/>
    <path d="M70 113q80-4 160 0" class="cov"/>
    <path d="M66 114q84-5 168 0l3 84q-87 5-174 0z" class="bod"/>
    <path d="M66 116h13l1 62H68zM234 116h-13l-1 62h12z" class="tl"/>
    <path d="M68 156h12v22H68.3zM232 156h-12v22h11.7z" class="tlc"/>
    <path d="M86 132q64-4 128 0M84 186h132" class="seam"/>
    <rect x="137" y="120" width="26" height="8" rx="2.5" class="hdl"/>
    <rect x="130" y="160" width="40" height="16" rx="2" class="pl"/>
    <rect x="58" y="192" width="184" height="20" rx="6" class="chr"/>
    <rect x="106" y="196" width="88" height="8" rx="2" class="stp"/>
  </g>
</svg>`;

// S10 doble cabina High Country 2017 de perfil (mirando a la izquierda), segun la foto de referencia:
// barras de techo, cubre caja, franja y estribo negros, llantas de muchos rayos. Sin logos.
const SPOKES = (cx) => Array.from({ length: 10 }, (_, i) => { const a = i * Math.PI / 5; return `M${(cx + 5 * Math.cos(a)).toFixed(1)} ${(116 + 5 * Math.sin(a)).toFixed(1)}L${(cx + 15.5 * Math.cos(a)).toFixed(1)} ${(116 + 15.5 * Math.sin(a)).toFixed(1)}`; }).join('');
const SIDE = `
<svg class="tb-side" viewBox="0 0 400 150" aria-hidden="true">
  <defs><linearGradient id="tbs" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f7f8f9"/><stop offset=".5" stop-color="#e6e9ec"/><stop offset="1" stop-color="#bcc1c7"/></linearGradient></defs>
  <ellipse cx="200" cy="142" rx="190" ry="5" class="sh"/>
  <path class="rail" d="M176 27h66M184 27v3M232 27v3"/>
  <path class="bod" d="M19 60L130 53L168 31Q208 26 244 29L252 58L381 58L385 100L388 104V112H349A31 31 0 0 0 287 112H113A31 31 0 0 0 51 112H22L16 104V66Z"/>
  <path class="cov" d="M254 56h127v3H254z"/>
  <path class="win" d="M140 55l28-20q2-2 7-2h25v22zM206 33h32q4 0 5 4l5 18h-42z"/>
  <path class="pil" d="M200 33h6v22h-6z"/>
  <path class="seam" d="M136 57v50M203 57v52M251 58v48"/>
  <path class="crease" d="M20 71l363-4"/>
  <path class="strp" d="M138 100L250 98v4L138 104z"/>
  <path class="hdl" d="M185 65h11v3h-11zM236 65h11v3h-11z"/>
  <path class="mir" d="M141 54l-13-3-2 8 13 2z"/>
  <path class="hl" d="M17 63l28-4 2 7-28 4z"/>
  <path class="gr" d="M16 71h22v16H16z"/><path class="chrl" d="M16 76h24M16 82h24"/>
  <path class="bmp" d="M16 92h30v18H22l-6-6z"/><circle cx="28" cy="100" r="3" class="fog"/>
  <path class="tl" d="M380 60h5v24h-4z"/>
  <path class="stp" d="M118 112h164v6H118z"/>
  <path class="fl" d="M46 112a36 36 0 0 1 72 0M282 112a36 36 0 0 1 72 0"/>
  <g><circle cx="82" cy="116" r="25" class="wh"/><circle cx="82" cy="116" r="17" class="rim"/><path d="${SPOKES(82)}" class="sp"/><circle cx="82" cy="116" r="4.5" class="hub"/></g>
  <g><circle cx="318" cy="116" r="25" class="wh"/><circle cx="318" cy="116" r="17" class="rim"/><path d="${SPOKES(318)}" class="sp"/><circle cx="318" cy="116" r="4.5" class="hub"/></g>
  <g class="tb-hs" data-z="motor"><circle cx="76" cy="78" r="10"/><circle cx="76" cy="78" r="3.5" class="c"/></g>
  <g class="tb-hs" data-z="turbo"><circle cx="108" cy="84" r="8"/><circle cx="108" cy="84" r="3" class="c"/></g>
  <g class="tb-hs" data-z="bateria"><circle cx="44" cy="74" r="8"/><circle cx="44" cy="74" r="3" class="c"/></g>
  <g class="tb-hs" data-z="tanque"><circle cx="266" cy="96" r="9"/><circle cx="266" cy="96" r="3.5" class="c"/></g>
</svg>`;

const cell = (id, label, unit) => `<div class="tb-cell" id="tb_${id}"><small>${label}</small><b id="tb_${id}_v">–</b><i>${unit}</i><span class="tb-bar"><span id="tb_${id}_b"></span></span></div>`;

function html(conMapa, conEntorno, foto, fotoAtras) {
  return `
<section class="tb-left">
  <div class="tb-st"><span class="tb-mil" id="tb_mil" hidden title="Testigo de motor">${ic('mil')}</span><span class="tb-sp"></span><span class="tb-link" id="tb_link"><i></i><em id="tb_linkt">ELM327</em></span></div>
  <div class="tb-speed"><svg class="tb-arc" viewBox="0 0 200 118" aria-hidden="true"><path class="fondo" d="M14 108A86 86 0 0 1 186 108"/><path class="valor" id="tb_arc" pathLength="100" d="M14 108A86 86 0 0 1 186 108"/><path class="marca" id="tb_lim" d=""/></svg><b id="tb_spd">–</b><small>km/h</small></div>
  <div class="tb-row1">
    <span class="tb-prnd" id="tb_prnd"><span>P</span><span>R</span><span>N</span><span>D</span></span>
    <span class="tb-load"><span id="tb_loadb"></span></span>
    <span class="tb-fuel"><em id="tb_range">–</em><span class="tb-fb"><span id="tb_fuelb"></span></span></span>
  </div>
  <div class="tb-row2">
    <span id="tb_t1">${ic('temp')}<b id="tb_tq">–</b><i>°C</i></span>
    <span id="tb_t2">${ic('turbo')}<b id="tb_bq">–</b><i>bar</i></span>
    <span id="tb_t3">${ic('volt')}<b id="tb_vq">–</b><i>V</i></span>
  </div>
  <div class="tb-scene"><div class="tb-rearbox${fotoAtras ? ' foto' : ''}">${REAR}${fotoAtras ? `<img class="tb-rearimg" src="${fotoAtras}" alt="">` : ''}</div><div class="tb-rpm"><b id="tb_rpm">–</b> rpm</div></div>
  <div class="tb-alerts" id="tb_alerts" aria-live="polite"></div>
</section>
<section class="tb-main" id="tb_view" data-v="map">
  <div class="tb-mapslot" id="tb_mapslot"></div>
  <div class="tb-top"><span id="tb_amb"></span><span class="tb-clock" id="tb_clock">–</span></div>
  <div class="tb-gauges" id="tb_gauges">
    ${cell('temp', 'Motor', '°C')}${cell('boost', 'Turbo', 'bar')}${cell('rail', 'Rail', 'bar')}
    ${cell('volt', 'Tensión', 'V')}${cell('fuel', 'Gasoil', '%')}${cell('load', 'Demanda', '%')}
  </div>
  <div class="tb-card tb-vcard" id="tb_vcard">
    <button class="tb-x" type="button" data-v="map" aria-label="Cerrar">${ic('x')}</button>
    <h2>S10 <span>High Country · 2.8 turbo diésel</span></h2>
    ${foto ? `<div class="tb-photo"><img src="${foto}" alt="">
      <span class="tb-hs" data-z="motor" style="left:29%;top:40%"></span><span class="tb-hs" data-z="turbo" style="left:38%;top:55%"></span>
      <span class="tb-hs" data-z="bateria" style="left:17%;top:42%"></span><span class="tb-hs" data-z="tanque" style="left:84%;top:58%"></span>
      <span class="tb-hs" data-z="puerta" style="left:58%;top:47%"></span><span class="tb-hs" data-z="luz" style="left:56%;top:24%"></span></div>` : SIDE}
    <div class="tb-mant" id="tb_mant"></div>
    <div class="tb-evs" id="tb_evs"></div>
    <div class="tb-codes" id="tb_codes"></div>
    <p class="tb-note" id="tb_note"></p>
  </div>
  <div class="tb-card tb-pcard" id="tb_pcard">
    <button class="tb-x" type="button" data-v="map" aria-label="Cerrar">${ic('x')}</button>
    <div class="tb-prox">${parkSvg()}</div>
    <div class="tb-cam"><div class="tb-camslot" id="tb_camslot"></div><small id="tb_camt">Cámara trasera</small></div>
  </div>
</section>
<nav class="tb-dock">
  <button type="button" class="tb-cfg" id="tb_cfg" aria-label="Conexión y ajustes">${ic('gear')}</button>
  <button type="button" data-v="veh" aria-label="Vehículo">${ic('truck')}</button>
  ${conMapa ? `<button type="button" data-v="map" aria-label="Mapa">${ic('nav')}</button>` : ''}
  ${conEntorno ? `<button type="button" data-v="park" aria-label="Entorno">${ic('cam')}</button>` : ''}
  <div class="tb-trip"><span><b id="tb_km">0</b> km</span><span><b id="tb_time">0:00</b></span><span><b id="tb_l100">–</b> L/100</span></div>
  <button type="button" class="tb-stop" id="tb_stop">${ic('stop')}<span>Detener</span></button>
</nav>`;
}

// Vista de estacionamiento: camioneta desde arriba (frente hacia arriba) con 4 sensores adelante y 4 atras.
const SENS = { del: [[124, 58], [140, 54], [160, 54], [176, 58]], tra: [[124, 342], [140, 346], [160, 346], [176, 342]] };
const band = (x, y, up, r0, r1, sp = 24) => {
  const c = up ? -90 : 90, a0 = (c - sp) * Math.PI / 180, a1 = (c + sp) * Math.PI / 180;
  const p = (a, r) => `${(x + r * Math.cos(a)).toFixed(1)} ${(y + r * Math.sin(a)).toFixed(1)}`;
  return `M${p(a0, r1)}A${r1} ${r1} 0 0 1 ${p(a1, r1)}L${p(a1, r0)}A${r0} ${r0} 0 0 0 ${p(a0, r0)}Z`;
};
function parkSvg() {
  let arcs = '';
  for (const [k, pts] of Object.entries(SENS)) pts.forEach(([x, y], i) => {
    for (let b = 0; b < 3; b++) arcs += `<path d="${band(x, y + (k === 'del' ? -4 : 4), k === 'del', 10 + b * 15, 22 + b * 15)}" class="pb" id="pb_${k}${i}_${b}"/>`;
  });
  return `<svg viewBox="0 0 300 400" class="tb-top3" aria-hidden="true">
    ${arcs}
    <rect x="112" y="54" width="76" height="292" rx="18" class="bod"/>
    <path d="M118 120q32-14 64 0l-6 34h-52z" class="win"/><path d="M122 226h56l4 16h-64z" class="win"/>
    <path d="M120 250h60v90h-60z" class="seam"/><path d="M112 110h-8v14h8M188 110h8v14h-8" class="seam"/>
    <text x="150" y="30" id="pk_del" class="pk">–</text><text x="150" y="386" id="pk_tra" class="pk">–</text>
  </svg>`;
}

// Calcula las alertas a partir de la ultima lectura. Cada una: [nivel, zona del dibujo, texto].
export function alertas(trip, u, ev) {
  const a = [], rpm = u[0x0C], v = u[0x42], tmp = u[0x05], lv = u[0x2F];
  if (trip.mil_actual) a.push(['bad', 'motor', 'Testigo de motor encendido']);
  for (const c of trip.dtc_actual || trip.dtc_inicio || []) {
    const code = String(c).slice(0, 5);
    a.push([/pend/.test(c) ? 'warn' : 'bad', /^P0(08|23|29)/.test(code) ? 'turbo' : 'motor', `${c}${DTC[code] ? ' · ' + DTC[code] : ''}`]);
  }
  if (tmp != null && tmp >= 105) a.push(['bad', 'motor', `Motor caliente: ${fmt(tmp)} °C`]);
  else if (tmp != null && tmp >= 100) a.push(['warn', 'motor', `Temperatura alta: ${fmt(tmp)} °C`]);
  if (v != null && v > 15) a.push(['bad', 'bateria', `Sobretensión: ${fmt(v, 1)} V`]);
  else if (v != null && rpm > 500 && v < 13) a.push(['warn', 'bateria', `El alternador carga poco: ${fmt(v, 1)} V`]);
  else if (v != null && v >= 5 && !(rpm > 0) && v < 12) a.push(['warn', 'bateria', `Batería baja: ${fmt(v, 1)} V`]);
  if (lv != null && lv < 12) a.push(['warn', 'tanque', `Queda poco gasoil: ${fmt(lv)} %`]);
  if (ev) a.push(['warn', /rail|MAP|turbo/i.test(ev) ? 'turbo' : 'motor', ev]);
  return a;
}

// opts: tankL (numero o funcion), fuel(trip) -> { l100 }, onStop, label, sim, onVista(v)
//       foto: imagen de la camioneta para la ficha; fotoAtras: vista de atras del panel izquierdo (si no, van los dibujos).
//       onAjustes: muestra el engranaje (conexion y configuracion).
//       mapa: true deja lugar a un mapa (tb.mapSlot); entorno: true suma sensores y camara (tb.camSlot).
// trip.marcha ('P','R','N','D') es opcional: si no viene, se marca D cuando la camioneta se mueve.
export function createTablero(root, opts = {}) {
  const tankL = () => (typeof opts.tankL === 'function' ? opts.tankL() : opts.tankL) || TANK_DEF;
  root.classList.add('tb');
  root.innerHTML = html(!!opts.mapa, !!opts.entorno, opts.foto, opts.fotoAtras);
  const $ = (id) => root.querySelector('#' + id);
  $('tb_stop').onclick = () => opts.onStop && opts.onStop();
  $('tb_stop').hidden = true; // se muestra mientras se graba un viaje (setGrabando)
  $('tb_cfg').onclick = () => opts.onAjustes && opts.onAjustes();
  $('tb_cfg').hidden = !opts.onAjustes;
  $('tb_codes').innerHTML = `<div class="tb-a"><i></i>${opts.onAjustes ? 'Tocá el engranaje para conectar el ELM327' : 'Esperando datos'}</div>`;
  $('tb_linkt').textContent = opts.label || 'ELM327';
  root.classList.toggle('sim', !!opts.sim);
  root.classList.toggle('nomap', !opts.mapa);

  // derecha: 'map' (mapa limpio), 'veh' (ficha de la camioneta) o 'park' (sensores y camara), como tarjetas sobre el mapa
  const setVista = (v) => {
    if (!opts.mapa && v === 'map') v = 'veh'; // sin mapa, la ficha de la camioneta queda fija
    $('tb_view').dataset.v = v;
    root.querySelectorAll('.tb-dock button[data-v]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === v)));
    if (opts.onVista) opts.onVista(v);
  };
  root.querySelectorAll('[data-v]').forEach((b) => { if (b.tagName === 'BUTTON') b.onclick = () => { porEvento = false; setVista(b.dataset.v === $('tb_view').dataset.v && b.dataset.v !== 'map' ? 'map' : b.dataset.v); }; });
  setVista(opts.mapa ? 'map' : 'veh');

  const nivel = (d) => (d == null ? -1 : d < 0.4 ? 3 : d < 0.8 ? 2 : d < 1.5 ? 1 : 0);
  function setProximidad(px = {}) {
    for (const k of ['del', 'tra']) {
      const ds = px[k] || [];
      for (let i = 0; i < 4; i++) {
        const n = nivel(ds[i]);
        for (let b = 0; b < 3; b++) {
          const el = $(`pb_${k}${i}_${b}`); if (!el) continue;
          el.setAttribute('class', 'pb' + (n > 0 && b < n ? ' l' + n : '') + (ds[i] == null ? ' off' : ''));
        }
      }
      const vals = ds.filter((x) => x != null), m = vals.length ? Math.min(...vals) : null;
      $('pk_' + k).textContent = m == null ? '' : m < 2.5 ? `${Math.round(m * 100)} cm` : '';
      $('pk_' + k).setAttribute('class', 'pk l' + Math.max(0, nivel(m)));
    }
  }

  const shown = { spd: 0, rpm: 0 }, target = { spd: null, rpm: null };
  const veloc = crearVelocidad();
  let antes = 0;
  let raf = 0, alive = true, lastEv = null, lastEvT = 0, trip0 = null;
  const reduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const lane = root.querySelector('.tb-rear .lane');
  let off = 0;
  const frame = (ahora = 0) => {
    if (!alive) return;
    // mismo suavizado con la pantalla rapida o lenta
    const paso = reduce ? 1 : 1 - Math.exp(-Math.min(200, ahora - antes) / 200); antes = ahora;
    target.spd = veloc.valor();
    for (const k of ['spd', 'rpm']) if (target[k] != null) shown[k] += (target[k] - shown[k]) * paso;
    const txt = target.spd == null ? '–' : String(Math.round(shown.spd));
    $('tb_spd').textContent = txt;
    // el mismo numero sobre el mapa
    const mv = root.querySelector('#mp_v'), caja = root.querySelector('#mp_vel');
    if (mv) { mv.textContent = txt; caja.hidden = target.spd == null; }
    pintarArco(target.spd == null ? 0 : shown.spd);
    $('tb_rpm').textContent = target.rpm == null ? '–' : fmt(Math.round(shown.rpm / 10) * 10);
    // marcas del carril que avanzan con la velocidad
    if (lane && !reduce) { off = (off + shown.spd * 0.06) % 40; lane.style.strokeDashoffset = String(-off); }
    raf = requestAnimationFrame(frame);
  };
  raf = requestAnimationFrame(frame);

  // velocimetro en arco: celeste, ambar cerca del limite (90 %) y rojo al pasarlo
  const TOPE = 180;
  let arcoAntes = '';
  function pintarArco(v) {
    const lim = (opts.limite && opts.limite()) || null; // lo define la web; sin dato no se marca
    const p = clamp(v / TOPE, 0, 1) * 100, nivel = !lim ? '' : v > lim ? 'bad' : v >= lim * 0.9 ? 'warn' : '';
    const clave = `${p.toFixed(1)}${nivel}${lim}`;
    if (clave === arcoAntes) return;
    arcoAntes = clave;
    $('tb_arc').style.strokeDasharray = `${p} 100`;
    root.querySelector('.tb-speed').dataset.nivel = nivel;
    if (!lim) return $('tb_lim').setAttribute('d', '');
    const a = Math.PI * (1 - clamp(lim / TOPE, 0, 1)), pt = (r) => `${(100 + r * Math.cos(a)).toFixed(1)} ${(108 - r * Math.sin(a)).toFixed(1)}`;
    $('tb_lim').setAttribute('d', `M${pt(78)}L${pt(96)}`);
  }

  // tarjeta de mantenimientos (en la ficha de la camioneta)
  function pintarMant() {
    const m = opts.mant && opts.mant();
    if (!m) return;
    $('tb_mant').innerHTML = `<h3>Mantenimientos${m.km != null ? ` <span>${fmt(m.km)} km</span>` : ''}</h3>`
      + (m.sinDatos ? '<div class="tb-a nada"><i></i><b>Sin datos</b>se cargan en la web</div>' : m.items.map((x) => `<div class="tb-a ${x.nivel || 'nada'}"><i></i><b>${x.nombre}</b>${esc(x.texto)}</div>`).join(''));
  }
  pintarMant(); const mt = setInterval(pintarMant, 30000);

  const clock = () => { $('tb_clock').textContent = new Date().toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hour12: false }); };
  clock(); const ct = setInterval(clock, 15000);

  const lvlT = (t) => (t >= 105 ? 'bad' : t >= 100 ? 'warn' : '');
  const setCell = (id, val, min, max, d, lvl) => {
    $(`tb_${id}_v`).textContent = fmt(val, d);
    $(`tb_${id}_b`).style.width = val == null ? '0%' : clamp((val - min) / (max - min), 0, 1) * 100 + '%';
    const l = val == null || !lvl ? '' : lvl(val);
    $('tb_' + id).classList.toggle('warn', l === 'warn'); $('tb_' + id).classList.toggle('bad', l === 'bad');
    return l;
  };
  const setQ = (id, box, val, d, l) => { $(id).textContent = fmt(val, d); $(box).className = l || ''; };

  function update(trip, ev) {
    if (!alive || !trip) return;
    trip0 = trip;
    const u = trip.ultimo || {}, rpm = u[0x0C], spd = u[0x0D];
    veloc.obd(spd, trip.velT);
    target.rpm = rpm ?? null;
    const boost = u[0x0B] != null && u.baro != null ? (u[0x0B] - u.baro) / 100 : null;
    const lvlV = (v) => (v > 15 ? 'bad' : (rpm > 500 && v < 13) || (!(rpm > 0) && v < 12) ? 'warn' : '');
    const lt = setCell('temp', u[0x05] ?? null, 40, 120, 0, lvlT);
    setCell('boost', boost, 0, 2, 2);
    setCell('rail', u[0x23] != null ? u[0x23] / 100 : null, 0, 1800, 0);
    const lvv = setCell('volt', u[0x42] ?? null, 10, 16, 1, lvlV);
    const lv = u[0x2F] ?? null;
    setCell('fuel', lv, 0, 100, 0, (x) => (x < 12 ? 'warn' : ''));
    setCell('load', u[0x04] ?? null, 0, 100, 0);
    setQ('tb_tq', 'tb_t1', u[0x05] ?? null, 0, lt); setQ('tb_bq', 'tb_t2', boost, 2); setQ('tb_vq', 'tb_t3', u[0x42] ?? null, 1, lvv);
    $('tb_loadb').style.width = clamp((u[0x04] ?? 0) / 100, 0, 1) * 100 + '%';
    $('tb_amb').textContent = u[0x46] != null ? `${fmt(u[0x46])} °C` : '';

    const g = trip.marcha || (spd > 2 ? 'D' : null);
    root.querySelectorAll('#tb_prnd span').forEach((s) => s.classList.toggle('on', s.textContent === g));

    const fs = opts.fuel ? opts.fuel(trip) || {} : {};
    const L = lv != null ? (lv / 100) * tankL() : null;
    $('tb_range').textContent = L != null && fs.l100 ? `${fmt(Math.round(L / fs.l100 * 100 / 5) * 5)} km` : lv != null ? `${fmt(lv)} %` : '–';
    $('tb_fuelb').style.width = (lv ?? 0) + '%';
    root.querySelector('.tb-fb').classList.toggle('low', lv != null && lv < 12);
    $('tb_l100').textContent = fmt(fs.viaje ?? fs.l100, 1);
    $('tb_km').textContent = fmt(trip.km || 0, 1);
    const sec = Math.max(0, Math.round((Date.now() - Date.parse(trip.inicio)) / 1000));
    $('tb_time').textContent = sec >= 3600 ? `${Math.floor(sec / 3600)}:${String(Math.floor(sec / 60) % 60).padStart(2, '0')} h` : `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;

    if (ev) { lastEv = ev; lastEvT = Date.now(); }
    const al = alertas(trip, u, Date.now() - lastEvT < 12000 ? lastEv : null);
    $('tb_mil').hidden = !trip.mil_actual;
    const sev = {};
    for (const [l, z] of al) if (sev[z] !== 'bad') sev[z] = l;
    root.querySelectorAll('.tb-hs').forEach((x) => { x.classList.toggle('warn', sev[x.dataset.z] === 'warn'); x.classList.toggle('bad', sev[x.dataset.z] === 'bad'); });
    pintarEventos(); avisarNuevas(al);
    const chips = (list) => list.map(([l, , t]) => `<div class="tb-a ${l}"><i></i>${esc(t)}</div>`).join('');
    $('tb_alerts').innerHTML = chips(al.slice(0, 2)) + (al.length > 2 ? `<div class="tb-more">y ${al.length - 2} más en la ficha de la camioneta</div>` : '');
    $('tb_codes').innerHTML = al.length ? chips(al) : '<div class="tb-a ok"><i></i>Sin alertas ni códigos</div>';
    const evs = (trip.eventos || []).length;
    $('tb_note').textContent = evs ? `${evs} evento${evs === 1 ? '' : 's'} grabado${evs === 1 ? '' : 's'} en este viaje` : 'Grabando el viaje';
  }

  // Eventos de la camioneta: la ficha con la foto se abre sola y se cierra cuando terminan.
  // El ELM327 lee solo el motor (OBD-II); puertas, luz interior y sensores de estacionamiento
  // van por la red de carroceria y necesitan otro adaptador (ESP32 con CAN). Queda listo para eso.
  const EVT = { puerta: ['bad', 'puerta', 'Puerta abierta'], porton: ['warn', 'tanque', 'Portón de la caja abierto'],
    luz: ['warn', 'luz', 'Luz interior encendida'], estacionar: ['warn', 'tanque', 'Maniobra de estacionamiento'] };
  const evOn = new Map(); let porEvento = false; const vistos = new Set();
  const pintarEventos = () => {
    $('tb_evs').innerHTML = [...evOn.values()].map(([l, , t]) => `<div class="tb-a ${l}"><i></i>${esc(t)}</div>`).join('');
    root.querySelectorAll('.tb-hs').forEach((x) => {
      if (x.dataset.z === 'puerta' || x.dataset.z === 'luz') x.classList.remove('warn', 'bad');
      const e = [...evOn.values()].find((v) => v[1] === x.dataset.z); if (e) x.classList.add(e[0]);
    });
  };
  const evento = (tipo, on = true, texto) => {
    const base = EVT[tipo] || ['warn', 'motor', tipo];
    if (on) evOn.set(tipo, texto ? [base[0], base[1], texto] : base); else evOn.delete(tipo);
    pintarEventos();
    const v = $('tb_view').dataset.v;
    if (evOn.size) {
      if (tipo === 'estacionar' && on && opts.entorno) { setVista('park'); porEvento = true; return; }
      if (v !== 'veh' && v !== 'park') { setVista('veh'); porEvento = true; }
    } else if (porEvento && opts.mapa) { setVista('map'); porEvento = false; }
  };
  // un codigo de falla o alerta grave nueva tambien abre la ficha (una vez por alerta)
  const avisarNuevas = (al) => {
    for (const [l, , t] of al) if (l === 'bad' && !vistos.has(t)) { vistos.add(t); if ($('tb_view').dataset.v === 'map') { setVista('veh'); porEvento = true; } }
  };

  return {
    update, setVista, setProximidad, evento, pintarMant,
    // devuelve la velocidad que se esta mostrando, para que el mapa muestre la misma
    velGps(kmh, precision) { veloc.gps(kmh, precision); return veloc.valor(); },
    // velocidad (0D) y RPM (0C) que llegan entre vuelta y vuelta
    rapido(pid, v, ts) { if (pid === 0x0D) veloc.obd(v, ts); else target.rpm = v; },
    reset() { veloc.borrar(); vistos.clear(); target.spd = null; update({ inicio: new Date().toISOString(), km: 0, eventos: [], ultimo: {} }); },
    setGrabando(on) { $('tb_stop').hidden = !on || !opts.onStop; },
    mapSlot: $('tb_mapslot'), camSlot: $('tb_camslot'),
    setCamara(texto) { $('tb_camt').textContent = texto; },
    setLink(text, ok = true) { $('tb_linkt').textContent = text; $('tb_link').classList.toggle('off', !ok); },
    get trip() { return trip0; },
    destroy() { alive = false; cancelAnimationFrame(raf); clearInterval(ct); clearInterval(mt); root.innerHTML = ''; root.classList.remove('tb', 'sim', 'nomap'); },
  };
}

// ---- Simulador: arma objetos con la misma forma que TripLogger para probar sin la camioneta.
// fallas=true agrega el P0641 (el de esta S10), recalentamiento y un evento de rail.
export function simular(onTick, { hz = 4, fallas = () => false, objetivo: objFn = null } = {}) {
  const t0 = Date.now(), baro = 100;
  const trip = { inicio: new Date(t0).toISOString(), km: 0, eventos: [], dtc_actual: [], mil_actual: false, ultimo: {} };
  let spd = 0, objetivo = 0, cambio = 0, temp = 62, fuel = 64, rpm = 750, load = 18, last = t0, evT = 0;
  const marchas = [4.1, 2.4, 1.6, 1.2, 1.0, 0.78]; // relaciones aproximadas: rpm por km/h ≈ 30 × relación
  const tick = () => {
    const now = Date.now(), dt = (now - last) / 1000; last = now;
    if (now > cambio) { objetivo = [30, 40, 50, 60, 45, 35][Math.floor(Math.random() * 6)]; cambio = now + 7000 + Math.random() * 6000; }
    const obj = objFn ? objFn(objetivo) : objetivo;
    const acel = clamp(obj - spd, -6, 3.5);
    spd = clamp(spd + acel * dt * 1.4, 0, 140);
    const m = marchas.findIndex((r, i) => i === marchas.length - 1 || spd * 30 * r < 2300);
    const rpmObj = spd < 3 ? 760 : clamp(spd * 30 * marchas[m] * 0.42 + 900, 1000, 4200) + (acel > 1 ? 250 : 0);
    rpm += (rpmObj - rpm) * 0.5;
    load = clamp(acel > 0.5 ? 55 + acel * 9 : acel < -0.5 ? 6 : 22 + spd * 0.15, 0, 100);
    const caliente = fallas();
    temp += ((caliente ? 108 : 88) - temp) * 0.02;
    fuel = Math.max(3, fuel - spd * dt * 0.00009);
    trip.km += spd * dt / 3600;
    trip.dtc_actual = caliente ? ['P0641'] : [];
    trip.mil_actual = caliente;
    let ev = null;
    if (caliente && now - evT > 15000) { evT = now; ev = 'Caída en Presión rail con el pie quieto'; trip.eventos.push({ seg: Math.round((now - t0) / 1000), motivo: ev }); }
    trip.ultimo = {
      0x0D: Math.round(spd), 0x0C: Math.round(rpm), 0x04: Math.round(load), 0x05: Math.round(temp),
      0x0B: Math.round(baro + (load / 100) * 150 * clamp(rpm / 2000, 0.2, 1)), baro,
      0x23: Math.round(30000 + load * 1200 + rpm * 6), 0x42: Math.round((14.1 + Math.random() * 0.2) * 100) / 100,
      0x2F: Math.round(fuel), 0x46: 31, 0x49: Math.round(load * 0.9),
    };
    onTick(trip, ev);
  };
  tick();
  const id = setInterval(tick, 1000 / hz);
  return { stop: () => clearInterval(id), trip };
}
