// Prueba técnica de la fase 0.
// Comprueba, dentro de la página de Netflix, que se pueden:
//   1. capturar la lista de pistas de subtítulos del episodio,
//   2. descargar y leer los subtítulos en francés con sus tiempos,
//   3. leer el segundo exacto de reproducción.
// No envía nada fuera del ordenador: solo muestra un panel y permite copiar un informe.

(() => {
  'use strict';
  if (window.__appFrancesPrueba) return;
  window.__appFrancesPrueba = true;

  // ---------------------------------------------------------------------------
  // Estado
  // ---------------------------------------------------------------------------
  const state = {
    manifestsSeen: 0,
    tracks: null,          // lista "timedtexttracks" del manifiesto
    trackVia: null,        // por dónde llegó (JSON.parse, fetch, xhr)
    movieId: null,         // id del episodio según el manifiesto
    chosen: null,          // pista francesa elegida
    chosenProfile: null,   // formato descargado
    format: null,          // TTML o WebVTT
    cues: null,            // [{start, end, text}]
    downloading: false,
    errors: [],
    log: [],
    timeSamples: [],       // muestras de tiempo para el informe
    cueSource: null,       // de dónde salen las frases: manifiesto o red
    net: [],               // últimas peticiones (diagnóstico)
    netByHost: {},         // número de peticiones por servidor
    netSubs: [],           // archivos de subtítulos vistos en la red
    workers: [],           // workers creados por Netflix
  };

  const origParse = JSON.parse;
  const origFetch = window.fetch;

  function log(msg) {
    const t = new Date().toTimeString().slice(0, 8);
    state.log.push(`${t} ${msg}`);
    if (state.log.length > 60) state.log.shift();
    scheduleRender();
  }

  function fail(msg, err) {
    const detail = err && err.message ? `${msg}: ${err.message}` : msg;
    state.errors.push(detail);
    if (state.errors.length > 20) state.errors.shift();
    log(`ERROR ${detail}`);
  }

  // ---------------------------------------------------------------------------
  // 1. Captura del manifiesto (lista de pistas de subtítulos)
  // ---------------------------------------------------------------------------
  // Busca el objeto que contiene "timedtexttracks" sin recorrer objetos enormes.
  function findTracksHolder(obj, depth) {
    if (!obj || typeof obj !== 'object' || depth > 6) return null;
    if (Array.isArray(obj.timedtexttracks)) return obj;
    if (Array.isArray(obj)) return null;
    for (const key of Object.keys(obj)) {
      const value = obj[key];
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        const found = findTracksHolder(value, depth + 1);
        if (found) return found;
      }
    }
    return null;
  }

  function onManifestText(text, via) {
    if (typeof text !== 'string' || !text.includes('timedtexttracks')) return;
    try {
      const holder = findTracksHolder(origParse(text), 0);
      if (holder) onManifest(holder, via);
    } catch (e) {
      fail(`No se pudo leer un manifiesto (${via})`, e);
    }
  }

  function onManifest(holder, via) {
    const id = holder.movieId ?? holder.viewableId ?? null;
    // El mismo manifiesto puede llegar por dos caminos: se ignora el repetido.
    if (state.tracks && id !== null && id === state.movieId) return;
    state.manifestsSeen += 1;
    state.tracks = holder.timedtexttracks;
    state.trackVia = via;
    state.movieId = id;
    state.chosen = null;
    state.chosenProfile = null;
    state.format = null;
    state.cues = null;
    state.cueSource = null;
    log(`Manifiesto capturado vía ${via}: ${state.tracks.length} pistas, episodio ${id ?? '¿?'}`);
    downloadFrench();
  }

  // Gancho en JSON.parse: Netflix suele leer el manifiesto con él.
  JSON.parse = function (text, reviver) {
    const result = origParse.apply(this, arguments);
    try {
      if (typeof text === 'string' && text.includes('timedtexttracks')) {
        const holder = findTracksHolder(result, 0);
        if (holder) onManifest(holder, 'JSON.parse');
      }
    } catch (e) { /* nunca romper Netflix */ }
    return result;
  };

  // ---------------------------------------------------------------------------
  // Diagnóstico de red: qué pide Netflix (sin parámetros de la URL, que llevan claves)
  // ---------------------------------------------------------------------------
  function shortUrl(url) {
    try {
      const u = new URL(String(url), location.href);
      return { host: u.host, path: u.pathname.length > 70 ? u.pathname.slice(0, 70) + '…' : u.pathname };
    } catch (e) {
      return { host: '?', path: String(url).slice(0, 70) };
    }
  }

  function noteRequest(kind, url, type, size) {
    const { host, path } = shortUrl(url);
    state.netByHost[host] = (state.netByHost[host] || 0) + 1;
    // Los trozos de vídeo/audio (nflxvideo.net) son cientos: solo se cuentan.
    if (/nflxvideo\.net$/.test(host) && !/xml|text|vtt|json/i.test(type || '')) return;
    state.net.push({ via: kind, host, path, tipo: type || '', bytes: size ?? null });
    if (state.net.length > 60) state.net.shift();
  }

  // ¿Este texto es un archivo de subtítulos o un manifiesto?
  function looksLikeSubtitle(text) {
    const head = text.slice(0, 3000).replace(/^\uFEFF/, '').trimStart();
    return head.startsWith('WEBVTT') || (/<tt[\s>:]/.test(head) && /ttml/i.test(head));
  }

  function inspectText(text, via, url) {
    if (typeof text !== 'string' || text.length < 10) return;
    if (text.includes('timedtexttracks')) onManifestText(text, via);
    else if (looksLikeSubtitle(text)) onSubtitleFile(text, via, url);
  }

  const decoder = typeof TextDecoder === 'function' ? new TextDecoder('utf-8') : null;
  function inspectBuffer(buf, via, url) {
    if (!decoder) return;
    if (Object.prototype.toString.call(buf) !== '[object ArrayBuffer]' || buf.byteLength < 10 || buf.byteLength > 8e6) return;
    // Mira solo los primeros bytes: los trozos de vídeo son binarios y se descartan rápido.
    const head = decoder.decode(new Uint8Array(buf, 0, Math.min(200, buf.byteLength))).replace(/^\uFEFF/, '').trimStart();
    if (head.startsWith('<') || head.startsWith('WEBVTT') || head.startsWith('{')) {
      inspectText(decoder.decode(buf), via, url);
    }
  }

  // Subtítulos que descarga el propio reproductor al activar una pista.
  function onSubtitleFile(text, via, url) {
    let parsed;
    try { parsed = parseSubtitles(text); } catch (e) { fail(`Archivo de subtítulos ilegible (${via})`, e); return; }
    const langMatch = text.slice(0, 3000).match(/xml:lang\s*=\s*"([^"]*)"/);
    const lang = langMatch ? langMatch[1] : '';
    const { host } = shortUrl(url || '');
    const key = `${parsed.cues.length}|${parsed.cues[0] ? parsed.cues[0].text : ''}`;
    if (state.netSubs.some((s) => s.key === key)) return;
    state.netSubs.push({ key, via, host, idioma: lang || '¿?', formato: parsed.format, frases: parsed.cues.length });
    log(`Archivo de subtítulos detectado en la red (${via}): idioma ${lang || '¿?'}, ${parsed.cues.length} frases`);
    const isFrench = !lang || lang.toLowerCase().startsWith('fr');
    if (isFrench && parsed.cues.length && state.cueSource !== 'manifiesto') {
      state.cues = parsed.cues;
      state.format = parsed.format;
      state.cueSource = `red (${lang || 'idioma sin indicar'})`;
    }
    scheduleRender();
  }

  // Gancho en fetch: anota cada petición.
  window.fetch = function () {
    const promise = origFetch.apply(this, arguments);
    promise.then((response) => {
      try {
        noteRequest('fetch', response.url, response.headers && response.headers.get ? response.headers.get('content-type') : '', null);
        // Copia de seguridad: si la URL parece un manifiesto, se lee una copia de la respuesta.
        if (/manifest/i.test(response.url || '')) {
          const copy = response.clone();
          (origRespText ? origRespText.call(copy) : copy.text()).then((t) => onManifestText(t, 'fetch')).catch(() => {});
        }
      } catch (e) { /* nada */ }
    }).catch(() => {});
    return promise;
  };

  // Ganchos en la lectura de respuestas: capturan lo que Netflix lea, venga de donde venga.
  const hasResponse = typeof Response === 'function';
  const origRespText = hasResponse ? Response.prototype.text : null;
  const origRespJson = hasResponse ? Response.prototype.json : null;
  const origRespBuffer = hasResponse ? Response.prototype.arrayBuffer : null;
  if (hasResponse) {
  Response.prototype.text = function () {
    const url = this.url;
    return origRespText.apply(this, arguments).then((t) => {
      try { inspectText(t, 'Response.text', url); } catch (e) { /* nada */ }
      return t;
    });
  };
  Response.prototype.json = function () {
    return origRespJson.apply(this, arguments).then((obj) => {
      try {
        const holder = findTracksHolder(obj, 0);
        if (holder) onManifest(holder, 'Response.json');
      } catch (e) { /* nada */ }
      return obj;
    });
  };
  Response.prototype.arrayBuffer = function () {
    const url = this.url;
    return origRespBuffer.apply(this, arguments).then((buf) => {
      try { inspectBuffer(buf, 'Response.arrayBuffer', url); } catch (e) { /* nada */ }
      return buf;
    });
  };
  }

  // Gancho en XMLHttpRequest: cualquier respuesta, en cualquier formato.
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url) {
    this.__afUrl = String(url);
    return origOpen.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function () {
    this.addEventListener('load', () => {
      try {
        const type = this.getResponseHeader('content-type') || '';
        const rt = this.responseType;
        const size = rt === 'arraybuffer' && this.response ? this.response.byteLength : null;
        noteRequest(`xhr:${rt || 'text'}`, this.responseURL || this.__afUrl, type, size);
        if (rt === '' || rt === 'text') inspectText(this.responseText, 'xhr', this.responseURL);
        else if (rt === 'json') {
          const holder = findTracksHolder(this.response, 0);
          if (holder) onManifest(holder, 'xhr:json');
        } else if (rt === 'arraybuffer') inspectBuffer(this.response, 'xhr:arraybuffer', this.responseURL);
      } catch (e) { /* nunca romper Netflix */ }
    });
    return origSend.apply(this, arguments);
  };

  // Si Netflix hace las peticiones dentro de un "worker", aquí al menos lo sabremos.
  const OrigWorker = window.Worker;
  if (typeof OrigWorker === 'function') {
    window.Worker = class extends OrigWorker {
      constructor(...args) {
        super(...args);
        try { state.workers.push(shortUrl(args[0]).path); log('Netflix ha creado un worker'); } catch (e) { /* nada */ }
      }
    };
  }

  // ---------------------------------------------------------------------------
  // 2. Elegir y descargar la pista francesa
  // ---------------------------------------------------------------------------
  // Formatos de texto, por orden de preferencia. "nflx-cmisc" son imágenes: no sirven.
  const TEXT_PROFILES = ['webvtt-lssdh-ios8', 'imsc1.1', 'dfxp-ls-sdh', 'simplesdh'];

  function profilesOf(track) {
    return Object.keys(track.ttDownloadables || {});
  }

  function urlsOf(track, profile) {
    const d = (track.ttDownloadables || {})[profile];
    const out = [];
    if (!d) return out;
    if (Array.isArray(d.urls)) {
      for (const u of d.urls) if (u && typeof u.url === 'string') out.push(u.url);
    }
    if (d.downloadUrls && typeof d.downloadUrls === 'object') {
      for (const u of Object.values(d.downloadUrls)) if (typeof u === 'string') out.push(u);
    }
    return out;
  }

  function describeTrack(t) {
    return {
      idioma: t.language,
      nombre: t.languageDescription,
      tipo: t.trackType,
      vacia: !!t.isNoneTrack,
      forzada: !!t.isForcedNarrative,
      formatos: profilesOf(t),
    };
  }

  function pickFrench(tracks) {
    const fr = tracks.filter((t) =>
      typeof t.language === 'string' &&
      t.language.toLowerCase().startsWith('fr') &&
      !t.isNoneTrack && !t.isForcedNarrative);
    // Preferimos la pista normal (PRIMARY) antes que la de sordos (ASSISTIVE).
    fr.sort((a, b) => (a.trackType === 'PRIMARY' ? 0 : 1) - (b.trackType === 'PRIMARY' ? 0 : 1));
    for (const track of fr) {
      for (const profile of TEXT_PROFILES) {
        if (urlsOf(track, profile).length) return { track, profile };
      }
    }
    return fr.length ? { track: fr[0], profile: null } : null;
  }

  async function downloadFrench() {
    if (!state.tracks || state.downloading) return;
    const pick = pickFrench(state.tracks);
    if (!pick) { fail('El manifiesto no trae subtítulos en francés'); return; }
    state.chosen = pick.track;
    if (!pick.profile) {
      fail(`La pista francesa solo está en formatos no compatibles: ${profilesOf(pick.track).join(', ')}`);
      return;
    }
    state.chosenProfile = pick.profile;
    state.downloading = true;
    scheduleRender();
    try {
      let text = null;
      let lastError = null;
      for (const url of urlsOf(pick.track, pick.profile)) {
        try {
          const response = await origFetch(url, { credentials: 'omit' });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          text = await (origRespText ? origRespText.call(response) : response.text());
          break;
        } catch (e) { lastError = e; }
      }
      if (text === null) throw lastError || new Error('sin URL de descarga');
      const parsed = parseSubtitles(text);
      state.format = parsed.format;
      state.cues = parsed.cues;
      state.cueSource = 'manifiesto';
      log(`Subtítulos FR descargados (${pick.profile}, ${parsed.format}): ${parsed.cues.length} frases`);
    } catch (e) {
      fail('Fallo al descargar los subtítulos en francés', e);
    } finally {
      state.downloading = false;
      scheduleRender();
    }
  }

  // ---------------------------------------------------------------------------
  // Lectura de los archivos de subtítulos (TTML/DFXP/IMSC y WebVTT)
  // ---------------------------------------------------------------------------
  function parseSubtitles(text) {
    const head = text.replace(/^\uFEFF/, '').trimStart();
    if (head.startsWith('WEBVTT')) return { format: 'WebVTT', cues: parseVtt(head) };
    return { format: 'TTML', cues: parseTtml(text) };
  }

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
      const begin = p.getAttribute('begin') ?? p.parentElement?.getAttribute('begin');
      const end = p.getAttribute('end') ?? p.parentElement?.getAttribute('end');
      const start = parseClock(begin, tickRate);
      const stop = parseClock(end, tickRate);
      const body = cleanLines(ttmlText(p));
      if (Number.isFinite(start) && Number.isFinite(stop) && body) cues.push({ start, end: stop, text: body });
    }
    cues.sort((a, b) => a.start - b.start);
    return cues;
  }

  function parseVtt(text) {
    const cues = [];
    const blocks = text.replace(/\r/g, '').split(/\n{2,}/);
    for (const block of blocks) {
      const lines = block.split('\n');
      const i = lines.findIndex((l) => l.includes('-->'));
      if (i < 0) continue;
      const [a, b] = lines[i].split('-->');
      const start = parseClock(a.trim().split(/\s+/)[0], 1);
      const stop = parseClock(b.trim().split(/\s+/)[0], 1);
      const body = cleanLines(lines.slice(i + 1).join('\n').replace(/<[^>]+>/g, ''));
      if (Number.isFinite(start) && Number.isFinite(stop) && body) cues.push({ start, end: stop, text: body });
    }
    cues.sort((a, b) => a.start - b.start);
    return cues;
  }

  // ---------------------------------------------------------------------------
  // 3. Tiempo de reproducción (dos métodos, para compararlos)
  // ---------------------------------------------------------------------------
  function videoElementTime() {
    const v = document.querySelector('video');
    return v && Number.isFinite(v.currentTime) ? v.currentTime : null;
  }

  function netflixApiTime() {
    try {
      const vp = window.netflix?.appContext?.state?.playerApp?.getAPI?.()?.videoPlayer;
      const ids = vp?.getAllPlayerSessionIds?.() || [];
      const id = ids.find((x) => String(x).startsWith('watch')) || ids[0];
      const player = id ? vp.getVideoPlayerBySessionId(id) : null;
      const ms = player?.getCurrentTime?.();
      return typeof ms === 'number' && Number.isFinite(ms) ? ms / 1000 : null;
    } catch (e) {
      return null;
    }
  }

  function cueAt(t) {
    if (!state.cues || t === null) return null;
    let lo = 0, hi = state.cues.length - 1, found = null;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (state.cues[mid].start <= t) { found = mid; lo = mid + 1; } else hi = mid - 1;
    }
    if (found === null) return null;
    // Puede haber frases solapadas: se miran las anteriores cercanas.
    for (let k = found; k >= 0 && k > found - 5; k--) {
      const c = state.cues[k];
      if (c.start <= t && t < c.end) return c;
    }
    return null;
  }

  function urlEpisodeId() {
    const m = location.pathname.match(/\/watch\/(\d+)/);
    return m ? m[1] : null;
  }

  // ---------------------------------------------------------------------------
  // Panel en pantalla
  // ---------------------------------------------------------------------------
  let panel = null;
  const ui = {};
  let renderPending = false;

  function el(tag, style, text) {
    const e = document.createElement(tag);
    if (style) Object.assign(e.style, style);
    if (text !== undefined) e.textContent = text;
    return e;
  }

  function button(label, onClick) {
    const b = el('button', {
      font: '12px system-ui, sans-serif', padding: '4px 8px', marginRight: '6px',
      border: '1px solid #888', borderRadius: '6px', background: '#2a2a2a', color: '#fff', cursor: 'pointer',
    }, label);
    b.addEventListener('click', (ev) => { ev.stopPropagation(); onClick(); });
    return b;
  }

  function buildPanel() {
    if (panel || !document.body) return;
    panel = el('div', {
      position: 'fixed', top: '12px', right: '12px', zIndex: '2147483647', width: '360px',
      maxHeight: '80vh', overflow: 'auto', background: 'rgba(15,15,15,0.92)', color: '#eee',
      font: '12px/1.45 system-ui, sans-serif', padding: '10px 12px', borderRadius: '10px',
      boxShadow: '0 4px 16px rgba(0,0,0,0.5)', pointerEvents: 'auto',
    });
    panel.addEventListener('click', (ev) => ev.stopPropagation());
    panel.addEventListener('keydown', (ev) => ev.stopPropagation());

    panel.appendChild(el('div', { fontWeight: '700', fontSize: '13px', marginBottom: '6px' }, 'Prueba app francés'));
    ui.body = el('div');
    panel.appendChild(ui.body);
    ui.status = el('div', { whiteSpace: 'pre-wrap' });
    ui.time = el('div', { whiteSpace: 'pre-wrap', marginTop: '6px' });
    ui.cue = el('div', {
      whiteSpace: 'pre-wrap', marginTop: '6px', padding: '6px 8px', background: '#222',
      borderRadius: '6px', fontSize: '14px', minHeight: '22px',
    });
    ui.body.append(ui.status, ui.time, ui.cue);

    const row = el('div', { marginTop: '8px' });
    row.append(
      button('Reintentar descarga FR', () => { state.cues = null; downloadFrench(); }),
      button('Copiar informe', copyReport),
      button('Ocultar', () => { ui.body.style.display = ui.body.style.display === 'none' ? '' : 'none'; }),
    );
    panel.appendChild(row);
    ui.copied = el('div', { marginTop: '4px', color: '#8f8' });
    panel.appendChild(ui.copied);
    placePanel();
    render();
  }

  // En pantalla completa solo se ve lo que está dentro del elemento a pantalla completa.
  function placePanel() {
    if (!panel) return;
    const host = document.fullscreenElement || document.body;
    if (host && panel.parentNode !== host) host.appendChild(panel);
  }

  function scheduleRender() {
    if (renderPending) return;
    renderPending = true;
    setTimeout(() => { renderPending = false; render(); }, 50);
  }

  function render() {
    if (!panel) return;
    const fr = state.chosen;
    const lines = [];
    lines.push(`Episodio en la URL: ${urlEpisodeId() ?? '—'}`);
    lines.push(`Manifiestos capturados: ${state.manifestsSeen}${state.trackVia ? ` (vía ${state.trackVia})` : ''}`);
    lines.push(`Episodio del manifiesto: ${state.movieId ?? '—'}`);
    if (state.tracks) {
      const langs = [...new Set(state.tracks.filter((t) => !t.isNoneTrack).map((t) => t.language))];
      lines.push(`Idiomas de subtítulos: ${langs.join(', ') || '—'}`);
    }
    lines.push(`Pista francesa: ${fr ? `${fr.languageDescription || fr.language} (${fr.trackType || '?'})` : '—'}`);
    lines.push(`Formato descargado: ${state.chosenProfile ?? '—'}${state.format ? ` → ${state.format}` : ''}`);
    lines.push(`Frases leídas: ${state.downloading ? 'descargando…' : (state.cues ? state.cues.length : '—')}${state.cueSource ? ` (origen: ${state.cueSource})` : ''}`);
    lines.push(`Archivos de subtítulos vistos en la red: ${state.netSubs.length}${state.netSubs.length ? ` (${state.netSubs.map((x) => x.idioma).join(', ')})` : ''}`);
    lines.push(`Peticiones observadas: ${Object.values(state.netByHost).reduce((a, b) => a + b, 0)}`);
    if (state.errors.length) lines.push(`Último error: ${state.errors[state.errors.length - 1]}`);
    ui.status.textContent = lines.join('\n');
    updateLive();
  }

  function fmt(t) { return t === null ? '—' : `${t.toFixed(2)} s`; }

  function updateLive() {
    if (!panel) return;
    // Solo se muestra mientras se ve un episodio (/watch/...), para no tapar la web.
    const watching = urlEpisodeId() !== null;
    panel.style.display = watching ? '' : 'none';
    if (!watching) return;
    const tv = videoElementTime();
    const ta = netflixApiTime();
    const diff = tv !== null && ta !== null ? ` (diferencia ${Math.abs(tv - ta).toFixed(2)} s)` : '';
    ui.time.textContent = `Tiempo <video>: ${fmt(tv)}\nTiempo API Netflix: ${fmt(ta)}${diff}`;
    const t = ta ?? tv;
    const c = cueAt(t);
    ui.cue.textContent = c ? c.text : (state.cues ? '(sin frase en este momento)' : '(aún sin subtítulos)');
    if (t !== null && (state.timeSamples.length === 0 || Date.now() - state.timeSamples.at(-1).at > 5000)) {
      state.timeSamples.push({ at: Date.now(), video: tv, api: ta, frase: c ? c.text : null });
      if (state.timeSamples.length > 12) state.timeSamples.shift();
    }
  }

  // ---------------------------------------------------------------------------
  // Informe para pegar en el chat
  // ---------------------------------------------------------------------------
  function buildReport() {
    return JSON.stringify({
      version: '0.1.2',
      navegador: navigator.userAgent,
      episodioUrl: urlEpisodeId(),
      episodioManifiesto: state.movieId,
      manifiestos: state.manifestsSeen,
      via: state.trackVia,
      pistas: state.tracks ? state.tracks.map(describeTrack) : null,
      pistaElegida: state.chosen ? describeTrack(state.chosen) : null,
      formato: state.chosenProfile,
      tipoArchivo: state.format,
      origenFrases: state.cueSource,
      subtitulosRed: state.netSubs.map(({ key, ...rest }) => rest),
      workers: state.workers,
      peticionesPorServidor: state.netByHost,
      ultimasPeticiones: state.net,
      numFrases: state.cues ? state.cues.length : null,
      primerasFrases: state.cues ? state.cues.slice(0, 5) : null,
      muestrasTiempo: state.timeSamples.map((s) => ({ video: s.video, api: s.api, frase: s.frase })),
      errores: state.errors,
      registro: state.log,
    }, null, 2);
  }

  async function copyReport() {
    const text = buildReport();
    try {
      await navigator.clipboard.writeText(text);
      ui.copied.textContent = 'Informe copiado. Pégalo en el chat.';
    } catch (e) {
      const ta = el('textarea', { width: '100%', height: '120px', marginTop: '6px' });
      ta.value = text;
      panel.appendChild(ta);
      ta.select();
      ui.copied.textContent = 'No se pudo copiar solo: selecciona el texto de abajo y cópialo con Ctrl+C.';
    }
  }

  // ---------------------------------------------------------------------------
  // Arranque
  // ---------------------------------------------------------------------------
  document.addEventListener('fullscreenchange', placePanel);
  const start = () => { buildPanel(); setInterval(updateLive, 250); };
  if (document.body) start();
  else document.addEventListener('DOMContentLoaded', start, { once: true });
  log('Extensión de prueba cargada');
})();
