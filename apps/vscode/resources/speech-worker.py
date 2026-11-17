"""Warm local speech worker. Recordings are decoded in memory, never written to disk."""
import base64
import io
import json
import sys

from faster_whisper import WhisperModel

model = WhisperModel(sys.argv[1], device="cpu", compute_type="int8", download_root=sys.argv[2])
print(json.dumps({"ready": True}), flush=True)
for line in sys.stdin:
    try:
        request = json.loads(line)
        segments, info = model.transcribe(
            io.BytesIO(base64.b64decode(request["audio"])),
            language=request.get("language"), task="transcribe", beam_size=3,
            multilingual=True, vad_filter=True, initial_prompt=request.get("prompt"),
        )
        print(json.dumps({"text": "".join(segment.text for segment in segments), "language": info.language}), flush=True)
    except Exception as error:
        print(json.dumps({"error": str(error)}), flush=True)
