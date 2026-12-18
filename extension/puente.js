// Puente entre la página de Netflix (captura.js) y la extensión (fondo.js).
// Las páginas web no pueden hablar con la extensión directamente; este script sí.
(() => {
  'use strict';
  const TIPOS = new Set(['subtitulos', 'tiempo']);
  // Órdenes de la extensión (del móvil) → reproductor de Netflix (captura.js)
  chrome.runtime.onMessage.addListener((m) => {
    if (m && m.tipo === 'control' && (m.accion === 'pausa' || m.accion === 'play')) {
      window.postMessage({ __appFrancesOrden: 1, accion: m.accion, ep: m.ep }, location.origin);
    }
  });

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
