"""Rozmowa z Jarvisem w połączeniu Telegram (etap B) – most: połączenie ↔ Gemini Live.

Konfigurację (jednorazowy token, prompt, narzędzia) daje Vercel: GET /api/app?a=live&call=<przypomnienie>,
narzędzia (kalendarz, pogoda, research) też wykonuje Vercel: POST /api/app {a:"tool"}. Oba z nagłówkiem
X-Jarvis-Caller = CALLER_SECRET – klucz Gemini zostaje w Vercelu. Narzędzie end_call obsługujemy tu.
Format wiadomości Live – ten sam co w aplikacji (jarvis/app/live.js).
"""
from __future__ import annotations

import asyncio
import base64
import json
import logging
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field

import aiohttp

from audio import FRAME_MS, FrameQueue, Upsampler, call_to_gemini

log = logging.getLogger("jarvis-caller")

SILENCE_SECONDS = 45      # tyle ciszy (bez mowy z obu stron) kończy rozmowę – jak w aplikacji
MAX_SECONDS = 10 * 60     # twardy limit jednej rozmowy
MIC_CHUNK_BYTES = 3_200   # 100 ms dźwięku Roberta (16 kHz) na jedną wiadomość do Gemini
START_TEXT = "(Robert odebrał telefon – zaczynaj.)"


class LiveUnavailable(Exception):
    """Nie udało się zacząć rozmowy (brak modelu, tokenu, połączenia) – wtedy gramy nagranie jak w etapie A."""


@dataclass
class ServerEvent:
    setup_complete: bool = False
    audio: list[bytes] = field(default_factory=list)
    interrupted: bool = False
    turn_complete: bool = False
    heard: str = ""
    said: str = ""
    tool_calls: list[dict] = field(default_factory=list)
    go_away: bool = False


def parse_server_message(m: dict) -> ServerEvent:
    """Jedna wiadomość od Gemini Live → to, co nas interesuje."""
    e = ServerEvent(setup_complete="setupComplete" in m, go_away="goAway" in m)
    sc = m.get("serverContent") or {}
    e.interrupted = bool(sc.get("interrupted"))
    e.turn_complete = bool(sc.get("turnComplete"))
    for part in (sc.get("modelTurn") or {}).get("parts") or []:
        data = (part.get("inlineData") or {})
        if data.get("data") and "audio" in (data.get("mimeType") or "audio/pcm"):
            e.audio.append(base64.b64decode(data["data"]))
    e.heard = (sc.get("inputTranscription") or {}).get("text", "")
    e.said = (sc.get("outputTranscription") or {}).get("text", "")
    e.tool_calls = list((m.get("toolCall") or {}).get("functionCalls") or [])
    return e


def realtime_audio(pcm16k: bytes) -> dict:
    return {"realtimeInput": {"audio": {"data": base64.b64encode(pcm16k).decode(), "mimeType": "audio/pcm;rate=16000"}}}


def start_turn() -> dict:
    return {"clientContent": {"turns": [{"role": "user", "parts": [{"text": START_TEXT}]}], "turnComplete": True}}


