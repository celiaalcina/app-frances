// Flashcards: guardar palabras y expresiones desde la ficha, verlas por categorías
// y repasarlas con repetición espaciada (FSRS, el algoritmo que usa Anki).
import { sb } from './cliente.js';
import { fsrs, createEmptyCard, Rating, generatorParameters } from './vendor/fsrs.js'; // ts-fsrs 6.0.1

const motor = fsrs(generatorParameters({ enable_fuzz: true }));
const CATEGORIA = {
  verb: 'Verbos', noun: 'Nombres', adj: 'Adjetivos', adv: 'Adverbios', phrase: 'Expresiones',
  intj: 'Interjecciones',
};
const ORDEN_CATEGORIAS = ['Verbos', 'Nombres', 'Adjetivos', 'Adverbios', 'Expresiones', 'Interjecciones', 'Otras'];
const SINGULAR = {
  Verbos: 'verbo', Nombres: 'nombre', Adjetivos: 'adjetivo', Adverbios: 'adverbio',
  Expresiones: 'expresión', Interjecciones: 'interjección', Otras: 'palabra',
};

let tarjetas = [];        // todas las tarjetas de la usuaria
let cargadas = false;
let alVolver = () => {};  // vuelve a la pantalla del directo
let sentido = localStorage.getItem('sentido') || 'fr-es';

// ---------------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------------
function el(tag, attrs = {}, ...hijos) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) e.setAttribute(k, v === true ? '' : v);
  }
  for (const h of hijos.flat()) if (h !== null && h !== undefined && h !== false) e.append(h);
  return e;
}

const contenido = () => document.getElementById('tarjetas-contenido');
const clave = (frente, persona) => `${frente.toLowerCase()}|${persona || ''}`;
const frenteTexto = (t) => (t.persona ? `${t.frente} (${t.persona})` : t.frente);

function cartaSrs(t) {
  if (!t.srs) return createEmptyCard(new Date(t.creado || Date.now()));
  return { ...t.srs, due: new Date(t.srs.due), last_review: t.srs.last_review ? new Date(t.srs.last_review) : undefined };
}

