"""Construye el diccionario francés → español a partir de Wiktionary (datos de kaikki.org).

Tres fuentes, todas abiertas y sin límite de uso:
  - Wiktionary en francés: palabras francesas con su sección de traducciones al español,
    y las tablas de conjugación de los verbos.
  - Wiktionary en español: palabras francesas definidas en español.
  - OPUS OpenSubtitles (es-fr): cuántas veces se traduce cada palabra de cada forma en
    38,8 millones de pares de frases de subtítulos. Sirve para ordenar las traducciones
    de Wiktionary de la más usada a la menos usada.

Salida: diccionario.json.gz con esta forma
  { "femme": { "noun": { "tr": ["mujer", "esposa"], "def": ["Mujer."] } }, ... }
  tr  = traducciones (Wiktionary francés), de la más usada en subtítulos a la menos
  sub = traducción más frecuente en subtítulos (solo si Wiktionary no da ninguna)
  def = definiciones en español (Wiktionary español)
"""

import gzip
import io
import json
import sys
import time
import urllib.request
from collections import defaultdict

FUENTES = {
    "fr": "https://kaikki.org/dictionary/downloads/fr/fr-extract.jsonl.gz",
    "es": "https://kaikki.org/dictionary/downloads/es/es-extract.jsonl.gz",
    "opus": "https://object.pouta.csc.fi/OPUS-OpenSubtitles/v2018/dic/es-fr.dic.gz",
}
MAX_POR_LISTA = 8


def lineas(url):
    """Descarga y descomprime en streaming: nunca se guarda el archivo entero."""
    peticion = urllib.request.Request(url, headers={"User-Agent": "app-frances (uso personal)"})
    with urllib.request.urlopen(peticion, timeout=120) as respuesta:
        with gzip.GzipFile(fileobj=respuesta) as gz:
            for linea in io.TextIOWrapper(gz, encoding="utf-8"):
                yield linea


def ap(texto):
    """Apóstrofo recto en todas partes, para que las búsquedas coincidan."""
    return texto.replace("’", "'")


def frecuencias_subtitulos():
    """{palabra francesa: {traducción española: veces}} a partir de OPUS OpenSubtitles.
    Formato de cada línea: veces, puntuación, español, francés, prob, prob."""
    frec = defaultdict(lambda: defaultdict(int))
    for linea in lineas(FUENTES["opus"]):
        partes = linea.rstrip("\n").split("\t")
        if len(partes) < 4:
            continue
        try:
            veces = int(partes[0])
        except ValueError:
            continue
        es, fr = partes[2].strip().lower(), ap(partes[3].strip().lower())
        if es and fr:
            frec[fr][es] += veces
    return frec


def anadir(lista, valor):
    valor = (valor or "").strip()
    if valor and valor not in lista and len(lista) < MAX_POR_LISTA:
        lista.append(valor)


MODOS = ("indicative", "conditional", "subjunctive", "imperative", "infinitive", "participle")
TIEMPOS = ("present", "imperfect", "past", "future")
PERSONAS = {
    "je": "1s", "j'": "1s", "tu": "2s", "il": "3s", "elle": "3s", "on": "3s", "il/elle/on": "3s",
    "nous": "1p", "vous": "2p", "ils": "3p", "elles": "3p", "ils/elles": "3p",
}
REFLEXIVOS = ("me ", "te ", "se ", "nous ", "vous ", "m'", "t'", "s'")


def anadir_conjugacion(lex, e):
    """Guarda las formas simples de la tabla de conjugación de un verbo.
    Los tiempos compuestos no hacen falta: se deducen del auxiliar."""
    lema = ap(e["word"])
    # Las locuciones (avoir le boyau de la rigolade) y los pronominales (se parler) repiten
    # las formas del verbo base y solo añaden ruido: el contexto ya dice si es pronominal.
    if lema.startswith("se "):
        lema = lema[3:]
    elif lema.startswith("s'"):
        lema = lema[2:]
    if " " in lema:
        return 0
    anadidas = 0
    for f in e.get("forms", []):
        if not str(f.get("source", "")).startswith("Conjugaison:français"):
            continue
        tags = f.get("tags", [])
        if "multiword-construction" in tags:
            continue
        modo = next((t for t in MODOS if t in tags), None)
        tiempo = next((t for t in TIEMPOS if t in tags), None)
        if not modo:
            continue
        texto = f.get("form", "").replace("’", "'").strip().lower()
        persona = ""
        if texto.startswith("que ") or texto.startswith("qu'"):
            texto = texto[4:] if texto.startswith("que ") else texto[3:]
        for pron, per in PERSONAS.items():
            sep = "" if pron.endswith("'") else " "
            if texto.startswith(pron + sep):
                texto, persona = texto[len(pron + sep):], per
                break
        for r in REFLEXIVOS:
            if texto.startswith(r):
                texto = texto[len(r):]
                break
        if modo == "imperative":
            texto = texto.split("-")[0]
        if not texto or " " in texto:
            continue
        dato = [lema, modo, tiempo or "", persona]
        if dato not in lex[texto]:
            lex[texto].append(dato)
            anadidas += 1
    return anadidas


