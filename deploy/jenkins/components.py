"""Resolve private Jenkins publications against the five trusted main branches."""
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from pathlib import Path
from stat import S_ISDIR
from time import sleep
import io
import json
import re
import subprocess
import sys
import tarfile

registry = Path('/var/lib/jenkins/pcp-packages')
publication_wait_seconds = 30
stage = Path('.pcp-components')
contracts = json.loads(Path('deploy/component-files.json').read_text())
integration = 'contextshare.host.v1'
# The host deploys first. Retain the exact contracts of packages that can
# still be selected while the matching CDK and fixture upgrades are published.
current_hosts = {'contextapproval': 86, 'contextrules': 105, 'contextstats': 98,
                 'contextsearch': 84, 'contextartifacts': 97}
previous_hosts = {
    'contextapproval': {'0.2.7': 69, '0.2.8': 69, '0.2.9': 69, '0.2.10': 69, '0.2.11': 78, '0.2.12': 80,
                        '0.2.13': 82, '0.2.14': 82, '0.2.15': 82},
    'contextsearch': {'0.2.0': 52, '0.2.1': 75, '0.2.2': 78, '0.2.3': 80, '0.2.4': 80},
    'contextartifacts': {'0.3.5': 69, '0.3.6': 69, '0.3.7': 75, '0.3.8': 75, '0.3.9': 78,
                         '0.3.10': 80, '0.3.11': 80, '0.3.12': 84, '0.3.13': 84},
    'contextstats': {'0.6.4': 69, '0.6.5': 69, '0.6.6': 75, '0.6.7': 78, '0.6.8': 80,
                     '0.6.9': 81, '0.6.10': 81, '0.6.11': 84, '0.6.12': 84},
    'contextrules': {'0.4.9': 69, '0.4.10': 69, '0.4.11': 74, '0.4.12': 75, '0.4.13': 75,
                     '0.4.14': 78, '0.4.15': 78, '0.4.16': 80, '0.4.17': 82, '0.4.18': 83,
                     '0.4.19': 84, '0.4.20': 84, '0.4.21': 98, '0.4.22': 98, '0.4.23': 102},
}


def require(valid, cause):
    if not valid:
        raise ValueError('Component integration blocked by ' + cause)


def digest(data):
    return sha256(data).hexdigest()


def wait_for_publication(folder):
    # CDK checks the files in a sibling directory, then renames it atomically.
    # Only a missing commit directory can mean publication is still in flight.
    for attempt in range(publication_wait_seconds + 1):
        try:
            entry = folder.lstat()
        except FileNotFoundError:
            if not folder.parent.is_dir():
                raise
            if attempt == publication_wait_seconds:
                raise TimeoutError(f'Component staging blocked after {attempt}s waiting for {folder}') from None
            if not attempt:
                print(f'Waiting up to {publication_wait_seconds}s for {folder}', flush=True)
            sleep(1)
        else:
            require(S_ISDIR(entry.st_mode), f'invalid publication directory {folder}')
            return


def resolve(name, *, wait=False):
    contract = contracts[name]['contract']
    files = list(contracts[name]['library']) + ['host/' + f for f in contracts[name]['host']]
    repo = 'ContextShare/' + name
    url = 'https://github.com/' + repo + '.git'
    ref = subprocess.check_output(['git', 'ls-remote', '--exit-code', '--refs', url,
                                   'refs/heads/main'], text=True, timeout=30).strip()
    require(re.fullmatch(r'[0-9a-f]{40}\trefs/heads/main', ref), name + ' branch')
    commit = ref[:40]
    folder = registry / name / commit
    if wait:
        wait_for_publication(folder)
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
    minimum = previous_hosts[name].get(meta['version'], current_hosts[name])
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
    require(mode in ('stage', 'verify'), 'invalid mode')
    with ThreadPoolExecutor(max_workers=5) as pool:
        releases = list(pool.map(lambda name: resolve(name, wait=mode == 'stage'), contracts))
    lock = {name: record for name, record, _ in releases}
    manifest = stage / 'components.json'
    if mode == 'verify':
        require(json.loads(manifest.read_text()) == lock, 'newer publication or changed manifest')
        for name, _, files in releases:
            for file, data in files.items():
                require((stage / name / file).read_bytes() == data, name + ' staged bytes')
        return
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
