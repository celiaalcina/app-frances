// Web del móvil: subtítulos en directo de lo que se ve en Netflix en el ordenador,
// y ficha de cada palabra (traducción, forma base, tiempo verbal, expresión).
import { sb } from './cliente.js';
import { abrirTarjetas, botonAnadir, cargarTarjetas, tarjetaDeExpresion, tarjetaDePalabra } from './tarjetas.js';
const LATENCIA = 0.15;        // s que tarda de media un aviso del ordenador en llegar
const FRASES_VISIBLES = 30;   // frases anteriores que se pueden volver a tocar
const FRASES_FUTURAS = 8;     // frases siguientes que se ven por debajo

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
let canalListo = false;
let ordenPendiente = null; // {accion, enviada} mientras se espera que el ordenador obedezca

// ---------------------------------------------------------------------------
// Sesión
// ---------------------------------------------------------------------------
function mostrar(pantalla) {
  $('pantalla-login').classList.toggle('oculto', pantalla !== 'login');
  $('pantalla-directo').classList.toggle('oculto', pantalla !== 'directo');
  $('pantalla-tarjetas').classList.toggle('oculto', pantalla !== 'tarjetas');
  if (pantalla === 'directo') dibujado = ''; // redibujar al volver
}

$('btn-tarjetas').addEventListener('click', () => {
  cerrarFicha();
  mostrar('tarjetas');
  abrirTarjetas(() => mostrar('directo'));
});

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
      cargarTarjetas(); // para saber qué palabras ya están guardadas
    }
  } else {
    if (canal) { sb.removeChannel(canal); canal = null; canalListo = false; }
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
      canalListo = estado === 'SUBSCRIBED';
      if (estado === 'CHANNEL_ERROR' || estado === 'TIMED_OUT') pintarEstado(`Sin conexión en directo (${estado}). Reintentando…`, 'aviso');
    });
}

function recibirTiempo(p) {
  if (!p || !p.ep) return;
  reloj = { ep: String(p.ep), t: Number(p.t) || 0, playing: !!p.playing, rate: Number(p.rate) || 1, recibido: performance.now() };
  if (ordenPendiente && reloj.playing === (ordenPendiente.accion === 'play')) ordenPendiente = null; // obedecida
  if (!episodio || episodio.id !== reloj.ep) cargarEpisodio(reloj.ep);
}

function tiempoBase() {
  if (!reloj) return null;
  const avance = reloj.playing ? ((performance.now() - reloj.recibido) / 1000) * reloj.rate + LATENCIA : 0;
  return reloj.t + avance;
}

function tiempoActual() {
  const t = tiempoBase();
  return t === null ? null : t + ajuste;
}

// ---------------------------------------------------------------------------
// Episodio: subtítulos al momento; análisis cuando GitHub termine
// ---------------------------------------------------------------------------
async function cargarEpisodio(id) {
  episodio = { id, frases: [], analizado: false, cargando: true };
  seleccion = null;
  volverAlDirecto();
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
  if (ordenPendiente && performance.now() - ordenPendiente.enviada > 4000) {
    return pintarEstado('El ordenador no ha respondido al mando. ¿Sigue abierta la pestaña de Netflix?', 'aviso');
  }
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
      else if (seleccion.vg !== undefined && d.vg === seleccion.vg) s.classList.add('elegida'); // verbo compuesto
      else if (seleccion.e !== undefined && d.e === seleccion.e) s.classList.add('elegida-expr');
    }
    div.append(s);
    if (d.ws) div.append(document.createTextNode(d.ws));
  });
  return div;
}

function dibujar() {
  pintarCabecera();
  pintarMando();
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
  const hasta = Math.min(fr.length - 1, i + FRASES_FUTURAS);
  let ancla = null;
  for (let k = desde; k <= hasta; k++) {
    const div = dibujarFrase(fr[k], k);
    if (k === i) {
      div.classList.add(enPantalla ? 'actual' : 'pasada-reciente');
      ancla = div;
    } else if (k > i) {
      div.classList.add('futura');
      if (!ancla && k === 0) ancla = div; // antes de la primera frase
    } else if (k >= i - 2) div.classList.add('pasada-reciente');
    cont.append(div);
    if (pausa && k === i) {
      const p = document.createElement('div');
      p.className = 'pausa';
      p.textContent = '⏸ En pausa';
      cont.append(p);
    }
  }
  anclaActual = ancla;
  if (seguirDirecto && !seleccion) centrar(ancla);
}

// Coloca una frase en el centro de la parte visible (por encima de la ficha si está abierta)
let anclaActual = null;
let objetivoScroll = 0;
function centrar(el, alturaVisible) {
  if (!el) return;
  const cont = $('frases');
  const visible = alturaVisible || cont.clientHeight;
  objetivoScroll = Math.max(0, el.offsetTop - visible / 2 + el.offsetHeight / 2);
  cont.scrollTop = objetivoScroll;
}

