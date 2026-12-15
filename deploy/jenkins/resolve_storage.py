"""Read Compose's resolved JSON from stdin. Emit only the project and bind paths."""
import json
import re
import sys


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
    database = bind_path(services, 'db', '/var/lib/postgresql/data', False)
    broker = bind_path(services, 'broker', '/run/secrets/pcp-broker', True)
    return project, database, broker


if __name__ == '__main__':
    try:
        values = resolve(json.load(sys.stdin))
    except (KeyError, ValueError, TypeError, AttributeError):
        # Rendered Compose configuration includes private runtime credentials.
        raise SystemExit('Deployment blocked: Jenkins storage check could not resolve the Compose project, database and broker binds.') from None
    print(*values, sep='\n')
