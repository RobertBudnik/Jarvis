"""Jarvis dzwoni – program na Macu Roberta.

Etap A: Jarvis mówi przypomnienie (nagranie) i się rozłącza.
Etap B (LIVE_CALLS=1): po odebraniu rozmowa na żywo z Gemini Live – Jarvis mówi przypomnienie i słucha
(„przesuń o 10 minut”, „co mam potem?”); błąd Live → nagranie jak w etapie A.

Loguje się na osobne konto Telegram („Jarvis”) i:
  • co 2 min wysyła botowi "ping" (Vercel wie, że Mac działa – inaczej przypomnienie idzie głosówką),
  • po poleceniu „📞 CALL …” od bota dzwoni do Roberta przez Telegram, odtwarza nagranie i się rozłącza,
  • nie odebrał → po 2 min drugi raz; dalej nic → raport "noanswer" (bot wysyła wtedy głosówkę na czat).

Instrukcja: caller/README.md. Uruchomienie: python3 caller.py
"""
from __future__ import annotations

import asyncio
import logging
import os
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import aiohttp

from pyrogram import Client, filters, idle
from pyrogram.types import Message
from pytgcalls import PyTgCalls
from pytgcalls import filters as call_filters
from pytgcalls.exceptions import CallBusy, CallDeclined, TimedOutAnswer
from pytgcalls.types import (CallConfig, ChatUpdate, Device, Direction, ExternalMedia, MediaStream, RecordStream,
                             StreamEnded, StreamFrames)
from pytgcalls.types.raw import AudioParameters

from audio import CALL_RATE
from live_call import LiveCall, LiveUnavailable
from protocol import CallCommand, parse_call, report, speech_text

HERE = Path(__file__).resolve().parent
log = logging.getLogger("jarvis-caller")

PING_SECONDS = 120        # puls; Vercel uznaje Maca za działającego przez 3 min od ostatniego pingu
RING_SECONDS = 45         # jak długo dzwoni jedna próba
RETRY_DELAY_SECONDS = 120 # przerwa przed drugą próbą
LEAD_SILENCE_MS = 1500    # cisza na początku – żeby pierwsze słowa nie uciekły przy odbieraniu
LIVE_AUDIO = AudioParameters(bitrate=CALL_RATE, channels=1)  # surowe ramki rozmowy: 48 kHz mono


def load_env(path: Path) -> None:
    """Prosty odczyt caller/.env (KLUCZ=wartość) – bez dodatkowych bibliotek."""
    if not path.exists():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.split(" #", 1)[0].strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


def need(name: str) -> str:
    value = os.environ.get(name, "").strip()
    if not value:
        sys.exit(f"Brak {name} w caller/.env – zobacz caller/README.md")
    return value


def prepare_audio(source: Path, out: Path) -> Path:
    """Nagranie → WAV 48 kHz mono z ciszą na początku i na końcu (ffmpeg)."""
    subprocess.run(
        ["ffmpeg", "-y", "-loglevel", "error", "-i", str(source),
         "-af", f"adelay={LEAD_SILENCE_MS}:all=1,apad=pad_dur=1", "-ac", "1", "-ar", "48000", str(out)],
        check=True,
    )
    return out


def say_to_file(text: str, out: Path) -> Path:
    """Gdy bot nie przysłał nagrania (błąd Gemini TTS) – polski głos systemowy macOS."""
    voice = os.environ.get("SAY_VOICE", "Zosia")
    subprocess.run(["say", "-v", voice, "-o", str(out), text], check=True)
    return out


