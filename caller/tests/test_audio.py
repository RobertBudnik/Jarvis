import sys
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from audio import FRAME_BYTES, FrameQueue, Upsampler, call_to_gemini  # noqa: E402


def pcm(values):
    return np.array(values, dtype="<i2").tobytes()


def samples(b):
    return np.frombuffer(b, dtype="<i2").tolist()


class AudioTest(unittest.TestCase):
    def test_downsample_48_to_16(self):
        self.assertEqual(samples(call_to_gemini(pcm([3, 6, 9, 30000, 30000, 30000, -3, -3, -3]))), [6, 30000, -3])
        self.assertEqual(call_to_gemini(pcm([1, 2])), b"")  # niepełna trójka czeka (odrzucona)
        self.assertEqual(len(call_to_gemini(b"\x00" * FRAME_BYTES)), FRAME_BYTES // 3)

    def test_upsample_24_to_48_is_continuous_between_chunks(self):
        up = Upsampler()
        self.assertEqual(samples(up(pcm([100, 200]))), [100, 100, 150, 200])
        self.assertEqual(samples(up(pcm([400]))), [300, 400])  # pamięta 200 z poprzedniej paczki
        up.reset()
        self.assertEqual(samples(up(pcm([-32768]))), [-32768, -32768])
        self.assertEqual(up(b""), b"")

    def test_frame_queue_10ms(self):
        q = FrameQueue()
        q.push(b"\x01" * (FRAME_BYTES + 10))
        self.assertEqual(len(q.pop()), FRAME_BYTES)
        self.assertIsNone(q.pop())  # reszta czeka na dalszy dźwięk
        q.push(b"\x02" * FRAME_BYTES)
        q.clear()  # przerwanie – Jarvis milknie
        self.assertIsNone(q.pop())


if __name__ == "__main__":
    unittest.main()
