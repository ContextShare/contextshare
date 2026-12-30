"""Check the archive boundary without a registry or untrusted extraction."""
import io
import json
import tarfile
import unittest

import components


def package(extra=(), integration=components.integration, host=">=0.4.69 <0.5.0"):
    meta = dict(id="contextapproval", version="0.2.7", scopes=[], core=">=0.4.34 <0.5.0",
                contract="decision.preview.v1", integration=dict(contract=integration, core=host))
    npm = dict(name="@contextshare/contextapproval", version=meta["version"])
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
    def inspect(self, data, expected=("index.mjs", "host/src/app/api/[task]/route.ts")):
        return components.inspect_archive("contextapproval", data, "a" * 40, list(expected),
                                          "decision.preview.v1", "https://github.com/ContextShare/contextapproval")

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
        with self.assertRaisesRegex(ValueError, "contract"):
            self.inspect(package(host=">=0.4.52 <0.5.0"))
        with self.assertRaisesRegex(ValueError, "contract"):
            self.inspect(package(host=">=0.4.66 <0.5.0"))
        with self.assertRaisesRegex(ValueError, "contract"):
            self.inspect(package(host=">=0.4.68 <0.5.0"))

    def test_duplicates_links_traversal_and_limits(self):
        for member in [("src/index.mjs", "duplicate"), ("src/other.mjs", None),
                       ("src/host/../index.mjs", "outside"), ("src/host/C:/path.js", "drive"),
                       ("src/big.mjs", "a" * 1_000_001)]:
            with self.subTest(member=member[0]), self.assertRaisesRegex(ValueError, "archive member"):
                self.inspect(package([member]))


if __name__ == "__main__":
    unittest.main()
