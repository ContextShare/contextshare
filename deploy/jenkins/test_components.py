"""Check publication and archive boundaries with a synthetic registry."""
from contextlib import ExitStack
import io
import json
from pathlib import Path
import tarfile
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import components


def package(extra=(), integration=components.integration, host=">=0.4.69 <0.5.0", name="contextapproval", version="0.2.7"):
    meta = dict(id=name, version=version, scopes=[], core=">=0.4.34 <0.5.0",
                contract=components.contracts[name]["contract"], integration=dict(contract=integration, core=host))
    npm = dict(name="@contextshare/" + name, version=meta["version"])
    files = [("component.json", json.dumps(meta)), ("package.json", json.dumps(npm)),
             ("src/index.mjs", "export {}"), ("src/host/src/app/api/[task]/route.ts", "export {}")]
    stream = io.BytesIO()
    with tarfile.open(fileobj=stream, mode="w:gz") as archive:
        for path, data in files + list(extra):
            member = tarfile.TarInfo("package/" + path)
            if data is None:
                member.type = tarfile.SYMTYPE
                member.linkname = "src/index.mjs"
                archive.addfile(member)
            else:
                member.size = len(data)
                archive.addfile(member, io.BytesIO(data.encode()))
    return stream.getvalue()


class Staging(unittest.TestCase):
    name = "contextstats"
    head = "b" * 40

    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        root = Path(stack.enter_context(TemporaryDirectory()))
        contract = dict(contract=components.contracts[self.name]["contract"],
                        library={"index.mjs": "unused"}, host=["src/app/api/[task]/route.ts"])
        stack.enter_context(patch.multiple(components, registry=root / "registry", stage=root / "stage",
                                           contracts={self.name: contract}))
        self.remote = stack.enter_context(patch.object(components.subprocess, "check_output",
                                                       return_value=self.head + "\trefs/heads/main\n"))
        self.sleep = stack.enter_context(patch.object(components, "sleep"))
        self.folder = components.registry / self.name / self.head
        self.folder.parent.mkdir(parents=True)

    def publish(self, commit):
        pending = self.folder.parent / ".publish-test"
        pending.mkdir()
        archive = f"{self.name}-{commit}.tgz"
        data = package(name=self.name, version="0.6.7", host=">=0.4.78 <0.5.0")
        source = json.dumps(dict(repository="ContextShare/" + self.name, commit=commit)).encode()
        (pending / archive).write_bytes(data)
        (pending / "source.json").write_bytes(source)
        (pending / "SHA256SUMS").write_text(f"{components.digest(data)}  {archive}\n"
                                            f"{components.digest(source)}  source.json\n")
        pending.rename(self.folder.parent / commit)

    def test_stage_waits_for_the_pinned_publication_without_refetching(self):
        self.sleep.side_effect = lambda _: self.publish(self.head)
        components.main("stage")
        self.sleep.assert_called_once_with(1)
        self.remote.assert_called_once()
        manifest = json.loads((components.stage / "components.json").read_text())
        self.assertEqual(manifest[self.name]["commit"], self.head)

    def test_stage_times_out_even_with_an_older_valid_package(self):
        self.publish("a" * 40)
        with self.assertRaisesRegex(TimeoutError, self.head):
            components.main("stage")
        self.assertEqual(self.sleep.call_count, components.publication_wait_seconds)
        self.remote.assert_called_once()
        self.assertFalse(components.stage.exists())

    def test_verify_rejects_a_new_unpublished_head_immediately(self):
        self.publish(self.head)
        components.main("stage")
        self.remote.return_value = "c" * 40 + "\trefs/heads/main\n"
        with self.assertRaises(FileNotFoundError):
            components.main("verify")
        self.sleep.assert_not_called()

    def test_missing_registry_is_not_a_pending_publication(self):
        self.folder.parent.rmdir()
        with self.assertRaises(FileNotFoundError):
            components.main("stage")
        self.sleep.assert_not_called()

    def test_visible_publications_are_never_retried(self):
        self.publish(self.head)
        for filename, replacement, error in (
            ("source.json", None, FileNotFoundError),
            (f"{self.name}-{self.head}.tgz", None, FileNotFoundError),
            ("SHA256SUMS", None, FileNotFoundError),
            ("source.json", b"{}", ValueError),
            ("SHA256SUMS", b"invalid", ValueError),
        ):
            with self.subTest(filename=filename, replacement=replacement):
                path = self.folder / filename
                original = path.read_bytes()
                if replacement is None:
                    path.unlink()
                else:
                    path.write_bytes(replacement)
                with self.assertRaises(error):
                    components.main("stage")
                self.sleep.assert_not_called()
                self.assertFalse(components.stage.exists())
                path.write_bytes(original)


