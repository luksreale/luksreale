// Voz del navegador: usa el lector de texto de Android (sin internet si el idioma esta descargado).
import { TextToSpeech } from '@capacitor-community/text-to-speech';

let mudo = localStorage.getItem('s10_voz') === '0';
export const vozActiva = () => !mudo;
export function setVoz(on) { mudo = !on; localStorage.setItem('s10_voz', on ? '1' : '0'); if (!on) callar(); }
export async function callar() { try { await TextToSpeech.stop(); } catch { try { speechSynthesis.cancel(); } catch { /* sin voz */ } } }
export async function decir(t) {
  if (mudo || !t) return;
  try { await TextToSpeech.stop(); await TextToSpeech.speak({ text: t, lang: 'es-AR', rate: 1.0, pitch: 1.0, volume: 1.0, category: 'playback' }); }
  catch {
    try { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(t); u.lang = 'es-AR'; speechSynthesis.speak(u); } catch { /* sin voz */ }
  }
}
