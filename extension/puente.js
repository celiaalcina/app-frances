// Puente entre la página de Netflix (captura.js) y la extensión (fondo.js).
// Las páginas web no pueden hablar con la extensión directamente; este script sí.
(() => {
  'use strict';
  const TIPOS = new Set(['subtitulos', 'tiempo']);
  window.addEventListener('message', (ev) => {
    if (ev.source !== window || ev.origin !== location.origin) return;
    const d = ev.data;
    if (!d || d.__appFrances !== 1 || !d.msg || !TIPOS.has(d.msg.tipo)) return;
    try {
      chrome.runtime.sendMessage(d.msg).catch(() => {});
    } catch (e) {
      // La extensión se ha recargado: esta pestaña necesita F5 para volver a conectarse.
    }
  });
})();
