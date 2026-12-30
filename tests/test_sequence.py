"""Real endpoint regressions adapted from delivery-clear-fix/sequence-checks.py."""
import json
import time
import unittest
from php_server import IsolatedPHP

CLIENT = 'regressionclient01'
LATE = 'lateregression01'


def seed(server, room, ids=(), sequence=None, baseline=0):
    now = int(time.time())
    data = {'messages': [{'id': i, 'type': 'message',
                         'content': {'encrypted': False, 'data': 'synthetic'},
                         'timestamp': now} for i in ids], 'files': [],
            'clients': {CLIENT: {'id': CLIENT, 'joined_at': now, 'last_seen': now,
                                 'baseline_id': baseline}},
            'created': now, 'last_access': now, 'kicked': {},
            'encryption': {'enabled': False, 'key': None, 'updated_at': None, 'updated_by': None}}
    if sequence is not None:
        data['item_sequence'] = sequence
    (server.web / 'rooms' / (room + '.json')).write_text(json.dumps(data))


def send(server, room):
    return server.request('send-message.php', {'room': room, 'client_id': CLIENT,
                          'message': {'encrypted': False, 'data': 'synthetic message'}})['id']


def clear(server, room):
    return server.request('clear-room.php', {'room': room, 'client_id': CLIENT})


def history(server, room, client=CLIENT, after=0):
    return server.request('get-history.php', query={'room': room, 'client_id': client,
                          'after': after, 'clear_check': 1})


def assert_clear_sequence(test, server):
    seed(server, 'clearcase', [9], sequence=9)
    epoch = clear(server, 'clearcase')['clear_id']
    item = send(server, 'clearcase')
    result = history(server, 'clearcase')
    test.assertEqual(item, 10, 'clear must preserve the previous ID watermark')
    test.assertEqual([entry['id'] for entry in result['history']], [10])
    test.assertEqual(result['room_info']['clear_id'], epoch)


class SequenceRegression(unittest.TestCase):
    def setUp(self):
        self.server = self.enterContext(IsolatedPHP())

    def test_clear_preserves_watermark_and_first_message(self):
        assert_clear_sequence(self, self.server)

    def test_late_join_after_clear_receives_first_new_message(self):
        s = self.server
        seed(s, 'latecase', [9], sequence=9)
        joined = s.request('client-ping.php', {'room': 'latecase', 'client_id': LATE, 'ua': 'fixture'})
        self.assertEqual(joined['client']['baseline_id'], 9)
        clear(s, 'latecase')
        self.assertEqual(send(s, 'latecase'), 10)
        self.assertEqual([e['id'] for e in history(s, 'latecase', LATE)['history']], [10])

    def test_consume_highest_legacy_record_does_not_reuse_id(self):
        s = self.server
        seed(s, 'consume1', [4, 17])
        s.request('consume-message.php', {'room': 'consume1', 'client_id': CLIENT, 'id': 17})
        self.assertEqual(send(s, 'consume1'), 18)
        self.assertEqual([e['id'] for e in history(s, 'consume1', after=17)['history']], [18])

    def test_retained_baseline_above_live_records_is_not_suppressed(self):
        s = self.server
        seed(s, 'polluted1', [1], baseline=9)
        self.assertEqual(send(s, 'polluted1'), 10)
        self.assertEqual([e['id'] for e in history(s, 'polluted1')['history']], [10])
        stored = json.loads((s.web / 'rooms/polluted1.json').read_text())
        self.assertEqual(stored['clients'][CLIENT]['baseline_id'], 9)

    def test_repeated_clear_keeps_monotonic_cursor(self):
        s = self.server
        seed(s, 'repeat1', [1], sequence=30, baseline=41)
        clear(s, 'repeat1')
        clear(s, 'repeat1')
        self.assertEqual(send(s, 'repeat1'), 42)
        clear(s, 'repeat1')
        self.assertEqual(send(s, 'repeat1'), 43)
        s.request('consume-message.php', {'room': 'repeat1', 'client_id': CLIENT, 'id': 43})
        clear(s, 'repeat1')
        self.assertEqual(send(s, 'repeat1'), 44)
        self.assertEqual([e['id'] for e in history(s, 'repeat1', after=43)['history']], [44])

    def test_mutation_control_detects_clear_watermark_rollback(self):
        # Reintroduce the historical clear reset in a second disposable code copy.
        # A passing control means the SAME behavioral assertion rejected the mutant.
        def mutate(web):
            path = web / 'api/clear-room.php'
            original = path.read_text()
            needle = "'item_sequence' => nextItemId($roomData) - 1,"
            self.assertEqual(original.count(needle), 1, 'mutation target drifted; update control')
            path.write_text(original.replace(needle, "'item_sequence' => 0,"))
        with IsolatedPHP(mutate=mutate) as mutant:
            with self.assertRaisesRegex(AssertionError, 'clear must preserve') as rejected:
                assert_clear_sequence(self, mutant)
            self.assertIn('1 != 10', str(rejected.exception))
            print('PASS mutation control: real clear rollback returned ID 1; expected 10', flush=True)


if __name__ == '__main__':
    unittest.main(verbosity=2)