class Publication(unittest.TestCase):
    def inspect(self, data, expected=("index.mjs", "host/src/app/api/[task]/route.ts"), name="contextapproval"):
        return components.inspect_archive(name, data, "a" * 40, list(expected),
                                          components.contracts[name]["contract"], "https://github.com/ContextShare/" + name)

    def test_packages_require_the_host_that_supplies_their_shared_modules(self):
        for name, previous, core, current, minimum in (
            ("contextrules", "0.4.10", 69, "0.4.11", 74),
            ("contextrules", "0.4.11", 74, "0.4.12", 75),
            ("contextstats", "0.6.5", 69, "0.6.6", 75),
            ("contextartifacts", "0.3.6", 69, "0.3.7", 75),
            ("contextsearch", "0.2.0", 52, "0.2.1", 75),
            ("contextapproval", "0.2.10", 69, "0.2.11", 78),
            ("contextartifacts", "0.3.8", 75, "0.3.9", 78),
            ("contextrules", "0.4.13", 75, "0.4.14", 78),
            ("contextsearch", "0.2.1", 75, "0.2.2", 78),
            ("contextstats", "0.6.6", 75, "0.6.7", 78),
            ("contextapproval", "0.2.11", 78, "0.2.12", 80),
            ("contextartifacts", "0.3.9", 78, "0.3.10", 80),
            ("contextrules", "0.4.15", 78, "0.4.16", 80),
            ("contextsearch", "0.2.2", 78, "0.2.3", 80),
            ("contextstats", "0.6.7", 78, "0.6.8", 80),
            ("contextapproval", "0.2.12", 80, "0.2.13", 82),
            ("contextrules", "0.4.16", 80, "0.4.17", 82),
            ("contextrules", "0.4.17", 82, "0.4.18", 83),
            ("contextstats", "0.6.8", 80, "0.6.9", 81),
            ("contextstats", "0.6.10", 81, "0.6.11", 84),
            ("contextsearch", "0.2.4", 80, "0.2.5", 84),
            ("contextartifacts", "0.3.11", 80, "0.3.12", 84),
            ("contextrules", "0.4.18", 83, "0.4.19", 84),
            ("contextapproval", "0.2.15", 82, "0.2.16", 86),
            ("contextartifacts", "0.3.13", 84, "0.3.14", 97),
            ("contextrules", "0.4.20", 84, "0.4.21", 98),
            ("contextrules", "0.4.22", 98, "0.4.23", 102),
            ("contextrules", "0.4.23", 102, "0.4.24", 105),
            ("contextstats", "0.6.12", 84, "0.6.13", 98),
        ):
            with self.subTest(name=name, version=current):
                old = f">=0.4.{core} <0.5.0"
                new = f">=0.4.{minimum} <0.5.0"
                self.inspect(package(name=name, version=previous, host=old), name=name)
                self.inspect(package(name=name, version=current, host=new), name=name)
                with self.assertRaisesRegex(ValueError, "contract"):
                    self.inspect(package(name=name, version=current, host=old), name=name)

    def test_expected_dynamic_route_and_library(self):
        _, pin, files = self.inspect(package())
        self.assertEqual(pin["sha256"], {k: components.digest(v) for k, v in files.items()})

    def test_exact_host_contract(self):
        with self.assertRaisesRegex(ValueError, "integration paths"):
            self.inspect(package(), ["index.mjs"])
        with self.assertRaisesRegex(ValueError, "integration paths"):
            self.inspect(package([("src/host/src/app/another/route.ts", "extra")]))
        with self.assertRaisesRegex(ValueError, "contract"):
            self.inspect(package(integration="other"))
        for core in (52, 66, 68):
            with self.subTest(core=core), self.assertRaisesRegex(ValueError, "contract"):
                self.inspect(package(host=f">=0.4.{core} <0.5.0"))

    def test_duplicates_links_traversal_and_limits(self):
        for member in [("src/index.mjs", "duplicate"), ("src/other.mjs", None),
                       ("src/host/../index.mjs", "outside"), ("src/host/C:/path.js", "drive"),
                       ("src/big.mjs", "a" * 1_000_001)]:
            with self.subTest(member=member[0]), self.assertRaisesRegex(ValueError, "archive member"):
                self.inspect(package([member]))


if __name__ == "__main__":
    unittest.main()
