"""Synthetic release archive checks. Never open a live bundle."""
from hashlib import sha256
from io import BytesIO, StringIO
import os
import tarfile
import tempfile
import unittest
from unittest.mock import patch

from task_asset_archive import main

body = b'synthetic task content'
digest = sha256(body).hexdigest()
path = '/'.join(['a' * 64, 'b' * 64, digest])
entry = f'{path} {len(body)}\n'
current = 'task_assets_v1\n' + entry + 'complete\n'
legacy = 'legacy\ncomplete\n'


class TaskArchive(unittest.TestCase):
    def setUp(self):
        workspace = os.path.realpath('.tmp-storage-test')
        self.assertEqual(workspace, os.path.abspath('.tmp-storage-test'))
        with_dir = tempfile.TemporaryDirectory(dir=workspace)
        self.addCleanup(with_dir.cleanup)
        self.addCleanup(os.chdir, os.getcwd())
        os.chdir(with_dir.name)

    @staticmethod
    def archive(filename=path, content=body, link=False):
        with tarfile.open('task-assets.tar', 'w') as output:
            root = tarfile.TarInfo('./')
            root.type = tarfile.DIRTYPE
            output.addfile(root)
            obj = tarfile.TarInfo('./' + filename)
            if link:
                obj.type = tarfile.SYMTYPE
                obj.linkname = 'other'
                output.addfile(obj)
            else:
                obj.size = len(content)
                output.addfile(obj, BytesIO(content))

    @staticmethod
    def check(manifest, mode='task_assets_v1'):
        with patch('sys.stdin', StringIO(manifest)):
            main(mode)

    def test_legacy_and_manual_drills(self):
        self.check(legacy, 'legacy')
        self.check(current, 'database')
        with self.assertRaises(ValueError):
            self.check(current, 'legacy')
        with self.assertRaises(ValueError):
            self.check(legacy)

    def test_valid_duplicate_and_prior_objects(self):
        self.archive()
        self.check(current)
        self.check('task_assets_v1\n' + entry * 2 + 'complete\n')
        self.check('task_assets_v1\ncomplete\n')

    def test_missing_historical_version_fails_even_with_intact_current_document(self):
        self.archive()
        previous = b'previous document'
        key = path.rsplit('/', 1)[0] + '/' + sha256(previous).hexdigest()
        history = current.replace('complete\n', f'{key} {len(previous)}\ncomplete\n')
        with self.assertRaises(ValueError):
            self.check(history)
        with tarfile.open('task-assets.tar', 'a') as output:
            obj = tarfile.TarInfo('./' + key)
            obj.size = len(previous)
            output.addfile(obj, BytesIO(previous))
        self.check(history)

    def test_missing_mismatched_and_unsafe_data(self):
        self.archive()
        for invalid in (current.replace('a'*64, 'f'*64), current.replace(entry, path + ' 1\n'),
                        current.replace('complete\n',''), current + 'trailing\n'):
            with self.assertRaises(ValueError):
                self.check(invalid)
        for args in ({'content': b'x'*len(body)}, {'link': True}, {'filename': '../' + path}):
            self.archive(**args)
            with self.assertRaises(ValueError):
                self.check(current)


if __name__ == '__main__':
    unittest.main()
