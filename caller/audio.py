"""Dźwięk między połączeniem Telegram a Gemini Live (etap B).

Telegram (py-tgcalls, ramki zewnętrzne): PCM 16 bit, mono, 48 kHz, ramki po 10 ms.
Gemini Live: wejście PCM 16 kHz, wyjście PCM 24 kHz (base64).
Proporcje są całkowite (48:16 = 3, 48:24 = 2), więc wystarcza prosta i szybka konwersja w numpy.
"""
from __future__ import annotations

import numpy as np

CALL_RATE = 48_000
GEMINI_IN_RATE = 16_000
GEMINI_OUT_RATE = 24_000
FRAME_MS = 10
FRAME_BYTES = CALL_RATE * 2 * FRAME_MS // 1000  # 960 B = 10 ms mono s16le @ 48 kHz


def call_to_gemini(pcm48: bytes) -> bytes:
    """48 kHz → 16 kHz: średnia z każdych 3 próbek (prosty filtr przed zmniejszeniem)."""
    x = np.frombuffer(pcm48[: len(pcm48) - len(pcm48) % 6], dtype="<i2")
    if not len(x):
        return b""
    y = x.reshape(-1, 3).astype(np.int32).mean(axis=1)
    return np.clip(np.round(y), -32768, 32767).astype("<i2").tobytes()


class Upsampler:
    """24 kHz → 48 kHz: interpolacja liniowa; pamięta ostatnią próbkę, żeby nie trzaskało między paczkami."""

    def __init__(self) -> None:
        self.last: int | None = None

    def reset(self) -> None:
        self.last = None

    def __call__(self, pcm24: bytes) -> bytes:
        x = np.frombuffer(pcm24[: len(pcm24) - len(pcm24) % 2], dtype="<i2").astype(np.int32)
        if not len(x):
            return b""
        prev = np.concatenate(([x[0] if self.last is None else self.last], x[:-1]))
        out = np.empty(len(x) * 2, dtype=np.int32)
        out[0::2] = (prev + x) // 2  # punkt pośrodku między poprzednią a bieżącą próbką
        out[1::2] = x
        self.last = int(x[-1])
        return out.astype("<i2").tobytes()


class FrameQueue:
    """Bufor dźwięku Jarvisa do wysłania w połączeniu – wydaje równe ramki po 10 ms."""

    def __init__(self) -> None:
        self.buf = bytearray()

    def push(self, pcm48: bytes) -> None:
        self.buf += pcm48

    def pop(self) -> bytes | None:
        if len(self.buf) < FRAME_BYTES:
            return None
        frame = bytes(self.buf[:FRAME_BYTES])
        del self.buf[:FRAME_BYTES]
        return frame

    def clear(self) -> None:
        """Robert przerwał Jarvisowi – wyrzucamy resztę jego wypowiedzi."""
        self.buf.clear()

    def __len__(self) -> int:
        return len(self.buf)
