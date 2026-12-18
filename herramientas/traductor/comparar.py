"""Compara dos traductores abiertos francés → español (calidad y velocidad) y escribe un informe.
Se ejecuta en GitHub Actions: python comparar.py ../diccionario/frases_prueba.txt informe.md
"""
import sys, time, os
import ctranslate2, sentencepiece as spm, transformers

frases = [l.strip() for l in open(sys.argv[1], encoding="utf-8") if l.strip()]
episodio = (frases * 70)[:1300]  # tamaño de un episodio
salida = []

def medir(nombre, traducir):
    t0 = time.time(); r = traducir(frases); t_prueba = time.time() - t0
    t0 = time.time(); traducir(episodio); t_ep = time.time() - t0
    salida.append((nombre, r, t_ep))
    print(f"{nombre}: episodio de 1300 frases en {t_ep:.1f} s", flush=True)

# 1) OPUS-MT fr-es (Universidad de Helsinki), convertido a CTranslate2 int8
os.system("ct2-transformers-converter --model Helsinki-NLP/opus-mt-fr-es --output_dir opus-fr-es --quantization int8 --force > /dev/null")
tr = ctranslate2.Translator("opus-fr-es", device="cpu", inter_threads=1, intra_threads=os.cpu_count())
tok = transformers.AutoTokenizer.from_pretrained("Helsinki-NLP/opus-mt-fr-es")
def opus(lista):
    src = [tok.convert_ids_to_tokens(tok.encode(f)) for f in lista]
    res = tr.translate_batch(src, beam_size=4, max_batch_size=64)
    return [tok.decode(tok.convert_tokens_to_ids(r.hypotheses[0]), skip_special_tokens=True) for r in res]
medir("OPUS-MT fr-es (Helsinki)", opus)

# 2) NLLB-200 600M destilado (Meta), CTranslate2 int8
os.system("ct2-transformers-converter --model facebook/nllb-200-distilled-600M --output_dir nllb --quantization int8 --force > /dev/null")
tr2 = ctranslate2.Translator("nllb", device="cpu", inter_threads=1, intra_threads=os.cpu_count())
tok2 = transformers.AutoTokenizer.from_pretrained("facebook/nllb-200-distilled-600M", src_lang="fra_Latn")
def nllb(lista):
    src = [tok2.convert_ids_to_tokens(tok2.encode(f)) for f in lista]
    res = tr2.translate_batch(src, target_prefix=[["spa_Latn"]] * len(src), beam_size=4, max_batch_size=32)
    return [tok2.decode(tok2.convert_tokens_to_ids(r.hypotheses[0][1:]), skip_special_tokens=True) for r in res]
medir("NLLB-200 600M (Meta)", nllb)

with open(sys.argv[2], "w", encoding="utf-8") as f:
    f.write("# Comparación de traductores francés → español\n\n")
    for nombre, _, t in salida:
        f.write(f"- **{nombre}**: un episodio de 1.300 frases en {t:.0f} s\n")
    f.write("\n| Francés | " + " | ".join(n for n, _, _ in salida) + " |\n|" + " --- |" * (len(salida) + 1) + "\n")
    for i, fr in enumerate(frases):
        f.write(f"| {fr} | " + " | ".join(r[i] for _, r, _ in salida) + " |\n")
