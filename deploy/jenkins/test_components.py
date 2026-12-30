"""Check the archive boundary without a registry or untrusted extraction."""
import io
import json
import tarfile
import unittest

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