class LiveCall:
    """Jedna rozmowa. `send_frame(pcm48)` wysyła 10 ms dźwięku do połączenia; `hung_up` = Robert się rozłączył."""

    def __init__(self, *, jarvis_url: str, secret: str, reminder: str,
                 send_frame: Callable[[bytes], Awaitable[None]], hung_up: asyncio.Event) -> None:
        self.url = jarvis_url.rstrip("/") + "/api/app"
        self.headers = {"X-Jarvis-Caller": secret}
        self.reminder = reminder
        self.send_frame = send_frame
        self.hung_up = hung_up
        self.out = FrameQueue()
        self.upsample = Upsampler()
        self.mic = bytearray()
        self.mic_ready = asyncio.Event()
        self.ending = False
        self.last_activity = time.monotonic()
        self.last_audio = 0.0
        self.transcript: list[str] = []

    def feed(self, pcm48: bytes) -> None:
        """Dźwięk od Roberta (z połączenia, 48 kHz) – wołane z handlera py-tgcalls."""
        self.mic += call_to_gemini(pcm48)
        if len(self.mic) >= MIC_CHUNK_BYTES:
            self.mic_ready.set()

    async def run(self, http: aiohttp.ClientSession) -> str:
        """Prowadzi rozmowę do końca. LiveUnavailable = nic jeszcze nie zostało powiedziane."""
        cfg = await self._config(http)
        try:
            ws = await http.ws_connect(cfg["wsUrl"], heartbeat=30, max_msg_size=0)
        except Exception as e:
            raise LiveUnavailable(f"WebSocket: {e}") from e
        async with ws:
            await ws.send_json(cfg["setup"])
            try:
                await asyncio.wait_for(self._wait_setup(ws), timeout=10)
            except Exception as e:
                raise LiveUnavailable(f"setup: {e}") from e
            await ws.send_json(start_turn())
            self.last_activity = time.monotonic()
            tasks = [asyncio.create_task(t) for t in (self._receive(ws, http), self._send_mic(ws), self._pace())]
            reason = await self._watch()
            for t in tasks:
                t.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
        log.info("rozmowa zakończona: %s | %s", reason, " / ".join(self.transcript)[-500:])
        return reason

    async def _config(self, http: aiohttp.ClientSession) -> dict:
        try:
            async with http.get(self.url, params={"a": "live", "call": self.reminder}, headers=self.headers,
                                timeout=aiohttp.ClientTimeout(total=15)) as r:
                cfg = await r.json(content_type=None)
                if r.status != 200:
                    raise LiveUnavailable(f"Vercel HTTP {r.status}: {cfg.get('error') if isinstance(cfg, dict) else ''}")
        except LiveUnavailable:
            raise
        except Exception as e:
            raise LiveUnavailable(f"Vercel: {e}") from e
        if not cfg.get("available"):
            raise LiveUnavailable(cfg.get("reason") or "rozmowa na żywo niedostępna")
        return cfg

    async def _wait_setup(self, ws: aiohttp.ClientWebSocketResponse) -> None:
        async for msg in ws:
            if msg.type in (aiohttp.WSMsgType.TEXT, aiohttp.WSMsgType.BINARY):
                if parse_server_message(json.loads(msg.data)).setup_complete:
                    return
            else:
                break
        raise ConnectionError(f"Google zamknął połączenie (kod {ws.close_code})")

    async def _receive(self, ws: aiohttp.ClientWebSocketResponse, http: aiohttp.ClientSession) -> None:
        async for msg in ws:
            if msg.type not in (aiohttp.WSMsgType.TEXT, aiohttp.WSMsgType.BINARY):
                break
            e = parse_server_message(json.loads(msg.data))
            if e.interrupted:
                self.out.clear()  # Robert zaczął mówić – Jarvis milknie od razu
                self.upsample.reset()
            for chunk in e.audio:
                self.out.push(self.upsample(chunk))
                self.last_activity = self.last_audio = time.monotonic()
            if e.heard.strip():
                self.last_activity = time.monotonic()
                self.transcript.append(f"R: {e.heard.strip()}")
            if e.said.strip():
                self.transcript.append(f"J: {e.said.strip()}")
            if e.tool_calls:
                self.last_activity = time.monotonic()
                await ws.send_json({"toolResponse": {"functionResponses": [await self._tool(c, http) for c in e.tool_calls]}})
            if e.go_away:
                log.info("Google kończy sesję – rozmowa dobiegnie końca")
        self.ending = True  # Google zamknął połączenie

    async def _tool(self, call: dict, http: aiohttp.ClientSession) -> dict:
        name, args = str(call.get("name")), call.get("args") or {}
        if name == "end_call":
            self.ending = True
            result: dict = {"ok": True}
        else:
            try:
                async with http.post(self.url, json={"a": "tool", "name": name, "args": args}, headers=self.headers,
                                     timeout=aiohttp.ClientTimeout(total=20)) as r:
                    data = await r.json(content_type=None)
                    result = data.get("result") if r.status == 200 and isinstance(data, dict) else {"ok": False, "reason": str(data)[:200]}
            except Exception as e:
                result = {"ok": False, "reason": f"{type(e).__name__}: {e}"}
        log.info("narzędzie %s %s → %s", name, json.dumps(args, ensure_ascii=False)[:200], json.dumps(result, ensure_ascii=False)[:200])
        return {"id": call.get("id"), "name": name, "response": {"result": result}}

    async def _send_mic(self, ws: aiohttp.ClientWebSocketResponse) -> None:
        while True:
            await self.mic_ready.wait()
            self.mic_ready.clear()
            chunk, self.mic = bytes(self.mic), bytearray()
            if chunk:
                await ws.send_json(realtime_audio(chunk))

    async def _pace(self) -> None:
        """Ramki po 10 ms w tempie czasu rzeczywistego (jak w przykładzie frame_sending z py-tgcalls)."""
        step = FRAME_MS / 1000
        loop = asyncio.get_running_loop()
        next_at = loop.time()
        while True:
            frame = self.out.pop()
            if frame:
                try:
                    await self.send_frame(frame)
                except Exception as e:  # połączenie już nie istnieje (np. Robert się rozłączył)
                    log.info("wysyłanie dźwięku przerwane: %s", type(e).__name__)
                    self.hung_up.set()
                    return
            next_at += step
            delay = next_at - loop.time()
            if delay < -0.1:  # spóźniliśmy się (np. przycięcie systemu) – nie nadrabiamy na siłę
                next_at = loop.time()
                delay = 0
            await asyncio.sleep(max(0.0, delay))

    async def _watch(self) -> str:
        started = time.monotonic()
        while True:
            await asyncio.sleep(0.25)
            now = time.monotonic()
            if self.hung_up.is_set():
                return "Robert się rozłączył"
            if self.ending and len(self.out) == 0 and now - self.last_audio > 1.5:
                await asyncio.sleep(0.6)  # pożegnanie mogło przyjść tuż po end_call – niech wybrzmi
                return "koniec rozmowy"
            if now - self.last_activity > SILENCE_SECONDS and len(self.out) == 0:
                return "cisza"
            if now - started > MAX_SECONDS:
                return "limit 10 min"
