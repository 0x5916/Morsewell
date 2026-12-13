#!/usr/bin/env bash
# No login, registry output, or image-store import.
set -euo pipefail
source scripts/lib/image-build.sh
RUNNER_TEMP=$(mktemp -d)
trap 'rm -f "$RUNNER_TEMP"/{pgadmin.Dockerfile,pgadmin.json,image.tar}; rmdir "$RUNNER_TEMP"' EXIT
build_image pgadmin --progress=plain --output "type=oci,dest=$RUNNER_TEMP/image.tar"
python3 - "$RUNNER_TEMP" <<'PY'
import hashlib
import json
from pathlib import Path
import sys
import tarfile

root = Path(sys.argv[1])
digest = json.loads((root / 'pgadmin.json').read_text())['containerimage.digest']
with tarfile.open(root / 'image.tar') as archive:
    def blob(digest):
        data = archive.extractfile('blobs/' + digest.replace(':', '/')).read()
        assert 'sha256:' + hashlib.sha256(data).hexdigest() == digest
        return json.loads(data)

    manifests = blob(digest)['manifests']
    image, = [m for m in manifests if m['platform']['architecture'] == 'amd64']
    attest, = [m for m in manifests if m.get('annotations', {}).get(
        'vnd.docker.reference.digest') == image['digest']]
    types = [layer['annotations']['in-toto.io/predicate-type']
             for layer in blob(attest['digest'])['layers']]
    assert any('spdx' in t for t in types), types
    assert any('slsa.dev/provenance' in t for t in types), types
    print('Verified local OCI index, SBOM and provenance', digest)
PY
