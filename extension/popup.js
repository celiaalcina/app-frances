const $ = (id) => document.getElementById(id);

async function pintar() {
  const e = await chrome.runtime.sendMessage({ tipo: 'estado' });
  $('login').classList.toggle('oculto', !!e.email);
  $('panel').classList.toggle('oculto', !e.email);
  if (!e.email) {
    if (e.aviso) $('error').textContent = e.aviso; // no se borra un error de inicio de sesión que se esté mostrando
    return;
  }
  $('quien').textContent = e.email;
  if (e.episodio) $('episodio').textContent = e.titulo ? `${e.titulo} (${e.episodio})` : e.episodio;
  $('subida').textContent = e.subida || '—';
  $('directo').textContent = e.directo || '—';
  $('mando').textContent = e.mando || '—';
  $('aviso').textContent = e.aviso || '';
}

$('login').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  $('error').textContent = 'Iniciando sesión…';
  const r = await chrome.runtime.sendMessage({ tipo: 'login', email: $('email').value.trim(), password: $('password').value });
  $('password').value = '';
  $('error').textContent = r.ok ? '' : `No se pudo iniciar sesión: ${r.error}`;
  pintar();
});

$('salir').addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ tipo: 'logout' });
  pintar();
});

pintar();
setInterval(pintar, 1000);
