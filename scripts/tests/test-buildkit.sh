#!/usr/bin/env bash
# No login, registry output, or image-store import.
set -euo pipefail
source scripts/lib/image-build.sh
service=${1:-pgadmin}
case "$service" in pgadmin|frontend|backend) ;; *) exit 2 ;; esac
RUNNER_TEMP=$(mktemp -d)
trap 'rm -rf -- "$RUNNER_TEMP"' EXIT
build_image "$service" --progress=plain --output "type=oci,dest=$RUNNER_TEMP/image.tar"
python3 - "$RUNNER_TEMP" "$service" <<'PY'
import hashlib
import json
from pathlib import Path
import sys
import tarfile

root = Path(sys.argv[1])
digest = json.loads((root / (sys.argv[2] + '.json')).read_text())['containerimage.digest']
with tarfile.open(root / 'image.tar') as archive:
    def blob(digest):
        data = archive.extractfile('blobs/' + digest.replace(':', '/')).read()
        assert 'sha256:' + hashlib.sha256(data).hexdigest() == digest
        return json.loads(data)

    manifests = blob(digest)['manifests']
    image, = [m for m in manifests if m['platform']['architecture'] == 'amd64']
    manifest = blob(image['digest'])
    labels = blob(manifest['config']['digest'])['config']['Labels']
    assert labels['org.opencontainers.image.licenses'] == 'Apache-2.0'
    # The network-isolated test step may emit an empty layer after COPY.
    expected = {'usr/share/doc/morsewell/LICENSE': Path('LICENSE.md').read_bytes(),
                'usr/share/doc/morsewell/NOTICE': Path('NOTICE').read_bytes()}
    for layer in reversed(manifest['layers'][-2:]):
        data = archive.extractfile('blobs/' + layer['digest'].replace(':', '/'))
        with tarfile.open(fileobj=data, mode='r|*') as files:
            for member in files:
                if member.name in expected:
                    assert files.extractfile(member).read() == expected.pop(member.name)
        if not expected:
            break
    assert not expected, list(expected)
    attest, = [m for m in manifests if m.get('annotations', {}).get(
        'vnd.docker.reference.digest') == image['digest']]
    types = [layer['annotations']['in-toto.io/predicate-type']
             for layer in blob(attest['digest'])['layers']]
    assert any('spdx' in t for t in types), types
    assert any('slsa.dev/provenance' in t for t in types), types
    print('Verified LICENSE, NOTICE, local OCI index, SBOM and provenance', digest)
PY