// Si la usuaria desplaza las frases con el dedo, se deja de seguir el directo
// hasta que pulse «Volver al directo».
// Solo cuenta como desplazamiento manual arrastrar el dedo (o la rueda), no tocar una palabra.
// Tras unos segundos sin tocar la pantalla, la app vuelve sola al directo.
const VOLVER_SOLO_MS = 6000;
let ultimoArrastre = -Infinity;
['touchmove', 'wheel'].forEach((ev) =>
  $('frases').addEventListener(ev, () => { ultimoArrastre = performance.now(); }, { passive: true }));
$('frases').addEventListener('scroll', () => {
  if (performance.now() - ultimoArrastre > 1500 || seleccion) return; // desplazamiento hecho por la app
  const lejos = Math.abs($('frases').scrollTop - objetivoScroll) > 80;
  seguirDirecto = !lejos;
  $('btn-directo').classList.toggle('oculto', !lejos);
});

function volverAlDirecto() {
  seguirDirecto = true;
  $('btn-directo').classList.add('oculto');
  dibujado = '';
  centrar(anclaActual);
}
$('btn-directo').addEventListener('click', volverAlDirecto);
setInterval(() => {
  if (!seguirDirecto && !seleccion && performance.now() - ultimoArrastre > VOLVER_SOLO_MS) volverAlDirecto();
}, 1000);

// ---------------------------------------------------------------------------
// Mando: pausar / reanudar la serie en el ordenador
// ---------------------------------------------------------------------------
function pintarMando() {
  const b = $('btn-mando');
  const reciente = reloj && performance.now() - reloj.recibido < (reloj.playing ? 12000 : 40000);
  b.disabled = !(canalListo && reciente);
  b.textContent = reloj && reloj.playing ? '⏸' : '▶';
  b.setAttribute('aria-label', reloj && reloj.playing ? 'Pausar la serie' : 'Reanudar la serie');
}

$('btn-mando').addEventListener('click', () => {
  if (!canal || !reloj) return;
  const accion = reloj.playing ? 'pausa' : 'play';
  canal.send({ type: 'broadcast', event: 'control', payload: { accion, ep: reloj.ep } });
  ordenPendiente = { accion, enviada: performance.now() };
  // Respuesta inmediata en pantalla; el ordenador lo confirma en menos de un segundo
  reloj = { ...reloj, t: tiempoBase(), playing: accion === 'play', recibido: performance.now() };
  dibujado = '';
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
  seleccion = { fi, ti, e: d.e, vg: d.vg };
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
  if (d.fc) dato(dl, 'Forma conjugada', d.per ? `${d.fc} (${d.per})` : d.fc);
  if (d.b && d.b.toLowerCase() !== d.t.toLowerCase()) dato(dl, 'Forma base', d.b);
  dato(dl, 'Tipo', NOMBRES_TIPO[d.p] || d.p);
  dato(dl, 'Tiempo verbal', d.tv);
  dato(dl, 'Género', d.g === 'f' ? 'femenino' : d.g === 'm' ? 'masculino' : null);
  $('ficha-frase').classList.toggle('oculto', !frase.trad);
  $('ficha-frase-tr').textContent = frase.trad || '';
  const acciones = $('ficha-acciones');
  acciones.replaceChildren();
  if (d.p !== 'x') {
    acciones.append(expr
      ? botonAnadir(tarjetaDePalabra(d, frase, episodio.id), '＋ Añadir la palabra', '✓ Palabra guardada')
      : botonAnadir(tarjetaDePalabra(d, frase, episodio.id)));
  }
  if (expr) acciones.append(botonAnadir(tarjetaDeExpresion(expr, frase, episodio.id), '＋ Añadir la expresión', '✓ Expresión guardada'));
  $('velo').classList.remove('oculto');
  $('ficha').classList.remove('oculto');
  $('ajustes').classList.add('oculto');
  // Que la frase tocada quede a la vista, encima de la ficha
  requestAnimationFrame(() => {
    dibujar();
    const elegida = $('frases').querySelector('.palabra.elegida');
    if (elegida) centrar(elegida.closest('.frase'), $('frases').clientHeight - $('ficha').offsetHeight);
  });
}

function cerrarFicha() {
  seleccion = null;
  dibujado = '';
  $('velo').classList.add('oculto');
  $('ficha').classList.add('oculto');
  $('ajustes').classList.add('oculto');
}
$('velo').addEventListener('click', cerrarFicha);
document.querySelectorAll('.cerrar-ficha').forEach((b) => b.addEventListener('click', cerrarFicha));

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
