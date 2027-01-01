#!/usr/bin/env bash
# Produce a single static site. Only output from successful full builds is archived.
set -Eeuo pipefail
cd "$(dirname "$0")/../.."
[[ ${GIT_COMMIT:?} =~ ^[0-9a-f]{40}$ && "$(git rev-parse HEAD)" == "$GIT_COMMIT" ]]
mkdir -p reports/docs
docker run --rm --cpus=2 --memory=1g -e GIT_COMMIT \
  -v "$PWD/docs:/source:ro" -v "$PWD/VERSION:/tmp/VERSION:ro" python:3.12-slim sh -ec '
    cp -R /source /tmp/docs
    cd /tmp/docs
    pip install -q --disable-pip-version-check -r requirements.txt >&2
    sphinx-build -q -W --keep-going -d /tmp/doctrees -b html . /tmp/html >&2
    cd /tmp/html
    test -s index.html && test -s components/rules.html && test -s _static/custom.css || exit 1
    test -f .nojekyll
    cp /tmp/VERSION VERSION
    echo "$GIT_COMMIT" > SOURCE_COMMIT
    tar -czf - .
  ' > reports/docs/site.tar.gz
cd reports/docs
tar -tzf site.tar.gz >/dev/null
sha256sum site.tar.gz | tee SHA256SUMS
echo "Verified static documentation for $GIT_COMMIT"
