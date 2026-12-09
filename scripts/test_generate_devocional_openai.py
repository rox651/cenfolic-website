import base64
import json
import subprocess
import unittest
from importlib.machinery import SourceFileLoader
from importlib.util import module_from_spec, spec_from_loader
from pathlib import Path
loader = SourceFileLoader("openai_tts", str(Path(__file__).with_name("generate-devocional-openai.py")))
tts = module_from_spec(spec_from_loader(loader.name, loader))
loader.exec_module(tts)
synthesize, encode, RATE, VOICE = tts.synthesize, tts.encode, tts.RATE, tts.VOICE

SCRIPT = "Llévame a la roca más alta que yo."
PCM = b"\0\0" * RATE
class Wire:
    def __init__(self, status="completed", audio=PCM, transcript=SCRIPT):
        self.events = iter([
            {"type":"session.created"},
            {"type":"response.output_audio.delta","delta":base64.b64encode(audio[:100]).decode()},
            {"type":"response.output_audio.delta","delta":base64.b64encode(audio[100:]).decode()},
            {"type":"response.output_audio_transcript.done","transcript":transcript},
            {"type":"response.done","response":{"status":status}},
        ])
    def send(self, value): self.sent = json.loads(value)
    def recv(self, **kw): return json.dumps(next(self.events))

class Tests(unittest.TestCase):
    def test_uses_full_realtime_model(self):
        self.assertEqual(tts.MODEL, "gpt-realtime-2.1")
    def test_complete_audio_is_playable(self):
        ws = Wire()
        pcm,_ = synthesize(ws,SCRIPT)
        self.assertEqual(pcm,PCM)
        self.assertEqual(ws.sent["response"]["audio"]["output"]["voice"],VOICE)
        subprocess.run(["ffmpeg","-nostdin","-v","error","-i","pipe:0","-f","null","-"],input=encode(pcm),check=True)
    def test_accepts_same_biblical_range_and_date_spelled_out(self):
        original = "12 de diciembre de 2026. Salmo 61:2–3."
        spoken = "Doce de diciembre de dos mil veintiséis. Salmo sesenta y uno, dos al tres."
        pcm, _ = synthesize(Wire(transcript=spoken),original)
        self.assertEqual(pcm,PCM)
    def test_rejects_wrong_verse_number(self):
        with self.assertRaises(tts.TranscriptMismatch):
            synthesize(Wire(transcript="Salmo sesenta y uno, dos al cuatro."), "Salmo 61:2–3.")
    def test_incomplete(self):
        with self.assertRaisesRegex(ValueError,"audio completo"): synthesize(Wire(status="incomplete"),SCRIPT)
    def test_empty(self):
        with self.assertRaisesRegex(ValueError,"audio completo"): synthesize(Wire(audio=b""),SCRIPT)
    def test_paraphrase(self):
        with self.assertRaisesRegex(ValueError,"no coincide"): synthesize(Wire(transcript="Sube a la roca."),SCRIPT)
if __name__ == "__main__": unittest.main()
