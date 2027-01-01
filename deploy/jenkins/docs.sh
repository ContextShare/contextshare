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
    # Keep the original owner notes out of HTML, full-text search and source downloads.
    sed -i "/^## Historical planning notes (superseded)/,\$d" TODO.md
    pip install -q --disable-pip-version-check -r requirements.txt >&2
    sphinx-build -q -W --keep-going -d /tmp/doctrees -b html . /tmp/html >&2
    cd /tmp/html
    test -s index.html
    for page in readme community components/rules components/stats components/context-benchmark; do
      test -s "$page.html"
      grep -Fq "href=\"$page.html\"" index.html
    done
    test -s _static/custom.css
    grep -Fq "guide-links" index.html
    grep -Fq "_static/custom.css" index.html
    for roadmap in TODO.html _sources/TODO.md.txt; do
      grep -Fq "Integration release follow-ups" "$roadmap"
      if grep -Fq "Historical planning notes (superseded)" "$roadmap"; then exit 1; fi
    done
    test -f .nojekyll
    cp /tmp/VERSION VERSION
    echo "$GIT_COMMIT" > SOURCE_COMMIT
    tar -czf - .
  ' > reports/docs/site.tar.gz
cd reports/docs
tar -tzf site.tar.gz >/dev/null
sha256sum site.tar.gz | tee SHA256SUMS
echo "Verified static documentation for $GIT_COMMIT"