class Caller:
    def __init__(self) -> None:
        self.bot = need("BOT_USERNAME").lstrip("@")
        self.robert = int(need("ROBERT_USER_ID"))
        self.app = Client("jarvis", api_id=int(need("API_ID")), api_hash=need("API_HASH"), workdir=str(HERE))
        self.calls = PyTgCalls(self.app)
        self.lock = asyncio.Lock()  # jedno połączenie naraz
        self.finished = asyncio.Event()  # nagranie się skończyło
        self.hung_up = asyncio.Event()   # Robert się rozłączył
        self.live: LiveCall | None = None
        # Etap B: rozmowa na żywo – tylko gdy wszystko ustawione (inaczej zachowanie z etapu A).
        self.jarvis_url = os.environ.get("JARVIS_URL", "").strip()
        self.caller_secret = os.environ.get("CALLER_SECRET", "").strip()
        self.live_enabled = os.environ.get("LIVE_CALLS") == "1" and bool(self.jarvis_url and self.caller_secret)

        @self.calls.on_update(call_filters.stream_end())
        async def _ended(_, update: StreamEnded) -> None:
            if update.chat_id == self.robert:
                self.finished.set()

        @self.calls.on_update(call_filters.chat_update(ChatUpdate.Status.LEFT_CALL))
        async def _hung_up(_, update: ChatUpdate) -> None:
            if update.chat_id == self.robert:
                self.hung_up.set()  # rozłączył się w trakcie – połączenie i tak było odebrane
                self.finished.set()

        @self.calls.on_update(call_filters.stream_frame(Direction.INCOMING, Device.MICROPHONE))
        async def _heard(_, update: StreamFrames) -> None:
            if self.live and update.chat_id == self.robert and update.frames:
                self.live.feed(update.frames[0].frame)  # rozmowa 1:1 – jeden nadawca

        @self.app.on_message(filters.chat(self.bot) & filters.incoming)
        async def _command(_, message: Message) -> None:
            cmd = parse_call(message.caption or message.text)
            if cmd:
                asyncio.create_task(self.handle(message, cmd))

    async def ping_loop(self) -> None:
        while True:
            try:
                sent = await self.app.send_message(self.bot, "ping")
                await sent.delete()  # webhook już go dostał – czat zostaje czysty
            except Exception as e:  # brak sieci itp. – spróbujemy za chwilę
                log.warning("ping nieudany: %s", e)
            await asyncio.sleep(PING_SECONDS)

    async def handle(self, message: Message, cmd: CallCommand) -> None:
        async with self.lock:
            if cmd.stale(time.time()):
                result, detail = "error", "przeterminowane (Mac był uśpiony?)"
            else:
                try:
                    result, detail = await self.call_with_retry(message, cmd)
                except Exception as e:
                    log.exception("połączenie %s nieudane", cmd.id)
                    result, detail = "error", f"{type(e).__name__}: {e}"
            log.info("połączenie %s: %s %s", cmd.id, result, detail)
            try:
                await self.app.send_message(self.bot, report(cmd.id, result, detail), reply_to_message_id=message.id)
            except Exception:
                log.exception("raport %s nie doszedł", cmd.id)

    async def call_with_retry(self, message: Message, cmd: CallCommand) -> tuple[str, str]:
        with tempfile.TemporaryDirectory() as tmp:
            tmpdir = Path(tmp)
            if message.voice:
                source = Path(await self.app.download_media(message, file_name=str(tmpdir / "voice.mp3")))
            else:
                source = say_to_file(speech_text(cmd.text), tmpdir / "say.aiff")
            audio = prepare_audio(source, tmpdir / "call.wav")
            for attempt in (1, 2):
                outcome = await self.ring_and_play(audio, cmd)
                if outcome:
                    return "ok", f"próba {attempt}, {outcome}"
                if attempt == 1:
                    await asyncio.sleep(RETRY_DELAY_SECONDS)
            return "noanswer", "2 próby"

    async def ring_and_play(self, audio: Path, cmd: CallCommand) -> str | None:
        """Dzwoni; po odebraniu rozmowa (etap B) albo nagranie, potem rozłącza. None = nie odebrał / odrzucił / zajęty."""
        self.finished.clear()
        self.hung_up.clear()
        stream = (MediaStream(ExternalMedia.AUDIO, LIVE_AUDIO) if self.live_enabled
                  else MediaStream(str(audio), video_flags=MediaStream.Flags.IGNORE))
        try:
            await self.calls.play(self.robert, stream, config=CallConfig(timeout=RING_SECONDS))
        except (TimedOutAnswer, CallDeclined, CallBusy) as e:
            log.info("nie odebrał: %s", type(e).__name__)
            return None
        try:
            outcome = await self.converse(audio, cmd) if self.live_enabled else await self.play_recording()
        finally:
            await asyncio.sleep(0.5)
            try:
                await self.calls.leave_call(self.robert)
            except Exception:
                pass  # Robert mógł się już rozłączyć
        return outcome

    async def play_recording(self) -> str:
        try:
            await asyncio.wait_for(self.finished.wait(), timeout=300)
        except asyncio.TimeoutError:
            log.warning("nagranie nie skończyło się w 5 min – rozłączam")
        return "nagranie"

    async def converse(self, audio: Path, cmd: CallCommand) -> str:
        """Etap B: most połączenie ↔ Gemini Live. Gdy Live nie ruszy – nagranie przypomnienia jak w etapie A."""
        async def send_frame(pcm48: bytes) -> None:
            await self.calls.send_frame(self.robert, Device.MICROPHONE, pcm48)

        try:
            await self.calls.record(self.robert, RecordStream(True, LIVE_AUDIO))
            self.live = LiveCall(jarvis_url=self.jarvis_url, secret=self.caller_secret, reminder=cmd.text,
                                 send_frame=send_frame, hung_up=self.hung_up)
            async with aiohttp.ClientSession() as http:
                return f"rozmowa ({await self.live.run(http)})"
        except LiveUnavailable as e:
            log.warning("rozmowa na żywo niedostępna (%s) – gram nagranie", e)
            if self.hung_up.is_set():
                return "rozłączył się"
            self.finished.clear()
            await self.calls.play(self.robert, MediaStream(str(audio), video_flags=MediaStream.Flags.IGNORE))
            return f"{await self.play_recording()} (Live: {str(e)[:80]})"
        finally:
            self.live = None

    async def run(self) -> None:
        await self.calls.start()  # uruchamia też klienta Telegram (pierwszy raz: numer + kod SMS)
        me = await self.app.get_me()
        print(f"✅ Zalogowano jako {me.first_name} – CALLER_CHAT_ID dla Vercela: {me.id}")
        print("🗣 Rozmowa na żywo (etap B): " + ("włączona" if self.live_enabled else "wyłączona – LIVE_CALLS=1, JARVIS_URL i CALLER_SECRET w .env"))
        await self.app.send_message(self.bot, "/start")  # bot może pisać tylko do kogoś, kto go uruchomił
        asyncio.create_task(self.ping_loop())
        await idle()


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    load_env(HERE / ".env")
    if not shutil.which("ffmpeg"):
        sys.exit("Brak ffmpeg – zainstaluj: brew install ffmpeg")
    asyncio.run(start())


async def start() -> None:
    await Caller().run()  # klienta tworzymy wewnątrz pętli asyncio (Pyrogram i PyTgCalls ją zapamiętują)


if __name__ == "__main__":
    main()
