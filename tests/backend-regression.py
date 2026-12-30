#!/usr/bin/env python3
"""Isolated real-PHP API regression runner. No production/network destinations."""
import argparse
import concurrent.futures
import hashlib
import json
import os
from pathlib import Path
import shlex
import shutil
import socket
import subprocess
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request

P = argparse.ArgumentParser()
P.add_argument('--source', default=str(Path(__file__).resolve().parents[1]))
P.add_argument('--php', default=os.environ.get('PHP_CMD', 'php'))
P.add_argument('--report', help='Optional JSON report; stdout always contains the result')
P.add_argument('--suite', choices=['initial', 'all'], default='all')
A = P.parse_args()
SOURCE = Path(A.source).resolve()
# Ported from this project's backend-tests.py: retain all eleven real-PHP cases.
# Source code only; runtime data is never copied from the checkout.
WORK = Path(tempfile.gettempdir())
if not (SOURCE / 'api/config.php').is_file():
    P.error('source must contain api/config.php')
PHP = shlex.split(A.php)
CHILDREN = []
HTTP = urllib.request.build_opener(urllib.request.ProxyHandler({}))
RESULTS = []
CHUNK = 2 * 1024 * 1024


def record(name, fn):
    try:
        fn()
        RESULTS.append({'id': name, 'passed': True})
    except Exception as exc:
        RESULTS.append({'id': name, 'passed': False, 'error': str(exc)})
    print(json.dumps(RESULTS[-1], ensure_ascii=False), flush=True)


def require(value, message):
    if not value:
        raise AssertionError(message)


