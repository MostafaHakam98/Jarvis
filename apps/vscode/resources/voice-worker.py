"""Warm natural-voice worker (runs locally). English is read by Kokoro, a very natural voice, once it has been
downloaded in the background; until then, and for other languages, Piper reads. Mixed Arabic and English text is
split by script and each part is read by a native voice, so English terms inside Arabic sentences sound English."""
import base64
import hashlib
import importlib
import io
import json
import os
import re
import sys
import threading
import urllib.request
import wave

import numpy as np
from piper import PiperVoice

VOICES = {
    "en": "en/en_US/lessac/medium/en_US-lessac-medium",
    "ar": "ar/ar_JO/kareem/medium/ar_JO-kareem-medium",
    "fr": "fr/fr_FR/siwis/medium/fr_FR-siwis-medium",
    "de": "de/de_DE/thorsten/medium/de_DE-thorsten-medium",
    "es": "es/es_ES/davefx/medium/es_ES-davefx-medium",
}
SOURCE = "https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/"
# Kokoro-82M (Apache-2.0) as ONNX, pinned to a release and checked by hash. About 115 MB, downloaded once.
KOKORO_SOURCE = "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/"
KOKORO_FILES = {
    "kokoro-v1.0.int8.onnx": "6e742170d309016e5891a994e1ce1559c702a2ccd0075e67ef7157974f6406cb",
    "voices-v1.0.bin": "bca610b8308e8d99f32e6fe4197e7ec01679264efed0cac9140fe9c29f1fbf7d",
}
KOKORO_VOICES = ("af_heart", "af_bella", "bf_emma", "am_michael")
folder = sys.argv[1]
loaded = {}
kokoro = None
kokoro_started = False
output = threading.Lock()


def emit(message):
    with output:
        sys.stdout.write(json.dumps(message) + "\n")
        sys.stdout.flush()


def voice(language):
    if language not in loaded:
        path = VOICES[language]
        model = os.path.join(folder, os.path.basename(path) + ".onnx")
        for suffix in (".onnx.json", ".onnx"):
            target = model[: -len(".onnx")] + suffix
            if not os.path.exists(target):
                os.makedirs(folder, exist_ok=True)
                urllib.request.urlretrieve(SOURCE + path + suffix, target + ".part")
                os.replace(target + ".part", target)
        loaded[language] = PiperVoice.load(model)
    return loaded[language]


def fetch(name, digest):
    target = os.path.join(folder, name)
    if os.path.exists(target):
        return target
    os.makedirs(folder, exist_ok=True)
    partial = target + ".part"
    urllib.request.urlretrieve(KOKORO_SOURCE + name, partial)
    sha = hashlib.sha256()
    with open(partial, "rb") as handle:
        for block in iter(lambda: handle.read(1 << 20), b""):
            sha.update(block)
    if sha.hexdigest() != digest:
        os.remove(partial)
        raise ValueError(name + " did not match its expected checksum")
    os.replace(partial, target)
    return target


def prepare_kokoro():
    """Runs in the background: Piper keeps answering while Kokoro downloads and loads."""
    global kokoro
    try:
        importlib.invalidate_caches()
        from kokoro_onnx import Kokoro

        paths = [fetch(name, digest) for name, digest in KOKORO_FILES.items()]
        engine = Kokoro(paths[0], paths[1])
        engine.create("Ready.", voice=KOKORO_VOICES[0], speed=1.0, lang="en-us")
        kokoro = engine
        emit({"event": "hd", "ready": True})
    except Exception as error:  # Reported once; Piper keeps reading.
        emit({"event": "hd", "error": str(error)[-300:]})


ARABIC = re.compile(r"[؀-ۿݐ-ݿﭐ-﷿ﹰ-﻿]")
LATIN = re.compile(r"[A-Za-z]")


def parts(text, language):
    """[(language, text)]: Latin words inside an Arabic reply go to the English voice, and the reverse."""
    if language not in ("ar", "en"):
        return [(language, text)]
    runs = []
    for word in re.split(r"(\s+)", text):
        script = "ar" if ARABIC.search(word) else "en" if LATIN.search(word) else None
        if runs and (script is None or script == runs[-1][0]):
            runs[-1][1] += word
        else:
            runs.append([script or language, word])
    return [(lang, chunk) for lang, chunk in runs if chunk.strip()]


def speak(lang, chunk, request):
    """(float samples, rate) for one run of text."""
    name = request.get("voice") if request.get("voice") in KOKORO_VOICES else KOKORO_VOICES[0]
    if lang == "en" and request.get("hd") and kokoro is not None:
        samples, rate = kokoro.create(chunk, voice=name, speed=1.0, lang="en-gb" if name.startswith("b") else "en-us")
        return np.asarray(samples, dtype=np.float32), rate
    pieces, rate = [], None
    for piece in voice(lang).synthesize(chunk):
        rate = rate or piece.sample_rate
        pieces.append(resample(np.frombuffer(piece.audio_int16_bytes, dtype="<i2").astype(np.float32) / 32768, piece.sample_rate, rate))
    return (np.concatenate(pieces) if pieces else np.zeros(0, np.float32)), rate or 22050


def resample(samples, rate, target):
    """Linear resampling, so Kokoro (24 kHz) and Piper (22.05 kHz) parts join into one clip."""
    if rate == target or not len(samples):
        return samples
    count = int(round(len(samples) * target / rate))
    return np.interp(np.linspace(0, len(samples) - 1, count), np.arange(len(samples)), samples).astype(np.float32)


emit({"ready": True})
for line in sys.stdin:
    try:
        request = json.loads(line)
        if "warm" in request:  # Load voices ahead of the first reply. No answer, so replies stay in order.
            for lang in request["warm"]:
                if lang in VOICES:
                    try:
                        voice(lang)
                    except Exception as error:
                        emit({"event": "warm_error", "error": str(error)})
            continue
        if "prepare_hd" in request:  # Answered with an event, not a reply.
            if not kokoro_started:
                kokoro_started = True
                threading.Thread(target=prepare_kokoro, daemon=True).start()
            continue
        language = (request.get("language") or "en").split("-")[0].lower()
        if language not in VOICES:
            raise LookupError("No natural voice for " + language)
        audio, rate = [], None
        for lang, chunk in parts(request["text"], language):
            samples, chunk_rate = speak(lang, chunk, request)
            rate = rate or chunk_rate
            audio.append(resample(samples, chunk_rate, rate))
        pcm = (np.clip(np.concatenate(audio), -1, 1) * 32767).astype("<i2").tobytes() if audio else b""
        buffer = io.BytesIO()
        with wave.open(buffer, "wb") as wav:
            wav.setnchannels(1)
            wav.setsampwidth(2)
            wav.setframerate(rate or 22050)
            wav.writeframes(pcm)
        emit({"wav": base64.b64encode(buffer.getvalue()).decode()})
    except Exception as error:
        emit({"error": str(error)})
