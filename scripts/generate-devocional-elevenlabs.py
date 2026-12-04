#!/usr/bin/env python3
"""Locución de un devocional con ElevenLabs, sin publicar ni reemplazar el MP3 existente."""
import argparse
import datetime as dt
import os
from pathlib import Path
import re
import sys
import subprocess
import tempfile
import urllib.error
import urllib.parse
import urllib.request
from html.parser import HTMLParser
from zoneinfo import ZoneInfo
import json

VOICE = "J3JSkWXJwqClE1dIxQM9"  # Diego Narrative Clear Soft
MODEL = "eleven_v4"
FORMAT = "mp3_44100_128"
SETTINGS = {"stability": 0.5, "similarity_boost": 0.75}
BOOKS = r"Samuel|Reyes|Crónicas|Corintios|Tesalonicenses|Timoteo|Pedro|Juan"
ORDINALS = {"1": "Primera", "2": "Segunda", "3": "Tercera"}


def clean(text):
    text = text.replace("\r\n", "\n").replace("\r", "\n").replace("\u00a0", " ").replace("\u00ad", "")
    text = re.sub(r"\b([123])[ \t]+(" + BOOKS + r")\b",
                  lambda m: ORDINALS[m[1]] + " de " + m[2], text, flags=re.I)
    text = re.sub(r"\.?\s*\bpunto y seguido\b[ \t]*", ". ", text, flags=re.I)
    text = re.sub(r"\.?\s*\bpunto y aparte\b[ \t]*", ".\n\n", text, flags=re.I)
    text = re.sub(r"\.(?:[ \t]*\.)+(?!\.)", ".", text)
    text = re.sub(r"[ \t]+", " ", text)
    text = re.sub(r" *\n *", "\n", text)
    return re.sub(r"\n{3,}", "\n\n", text).strip()


class Page(HTMLParser):
    classes = {"devocional__versiculo": "verse", "devocional__contenido": "body",
               "devocional__accion-contenido": "action"}
    void = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link",
            "meta", "param", "source", "track", "wbr"}
    blocks = {"p", "li", "h2", "h3", "div", "blockquote", "cite", "br"}
    ignored = {"script", "style", "button", "nav", "svg", "audio"}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.stack = []
        self.parts = {k: [] for k in ("title", "verse", "body", "action")}

    def put(self, text):
        if any(tag in self.ignored for tag, _ in self.stack):
            return
        for _, key in reversed(self.stack):
            if key:
                self.parts[key].append(text)
                break

    def handle_starttag(self, tag, attrs):
        classes = dict(attrs).get("class") or ""
        key = "title" if tag == "h1" else next(
            (self.classes[c] for c in classes.split() if c in self.classes), None)
        if tag in self.blocks:
            self.put("\n" if tag in ("br", "cite") else "\n\n")
        if tag not in self.void:
            self.stack.append((tag, key))

    def handle_endtag(self, tag):
        for index in range(len(self.stack) - 1, -1, -1):
            if self.stack[index][0] == tag:
                if tag in self.blocks:
                    self.put("\n\n")
                del self.stack[index:]
                break

    def handle_data(self, data):
        self.put(re.sub(r"\s+", " ", data))


def from_page(source):
    page = Page()
    page.feed(source)
    page.close()
    title, verse, body, action = (clean("".join(page.parts[k])) for k in page.parts)
    if not (title and body):
        raise ValueError("No reconocí el título o el cuerpo del devocional; no se generó audio.")
    if "\n" in body:
        first, rest = body.split("\n", 1)
        if first.strip(" .:").casefold() == title.strip(" .:").casefold():
            body = rest.strip()
    return "\n\n".join(filter(None, [title, verse, body, "Punto de acción.\n\n" + action if action else ""]))


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, hdrs, newurl):
        return None


def request(req, timeout, cap):
    with urllib.request.build_opener(NoRedirect()).open(req, timeout=timeout) as response:
        data = response.read(cap + 1)
        if len(data) > cap or not data:
            raise ValueError("Respuesta vacía o demasiado grande.")
        return data, response.headers



