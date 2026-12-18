// Web del móvil: subtítulos en directo de lo que se ve en Netflix en el ordenador,
// y ficha de cada palabra (traducción, forma base, tiempo verbal, expresión).
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.1/+esm';

const SUPABASE_URL = 'https://rfwlzcxdzvhwhfygaakr.supabase.co';
const SUPABASE_KEY = 'sb_publishable_9asAn6qUKxJg0JiHrt9H-Q_WZJN2Cjz'; // clave pública
const LATENCIA = 0.15;        // s que tarda de media un aviso del ordenador en llegar
const FRASES_VISIBLES = 30;   // frases anteriores que se pueden volver a tocar

const sb = createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true },
});

const $ = (id) => document.getElementById(id);
const NOMBRES_TIPO = {
  noun: 'nombre', name: 'nombre propio', verb: 'verbo', adj: 'adjetivo', adv: 'adverbio',
  intj: 'interjección', pron: 'pronombre', det: 'determinante', prep: 'preposición',
  conj: 'conjunción', num: 'número', sigla: 'sigla', phrase: 'expresión', otra: 'parte de una expresión',
};

// ---------------------------------------------------------------------------
// Estado
// ---------------------------------------------------------------------------
let canal = null;
let reloj = null;       // último aviso del ordenador: {ep, t, playing, rate, recibido}
let episodio = null;    // {id, titulo, estado, error, frases, analizado, falta}
let seleccion = null;   // {fi, ti, e}
let seguirDirecto = true;
let dibujado = '';      // clave de lo último dibujado, para no redibujar sin cambios
let ajuste = parseFloat(localStorage.getItem('ajuste') || '0') || 0;

// ---------------------------------------------------------------------------
// Sesión
// ---------------------------------------------------------------------------
function mostrar(pantalla) {
  $('pantalla-login').classList.toggle('oculto', pantalla !== 'login');
  $('pantalla-directo').classList.toggle('oculto', pantalla !== 'directo');
}

$('form-login').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  $('error-login').textContent = 'Entrando…';
  const { error } = await sb.auth.signInWithPassword({ email: $('email').value.trim(), password: $('password').value });
  $('password').value = '';
  $('error-login').textContent = error ? `No se pudo entrar: ${error.message}` : '';
});

sb.auth.onAuthStateChange((evento, session) => {
  if (session) {
    sb.realtime.setAuth(session.access_token);
    $('ajustes-email').textContent = session.user.email;
    if (evento === 'SIGNED_IN' || evento === 'INITIAL_SESSION') {
      mostrar('directo');
      conectar(session.user.id);
    }
  } else {
    if (canal) { sb.removeChannel(canal); canal = null; }
    mostrar('login');
  }
});

// ---------------------------------------------------------------------------
// Canal en directo
// ---------------------------------------------------------------------------
function conectar(uid) {
  if (canal) return;
  canal = sb.channel(`tv:${uid}`, { config: { private: true } })
    .on('broadcast', { event: 'tiempo' }, ({ payload }) => recibirTiempo(payload))
    .subscribe((estado) => {
      if (estado === 'CHANNEL_ERROR' || estado === 'TIMED_OUT') pintarEstado(`Sin conexión en directo (${estado}). Reintentando…`, 'aviso');
    });
}

function recibirTiempo(p) {
  if (!p || !p.ep) return;
  reloj = { ep: String(p.ep), t: Number(p.t) || 0, playing: !!p.playing, rate: Number(p.rate) || 1, recibido: performance.now() };
  if (!episodio || episodio.id !== reloj.ep) cargarEpisodio(reloj.ep);
}

function tiempoActual() {
  if (!reloj) return null;
  const avance = reloj.playing ? ((performance.now() - reloj.recibido) / 1000) * reloj.rate + LATENCIA : 0;
  return reloj.t + avance + ajuste;
}

// ---------------------------------------------------------------------------
// Episodio: subtítulos al momento; análisis cuando GitHub termine
// ---------------------------------------------------------------------------
async function cargarEpisodio(id) {
  episodio = { id, frases: [], analizado: false, cargando: true };
  seleccion = null;
  cerrarFicha();
  const { data, error } = await sb.from('episodios').select('id,titulo,estado,error,subtitulos').eq('id', id).maybeSingle();
  if (episodio?.id !== id) return; // ya se cambió de episodio
  if (error || !data) {
    episodio = { id, frases: [], analizado: false, falta: true };
    setTimeout(() => { if (episodio?.id === id && episodio.falta) cargarEpisodio(id); }, 3000);
    return;
  }
  episodio = { id, titulo: data.titulo, estado: data.estado, error: data.error, frases: data.subtitulos || [], analizado: false };
  if (data.estado === 'listo') cargarAnalisis(id);
  else vigilarAnalisis(id);
}

