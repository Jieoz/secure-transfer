"""Cleanup CLI regression. All storage and processes are disposable."""
import fcntl
import hashlib
import json
import os
import subprocess
import time
import unittest
from test_api_idempotency import Fixture, PHP


class CleanupTests(Fixture):
    def cli(self, *args):
        result = subprocess.run(PHP + [str(self.web / 'bin/cleanup.php'), '--json'] + list(args), env=self.env, capture_output=True, text=True, timeout=10)
        try:
            summary = json.loads(result.stdout)
        except ValueError:
            summary = {'raw': result.stdout, 'stderr': result.stderr}
        return result.returncode, summary

    def test_cli_http_rejected_and_storage_busy(self):
        self.seed('expiredroom', last=1)
        code, _ = self.request('../bin/cleanup.php')
        self.assertEqual(code, 404)
        self.assertTrue(self.roompath('expiredroom').exists())
        with open(self.web / 'rooms/.storage.lock', 'a') as lock:
            fcntl.flock(lock, fcntl.LOCK_SH)
            code, summary = self.cli()
            self.assertEqual(code, 2, summary)
            self.assertEqual(summary['state'], 'busy')
            self.assertFalse(summary['success'])
            self.assertTrue(self.roompath('expiredroom').exists())
            fcntl.flock(lock, fcntl.LOCK_UN)

    def test_private_tasks_and_lock_contention(self):
        private = self.root / 'private' / ('cipheroom-resumable-' + hashlib.sha256(str(self.web.resolve()).encode()).hexdigest()[:20])
        private.mkdir(mode=0o700)
        expired = 'a' * 64
        active = 'b' * 64
        for task, expiry in [(expired, int(time.time()) - 1), (active, int(time.time()) + 3600)]:
            (private / (task + '.json')).write_text(json.dumps({'expires_at': expiry, 'complete': False, 'room': 'testroom', 'client_id': 'testclient01'}))
            part = private / (task + '.part')
            part.write_bytes(b'opaque')
            os.utime(part, (1, 1))
        other = self.root / 'private' / 'cipheroom-resumable-another-site'
        other.mkdir()
        sentinel = other / (expired + '.part')
        sentinel.write_bytes(b'untouched')
        self.assertEqual(self.cli('--dry-run')[1]['would_remove_tasks'], 2)
        self.assertTrue((private / (expired + '.json')).exists())
        with open(private / '.tasks.lock', 'a') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            code, summary = self.cli()
            self.assertEqual(code, 2, summary)
            self.assertGreater(summary['busy'], 0)
            self.assertFalse(summary['success'])
            fcntl.flock(lock, fcntl.LOCK_UN)
        code, summary = self.cli()
        self.assertEqual(code, 0, summary)
        self.assertEqual(summary['removed_tasks'], 2)
        self.assertFalse((private / (expired + '.json')).exists())
        self.assertTrue((private / (active + '.part')).exists())
        self.assertTrue(sentinel.exists())
        inode = (private / '.tasks.lock').stat().st_ino
        self.cli()
        self.assertEqual((private / '.tasks.lock').stat().st_ino, inode)

    def test_room_lock_busy_and_invalid_data(self):
        self.seed('expiredroom', last=1)
        lockpath = str(self.roompath('expiredroom')) + '.lock'
        with open(lockpath, 'a') as lock:
            inode = os.fstat(lock.fileno()).st_ino
            fcntl.flock(lock, fcntl.LOCK_EX)
            code, summary = self.cli()
            self.assertEqual(code, 2, summary)
            self.assertFalse(summary['success'])
            self.assertTrue(self.roompath('expiredroom').exists())
            fcntl.flock(lock, fcntl.LOCK_UN)
        self.cli()
        self.assertEqual(os.stat(lockpath).st_ino, inode)
        self.roompath().write_text('broken')
        code, summary = self.cli()
        self.assertEqual(code, 1, summary)
        self.assertGreater(summary['failed'], 0)
        self.assertFalse(summary['success'])

    def test_expired_active_dry_run(self):
        old = int(time.time()) - 7200
        self.seed('expiredroom', last=old)
        active = self.room()
        name = '123456789abcd.12345678_1700000001.txt'
        active['files'] = [{'id': 1, 'content': json.dumps({'filename': name})}]
        self.roompath().write_text(json.dumps(active))
        physical = self.web / 'uploads' / name
        physical.write_bytes(b'active reference')
        os.utime(physical, (old, old))
        orphan = self.web / 'uploads' / '123456789abcd.12345678_1700000002.txt'
        orphan.write_bytes(b'orphan')
        os.utime(orphan, (old, old))
        before = self.roompath().read_bytes()
        code, summary = self.cli('--dry-run')
        self.assertEqual(code, 0, summary)
        self.assertEqual(summary['would_remove_rooms'], 1)
        self.assertEqual(summary['would_remove_files'], 1)
        self.assertTrue(self.roompath('expiredroom').exists())
        self.assertTrue(orphan.exists())
        code, summary = self.cli()
        self.assertEqual(code, 0, summary)
        self.assertEqual(summary['removed_rooms'], 1)
        self.assertEqual(summary['removed_files'], 1)
        self.assertGreaterEqual(summary['finished_at'], summary['started_at'])
        self.assertFalse(self.roompath('expiredroom').exists())
        self.assertFalse(orphan.exists())
        self.assertTrue(physical.exists())
        self.assertEqual(before, self.roompath().read_bytes())


if __name__ == '__main__':
    unittest.main()
