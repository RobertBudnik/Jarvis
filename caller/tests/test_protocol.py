import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from protocol import parse_call, report, speech_text  # noqa: E402


class ProtocolTest(unittest.TestCase):
    def test_parse_call(self):
        cmd = parse_call("📞 CALL abc123 1791367200\n⏰ Przypomnienie (za 15 min, o 10:15)\nKolokwium")
        self.assertEqual(cmd.id, "abc123")
        self.assertEqual(cmd.until, 1791367200)
        self.assertEqual(cmd.text, "⏰ Przypomnienie (za 15 min, o 10:15)\nKolokwium")
        self.assertFalse(cmd.stale(1791367199))
        self.assertTrue(cmd.stale(1791367201))

    def test_not_a_command(self):
        self.assertIsNone(parse_call(None))
        self.assertIsNone(parse_call("ping"))
        self.assertIsNone(parse_call("📞 CALL ABC 123"))
        self.assertIsNone(parse_call("⏰ Przypomnienie\n📞 CALL abc123 1791367200"))

    def test_report(self):
        self.assertEqual(report("abc123", "ok"), "call abc123 ok")
        self.assertEqual(report("abc123", "noanswer", "2  próby\n"), "call abc123 noanswer 2 próby")
        with self.assertRaises(ValueError):
            report("abc123", "maybe")

    def test_speech_text(self):
        self.assertEqual(speech_text("⏰ Przypomnienie (o 10:15)\nKolokwium"), "Przypomnienie (o 10:15). Kolokwium")
        self.assertEqual(speech_text(""), "Przypomnienie od Jarvisa.")


if __name__ == "__main__":
    unittest.main()
