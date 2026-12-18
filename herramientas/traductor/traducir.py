"""Traductor de frases francés → español para el análisis de episodios.
Solo necesita ctranslate2 y sentencepiece (sin PyTorch)."""
import os
import re

import ctranslate2
import sentencepiece as spm


class Traductor:
    def __init__(self, carpeta):
        self.modelo = ctranslate2.Translator(carpeta, device="cpu", inter_threads=1, intra_threads=os.cpu_count() or 2)
        self.origen = spm.SentencePieceProcessor(model_file=os.path.join(carpeta, "source.spm"))
        self.destino = spm.SentencePieceProcessor(model_file=os.path.join(carpeta, "target.spm"))

    def traducir(self, frases):
        if not frases:
            return []
        trozos = [self.origen.encode(f, out_type=str) + ["</s>"] for f in frases]
        res = self.modelo.translate_batch(trozos, beam_size=4, max_batch_size=64, max_decoding_length=256)
        return [self.destino.decode(r.hypotheses[0]) for r in res]

    def traducir_subtitulos(self, textos):
        """Traduce el texto de cada subtítulo. Si es un diálogo («- …» en cada línea) se traduce
        línea a línea; si no, las líneas son una sola frase partida y se traducen juntas."""
        piezas, mapa = [], []
        for i, texto in enumerate(textos):
            lineas = [l.strip() for l in texto.split("\n") if l.strip()]
            if not lineas:
                continue
            dialogo = len(lineas) > 1 and all(re.match(r"^[-–—]", l) for l in lineas)
            partes = [re.sub(r"^[-–—]\s*", "", l) for l in lineas] if dialogo else [" ".join(lineas)]
            for p in partes:
                mapa.append((i, dialogo))
                piezas.append(p)
        traducidas = self.traducir(piezas)
        salida = [[] for _ in textos]
        for (i, dialogo), t in zip(mapa, traducidas):
            salida[i].append(f"- {t}" if dialogo else t)
        return ["\n".join(s) for s in salida]
