"""Disposable real PHP server. No configured remote URLs or source runtime reads."""
import json
import os
from pathlib import Path
import shlex
import shutil
import socket
import subprocess
import tempfile
import time
import urllib.request

SOURCE = Path(__file__).resolve().parents[1]


class IsolatedPHP:
    def __init__(self, source=SOURCE, browser=False, mutate=None):
        self.source = Path(source)
        self.browser = browser
        self.mutate = mutate
        self.process = None

    def __enter__(self):
        self.temp = tempfile.TemporaryDirectory(prefix='cipheroom-test-')
        self.root = Path(self.temp.name)
        self.web = self.root / 'web'
        try:
            shutil.copytree(self.source / 'api', self.web / 'api')
            for name in ('rooms', 'uploads'):
                (self.web / name).mkdir()
            if self.browser:
                # Copy canonical browser sources and all local runtime dependencies.
                for item in self.source.iterdir():
                    if item.is_file() and item.suffix in ('.js', '.html', '.css'):
                        shutil.copy2(item, self.web / item.name)
                for directory in ('assets', 'vendor'):
                    shutil.copytree(self.source / directory, self.web / directory)
            private = self.root / 'private'
            private.mkdir(mode=0o700)
            self.env = dict(os.environ, TMPDIR=str(private))
            if self.mutate:
                self.mutate(self.web)
            with socket.socket() as sock:
                sock.bind(('127.0.0.1', 0))
                port = sock.getsockname()[1]
            self.url = 'http://127.0.0.1:%d' % port
            self.log = open(self.root / 'php.log', 'w+')
            self.process = subprocess.Popen(
                shlex.split(os.environ.get('PHP_CMD', 'php')) +
                ['-d', 'upload_max_filesize=510M', '-d', 'post_max_size=512M',
                 '-d', 'display_errors=0', '-S', '127.0.0.1:%d' % port, '-t', str(self.web)],
                cwd=self.web, env=self.env, stdout=self.log, stderr=self.log)
            for _ in range(100):
                if self.process.poll() is not None:
                    raise RuntimeError('PHP exited during startup')
                try:
                    with socket.create_connection(('127.0.0.1', port), timeout=.1):
                        return self
                except OSError:
                    time.sleep(.03)
            raise RuntimeError('PHP readiness timeout')
        except BaseException:
            self.__exit__(None, None, None)
            raise

    def __exit__(self, *_):
        if self.process and self.process.poll() is None:
            self.process.terminate()
            try:
                self.process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait(timeout=5)
        if hasattr(self, 'log'):
            self.log.close()
        self.temp.cleanup()

    def request(self, endpoint, payload=None, query=None):
        from urllib.parse import urlencode
        suffix = '?' + urlencode(query) if query else ''
        body = None if payload is None else json.dumps(payload).encode()
        req = urllib.request.Request(self.url + '/api/' + endpoint + suffix,
                                     data=body, headers={'Content-Type': 'application/json'})
        http = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with http.open(req, timeout=10) as response:
            result = json.load(response)
        if result.get('success') is not True:
            raise AssertionError(result)
        return result['data']
