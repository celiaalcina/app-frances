"""Análisis de una frase en francés: forma base, tipo de palabra, tiempo verbal y expresiones.

Reparto del trabajo:
  - spaCy (fr_core_news_md): forma base y relaciones entre palabras (qué auxiliar va con qué verbo).
  - Tablas de conjugación de Wiktionary: el modo y el tiempo de cada forma. spaCy se equivoca
    con formas frecuentes (savais, avais, aurions), así que el tiempo no se toma de spaCy.
  - Reglas propias: tiempos compuestos, perífrasis, interjecciones, siglas y expresiones.
"""

import re

NOMBRE_SIMPLE = {
    ("indicative", "present"): "présent (presente)",
    ("indicative", "imperfect"): "imparfait (pretérito imperfecto)",
    ("indicative", "past"): "passé simple (pretérito indefinido)",
    ("indicative", "future"): "futur simple (futuro)",
    ("conditional", "present"): "conditionnel présent (condicional)",
    ("subjunctive", "present"): "subjonctif présent (presente de subjuntivo)",
    ("subjunctive", "imperfect"): "subjonctif imparfait (imperfecto de subjuntivo)",
    ("imperative", "present"): "impératif (imperativo)",
    ("infinitive", "present"): "infinitif (infinitivo)",
    ("participle", "present"): "participe présent (gerundio)",
    ("participle", "past"): "participe passé (participio)",
}
NOMBRE_COMPUESTO = {  # según el tiempo del auxiliar
    ("indicative", "present"): "passé composé (pretérito perfecto)",
    ("indicative", "imperfect"): "plus-que-parfait (pluscuamperfecto)",
    ("indicative", "past"): "passé antérieur (pretérito anterior)",
    ("indicative", "future"): "futur antérieur (futuro perfecto)",
    ("conditional", "present"): "conditionnel passé (condicional compuesto)",
    ("subjunctive", "present"): "subjonctif passé (pretérito perfecto de subjuntivo)",
    ("subjunctive", "imperfect"): "subjonctif plus-que-parfait (pluscuamperfecto de subjuntivo)",
    ("imperative", "present"): "impératif passé (imperativo compuesto)",
    ("infinitive", "present"): "infinitif passé (infinitivo compuesto)",
    ("participle", "present"): "participe passé composé (gerundio compuesto)",
}
# spaCy → (modo, tiempo) de las tablas; solo se usa si una forma no está en las tablas.
SPACY_A_TABLA = {
    ("Ind", "Pres"): ("indicative", "present"), ("Ind", "Imp"): ("indicative", "imperfect"),
    ("Ind", "Past"): ("indicative", "past"), ("Ind", "Fut"): ("indicative", "future"),
    ("Cnd", "Pres"): ("conditional", "present"), ("Sub", "Pres"): ("subjunctive", "present"),
    ("Sub", "Imp"): ("subjunctive", "imperfect"), ("Imp", "Pres"): ("imperative", "present"),
}
VERBOS_ETRE = {
    "aller", "venir", "arriver", "partir", "entrer", "sortir", "monter", "descendre", "naître",
    "mourir", "rester", "tomber", "retourner", "devenir", "revenir", "rentrer", "passer",
    "parvenir", "intervenir", "survenir", "repartir", "ressortir", "redescendre", "remonter", "décéder",
}
PRONOMBRES_REFLEXIVOS = {"me", "te", "se", "nous", "vous", "m'", "t'", "s'"}
INTERJECCIONES = {
    "salut", "bonjour", "bonsoir", "coucou", "hum", "hmm", "euh", "bah", "ben", "oh", "ah", "eh", "hé",
    "oups", "ouf", "bof", "waouh", "wow", "ouais", "merci", "pardon", "allez", "bravo", "chut", "aïe",
    "hein", "zut", "mince", "putain", "oula", "olala", "ohlala", "voilà", "tiens", "bon",
}
TIPOS = {  # spaCy → código del diccionario
    "NOUN": "noun", "PROPN": "name", "VERB": "verb", "AUX": "verb", "ADJ": "adj", "ADV": "adv",
    "INTJ": "intj", "PRON": "pron", "DET": "det", "ADP": "prep", "CCONJ": "conj", "SCONJ": "conj", "NUM": "num",
}
NOMBRES_TIPO = {
    "noun": "nombre", "name": "nombre propio", "verb": "verbo", "adj": "adjetivo", "adv": "adverbio",
    "intj": "interjección", "pron": "pronombre", "det": "determinante", "prep": "preposición",
    "conj": "conjunción", "num": "número", "sigla": "sigla", "phrase": "expresión",
    "otra": "parte de una expresión",
}
ORDEN_MODOS = ["indicative", "conditional", "subjunctive", "imperative", "infinitive", "participle"]
PRONOMBRES_SUJETO = {"je", "j'", "tu", "il", "elle", "on", "nous", "vous", "ils", "elles"}


