import { crearVelocidad } from '../src/velocidad.js';
const fallas = [], es = (n, a, b) => { if (a !== b) fallas.push(`${n}: ${a} en vez de ${b}`); };
let s = crearVelocidad();
s.obd(60, 1000); es('obd', s.valor(1100), 60);
s.gps(75, 8, 1500); es('manda la camioneta', s.valor(1600), 60);
s.obd(160, 2000); es('salto imposible', s.valor(2100), 60);
s.obd(62, 3000); es('sigue normal', s.valor(3100), 62);
es('sin camioneta usa gps', s.valor(7200) === null || s.valor(7200) === 75, true);
s = crearVelocidad();
s.gps(2, 8, 1000); es('quieto', s.valor(1000), 0);
s.gps(40, 80, 2000); es('gps impreciso', s.valor(2000), 0);
s = crearVelocidad();
[50, 52, 95, 53, 54].forEach((v, i) => s.gps(v, 8, 1000 + i * 1000));
es('pico de gps', s.valor(5000) <= 54, true);
es('dato viejo', s.valor(20000), null);
if (fallas.length) { console.log('FALLA', fallas); process.exit(1); }
console.log('OK velocidad');
