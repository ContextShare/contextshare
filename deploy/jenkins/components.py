"""Resolve private Jenkins publications against the five trusted main branches."""
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from pathlib import Path
import io
import json
import re
import subprocess
import sys
import tarfile

registry = Path('/var/lib/jenkins/pcp-packages')
stage = Path('.pcp-components')
contracts = json.loads(Path('deploy/component-files.json').read_text())
integration = 'contextshare.host.v1'
# The host deploys first. Retain the exact contracts of packages that can
# still be selected while the matching CDK and fixture upgrades are published.
previous_hosts = {
    'contextapproval': {f'0.2.{v}': 69 for v in range(7, 11)},
    'contextsearch': {'0.2.0': 52, '0.2.1': 75},
    'contextartifacts': {'0.3.5': 69, '0.3.6': 69, '0.3.7': 75, '0.3.8': 75},
    'contextstats': {'0.6.4': 69, '0.6.5': 69, '0.6.6': 75},
    'contextrules': {'0.4.9': 69, '0.4.10': 69, '0.4.11': 74, '0.4.12': 75, '0.4.13': 75},
}


def require(valid, cause):
    if not valid:
        raise ValueError('Component integration blocked by ' + cause)


def digest(data):
    return sha256(data).hexdigest()


def resolve(name):
    contract = contracts[name]['contract']
    files = list(contracts[name]['library']) + ['host/' + f for f in contracts[name]['host']]
    repo = 'ContextShare/' + name
    url = 'https://github.com/' + repo + '.git'
    ref = subprocess.check_output(['git', 'ls-remote', '--exit-code', '--refs', url,
                                   'refs/heads/main'], text=True, timeout=30).strip()
    require(re.fullmatch(r'[0-9a-f]{40}\trefs/heads/main', ref), name + ' branch')
    commit = ref[:40]
    folder = registry / name / commit
    archive = name + '-' + commit + '.tgz'
    source = (folder / 'source.json').read_bytes()
    require(json.loads(source) == dict(repository=repo, commit=commit), name + ' source')
    require((folder / archive).stat().st_size < 2_000_000, name + ' size')
    data = (folder / archive).read_bytes()
    checks = [digest(data) + '  ' + archive, digest(source) + '  source.json']
    require((folder / 'SHA256SUMS').read_text().splitlines() == checks, name + ' checksum')
    return inspect_archive(name, data, commit, files, contract, url[:-4])


def inspect_archive(name, data, commit, files, contract, repository):
    contents = {}
    # No tar paths are extracted. Only the reviewed module names enter the build.
    expanded = 0
    with tarfile.open(fileobj=io.BytesIO(data), mode='r:gz') as package:
        for entry in package:
            expanded += entry.size
            require(entry.isfile() and 0 <= entry.size <= 1_000_000 and len(contents) < 256 and
                    expanded <= 8_000_000 and entry.name not in contents and
                    re.fullmatch(r'package/(?:src/(?:host/(?:[A-Za-z0-9_\[\]-]+/){1,15})?)?[\w-][\w.-]*',
                                 entry.name, re.ASCII),
                    name + ' archive member')
            contents[entry.name] = package.extractfile(entry).read()
    meta = json.loads(contents['package/component.json'])
    npm = json.loads(contents['package/package.json'])
    minimum = previous_hosts[name].get(meta['version'], 78)
    require(meta['id'] == name and meta['contract'] == contract and meta['scopes'] == []
            and npm['name'] == '@contextshare/' + name and npm['version'] == meta['version']
            and meta['core'] == '>=0.4.34 <0.5.0'
            and re.fullmatch(r'0\.4\.\d+', Path('VERSION').read_text().strip())
            and int(Path('VERSION').read_text().split('.')[-1]) >= minimum
            and meta.get('integration') == dict(contract=integration, core=f'>=0.4.{minimum} <0.5.0'),
            name + ' contract')
    require({k[12:] for k in contents if k.startswith('package/src/host/')} ==
            {k for k in files if k.startswith('host/')}, name + ' integration paths')
    require(all('package/src/' + file in contents for file in files), name + ' incomplete package')
    modules = {file: contents['package/src/' + file] for file in files}
    record = dict(repository=repository, integration=integration, version=meta['version'], commit=commit, contract=contract,
                  archive=digest(data), directory='src', sha256={k: digest(v) for k, v in modules.items()})
    print('Verified', name, commit, record['archive'], flush=True)
    return name, record, modules


def main(mode):
    with ThreadPoolExecutor(max_workers=5) as pool:
        releases = list(pool.map(resolve, contracts))
    lock = {name: record for name, record, _ in releases}
    manifest = stage / 'components.json'
    if mode == 'verify':
        require(json.loads(manifest.read_text()) == lock, 'newer publication or changed manifest')
        for name, _, files in releases:
            for file, data in files.items():
                require((stage / name / file).read_bytes() == data, name + ' staged bytes')
        return
    require(mode == 'stage', 'invalid mode')
    stage.mkdir()
    for name, _, files in releases:
        (stage / name).mkdir()
        for file, data in files.items():
            path = stage / name / file
            path.parent.mkdir(parents=True, exist_ok=True)
            with path.open('xb') as output:
                output.write(data)
    manifest.write_text(json.dumps(lock, sort_keys=True, indent=2) + '\n')


if __name__ == '__main__':
    main(sys.argv[1])
