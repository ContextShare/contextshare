"""Require one complete Vitest run across the unit and PostgreSQL jobs."""
import json
from pathlib import Path
from xml.etree import ElementTree

expected = {path.as_posix() for path in Path("tests").rglob("*.test.ts")}
for component in json.loads(Path("deploy/component-files.json").read_text()).values():
    for path in component["host"]:
        if path.startswith("tests/") and path.endswith(".test.ts"):
            if path in expected:
                raise SystemExit(f"Test verification failed: Jenkins / overlapping suite {path}")
            expected.add(path)
seen = set()
total = 0
for name in ("pcp-junit.xml", "pcp-db-junit.xml"):
    report = ElementTree.parse(Path("reports") / name)
    for suite in report.iter("testsuite"):
        path = suite.attrib["name"]
        if path in seen or path not in expected:
            raise SystemExit(f"Test verification failed: Jenkins / unexpected or repeated suite {path}")
        seen.add(path)
        count = len(suite.findall("testcase"))
        if not count or count != int(suite.attrib["tests"]) or any(
            int(suite.get(field, 0)) for field in ("skipped", "errors", "failures")
        ):
            raise SystemExit(f"Test verification failed: Jenkins / incomplete or failing suite {path}")
        total += count
if not seen or seen != expected:
    raise SystemExit(f"Test verification failed: Jenkins / missing suites {sorted(expected - seen)}")
print(f"Verified {total} Vitest checks across {len(seen)} files, none skipped.")
