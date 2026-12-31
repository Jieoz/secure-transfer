"""HTML must serve the same canonical JS/CSS that regressions inspect."""
from html.parser import HTMLParser
from pathlib import Path, PurePosixPath
import unittest
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
CANONICAL = {'app.js', 'pairing.js', 'pairing.css', 'qrcode.js', 'workspace-ui.js', 'ui.css', 'crypto.js', 'stream-crypto.js',
             'libsodium-0.9.0.js', 'libsodium-wrappers-0.9.0.js'}


class Resources(HTMLParser):
    def __init__(self):
        super().__init__()
        self.paths = []

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == 'script':
            # Include both actual script references and the gated full-view manifest.
            self.paths.extend(attrs[key] or '' for key in ('src', 'data-src') if key in attrs)
        if tag == 'link' and attrs.get('rel') == 'stylesheet':
            self.paths.append(attrs.get('href', ''))


class ServedAssetsRegression(unittest.TestCase):
    def test_html_serves_current_canonical_assets(self):
        parser = Resources()
        parser.feed((ROOT / 'index.html').read_text())
        seen = set()
        directories = set()
        for value in parser.paths:
            url = urlsplit(value)
            name = PurePosixPath(url.path).name
            self.assertIn(name, CANONICAL, 'unexpected runtime dependency')
            self.assertFalse(url.scheme or url.netloc, 'canonical assets must be local')
            served = (ROOT / url.path).resolve()
            self.assertTrue(served.is_relative_to(ROOT), 'asset escaped checkout')
            self.assertTrue(served.is_file(), value + ' does not exist')
            source = ROOT / 'vendor' / name if name.startswith('libsodium') else ROOT / name
            self.assertTrue(served.read_bytes() == source.read_bytes(),
                            'HTML serves stale ' + value + ' rather than canonical ' + name)
            self.assertNotIn(name, seen, 'canonical asset is loaded twice')
            seen.add(name)
            directories.add(str(PurePosixPath(url.path).parent))
        self.assertEqual(seen, CANONICAL, 'index must load every canonical runtime asset')
        self.assertEqual(len(directories), 1, 'HTML mixes asset generations')
        directory = directories.pop()
        self.assertRegex(directory, r'^assets/cipheroom-[0-9]{8}-v[0-9]+$')
        order = [PurePosixPath(p).name for p in parser.paths]
        for first, second in [('libsodium-0.9.0.js', 'libsodium-wrappers-0.9.0.js'),
                              ('libsodium-wrappers-0.9.0.js', 'stream-crypto.js'),
                              ('stream-crypto.js', 'app.js'), ('crypto.js', 'app.js'),
                              ('app.js', 'pairing.js'), ('pairing.js', 'workspace-ui.js'),
                              ('app.js', 'workspace-ui.js'), ('qrcode.js', 'workspace-ui.js')]:
            self.assertLess(order.index(first), order.index(second))
        for notice in (ROOT / 'LICENSE-qrcode.txt', ROOT / 'vendor/libsodium-NOTICES'):
            self.assertTrue((ROOT / directory / notice.name).read_bytes() == notice.read_bytes())


class BrowserFixtureDependenciesRegression(unittest.TestCase):
    def test_browser_fixture_serves_offline_stream_dependencies(self):
        import urllib.error
        import urllib.request
        from php_server import IsolatedPHP
        dependencies = ('stream-crypto.js', 'vendor/libsodium-0.9.0.js',
                        'vendor/libsodium-wrappers-0.9.0.js')
        with IsolatedPHP(browser=True) as server:
            http = urllib.request.build_opener(urllib.request.ProxyHandler({}))
            for relative in dependencies:
                with self.subTest(asset=relative):
                    try:
                        response = http.open(server.url + '/' + relative, timeout=5)
                    except urllib.error.HTTPError as error:
                        with error:
                            self.assertEqual(error.code, 200, relative + ' must be served offline')
                        continue
                    with response:
                        self.assertEqual(response.status, 200)
                        actual = response.read()
                    self.assertEqual(actual, (ROOT / relative).read_bytes(),
                                     'browser fixture omits or changes a runtime dependency')


if __name__ == '__main__':
    unittest.main(verbosity=2)
