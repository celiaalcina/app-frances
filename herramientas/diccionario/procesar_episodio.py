"""Puente entre Supabase y el análisis, para GitHub Actions.

  python procesar_episodio.py comprobar
      Solo comprueba que la clave secreta funciona (lee la tabla episodios).

  python procesar_episodio.py analizar <usuario> <episodio>
      1. marca el episodio como «analizando»,
      2. descarga sus subtítulos,
      3. los analiza (analizar_episodio.py),
      4. guarda el análisis y lo marca como «listo» (o «error» con el motivo).

Variables de entorno: SUPABASE_URL y SUPABASE_SECRET_KEY (secreto del repositorio).
Nunca imprime la clave ni el contenido de los subtítulos (los registros del repositorio son públicos).
"""

import json
import os
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone

URL = os.environ["SUPABASE_URL"].rstrip("/")
CLAVE = os.environ["SUPABASE_SECRET_KEY"]
AQUI = os.path.dirname(os.path.abspath(__file__))


def peticion(metodo, ruta, datos=None, cabeceras=None):
    h = {"apikey": CLAVE, "Accept": "application/json"}
    # Las claves antiguas (service_role) son JWT y van también como Authorization;
    # las nuevas (sb_secret_…) van solo en apikey.
    if not CLAVE.startswith("sb_"):
        h["Authorization"] = f"Bearer {CLAVE}"
    if datos is not None:
        h["Content-Type"] = "application/json"
    h.update(cabeceras or {})
    cuerpo = json.dumps(datos, ensure_ascii=False).encode("utf-8") if datos is not None else None
    req = urllib.request.Request(f"{URL}/rest/v1/{ruta}", data=cuerpo, method=metodo, headers=h)
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            texto = r.read().decode("utf-8")
            return r.status, (json.loads(texto) if texto else None)
    except urllib.error.HTTPError as e:
        detalle = e.read().decode("utf-8", "replace")[:300]
        raise RuntimeError(f"Supabase respondió {e.code} a {metodo} {ruta.split('?')[0]}: {detalle}") from None


def filtro(usuario, episodio):
    return "usuario=eq." + urllib.parse.quote(usuario) + "&id=eq." + urllib.parse.quote(episodio)


def actualizar(usuario, episodio, cambios):
    peticion("PATCH", f"episodios?{filtro(usuario, episodio)}", cambios, {"Prefer": "return=minimal"})


def comprobar():
    estado, filas = peticion("GET", "episodios?select=id,estado&limit=5")
    print(f"Conexión correcta con Supabase (HTTP {estado}). Episodios guardados: {len(filas)}")


def analizar(usuario, episodio):
    actualizar(usuario, episodio, {"estado": "analizando", "error": None})
    try:
        _, filas = peticion("GET", f"episodios?select=subtitulos&{filtro(usuario, episodio)}")
        if not filas:
            raise RuntimeError("el episodio no existe en la base de datos")
        with open("episodio.json", "w", encoding="utf-8") as f:
            json.dump(filas[0]["subtitulos"], f, ensure_ascii=False)
        r = subprocess.run([sys.executable, os.path.join(AQUI, "analizar_episodio.py"), "episodio.json", "analisis.json"],
                           capture_output=True, text=True)
        if r.returncode != 0:
            raise RuntimeError("el análisis falló: " + r.stderr.strip().splitlines()[-1][:300])
        print("Resumen:", r.stdout.strip())
        with open("analisis.json", encoding="utf-8") as f:
            analisis = json.load(f)
        actualizar(usuario, episodio, {"analisis": analisis, "estado": "listo",
                                         "analizado": datetime.now(timezone.utc).isoformat()})
        print("Análisis guardado en Supabase.")
    except Exception as e:  # el episodio queda marcado con el motivo, para verlo en la app
        actualizar(usuario, episodio, {"estado": "error", "error": str(e)[:500]})
        raise


if __name__ == "__main__":
    if sys.argv[1] == "comprobar":
        comprobar()
    elif sys.argv[1] == "analizar":
        analizar(sys.argv[2], sys.argv[3])
    else:
        sys.exit("Uso: procesar_episodio.py comprobar | analizar <usuario> <episodio>")
