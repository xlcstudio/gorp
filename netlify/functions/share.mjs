// Share links for uploaded routes. POST a gzipped route spec (the small JSON that bake.js makes), get back an id;
// GET /api/share?id=<id> returns it. No accounts: the id is a hash of the route, so the same route always gets the same link.
import { getStore } from '@netlify/blobs';
import { gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';

const MAX = 400 * 1024; // a 100 km run is ~60 KB gzipped
const ID = /^[A-Za-z0-9]{6,16}$/;
const B62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const say = (status, msg) => new Response(msg, { status, headers: { 'content-type': 'text/plain' } });

function idFor(buf) {
  let n = BigInt('0x' + createHash('sha256').update(buf).digest('hex').slice(0, 16)), s = '';
  for (let i = 0; i < 10; i++) { s += B62[Number(n % 62n)]; n /= 62n; }
  return s;
}
function check(spec) {
  const okArr = (a) => Array.isArray(a) && a.every(Number.isFinite);
  if (!spec || spec.v !== 1 || !okArr(spec.la) || !okArr(spec.lo) || spec.la.length < 2 || spec.la.length !== spec.lo.length || spec.la.length > 60000) return false;
  if (spec.t != null && (!okArr(spec.t) || spec.t.length !== spec.la.length)) return false;
  if (typeof spec.name !== 'string' || spec.name.length > 80) return false;
  if (spec.wpts != null && (!Array.isArray(spec.wpts) || spec.wpts.length > 60)) return false;
  return true;
}

export default async (req) => {
  const store = getStore('shares');
  if (req.method === 'GET') {
    const id = new URL(req.url).searchParams.get('id') || '';
    if (!ID.test(id)) return say(400, 'bad id');
    const buf = await store.get(id, { type: 'arrayBuffer' });
    if (!buf) return say(404, 'not found');
    return new Response(buf, { headers: { 'content-type': 'application/octet-stream', 'cache-control': 'public, max-age=31536000, immutable' } });
  }
  if (req.method === 'POST') {
    const buf = Buffer.from(await req.arrayBuffer());
    if (buf.length < 20 || buf.length > MAX || buf[0] !== 0x1f || buf[1] !== 0x8b) return say(400, 'send a gzipped route under 400 KB');
    let spec; try { spec = JSON.parse(gunzipSync(buf, { maxOutputLength: 4 * 1024 * 1024 }).toString('utf8')); } catch { return say(400, 'not a route'); }
    if (!check(spec)) return say(400, 'not a route');
    const id = idFor(buf);
    if (!(await store.getMetadata(id))) await store.set(id, buf, { metadata: { at: Date.now() } });
    return Response.json({ id });
  }
  return say(405, 'GET or POST');
};

export const config = { path: '/api/share' };
