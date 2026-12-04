import contextlib
from email.message import Message
import importlib.util
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from urllib.error import HTTPError

path = Path(__file__).with_name('generate-devocional-elevenlabs.py')
spec = importlib.util.spec_from_file_location('devocional_elevenlabs', path)
script = importlib.util.module_from_spec(spec)
spec.loader.exec_module(script)


class ElevenLabsScriptTests(unittest.TestCase):
    def test_normalizes_ordinals_and_dictated_punctuation(self):
        self.assertEqual(script.clean('  1 Samuel 3:15. Punto y aparte\r\n[short pause]  2 Reyes 5:1. '),
                         'Primera de Samuel 3:15.\n\n[short pause] Segunda de Reyes 5:1.')

    def test_extracts_title_verse_body_and_action_without_duplicate_or_controls(self):
        html = '''<h1>Mi devocional</h1><nav>Menú</nav>
        <blockquote class="devocional__versiculo">Confía.<cite>1 Juan 1:9</cite></blockquote>
        <div class="devocional__contenido"><p><strong>Mi devocional</strong></p>
        <p>Texto &amp; fe.<br>Otra línea.</p><button>Escuchar</button></div>
        <div class="devocional__accion-contenido"><p>Ora hoy.</p></div>'''
        result = script.from_page(html)
        self.assertEqual(result, 'Mi devocional\n\nConfía.\nPrimera de Juan 1:9\n\nTexto & fe.\nOtra línea.\n\nPunto de acción.\n\nOra hoy.')

    def test_dry_run_reports_length_without_key_api_or_output(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source, output = root / 'input.txt', root / 'audio.mp3'
            source.write_text('Hola.', encoding='utf-8')
            stdout = io.StringIO()
            with patch.object(script.sys, 'argv', [str(path), '--input', str(source), '--output', str(output), '--dry-run']), patch.dict(script.os.environ, {}, clear=True), patch.object(script, 'request') as request, contextlib.redirect_stdout(stdout):
                script.main()
            request.assert_not_called()
            self.assertFalse(output.exists())
            self.assertIn('5 caracteres', stdout.getvalue())

    def test_sends_yorman_v4_settings_and_saves_mp3_using_mock(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source, output = root / 'input.txt', root / 'audio.mp3'
            source.write_text('[cheerful] Hola.', encoding='utf-8')
            audio = b'ID3-test-audio'
            headers = Message()
            headers['Content-Type'] = 'audio/mpeg'
            headers['character-cost'] = '16'
            with patch.object(script.sys, 'argv', [str(path), '--input', str(source), '--output', str(output)]), patch.dict(script.os.environ, {'ELEVENLABS_API_KEY': 'test-only'}, clear=True), patch.object(script, 'request', return_value=(audio, headers)) as request, contextlib.redirect_stdout(io.StringIO()) as stdout:
                script.main()
            request.assert_called_once()
            req = request.call_args.args[0]
            self.assertEqual(req.get_method(), 'POST')
            self.assertEqual(req.full_url, 'https://api.elevenlabs.io/v1/text-to-speech/VVBVYefvg7r5n2yHrobQ?output_format=mp3_44100_128')
            self.assertEqual(json.loads(req.data), {'text': '[cheerful] Hola.', 'model_id': 'eleven_v4', 'voice_settings': {'stability': 0.0, 'similarity_boost': 0.75}})
            self.assertEqual(output.read_bytes(), audio)
            self.assertIn('16 créditos', stdout.getvalue())

    @staticmethod
    def provider_error(code, body, url='https://api.elevenlabs.io/v1/text-to-speech/test'):
        if not isinstance(body, bytes):
            body = json.dumps(body).encode()
        return HTTPError(url, code, 'mocked', Message(), io.BytesIO(body))

    def test_exact_structured_credit_exhaustion(self):
        for code in (400, 401):
            with self.subTest(code=code):
                self.assertTrue(script.is_credit_exhausted(self.provider_error(code, {'detail': {'status': 'quota_exceeded'}})))

    def test_other_provider_failures_do_not_trigger_fallback(self):
        for code, body in (
            (401, {'detail': {'status': 'invalid_api_key'}}),
            (403, {'detail': {'status': 'missing_permissions'}}),
            (429, {'detail': {'status': 'rate_limited'}}),
            (500, {'detail': {'status': 'quota_exceeded'}}),
            (429, b'quota_exceeded'),
            (401, {'detail': {'status': 'invalid_api_key', 'message': 'quota_exceeded'}}),
        ):
            with self.subTest(code=code, body=body):
                self.assertFalse(script.is_credit_exhausted(self.provider_error(code, body)))
        self.assertFalse(script.is_credit_exhausted(self.provider_error(
            401, {'detail': {'status': 'quota_exceeded'}}, 'https://devocional.info/foo')))
