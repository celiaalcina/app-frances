// Se ejecuta dentro de la página de Netflix.
// 1. Captura el archivo de subtítulos en francés cuando el reproductor lo descarga.
// 2. Vigila el reproductor y avisa del segundo exacto al reproducir, pausar o saltar
//    (y cada pocos segundos, como recordatorio).
// No habla con internet: pasa los datos a puente.js, que los entrega a la extensión.

(() => {
  'use strict';
  if (window.__appFrancesCaptura) return;
  window.__appFrancesCaptura = true;

  function enviar(msg) {
    window.postMessage({ __appFrances: 1, msg }, location.origin);
  }

  function episodioActual() {
    const m = location.pathname.match(/\/watch\/(\d+)/);
    return m ? m[1] : null;
  }

  // ---------------------------------------------------------------------------
  // Título del episodio (solo se ve en la página cuando se muestran los controles)
  // ---------------------------------------------------------------------------
  const titulos = {};
  function leerTitulo() {
    const ep = episodioActual();
    if (!ep) return null;
    const el = document.querySelector('[data-uia="video-title"]');
    if (el) {
      const partes = [...el.querySelectorAll('h4, span')].map((e) => e.textContent.trim()).filter(Boolean);
      const texto = (partes.length ? partes.join(' · ') : el.textContent.trim()).slice(0, 200);
      if (texto) titulos[ep] = texto;
    }
    return titulos[ep] || null;
  }

  // ---------------------------------------------------------------------------
  // Lectura de archivos de subtítulos (TTML/DFXP/IMSC y WebVTT)
  // ---------------------------------------------------------------------------
  function parseClock(s, tickRate) {
    s = String(s || '').trim();
    let m;
    if ((m = s.match(/^(\d+(?:\.\d+)?)t$/))) return parseFloat(m[1]) / tickRate;
    if ((m = s.match(/^(\d+):(\d{2}):(\d{2}(?:\.\d+)?)$/))) return +m[1] * 3600 + +m[2] * 60 + parseFloat(m[3]);
    if ((m = s.match(/^(\d{2}):(\d{2}(?:\.\d+)?)$/))) return +m[1] * 60 + parseFloat(m[2]);
    if ((m = s.match(/^(\d+(?:\.\d+)?)ms$/))) return parseFloat(m[1]) / 1000;
    if ((m = s.match(/^(\d+(?:\.\d+)?)s$/))) return parseFloat(m[1]);
    return NaN;
  }

  function cleanLines(raw) {
    return raw.split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
  }

  function ttmlText(node) {
    let out = '';
    for (const child of node.childNodes) {
      if (child.nodeType === 3) out += child.nodeValue;
      else if (child.nodeType === 1) out += child.localName === 'br' ? '\n' : ttmlText(child);
    }
    return out;
  }

  function parseTtml(text) {
    const doc = new DOMParser().parseFromString(text, 'text/xml');
    if (doc.getElementsByTagName('parsererror').length) throw new Error('XML no válido');
    const root = doc.documentElement;
    const tickRate = parseFloat(
      root.getAttribute('ttp:tickRate') ||
      root.getAttributeNS('http://www.w3.org/ns/ttml#parameter', 'tickRate')) || 10000000;
    const cues = [];
    for (const p of doc.getElementsByTagNameNS('*', 'p')) {
      const start = parseClock(p.getAttribute('begin') ?? p.parentElement?.getAttribute('begin'), tickRate);
      const end = parseClock(p.getAttribute('end') ?? p.parentElement?.getAttribute('end'), tickRate);
      const text = cleanLines(ttmlText(p));
      if (Number.isFinite(start) && Number.isFinite(end) && text) cues.push({ start, end, text });
    }
    return cues.sort((a, b) => a.start - b.start);
  }

  function parseVtt(text) {
    const cues = [];
    for (const block of text.replace(/\r/g, '').split(/\n{2,}/)) {
      const lines = block.split('\n');
      const i = lines.findIndex((l) => l.includes('-->'));
      if (i < 0) continue;
      const [a, b] = lines[i].split('-->');
      const start = parseClock(a.trim().split(/\s+/)[0], 1);
      const end = parseClock(b.trim().split(/\s+/)[0], 1);
      const body = cleanLines(lines.slice(i + 1).join('\n').replace(/<[^>]+>/g, ''));
      if (Number.isFinite(start) && Number.isFinite(end) && body) cues.push({ start, end, text: body });
    }
    return cues.sort((a, b) => a.start - b.start);
  }

  function looksLikeSubtitle(text) {
    const head = text.slice(0, 3000).replace(/^\uFEFF/, '').trimStart();
    return head.startsWith('WEBVTT') || (/<tt[\s>:]/.test(head) && /ttml/i.test(head));
  }

  // ---------------------------------------------------------------------------
  // Captura de los subtítulos en la red
  // ---------------------------------------------------------------------------
  const enviados = new Set(); // episodio|nº frases|primera frase: para no repetir

  function onSubtitleText(text) {
    if (typeof text !== 'string' || text.length < 10 || !looksLikeSubtitle(text)) return;
    const ep = episodioActual();
    if (!ep) return;
    // Solo francés: el idioma viene en el propio archivo (xml:lang="fr")
    const lang = (text.slice(0, 3000).match(/xml:lang\s*=\s*"([^"]*)"/) || [])[1] || '';
    if (!lang.toLowerCase().startsWith('fr')) return;
    let cues;
    try {
      const head = text.replace(/^\uFEFF/, '').trimStart();
      cues = head.startsWith('WEBVTT') ? parseVtt(head) : parseTtml(text);
    } catch (e) {
      return;
    }
    if (!cues.length) return;
    const clave = `${ep}|${cues.length}|${cues[0].text}`;
    if (enviados.has(clave)) return;
    enviados.add(clave);
    enviar({ tipo: 'subtitulos', episodio: ep, idioma: lang, titulo: leerTitulo(), subtitulos: cues });
  }

  const decoder = typeof TextDecoder === 'function' ? new TextDecoder('utf-8') : null;
  function onSubtitleBuffer(buf) {
    if (!decoder || Object.prototype.toString.call(buf) !== '[object ArrayBuffer]') return;
    if (buf.byteLength < 10 || buf.byteLength > 8e6) return;
    // Solo los primeros bytes: los trozos de vídeo son binarios y se descartan al momento.
    const head = decoder.decode(new Uint8Array(buf, 0, Math.min(200, buf.byteLength))).replace(/^\uFEFF/, '').trimStart();
    if (head.startsWith('<') || head.startsWith('WEBVTT')) onSubtitleText(decoder.decode(buf));
  }

  if (typeof Response === 'function') {
    const origText = Response.prototype.text;
    const origBuffer = Response.prototype.arrayBuffer;
    Response.prototype.text = function () {
      return origText.apply(this, arguments).then((t) => { try { onSubtitleText(t); } catch (e) { /* nada */ } return t; });
    };
    Response.prototype.arrayBuffer = function () {
      return origBuffer.apply(this, arguments).then((b) => { try { onSubtitleBuffer(b); } catch (e) { /* nada */ } return b; });
    };
  }

  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function () {
    this.addEventListener('load', () => {
      try {
        const rt = this.responseType;
        if (rt === '' || rt === 'text') onSubtitleText(this.responseText);
        else if (rt === 'arraybuffer') onSubtitleBuffer(this.response);
      } catch (e) { /* nunca romper Netflix */ }
    });
    return origSend.apply(this, arguments);
  };

  // ---------------------------------------------------------------------------
  // Vigilancia del reproductor
  // ---------------------------------------------------------------------------
  // Se avisa: al cambiar de episodio, al reproducir o pausar, al cambiar la velocidad,
  // al saltar (el tiempo no cuadra con lo esperado), y cada 3 s reproduciendo (15 s en pausa).
  let ultimo = null; // {ep, t, playing, rate, at}
  function vigilar() {
    const ep = episodioActual();
    const v = document.querySelector('video');
    if (!ep || !v || !Number.isFinite(v.currentTime)) return;
    const ahora = performance.now();
    const t = v.currentTime;
    const playing = !v.paused && !v.ended && v.readyState >= 2;
    const rate = v.playbackRate || 1;
    let avisar = !ultimo || ultimo.ep !== ep || ultimo.playing !== playing || ultimo.rate !== rate;
    if (!avisar) {
      const esperado = ultimo.t + (ultimo.playing ? ((ahora - ultimo.at) / 1000) * ultimo.rate : 0);
      const salto = Math.abs(t - esperado) > 0.6;
      const recordatorio = ahora - ultimo.at > (playing ? 3000 : 15000);
      avisar = salto || recordatorio;
    }
    if (avisar) {
      ultimo = { ep, t, playing, rate, at: ahora };
      enviar({ tipo: 'tiempo', episodio: ep, t: Math.round(t * 1000) / 1000, playing, rate, titulo: leerTitulo() });
    }
  }
  setInterval(vigilar, 250);

  // ---------------------------------------------------------------------------
  // Órdenes del móvil: pausar / reanudar
  // ---------------------------------------------------------------------------
  function reproductorNetflix() {
    try {
      const vp = window.netflix?.appContext?.state?.playerApp?.getAPI?.()?.videoPlayer;
      const ids = vp?.getAllPlayerSessionIds?.() || [];
      const id = ids.find((x) => String(x).startsWith('watch')) || ids[0];
      return id ? vp.getVideoPlayerBySessionId(id) : null;
    } catch (e) {
      return null;
    }
  }

  window.addEventListener('message', (ev) => {
    if (ev.source !== window || ev.origin !== location.origin) return;
    const d = ev.data;
    if (!d || d.__appFrancesOrden !== 1 || (d.accion !== 'pausa' && d.accion !== 'play')) return;
    if (d.ep && d.ep !== episodioActual()) return; // la orden era para otro episodio
    // Primero el reproductor de Netflix (es lo que usan sus propios botones);
    // si no está disponible, directamente el vídeo.
    const p = reproductorNetflix();
    try {
      if (p && typeof p.pause === 'function' && typeof p.play === 'function') {
        d.accion === 'pausa' ? p.pause() : p.play();
      } else {
        const v = document.querySelector('video');
        if (v) d.accion === 'pausa' ? v.pause() : v.play();
      }
    } catch (e) {
      const v = document.querySelector('video');
      if (v) d.accion === 'pausa' ? v.pause() : v.play().catch(() => {});
    }
    ultimo = null; // avisar enseguida del nuevo estado
  });
})();