async function vigilarAnalisis(id) {
  await new Promise((r) => setTimeout(r, 4000));
  if (episodio?.id !== id || episodio.analizado) return;
  const { data } = await sb.from('episodios').select('titulo,estado,error').eq('id', id).maybeSingle();
  if (episodio?.id !== id || !data) return;
  Object.assign(episodio, { titulo: data.titulo || episodio.titulo, estado: data.estado, error: data.error });
  if (data.estado === 'listo') cargarAnalisis(id);
  else vigilarAnalisis(id); // también tras un error: la extensión puede volver a pedir el análisis
}

async function cargarAnalisis(id) {
  const { data } = await sb.from('episodios').select('titulo,analisis').eq('id', id).maybeSingle();
  if (episodio?.id !== id || !data?.analisis?.frases) return;
  episodio.frases = data.analisis.frases;
  episodio.titulo = data.titulo || episodio.titulo;
  episodio.estado = 'listo';
  episodio.analizado = true;
  dibujado = '';
}

// ---------------------------------------------------------------------------
// Dibujo
// ---------------------------------------------------------------------------
function indiceFrase(t) {
  const fr = episodio?.frases || [];
  let lo = 0, hi = fr.length - 1, res = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (fr[mid].start <= t) { res = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return res;
}

function pintarEstado(texto, clase = '') {
  $('estado').textContent = texto;
  $('estado').className = `estado ${clase}`;
}

function pintarCabecera() {
  $('titulo').textContent = episodio?.titulo || (reloj ? `Episodio ${reloj.ep}` : 'Esperando a Netflix…');
  if (!reloj) return pintarEstado('Abre un episodio en Netflix en el ordenador');
  const silencio = performance.now() - reloj.recibido;
  if (silencio > (reloj.playing ? 12000 : 40000)) return pintarEstado('Sin señal del ordenador', 'aviso');
  if (!episodio || episodio.cargando) return pintarEstado('Cargando episodio…');
  if (episodio.falta) return pintarEstado('Esperando los subtítulos: activa el francés en Netflix', 'aviso');
  if (episodio.estado === 'error') return pintarEstado(`No se pudo analizar: ${episodio.error || 'error'}`, 'aviso');
  if (!episodio.analizado) return pintarEstado('Analizando el episodio (~40 s). Las palabras se podrán tocar enseguida.');
  pintarEstado(reloj.playing ? 'Listo · toca una palabra' : 'En pausa · toca una palabra', 'listo');
}

function dibujarFrase(frase, fi) {
  const div = document.createElement('div');
  div.className = 'frase';
  if (!frase.tok) {
    div.textContent = frase.text;
    return div;
  }
  frase.tok.forEach((d, ti) => {
    if (d.p === 'sp' || d.p === 'punct') {
      div.append(document.createTextNode(d.t + (d.ws || '')));
      return;
    }
    const s = document.createElement('span');
    s.className = 'palabra';
    s.textContent = d.t;
    s.dataset.fi = fi;
    s.dataset.ti = ti;
    if (d.e !== undefined) s.classList.add('en-expresion');
    if (seleccion && seleccion.fi === fi) {
      if (seleccion.ti === ti) s.classList.add('elegida');
      else if (seleccion.e !== undefined && d.e === seleccion.e) s.classList.add('elegida-expr');
    }
    div.append(s);
    if (d.ws) div.append(document.createTextNode(d.ws));
  });
  return div;
}

function dibujar() {
  pintarCabecera();
  const t = tiempoActual();
  const fr = episodio?.frases || [];
  const i = t === null ? -1 : indiceFrase(t);
  const enPantalla = i >= 0 && t < fr[i].end + 0.4;
  const pausa = reloj && !reloj.playing;
  const clave = `${episodio?.id}|${episodio?.analizado}|${i}|${enPantalla}|${pausa}|${JSON.stringify(seleccion)}`;
  if (clave === dibujado) return;
  dibujado = clave;

  const cont = $('frases');
  cont.replaceChildren();
  const desde = Math.max(0, i - FRASES_VISIBLES);
  for (let k = desde; k <= i; k++) {
    const div = dibujarFrase(fr[k], k);
    if (k === i) div.classList.add(enPantalla ? 'actual' : 'pasada-reciente');
    else if (k >= i - 2) div.classList.add('pasada-reciente');
    cont.append(div);
  }
  if (pausa) {
    const p = document.createElement('div');
    p.className = 'pausa';
    p.textContent = '⏸ En pausa';
    cont.append(p);
  }
  if (seguirDirecto && !seleccion) bajarAlFinal();
}

let scrollPropio = false;
function bajarAlFinal() {
  scrollPropio = true;
  const cont = $('frases');
  cont.scrollTop = cont.scrollHeight;
  requestAnimationFrame(() => { scrollPropio = false; });
}

$('frases').addEventListener('scroll', () => {
  if (scrollPropio) return;
  const cont = $('frases');
  const alFinal = cont.scrollHeight - cont.scrollTop - cont.clientHeight < 60;
  seguirDirecto = alFinal;
  $('btn-directo').classList.toggle('oculto', alFinal);
});

$('btn-directo').addEventListener('click', () => {
  seguirDirecto = true;
  $('btn-directo').classList.add('oculto');
  bajarAlFinal();
});

// ---------------------------------------------------------------------------
// Ficha de palabra
// ---------------------------------------------------------------------------
$('frases').addEventListener('click', (ev) => {
  const s = ev.target.closest('.palabra');
  if (!s) return;
  abrirFicha(Number(s.dataset.fi), Number(s.dataset.ti));
});

function dato(dl, nombre, valor) {
  if (!valor) return;
  const dt = document.createElement('dt');
  dt.textContent = nombre;
  const dd = document.createElement('dd');
  dd.textContent = valor;
  dl.append(dt, dd);
}

function abrirFicha(fi, ti) {
  const frase = episodio?.frases?.[fi];
  const d = frase?.tok?.[ti];
  if (!d) return;
  seleccion = { fi, ti, e: d.e };
  dibujado = '';

  const expr = d.e !== undefined ? frase.expr?.[d.e] : null;
  $('ficha-expresion').classList.toggle('oculto', !expr);
  if (expr) {
    $('expr-texto').textContent = expr.txt;
    $('expr-tr').textContent = expr.tr || 'Sin traducción en el diccionario';
  }
  $('ficha-etiqueta-palabra').textContent = expr ? 'Palabra suelta' : 'Palabra';
  $('ficha-palabra').textContent = d.t;
  $('ficha-tr').textContent = d.tr ? d.tr + (d.o === 'definición' ? ' (definición)' : '') : 'Sin traducción en el diccionario';
  const dl = $('ficha-datos');
  dl.replaceChildren();
  if (d.b && d.b.toLowerCase() !== d.t.toLowerCase()) dato(dl, 'Forma base', d.b);
  dato(dl, 'Tipo', NOMBRES_TIPO[d.p] || d.p);
  dato(dl, 'Tiempo verbal', d.tv);
  $('velo').classList.remove('oculto');
  $('ficha').classList.remove('oculto');
  $('ajustes').classList.add('oculto');
  // Que la frase tocada quede a la vista, encima de la ficha
  requestAnimationFrame(() => {
    const cont = $('frases');
    cont.style.paddingBottom = `${$('ficha').offsetHeight + 16}px`;
    dibujar();
    const elegida = cont.querySelector('.palabra.elegida');
    if (elegida) {
      scrollPropio = true;
      elegida.closest('.frase').scrollIntoView({ block: 'end' });
      requestAnimationFrame(() => { scrollPropio = false; });
    }
  });
}

function cerrarFicha() {
  seleccion = null;
  dibujado = '';
  $('frases').style.paddingBottom = '';
  $('velo').classList.add('oculto');
  $('ficha').classList.add('oculto');
  $('ajustes').classList.add('oculto');
}
$('velo').addEventListener('click', cerrarFicha);

// ---------------------------------------------------------------------------
// Ajustes
// ---------------------------------------------------------------------------
function pintarAjuste() {
  $('ajuste-valor').textContent = `${ajuste > 0 ? '+' : ''}${ajuste.toFixed(1).replace('.', ',')} s`;
}
$('btn-ajustes').addEventListener('click', () => {
  pintarAjuste();
  $('velo').classList.remove('oculto');
  $('ajustes').classList.remove('oculto');
});
function cambiarAjuste(delta) {
  ajuste = Math.round((ajuste + delta) * 10) / 10;
  localStorage.setItem('ajuste', String(ajuste));
  pintarAjuste();
}
$('ajuste-menos').addEventListener('click', () => cambiarAjuste(-0.2));
$('ajuste-mas').addEventListener('click', () => cambiarAjuste(0.2));
$('btn-salir').addEventListener('click', async () => {
  cerrarFicha();
  await sb.auth.signOut();
});

// ---------------------------------------------------------------------------
// Pantalla siempre encendida mientras la app está abierta (si el móvil lo permite)
// ---------------------------------------------------------------------------
let bloqueo = null;
async function mantenerEncendida() {
  try {
    if ('wakeLock' in navigator && document.visibilityState === 'visible' && !bloqueo) {
      bloqueo = await navigator.wakeLock.request('screen');
      bloqueo.addEventListener('release', () => { bloqueo = null; });
    }
  } catch (e) { /* el sistema puede negarlo (batería baja); no es grave */ }
}
document.addEventListener('visibilitychange', mantenerEncendida);
document.addEventListener('click', mantenerEncendida);

setInterval(dibujar, 100);
