"""HTML must serve the same canonical JS/CSS that regressions inspect."""
from html.parser import HTMLParser
from pathlib import Path, PurePosixPath
import unittest
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
CANONICAL = {'app.js', 'qrcode.js', 'workspace-ui.js', 'ui.css'}


class Resources(HTMLParser):
    def __init__(self):
        super().__init__()
        self.paths = []

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == 'script' and attrs.get('src'):
            self.paths.append(attrs['src'])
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
            if name not in CANONICAL:
                continue  # In particular: never inspect crypto.js.
            self.assertFalse(url.scheme or url.netloc, 'canonical assets must be local')
            served = (ROOT / url.path).resolve()
            self.assertTrue(served.is_relative_to(ROOT), 'asset escaped checkout')
            self.assertTrue(served.is_file(), value + ' does not exist')
            self.assertEqual(served.read_bytes(), (ROOT / name).read_bytes(),
                             'HTML serves stale ' + value + ' rather than canonical ' + name)
            self.assertNotIn(name, seen, 'canonical asset is loaded twice')
            seen.add(name)
            directories.add(str(PurePosixPath(url.path).parent))
        self.assertEqual(seen, CANONICAL, 'index must load every canonical runtime asset')
        self.assertEqual(len(directories), 1, 'HTML mixes asset generations')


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
