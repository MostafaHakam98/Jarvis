"""WAV on stdin to Telegram-compatible OGG/Opus on stdout, entirely in memory."""
import io
import sys
from fractions import Fraction

import av

output = io.BytesIO()
with av.open(io.BytesIO(sys.stdin.buffer.read())) as source, av.open(output, mode="w", format="ogg") as target:
    stream = target.add_stream("libopus", rate=48000)
    stream.layout = "mono"
    stream.bit_rate = 32000
    stream.codec_context.format = "s16"
    resampler = av.AudioResampler(format="s16", layout="mono", rate=48000)
    samples = 0

    def encode(frame):
        global samples
        frame.pts = samples
        frame.time_base = Fraction(1, 48000)
        samples += frame.samples
        for packet in stream.encode(frame):
            target.mux(packet)

    for decoded in source.decode(audio=0):
        for frame in resampler.resample(decoded):
            encode(frame)
    for frame in resampler.resample(None):
        encode(frame)
    for packet in stream.encode(None):
        target.mux(packet)

sys.stdout.buffer.write(output.getvalue())
