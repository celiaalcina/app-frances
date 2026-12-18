// Parte de la extensión que habla con Supabase.
//  - Inicio de sesión de la usuaria (guarda solo los tokens de sesión, nunca la contraseña).
//  - Sube los subtítulos de cada episodio nuevo (eso dispara el análisis en GitHub).
//  - Envía por el canal privado «tv:<id>» el segundo de reproducción, para el móvil.
//  - Escucha en ese canal las órdenes del móvil (pausar / reanudar) y las pasa a Netflix.

import { RealtimeClient } from './vendor/realtime.js'; // librería oficial de Supabase (tiempo real)

const SUPABASE_URL = 'https://rfwlzcxdzvhwhfygaakr.supabase.co';
const SUPABASE_KEY = 'sb_publishable_9asAn6qUKxJg0JiHrt9H-Q_WZJN2Cjz'; // clave pública

// ---------------------------------------------------------------------------
// Estado visible en el menú de la extensión
// ---------------------------------------------------------------------------
async function anotar(cambios) {
  const { estado = {} } = await chrome.storage.session.get('estado');
  await chrome.storage.session.set({ estado: { ...estado, ...cambios } });
}

// ---------------------------------------------------------------------------
// Sesión
// ---------------------------------------------------------------------------
async function pedirToken(grant, cuerpo) {
  const r = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=${grant}`, {
    method: 'POST',
    headers: { apikey: SUPABASE_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify(cuerpo),
  });
  const datos = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(datos.error_description || datos.msg || datos.message || `Error ${r.status}`);
  const sesion = {
    access_token: datos.access_token,
    refresh_token: datos.refresh_token,
    expires_at: datos.expires_at || Math.floor(Date.now() / 1000) + (datos.expires_in || 3600),
    user_id: datos.user?.id,
    email: datos.user?.email,
  };
  await chrome.storage.local.set({ sesion });
  if (tiempoReal) tiempoReal.setAuth(sesion.access_token);
  return sesion;
}

let renovando = null;
async function tokenValido() {
  const { sesion } = await chrome.storage.local.get('sesion');
  if (!sesion) return null;
  if (sesion.expires_at - 60 > Date.now() / 1000) return sesion;
  // Caducado o a punto: se renueva (una sola renovación a la vez)
  renovando = renovando || pedirToken('refresh_token', { refresh_token: sesion.refresh_token })
    .catch(async (e) => {
      await chrome.storage.local.remove('sesion');
      await anotar({ aviso: 'La sesión ha caducado: vuelve a iniciar sesión.' });
      return null;
    })
    .finally(() => { renovando = null; });
  return renovando;
}

async function api(ruta, { method = 'GET', body, prefer } = {}) {
  const sesion = await tokenValido();
  if (!sesion) throw new Error('sin sesión');
  const headers = { apikey: SUPABASE_KEY, Authorization: `Bearer ${sesion.access_token}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (prefer) headers.Prefer = prefer;
  const r = await fetch(`${SUPABASE_URL}${ruta}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  const texto = await r.text();
  if (!r.ok) throw new Error(`Supabase ${r.status}: ${texto.slice(0, 200)}`);
  return texto ? JSON.parse(texto) : null;
}

// ---------------------------------------------------------------------------
// Episodios
// ---------------------------------------------------------------------------
const enCurso = new Map(); // episodio → promesa, para no subir dos veces a la vez

async function subirEpisodio(m) {
  const ep = String(m.episodio);
  if (!/^\d+$/.test(ep) || !Array.isArray(m.subtitulos) || !m.subtitulos.length) return;
  if (enCurso.has(ep)) return enCurso.get(ep);
  const tarea = (async () => {
    try {
      const filas = await api(`/rest/v1/episodios?id=eq.${ep}&select=estado,titulo`);
      if (!filas.length) {
        await api('/rest/v1/episodios', {
          method: 'POST',
          prefer: 'return=minimal',
          body: { id: ep, titulo: m.titulo || null, idioma: m.idioma || 'fr', subtitulos: m.subtitulos },
        });
        await anotar({ episodio: ep, titulo: m.titulo, subida: `Subido (${m.subtitulos.length} frases). Analizando…` });
      } else if (filas[0].estado === 'error') {
        // Un análisis fallido se reintenta al volver a subir los subtítulos
        await api(`/rest/v1/episodios?id=eq.${ep}`, {
          method: 'PATCH', prefer: 'return=minimal',
          body: { subtitulos: m.subtitulos, estado: 'pendiente', error: null },
        });
        await anotar({ episodio: ep, subida: 'El análisis anterior falló: reintentando…' });
      } else {
        if (!filas[0].titulo && m.titulo) {
          await api(`/rest/v1/episodios?id=eq.${ep}`, { method: 'PATCH', prefer: 'return=minimal', body: { titulo: m.titulo } });
        }
        await anotar({ episodio: ep, subida: `Ya estaba guardado (${filas[0].estado}).` });
      }
    } catch (e) {
      await anotar({ episodio: ep, subida: `No se pudo subir: ${e.message}` });
    } finally {
      enCurso.delete(ep);
    }
  })();
  enCurso.set(ep, tarea);
  return tarea;
}

async function guardarTitulo(ep, titulo) {
  // Si el título aparece más tarde (al mostrar los controles), se completa una vez
  const { titulosGuardados = {} } = await chrome.storage.session.get('titulosGuardados');
  if (!titulo || titulosGuardados[ep]) return;
  titulosGuardados[ep] = true;
  await chrome.storage.session.set({ titulosGuardados });
  try {
    await api(`/rest/v1/episodios?id=eq.${ep}&titulo=is.null`, { method: 'PATCH', prefer: 'return=minimal', body: { titulo } });
  } catch (e) { /* no es importante */ }
}

// ---------------------------------------------------------------------------
// Tiempo en directo
// ---------------------------------------------------------------------------
async function enviarTiempo(m) {
  const sesion = await tokenValido();
  if (!sesion) return;
  const tema = encodeURIComponent(`tv:${sesion.user_id}`);
  const payload = { ep: String(m.episodio), t: m.t, playing: !!m.playing, rate: m.rate || 1 };
  try {
    const r = await fetch(`${SUPABASE_URL}/realtime/v1/api/broadcast/${tema}/events/tiempo?private=true`, {
      method: 'POST',
      headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${sesion.access_token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    await anotar({ directo: r.ok ? `Enviando al móvil (${Math.floor(m.t / 60)}:${String(Math.floor(m.t % 60)).padStart(2, '0')})` : `Error ${r.status} al enviar al móvil` });
  } catch (e) {
    await anotar({ directo: 'Sin conexión con Supabase' });
  }
  if (m.titulo) guardarTitulo(String(m.episodio), m.titulo);
}

// ---------------------------------------------------------------------------
// Órdenes del móvil (pausar / reanudar)
// ---------------------------------------------------------------------------
let tiempoReal = null;   // conexión en directo con Supabase
let canalOrdenes = null;
let canalDe = null;      // usuaria del canal abierto

async function escucharOrdenes() {
  const sesion = await tokenValido();
  if (!sesion) return cerrarOrdenes();
  if (canalOrdenes && canalDe === sesion.user_id) return;
  cerrarOrdenes();
  tiempoReal = new RealtimeClient(`${SUPABASE_URL}/realtime/v1`, { params: { apikey: SUPABASE_KEY } });
  tiempoReal.setAuth(sesion.access_token);
  canalDe = sesion.user_id;
  canalOrdenes = tiempoReal.channel(`tv:${sesion.user_id}`, { config: { private: true } })
    .on('broadcast', { event: 'control' }, ({ payload }) => obedecer(payload))
    .subscribe((estado) => anotar({ mando: estado === 'SUBSCRIBED' ? 'Escuchando al móvil' : `Mando: ${estado}` }));
}

function cerrarOrdenes() {
  try { if (canalOrdenes) tiempoReal.removeChannel(canalOrdenes); } catch (e) { /* nada */ }
  try { if (tiempoReal) tiempoReal.disconnect(); } catch (e) { /* nada */ }
  tiempoReal = canalOrdenes = canalDe = null;
}

async function obedecer(orden) {
  if (!orden || !['pausa', 'play'].includes(orden.accion)) return;
  const { pestana } = await chrome.storage.session.get('pestana');
  if (!pestana) return;
  try {
    await chrome.tabs.sendMessage(pestana, { tipo: 'control', accion: orden.accion, ep: orden.ep });
    await anotar({ mando: `Orden del móvil: ${orden.accion === 'pausa' ? 'pausar' : 'reanudar'}` });
  } catch (e) {
    await anotar({ mando: 'La pestaña de Netflix no responde: pulsa F5 en ella' });
  }
}

// ---------------------------------------------------------------------------
// Mensajes de la página (puente.js) y del menú (popup.js)
// ---------------------------------------------------------------------------
chrome.runtime.onMessage.addListener((m, sender, responder) => {
  (async () => {
    switch (m?.tipo) {
      case 'subtitulos': return subirEpisodio(m);
      case 'tiempo':
        if (sender.tab?.id) await chrome.storage.session.set({ pestana: sender.tab.id }); // a quién mandar las órdenes
        escucharOrdenes();
        return enviarTiempo(m);
      case 'login': {
        try {
          const s = await pedirToken('password', { email: m.email, password: m.password });
          await anotar({ aviso: null });
          escucharOrdenes();
          return { ok: true, email: s.email };
        } catch (e) {
          return { ok: false, error: e.message };
        }
      }
      case 'logout':
        await chrome.storage.local.remove('sesion');
        cerrarOrdenes();
        return { ok: true };
      case 'estado': {
        const { sesion } = await chrome.storage.local.get('sesion');
        const { estado = {} } = await chrome.storage.session.get('estado');
        return { email: sesion?.email || null, ...estado };
      }
      default:
        return null;
    }
  })().then(responder);
  return true; // respuesta asíncrona
});
