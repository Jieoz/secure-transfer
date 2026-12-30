"""E2EE business contracts only; real PHP copies, no cryptographic analysis."""
import concurrent.futures
import json
import time
import unittest
from test_api_idempotency import Fixture


class E2EEAPI(Fixture):
    def create(self, **extra):
        fields = dict(room='newroom', client_id='testclient01', ua='fixture', mode='e2ee-v1', envelopeVersion=1, request_id='create_request_0001')
        fields.update(extra)
        return self.request('create-room.php', fields)

    def test_create_replay_parallel_join_and_public_state(self):
        first = self.create()
        self.assertEqual(first[0], 200, first)
        self.assertTrue(first[1]['success'], first)
        data = first[1]['data']
        self.assertRegex(data['room_instance'], r'^[a-f0-9]{32}$')
        self.assertEqual(data['encryption'], dict(mode='e2ee-v1', enabled=True, envelopeVersion=1))
        self.assertEqual(first, self.create())
        self.assertEqual(self.create(request_id='create_request_0002')[0], 409)
        self.assertEqual(self.create(client_id='otherclient01')[0], 409)
        self.assertNotIn('key', self.room('newroom')['encryption'])
        join = dict(room='newroom', client_id='otherclient01', mode='e2ee-v1', envelopeVersion=1)
        self.assertTrue(self.request('join-room.php', join)[1]['success'])
        self.assertEqual(self.request('join-room.php', dict(join, room='absentroom'))[0], 404)
        self.assertFalse(self.roompath('absentroom').exists())
        self.assertEqual(self.request('join-room.php', dict(join, mode='legacy'))[0], 409)
        for endpoint, payload, query in [('client-ping.php', dict(join, ua='fixture'), None), ('client-ping.php', None, {'room': 'newroom'}), ('get-history.php', None, {'room': 'newroom'})]:
            state = self.request(endpoint, payload, query=query)[1]['data']
            self.assertEqual(state['encryption'], data['encryption'])
            self.assertNotIn('key', state['encryption'])
        with concurrent.futures.ThreadPoolExecutor(3) as pool:
            rows = list(pool.map(lambda i: self.request('create-room.php', dict(room='racecreate', client_id='testclient01', mode='e2ee-v1', envelopeVersion=1, request_id='create_parallel_%02d' % i), base=i), range(3)))
        self.assertEqual(sorted(row[0] for row in rows), [200, 409, 409])

    def test_prefixed_message_envelope_replays_unchanged(self):
        self.create()
        # The browser carries the prefix in data, not in a second iv property.
        message = dict(encrypted=True, envelopeVersion=1, data='b3BhcXVlLWJyb3dzZXItZW52ZWxvcGU=')
        first = self.send(room='newroom', message=message)
        self.assertTrue(first[1]['success'], first)
        self.assertEqual(first, self.send(room='newroom', message=message))
        self.assertEqual([m['content'] for m in self.room('newroom')['messages']], [message])
        for invalid in (dict(iv=None), dict(data=''), dict(data='x' * 1048577)):
            status, body = self.send(room='newroom', message=dict(message, **invalid), request_id='invalid_request_001')
            self.assertEqual(status, 400)
            self.assertFalse(body['success'])

    def test_message_strict_receipts_and_clear_instance(self):
        instance = self.create()[1]['data']['room_instance']
        valid = dict(encrypted=True, envelopeVersion=1, iv='aXY=', data='b3BhcXVl')
        for changes in [dict(encrypted=False), dict(encrypted='true'), dict(envelopeVersion='1'), dict(envelopeVersion=2), dict(iv=[]), dict(data=[])]:
            result = self.send(room='newroom', message=dict(valid, **changes))
            self.assertFalse(result[1]['success'], result)
        first = self.send(room='newroom', message=valid)
        self.assertTrue(first[1]['success'], first)
        self.assertEqual(first, self.send(room='newroom', message=valid))
        self.assertEqual(self.send(room='newroom', message=dict(valid, data='other'))[0], 409)
        for action in ['disable', 'enable']:
            self.assertFalse(self.request('set-encryption.php', dict(room='newroom', client_id='testclient01', action=action))[1]['success'])
        self.request('clear-room.php', dict(room='newroom', client_id='testclient01'))
        room = self.room('newroom')
        self.assertEqual(room['mode'], 'e2ee-v1')
        self.assertEqual(room['room_instance'], instance)
        self.assertEqual(room['envelopeVersion'], 1)
        self.assertNotIn('key', room['encryption'])
        self.assertEqual(self.send(room='newroom', message=valid)[1]['data']['request_state'], 'removed')
        second = self.send(room='newroom', message=valid, request_id='request_00000002')
        self.assertGreater(second[1]['data']['id'], first[1]['data']['id'])

    @staticmethod
    def descriptor(size=3, **extra):
        data = dict(format='cipheroom-secretstream-v1', id='prepared_00000001', size=size, chunkBytes=1048576, count=1, iv='opaque-iv', manifest='opaque-sealed-manifest')
        data.update(extra)
        return data

    def uploadfields(self, size=3, **extra):
        fields = dict(room='newroom', client_id='testclient01', request_id='upload_request_0001', encrypted='true', envelopeVersion='1', originalName='encrypted.bin', originalType='application/octet-stream', originalSize=str(size), fileEnvelope=json.dumps(self.descriptor(size)))
        fields.update(extra)
        return fields

    def test_direct_envelope_metadata_receipt_and_bounds(self):
        self.create()
        fields = self.uploadfields()
        blob = ('encrypted.bin', 'application/octet-stream', b'abc')
        first = self.request('upload.php', fields, blob=blob)
        self.assertTrue(first[1]['success'], first)
        self.assertEqual(first, self.request('upload.php', fields, blob=blob))
        content = json.loads(self.room('newroom')['files'][0]['content'])
        self.assertEqual(content['fileEnvelope'], self.descriptor())
        self.assertEqual(content['size'], 3)
        self.assertEqual(content['name'], 'encrypted.bin')
        self.assertEqual(content['type'], 'application/octet-stream')
        self.assertEqual(content['envelopeVersion'], 1)
        self.assertNotIn('voice', content)
        changed = self.uploadfields(fileEnvelope=json.dumps(self.descriptor(manifest='other-sealed-bytes')))
        self.assertEqual(self.request('upload.php', changed, blob=blob)[0], 409)
        for changes in [dict(encrypted='false'), dict(envelopeVersion='2'), dict(originalName='private-name.txt'), dict(originalType='text/plain'), dict(originalSize='4'), dict(isVoice='true'), dict(fileEnvelope='x'*16385), dict(fileEnvelope='{}'), dict(fileEnvelope=json.dumps(self.descriptor(size=4))), dict(fileEnvelope=json.dumps(self.descriptor(format='unknown'))), dict(fileEnvelope=json.dumps(self.descriptor(key='must-not-store')))]:
            status, body = self.request('upload.php', self.uploadfields(request_id='another_upload_0001', **changes), blob=blob)
            self.assertFalse(body['success'], (changes, status, body))
        history = self.request('get-history.php', query={'room':'newroom'})[1]['data']['history']
        self.assertEqual(json.loads(history[0]['content'])['fileEnvelope'], self.descriptor())

    def test_resumable_envelope_resume_complete_gate_and_wiremax(self):
        self.create()
        fields = self.uploadfields()
        fields.update(action='init', size='3', file_name='encrypted.bin', file_type='application/octet-stream')
        first = self.request('resumable-upload.php', fields, blob=('ignored', 'application/octet-stream', b''))
        self.assertTrue(first[1]['success'], first)
        upload = first[1]['data']['upload_id']
        taskpath = next((self.root/'private').glob('cipheroom-resumable-*/'+upload+'.json'))
        task = json.loads(taskpath.read_text())
        self.assertEqual(task['metadata']['fileEnvelope'], self.descriptor())
        request = dict(room='newroom', client_id='testclient01', upload_id=upload)
        self.assertEqual(self.request('resumable-upload.php', dict(request, action='chunk', offset='0'), blob=('chunk','application/octet-stream',b'abc'))[1]['data']['offset'], 3)
        self.assertEqual(self.request('resumable-upload.php', dict(request, action='status'), blob=('ignored','application/octet-stream',b''))[1]['data']['offset'], 3)
        broken = dict(task, offset=3, metadata=dict(task['metadata'], encrypted=False))
        taskpath.write_text(json.dumps(broken))
        self.assertFalse(self.request('resumable-upload.php', dict(request, action='complete'), blob=('ignored','application/octet-stream',b''))[1]['success'])
        task['offset'] = 3
        taskpath.write_text(json.dumps(task))
        done = self.request('resumable-upload.php', dict(request, action='complete'), blob=('ignored','application/octet-stream',b''))
        self.assertTrue(done[1]['success'], done)
        self.assertEqual(done, self.request('resumable-upload.php', dict(request, action='complete'), blob=('ignored','application/octet-stream',b'')))
        self.assertEqual(json.loads(self.room('newroom')['files'][0]['content'])['fileEnvelope'], self.descriptor())
        for size in [524288000, 524288001]:
            init = dict(self.uploadfields(size), action='init', size=str(size), file_name='encrypted.bin', file_type='application/octet-stream')
            outcome = self.request('resumable-upload.php', init, blob=('ignored','application/octet-stream',b''))
            self.assertEqual(outcome[1]['success'], size == 524288000, outcome)
        invalid = dict(fields, encrypted='false')
        self.assertFalse(self.request('resumable-upload.php', invalid, blob=('ignored','application/octet-stream',b''))[1]['success'])

    def test_descriptor_exact_16k_and_legacy_implicit(self):
        self.create()
        envelope = self.descriptor(manifest='')
        raw = json.dumps(envelope, separators=(',', ':'))
        envelope['manifest'] = 'x' * (16384 - len(raw.encode()))
        raw = json.dumps(envelope, separators=(',', ':'))
        self.assertEqual(len(raw.encode()), 16384)
        blob = ('encrypted.bin', 'application/octet-stream', b'abc')
        accepted = self.request('upload.php', self.uploadfields(fileEnvelope=raw), blob=blob)
        self.assertTrue(accepted[1]['success'], accepted)
        self.assertEqual(json.loads(self.room('newroom')['files'][0]['content'])['fileEnvelope'], envelope)
        self.assertFalse(self.request('upload.php', self.uploadfields(fileEnvelope=raw+' ', request_id='max_plus_one_0001'), blob=blob)[1]['success'])
        init = dict(self.uploadfields(fileEnvelope=raw), action='init', size='3', file_name='encrypted.bin', file_type='application/octet-stream')
        result = self.request('resumable-upload.php', init, blob=('ignored','application/octet-stream',b''))
        self.assertTrue(result[1]['success'], result)
        taskpath = next((self.root/'private').glob('cipheroom-resumable-*/'+result[1]['data']['upload_id']+'.json'))
        self.assertEqual(json.loads(taskpath.read_text())['metadata']['fileEnvelope'], envelope)
        old = self.request('client-ping.php', dict(room='oldimplicit', client_id='testclient01', ua='fixture'))
        self.assertTrue(old[1]['success'])
        self.assertNotEqual(self.room('oldimplicit').get('mode'), 'e2ee-v1')
        self.assertTrue(old[1]['data']['encryption']['key'])

    def test_mode_gate_observes_locked_commit_snapshot(self):
        import fcntl
        self.request('client-ping.php', dict(room='testroom', client_id='testclient01'))
        with open(str(self.roompath())+'.lock', 'r') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            with concurrent.futures.ThreadPoolExecutor(1) as pool:
                pending = pool.submit(self.send, message=dict(encrypted=False, data='must-not-commit'))
                try:
                    time.sleep(.1)
                    self.assertFalse(pending.done())
                    data = self.room()
                    data.update(mode='e2ee-v1', envelopeVersion=1, room_instance='a'*32)
                    self.roompath().write_text(json.dumps(data))
                finally:
                    fcntl.flock(lock, fcntl.LOCK_UN)
                self.assertFalse(pending.result()[1]['success'])
        self.assertEqual(self.room()['messages'], [])

    def test_join_kick_and_ping_mode_contract(self):
        self.create()
        for fields in [dict(mode='legacy', envelopeVersion=1), dict(mode='e2ee-v1', envelopeVersion=2)]:
            result = self.request('client-ping.php', dict(room='newroom', client_id='testclient01', **fields))
            self.assertFalse(result[1]['success'], result)
        for change in [dict(key='secret-marker'), dict(passphrase='password-marker'), dict(client_id=' paddedclient ')]:
            self.assertFalse(self.create(room='rejectroom', **change)[1]['success'])
            self.assertFalse(self.roompath('rejectroom').exists())
        room = self.room('newroom')
        room['kicked'] = {'otherclient01': int(time.time())}
        self.roompath('newroom').write_text(json.dumps(room))
        code, body = self.request('join-room.php', dict(room='newroom', client_id='otherclient01', mode='e2ee-v1', envelopeVersion=1))
        self.assertEqual(code, 403)
        self.assertEqual(body['error'], 'FORCE_DISCONNECT')
        self.assertNotIn('otherclient01', self.room('newroom')['clients'])

    def test_e2ee_rejects_secret_fields_and_wrong_instance_resume(self):
        self.create()
        message = dict(encrypted=True, envelopeVersion=1, iv='opaque-iv', data='opaque-data', key='secret-marker')
        self.assertFalse(self.send(room='newroom', message=message)[1]['success'])
        fields = dict(self.uploadfields(), action='init', size='3', file_name='encrypted.bin', file_type='application/octet-stream')
        upload = self.request('resumable-upload.php', fields, blob=('ignored','application/octet-stream',b''))[1]['data']['upload_id']
        room = self.room('newroom')
        room['room_instance'] = 'b'*32
        self.roompath('newroom').write_text(json.dumps(room))
        result = self.request('resumable-upload.php', dict(room='newroom', client_id='testclient01', upload_id=upload, action='chunk', offset='0'), blob=('chunk','application/octet-stream',b'abc'))
        self.assertEqual(result[0], 409)
        self.assertFalse(result[1]['success'])

    def test_recreated_room_rejects_late_actions_for_previous_instance(self):
        old = self.create()[1]['data']['room_instance']
        path = self.roompath('newroom')
        path.unlink()  # reproduce expiry in disposable storage
        new = self.create(request_id='second_creation_0002')[1]['data']['room_instance']
        self.assertNotEqual(old, new)
        before = path.read_bytes()
        args = dict(room='newroom', client_id='testclient01', room_instance=old,
                    mode='e2ee-v1', envelopeVersion=1)
        blob = ('encrypted.bin', 'application/octet-stream', b'abc')
        fields = self.uploadfields(room_instance=old)
        posted = dict(args, request_id='old_message_0001', message=dict(encrypted=True, envelopeVersion=1, data='opaque'))
        init = dict(fields, action='init', size='3', file_name=blob[0], file_type=blob[1])
        for endpoint, body, payload in [('join-room.php', args, None), ('client-ping.php', args, None),
                                        ('send-message.php', posted, None), ('upload.php', fields, blob),
                                        ('resumable-upload.php', init, blob), ('clear-room.php', args, None)]:
            with self.subTest(endpoint=endpoint):
                code, response = self.request(endpoint, body, blob=payload)
                self.assertEqual(code, 409)
                self.assertEqual(response['error'], 'ROOM_INSTANCE_MISMATCH')
                self.assertEqual(path.read_bytes(), before)
        self.assertEqual(self.request('send-message.php', dict(posted, room_instance=new))[0], 200)

    def test_expired_e2ee_requests_do_not_create_legacy_rooms(self):
        payload = dict(room='gonefixture', client_id='testclient01', mode='e2ee-v1', envelopeVersion=1)
        with self.subTest('history'):
            self.assertEqual(self.request('get-history.php', query={'room':'gonehistory', 'client_id':'testclient01'})[0], 404)
            self.assertFalse(self.roompath('gonehistory').exists())
        with self.subTest('existing legacy'):
            before = self.roompath().read_bytes()
            self.assertEqual(self.request('client-ping.php', dict(payload, room='testroom'))[0], 409)
            self.assertEqual(before, self.roompath().read_bytes())
        with self.subTest('heartbeat'):
            self.assertEqual(self.request('client-ping.php', payload)[0], 404)
            self.assertFalse(self.roompath('gonefixture').exists())
        with self.subTest('message'):
            message = dict(encrypted=True, envelopeVersion=1, data='opaque-client-message')
            self.assertEqual(self.send(room='gonemessage', message=message)[0], 404)
            self.assertFalse(self.roompath('gonemessage').exists())
            before = self.roompath().read_bytes()
            self.assertEqual(self.send(message=message)[0], 409)
            self.assertEqual(before, self.roompath().read_bytes())

    def test_probe_legacy_missing_read_only(self):
        before = self.roompath().read_bytes()
        info = self.request('room-info.php', query={'room': 'testroom'})[1]['data']
        self.assertEqual(info.get('mode'), 'legacy')
        self.assertTrue(info['exists'])
        self.assertIsNone(info['envelopeVersion'])
        self.assertIsNone(info['room_instance'])
        self.assertEqual(before, self.roompath().read_bytes())
        missing = self.request('room-info.php', query={'room': 'absentroom'})[1]['data']
        self.assertFalse(missing['exists'])
        self.assertIsNone(missing['mode'])
        self.assertFalse(self.roompath('absentroom').exists())


if __name__ == '__main__':
    unittest.main(verbosity=2)
