// Mikrofon → próbki Float32 do wątku głównego (tam zmniejszamy do 16 kHz i wysyłamy do Gemini Live).
class Capture extends AudioWorkletProcessor {
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch && ch.length) this.port.postMessage(ch.slice(0));
    return true;
  }
}
registerProcessor("jarvis-capture", Capture);
