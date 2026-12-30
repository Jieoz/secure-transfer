"""Real PHP, disposable storage only. PHP_CMD may select a PHP 7.0 CLI."""
import concurrent.futures
import json
import os
from pathlib import Path
import shlex
import shutil
import socket
import subprocess
import tempfile
import time
import unittest
import urllib.error
import urllib.parse
import urllib.request

SOURCE = Path(os.environ.get('CIPHEROOM_TEST_SOURCE', Path(__file__).resolve().parents[1])).resolve()
PHP = shlex.split(os.environ.get('PHP_CMD', 'php'))
SCRATCH = Path(os.environ.get('TMPDIR', Path.home() / '.hermes/cache/scratch'))


class Fixture(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='cipheroom-test-', dir=str(SCRATCH))
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.web = self.root / 'web'
        shutil.copytree(SOURCE / 'api', self.web / 'api')
        if (SOURCE / 'bin').exists():
            shutil.copytree(SOURCE / 'bin', self.web / 'bin')
        (self.web / 'rooms').mkdir()
        (self.web / 'uploads').mkdir()
        (self.root / 'private').mkdir(mode=0o700)
        self.env = dict(os.environ, TMPDIR=str(self.root / 'private'))
        self.bases = []
        for _ in range(3):
            with socket.socket() as sock:
                sock.bind(('127.0.0.1', 0))
                port = sock.getsockname()[1]
            log = open(self.root / ('server-%d.log' % port), 'w+')
            self.addCleanup(log.close)
            proc = subprocess.Popen(PHP + ['-d', 'display_errors=0', '-S', '127.0.0.1:%d' % port, '-t', str(self.web)], env=self.env, stdout=log, stderr=log)
            self.addCleanup(self.stop, proc)
            self.bases.append('http://127.0.0.1:%d/api/' % port)
            for attempt in range(100):
                try:
                    with socket.create_connection(('127.0.0.1', port), timeout=.1):
                        break
                except OSError:
                    if proc.poll() is not None:
                        self.fail('PHP server exited')
                    time.sleep(.02)
            else:
                self.fail('PHP server did not start')
        self.seed()

    @staticmethod
    def stop(proc):
        proc.terminate()
        try:
            proc.wait(timeout=3)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait(timeout=3)

    def seed(self, room='testroom', last=None):
        now = int(time.time())
        data = dict(messages=[], files=[], created=now, last_access=now if last is None else last,
                    clients={'testclient01': {'id': 'testclient01', 'baseline_id': 0}},
                    encryption={'enabled': False, 'key': None}, kicked={})
        self.roompath(room).write_text(json.dumps(data))
        return data

    def roompath(self, room='testroom'):
        return self.web / 'rooms' / (room + '.json')

    def room(self, room='testroom'):
        return json.loads(self.roompath(room).read_text())

    def request(self, endpoint, data=None, query=None, blob=None, base=0):
        url = self.bases[base] + endpoint
        if query is not None:
            url += '?' + urllib.parse.urlencode(query)
        headers = {}
        payload = None
        if blob is not None:
            boundary = 'CipheroomTestBoundary42'
            parts = [('--%s\r\nContent-Disposition: form-data; name="%s"\r\n\r\n%s\r\n' % (boundary, k, v)).encode() for k, v in data.items()]
            name, mime, body = blob
            parts.append(('--%s\r\nContent-Disposition: form-data; name="file"; filename="%s"\r\nContent-Type: %s\r\n\r\n' % (boundary, name, mime)).encode() + body + b'\r\n')
            parts.append(('--%s--\r\n' % boundary).encode())
            payload = b''.join(parts)
            headers['Content-Type'] = 'multipart/form-data; boundary=' + boundary
        elif data is not None:
            payload = json.dumps(data).encode()
            headers['Content-Type'] = 'application/json'
        try:
            response = urllib.request.urlopen(urllib.request.Request(url, data=payload, headers=headers), timeout=10)
        except urllib.error.HTTPError as exc:
            response = exc
        with response:
            body = response.read()
            try:
                decoded = json.loads(body)
            except ValueError:
                decoded = {'raw': body.decode(errors='replace')}
            return response.code, decoded

    def fields(self, **extra):
        fields = dict(room='testroom', client_id='testclient01', request_id='request_00000001', message={'encrypted': True, 'data': 'opaque-exact-bytes'})
        fields.update(extra)
        return fields

    def send(self, **extra):
        return self.request('send-message.php', self.fields(**extra))


