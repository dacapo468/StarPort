import json
from pathlib import Path
import runpy
import tempfile
import unittest


class InstalledThemeScan(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix='starport-installed-scan-')
        self.addCleanup(temp.cleanup)
        self.approved = Path(temp.name) / 'approved'
        self.installed = Path(temp.name) / 'installed'
        script = Path(__file__).resolve().parents[1] / 'scripts/release/public-snapshot.py'
        scanner = runpy.run_path(str(script))
        self.scan = scanner['scan']
        self.scan.__globals__['ROOT'] = self.approved
        for name in scanner['INSTALLED_REQUIRED']:
            self.put(self.installed, name, 'fixture')
        for name, data in {
            'src/workshop/catalog.json': '{"items":[],"sequence":1}',
            'src/workshop/catalog-v2.json': '{"items":[],"sequence":2}',
            'src/workshop/keys.json': '{}',
        }.items():
            self.put(self.approved, name, data)
            self.put(self.installed, name, data)
        self.version('0.5.0')

    @staticmethod
    def put(root, name, data):
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(data, encoding='utf-8')

    def version(self, value):
        self.put(self.installed, 'starport-release.json', json.dumps({'version': value}))

    def test_installed_release_requires_legacy_and_v2_catalogs(self):
        self.assertTrue(self.scan(self.installed, installed=True))
        for name in ['src/workshop/catalog-v2.json', 'src/workshop/catalog.json']:
            with self.subTest(name=name):
                (self.installed / name).unlink()
                with self.assertRaises(SystemExit) as error:
                    self.scan(self.installed, installed=True)
                self.assertEqual(str(error.exception), name + ': missing')
                self.put(self.installed, name, (self.approved / name).read_text(encoding='utf-8'))

    def test_installed_release_requires_theme_entry_point(self):
        (self.installed / 'public/theme.js').unlink()
        with self.assertRaises(SystemExit) as error:
            self.scan(self.installed, installed=True)
        self.assertEqual(str(error.exception), 'public/theme.js: missing')

    def test_installed_release_requires_round_two_core_files(self):
        for name in ('public/theme-command.js', 'public/download-status.js',
                     'src/net-proxy.mjs', 'src/voice/archives.mjs'):
            with self.subTest(name=name):
                (self.installed / name).unlink()
                with self.assertRaises(SystemExit) as error:
                    self.scan(self.installed, installed=True)
                self.assertEqual(str(error.exception), name + ': missing')
                self.put(self.installed, name, 'fixture')

    def test_retired_plugins_stay_out_of_the_release(self):
        item = {'id': 'computer-use', 'type': 'plugin', 'source': 'official', 'bytes': 0, 'sha256': ''}
        for root in (self.approved, self.installed):
            self.put(root, 'src/workshop/catalog-v2.json', json.dumps({'items': [item], 'sequence': 2}))
        self.assertTrue(self.scan(self.installed, installed=True))
        self.put(self.installed, 'first-view/computer-use.zip', '')
        with self.assertRaises(SystemExit) as error:
            self.scan(self.installed, installed=True)
        self.assertEqual(str(error.exception), 'first-view/computer-use.zip: excluded path or link')

    def test_missing_approved_v2_does_not_fall_back_to_legacy(self):
        (self.approved / 'src/workshop/catalog-v2.json').unlink()
        with self.assertRaises(SystemExit) as error:
            self.scan(self.installed, installed=True)
        self.assertEqual(str(error.exception), 'src/workshop/catalog-v2.json: missing approved Workshop metadata')

    def test_versions_before_v2_keep_legacy_catalog_compatibility(self):
        (self.installed / 'src/workshop/catalog-v2.json').unlink()
        (self.approved / 'src/workshop/catalog-v2.json').unlink()
        for version in ['0.4.0', '0.5.0-rc.1']:
            with self.subTest(version=version):
                self.version(version)
                self.assertTrue(self.scan(self.installed, installed=True))


if __name__ == '__main__':
    unittest.main()
