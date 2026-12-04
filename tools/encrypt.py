"""Encrypt Xavier's private runs so they can sit in the public repo and site.

    GORP_WORD=<the secret word> python encrypt.py brighton pain64 southend trialling kenthalf mission

For each slug it writes real/<slug>/data.json.gz.enc and grid.bin.gz.enc (AES-GCM, key = PBKDF2-SHA256 of the word,
200k rounds, salt 'gorp-loop/private/v1'; file = 12-byte IV + ciphertext + tag), and real/private.json.enc, the
gzipped list of those runs for the maps panel. Must match deriveKey/decrypt in real.js. The plain .gz files are
gitignored; never commit or deploy them. Needs: pip install cryptography
"""
import gzip, json, os, sys
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC
from cryptography.hazmat.primitives import hashes

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'real')
SALT = b'gorp-loop/private/v1'


def key_for(word):
    return PBKDF2HMAC(algorithm=hashes.SHA256(), length=32, salt=SALT, iterations=200000).derive(word.encode())


def seal(key, data):
    iv = os.urandom(12)
    return iv + AESGCM(key).encrypt(iv, data, None)


def main(slugs):
    word = os.environ.get('GORP_WORD')
    if not word:
        sys.exit('set GORP_WORD to the secret word')
    key, runs = key_for(word), []
    for slug in slugs:
        d = os.path.join(ROOT, slug)
        meta = json.loads(gzip.decompress(open(os.path.join(d, 'data.json.gz'), 'rb').read()))
        for f in ('data.json.gz', 'grid.bin.gz'):
            open(os.path.join(d, f + '.enc'), 'wb').write(seal(key, open(os.path.join(d, f), 'rb').read()))
        runs.append(dict(slug=slug, name=meta['name'], sub=meta.get('sub', ''), plan=meta.get('kind') == 'plan'))
        print('sealed', slug, meta['name'])
    open(os.path.join(ROOT, 'private.json.enc'), 'wb').write(seal(key, gzip.compress(json.dumps(runs).encode())))
    print('wrote private.json.enc with', len(runs), 'runs')


if __name__ == '__main__':
    main(sys.argv[1:] or ['brighton', 'pain64', 'southend', 'trialling', 'kenthalf', 'mission'])
