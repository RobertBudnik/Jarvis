"""LiveCall na udawanym Vercelu i udawanym Gemini Live (aiohttp.web) – bez Telegrama i bez Google."""
import asyncio
import base64
import json
import sys
import unittest
from pathlib import Path

import aiohttp
from aiohttp import web

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from audio import FRAME_BYTES  # noqa: E402
from live_call import LiveCall, LiveUnavailable, parse_server_message  # noqa: E402

SECRET = "s3cret-0123456789abcdef"
JARVIS_AUDIO = base64.b64encode(b"\x10\x00" * 2400).decode()  # 100 ms dźwięku Jarvisa (24 kHz)


class FakeServers:
    """Vercel (/api/app) + Gemini Live (/ws) w jednym serwerze testowym."""

    def __init__(self, available=True):
        self.available = available
        self.received = []   # wiadomości od Maca do Gemini
        self.tools = []      # wywołania narzędzi w Vercelu
        self.query = None

    async def app_get(self, request):
        if request.headers.get("X-Jarvis-Caller") != SECRET:
            return web.json_response({"error": "unauthorized"}, status=401)
        self.query = dict(request.query)
        if not self.available:
            return web.json_response({"available": False, "reason": "brak modelu"})
        ws_url = str(request.url.with_path("/ws").with_query({})).replace("http", "ws", 1)
        return web.json_response({"available": True, "wsUrl": ws_url, "setup": {"setup": {"model": "models/x"}}})

    async def app_post(self, request):
        body = await request.json()
        self.tools.append(body)
        return web.json_response({"result": {"plan": "10:15 Kolokwium"}})

    async def ws(self, request):
        ws = web.WebSocketResponse()
        await ws.prepare(request)
        setup = await ws.receive_json()
        self.received.append(setup)
        await ws.send_json({"setupComplete": {}})
        start = await ws.receive_json()
        self.received.append(start)
        # Jarvis mówi przypomnienie, potem pyta o plan (narzędzie), potem żegna się i kończy rozmowę.
        await ws.send_json({"serverContent": {"modelTurn": {"parts": [{"inlineData": {"mimeType": "audio/pcm;rate=24000", "data": JARVIS_AUDIO}}]},
                                              "outputTranscription": {"text": "Kolokwium o 10:15."}}})
        await ws.send_json({"serverContent": {"inputTranscription": {"text": "co mam potem?"}}})
        await ws.send_json({"toolCall": {"functionCalls": [{"id": "t1", "name": "day_plan", "args": {"date": "2026-10-07"}}]}})
        self.received.append(await ws.receive_json())  # toolResponse (dźwięk mikrofonu też może przyjść)
        await ws.send_json({"toolCall": {"functionCalls": [{"id": "t2", "name": "end_call", "args": {}}]}})
        try:
            while True:
                self.received.append(await asyncio.wait_for(ws.receive_json(), timeout=5))
        except Exception:
            pass
        return ws

    async def start(self):
        app = web.Application()
        app.router.add_get("/api/app", self.app_get)
        app.router.add_post("/api/app", self.app_post)
        app.router.add_get("/ws", self.ws)
        self.runner = web.AppRunner(app)
        await self.runner.setup()
        site = web.TCPSite(self.runner, "127.0.0.1", 0)
        await site.start()
        port = site._server.sockets[0].getsockname()[1]
        return f"http://127.0.0.1:{port}"

    async def stop(self):
        await self.runner.cleanup()


class LiveCallTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.sent = []
        self.hung_up = asyncio.Event()

    async def send_frame(self, pcm):
        self.sent.append(pcm)

    def make(self, url):
        return LiveCall(jarvis_url=url, secret=SECRET, reminder="⏰ Przypomnienie\nKolokwium",
                        send_frame=self.send_frame, hung_up=self.hung_up)

    async def test_conversation_with_tools_and_end_call(self):
        srv = FakeServers()
        url = await srv.start()
        try:
            call = self.make(url)
            call.feed(b"\x00\x01" * 2400)  # 50 ms od Roberta (48 kHz) – jeszcze za mało na paczkę
            async with aiohttp.ClientSession() as http:
                reason = await asyncio.wait_for(call.run(http), timeout=15)
        finally:
            await srv.stop()
        self.assertEqual(reason, "koniec rozmowy")
        self.assertEqual(srv.query["call"], "⏰ Przypomnienie\nKolokwium")
        self.assertIn("clientContent", srv.received[1])
        self.assertEqual(srv.tools, [{"a": "tool", "name": "day_plan", "args": {"date": "2026-10-07"}}])
        responses = [m["toolResponse"]["functionResponses"][0] for m in srv.received if "toolResponse" in m]
        self.assertEqual(responses[0], {"id": "t1", "name": "day_plan", "response": {"result": {"plan": "10:15 Kolokwium"}}})
        self.assertEqual(responses[1]["name"], "end_call")
        # 100 ms dźwięku Jarvisa (24 kHz) → 10 ramek po 10 ms (48 kHz) wysłanych do połączenia
        self.assertEqual(len(self.sent), 10)
        self.assertTrue(all(len(f) == FRAME_BYTES for f in self.sent))
        self.assertIn("R: co mam potem?", call.transcript)

    async def test_unavailable_before_audio(self):
        srv = FakeServers(available=False)
        url = await srv.start()
        try:
            async with aiohttp.ClientSession() as http:
                with self.assertRaises(LiveUnavailable):
                    await self.make(url).run(http)
                bad = LiveCall(jarvis_url=url, secret="zly", reminder="x", send_frame=self.send_frame, hung_up=self.hung_up)
                with self.assertRaises(LiveUnavailable):
                    await bad.run(http)
        finally:
            await srv.stop()
        self.assertEqual(self.sent, [])

    async def test_hang_up_ends_call(self):
        srv = FakeServers()
        url = await srv.start()
        try:
            call = self.make(url)
            async with aiohttp.ClientSession() as http:
                task = asyncio.create_task(call.run(http))
                await asyncio.sleep(0.5)
                self.hung_up.set()
                reason = await asyncio.wait_for(task, timeout=5)
        finally:
            await srv.stop()
        self.assertIn(reason, ("Robert się rozłączył", "koniec rozmowy"))


class ParseTest(unittest.TestCase):
    def test_parse_server_message(self):
        e = parse_server_message({"serverContent": {"interrupted": True, "turnComplete": True}})
        self.assertTrue(e.interrupted and e.turn_complete)
        self.assertEqual(parse_server_message({"setupComplete": {}}).setup_complete, True)
        e = parse_server_message({"serverContent": {"modelTurn": {"parts": [{"text": "x"}, {"inlineData": {"mimeType": "audio/pcm;rate=24000", "data": "AAA="}}]}}})
        self.assertEqual(e.audio, [b"\x00\x00"])
        self.assertEqual(parse_server_message({"toolCall": {"functionCalls": [{"name": "weather"}]}}).tool_calls, [{"name": "weather"}])
        self.assertTrue(parse_server_message({"goAway": {"timeLeft": "5s"}}).go_away)


if __name__ == "__main__":
    unittest.main()