with tempfile.TemporaryDirectory(prefix='backend-', dir=WORK) as scratch:
    ROOT = Path(scratch)
    WEB = ROOT / 'web'
    shutil.copytree(SOURCE / 'api', WEB / 'api')
    (WEB / 'rooms').mkdir()
    (WEB / 'uploads').mkdir()
    (ROOT / 'private').mkdir(mode=0o700)
    env = dict(os.environ, TMPDIR=str(ROOT / 'private'))
    version = subprocess.check_output(PHP + ['-v'], env=env, text=True).splitlines()[0]
    sock = socket.socket()
    sock.bind(('127.0.0.1', 0))
    port = sock.getsockname()[1]
    sock.close()
    BASE = 'http://127.0.0.1:%s/api/' % port
    log = open(ROOT / 'server.log', 'w+')
    server = subprocess.Popen(PHP + ['-d', 'upload_max_filesize=510M', '-d', 'post_max_size=512M', '-d', 'display_errors=0', '-S', '127.0.0.1:%s' % port, '-t', str(WEB)], env=env, stdout=log, stderr=log)

    def request(endpoint, fields=None, blob=None, method=None, query=None, base=None):
        url = (base or BASE) + endpoint
        if query:
            url += '?' + urllib.parse.urlencode(query)
        headers = {}
        data = None
        if fields is not None:
            boundary = 'BackendBoundary85e495d'
            parts = []
            for key, value in fields.items():
                parts.append(('--%s\r\nContent-Disposition: form-data; name="%s"\r\n\r\n%s\r\n' % (boundary, key, value)).encode())
            if blob is not None:
                filename, mime, body = blob
                parts.append(('--%s\r\nContent-Disposition: form-data; name="file"; filename="%s"\r\nContent-Type: %s\r\n\r\n' % (boundary, filename, mime)).encode() + body + b'\r\n')
            parts.append(('--%s--\r\n' % boundary).encode())
            data = b''.join(parts)
            headers['Content-Type'] = 'multipart/form-data; boundary=' + boundary
        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            response = HTTP.open(req, timeout=15)
        except urllib.error.HTTPError as exc:
            response = exc
        body = response.read()
        try:
            parsed = json.loads(body)
        except ValueError:
            parsed = {'raw': body[:200].decode(errors='replace')}
        return response.code, parsed, body

    def runphp(code):
        result = subprocess.run(PHP + ['-d', 'display_errors=1', '-r', "$_SERVER['REQUEST_METHOD']='TEST'; require " + json.dumps(str(WEB / 'api/config.php')) + '; ' + code], env=env, capture_output=True, text=True, timeout=15)
        require(result.returncode == 0, result.stdout + result.stderr)
        return result.stdout

    def seed(room='bkroom01', client='backendclient01', last=None):
        now = int(time.time())
        data = {'messages': [], 'files': [], 'created': now, 'last_access': now if last is None else last,
                'clients': {client: {'id': client, 'joined_at': now, 'last_seen': now, 'baseline_id': 0}}, 'kicked': {},
                'encryption': {'enabled': False, 'key': None, 'updated_at': None, 'updated_by': None}}
        (WEB / 'rooms' / (room + '.json')).write_text(json.dumps(data))
        return data

    def readroom(room='bkroom01'):
        return json.loads((WEB / 'rooms' / (room + '.json')).read_text())

    def api(action, upload=None, fields=None, blob=None, room='bkroom01', client='backendclient01'):
        payload = {'action': action, 'room': room, 'client_id': client}
        if upload:
            payload['upload_id'] = upload
        payload.update(fields or {})
        return request('resumable-upload.php', payload, blob)

    def init(size, **kwargs):
        fields = {'size': str(size), 'file_name': 'payload.txt', 'file_type': 'text/plain'}
        fields.update(kwargs)
        status, body, _ = api('init', fields=fields)
        require(status == 200 and body.get('success') is True, 'init failed: ' + str((status, body)))
        data = body['data']
        require(data['chunk_size'] == CHUNK and data['offset'] == 0, str(data))
        return data['upload_id']

    def test_init():
        seed()
        upload = init(3)
        require(len(upload) >= 32, 'ID is not random-sized')
        status, body, _ = api('status', upload)
        require(status == 200 and body['success'] and body['data']['offset'] == 0, str(body))

    def test_lifecycle():
        now = int(time.time())
        active = seed('active01')
        expired = seed('expired01', last=now - 3700)
        names = ['123456789abcd.12345678_1700000001.txt', '123456789abcd.12345678_1700000002.txt', '123456789abcd.12345678_1700000003.txt']
        for index, data in enumerate((active, expired)):
            data['files'] = [{'id': 1, 'type': 'file', 'content': json.dumps({'filename': names[index], 'name': 'test.txt', 'size': 1})}]
        outside = ROOT / 'outside.txt'
        outside.write_bytes(b'untouched')
        expired['files'].append({'id': 2, 'content': json.dumps({'filename': '../../outside.txt'})})
        expired['files'].append({'id': 3, 'content': json.dumps({'filename': str(outside)})})
        for room, data in [('active01', active), ('expired01', expired)]:
            (WEB / 'rooms' / (room + '.json')).write_text(json.dumps(data))
        for name in names:
            path = WEB / 'uploads' / name
            path.write_bytes(b'x')
            os.utime(path, (now - 7200, now - 7200))
        sentinel = WEB / 'uploads' / 'not-a-site-file.txt'
        sentinel.write_bytes(b'preserve')
        os.utime(sentinel, (now - 7200, now - 7200))
        link = WEB / 'uploads' / '123456789abcd.12345678_1700000004.txt'
        link.symlink_to(outside)
        runphp('cleanupOldFiles();')
        require((WEB / 'uploads' / names[0]).exists(), 'Active room old referenced file was deleted')
        require(not (WEB / 'rooms/expired01.json').exists(), 'Expired room retained')
        require(not (WEB / 'uploads' / names[1]).exists(), 'Expired room file retained')
        require(not (WEB / 'uploads' / names[2]).exists(), 'Old orphan retained')
        require(outside.read_bytes() == b'untouched' and sentinel.exists() and link.is_symlink(), 'Non-site path touched')

    def test_info():
        last = int(time.time()) - 20
        seed('info01', last=last)
        before = (WEB / 'rooms/info01.json').read_bytes()
        status, body, _ = request('room-info.php', query={'room': 'info01'})
        require(status == 200 and body.get('success') is True, str((status, body)))
        data = body['data']
        require(set(data) == {'retention_seconds', 'last_activity', 'expires_at', 'now', 'cleanup_mode',
                              'exists', 'mode', 'envelopeVersion', 'room_instance'}, str(data))
        require(data['exists'] is True and data['mode'] == 'legacy' and
                data['envelopeVersion'] is None and data['room_instance'] is None, str(data))
        require(data['retention_seconds'] == 3600 and data['last_activity'] == last and data['expires_at'] == last + 3600 and data['cleanup_mode'] == 'lazy', str(data))
        require((WEB / 'rooms/info01.json').read_bytes() == before, 'room-info renewed activity')

    def test_transfer_roundtrip():
        seed()
        payload = bytes(range(256)) * 8192 + b'opaque-final-bytes\0\xff'
        upload = init(len(payload))
        code, body, _ = api('complete', upload)
        require(code == 409 and not body['success'], 'Incomplete complete accepted')
        code, body, _ = api('chunk', upload, {'offset': 0}, ('part', 'application/octet-stream', payload[:CHUNK]))
        require(code == 200 and body['data']['offset'] == CHUNK, 'First chunk not committed')
        code, body, _ = api('chunk', upload, {'offset': 0}, ('part', 'application/octet-stream', payload[:CHUNK]))
        require(code == 409 and not body['success'], 'Duplicate chunk altered bytes')
        code, body, _ = api('status', upload)
        require(body['data']['offset'] == CHUNK, 'Interrupted offset not recoverable')
        code, body, _ = api('chunk', upload, {'offset': CHUNK}, ('part', 'application/octet-stream', payload[CHUNK:]))
        require(code == 200 and body['data']['offset'] == len(payload), 'Final chunk not committed')
        code, done, _ = api('complete', upload)
        require(code == 200 and done['success'], 'Complete failed')
        result = done['data']
        code, duplicate, _ = api('complete', upload)
        require(duplicate['data'] == result and len(readroom()['files']) == 1, 'Complete duplicated history')
        code, status, _ = api('status', upload)
        require(status['data']['complete'] is True and status['data']['result'] == result, 'Lost completion response unrecoverable')
        code, _, downloaded = request('download.php', query={'room': 'bkroom01', 'file': result['filename']})
        require(code == 200 and downloaded == payload, 'Downloaded bytes differ')
        code, history, raw = request('get-history.php', query={'room': 'bkroom01'})
        require(b'_upload_id' not in raw and upload.encode() not in raw, 'Private receipt leaked')

    def test_metadata_and_bounds():
        seed()
        cases = [({'size': '-1'}, 400), ({'size': str(500 * 1024 * 1024 + 1)}, 400),
                 ({'size': '1.0'}, 400), ({'size': '00'}, 400), ({'file_type': 'application/x-php'}, 400),
                 ({'file_name': ''}, 400), ({'originalSize': '-2'}, 400), ({'voiceDuration': 'NaN'}, 400)]
        for changes, expected in cases:
            fields = {'size': '1', 'file_name': 'test.txt', 'file_type': 'text/plain'}
            fields.update(changes)
            code, body, _ = api('init', fields=fields)
            require(code == expected and body.get('success') is False, 'Invalid init metadata accepted: ' + ','.join(changes))
        fields = {'size': '1', 'file_name': 'test.txt', 'file_type': 'text/plain'}
        code, body, _ = api('init', fields=fields, client='unknownclient')
        require(code == 403 and body.get('success') is False, 'Unknown client accepted')
        upload = init(CHUNK + 1)
        for offset, data in [('0', b'x'), ('00', b'x' * CHUNK), ('-1', b'x' * CHUNK), ('0', b'x' * (CHUNK + 1))]:
            code, body, _ = api('chunk', upload, {'offset': offset}, ('part', 'text/plain', data))
            require(code in (400, 409) and not body['success'], 'Invalid chunk accepted')
        require(api('status', upload)[1]['data']['offset'] == 0, 'Rejected chunk changed offset')

    def test_identity_cancel_expiry_private():
        seed()
        seed('other001')
        upload = init(3)
        for room, client in [('other001', 'backendclient01'), ('bkroom01', 'otherclient01')]:
            code, body, _ = api('status', upload, room=room, client=client)
            require(code == 404 and not body['success'], 'Task identity isolation failed')
        meta = next((ROOT / 'private').glob('cipheroom-resumable-*/' + upload + '.json'))
        part = meta.with_suffix('.part')
        require(meta.stat().st_mode & 0o777 == 0o600 and part.stat().st_mode & 0o777 == 0o600, 'Task permissions not private')
        require(WEB not in meta.parents, 'Task stored under webroot')
        code, body, _ = api('cancel', upload)
        require(code == 200 and body['success'] and not part.exists(), 'Cancel left payload')
        code, body, _ = api('status', upload)
        require(code in (404, 410) and not body['success'], 'Cancelled task still resumable')
        code, body, _ = api('status', '../../outside')
        require(code == 404 and not body['success'], 'Arbitrary upload path accepted')
        upload = init(1)
        meta = next((ROOT / 'private').glob('cipheroom-resumable-*/' + upload + '.json'))
        state = json.loads(meta.read_text()); state['expires_at'] = int(time.time()) - 1
        meta.write_text(json.dumps(state))
        code, body, _ = api('status', upload)
        require(code == 404 and not meta.exists() and not meta.with_suffix('.part').exists(), 'Expiry did not clean task')

    def test_empty_legacy_and_metadata():
        seed()
        upload = init(0)
        code, body, _ = api('complete', upload)
        require(code == 200 and body['success'], 'Empty upload rejected')
        require((WEB / 'uploads' / body['data']['filename']).read_bytes() == b'', 'Empty file content wrong')
        fields = {'room': 'bkroom01', 'encrypted': 'true', 'originalName': '../../name.txt', 'originalType': 'text/plain', 'originalSize': '4', 'isVoice': 'true', 'voiceDuration': '1.25', 'voiceMime': 'audio/webm'}
        payload = b'opaque payload from existing client format\0\xff'
        code, body, _ = request('upload.php', fields, ('payload', 'application/octet-stream', payload))
        require(code == 200 and body['success'] and set(body['data']) == {'id', 'filename', 'originalName'}, 'Legacy API incompatible')
        require(body['data']['originalName'] == 'name.txt', 'Safe filename changed')
        require((WEB / 'uploads' / body['data']['filename']).read_bytes() == payload, 'Legacy payload changed')
        record = readroom()['files'][-1]
        content = json.loads(record['content'])
        require(record['type'] == 'voice' and content['duration'] == 1.25 and content['encrypted'] is True and content['size'] == 4, 'Legacy metadata changed')
        code, body, _ = request('upload.php', {'room': 'bkroom01'}, ('code.php', 'application/x-php', b'not code'))
        require(body.get('success') is False, 'Legacy MIME whitelist bypassed')
        code, _, raw = request('upload-storage.php')
        require(code == 404 and raw == b'', 'Helper callable over HTTP')
        upload = init(0, file_name='a' * 179 + '测.txt')
        code, result, _ = api('complete', upload)
        require(code == 200 and result['success'] and len(result['data']['originalName'].encode()) <= 180, 'Multibyte filename boundary broke metadata')

    def test_crash_receipt_and_uncommitted_append():
        seed()
        upload = init(3)
        api('chunk', upload, {'offset': 0}, ('part', 'text/plain', b'abc'))
        meta = next((ROOT / 'private').glob('cipheroom-resumable-*/' + upload + '.json'))
        pending = json.loads(meta.read_text())
        code, done, _ = api('complete', upload)
        require(code == 200 and done['success'], 'Complete failed')
        # Simulate process death after atomic room commit but before task receipt.
        meta.write_text(json.dumps(pending))
        code, status, _ = api('status', upload)
        require(code == 200 and status['data']['complete'] and status['data']['result'] == done['data'], 'Room-commit crash receipt not recovered')
        require(api('complete', upload)[1]['data'] == done['data'] and len(readroom()['files']) == 1, 'Crash retry duplicated history')
        upload = init(3)
        meta = next((ROOT / 'private').glob('cipheroom-resumable-*/' + upload + '.json'))
        meta.with_suffix('.part').write_bytes(b'unacknowledged-append')
        require(api('status', upload)[1]['data']['offset'] == 0 and meta.with_suffix('.part').stat().st_size == 0, 'Uncommitted append not rolled back')
        api('chunk', upload, {'offset': 0}, ('part', 'text/plain', b'xyz'))
        state = json.loads(meta.read_text())
        # Simulate process death after payload move but before history commit.
        meta.with_suffix('.part').rename(WEB / 'uploads' / state['filename'])
        code, result, _ = api('complete', upload)
        require(code == 200 and result['success'] and len(readroom()['files']) == 2, 'Pre-history move crash not recovered')
        # A cross-filesystem rename may die during its copy, leaving both source
        # and an incomplete destination. The source must win on retry.
        payload = b'cross-filesystem-source'
        upload = init(len(payload))
        require(api('chunk', upload, {'offset': 0}, ('part', 'text/plain', payload))[0] == 200, 'Crash-copy fixture chunk failed')
        meta = next((ROOT / 'private').glob('cipheroom-resumable-*/' + upload + '.json'))
        state = json.loads(meta.read_text())
        destination = WEB / 'uploads' / state['filename']
        destination.write_bytes(b'partial')
        code, result, _ = api('complete', upload)
        require(code == 200 and result['success'] and destination.read_bytes() == payload, 'Partial destination survived retry and corrupted uploaded bytes')

    def test_cleanup_during_locked_room():
        now = int(time.time())
        seed('locked01', last=now - 4000)
        marker = ROOT / 'locked.marker'
        code = "$_SERVER['REQUEST_METHOD']='TEST'; define('CIPHEROOM_READ_ONLY_LIFECYCLE',true); require " + json.dumps(str(WEB / 'api/config.php')) + "; withRoomLock('locked01', function($data) { file_put_contents(" + json.dumps(str(marker)) + ", 'ready'); usleep(700000); $data['last_access']=time(); return [$data, true]; });"
        child = subprocess.Popen(PHP + ['-r', code], env=env)
        CHILDREN.append(child)
        for _ in range(100):
            if marker.exists(): break
            time.sleep(.01)
        require(marker.exists(), 'Lock fixture did not start')
        runphp('cleanupOldFiles();')
        require((WEB / 'rooms/locked01.json').exists(), 'Cleanup deleted updating room')
        require(child.wait(timeout=5) == 0, 'Lock fixture failed')
        runphp('cleanupOldFiles();')
        require((WEB / 'rooms/locked01.json').exists(), 'Cleanup deleted freshly active room')

    def test_ping_preserves_concurrent_history():
        # Fact contract: history renews last_access, ping does not; ping must use room lock.
        seed('ping0001', last=int(time.time()) - 50)
        last = readroom('ping0001')['last_access']
        payload = json.dumps({'room': 'ping0001', 'client_id': 'backendclient01', 'ua': 'fixture'}).encode()
        req = urllib.request.Request(BASE + 'client-ping.php', data=payload, headers={'Content-Type': 'application/json'})
        marker = ROOT / 'ping.locked'
        code = "$_SERVER['REQUEST_METHOD']='TEST'; define('CIPHEROOM_READ_ONLY_LIFECYCLE',true); require " + json.dumps(str(WEB / 'api/config.php')) + "; withRoomLock('ping0001', function($data) { file_put_contents(" + json.dumps(str(marker)) + ", 'ready'); usleep(700000); $data['messages'][]=['id'=>1,'type'=>'text','content'=>'concurrent-record','timestamp'=>time()]; return [$data,true]; });"
        child = subprocess.Popen(PHP + ['-r', code], env=env)
        CHILDREN.append(child)
        for _ in range(100):
            if marker.exists(): break
            time.sleep(.01)
        require(marker.exists(), 'Ping lock fixture did not start')
        started = time.monotonic()
        result = json.loads(HTTP.open(req, timeout=15).read())
        elapsed = time.monotonic() - started
        require(child.wait(timeout=5) == 0, 'Concurrent room writer failed')
        require(elapsed > .4 and len(readroom('ping0001')['messages']) == 1, 'Ping bypassed room lock or lost concurrent history')
        require(result['success'] and readroom('ping0001')['last_access'] == last, 'Ping activity semantics changed')
        request('get-history.php', query={'room': 'ping0001'})
        require(readroom('ping0001')['last_access'] > last, 'History did not renew activity')

    def test_parallel_chunk_complete():
        seed()
        upload = init(CHUNK + 1)
        second_sock = socket.socket(); second_sock.bind(('127.0.0.1', 0))
        second_port = second_sock.getsockname()[1]; second_sock.close()
        second_base = 'http://127.0.0.1:%s/api/' % second_port
        second = subprocess.Popen(PHP + ['-d', 'upload_max_filesize=510M', '-d', 'post_max_size=512M', '-S', '127.0.0.1:%s' % second_port, '-t', str(WEB)], env=env, stdout=log, stderr=log)
        CHILDREN.append(second)
        try:
            for _ in range(100):
                try:
                    with socket.create_connection(('127.0.0.1', second_port), timeout=.1): break
                except OSError: time.sleep(.01)
            fields = {'action': 'chunk', 'room': 'bkroom01', 'client_id': 'backendclient01', 'upload_id': upload, 'offset': '0'}
            with concurrent.futures.ThreadPoolExecutor(2) as pool:
                jobs = [pool.submit(request, 'resumable-upload.php', fields, ('part', 'text/plain', b'a' * CHUNK), base=base) for base in (BASE, second_base)]
                results = [future.result() for future in jobs]
            require(sorted(row[0] for row in results) == [200, 409], 'Concurrent duplicate chunk was not serialized')
            require(api('status', upload)[1]['data']['offset'] == CHUNK, 'Concurrent chunk corrupted offset')
            require(api('chunk', upload, {'offset': CHUNK}, ('part', 'text/plain', b'z'))[0] == 200, 'Final concurrent-test chunk failed')
            fields['action'] = 'complete'; fields.pop('offset')
            with concurrent.futures.ThreadPoolExecutor(2) as pool:
                results = [future.result() for future in [pool.submit(request, 'resumable-upload.php', fields, base=base) for base in (BASE, second_base)]]
            require(all(row[0] == 200 and row[1]['success'] for row in results) and results[0][1]['data'] == results[1][1]['data'] and len(readroom()['files']) == 1, 'Concurrent complete duplicated history')
            require((WEB / 'uploads' / results[0][1]['data']['filename']).read_bytes() == b'a' * CHUNK + b'z', 'Concurrent upload bytes corrupted')
        finally:
            second.terminate(); second.wait(timeout=5)

    try:
        for attempt in range(100):
            try:
                with socket.create_connection(('127.0.0.1', port), timeout=.1):
                    break
            except OSError:
                time.sleep(.05)
        record('resumable_init_status', test_init)
        record('lifecycle_reference_consistency', test_lifecycle)
        record('room_info_exact_read_only_fields', test_info)
        if A.suite == 'all':
            for name, fn in [('opaque_roundtrip_resume_idempotent_history', test_transfer_roundtrip),
                             ('init_metadata_size_mime_chunk_bounds', test_metadata_and_bounds),
                             ('task_identity_cancel_expiry_private_files', test_identity_cancel_expiry_private),
                             ('empty_legacy_metadata_helper_compatibility', test_empty_legacy_and_metadata),
                             ('durable_complete_crash_windows', test_crash_receipt_and_uncommitted_append),
                             ('cleanup_skips_updating_room', test_cleanup_during_locked_room),
                             ('ping_lock_and_activity_facts', test_ping_preserves_concurrent_history),
                             ('two_php_processes_chunk_complete_flock', test_parallel_chunk_complete)]:
                record(name, fn)
    finally:
        for child in CHILDREN:
            if child.poll() is None:
                child.terminate()
                try:
                    child.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    child.kill()
                    child.wait(timeout=5)
        server.terminate()
        try:
            server.wait(timeout=10)
        except subprocess.TimeoutExpired:
            server.kill()
            server.wait(timeout=5)
        log.seek(0)
        server_log = log.read()
        log.close()
        manifest = {str(p.relative_to(SOURCE)): hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted((SOURCE / 'api').glob('*.php'))}
        report = {'source': str(SOURCE), 'test_sha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest(), 'php_version': version, 'php_command': PHP, 'tests': RESULTS, 'passed': sum(r['passed'] for r in RESULTS), 'failed': sum(not r['passed'] for r in RESULTS), 'manifest': manifest, 'server_log': server_log, 'isolation': 'api copied into a new task-local TemporaryDirectory; loopback only; TMPDIR private; directory removed on exit'}
        print(json.dumps({'suite': 'backend', 'passed': report['passed'], 'failed': report['failed']}), flush=True)
        if A.report:
            Path(A.report).write_text(json.dumps(report, ensure_ascii=False, indent=2))
raise SystemExit(1 if any(not r['passed'] for r in RESULTS) else 0)
