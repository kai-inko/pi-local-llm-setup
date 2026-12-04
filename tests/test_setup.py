from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import subprocess
import tempfile
from threading import Thread
import unittest

ROOT = Path(__file__).resolve().parents[1]

class Setup(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.agent = self.root / 'agent'
        self.env = {**os.environ, 'PI_CODING_AGENT_DIR': str(self.agent), 'PI_SETUP_STATE': str(self.root / 'state')}

    def invoke(self, script, *args):
        return subprocess.run(['bash', str(ROOT/script), *args], env=self.env, capture_output=True, text=True)

    def test_plan_creates_no_installation_files(self):
        p = self.invoke('install.sh', '--all', '--dry-run')
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertIn('skills', p.stdout)
        self.assertFalse(self.agent.exists())
        self.assertFalse((self.root/'state').exists())

    def test_unsafe_model_url_never_writes_configuration(self):
        p = self.invoke('configure-model.sh', '--base-url', 'http://remote.example/v1', '--model', 'test')
        self.assertNotEqual(p.returncode, 0)
        self.assertIn('HTTPS', p.stderr)
        self.assertFalse(self.agent.exists())

    def test_model_merge_repeat_and_restore(self):
        self.agent.mkdir()
        models = self.agent/'models.json'
        original = '{"providers":{"existing":{}}}\n'
        models.write_text(original)
        args = ('--base-url', 'http://127.0.0.1:8080/v1', '--model', 'test', '--api-key-env', 'TEST_TOKEN', '--no-probe')
        for _ in range(2):
            p = self.invoke('configure-model.sh', *args)
            self.assertEqual(p.returncode, 0, p.stderr)
        providers = json.loads(models.read_text())['providers']
        self.assertEqual(providers['existing'], {})
        self.assertEqual(providers['local']['apiKey'], '$TEST_TOKEN')
        p = self.invoke('uninstall.sh', '--yes')
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertEqual(models.read_text().replace('\r\n','\n'), original)

    def test_loopback_model_discovery_stream_and_function_protocol(self):
        class Handler(BaseHTTPRequestHandler):
            def reply(self, raw, content_type='application/json'):
                self.send_response(200)
                self.send_header('Content-Type', content_type)
                self.end_headers()
                self.wfile.write(raw)
            def do_GET(self):
                self.reply(b'{"object":"list","data":[{"id":"fixture","object":"model"}]}')
            def do_POST(self):
                request = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                if request.get('stream'):
                    self.reply(b'data: {"choices":[{"delta":{"content":"OK"}}]}\n\ndata: [DONE]\n\n', 'text/event-stream')
                elif request.get('tools') and request.get('tool_choice') == 'required':
                    self.reply(json.dumps({'choices':[{'message':{'tool_calls':[{'function':{'name':'echo_fixture','arguments':'{"value":"pi-test"}'}}]}}]}).encode())
                else:
                    self.reply(b'{"choices":[{"message":{"role":"assistant","content":"OK"}}]}')
            def log_message(self, *args):
                pass
        with ThreadingHTTPServer(('127.0.0.1',0),Handler) as server:
            worker = Thread(target=server.serve_forever, daemon=True)
            worker.start()
            try:
                args = ('--base-url', f'http://127.0.0.1:{server.server_port}/v1')
                result = self.invoke('configure-model.sh', *args, '--list-models')
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(json.loads(result.stdout), ['fixture'])
                self.assertFalse(self.agent.exists())
                result = self.invoke('configure-model.sh', *args, '--model', 'fixture', '--probe-tools')
                self.assertEqual(result.returncode,0,result.stderr)
                self.assertIn('Synthetic function call passed', result.stdout)
            finally:
                server.shutdown()
                worker.join()

    def test_uninstall_does_not_overwrite_later_user_edit(self):
        p = self.invoke('configure-model.sh', '--base-url', 'http://localhost:8080/v1', '--model', 'test', '--no-probe')
        self.assertEqual(p.returncode, 0, p.stderr)
        models = self.agent/'models.json'
        models.write_text('{"userEdit": true}')
        p = self.invoke('uninstall.sh', '--yes')
        self.assertNotEqual(p.returncode, 0)
        self.assertEqual(json.loads(models.read_text()), {'userEdit': True})

if __name__ == '__main__':
    unittest.main()
