"""Verify immutable task objects against hashes from the isolated DB restore.

No paths are taken from database rows or used to extract files on the host.
Only uncompressed tar streams produced by the release backup are accepted.
"""
from hashlib import sha256
import re
import sys
import tarfile

DIGEST = re.compile(r'[0-9a-f]{64}')
REFERENCE = re.compile(r'([0-9a-f]{64}/[0-9a-f]{64}/[0-9a-f]{64}) ([0-9]{1,5})')


def require(condition):
    if not condition:
        raise ValueError


def references(stream, mode):
    header = stream.readline().rstrip('\n')
    require(header in ('legacy', 'task_assets_v1'))
    require(mode == 'database' or mode == header)
    needed = {}
    for line in stream:
        if line == 'complete\n':
            require(not stream.read(1))
            return needed
        require(header == 'task_assets_v1')
        match = REFERENCE.fullmatch(line.rstrip('\n'))
        require(match)
        key, raw_size = match.groups()
        size = int(raw_size)
        require(size <= 65536 and needed.setdefault(key, size) == size)
    raise ValueError


def check_tar(needed):
    seen = set()
    with tarfile.open('task-assets.tar', 'r|') as archive:
        for item in archive:
            key = item.name[2:] if item.name.startswith('./') else item.name
            require(key not in seen)
            seen.add(key)
            if key == '.':
                require(item.isdir())
                continue
            parts = key.split('/')
            require(all(DIGEST.fullmatch(part) for part in parts))
            if item.isdir():
                require(len(parts) in (1, 2))
                continue
            require(len(parts) == 3 and item.isreg() and 0 <= item.size <= 65536)
            require(needed.pop(key, item.size) == item.size)
            content = archive.extractfile(item).read(65537)
            require(len(content) == item.size and sha256(content).hexdigest() == parts[2])
    # Prior immutable versions need no live pointer. Every active pointer must
    # nevertheless resolve to bytes in its own owner and task namespace.
    require('.' in seen and not needed)


def main(mode):
    require(mode in ('database', 'legacy', 'task_assets_v1'))
    needed = references(sys.stdin, mode)
    if mode == 'task_assets_v1':
        check_tar(needed)


if __name__ == '__main__':
    try:
        main(sys.argv[1])
    except Exception:
        raise SystemExit('Backup unverified: invalid task asset metadata or file archive') from None
