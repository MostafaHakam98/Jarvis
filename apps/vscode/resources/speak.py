"""Render installed eSpeak voices to a WAV; playback stays in the VS Code view."""
import ctypes
import ctypes.util
import io
import json
import sys
import wave

request = json.load(sys.stdin)
library = ctypes.util.find_library("espeak-ng") or ctypes.util.find_library("espeak")
if not library:
    raise RuntimeError("Install eSpeak NG for spoken replies, or enable a browser/system speech voice.")
engine = ctypes.CDLL(library)
engine.espeak_Initialize.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_char_p, ctypes.c_int]
rate = engine.espeak_Initialize(1, 0, None, 0)
if rate <= 0:
    raise RuntimeError("The system speech engine could not start.")
samples = bytearray()
callback_type = ctypes.CFUNCTYPE(ctypes.c_int, ctypes.POINTER(ctypes.c_short), ctypes.c_int, ctypes.c_void_p)

@callback_type
def collect(pcm, count, events):
    if pcm and count:
        samples.extend(ctypes.string_at(pcm, count * 2))
    return 0

engine.espeak_SetSynthCallback(collect)
language = (request.get("language") or "en").encode("utf-8")
engine.espeak_SetVoiceByName.argtypes = [ctypes.c_char_p]
if engine.espeak_SetVoiceByName(language) != 0:
    raise RuntimeError("No installed speech voice for " + language.decode())
text = request["text"].encode("utf-8")
engine.espeak_Synth.argtypes = [ctypes.c_void_p, ctypes.c_size_t, ctypes.c_uint, ctypes.c_int, ctypes.c_uint, ctypes.c_uint, ctypes.c_void_p, ctypes.c_void_p]
engine.espeak_Synth(text, len(text) + 1, 0, 0, 0, 1, None, None)
engine.espeak_Synchronize()
engine.espeak_Terminate()
output = io.BytesIO()
with wave.open(output, "wb") as wav:
    wav.setnchannels(1)
    wav.setsampwidth(2)
    wav.setframerate(rate)
    wav.writeframes(samples)
sys.stdout.buffer.write(output.getvalue())
