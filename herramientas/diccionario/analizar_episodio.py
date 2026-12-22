"""Analiza todas las frases de un episodio.

Entrada (JSON): [{"start": 27.32, "end": 31.08, "text": "Salut, les gars !"}, …]
Salida (JSON):  {"version": 1, "frases": [ {
    "start", "end", "text",
    "tok": [ {"t": texto, "ws": espacio detrás, "p": tipo, "b": forma base,
              "tv": tiempo verbal, "tr": traducción, "o": origen, "e": nº de expresión}, … ],
    "expr": [ {"ini": primer token, "fin": último token, "txt": expresión, "tr": traducción}, … ]
  }, … ]}

Cada frase lleva además "trad": su traducción completa al español (si está el traductor).

Uso: python analizar_episodio.py subtitulos.json salida.json [diccionario.json.gz] [conjugaciones.json.gz] [carpeta_traductor]
"""

import gzip
import json
import os
import re
import sys
import time

import spacy

from analisis import Analizador

AQUI = os.path.dirname(os.path.abspath(__file__))


def cargar_gz(ruta):
    with gzip.open(ruta, "rt", encoding="utf-8") as f:
        return json.load(f)


def preparar(texto):
    """Separa el guion de diálogo de la palabra («-C'est» → «- C'est») para que no se pegue."""
    return re.sub(r"(^|\n)([-–—])(?=\S)", r"\1\2 ", texto)


def analizar_frase(an, doc):
    exprs = []
    token_expr = {}
    for ini, fin, txt in an.buscar_expresiones(doc):
        tr, _ = an.traduccion(txt, txt, "phrase")
        token_expr.update({k: len(exprs) for k in range(ini, fin + 1)})
        exprs.append({"ini": ini, "fin": fin, "txt": txt, "tr": tr})
    # Verbos compuestos: todas sus palabras comparten «vg» (para resaltarlas juntas al tocar una)
    grupo_de = {}
    for tok in doc:
        if tok.pos_ in ("VERB", "AUX") and tok.i not in grupo_de:
            try:
                g = an.grupo_verbal(tok)
            except Exception:
                g = None
            if g and len(g[0]) > 1:
                for t in g[0]:
                    grupo_de.setdefault(t.i, g[0][0].i)
    toks = []
    for tok in doc:
        d = {"t": tok.text, "ws": tok.whitespace_}
        if tok.is_space:
            d["p"] = "sp"
        elif tok.is_punct:
            d["p"] = "punct"
        else:
            d["p"] = an.tipo(tok)
            d["b"] = an.forma_base(tok)
            tv = an.tiempo_verbal(tok)
            if tv and tv[1]:
                d["tv"] = tv[1]
                conj = an.conjugacion(tok)
                if conj:
                    d["fc"] = conj[0]          # forma conjugada completa (suis venue)
                    if conj[1]:
                        d["per"] = conj[1]     # persona (je)
            tr, origen = an.traducir(tok)
            if tr:
                d["tr"], d["o"] = tr, origen
            if d["p"] == "noun":
                genero = tok.morph.get("Gender")
                if genero:
                    d["g"] = "f" if genero[0] == "Fem" else "m"
            if tok.i in grupo_de:
                d["vg"] = grupo_de[tok.i]
            if tok.i in token_expr:
                d["e"] = token_expr[tok.i]
        toks.append(d)
    return toks, exprs


def main():
    entrada, salida = sys.argv[1], sys.argv[2]
    ruta_dic = sys.argv[3] if len(sys.argv) > 3 else os.path.join(AQUI, "diccionario.json.gz")
    ruta_lex = sys.argv[4] if len(sys.argv) > 4 else os.path.join(AQUI, "conjugaciones.json.gz")
    ruta_trad = sys.argv[5] if len(sys.argv) > 5 else os.path.join(AQUI, "traductor-fr-es")

    t0 = time.time()
    an = Analizador(spacy.load("fr_core_news_md"), cargar_gz(ruta_dic), cargar_gz(ruta_lex))
    t_carga = time.time() - t0

    with open(entrada, encoding="utf-8") as f:
        cues = json.load(f)
    t1 = time.time()
    frases = []
    fallidas = 0
    for cue, doc in zip(cues, an.nlp.pipe((preparar(c["text"]) for c in cues), batch_size=64)):
        try:
            toks, exprs = analizar_frase(an, doc)
        except Exception:
            # Red de seguridad: una frase problemática se queda sin análisis, el resto sigue.
            fallidas += 1
            toks = [{"t": t.text, "ws": t.whitespace_, "p": "sp" if t.is_space else ("punct" if t.is_punct else "x")} for t in doc]
            exprs = []
        frases.append({"start": cue["start"], "end": cue["end"], "text": cue["text"], "tok": toks, "expr": exprs})
    t_analisis = time.time() - t1

    # Traducción de las frases completas (opcional: solo si el traductor está descargado)
    t2 = time.time()
    traducidas = 0
    if os.path.isdir(ruta_trad):
        sys.path.insert(0, os.path.join(AQUI, "..", "traductor"))
        from traducir import Traductor
        trad = Traductor(ruta_trad).traducir_subtitulos([c["text"] for c in cues])
        for frase, t in zip(frases, trad):
            if t:
                frase["trad"] = t
                traducidas += 1
    t_traduccion = time.time() - t2

    with open(salida, "w", encoding="utf-8") as f:
        json.dump({"version": 1, "frases": frases}, f, ensure_ascii=False, separators=(",", ":"))
    palabras = sum(1 for fr in frases for t in fr["tok"] if t["p"] not in ("sp", "punct"))
    con_tr = sum(1 for fr in frases for t in fr["tok"] if t.get("tr"))
    print(json.dumps({
        "frases": len(frases), "frases_sin_analizar": fallidas, "palabras": palabras, "con_traduccion": con_tr,
        "segundos_carga": round(t_carga, 1), "segundos_analisis": round(t_analisis, 1),
        "frases_traducidas": traducidas, "segundos_traduccion": round(t_traduccion, 1),
        "bytes_salida": os.path.getsize(salida),
    }, ensure_ascii=False))


if __name__ == "__main__":
    main()
