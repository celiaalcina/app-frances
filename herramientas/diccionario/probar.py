"""Prueba el análisis y el diccionario con frases de ejemplo y escribe un informe en Markdown.

Uso: python probar.py [diccionario.json.gz] [conjugaciones.json.gz] > informe.md
"""

import gzip
import json
import os
import sys

import spacy

from analisis import NOMBRES_TIPO, Analizador

AQUI = os.path.dirname(os.path.abspath(__file__))


def cargar(ruta):
    if ruta and os.path.exists(ruta):
        with gzip.open(ruta, "rt", encoding="utf-8") as f:
            return json.load(f)
    return {}


def main():
    dic = cargar(sys.argv[1] if len(sys.argv) > 1 else None)
    lex = cargar(sys.argv[2] if len(sys.argv) > 2 else None)
    an = Analizador(spacy.load("fr_core_news_md"), dic, lex)
    with open(os.path.join(AQUI, "frases_prueba.txt"), encoding="utf-8") as f:
        frases = [l.strip() for l in f if l.strip()]

    print("# Prueba del análisis y del diccionario\n")
    print(f"Diccionario: {len(dic)} entradas, {len(an.expresiones)} expresiones. "
          f"Formas conjugadas: {len(lex)}.\n")
    total = con_trad = 0
    for frase in frases:
        doc = an.nlp(frase)
        print(f"## {frase}\n")
        exprs = an.buscar_expresiones(doc) if dic else []
        if exprs:
            partes = []
            for _, _, expr in exprs:
                tr, _ = an.traduccion(expr, expr, "phrase")
                partes.append(f"**{expr}** → {tr or '¿?'}")
            print("Expresiones: " + " · ".join(partes) + "\n")
        print("| Palabra | Forma base | Tipo | Tiempo verbal | Traducción |")
        print("| --- | --- | --- | --- | --- |")
        for tok in doc:
            if tok.is_punct or tok.is_space:
                continue
            tipo = an.tipo(tok)
            tv = an.tiempo_verbal(tok)
            tiempo = f"{tv[1]} de *{tv[0]}*" if tv and tv[1] else ""
            lema = an.forma_base(tok)
            tr, origen = an.traduccion(lema, tok.text, tipo) if dic else (None, None)
            if not tr and dic and lema != an.lema(tok):
                tr, origen = an.traduccion(an.lema(tok), tok.text, tipo)
            if tipo not in ("det", "prep", "conj", "pron", "name"):
                total += 1
                con_trad += 1 if tr else 0
            tr_txt = (f"{tr}" + ({"definición": " *(def.)*", "subtítulos": " *(subt.)*"}.get(origen, ""))) if tr else ("—" if dic else "")
            print(f"| {tok.text} | {lema} | {NOMBRES_TIPO.get(tipo, tipo)} | {tiempo} | {tr_txt} |")
        print()
    if dic:
        print(f"**Cobertura:** {con_trad} de {total} palabras con contenido tienen traducción.")


if __name__ == "__main__":
    main()
