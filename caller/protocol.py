"""Format wiadomości między botem Jarvisa a programem na Macu (lustro jarvis/lib/caller.ts).

Bot → konto Jarvisa: głosówka (albo tekst) z podpisem
    📞 CALL <id> <ważne do, sekundy od 1970>
    <treść przypomnienia>
Konto Jarvisa → bot: "ping" (puls) oraz "call <id> ok|noanswer|error [szczegóły]"
wysłane jako odpowiedź na polecenie.
"""
from __future__ import annotations

import re
from dataclasses import dataclass

HEADER = re.compile(r"^📞 CALL ([a-z0-9]{4,20}) (\d{9,11})$")
RESULTS = ("ok", "noanswer", "error")


@dataclass(frozen=True)
class CallCommand:
    id: str
    until: int  # sekundy od 1970 (UTC)
    text: str

    def stale(self, now: float) -> bool:
        """Polecenie przeterminowane (np. Mac był uśpiony) – nie dzwonimy z opóźnieniem."""
        return now > self.until


def parse_call(caption: str | None) -> CallCommand | None:
    first, _, rest = (caption or "").partition("\n")
    m = HEADER.match(first.strip())
    if not m:
        return None
    return CallCommand(id=m.group(1), until=int(m.group(2)), text=rest.strip())


def report(call_id: str, result: str, detail: str = "") -> str:
    if result not in RESULTS:
        raise ValueError(f"nieznany wynik: {result}")
    detail = " ".join(detail.split())[:150]
    return f"call {call_id} {result}" + (f" {detail}" if detail else "")


def speech_text(text: str) -> str:
    """Tekst przypomnienia do przeczytania głosem systemowym (gdy bot nie przysłał nagrania)."""
    lines = [ln.strip() for ln in text.splitlines() if ln.strip()]
    if lines and lines[0].startswith("⏰"):
        lines[0] = lines[0].lstrip("⏰ ").strip()
    return ". ".join(lines) or "Przypomnienie od Jarvisa."
