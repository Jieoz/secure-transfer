"""Real PHP room/delivery contracts. Only temporary files and loopback HTTP."""
import html
import json
import os
import re
import time
import unittest
from urllib.error import HTTPError
from urllib.parse import quote, urlencode
from urllib.request import ProxyHandler, Request, build_opener

from php_server import IsolatedPHP


CREATE = dict(room='000123', mode='compat-v1', client_id='a' * 32, ua='fixture', request_id='1' * 32)
BOOK = ('测试.mobi', 'application/x-mobipocket-ebook', b'book\x00\xff')

# Temporary HTTP adapter exercises the exact PHP-only caller, including real $_FILES.
HELPERS = '''<?php
require_once __DIR__ . '/config.php';
require_once __DIR__ . '/compat.php';
$input = $_POST ?: json_decode(file_get_contents('php://input'), true);
$room = $input['room'] ?? '';
$id = $input['client_id'] ?? '';
$instance = $input['room_instance'] ?? null;
$request = $input['request_id'] ?? '';
try {
    switch ($input['op']) {
        case 'enter': $data = compatEnter($room, $id, 'basic', $input['create'] ?? false); break;
        case 'history': $data = compatHistory($room, $id, $instance); break;
        case 'text': $data = compatSendText($room, $id, $instance, $input['text'], $request); break;
        case 'file': $data = compatSendFile($room, $id, $instance, $_FILES['file'], $request); break;
        case 'newdrop': $data = dropCreate($_FILES['file']); break;
        case 'lookup': $data = dropLookup($room); break;
        case 'cleanup': $data = cleanupOldFiles(); break;
    }
    respond(true, $data);
} catch (RuntimeException $e) {
    http_response_code($e->getCode());
    respond(false, null, $e->getMessage());
}
'''