class IdempotencyTests(Fixture):
    def test_invalid_identity_and_storage_errors(self):
        for fields in [self.fields(request_id='short'), self.fields(client_id=''), self.fields(request_id=['not-a-string']), self.fields(client_id=' paddedclient ')]:
            status, body = self.request('send-message.php', fields)
            self.assertEqual(status, 400)
            self.assertFalse(body['success'])
        self.send()
        data = self.room()
        key = next(iter(data['_request_receipts']))
        data['_request_receipts'][key] = 'corrupt-receipt'
        self.roompath().write_text(json.dumps(data))
        q = dict(room='testroom', client_id='testclient01', request_id='request_00000001', operation='message')
        status, body = self.request('request-status.php', query=q)
        self.assertEqual(status, 500)
        self.assertFalse(body['success'])
        status, body = self.send()
        self.assertEqual(status, 500)
        self.assertFalse(body['success'])
        self.assertEqual(len(self.room()['messages']), 1)

    def test_receipt_capacity_and_corrupt_storage_fail_closed(self):
        self.send()
        data = self.room()
        receipt = next(iter(data['_request_receipts'].values()))
        data['_request_receipts'] = {str(n): receipt for n in range(2048)}
        self.roompath().write_text(json.dumps(data))
        status, body = self.send(request_id='capacity_request01')
        self.assertEqual(status, 429)
        self.assertFalse(body['success'])
        self.assertEqual(len(self.room()['_request_receipts']), 2048)
        self.assertEqual(len(self.room()['messages']), 1)
        data['_request_receipts'] = {str(n): dict(receipt, expires_at=int(time.time()) - 1) for n in range(2048)}
        self.roompath().write_text(json.dumps(data))
        self.assertTrue(self.send(request_id='capacity_request01')[1]['success'])
        self.assertEqual(len(self.room()['_request_receipts']), 1)
        self.roompath().write_text('corrupt')
        status, body = self.send()
        self.assertEqual(status, 500)
        self.assertFalse(body['success'])
        self.assertEqual(self.roompath().read_text(), 'corrupt')

    def test_public_history_no_receipts(self):
        self.send()
        _, body = self.request('get-history.php', query={'room': 'testroom', 'client_id': 'testclient01'})
        public = json.dumps(body)
        self.assertNotIn('_request_receipts', public)
        self.assertNotIn('fingerprint', public)
        self.assertNotIn('request_00000001', public)
        self.assertNotIn('_upload_id', public)
        self.assertIn('opaque-exact-bytes', public)

    def test_small_upload_replay_conflict_removed(self):
        fields = dict(room='testroom', client_id='testclient01', request_id='request_00000001')
        blob = ('payload.txt', 'text/plain', b'opaque\\0bytes\\xff')
        first = self.request('upload.php', fields, blob=blob)
        self.assertTrue(first[1]['success'], first)
        second = self.request('upload.php', fields, blob=blob)
        self.assertEqual(first, second)
        self.assertEqual(len(self.room()['files']), 1)
        self.assertEqual(len(list((self.web / 'uploads').iterdir())), 1)
        self.assertEqual(self.request('upload.php', fields, blob=('payload.txt', 'text/plain', b'other'))[0], 409)
        self.assertEqual(self.request('upload.php', fields, blob=('changed.txt', 'text/plain', blob[2]))[0], 409)
        self.send()  # operation scope differs from upload
        self.assertEqual(len(self.room()['messages']), 1)
        self.request('clear-room.php', dict(room='testroom', client_id='testclient01'))
        replay = self.request('upload.php', fields, blob=blob)
        self.assertEqual(replay[1]['data']['id'], first[1]['data']['id'])
        self.assertEqual(replay[1]['data']['request_state'], 'removed')
        self.assertEqual(list((self.web / 'uploads').iterdir()), [])
        q = dict(fields, operation='upload')
        self.assertEqual(self.request('request-status.php', query=q)[1]['data']['state'], 'removed')

    def test_status_waits_for_shared_room_snapshot(self):
        import fcntl
        self.send()
        query = dict(room='testroom', client_id='testclient01', request_id='request_00000001', operation='message')
        with open(str(self.roompath()) + '.lock', 'r') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
                future = pool.submit(self.request, 'request-status.php', query=query)
                try:
                    time.sleep(.15)
                    self.assertFalse(future.done(), 'status bypassed shared room lock')
                finally:
                    fcntl.flock(lock, fcntl.LOCK_UN)
                self.assertTrue(future.result()[1]['success'])

    def test_status_read_only(self):
        result = self.send()[1]['data']
        q = dict(room='testroom', client_id='testclient01', request_id='request_00000001', operation='message')
        before = {p.name: (p.read_bytes(), p.stat().st_mtime_ns) for p in (self.web / 'rooms').iterdir() if p.is_file()}
        status, body = self.request('request-status.php', query=q)
        self.assertEqual(status, 200)
        self.assertTrue(body['success'])
        self.assertEqual(body['data']['state'], 'committed')
        self.assertEqual(body['data']['result']['id'], result['id'])
        after = {p.name: (p.read_bytes(), p.stat().st_mtime_ns) for p in (self.web / 'rooms').iterdir() if p.is_file()}
        self.assertEqual(before, after)
        q['room'] = 'missingroom'
        self.assertEqual(self.request('request-status.php', query=q)[1]['data'], {'state': 'missing', 'result': None})
        self.assertFalse(self.roompath('missingroom').exists())
        self.assertFalse(Path(str(self.roompath('missingroom')) + '.lock').exists())
        q['operation'] = 'invalid'
        code, body = self.request('request-status.php', query=q)
        self.assertEqual(code, 400)
        self.assertFalse(body['success'])
        q.update(room='testroom', operation='message')
        self.roompath().write_text('not valid json')
        code, body = self.request('request-status.php', query=q)
        self.assertEqual(code, 500)
        self.assertFalse(body['success'])

    def test_parallel_and_lost_response(self):
        with concurrent.futures.ThreadPoolExecutor(max_workers=12) as pool:
            results = list(pool.map(lambda n: self.request('send-message.php', self.fields(), base=n % 3), range(24)))
        self.assertTrue(all(r == results[0] for r in results))
        # Deliberately discard the response before replaying the exact opaque bytes.
        self.assertEqual(self.send(), results[0])
        self.assertEqual(len(self.room()['messages']), 1)
        self.seed('lostroom')
        address = urllib.parse.urlparse(self.bases[0])
        payload = json.dumps(self.fields(room='lostroom')).encode()
        # Commit a real HTTP request but never read its response before disconnect.
        with socket.create_connection((address.hostname, address.port), timeout=3) as connection:
            connection.sendall(('POST /api/send-message.php HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: %d\r\nConnection: close\r\n\r\n' % len(payload)).encode() + payload)
            for _ in range(100):
                if len(self.room('lostroom')['messages']) == 1:
                    break
                time.sleep(.01)
            else:
                self.fail('Lost-response request never committed')
        original_id = self.room('lostroom')['messages'][0]['id']
        self.assertEqual(self.send(room='lostroom')[1]['data']['id'], original_id)
        self.assertEqual(len(self.room('lostroom')['messages']), 1)

    def test_consume_clear_no_resurrection(self):
        first = self.send()[1]['data']
        self.request('consume-message.php', dict(room='testroom', client_id='testclient01', id=first['id']))
        self.assertEqual(self.send()[1]['data']['request_state'], 'removed')
        self.assertEqual(self.room()['messages'], [])
        self.send(request_id='request_00000002')
        self.request('clear-room.php', dict(room='testroom', client_id='testclient01'))
        self.assertEqual(self.send(request_id='request_00000002')[1]['data']['request_state'], 'removed')
        self.assertEqual(self.room()['messages'], [])

    def test_legacy_room_client_isolation(self):
        fields = self.fields()
        del fields['request_id']
        a = self.request('send-message.php', fields)[1]['data']['id']
        b = self.request('send-message.php', fields)[1]['data']['id']
        self.assertNotEqual(a, b)
        self.send()
        self.send(client_id='otherclient01')
        self.seed('otherroom')
        self.send(room='otherroom')
        self.assertEqual(len(self.room()['messages']), 4)
        self.assertEqual(len(self.room('otherroom')['messages']), 1)

    def test_parameter_conflict(self):
        self.send()
        status, body = self.send(message={'encrypted': True, 'data': 'different-bytes'})
        self.assertEqual(status, 409)
        self.assertFalse(body['success'])
        self.assertEqual(len(self.room()['messages']), 1)

    def test_same_key_message(self):
        first = self.send()
        second = self.send()
        self.assertTrue(first[1]['success'])
        self.assertEqual(first, second)
        self.assertEqual(len(self.room()['messages']), 1)


if __name__ == '__main__':
    unittest.main()
