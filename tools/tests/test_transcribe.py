"""Synthetic CLI checks. The fake ASR verifies wiring, not recognition accuracy."""
import base64
import fcntl
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
import wave

SCRIPT = Path(__file__).resolve().parents[2] / 'sender/scripts/transcribe-telegram-attachment.py'


@unittest.skipUnless(shutil.which('ffmpeg'), 'ffmpeg required for real decode tests')
class TranscriptionTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.audio = self.root / 'synthetic.wav'
        self.make_audio(1)
        self.model = self.root / 'model'
        self.model.mkdir()
        (self.model / 'weights').write_bytes(b'synthetic model fixture')
        self.manifest = self.root / 'manifest.json'
        self.manifest.write_text(json.dumps({'weights': hashlib.sha256((self.model / 'weights').read_bytes()).hexdigest()}))
        (self.root / 'numpy.py').write_text('import os\ndef memmap(path, **kw):\n return range(os.stat(path).st_size // 4)\n')
        (self.root / 'faster_whisper.py').write_text('''import os, socket, time
class WhisperModel:
 def __init__(self, path, **kw):
  assert kw['local_files_only'] is True
  assert os.path.isdir(path)
  assert os.environ['HF_HUB_OFFLINE'] == '1'
  try: socket.socket()
  except ValueError: pass
  else: raise AssertionError('network allowed')
 def transcribe(self, audio, **kw):
  time.sleep(float(os.environ.get('FIXTURE_DELAY', '0')))
  return [type('Segment', (), {'text': 'synthetic transcript'})()], None
''')

    def make_audio(self, seconds):
        with wave.open(str(self.audio), 'wb') as output:
            output.setnchannels(1)
            output.setsampwidth(1)
            output.setframerate(8000)
            output.writeframes(b'\x80' * (8000 * seconds))

    def run_cli(self, *extra, delay='0'):
        data = self.audio.read_bytes()
        command = [sys.executable, str(SCRIPT), str(self.audio), '--size-bytes', str(len(data)),
                   '--sha256', hashlib.sha256(data).hexdigest(), '--model', str(self.model),
                   '--manifest', str(self.manifest), *extra]
        result = subprocess.run(command, capture_output=True, timeout=30,
                                env=dict(os.environ, TMPDIR=str(self.root), PYTHONPATH=str(self.root), FIXTURE_DELAY=delay))
        return result.returncode, json.loads(result.stdout)

    def test_cli_success_real_decode_offline_engine_contract(self):
        code, result = self.run_cli()
        self.assertEqual(code, 0)
        self.assertEqual(result, {'ok': True, 'text': 'synthetic transcript', 'duration_seconds': 1.0})

    def test_materialized_ogg_reaches_cli(self):
        ogg = self.root / 'synthetic.ogg'
        subprocess.run(['ffmpeg', '-v', 'error', '-i', str(self.audio), str(ogg)], check=True)
        data = ogg.read_bytes()
        envelope = dict(data_base64=base64.b64encode(data).decode(), size_bytes=len(data),
                        sha256=hashlib.sha256(data).hexdigest(), mime_type='audio/ogg')
        result = subprocess.run([sys.executable, str(SCRIPT.with_name('materialize-telegram-attachment.py')),
                                 str(self.root)], input=json.dumps(envelope) + '\n', text=True,
                                capture_output=True, check=True)
        self.audio = Path(json.loads(result.stdout.splitlines()[-1])['path'])
        self.assertEqual(self.run_cli()[0], 0)

    def test_duration_exact_boundary_and_overflow(self):
        self.make_audio(1200)
        self.assertEqual(self.run_cli()[0], 0)
        self.make_audio(1201)
        self.assertEqual(self.run_cli()[1]['code'], 'decoded_duration_exceeded')

    def test_integrity_before_decode(self):
        self.assertEqual(self.run_cli('--sha256', '0' * 64)[1]['code'], 'attachment_integrity_mismatch')
        self.assertEqual(self.run_cli('--size-bytes', str(10 * 1024 * 1024 + 1))[1]['code'], 'attachment_too_large')

    def test_model_manifest_mismatch(self):
        (self.model / 'weights').write_bytes(b'changed')
        self.assertEqual(self.run_cli()[1]['code'], 'model_integrity_mismatch')

    def test_timeout_and_limits(self):
        self.assertEqual(self.run_cli('--timeout', '1', delay='5')[1]['code'], 'transcription_timeout')
        for argument in ('--timeout', '--max-duration'):
            self.assertEqual(self.run_cli(argument, '1201')[1]['code'], 'invalid_processing_limit')

    def test_concurrent_job_refused(self):
        with open(Path(tempfile.gettempdir()) / f'tg2dot-asr-{os.getuid()}.lock', 'w') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            self.assertEqual(self.run_cli()[1]['code'], 'transcription_busy')
