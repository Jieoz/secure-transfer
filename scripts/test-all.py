#!/usr/bin/env python3
"""One local/CI command. Required lanes missing => nonzero, never a green skip."""
import os
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'tests'))
from php_server import IsolatedPHP

REQUIRED = ('tests/backend-regression.py', 'tests/test_sequence.py', 'tests/test_assets.py',
            'tests/test_api_idempotency.py', 'tests/test_cleanup.py',
            'tests/browser-core.cjs', 'tests/frontend-reliability.cjs',
            'tests/test_e2ee_api.py', 'tests/stream-crypto.cjs', 'tests/key-lifecycle.cjs',
            'tests/e2ee-client.cjs', 'tests/lite-compat.cjs', 'scripts/check-stream-vendor.cjs',
            'tests/pairing.cjs', 'tests/old-browser.cjs', 'tests/spoken-ui.cjs',
            'tests/test_compat_api.py', 'tests/test_pair_api.py', 'tests/cross-edition.cjs')
PHP_BROWSER = ('browser-core.cjs', 'lite-compat.cjs', 'e2ee-client.cjs',
               'pairing.cjs', 'old-browser.cjs', 'spoken-ui.cjs', 'cross-edition.cjs')


def run(command, env=None):
    print('+ ' + ' '.join(map(str, command)), flush=True)
    subprocess.run(command, cwd=ROOT, env=env, check=True, timeout=180)


def main():
    missing = [name for name in REQUIRED if not (ROOT / name).is_file()]
    # Exercise available files even in a lane checkout, but fail at the end if incomplete.
    if missing:
        print('INCOMPLETE integration: missing required files: ' + ', '.join(missing), flush=True)
    run([sys.executable, 'tests/backend-regression.py'])
    run([sys.executable, '-m', 'unittest', 'discover', '-s', 'tests', '-p', 'test_*.py', '-v'])
    run(['node', 'scripts/check-stream-vendor.cjs'])
    for name in PHP_BROWSER:
        with IsolatedPHP(browser=True) as server:
            env = dict(os.environ, CIPHEROOM_TEST_URL=server.url, CIPHEROOM_TEST_ROOT=str(server.web))
            run(['node', 'tests/' + name], env)
    # New directly runnable Node regressions are picked up without changing this runner.
    for script in sorted((ROOT / 'tests').glob('*.cjs')):
        if script.name not in PHP_BROWSER:
            run(['node', str(script)], dict(os.environ, CIPHEROOM_BROWSER_QA='1'))
    if missing:
        print('FAIL: required test lanes are absent; integration is not green.', flush=True)
        return 2
    print('PASS: all required lanes executed.', flush=True)
    return 0


if __name__ == '__main__':
    try:
        raise SystemExit(main())
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired) as error:
        print('FAIL: ' + str(error), file=sys.stderr)
        raise SystemExit(1)
