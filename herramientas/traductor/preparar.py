"""Prepara el traductor de frases francés → español (OPUS-MT fr-es, Universidad de Helsinki, Apache-2.0).

Lo convierte a CTranslate2 (int8, rápido en CPU) usando SOLO la versión safetensors del modelo
(formato que no ejecuta código al abrirse) y lo empaqueta en traductor-fr-es.tar.gz.
Después comprueba que la traducción con sentencepiece directo (lo que usa el análisis, sin PyTorch)
da lo mismo que la de referencia con transformers.

Uso (GitHub Actions): python preparar.py ../diccionario/frases_prueba.txt informe.md
"""
import os, sys, tarfile, time
from huggingface_hub import HfApi

REPO = "Helsinki-NLP/opus-mt-fr-es"


def version_segura(repo):
    api = HfApi()
    refs = ["main"] + [r.ref for r in api.list_repo_refs(repo, include_pull_requests=True).pull_requests]
    for ref in refs:
        if "model.safetensors" in api.list_repo_files(repo, revision=ref):
            return ref
    sys.exit(f"{repo}: no hay versión safetensors; no se abre el formato antiguo")


rev = version_segura(REPO)
print(f"Uso {REPO} en la versión {rev} (safetensors)", flush=True)
assert os.system(f"ct2-transformers-converter --model {REPO} --revision {rev} --output_dir traductor-fr-es "
                 f"--quantization int8 --copy_files source.spm target.spm --force") == 0

# Prueba con el mismo código que usará el análisis
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from traducir import Traductor  # noqa: E402

frases = [l.strip() for l in open(sys.argv[1], encoding="utf-8") if l.strip()]
tr = Traductor("traductor-fr-es")
t0 = time.time()
resultado = tr.traducir(frases)
t = time.time() - t0

# Referencia con transformers, para comprobar que la tokenización es la misma
import ctranslate2, transformers  # noqa: E402
tok = transformers.AutoTokenizer.from_pretrained(REPO, revision=rev)
ct = ctranslate2.Translator("traductor-fr-es", device="cpu")
ref = [tok.decode(tok.convert_tokens_to_ids(r.hypotheses[0]), skip_special_tokens=True)
       for r in ct.translate_batch([tok.convert_ids_to_tokens(tok.encode(f)) for f in frases], beam_size=4)]
iguales = sum(a.strip() == b.strip() for a, b in zip(resultado, ref))

with tarfile.open("traductor-fr-es.tar.gz", "w:gz") as tar:
    tar.add("traductor-fr-es", arcname="traductor-fr-es")

with open(sys.argv[2], "w", encoding="utf-8") as f:
    f.write(f"# Traductor de frases (OPUS-MT fr-es, versión {rev})\n\n")
    f.write(f"- {len(frases)} frases en {t:.1f} s\n- Coincide con la referencia en {iguales} de {len(frases)}\n")
    f.write(f"- Tamaño del paquete: {os.path.getsize('traductor-fr-es.tar.gz') / 1e6:.0f} MB\n\n")
    f.write("| Francés | Español |\n| --- | --- |\n")
    for a, b in zip(frases, resultado):
        f.write(f"| {a} | {b} |\n")
print(f"Coinciden {iguales}/{len(frases)}", flush=True)
if iguales < len(frases) - 1:
    sys.exit("La traducción del análisis no coincide con la de referencia")
