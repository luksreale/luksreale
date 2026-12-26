// Navegador: mapa de Misiones guardado dentro de la app (sin internet) y GPS de la tablet.
// El mapa sale de OpenStreetMap (archivo PMTiles armado al compilar) y se dibuja con MapLibre.
// Muestra la posicion, el rumbo, la calle por la que vas y la velocidad del GPS.
// Navegacion: buscar un destino (o mantener apretado el mapa), calcular el camino sin internet y guiar giro a giro con voz.
import maplibregl from 'maplibre-gl';
import { leerRutas, calcularRuta, progreso, restante, buscar } from './ruteo.js';
import { decir, callar, vozActiva, setVoz } from './voz.js';
import 'maplibre-gl/dist/maplibre-gl.css';
import { PMTiles, Protocol } from 'pmtiles';
import { layers, namedFlavor } from '@protomaps/basemaps';

// El archivo se lee entero una vez (unos MB) y se sirve desde memoria: no depende de pedidos parciales.
class BufSource {
  constructor(buf) { this.buf = buf; }
  getKey() { return 'misiones'; }
  async getBytes(offset, length) { return { data: this.buf.slice(offset, offset + length) }; }
}

const POSADAS = [-55.8961, -27.3671];
const ROADS = ['roads_highway', 'roads_major', 'roads_minor', 'roads_link', 'roads_bridges_major', 'roads_bridges_minor', 'roads_bridges_highway'];
const IC = {
  recto: '<path d="M12 21V5M6 11l6-6 6 6"/>',
  der: '<path d="M7 21v-8a4 4 0 0 1 4-4h8M15 5l4 4-4 4"/>',
  u: '<path d="M16 21V9a4 4 0 0 0-8 0v5M5 11l3 4 3-4"/>',
  rot: '<circle cx="12" cy="8.5" r="4.5"/><path d="M12 13v8"/>',
  fin: '<path d="M6 21V4h11l-2.5 4 2.5 4H6"/>',
};
function icono(m) {
  const t = m.tipo, izq = /izq/.test(t);
  let body = IC.recto, tr = '';
  if (t === 'der' || t === 'izq') body = IC.der;
  else if (/leve/.test(t)) tr = `rotate(${izq ? -40 : 40} 12 12)`;
  else if (/fuerte/.test(t)) { body = IC.der; tr = 'rotate(35 12 12)'; }
  else if (t === 'u') body = IC.u;
  else if (t === 'rot') body = IC.rot + `<text x="12" y="11.3" text-anchor="middle" font-size="7" font-weight="700" fill="currentColor" stroke="none">${m.n}</text>`;
  else if (t === 'fin') body = IC.fin;
  const flip = izq && (t === 'izq' || /fuerte/.test(t)) ? 'scale(-1 1) translate(-24 0)' : '';
  return `<svg viewBox="0 0 24 24"><g transform="${flip} ${tr}">${body}</g></svg>`;
}
const fmtD = (m) => (m >= 1000 ? (m / 1000).toFixed(m >= 10000 ? 0 : 1).replace('.', ',') + ' km' : (m >= 300 ? Math.round(m / 50) * 50 : Math.max(10, Math.round(m / 10) * 10)) + ' m');
const fmtT = (s) => (s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min` : `${Math.max(1, Math.round(s / 60))} min`);
const hora = (s) => new Date(Date.now() + s * 1000).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' });
const dicho = (m, falta) => (m.tipo === 'fin' ? 'Llegaste a destino' : (falta ? `En ${fmtD(falta).replace(' m', ' metros').replace(' km', ' kilómetros')}, ` : '') + m.texto.charAt(0).toLowerCase() + m.texto.slice(1));
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function crearMapa(el, { onVelocidad, onPosicion } = {}) {
  el.innerHTML = `<div class="mp-map"></div>
  <div class="mp-card" id="mp_card"><b id="mp_calle">Buscando GPS…</b><span id="mp_sub">Activá la ubicación de la tablet</span></div>
  <div class="mp-nav" id="mp_nav" hidden>
    <div class="mp-nav-i" id="mp_ni"></div>
    <div class="mp-nav-t"><b id="mp_nd">–</b><span id="mp_nt"></span></div>
    <div class="mp-nav-s"><span id="mp_ns"></span>
      <button type="button" id="mp_voz" aria-label="Voz"></button><button type="button" id="mp_fin" aria-label="Terminar navegación">✕</button></div>
  </div>
  <div class="mp-pre" id="mp_pre" hidden><b id="mp_pn"></b><span id="mp_pd"></span>
    <div><button type="button" class="pri" id="mp_go" hidden>Iniciar</button><button type="button" id="mp_cx">Cancelar</button></div></div>
  <div class="mp-bus" id="mp_bus" hidden>
    <div class="mp-bus-h"><input id="mp_q" type="search" placeholder="Buscar calle, barrio, ciudad o lugar" autocomplete="off" enterkeyhint="search">
      <button type="button" id="mp_bx" aria-label="Cerrar">✕</button></div>
    <ul id="mp_res"></ul>
  </div>
  <button type="button" class="mp-aqui" id="mp_aqui" hidden>Ir acá</button>
  <div class="mp-ctl">
    <button type="button" id="mp_b" aria-label="Buscar destino"><svg viewBox="0 0 24 24"><circle cx="10.5" cy="10.5" r="6.5" fill="none"/><path d="M15.5 15.5L21 21"/></svg></button>
    <button type="button" id="mp_n" aria-label="Norte arriba o rumbo arriba"><svg viewBox="0 0 24 24"><path d="M12 3l5 15-5-3.5L7 18z"/></svg></button>
    <button type="button" id="mp_zi" aria-label="Acercar">+</button><button type="button" id="mp_zo" aria-label="Alejar">−</button>
    <button type="button" id="mp_c" aria-label="Centrar en la camioneta" hidden><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3.5"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/></svg></button>
  </div>
  <div class="mp-attr">© OpenStreetMap</div>`;
  const q = (id) => el.querySelector('#' + id);
  let map = null, marker = null, enMapa = false, watch = null, seguir = true, norte = false, last = null, rumbo = 0, alive = true, vel = 0, prec = 99;
  let grafo = null, lugares = null, destino = null, ruta = null, navegando = false, pIdx = 0, fueraN = 0, tRuta = 0, avisos = {}, ultimaMan = null;

  async function iniciar() {
    let buf;
    try { const r = await fetch('./mapa/misiones.pmtiles'); if (!r.ok) throw new Error(String(r.status)); buf = await r.arrayBuffer(); }
    catch { q('mp_calle').textContent = 'Mapa no disponible'; q('mp_sub').textContent = 'Esta versión se compiló sin el mapa de Misiones'; return; }
    if (!alive) return;
    const proto = new Protocol();
    maplibregl.addProtocol('pmtiles', proto.tile);
    proto.add(new PMTiles(new BufSource(buf)));
    const base = location.href.replace(/[^/]*([?#].*)?$/, '');
    const flavor = { ...namedFlavor('dark'), background: '#1d2024', earth: '#1d2024' };
    map = new maplibregl.Map({
      container: el.querySelector('.mp-map'), center: POSADAS, zoom: 14, attributionControl: false, pitchWithRotate: false,
      style: { version: 8, glyphs: base + 'mapa/fonts/{fontstack}/{range}.pbf', sprite: base + 'mapa/sprites/dark',
        sources: { protomaps: { type: 'vector', url: 'pmtiles://misiones' } }, layers: layers('protomaps', flavor, { lang: 'es' }) },
    });
    const flecha = document.createElement('div'); flecha.className = 'mp-me';
    flecha.innerHTML = '<svg viewBox="0 0 40 40"><path d="M20 5l11 28-11-7-11 7z"/></svg>';
    marker = new maplibregl.Marker({ element: flecha, rotationAlignment: 'map' }).setLngLat(POSADAS);
    map.on('load', () => {
      const antes = (map.getStyle().layers.find((l) => l.type === 'symbol') || {}).id;
      map.addSource('ruta', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      map.addLayer({ id: 'ruta-borde', type: 'line', source: 'ruta', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#1a4fa3', 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 5, 17, 14] } }, antes);
      map.addLayer({ id: 'ruta', type: 'line', source: 'ruta', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#3e8bff', 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 3, 17, 9] } }, antes);
    });
    map.on('dragstart', () => { seguir = false; q('mp_c').hidden = false; q('mp_aqui').hidden = true; });
    map.on('contextmenu', (e) => ofrecer(e.point, e.lngLat));
    // mantener apretado el mapa: "Ir aca"
    let lp = null, p0 = null;
    const cont = map.getCanvasContainer();
    cont.addEventListener('touchstart', (ev) => {
      if (ev.touches.length !== 1) { clearTimeout(lp); return; }
      const r = cont.getBoundingClientRect(), t = ev.touches[0]; p0 = [t.clientX - r.left, t.clientY - r.top];
      clearTimeout(lp); lp = setTimeout(() => ofrecer({ x: p0[0], y: p0[1] }, map.unproject(p0)), 650);
    }, { passive: true });
    cont.addEventListener('touchmove', (ev) => { const r = cont.getBoundingClientRect(), t = ev.touches[0]; if (!p0 || Math.hypot(t.clientX - r.left - p0[0], t.clientY - r.top - p0[1]) > 12) clearTimeout(lp); }, { passive: true });
    cont.addEventListener('touchend', () => clearTimeout(lp));
    map.on('click', () => { q('mp_aqui').hidden = true; });
    map.on('moveend', calle);
    q('mp_zi').onclick = () => map.zoomIn();
    q('mp_zo').onclick = () => map.zoomOut();
    q('mp_c').onclick = () => { seguir = true; q('mp_c').hidden = true; if (last) mover(last, true); };
    q('mp_n').onclick = () => { norte = !norte; q('mp_n').classList.toggle('on', norte); if (last) mover(last, true); };
    q('mp_b').onclick = abrirBuscador;
    q('mp_bx').onclick = () => { q('mp_bus').hidden = true; q('mp_q').blur(); };
    let tq = null;
    q('mp_q').oninput = () => { clearTimeout(tq); tq = setTimeout(listar, 150); };
    q('mp_res').onclick = (ev) => { const li = ev.target.closest('li[data-i]'); if (!li || !li._l) return; const l = li._l; q('mp_bus').hidden = true; q('mp_q').blur(); irA([l.y, l.x], l.n + (l.en && l.t !== 'ciudad' ? ', ' + l.en : '')); };
    q('mp_cx').onclick = cancelar;
    q('mp_fin').onclick = cancelar;
    q('mp_go').onclick = iniciarNav;
    q('mp_voz').onclick = () => { setVoz(!vozActiva()); pintarVoz(); };
    pintarVoz();
    if (navigator.geolocation) {
      watch = navigator.geolocation.watchPosition(posicion, (e) => {
        q('mp_calle').textContent = 'Sin GPS';
        q('mp_sub').textContent = e && e.code === 1 ? 'Permití la ubicación para S10 Diag en Ajustes de Android' : 'Esperando señal de GPS';
      }, { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 });
    }
  }

  // rumbo: el del GPS si viene y la camioneta se mueve; si no, el calculado entre dos posiciones
  function posicion(p) {
    const c = p.coords, ll = [c.longitude, c.latitude], v = c.speed != null && c.speed >= 0 ? c.speed * 3.6 : null;
    if (c.heading != null && !Number.isNaN(c.heading) && (v ?? 0) > 3) rumbo = c.heading;
    else if (last && (v ?? 0) > 3) {
      const dx = (ll[0] - last[0]) * Math.cos(ll[1] * Math.PI / 180), dy = ll[1] - last[1];
      if (Math.hypot(dx, dy) > 0.00003) rumbo = (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360;
    }
    last = ll; vel = v ?? 0; prec = c.accuracy ?? 99;
    if (onVelocidad && v != null) onVelocidad(v);
    if (onPosicion) onPosicion(c, p.timestamp || Date.now());
    mover(ll, false);
    if (navegando) guiar(ll);
  }
  function mover(ll, ya) {
    if (!map) return;
    if (!enMapa) { marker.addTo(map); enMapa = true; }
    marker.setLngLat(ll).setRotation(rumbo);
    const zNav = vel > 70 ? 15 : vel > 35 ? 16 : 17;
    if (seguir) map.easeTo({ center: ll, bearing: norte ? 0 : rumbo, zoom: navegando ? zNav : ya ? 16 : Math.max(map.getZoom(), 15), duration: ya ? 600 : 900, offset: [0, map.getContainer().clientHeight * 0.18] });
    else calle();
  }
  // la calle por la que vas: el nombre de la calle que pasa bajo la flecha
  function calle() {
    if (!map || !last) return;
    const pt = map.project(last), box = [[pt.x - 10, pt.y - 10], [pt.x + 10, pt.y + 10]];
    const ids = ROADS.filter((id) => map.getLayer(id));
    const f = map.queryRenderedFeatures(box, { layers: ids }).find((x) => x.properties && (x.properties['name:es'] || x.properties.name));
    const n = f ? f.properties['name:es'] || f.properties.name : null;
    q('mp_calle').innerHTML = n ? esc(n) : 'Sin nombre de calle';
    q('mp_sub').textContent = 'GPS activo';
  }

  // ---- navegacion ----
  async function cargarRutas() {
    if (grafo) return grafo;
    const r = await fetch('./mapa/rutas.bin');
    if (!r.ok) throw new Error('sin rutas');
    grafo = leerRutas(await r.arrayBuffer());
    return grafo;
  }
  async function abrirBuscador() {
    q('mp_bus').hidden = false; q('mp_aqui').hidden = true;
    q('mp_q').focus();
    if (!lugares) {
      q('mp_res').innerHTML = '<li class="mp-msg">Cargando lugares…</li>';
      try { const r = await fetch('./mapa/lugares.json'); if (!r.ok) throw 0; lugares = await r.json(); }
      catch { q('mp_res').innerHTML = '<li class="mp-msg">Esta versión no trae el buscador. Mantené apretado el mapa para elegir el destino.</li>'; return; }
    }
    listar();
  }
  function listar() {
    if (!lugares) return;
    const t = q('mp_q').value.trim(), ul = q('mp_res');
    if (t.length < 2) { ul.innerHTML = '<li class="mp-msg">Escribí al menos 2 letras. También podés mantener apretado el mapa.</li>'; return; }
    const res = buscar(lugares, t, last ? [last[1], last[0]] : [POSADAS[1], POSADAS[0]]);
    if (!res.length) { ul.innerHTML = '<li class="mp-msg">No encontré ese lugar</li>'; return; }
    ul.innerHTML = res.map((l, i) => `<li data-i="${i}"><b>${esc(l.n)}</b><span>${esc(l.t)}${l.en && l.t !== 'ciudad' ? ' · ' + esc(l.en) : ''}</span></li>`).join('');
    ul.querySelectorAll('li[data-i]').forEach((li) => { li._l = res[+li.dataset.i]; });
  }
  function ofrecer(pt, lngLat) {
    const b = q('mp_aqui');
    b.style.left = pt.x + 'px'; b.style.top = pt.y + 'px'; b.hidden = false;
    b.onclick = () => { b.hidden = true; irA([lngLat.lat, lngLat.lng], 'Punto elegido en el mapa'); };
  }
  function dibujar(coords) {
    const src = map && map.getSource('ruta'); if (!src) return;
    src.setData({ type: 'FeatureCollection', features: coords && coords.length > 1 ? [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: coords.map((p) => [p[1], p[0]]) } }] : [] });
  }
  async function irA(dest, nombre) {
    destino = { ll: dest, nombre };
    q('mp_pre').hidden = false; q('mp_go').hidden = true;
    q('mp_pn').textContent = nombre; q('mp_pd').textContent = grafo ? 'Calculando el camino…' : 'Preparando las rutas de Misiones…';
    await new Promise((r) => setTimeout(r, 30));
    try { await cargarRutas(); } catch { q('mp_pd').textContent = 'Esta versión no trae las rutas para navegar.'; return; }
    q('mp_pd').textContent = 'Calculando el camino…';
    await new Promise((r) => setTimeout(r, 20));
    const desde = last ? [last[1], last[0]] : [POSADAS[1], POSADAS[0]];
    ruta = calcularRuta(grafo, desde, dest, last && vel > 8 ? rumbo : null);
    tRuta = Date.now();
    if (!ruta) { q('mp_pd').textContent = 'No encontré un camino hasta ahí.'; dibujar(null); return; }
    dibujar(ruta.coords);
    q('mp_pd').textContent = `${fmtD(ruta.dist)} · ${fmtT(ruta.tiempo)} · llegada ${hora(ruta.tiempo)}${last ? '' : ' · sin GPS, desde Posadas'}`;
    q('mp_go').hidden = false;
    seguir = false; q('mp_c').hidden = false;
    const b = new maplibregl.LngLatBounds();
    for (const p of ruta.coords) b.extend([p[1], p[0]]);
    map.fitBounds(b, { padding: { top: 90, bottom: 120, left: 40, right: 80 }, maxZoom: 16, duration: 700, bearing: 0 });
  }
  function iniciarNav() {
    if (!ruta) return;
    navegando = true; pIdx = 0; fueraN = 0; avisos = {}; ultimaMan = null;
    q('mp_pre').hidden = true; q('mp_card').hidden = true; q('mp_nav').hidden = false;
    seguir = true; q('mp_c').hidden = true;
    decir(`${fmtD(ruta.dist).replace(' km', ' kilómetros').replace(' m', ' metros')} hasta ${destino.nombre}. ${ruta.man[0].texto}.`);
    pintarNav(restante(ruta, { i: 0, along: 0, t: 0 }));
    if (last) mover(last, true);
  }
  function cancelar() {
    navegando = false; ruta = null; destino = null; dibujar(null); callar();
    q('mp_pre').hidden = true; q('mp_nav').hidden = true; q('mp_card').hidden = false;
    if (last) { seguir = true; q('mp_c').hidden = true; mover(last, true); }
  }
  function pintarVoz() {
    q('mp_voz').innerHTML = vozActiva()
      ? '<svg viewBox="0 0 24 24"><path d="M4 9v6h4l5 4V5L8 9z"/><path d="M16 9a4 4 0 0 1 0 6M18.5 6.5a7.5 7.5 0 0 1 0 11" fill="none"/></svg>'
      : '<svg viewBox="0 0 24 24"><path d="M4 9v6h4l5 4V5L8 9z"/><path d="M16 9l5 6M21 9l-5 6" fill="none"/></svg>';
  }
  function pintarNav(rs) {
    const m = rs.prox;
    q('mp_ni').innerHTML = icono(m);
    q('mp_nd').textContent = m.tipo === 'fin' && rs.falta < 25 ? 'Llegaste' : fmtD(rs.falta);
    q('mp_nt').textContent = m.tipo === 'fin' ? destino.nombre : m.texto;
    q('mp_ns').textContent = `Llegada ${hora(rs.tiempo)} · ${fmtD(rs.dist)} · ${fmtT(rs.tiempo)}`;
  }
  async function reruta(ll) {
    tRuta = Date.now();
    const r = calcularRuta(grafo, ll, destino.ll, vel > 8 ? rumbo : null);
    if (!r) return;
    ruta = r; pIdx = 0; fueraN = 0; avisos = {}; dibujar(ruta.coords);
    decir('Recalculando. ' + ruta.man[0].texto);
  }
  function guiar(lngLat) {
    if (!ruta) return;
    const ll = [lngLat[1], lngLat[0]];
    const pr = progreso(ruta, ll, pIdx);
    if (!pr) return;
    if (pr.fuera > Math.max(40, prec * 1.5)) {
      if (++fueraN >= 2 && Date.now() - tRuta > 6000) { reruta(ll); return; }
    } else fueraN = 0;
    pIdx = pr.i;
    const rs = restante(ruta, pr), m = rs.prox, k = ruta.man.indexOf(m);
    dibujar([ll, ...ruta.coords.slice(pr.i + 1)]);
    pintarNav(rs);
    const av = avisos[k] || (avisos[k] = {});
    if (m.tipo === 'fin') {
      if (rs.falta < 30 && !av.ya) { av.ya = 1; decir('Llegaste a destino'); setTimeout(() => { if (navegando && ruta && ruta.man.indexOf(m) === k) cancelar(); }, 15000); }
      else if (rs.falta < 400 && rs.falta > 100 && !av.cerca) { av.cerca = 1; decir(dicho({ tipo: 'x', texto: 'Llegás a destino' }, rs.falta)); }
      return;
    }
    if (vel > 55 && rs.falta < 800 && rs.falta > 350 && !av.lejos) { av.lejos = 1; decir(dicho(m, rs.falta)); }
    else if (rs.falta <= 220 && rs.falta > 70 && !av.cerca) { av.cerca = 1; decir(dicho(m, rs.falta)); }
    else if (rs.falta <= Math.max(35, vel * 1.2) && !av.ya) { av.ya = 1; av.cerca = 1; decir(dicho(m)); }
  }

  iniciar();
  return {
    destroy() { alive = false; callar(); if (watch != null) navigator.geolocation.clearWatch(watch); if (map) map.remove(); el.innerHTML = ''; },
    resize() { if (map) map.resize(); },
  };
}
