"""Read Compose's resolved JSON from stdin. Emit only the project and bind paths."""
import json
import re
import sys
from urllib.parse import parse_qsl, urlsplit


def local_database(value):
    """Match the database backed up by Jenkins, after Compose interpolation."""
    if not isinstance(value, str) or re.search(r'[\x00-\x20\x7f\\]', value):
        return False
    try:
        url = urlsplit(value)
        params = parse_qsl(url.query, keep_blank_values=True, strict_parsing=True)
    except ValueError:
        return False
    # Driver options can override the host, port or database in the URI.
    return (url.scheme in ('postgres', 'postgresql')
            and url.netloc.rsplit('@', 1)[-1].lower() in ('db', 'db:5432')
            and url.path == '/pcp' and not url.fragment
            and len(params) <= 1
            and all(key == 'sslmode' and mode in ('disable', 'allow', 'prefer', 'require', 'verify-ca', 'verify-full')
                    for key, mode in params))


def bind_path(services, service, target, read_only):
    mounts = services[service]['volumes']
    [mount] = [item for item in mounts if item['target'] == target]
    source = mount['source']
    options = mount.get('bind') or {}
    # Compose may omit a false create_host_path from normalized JSON.
    # Commas and double quotes change the meaning of Docker's --mount argument.
    if (mount['type'] != 'bind' or mount.get('read_only', False) is not read_only
            or options.get('create_host_path', False) is not False
            or not re.fullmatch(r'/[^,"\x00-\x1f\x7f]+', source)):
        raise ValueError
    return source


def resolve(config):
    project = config['name']
    if not re.fullmatch(r'[a-z0-9][a-z0-9_-]*', project):
        raise ValueError
    services = config['services']
    for service in ('app', 'search-indexer'):
        if not local_database(services[service]['environment'].get('DATABASE_URL')):
            raise SystemExit(f'Deployment blocked: Jenkins storage check requires {service} to use the local PCP database.')
    if services['app']['environment'].get('PCP_ADMIN_TOKEN'):
        raise SystemExit('Deployment blocked: Jenkins storage check refuses to replace the stored admin credential.')
    database = bind_path(services, 'db', '/var/lib/postgresql/data', False)
    broker = bind_path(services, 'broker', '/run/secrets/pcp-broker', True) if 'broker' in services else ''
    blobs = bind_path(services, 'app', '/app/blobs', False)
    adapters = bind_path(services, 'app', '/run/pcp-adapters', True)
    return project, database, broker, blobs, adapters


if __name__ == '__main__':
    try:
        values = resolve(json.load(sys.stdin))
    except (KeyError, ValueError, TypeError, AttributeError):
        # Rendered Compose configuration includes private runtime credentials.
        raise SystemExit('Deployment blocked: Jenkins storage check could not resolve the Compose project and required bind paths.') from None
    print(*values, sep='\n')
