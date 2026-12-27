import { esDeDia } from '../src/tema.js';
// Posadas (UTC-3): [hora UTC, se espera de dia]
const casos = [['2026-12-27T15:00Z', true], ['2026-12-27T08:00Z', false], ['2026-12-27T10:00Z', true], ['2026-12-27T22:00Z', true],
  ['2026-12-27T23:30Z', false], ['2026-06-21T10:00Z', false], ['2026-06-21T11:00Z', true], ['2026-06-21T22:00Z', false]];
const fallas = casos.filter(([t, dia]) => esDeDia(new Date(t), -27.367, -55.896) !== dia);
if (fallas.length) { console.log('FALLA', fallas); process.exit(1); }
console.log('OK tema por hora');