def is_credit_exhausted(error):
    url = urllib.parse.urlsplit(error.url)
    if (url.scheme != "https" or url.netloc != "api.elevenlabs.io"
            or not url.path.startswith("/v1/text-to-speech/") or error.code not in (400, 401, 402, 403, 429)):
        return False
    try:
        payload = json.loads(error.read(16385))
    except (ValueError, OSError):
        return False
    detail = payload.get("detail") if isinstance(payload, dict) else None
    return isinstance(detail, dict) and detail.get("status") in ("quota_exceeded", "insufficient_credits")


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    source = cli.add_mutually_exclusive_group(required=True)
    source.add_argument("--date", help="Fecha YYYY-MM-DD o today (hora de Santiago), desde devocional.info")
    source.add_argument("--input", type=Path, help="Guion local UTF-8 (.txt), o - para entrada estandar; admite etiquetas de audio")
    cli.add_argument("--output", type=Path, help="Ruta del MP3; debe ser nueva")
    cli.add_argument("--dry-run", action="store_true", help="Cuenta el texto sin llamar a ElevenLabs ni escribir audio")
    cli.add_argument("--show-text", action="store_true", help="Muestra el guion en modo --dry-run")
    cli.add_argument("--max-credits", type=int, default=5000, help="Tope estimado por generación (por defecto: 5000)")
    a = cli.parse_args()
    if a.max_credits < 1 or (a.show_text and not a.dry_run):
        cli.error("--max-credits debe ser positivo; --show-text requiere --dry-run.")
    if not a.dry_run and (not a.output or a.output.suffix.lower() != ".mp3"):
        cli.error("Indica --output con extensión .mp3.")
    if not a.dry_run and (a.output.exists() or a.output.is_symlink()):
        raise ValueError("El archivo de salida ya existe. No se solicitó audio.")
    if a.date:
        day = (dt.datetime.now(ZoneInfo("America/Santiago")).date() if a.date == "today"
               else dt.date.fromisoformat(a.date))
        url = "https://devocional.info/" + day.isoformat() + ".html"
        proc = subprocess.run(
            ["curl", "--fail", "--silent", "--show-error", "--max-time", "15",
             "--max-filesize", "2000000", "--proto", "=https", url],
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False)
        if proc.returncode:
            raise ValueError("No pude leer devocional.info con curl (codigo " + str(proc.returncode)
                             + "); puedes usar --input con el guion local.")
        text = from_page(proc.stdout.decode("utf-8-sig"))
    else:
        raw_text = sys.stdin.buffer.read().decode("utf-8-sig") if str(a.input) == "-" else a.input.read_text(encoding="utf-8-sig")
        text = clean(raw_text)
    if not text:
        raise ValueError("El guion está vacío.")
    estimated = len(text)
    print(f"Modelo {MODEL}, voz Diego Narrative Clear Soft; {estimated} caracteres (~{estimated} créditos).", flush=True)
    if a.dry_run:
        if a.show_text:
            print(text)
        return
    if estimated > a.max_credits:
        raise ValueError("Supera el tope estimado de créditos. Revisa el guion antes de aumentarlo.")
    key = os.environ.get("ELEVENLABS_API_KEY", "").strip()
    if not key:
        raise ValueError("Falta la variable ELEVENLABS_API_KEY.")
    url = "https://api.elevenlabs.io/v1/text-to-speech/" + VOICE + "?output_format=" + FORMAT
    payload = {"text": text, "model_id": MODEL, "voice_settings": SETTINGS}
    req = urllib.request.Request(url, data=json.dumps(payload, ensure_ascii=False).encode(),
                                 headers={"xi-api-key": key, "Content-Type": "application/json",
                                          "Accept": "audio/mpeg"}, method="POST")
    audio, headers = request(req, 120, 100_000_000)
    if headers.get_content_type() not in {"audio/mpeg", "audio/mp3"}:
        raise ValueError("ElevenLabs no devolvió audio MP3.")
    a.output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=a.output.parent, prefix=".devocional-", delete=False) as temp:
        temporary = Path(temp.name)
        try:
            temp.write(audio)
            temp.close()
            os.link(temporary, a.output)  # Publica localmente de forma atómica, sin sobreescribir.
        finally:
            temporary.unlink(missing_ok=True)
    reported = headers.get("character-cost", "")
    if reported.isdecimal():
        print("Consumo informado por ElevenLabs:", reported, "créditos.")
    print("MP3 guardado en", a.output)


if __name__ == "__main__":
    try:
        main()
    except urllib.error.HTTPError as err:
        if is_credit_exhausted(err):
            print("ElevenLabs: creditos insuficientes.", file=sys.stderr)
            sys.exit(3)
        sys.exit(f"Solicitud rechazada (HTTP {err.code}). No se reintentó automáticamente.")
    except (OSError, ValueError) as err:
        sys.exit(str(err))