class CompatibilityAPI(unittest.TestCase):
    def setUp(self):
        self.php = self.enterContext(IsolatedPHP())
        self.http = build_opener(ProxyHandler({}))
        (self.php.web / 'api/helper-fixture.php').write_text(HELPERS)

    def tearDown(self):
        self.php.log.seek(0)
        issues = ('PHP Warning:', 'PHP Notice:', 'PHP Fatal error:', 'PHP Parse error:')
        self.assertFalse(any(any(kind in line for kind in issues) for line in self.php.log),
                         'unexpected PHP diagnostics in the private fixture')

    def path(self, room=CREATE['room']):
        return self.php.web / 'rooms' / (room + '.json')

    def raw(self, endpoint, fields=None, query=None, blob=None):
        url = self.php.url + '/api/' + endpoint
        if query:
            url += '?' + urlencode(query)
        body, headers = None, {}
        if blob is not None:
            boundary = 'CipheroomBoundaryCompat'
            name, mime, content = blob
            parts = [('--%s\r\nContent-Disposition: form-data; name="%s"\r\n\r\n%s\r\n' %
                      (boundary, key, value)).encode() for key, value in (fields or {}).items()]
            parts.append(('--%s\r\nContent-Disposition: form-data; name="file"; filename="%s"\r\n'
                          'Content-Type: %s\r\n\r\n' % (boundary, name, mime)).encode() + content)
            parts.append(('\r\n--%s--\r\n' % boundary).encode())
            body = b''.join(parts)
            headers['Content-Type'] = 'multipart/form-data; boundary=' + boundary
        elif fields is not None:
            body = json.dumps(fields).encode()
            headers['Content-Type'] = 'application/json'
        try:
            response = self.http.open(Request(url, body, headers), timeout=10)
        except HTTPError as error:
            response = error
        with response:
            return response.code, response.headers, response.read()

    def api(self, *args, status=200, **kwargs):
        code, _, raw = self.raw(*args, **kwargs)
        self.assertEqual(code, status, args[0])
        body = json.loads(raw)
        self.assertIs(body['success'], code == 200, body.get('error'))
        if code != 200:
            self.assertTrue(body['error'])
            return body['error']
        return body['data']

    def test_compat_create_join_and_collision(self):
        data = self.api('create-room.php', CREATE)
        self.assertRegex(data['room_instance'], '^[a-f0-9]{32}$')
        self.assertEqual(data['mode'], 'compat-v1')
        self.assertEqual(data['encryption'], {'enabled': False})
        self.assertNotIn('key', json.loads(self.path().read_text())['encryption'])
        self.assertEqual(data, self.api('create-room.php', CREATE))
        self.api('create-room.php', dict(CREATE, request_id='2' * 32), status=409)
        self.api('create-room.php', dict(CREATE, mode='e2ee-v1', envelopeVersion=1), status=409)
        probe = self.api('room-info.php', query={'room': CREATE['room']})
        self.assertTrue(probe['exists'])
        self.assertEqual(probe['mode'], 'compat-v1')
        self.assertEqual(probe['room_instance'], data['room_instance'])
        peer = dict(room=CREATE['room'], mode='compat-v1', client_id='b' * 32,
                    room_instance=probe['room_instance'], ua='peer')
        for endpoint in ['join-room.php', 'client-ping.php']:
            self.assertEqual(self.api(endpoint, peer)['encryption'], {'enabled': False})
            self.api(endpoint, dict(peer, room_instance='bad'), status=409)
            self.api(endpoint, dict(peer, mode='legacy'), status=409)
            self.api(endpoint, {k: v for k, v in peer.items() if k != 'room_instance'}, status=409)
        self.api('client-ping.php', dict(room=CREATE['room'], client_id=peer['client_id']), status=409)
        for room in ['111', 'office', 'aZ1234567890']:
            self.assertEqual(self.api('create-room.php', dict(CREATE, room=room))['room'], room)

    def test_kindle_mime_upload_and_download(self):
        # This path already existed in v1.4; MIME support must work independently of new rooms.
        fields = dict(room='oldreader', client_id=CREATE['client_id'])
        self.api('client-ping.php', fields)
        for blob in [BOOK, ('text.txt', 'application/octet-stream', b'txt'),
                     ('book.prc', 'application/x-palm-database', b'prc'),
                     ('book.azw3', 'application/vnd.amazon.ebook', b'azw'),
                     ('book.AZW3', 'application/octet-stream', b'azw3')]:
            with self.subTest(name=blob[0]):
                upload = self.api('upload.php', fields, blob=blob)
                self.assertEqual(upload['originalName'], blob[0])
                self.download(dict(room=fields['room'], file=upload['filename']), blob)

    def download(self, query, blob):
        code, headers, body = self.raw('download.php', query=query)
        self.assertEqual(code, 200)
        self.assertEqual(body, blob[2])
        self.assertIn("filename*=UTF-8''" + quote(blob[0]), headers['Content-Disposition'])

    def test_pair_check_optional_private_and_immutable(self):
        fields = dict(CREATE, mode='e2ee-v1', envelopeVersion=1)
        check = '0123abcd' * 8
        for value in [None, 123, [], check.upper(), check[:-1], check + '\n', 'g' * 64]:
            self.api('create-room.php', dict(fields, pair_check=value), status=400)
            self.assertFalse(self.path().exists())
        self.api('create-room.php', dict(CREATE, pair_check=check), status=400)
        first = self.api('create-room.php', dict(fields, pair_check=check))
        self.assertEqual(first, self.api('create-room.php', dict(fields, pair_check=check)))
        self.api('create-room.php', dict(fields, pair_check='b' * 64), status=409)
        saved = json.loads(self.path().read_text())
        self.path().write_text(json.dumps(dict(saved, _pair_requests=[{'pending': True}])))
        for result in [first, self.api('join-room.php', fields), self.api('client-ping.php', fields),
                       self.api('get-history.php', query=fields), self.api('room-info.php', query=fields),
                       self.api('clear-room.php', fields)]:
            self.assertNotIn('pair_check', json.dumps(result))
            self.assertNotIn(check, json.dumps(result))
        self.assertEqual(json.loads(self.path().read_text())['pair_check'], check)
        self.assertNotIn('_pair_requests', json.loads(self.path().read_text()))
        self.api('create-room.php', dict(fields, room='old'))
        self.assertNotIn('pair_check', json.loads(self.path('old').read_text()))

    def test_shared_admission_does_not_charge_heartbeats(self):
        room = self.api('create-room.php', CREATE)
        peer = dict(CREATE, room_instance=room['room_instance'])
        for _ in range(120):
            self.api('room-info.php', query={'room': CREATE['room']})
        self.api('room-info.php', query={'room': 'other'}, status=429)
        self.api('client-ping.php', query={'room': 'other'}, status=429)
        for _ in range(90):
            self.api('join-room.php', peer)
        self.api('join-room.php', peer, status=429)
        self.api('client-ping.php', peer)
        self.api('client-ping.php', dict(peer, client_id='b' * 32), status=429)
        for i in range(35):
            self.api('create-room.php', dict(CREATE, room='reader%d' % i))
        self.api('create-room.php', dict(CREATE, room='other'), status=429)
        self.api('client-ping.php', dict(room='other', client_id=CREATE['client_id']), status=429)
        self.assertFalse(self.path('other').exists())

    def test_pair_limit_available_from_config_only(self):
        (self.php.web / 'api/limit-fixture.php').write_text('''<?php
        require __DIR__ . '/config.php';
        try {
            for ($i = 0; $i < 31; ++$i) limitRoomAccess('pair');
            respond(false, null, 'no limit');
        } catch (RuntimeException $e) {
            $_SERVER['REMOTE_ADDR'] = '127.0.0.2';
            limitRoomAccess('pair');
            respond(true, [$i, $e->getCode()]);
        }
        ''')
        self.assertEqual(self.api('limit-fixture.php'), [30, 429])
        self.assertEqual(self.api('limit-fixture.php'), [0, 429])

    def compat(self):
        room = self.api('create-room.php', CREATE)
        return dict(room=room['room'], client_id=CREATE['client_id'], mode=room['mode'],
                    room_instance=room['room_instance'])

    def test_compat_history_baseline_replays_and_clear(self):
        a = self.compat()
        b = dict(a, client_id='b' * 32)
        text = dict(a, request_id='2' * 32, message=dict(encrypted=False, data='previous'))
        old = self.api('send-message.php', text)
        self.assertEqual(self.api('send-message.php', text), old)
        self.assertEqual(self.api('join-room.php', b)['client']['baseline_id'], old['id'])
        self.assertEqual(self.api('get-history.php', query=b)['history'], [])
        fields = dict(a, request_id='3' * 32, encrypted='false')
        upload = self.api('upload.php', fields, blob=BOOK)
        self.assertEqual(self.api('upload.php', fields, blob=BOOK), upload)
        self.assertEqual(len(list((self.php.web / 'uploads').iterdir())), 1)
        rows = self.api('get-history.php', query=b)['history']
        self.assertEqual([item['id'] for item in rows], [upload['id']])
        self.assertEqual(json.loads(rows[0]['content'])['filename'], upload['filename'])
        self.download(dict(b, file=upload['filename']), BOOK)
        self.assertEqual(self.raw('download.php', query=dict(b, file=upload['filename'], room_instance='old'))[0], 409)
        self.assertEqual(self.api('request-status.php', query=dict(fields, operation='upload'))['state'], 'committed')
        self.api('clear-room.php', b)
        after = self.api('get-history.php', query=a)
        self.assertEqual(after['history'], [])
        self.assertEqual(after['encryption'], {'enabled': False})
        self.assertEqual(after['room_instance'], a['room_instance'])
        self.assertEqual(self.api('send-message.php', text)['request_state'], 'removed')

    def test_manual_reader_after_idle_heartbeat(self):
        a = self.compat()
        b = dict(a, client_id='b' * 32)
        def send(label, rid):
            return self.api('send-message.php', dict(a, request_id=rid * 32,
                            message=dict(encrypted=False, data=label)))['id']
        before = send('before joining', '1')
        self.assertEqual(self.api('join-room.php', b)['client']['baseline_id'], before)
        def idle(seconds):
            state = json.loads(self.path().read_text())
            state['clients'][b['client_id']]['last_seen'] = int(time.time()) - seconds
            self.path().write_text(json.dumps(state))
            ping = self.api('client-ping.php', a)
            self.assertEqual([c['id'] for c in ping['clients']], [a['client_id']])
        idle(360)
        after = send('manual refresh', '2')
        upload = self.api('upload.php', dict(a, request_id='3' * 32, encrypted='false'), blob=BOOK)
        rows = self.api('helper-fixture.php', dict(b, op='history'))
        self.assertEqual([row['id'] for row in rows], [after, upload['id']])
        self.download(dict(b, file=upload['filename']), BOOK)
        self.assertEqual(len(self.api('client-ping.php', a)['clients']), 2)
        idle(3601)
        self.api('helper-fixture.php', dict(b, op='history'), status=403)
        self.assertEqual(self.api('join-room.php', b)['client']['baseline_id'], upload['id'])
        self.api('client-manage.php', dict(a, action='kick', target_id=b['client_id']))
        self.api('helper-fixture.php', dict(b, op='history'), status=403)

    def test_basic_form_refresh_after_idle_heartbeat(self):
        for mode in ('compat-v1', 'legacy'):
            with self.subTest(mode=mode):
                if mode == 'legacy':
                    sender = dict(room='oldreader', client_id=CREATE['client_id'])
                    self.api('client-ping.php', sender)
                    self.api('set-encryption.php', dict(sender, action='disable'))
                else:
                    sender = self.compat()
                room = sender['room']
                path = self.path(room)

                def send(label, rid):
                    return self.api('send-message.php', dict(sender, request_id=rid * 32,
                                    message=dict(encrypted=False, data=label)))['id']

                def age(client, seconds):
                    state = json.loads(path.read_text())
                    state['clients'][client]['last_seen'] = int(time.time()) - seconds
                    path.write_text(json.dumps(state))

                before = send('before-basic-entry', '1')
                page = self.raw('basic.php', query={'room': room})[2].decode()
                form = page.split('id="refreshBtn"')[0].rsplit('<form ', 1)[1]
                fields = dict(re.findall(r'type="hidden" name="([^"]+)" value="([^"]*)"', form))
                self.assertEqual(fields['action'], 'refresh')
                reader = fields['client_id']
                self.assertEqual(json.loads(path.read_text())['clients'][reader]['baseline_id'], before)

                def refresh():
                    with self.http.open(self.php.url + '/api/basic.php', urlencode(fields).encode(),
                                        timeout=10) as response:
                        return response.read().decode()

                age(reader, 360)
                ping = self.api('client-ping.php', sender)
                self.assertEqual([c['id'] for c in ping['clients']], [sender['client_id']])
                self.assertEqual(self.api('client-ping.php', query=sender)['clients'], ping['clients'])
                send('after-basic-entry', '2')
                upload = self.api('upload.php', dict(sender, request_id='3' * 32, encrypted='false'), blob=BOOK)
                page = refresh()
                self.assertIn('after-basic-entry', page.split('<ul id="msgs">')[1].split('</ul>')[0])
                self.assertNotIn('before-basic-entry', page)
                link = html.unescape(re.search(r'href="(download.php\?[^"]+)"', page).group(1))
                self.assertIn(upload['filename'], link)
                self.assertEqual(self.raw(link)[2], BOOK[2])
                self.assertIn(reader, [c['id'] for c in self.api('client-ping.php', sender)['clients']])
                age(reader, 3601)  # Even without a pruning heartbeat, refresh must not revive it.
                self.assertIn('房间或取件码已失效', refresh())

    def test_compat_mode_and_instance_guards(self):
        a = self.compat()
        before = self.path().read_bytes()
        msg = dict(a, message=dict(encrypted=True, data='ciphertext'), request_id='2' * 32)
        self.api('send-message.php', msg, status=409)
        self.api('upload.php', dict(a, request_id='3' * 32, encrypted='true'), blob=BOOK, status=409)
        self.api('resumable-upload.php', dict(a, action='init', file_name=BOOK[0], file_type=BOOK[1],
                 size=str(len(BOOK[2])), encrypted='true'), blob=BOOK, status=409)
        self.api('set-encryption.php', dict(a, action='enable'), status=409)
        self.api('get-history.php', query=dict(a, client_id='otherclient'), status=403)
        self.api('get-history.php', query={'room': a['room']}, status=409)
        for change in [dict(room_instance='b' * 32), dict(mode='legacy')]:
            wrong = dict(a, **change)
            self.api('get-history.php', query=wrong, status=409)
            self.api('upload.php', dict(wrong, request_id='4' * 32), blob=BOOK, status=409)
            self.api('send-message.php', dict(wrong, message=dict(encrypted=False, data='x'),
                     request_id='5' * 32), status=409)
            self.api('consume-message.php', dict(wrong, id=1), status=409)
            self.api('client-manage.php', dict(wrong, action='kick', target_id='otherclient'), status=409)
        self.assertEqual(self.path().read_bytes(), before)
        self.assertEqual(list((self.php.web / 'uploads').iterdir()), [])
        self.path().unlink()
        self.api('send-message.php', dict(msg, message=dict(encrypted=False, data='late')), status=404)
        self.api('upload.php', dict(a, request_id='6' * 32), blob=BOOK, status=404)
        self.api('client-ping.php', a, status=404)
        self.assertFalse(self.path().exists())

    def test_compat_resumable_rechecks_room_on_complete(self):
        a = self.compat()
        init = dict(a, action='init', file_name=BOOK[0], file_type=BOOK[1], size=len(BOOK[2]))

        def transfer():
            upload = self.api('resumable-upload.php', init, blob=BOOK)
            task = dict(a, upload_id=upload['upload_id'])
            self.api('resumable-upload.php', dict(task, action='chunk', offset=0), blob=BOOK)
            return dict(task, action='complete')

        done = self.api('resumable-upload.php', transfer(), blob=BOOK)
        self.download(dict(a, file=done['filename']), BOOK)
        stale = transfer()
        self.api('clear-room.php', a)
        self.path().unlink()
        self.assertNotEqual(self.compat()['room_instance'], a['room_instance'])
        self.api('resumable-upload.php', stale, blob=BOOK, status=409)
        self.assertFalse(json.loads(self.path().read_text())['files'])

    def test_php_helpers_cross_client_and_legacy(self):
        helper = 'helper-fixture.php'
        a = dict(room='office', client_id=CREATE['client_id'])
        self.api(helper, dict(a, op='enter'), status=404)
        self.assertFalse(self.path('office').exists())
        for invalid in ['../office', 'off\n', [], 123]:
            self.api(helper, dict(a, room=invalid, op='enter', create=True), status=400)
        data = self.api(helper, dict(a, op='enter', create=True))
        self.assertEqual(data['mode'], 'compat-v1')
        a['room_instance'] = data['room_instance']
        text = dict(a, request_id='2' * 32, op='text', text='before')
        first = self.api(helper, text)
        self.assertEqual(first, self.api(helper, text))
        self.api(helper, dict(text, text='changed'), status=409)
        self.api(helper, dict(text, request_id='short'), status=400)
        self.api(helper, dict(text, text='a' * 5001), status=400)
        b = dict(a, client_id='b' * 32)
        self.assertEqual(self.api(helper, dict(b, op='enter'))['client']['baseline_id'], first['id'])
        self.assertEqual(self.api(helper, dict(b, op='history')), [])
        fields = dict(a, request_id='3' * 32, op='file')
        upload = self.api(helper, fields, blob=BOOK)
        self.assertEqual(upload, self.api(helper, fields, blob=BOOK))
        self.api('send-message.php', dict(a, request_id='4' * 32, message=dict(encrypted=False, data='after')))
        history = self.api(helper, dict(b, op='history'))
        self.assertEqual(history, self.api('get-history.php', query=b)['history'])
        self.assertEqual([item['type'] for item in history], ['file', 'message'])
        self.assertEqual(history[1]['content']['data'], 'after')
        self.download(dict(a, file=upload['filename']), BOOK)
        self.api(helper, dict(text, room_instance='stale'), status=409)
        self.api(helper, dict(fields, room_instance='stale'), blob=BOOK, status=409)
        self.api(helper, dict(b, op='history', room_instance='stale'), status=409)
        self.api('create-room.php', dict(CREATE, mode='e2ee-v1', envelopeVersion=1))
        self.api(helper, dict(CREATE, op='enter', create=True), status=409)
        legacy = dict(room='old', client_id=a['client_id'])
        self.api('client-ping.php', legacy)
        self.api(helper, dict(legacy, op='enter'), status=409)
        self.api('set-encryption.php', dict(legacy, action='disable'))
        self.assertEqual(self.api(helper, dict(legacy, op='enter'))['mode'], 'legacy')
        written = self.api(helper, dict(legacy, op='text', text='old', request_id='1' * 32))
        self.assertEqual(self.api(helper, dict(legacy, op='history'))[0]['id'], written['id'])
        self.api('set-encryption.php', dict(legacy, action='enable'))
        self.api(helper, dict(legacy, op='history'), status=409)
        self.api(helper, dict(legacy, op='file', request_id='3' * 32), blob=BOOK, status=409)

    def test_real_upload_name_is_reclaimed_on_expiry(self):
        fields = dict(self.compat(), request_id='2' * 32)
        name = self.api('upload.php', fields, blob=BOOK)['filename']
        saved = json.loads(self.path().read_text())
        self.path().write_text(json.dumps(dict(saved, last_access=1)))
        self.assertTrue(self.api('helper-fixture.php', dict(op='cleanup'))['success'])
        self.assertFalse(self.path().exists())
        self.assertFalse((self.php.web / 'uploads' / name).exists())

    def test_expired_delivery_is_hidden_before_lazy_cleanup(self):
        now = int(time.time())
        self.path().write_text(json.dumps(dict(mode='drop-v1', created=now - 3601,
                               room_instance='c' * 32, files=[], messages=[], last_access=now)))
        self.assertFalse(self.api('room-info.php', query={'room': CREATE['room']})['exists'])
        self.assertTrue(self.path().exists())  # probe must remain read-only

    def test_recreate_expired_delivery_before_lazy_cleanup(self):
        # Suppress only the random sweep in the disposable copy, not the locked create path.
        config = self.php.web / 'api/config.php'
        source = config.read_text()
        self.assertEqual(source.count('rand(1, 10) === 1'), 1)
        config.write_text(source.replace('rand(1, 10) === 1', 'false'))
        issued = self.api('drop.php', blob=BOOK)
        room = issued['room']
        path = self.path(room)
        old_file = self.php.web / 'uploads' / issued['filename']
        expired = int(time.time()) - 3601
        state = json.loads(path.read_text())
        path.write_text(json.dumps(dict(state, created=expired)))
        os.utime(old_file, (expired, expired))
        self.assertFalse(self.api('room-info.php', query={'room': room})['exists'])
        self.assertTrue(path.exists() and old_file.exists())
        fresh = self.api('create-room.php', dict(CREATE, room=room))
        self.assertNotEqual(fresh['room_instance'], issued['room_instance'])
        self.assertEqual(json.loads(path.read_text())['files'], [])
        old_link = dict(room=room, room_instance=issued['room_instance'], file=issued['filename'])
        self.assertNotEqual(self.raw('download.php', query=old_link)[0], 200)
        self.assertTrue(self.api('helper-fixture.php', dict(op='cleanup'))['success'])
        self.assertFalse(old_file.exists())
        self.assertEqual(json.loads(path.read_text())['room_instance'], fresh['room_instance'])

    def test_drop_late_lookup_and_isolation(self):
        helper = 'helper-fixture.php'
        issued = self.api('drop.php', blob=BOOK)
        self.assertEqual(set(issued), {'room', 'room_instance', 'name', 'size', 'filename', 'expires_at'})
        self.assertRegex(issued['room'], '^[0-9]{6}$')
        self.assertRegex(issued['room_instance'], '^[a-f0-9]{32}$')
        self.assertEqual((issued['name'], issued['size']), (BOOK[0], len(BOOK[2])))
        room = issued['room']
        path = self.path(room)
        before = path.read_bytes()
        self.assertEqual(issued['expires_at'], json.loads(before)['created'] + 3600)
        self.assertEqual(self.api('drop.php', query={'room': room}), issued)
        self.assertEqual(self.api(helper, dict(op='lookup', room=room)), issued)
        info = self.api('room-info.php', query={'room': room})
        self.assertTrue(info['exists'])
        self.assertEqual(info['mode'], 'drop-v1')
        self.assertEqual(info['room_instance'], issued['room_instance'])
        self.assertEqual(info['expires_at'], issued['expires_at'])
        link = dict(room=room, file=issued['filename'], room_instance=issued['room_instance'])
        self.download(link, BOOK)
        self.assertEqual(self.raw('download.php', query=dict(link, room_instance='old'))[0], 409)
        self.assertEqual(self.raw('download.php', query=dict(room=room, file=link['file']))[0], 409)
        fields = dict(room=room, client_id=CREATE['client_id'], request_id='2' * 32)
        self.assertEqual(self.api(helper, dict(fields, op='enter', create=True), status=409), 'DROP_ROOM')
        for mode in ['compat-v1', 'e2ee-v1']:
            create = dict(fields, mode=mode)
            if mode == 'e2ee-v1':
                create['envelopeVersion'] = 1
            self.assertEqual(self.api('create-room.php', create, status=409), 'ROOM_EXISTS')
        for endpoint in ['client-ping.php', 'get-history.php', 'get-stats.php', 'request-status.php']:
            with self.subTest(endpoint=endpoint):
                self.api(endpoint, query=dict(fields, operation='upload'), status=409)
        for endpoint, changes in [('join-room.php', dict(mode='drop-v1', room_instance=issued['room_instance'])),
                                  ('client-ping.php', {}), ('clear-room.php', {}),
                                  ('client-manage.php', dict(action='kick', target_id='anotherclient')),
                                  ('set-encryption.php', dict(action='enable')), ('consume-message.php', dict(id=1)),
                                  ('send-message.php', dict(message=dict(encrypted=False, data='not a chat')))]:
            with self.subTest(endpoint=endpoint):
                self.api(endpoint, dict(fields, **changes), status=409)
        self.api('upload.php', fields, blob=BOOK, status=409)
        self.api('resumable-upload.php', dict(fields, action='init', file_name=BOOK[0],
                 file_type=BOOK[1], size=len(BOOK[2])), blob=BOOK, status=409)
        self.assertEqual(path.read_bytes(), before)
        self.assertEqual([p.name for p in (self.php.web / 'uploads').iterdir()], [issued['filename']])

    def test_drop_php_creation_expiry_and_cleanup(self):
        helper = 'helper-fixture.php'
        issued = self.api(helper, dict(op='newdrop'), blob=BOOK)
        self.assertEqual(self.api('drop.php', query={'room': issued['room']}), issued)
        path = self.path(issued['room'])
        data = json.loads(path.read_text())
        data['created'] = int(time.time()) - 3601
        data['last_access'] = int(time.time())  # cannot extend a fixed delivery
        path.write_text(json.dumps(data))
        query = dict(room=issued['room'])
        self.assertFalse(self.api('room-info.php', query=query)['exists'])
        self.api('drop.php', query=query, status=404)
        self.api(helper, dict(query, op='lookup'), status=404)
        link = dict(query, file=issued['filename'], room_instance=issued['room_instance'])
        self.assertEqual(self.raw('download.php', query=link)[0], 404)
        self.assertTrue(self.api(helper, dict(op='cleanup'))['success'])
        self.assertFalse(path.exists())
        self.assertFalse((self.php.web / 'uploads' / issued['filename']).exists())
        self.assertNotEqual(self.api('create-room.php', dict(CREATE, **query))['room_instance'], link['room_instance'])
        self.api('drop.php', query=query, status=404)

    def test_drop_input_and_admission(self):
        self.api('drop.php', dict(room='111111'), blob=BOOK, status=400)
        self.api('drop.php', {}, status=400)
        self.api('drop.php', blob=('other.bin', 'application/octet-stream', b'other'), status=400)
        for room in ['123', 'notpin', '123456\n', '../123456']:
            self.api('drop.php', query={'room': room}, status=400)
        self.assertFalse(list((self.php.web / 'uploads').iterdir()))
        self.assertFalse(list((self.php.web / 'rooms').glob('*.json')))
        self.assertEqual(self.raw('compat.php')[0], 404)

    def test_drop_retry_collisions_in_shared_namespace(self):
        # Force only the random draw in this disposable server; keep the real
        # candidate selection loop, room lock, HTTP file move and commit.
        module = self.php.web / 'api/compat.php'
        source = module.read_text()
        self.assertEqual(source.count('random_int(0, 999999)'), 1)
        module.write_text(source.replace('random_int(0, 999999)', '123 + $attempt'))
        self.compat()
        self.api('create-room.php', dict(CREATE, room='000124', mode='e2ee-v1', envelopeVersion=1))
        self.api('client-ping.php', dict(room='000125', client_id=CREATE['client_id']))
        initial = {n: self.path(n).read_bytes() for n in ['000123', '000124', '000125']}
        first = self.api('drop.php', blob=BOOK)
        second = self.api('drop.php', blob=('second.txt', 'text/plain', b'two'))
        self.assertEqual((first['room'], second['room']), ('000126', '000127'))
        self.assertEqual(self.api('drop.php', query={'room': '000126'}), first)
        self.assertEqual(self.api('drop.php', query={'room': '000127'}), second)
        for n, previous in initial.items():
            self.assertEqual(self.path(n).read_bytes(), previous)
        self.assertEqual(len(list((self.php.web / 'uploads').iterdir())), 2)

    def test_drop_budget_shared_with_php_helpers(self):
        self.api('helper-fixture.php', dict(op='newdrop'), blob=BOOK)
        for _ in range(29):
            self.api('drop.php', blob=BOOK)
        self.api('drop.php', blob=BOOK, status=429)
        self.assertEqual(len(list((self.php.web / 'uploads').iterdir())), 30)
        self.assertEqual(len(list((self.php.web / 'rooms').glob('*.json'))), 30)


if __name__ == '__main__':
    unittest.main(verbosity=2)