function plazo(fecha) {
  const min = Math.max(1, Math.round((fecha - Date.now()) / 60000));
  if (min < 60) return `${min} min`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} h`;
  const d = Math.round(h / 24);
  if (d < 31) return `${d} d`;
  const m = Math.round(d / 30);
  return m < 12 ? `${m} mes${m > 1 ? 'es' : ''}` : `${Math.round(m / 12)} año${m >= 24 ? 's' : ''}`;
}

const pendientes = () => tarjetas.filter((t) => new Date(t.vence) <= new Date())
  .sort((a, b) => new Date(a.vence) - new Date(b.vence));

// ---------------------------------------------------------------------------
// Datos
// ---------------------------------------------------------------------------
export async function cargarTarjetas() {
  const { data, error } = await sb.from('flashcards').select('*').order('creado', { ascending: true });
  if (!error) {
    tarjetas = data || [];
    cargadas = true;
  }
  return !error;
}

export function tarjetaDePalabra(d, frase, episodio) {
  const categoria = CATEGORIA[d.p] || 'Otras';
  const esVerbo = d.p === 'verb';
  const frente = esVerbo ? (d.fc || d.t) : (d.p === 'intj' ? d.t : (d.b || d.t));
  return {
    tipo: 'vocabulario', categoria,
    frente, persona: esVerbo ? (d.per || null) : null,
    base: d.b || null, traduccion: d.tr || null,
    detalle: { palabra: d.t, tiempo: d.tv || null, genero: d.g || null, tipo: d.p, ejemplo_tr: frase?.trad || null },
    ejemplo: frase?.text || null, episodio: episodio || null, segundo: frase?.start ?? null,
  };
}

export function tarjetaDeExpresion(expr, frase, episodio) {
  return {
    tipo: 'vocabulario', categoria: 'Expresiones',
    frente: expr.txt, persona: null, base: null, traduccion: expr.tr || null,
    detalle: { tipo: 'phrase', ejemplo_tr: frase?.trad || null },
    ejemplo: frase?.text || null, episodio: episodio || null, segundo: frase?.start ?? null,
  };
}

function yaGuardada(t) {
  return tarjetas.some((x) => x.tipo === t.tipo && x.clave === clave(t.frente, t.persona));
}

async function guardar(t) {
  const fila = { ...t, clave: clave(t.frente, t.persona) };
  const { data, error } = await sb.from('flashcards').insert(fila).select().single();
  if (error && error.code !== '23505') throw new Error(error.message); // 23505 = ya existía
  if (data) tarjetas.push(data);
  else if (!yaGuardada(t)) await cargarTarjetas();
}

// Botón «Añadir a flashcards» para la ficha de una palabra o expresión
export function botonAnadir(t, texto = '＋ Añadir a flashcards', textoGuardada = '✓ En tus tarjetas') {
  const b = el('button', { class: 'anadir' });
  const pintar = (estado) => {
    b.disabled = estado !== 'libre';
    b.textContent = { libre: texto, guardando: 'Guardando…', guardada: textoGuardada }[estado];
  };
  pintar(yaGuardada(t) ? 'guardada' : 'libre');
  b.addEventListener('click', async (ev) => {
    ev.stopPropagation();
    pintar('guardando');
    try {
      await guardar(t);
      pintar('guardada');
    } catch (e) {
      b.disabled = false;
      b.textContent = 'No se pudo guardar. Reintentar';
    }
  });
  return b;
}

// ---------------------------------------------------------------------------
// Pantallas
// ---------------------------------------------------------------------------
export async function abrirTarjetas(volver) {
  alVolver = volver;
  if (!cargadas) {
    contenido().replaceChildren(el('p', { class: 'suave centrado' }, 'Cargando tarjetas…'));
    const ok = await cargarTarjetas();
    if (!ok) {
      contenido().replaceChildren(cabecera('Tarjetas', alVolver, '← Directo'),
        el('p', { class: 'error centrado' }, 'No se pudieron cargar las tarjetas. Comprueba la conexión.'));
      return;
    }
  }
  vistaInicio();
}

function cabecera(titulo, volver, textoVolver) {
  return el('header', { class: 'barra' },
    el('button', { class: 'icono texto', onclick: volver }, textoVolver),
    el('div', { class: 'titulo-bloque' }, el('div', { class: 'titulo' }, titulo)));
}

function selectorSentido(alCambiar) {
  const opcion = (valor, texto) => el('button', {
    class: `segmento${sentido === valor ? ' activo' : ''}`,
    onclick: () => { sentido = valor; localStorage.setItem('sentido', valor); alCambiar(); },
  }, texto);
  return el('div', { class: 'segmentos' }, opcion('fr-es', 'Francés → Español'), opcion('es-fr', 'Español → Francés'));
}

function vistaInicio() {
  const porRepasar = pendientes();
  const proxima = tarjetas.map((t) => new Date(t.vence)).filter((f) => f > new Date()).sort((a, b) => a - b)[0];
  const cuenta = {};
  for (const t of tarjetas) cuenta[t.categoria] = (cuenta[t.categoria] || 0) + 1;

  const cuerpo = el('div', { class: 'tarjetas-cuerpo' });
  if (!tarjetas.length) {
    cuerpo.append(el('p', { class: 'suave centrado' },
      'Aún no tienes tarjetas. En el directo, toca una palabra y pulsa «Añadir a flashcards».'));
  } else {
    cuerpo.append(...[ // (los huecos vacíos se quitan: append(null) escribiría «null»)
      el('button', { class: 'repasar', disabled: !porRepasar.length, onclick: () => vistaRepaso(porRepasar, 'srs') },
        porRepasar.length ? `Repasar · ${porRepasar.length} pendiente${porRepasar.length > 1 ? 's' : ''}` : 'Nada que repasar ahora'),
      !porRepasar.length && proxima ? el('p', { class: 'suave centrado' }, `La próxima toca dentro de ${plazo(proxima)}.`) : null,
      selectorSentido(vistaInicio),
      el('h2', {}, 'Categorías'),
      el('div', { class: 'lista' }, ORDEN_CATEGORIAS.filter((c) => cuenta[c]).map((c) =>
        el('button', { class: 'fila-lista', onclick: () => vistaCategoria(c) },
          el('span', {}, c), el('span', { class: 'suave' }, `${cuenta[c]}  ›`)))),
    ].filter(Boolean));
  }
  contenido().replaceChildren(cabecera('Tarjetas', alVolver, '← Directo'), cuerpo);
}

function vistaCategoria(cat) {
  const lista = tarjetas.filter((t) => t.categoria === cat).sort((a, b) => a.frente.localeCompare(b.frente, 'fr'));
  if (!lista.length) return vistaInicio();
  const fila = (t) => el('div', { class: 'fila-tarjeta' },
    el('div', { class: 'fila-textos' },
      el('div', { class: 'fila-frente' }, frenteTexto(t)),
      el('div', { class: 'suave' }, t.traduccion || 'sin traducción')),
    el('button', { class: 'icono', 'aria-label': 'Corregir la traducción', onclick: () => corregir(t, cat) }, '✎'),
    el('button', { class: 'icono', 'aria-label': 'Borrar la tarjeta', onclick: () => borrar(t, cat) }, '🗑'));
  contenido().replaceChildren(
    cabecera(cat, vistaInicio, '← Tarjetas'),
    el('div', { class: 'tarjetas-cuerpo' },
      el('button', { class: 'repasar', onclick: () => vistaRepaso(mezclar([...lista]), 'libre', cat) }, `Repaso libre · ${lista.length}`),
      selectorSentido(() => vistaCategoria(cat)),
      el('div', { class: 'lista' }, lista.map(fila))));
}

async function corregir(t, cat) {
  const nueva = prompt(`Traducción de «${frenteTexto(t)}»`, t.traduccion || '');
  if (nueva === null || nueva.trim() === (t.traduccion || '')) return;
  const { error } = await sb.from('flashcards').update({ traduccion: nueva.trim() }).eq('id', t.id);
  if (error) return alert('No se pudo guardar la corrección.');
  t.traduccion = nueva.trim();
  vistaCategoria(cat);
}

async function borrar(t, cat) {
  if (!confirm(`¿Borrar la tarjeta «${frenteTexto(t)}»? No se puede deshacer.`)) return;
  const { error } = await sb.from('flashcards').delete().eq('id', t.id);
  if (error) return alert('No se pudo borrar.');
  tarjetas = tarjetas.filter((x) => x.id !== t.id);
  vistaCategoria(cat);
}

function mezclar(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// ---------------------------------------------------------------------------
// Repaso: con repetición espaciada ('srs') o libre por categoría ('libre')
// ---------------------------------------------------------------------------
function caras(t) {
  const fr = [el('div', { class: 'carta-grande' }, frenteTexto(t))];
  const es = [el('div', { class: 'carta-grande traduccion-carta' }, t.traduccion || 'sin traducción')];
  const datos = el('dl', { class: 'datos' });
  const dato = (n, v) => { if (v) datos.append(el('dt', {}, n), el('dd', {}, v)); };
  if (t.base && t.base.toLowerCase() !== t.frente.toLowerCase()) dato('Forma base', t.base);
  dato('Tiempo verbal', t.detalle?.tiempo);
  dato('Género', t.detalle?.genero === 'f' ? 'femenino' : t.detalle?.genero === 'm' ? 'masculino' : null);
  const ejemplo = t.ejemplo ? el('div', { class: 'ejemplo' },
    el('button', { class: 'enlace', onclick: (ev) => { ev.stopPropagation(); ev.target.replaceWith(el('p', { class: 'ejemplo-texto' }, t.ejemplo),
      t.detalle?.ejemplo_tr ? el('p', { class: 'ejemplo-texto traducido' }, t.detalle.ejemplo_tr) : ''); } }, 'Ver ejemplo')) : null;
  const etiqueta = el('div', { class: 'etiqueta' }, SINGULAR[t.categoria] || 'palabra');
  if (sentido === 'fr-es') return { anverso: [etiqueta, ...fr], reverso: [...es, datos, ejemplo] };
  return { anverso: [etiqueta, ...es], reverso: [...fr, datos, ejemplo] };
}

function vistaRepaso(cola, modo, cat) {
  let i = 0;
  let hechas = 0;
  const total = cola.length;
  const salir = () => (modo === 'libre' ? vistaCategoria(cat) : vistaInicio());

  const pintar = () => {
    if (i >= cola.length) {
      contenido().replaceChildren(cabecera(modo === 'libre' ? cat : 'Repaso', salir, '← Salir'),
        el('div', { class: 'tarjetas-cuerpo centrado' },
          el('p', { class: 'carta-grande' }, modo === 'libre' ? 'Fin del repaso' : '¡Hecho por ahora!'),
          el('p', { class: 'suave' }, `${hechas} tarjeta${hechas === 1 ? '' : 's'} repasada${hechas === 1 ? '' : 's'}.`),
          el('button', { class: 'repasar', onclick: salir }, 'Volver')));
      return;
    }
    const t = cola[i];
    const { anverso, reverso } = caras(t);
    const carta = el('div', { class: 'carta', role: 'button', 'aria-label': 'Girar la tarjeta' },
      el('div', { class: 'cara anverso' }, anverso),
      el('div', { class: 'cara reverso' }, reverso));
    const acciones = el('div', { class: 'acciones-repaso' },
      el('p', { class: 'suave centrado' }, 'Toca la tarjeta para girarla'));

    const girar = () => {
      if (carta.classList.contains('girada')) return;
      carta.classList.add('girada');
      acciones.replaceChildren(...(modo === 'srs' ? botonesValoracion(t) : [
        el('button', { class: 'repasar', onclick: () => { i++; hechas++; pintar(); } }, 'Siguiente'),
      ]));
    };
    carta.addEventListener('click', girar);

    const botonesValoracion = (tarjeta) => {
      const ahora = new Date();
      const opciones = motor.repeat(cartaSrs(tarjeta), ahora);
      const boton = (rating, nombre, clase) => el('button', { class: `valorar ${clase}`, onclick: () => valorar(tarjeta, rating) },
        el('span', {}, nombre), el('small', {}, plazo(opciones[rating].card.due)));
      return [el('div', { class: 'valoraciones' },
        boton(Rating.Again, 'Otra vez', 'mal'), boton(Rating.Hard, 'Difícil', 'dificil'),
        boton(Rating.Good, 'Bien', 'bien'), boton(Rating.Easy, 'Fácil', 'facil'))];
    };

    contenido().replaceChildren(
      cabecera(modo === 'libre' ? `${cat} · ${Math.min(i + 1, total)}/${total}` : `Repaso · quedan ${cola.length - i}`, salir, '← Salir'),
      el('div', { class: 'tarjetas-cuerpo repaso' }, carta, acciones));
  };

  const valorar = async (t, rating) => {
    const { card } = motor.next(cartaSrs(t), new Date(), rating);
    const srs = JSON.parse(JSON.stringify(card)); // fechas a texto
    const { error } = await sb.from('flashcards').update({ srs, vence: card.due.toISOString() }).eq('id', t.id);
    if (error) return alert('No se pudo guardar la respuesta. Comprueba la conexión.');
    t.srs = srs;
    t.vence = card.due.toISOString();
    hechas++;
    i++;
    // Si vuelve a tocar dentro de esta sesión (aprendiendo), se repite al final
    if (card.due - Date.now() < 20 * 60000) cola.push(t);
    pintar();
  };

  pintar();
}