def main():
    dic = defaultdict(lambda: defaultdict(lambda: {"tr": [], "def": [], "sub": []}))
    stats = {"fr_lineas": 0, "fr_entradas": 0, "es_lineas": 0, "es_entradas": 0}
    ejemplos = {}

    lex = defaultdict(list)  # forma conjugada → [[infinitivo, modo, tiempo, persona], …]
    stats["verbos_conjugados"] = 0

    # 1) Wiktionary francés: traducciones al español y tablas de conjugación
    t0 = time.time()
    for linea in lineas(FUENTES["fr"]):
        stats["fr_lineas"] += 1
        if '"lang_code": "fr"' not in linea and '"lang_code":"fr"' not in linea:  # filtro rápido
            continue
        e = json.loads(linea)
        if e.get("lang_code") != "fr":
            continue
        if e.get("pos") == "verb" and anadir_conjugacion(lex, e):
            stats["verbos_conjugados"] += 1
            ejemplos.setdefault("verbo", e)
        trads = [t for t in e.get("translations", []) if t.get("lang_code") == "es" and t.get("word")]
        if not trads:
            continue
        # Primero las de la acepción 1 (la más común); las sin número, al final.
        trads.sort(key=lambda t: t.get("sense_index") or 999)
        palabra, pos = ap(e["word"]), e.get("pos") or "?"
        for t in trads:
            anadir(dic[palabra][pos]["tr"], t["word"])
        stats["fr_entradas"] += 1
        ejemplos.setdefault("fr", e)
    print(f"Wiktionary francés: {stats['fr_lineas']} líneas, {stats['fr_entradas']} entradas útiles, {time.time() - t0:.0f} s", flush=True)

    # 2) Wiktionary español: definiciones en español de palabras francesas
    t0 = time.time()
    for linea in lineas(FUENTES["es"]):
        stats["es_lineas"] += 1
        if '"fr"' not in linea:
            continue
        e = json.loads(linea)
        if e.get("lang_code") != "fr":
            continue
        defs = [s["glosses"][0] for s in e.get("senses", []) if s.get("glosses")]
        if not defs:
            continue
        palabra, pos = ap(e["word"]), e.get("pos") or "?"
        for d in defs:
            anadir(dic[palabra][pos]["def"], d)
        stats["es_entradas"] += 1
        ejemplos.setdefault("es", e)
    print(f"Wiktionary español: {stats['es_lineas']} líneas, {stats['es_entradas']} entradas útiles, {time.time() - t0:.0f} s", flush=True)

    # 3) Subtítulos: ordenar las traducciones por uso real
    t0 = time.time()
    frec = frecuencias_subtitulos()
    stats["opus_palabras_fr"] = len(frec)
    reordenadas = 0
    for palabra, por_pos in dic.items():
        usos = frec.get(palabra.lower(), {})
        for datos in por_pos.values():
            if datos["tr"] and usos:
                nuevo = sorted(datos["tr"], key=lambda t: -usos.get(t.lower(), 0))  # estable: empata por acepción
                if nuevo != datos["tr"]:
                    reordenadas += 1
                datos["tr"] = nuevo
        if usos and not any(d["tr"] for d in por_pos.values()):
            mejor = max(usos.items(), key=lambda kv: kv[1])
            if mejor[1] >= 20:
                for datos in por_pos.values():
                    datos["sub"] = [mejor[0]]
    stats["traducciones_reordenadas"] = reordenadas
    print(f"Subtítulos: {len(frec)} palabras francesas, {reordenadas} listas reordenadas, {time.time() - t0:.0f} s", flush=True)

    # Limpieza: sin listas vacías
    salida = {}
    for palabra, por_pos in dic.items():
        salida[palabra] = {pos: {k: v for k, v in datos.items() if v} for pos, datos in por_pos.items()}
    stats["muestra_diccionario"] = {k: salida.get(k) for k in (
        "sûr", "aimer", "réfléchir", "engager", "s'engager", "rencontrer", "se rencontrer", "revoir",
        "marre", "lever", "se lever", "hum", "demande", "mariage")}
    stats["pronominales"] = sum(1 for k in salida if k.startswith(("se ", "s'")))
    stats["revoir_en_subtitulos"] = sorted(frec.get("revoir", {}).items(), key=lambda kv: -kv[1])[:8]

    with gzip.open("diccionario.json.gz", "wt", encoding="utf-8") as f:
        json.dump(salida, f, ensure_ascii=False, separators=(",", ":"))

    with gzip.open("conjugaciones.json.gz", "wt", encoding="utf-8") as f:
        json.dump(lex, f, ensure_ascii=False, separators=(",", ":"))

    expresiones = sum(1 for p in salida if " " in p)
    stats.update({"palabras": len(salida), "expresiones": expresiones, "formas_conjugadas": len(lex)})
    stats["muestra_conjugaciones"] = {k: lex.get(k, []) for k in ("avais", "aurions", "savais", "sois", "parle", "fit", "venue", "marre", "honnête")}
    with open("estadisticas.json", "w", encoding="utf-8") as f:
        json.dump(stats, f, ensure_ascii=False, indent=2)
    # Muestra de la estructura real de cada fuente, para revisar el formato
    with open("ejemplos_fuente.json", "w", encoding="utf-8") as f:
        json.dump({k: {c: v[c] for c in ("word", "lang_code", "pos") if c in v} | {
            "translations_es": [t for t in v.get("translations", []) if t.get("lang_code") == "es"][:3],
            "senses": v.get("senses", [])[:2],
            "forms": v.get("forms", [])[:12]} for k, v in ejemplos.items()}, f, ensure_ascii=False, indent=2)
    print(json.dumps(stats, ensure_ascii=False))


if __name__ == "__main__":
    sys.exit(main())
