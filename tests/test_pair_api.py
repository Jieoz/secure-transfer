"""Pairing relay state transitions, on an isolated real PHP store."""
import hashlib
import json
import secrets
import unittest
import urllib.error
from php_server import IsolatedPHP


def sha(value):
    return hashlib.sha256(value.encode('ascii')).hexdigest()


class PairRelay(unittest.TestCase):
    def setUp(self):
        self.server = IsolatedPHP().__enter__()
        self.addCleanup(self.server.__exit__)
        self.host, self.peer, self.other = (secrets.token_hex(16) for _ in range(3))
        self.grant = secrets.token_hex(32)
        self.room = '001239'
        self.fields = dict(room=self.room, mode='e2ee-v1', envelopeVersion=1)
        created = self.server.request('create-room.php', dict(self.fields, client_id=self.host,
            request_id=secrets.token_hex(16), pair_check=sha(self.grant)))
        self.fields['room_instance'] = created['room_instance']
        for client in (self.peer, self.other):
            self.server.request('join-room.php', dict(self.fields, client_id=client))
        self.path = self.server.web / 'rooms' / (self.room + '.json')
        self.ticket = secrets.token_hex(32)
        self.public = secrets.token_hex(32)
        self.pair_id = sha(self.ticket)
        self.box = secrets.token_hex(80)

    def call(self, client, action, **extras):
        return self.server.request('pair.php', dict(self.fields, action=action, client_id=client, **extras))

    def start(self):
        reply = self.call(self.peer, 'request', ticket=self.ticket, public=self.public)
        self.assertEqual(reply['state'], 'waiting')
        self.assertEqual(reply['check'], sha(self.grant))
        self.assertEqual(reply['id'], self.pair_id)

    def denied(self, code, client, action, **extras):
        with self.assertRaises(urllib.error.HTTPError) as err:
            self.call(client, action, **extras)
        with err.exception as response:
            self.assertEqual(response.code, code)
            self.assertFalse(json.load(response)['success'])

    def test_explicit_single_recipient_and_receipt_replay(self):
        self.start()
        self.start()
        before = self.path.read_bytes()
        inbox = self.call(self.host, 'inbox')['pending']
        self.assertEqual(len(inbox), 1)
        self.assertEqual(inbox[0]['public'], self.public)
        self.assertEqual(inbox[0]['id'], self.pair_id)
        self.assertNotIn(self.ticket, json.dumps(inbox))
        self.assertEqual(self.call(self.peer, 'inbox')['pending'], [])
        self.assertEqual(before, self.path.read_bytes(), 'read polling must not rewrite rooms')
        self.denied(403, self.other, 'approve', id=self.pair_id, grant=secrets.token_hex(32), box=self.box)
        self.denied(403, self.other, 'status', ticket=self.ticket)
        self.denied(409, self.host, 'inbox', room_instance='f' * 32)
        self.denied(400, self.host, 'approve', id=self.pair_id, grant=self.grant, box='')
        for _ in range(2):
            self.call(self.host, 'approve', id=self.pair_id, grant=self.grant, box=self.box)
            self.assertEqual(self.call(self.peer, 'status', ticket=self.ticket)['box'], self.box)
        self.denied(409, self.host, 'reject', id=self.pair_id, grant=self.grant)
        self.assertEqual(self.call(self.host, 'inbox')['pending'], [])
        for private in (self.ticket, self.grant):
            self.assertNotIn(private, self.path.read_text())

    def test_expiry_cancel_and_clear(self):
        self.start()
        data = json.loads(self.path.read_text())
        data['_pair_requests'][self.pair_id]['expires'] = 1
        self.path.write_text(json.dumps(data))
        self.assertEqual(self.call(self.host, 'inbox')['pending'], [])
        self.denied(404, self.peer, 'status', ticket=self.ticket)
        self.denied(404, self.host, 'approve', id=self.pair_id, grant=self.grant, box=self.box)
        self.ticket = secrets.token_hex(32)
        self.pair_id = sha(self.ticket)
        self.start()
        self.call(self.peer, 'cancel', ticket=self.ticket)
        self.assertEqual(self.call(self.host, 'inbox')['pending'], [])
        self.denied(409, self.host, 'approve', id=self.pair_id, grant=self.grant, box=self.box)
        self.server.request('clear-room.php', dict(self.fields, client_id=self.host))
        data = json.loads(self.path.read_text())
        self.assertEqual(data['pair_check'], sha(self.grant))
        self.assertFalse(data.get('_pair_requests'))

    def test_prior_room_without_verifier(self):
        data = json.loads(self.path.read_text())
        data.pop('pair_check', None)
        self.path.write_text(json.dumps(data))
        self.denied(409, self.peer, 'request', ticket=self.ticket, public=self.public)
        self.assertFalse(json.loads(self.path.read_text()).get('_pair_requests'))


if __name__ == '__main__':
    unittest.main()