def norm(texto):
    return texto.replace("’", "'").lower()


class Analizador:
    def __init__(self, nlp, dic=None, lex=None):
        self.nlp = nlp
        self.dic = dic or {}
        self.lex = lex or {}
        self.lemas_verbo = {d[0] for formas in self.lex.values() for d in formas}
        self.expresiones = {norm(p) for p in self.dic if " " in p}

    # --- forma base ---------------------------------------------------------------
    def lema(self, tok):
        """Forma base. Si spaCy da un lema que no cuadra con las tablas (continues → continu),
        manda la tabla de conjugación."""
        if tok.pos_ in ("ADP", "CCONJ", "SCONJ"):
            return norm(tok.text)  # spaCy confunde "entre" (preposición) con "entrer"
        if self.tipo(tok) == "verb":
            lemas = []
            for c in self.lex.get(norm(tok.text), []):
                if c[0] not in lemas:
                    lemas.append(c[0])
            if lemas and tok.lemma_ not in lemas:
                # Entre varios (être / estre), el que está en el diccionario
                return next((l for l in lemas if l in self.dic), lemas[0])
        return tok.lemma_

    def reflexivo(self, tok):
        """¿Es un verbo pronominal en esta frase? (se lever, je me suis levée, nous nous voyons)"""
        sujeto = next((norm(c.text) for c in tok.children if c.dep_.startswith("nsubj")), None)
        for c in tok.children:
            t = norm(c.text)
            if t in ("se", "s'"):
                return True
            if (t in ("me", "m'") and sujeto in ("je", "j'")) or (t in ("te", "t'") and sujeto == "tu") \
                    or (t == "nous" and sujeto == "nous" and c.i != tok.i) or (t == "vous" and sujeto == "vous"):
                if c.dep_ != "nsubj":
                    return True
        return False

    def forma_base(self, tok):
        """Lo que se busca en el diccionario: el infinitivo (con «se» si es pronominal) o la forma base."""
        tv = self.tiempo_verbal(tok)
        if not tv:
            return self.lema(tok)
        verbo = tv[0]
        # El auxiliar no lleva el pronombre: se mira el verbo principal
        principal = tok.head if tok.dep_ in ("aux:tense", "aux:pass", "cop") else tok
        if self.reflexivo(principal) and verbo not in ("être", "avoir"):
            return ("s'" if verbo[0] in "aeiouhéèêâîôû" else "se ") + verbo
        return verbo

    # --- tiempos verbales -------------------------------------------------------------
    def modo_tiempo(self, tok, lema=None):
        """(modo, tiempo) de una forma conjugada, eligiendo entre las posibilidades de la tabla."""
        candidatos = self.lex.get(norm(tok.text), [])
        lema = lema or self.lema(tok)
        propios = [c for c in candidatos if c[0] == lema] or candidatos
        if not propios:
            m = tok.morph
            if "Inf" in m.get("VerbForm"):
                return ("infinitive", "present")
            clave = ((m.get("Mood") or [None])[0], (m.get("Tense") or [None])[0])
            return SPACY_A_TABLA.get(clave)
        opciones = {(c[1], c[2]) for c in propios}
        if len(opciones) == 1:
            return opciones.pop()
        # Varias posibilidades (parle: presente, subjuntivo o imperativo): decide el contexto.
        anteriores = [norm(t.text) for t in tok.doc[max(tok.sent.start, tok.i - 6):tok.i]]
        tras_que = "que" in anteriores or "qu'" in anteriores
        sin_sujeto = not any(c.dep_.startswith("nsubj") for c in tok.children)

        def peso(op):
            modo, _ = op
            if modo == "subjunctive":
                return 0 if tras_que else 9
            if modo == "imperative":
                return 1 if sin_sujeto and not tras_que else 8
            return ORDEN_MODOS.index(modo) + 2

        return sorted(opciones, key=peso)[0]

    def tiempo_verbal(self, tok, _profundidad=0):
        """(infinitivo del verbo principal, nombre del tiempo) para un verbo o auxiliar, o None."""
        if self.tipo(tok) != "verb" or _profundidad > 4:
            return None
        # En spaCy cada acceso a tok.head crea un objeto nuevo: para saber si la cabeza
        # es la propia palabra hay que comparar su posición (i), no el objeto.
        cabeza_propia = tok.head.i == tok.i
        # Un auxiliar (o "être" como cópula de un participio) toma el tiempo del conjunto.
        if tok.dep_ in ("aux:tense", "aux:pass", "cop") and tok.lemma_ in ("avoir", "être"):
            cabeza = tok.head
            if not cabeza_propia and self.tipo(cabeza) == "verb" and "Part" in cabeza.morph.get("VerbForm"):
                return self.tiempo_verbal(cabeza, _profundidad + 1)
        verbform = tok.morph.get("VerbForm")
        if "Part" in verbform and "Past" in tok.morph.get("Tense"):
            auxs = sorted(
                [c for c in tok.children if c.dep_ in ("aux:tense", "aux:pass", "cop") and c.lemma_ in ("avoir", "être")],
                key=lambda c: c.i)
            if auxs:
                primero = auxs[0]
                mt = self.modo_tiempo(primero, primero.lemma_)
                reflexivo = any(norm(c.text) in PRONOMBRES_REFLEXIVOS for c in tok.children)
                pasiva = (len(auxs) >= 2) or (
                    primero.lemma_ == "être" and tok.lemma_ not in VERBOS_ETRE and not reflexivo)
                if pasiva:
                    # a été préparé → pasiva en passé composé; est préparé → pasiva en presente
                    base = NOMBRE_COMPUESTO.get(mt) if len(auxs) >= 2 else NOMBRE_SIMPLE.get(mt)
                    return tok.lemma_, f"voz pasiva, {base.split(' (')[0]}" if base else "voz pasiva"
                nombre = NOMBRE_COMPUESTO.get(mt)
                if nombre:
                    return tok.lemma_, nombre
            return tok.lemma_, NOMBRE_SIMPLE[("participle", "past")]
        mt = self.modo_tiempo(tok)
        # Perífrasis: aller + infinitivo, venir de + infinitivo
        infs = [c for c in tok.children if c.dep_ in ("xcomp", "ccomp") and "Inf" in c.morph.get("VerbForm")]
        if tok.lemma_ == "aller" and infs:
            if mt == ("indicative", "present"):
                return infs[0].lemma_, "futur proche (ir a + infinitivo)"
            if mt == ("indicative", "imperfect"):
                return infs[0].lemma_, "futur proche en pasado (iba a + infinitivo)"
        if tok.lemma_ == "venir":
            for c in tok.children:
                if "Inf" in c.morph.get("VerbForm") and any(norm(g.text) in ("de", "d'") for g in c.children):
                    if mt == ("indicative", "present"):
                        return c.lemma_, "passé récent (acabar de + infinitivo)"
                    if mt == ("indicative", "imperfect"):
                        return c.lemma_, "passé récent en pasado (acababa de + infinitivo)"
        # El infinitivo de una perífrasis lleva el nombre de la perífrasis
        if "Inf" in verbform and not cabeza_propia and tok.head.lemma_ in ("aller", "venir"):
            r = self.tiempo_verbal(tok.head, _profundidad + 1)
            if r and r[0] == tok.lemma_:
                return r
        return self.lema(tok), NOMBRE_SIMPLE.get(mt) if mt else None

    # --- forma conjugada y persona (para las flashcards de verbos) ------------------
    def grupo_verbal(self, tok):
        """Las palabras que forman el verbo de «tok» en la frase: auxiliares, participio,
        pronombre reflexivo o perífrasis («s'est rencontrés», «vais revoir», «venait de dire»).
        Devuelve (palabras ordenadas, la que lleva la persona, el verbo principal) o None."""
        tv = self.tiempo_verbal(tok)
        if not tv or not tv[1]:
            return None
        principal = tok
        # Solo se sube al verbo principal si es un participio (suis → venue);
        # en «sois honnête» la cabeza es un adjetivo y el verbo es «sois».
        if tok.dep_ in ("aux:tense", "aux:pass", "cop") and tok.head.i != tok.i \
                and self.tipo(tok.head) == "verb" and "Part" in tok.head.morph.get("VerbForm"):
            principal = tok.head
        if "Inf" in tok.morph.get("VerbForm") and tok.head.i != tok.i and tok.head.lemma_ in ("aller", "venir"):
            principal = tok.head
        auxs = sorted([c for c in principal.children
                       if c.dep_ in ("aux:tense", "aux:pass", "cop") and c.lemma_ in ("avoir", "être")],
                      key=lambda c: c.i)
        conjugado = auxs[0] if auxs else principal
        grupo = auxs + [principal]
        if principal.lemma_ not in ("être", "avoir") and self.reflexivo(principal):
            # pronominal: «s'est rencontrés», «me suis levée»
            grupo += [c for c in principal.children if norm(c.text) in PRONOMBRES_REFLEXIVOS and c.dep_ != "nsubj"][:1]
        # Perífrasis: «vais revoir», «venait de dire»
        infs = [c for c in principal.children if c.dep_ in ("xcomp", "ccomp") and "Inf" in c.morph.get("VerbForm")]
        if principal.lemma_ in ("aller", "venir") and infs and ("proche" in tv[1] or "récent" in tv[1]):
            inf = infs[0]
            prep = [g for g in inf.children if norm(g.text) in ("de", "d'")]
            grupo = [principal] + prep + [inf]
        return sorted(grupo, key=lambda t: t.i), conjugado, principal

    def conjugacion(self, tok):
        """(forma conjugada completa, persona) de un verbo: («suis venue», «je»), («vais revoir», «je»).
        None si la palabra no es una forma conjugada (infinitivo o participio sueltos)."""
        g = self.grupo_verbal(tok)
        if not g:
            return None
        grupo, conjugado, principal = g
        if len(grupo) == 1 and ("Inf" in conjugado.morph.get("VerbForm") or "Part" in conjugado.morph.get("VerbForm")):
            return None  # infinitivo o participio suelto: no hay persona
        forma = " ".join(t.text for t in grupo).replace("' ", "'")
        return forma, self.persona(conjugado, principal)

    def persona(self, conjugado, principal):
        sujeto = next((c for c in principal.children if c.dep_ in ("nsubj", "nsubj:pass", "expl:subj")), None)
        if sujeto is None and conjugado is not principal:
            sujeto = next((c for c in conjugado.children if c.dep_.startswith("nsubj")), None)
        if sujeto is not None:
            t = norm(sujeto.text)
            if t in ("je", "j'"):
                return "je"
            if t in ("tu", "il", "elle", "on", "nous", "vous", "ils", "elles"):
                return t
            if t in ("c'", "ce", "ça", "cela"):
                return "il/elle"
        # Sin pronombre sujeto: por la tabla de conjugación (o por spaCy)
        modo = self.modo_tiempo(conjugado, conjugado.lemma_ if conjugado is not principal else None)
        candidatos = [c for c in self.lex.get(norm(conjugado.text), []) if modo and (c[1], c[2]) == modo and c[3]]
        personas = sorted({c[3] for c in candidatos}, key=["1s", "2s", "3s", "1p", "2p", "3p"].index)
        nombres = {"1s": "je", "2s": "tu", "3s": "il/elle", "1p": "nous", "2p": "vous", "3p": "ils/elles"}
        if personas:
            return "/".join(nombres[p] for p in personas)
        per, num = (conjugado.morph.get("Person") or [None])[0], (conjugado.morph.get("Number") or [None])[0]
        if per and num:
            return nombres.get(f"{per}{'s' if num == 'Sing' else 'p'}")
        return None

    # --- tipo de palabra ------------------------------------------------------------
    def tipo(self, tok):
        texto = norm(tok.text)
        if texto in INTERJECCIONES:
            siguiente = tok.doc[tok.i + 1] if tok.i + 1 < len(tok.doc) else None
            aislada = siguiente is None or siguiente.is_punct
            if tok.pos_ == "INTJ" or (aislada and tok.pos_ in ("PROPN", "NOUN", "PRON", "ADJ", "ADV")):
                return "intj"
        if re.fullmatch(r"[A-ZÉÈ]{2,6}", tok.text):
            return "sigla"
        tipo = TIPOS.get(tok.pos_, tok.pos_.lower())
        if tipo == "verb" and self.lex and tok.lemma_ not in self.lemas_verbo:
            # spaCy a veces llama verbo a lo que no lo es (honnête; marre en «j'en ai marre»).
            candidatos = self.lex.get(texto, [])
            participio = any(c[1] == "participle" for c in candidatos)
            # Detrás de un auxiliar solo puede ir un participio («j'en ai marre»: marre no es verbo)
            con_auxiliar = any(c.dep_.startswith("aux") and c.lemma_ in ("avoir", "être") for c in tok.children)
            entrada = self.dic.get(tok.lemma_) or self.dic.get(texto) or {}
            otros = [p for p in entrada if p != "verb"]
            if not candidatos and otros:
                # No es ninguna forma verbal conocida y el diccionario dice otra cosa (honnête → adjetivo)
                return otros[0]
            if candidatos and ("Part" in tok.morph.get("VerbForm") or con_auxiliar) and not participio:
                # Detrás de un auxiliar sin ser participio: no es verbo (marre en «j'en ai marre»)
                return otros[0] if otros else "otra"
            # Si no hay pruebas en contra, se confía en spaCy
        # Forma conjugada justo después de un pronombre sujeto: es un verbo (tu continues).
        if tipo in ("adj", "noun") and texto in self.lex and tok.i > 0:
            previo = tok.doc[tok.i - 1]
            if norm(previo.text) in PRONOMBRES_SUJETO or (norm(previo.text) in ("ne", "n'") and tok.i > 1
                                                          and norm(tok.doc[tok.i - 2].text) in PRONOMBRES_SUJETO):
                return "verb"
        return tipo

    # --- expresiones ----------------------------------------------------------------
    def buscar_expresiones(self, doc, max_largo=6):
        """Expresiones del diccionario presentes en la frase, por texto o por forma base.
        Devuelve [(inicio, fin, expresión)] sin solapes, prefiriendo las más largas."""
        palabras = [t for t in doc if not t.is_punct and not t.is_space]
        encontradas = []
        for largo in range(max_largo, 1, -1):
            for i in range(len(palabras) - largo + 1):
                trozo = palabras[i:i + largo]
                texto = " ".join(norm(t.text) for t in trozo).replace("' ", "'")
                lemas = " ".join(t.lemma_.lower() for t in trozo)
                for candidata in (texto, lemas):
                    if candidata in self.expresiones:
                        ini, fin = trozo[0].i, trozo[-1].i
                        # «ça va m'énerver» no es «ça va» (¿qué tal?): aller lleva un infinitivo detrás
                        if any(t.lemma_ == "aller" and any("Inf" in c.morph.get("VerbForm") and c.i > fin
                                                          for c in t.children) for t in trozo):
                            break
                        if not any(not (fin < a or ini > b) for a, b, _ in encontradas):
                            encontradas.append((ini, fin, candidata))
                        break
        return sorted(encontradas)

    # --- traducción -----------------------------------------------------------------
    def traducir(self, tok):
        """(traducción, origen) de una palabra en su frase."""
        tipo = self.tipo(tok)
        tv = self.tiempo_verbal(tok)
        if tv:
            # Un verbo se busca siempre por su infinitivo, nunca por la forma conjugada
            # (si no, «est» de «s'est rencontrés» saldría como «Este», el punto cardinal).
            base = self.forma_base(tok)
            if base != tv[0]:  # pronominal: s'engager
                tr = self._buscar(base, "verb")
                if tr[0]:
                    return tr
                pronominal = self._pronominal_espanol(tv[0])
                if pronominal:
                    return pronominal, "traducción"
            return self._buscar(tv[0], "verb")
        tr = self._buscar(self.lema(tok), tipo)
        if tr[0]:
            return tr
        return self._buscar(norm(tok.text), tipo)

    def _pronominal_espanol(self, verbo):
        """Si Wiktionary no tiene «s'engager», busca entre las traducciones de «engager»
        una pronominal española (comprometerse)."""
        for datos in (self.dic.get(verbo) or {}).values():
            for t in datos.get("tr", []):
                if re.search(r"[aeií]rse\b", t):
                    return t
        return None

    def _buscar(self, clave, tipo):
        return self.traduccion(clave, clave, tipo)

    def traduccion(self, lema, texto, tipo):
        """La traducción más común: primero la de la acepción 1 del Wiktionary francés."""
        for clave in (lema, norm(lema), texto, lema.lower(), norm(texto)):
            entrada = self.dic.get(clave)
            if not entrada:
                continue
            candidatos = [entrada[tipo]] if tipo in entrada else []
            candidatos += [v for k, v in entrada.items() if k != tipo]
            for datos in candidatos:
                if datos.get("tr"):
                    return datos["tr"][0], "traducción"
            for datos in candidatos:
                if datos.get("sub"):
                    return datos["sub"][0], "subtítulos"
            for datos in candidatos:
                if datos.get("def"):
                    return limpiar_definicion(datos["def"][0]), "definición"
        return None, None


def limpiar_definicion(d):
    d = re.split(r"[;.]\s", d.strip())[0].strip().rstrip(".")
    return d[:80] + ("…" if len(d) > 80 else "")
