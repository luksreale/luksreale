// Navegador: mapa de Misiones guardado dentro de la app (sin internet) y GPS de la tablet.
// El mapa sale de OpenStreetMap (archivo PMTiles armado al compilar) y se dibuja con MapLibre.
// Muestra la posicion, el rumbo, la calle por la que vas y la velocidad del GPS.
import maplibregl from 'maplibre-gl';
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
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function crearMapa(el, { onVelocidad } = {}) {
  el.innerHTML = `<div class="mp-map"></div>
  <div class="mp-card" id="mp_card"><b id="mp_calle">Buscando GPS…</b><span id="mp_sub">Activá la ubicación de la tablet</span></div>
  <div class="mp-ctl">
    <button type="button" id="mp_n" aria-label="Norte arriba o rumbo arriba"><svg viewBox="0 0 24 24"><path d="M12 3l5 15-5-3.5L7 18z"/></svg></button>
    <button type="button" id="mp_zi" aria-label="Acercar">+</button><button type="button" id="mp_zo" aria-label="Alejar">−</button>
    <button type="button" id="mp_c" aria-label="Centrar en la camioneta" hidden><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3.5"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/></svg></button>
  </div>
  <div class="mp-attr">© OpenStreetMap</div>`;
  const q = (id) => el.querySelector('#' + id);
  let map = null, marker = null, enMapa = false, watch = null, seguir = true, norte = false, last = null, rumbo = 0, alive = true;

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
    map.on('dragstart', () => { seguir = false; q('mp_c').hidden = false; });
    map.on('moveend', calle);
    q('mp_zi').onclick = () => map.zoomIn();
    q('mp_zo').onclick = () => map.zoomOut();
    q('mp_c').onclick = () => { seguir = true; q('mp_c').hidden = true; if (last) mover(last, true); };
    q('mp_n').onclick = () => { norte = !norte; q('mp_n').classList.toggle('on', norte); if (last) mover(last, true); };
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
    last = ll;
    if (onVelocidad && v != null) onVelocidad(v);
    mover(ll, false);
  }
  function mover(ll, ya) {
    if (!map) return;
    if (!enMapa) { marker.addTo(map); enMapa = true; }
    marker.setLngLat(ll).setRotation(rumbo);
    if (seguir) map.easeTo({ center: ll, bearing: norte ? 0 : rumbo, zoom: ya ? 16 : Math.max(map.getZoom(), 15), duration: ya ? 600 : 900, offset: [0, map.getContainer().clientHeight * 0.18] });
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

  iniciar();
  return {
    destroy() { alive = false; if (watch != null) navigator.geolocation.clearWatch(watch); if (map) map.remove(); el.innerHTML = ''; },
    resize() { if (map) map.resize(); },
  };
}
