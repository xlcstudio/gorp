#!/usr/bin/env python3
"""Bake a real-world run for Gorp Loop's real-map mode.

    python bake.py arc            (or brighton, pain64, southend, trialling, kenthalf, mission, all)

Inputs (tools/src): the official Arc of Attrition GPX, and GPS tracks pulled from Strava (tools/src/strava/*.json).
Downloads + caches (in $GORP_CACHE, default ./.cache):
  - terrain: AWS/Mapzen "terrarium" elevation tiles (z14 near the route, z12 for the wide view)
  - map: Geofabrik OpenStreetMap county extracts (.osm.pbf), passed in $GORP_OSM (folder)
Writes real/<slug>/data.json.gz (track, checkpoints, paths, buildings, places) and real/<slug>/grid.bin.gz
(heights + land cover: a coarse grid for the whole area plus 10 m blocks along the route).

Needs: numpy, pillow, shapely, osmium (pip install numpy pillow shapely osmium).
"""
import gzip, io, json, math, os, struct, sys, urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import numpy as np
from PIL import Image, ImageDraw
import shapely
from shapely.prepared import prep as _prep
from shapely.geometry import LineString, Point, Polygon, box
from shapely.strtree import STRtree
import osmium

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
CACHE = os.environ.get('GORP_CACHE', os.path.join(HERE, '.cache'))
OSM_DIR = os.environ.get('GORP_OSM', os.path.join(CACHE, 'osm'))
UA = 'gorp-loop-map-baker/1.0'

FS = 10          # fine grid spacing (m)
BLK = 32         # cells per fine block side (block = 320 m, 33x33 samples)

ARC_CPS = [  # official Arc 100M 2027 checkpoints: name, official km, cut-off (local, GMT), assistance allowed
    ('Coverack', 0, None, True), ('Lizard Point', 17.3, '2027-01-22T16:30', False), ('Porthleven', 40.3, '2027-01-22T20:30', True),
    ('Penzance', 64.7, '2027-01-23T01:00', True), ('Porthcurno', 82.9, None, False), ("Land's End", 90.5, '2027-01-23T07:00', True),
    ('Pendeen', 106.7, '2027-01-23T11:00', False), ('Lelant', 135.1, '2027-01-23T18:00', True), ('Godrevy', 145.4, '2027-01-23T20:00', False),
    ('Portreath', 157.4, '2027-01-23T23:30', True), ('Finish (Porthtowan)', 174.4, '2027-01-24T02:30', True)]

RUNS = {
    'arc': dict(src='gpx', file='arc100_2027_v6.gpx', name='Arc of Attrition 100', sub='Coverack → Porthtowan · 22 Jan 2027',
                start='2027-01-22T13:00:00', utc=0, kind='plan', pbf=['cornwall'], W=900, FAR=5000, CS=80, season='winter', weather='Wind'),
    'brighton': dict(src='strava', pbf=['east-sussex', 'west-sussex'], W=700, FAR=3500, CS=60, season='spring'),
    'pain64': dict(src='strava', pbf=['kent', 'east-sussex'], W=600, FAR=3500, CS=60, season='summer'),
    'southend': dict(src='strava', pbf=['greater-london', 'essex'], W=450, FAR=3000, CS=80, season='autumn'),
    'trialling': dict(src='strava', pbf=['surrey'], W=700, FAR=3500, CS=60, season='autumn'),
    'kenthalf': dict(src='strava', pbf=['kent'], W=600, FAR=3500, CS=60, season='autumn'),
    'mission': dict(src='strava', pbf=['greater-london'], W=500, FAR=3000, CS=60, season='spring'),
}

# land classes (low 4 bits); high 4 bits = per-polygon tone (fields get a patchwork)
NONE, FARM, GRASS, HEATH, WOOD, SAND, ROCK, URBAN, WATER, SEA = range(10)


def log(*a): print(*a, flush=True)


# ───────────────────────── geometry helpers
def hav(lat1, lon1, lat2, lon2):
    R = 6371008.8
    p1, p2 = np.radians(lat1), np.radians(lat2)
    a = np.sin((p2 - p1) / 2) ** 2 + np.cos(p1) * np.cos(p2) * np.sin(np.radians(lon2 - lon1) / 2) ** 2
    return 2 * R * np.arcsin(np.sqrt(a))


class Proj:
    """local metres: x east, z south (so north is up on the minimap)"""
    def __init__(self, lat0, lon0):
        self.lat0, self.lon0 = lat0, lon0
        self.kx = 111320.0 * math.cos(math.radians(lat0)); self.kz = 110574.0
    def fwd(self, lat, lon): return (np.asarray(lon) - self.lon0) * self.kx, -(np.asarray(lat) - self.lat0) * self.kz
    def inv(self, x, z): return self.lat0 - np.asarray(z) / self.kz, self.lon0 + np.asarray(x) / self.kx


# ───────────────────────── terrarium elevation tiles
def tile_xy(lat, lon, z):
    n = 2 ** z
    x = (np.asarray(lon) + 180) / 360 * n
    lr = np.radians(lat)
    y = (1 - np.log(np.tan(lr) + 1 / np.cos(lr)) / math.pi) / 2 * n
    return x, y

_tiles = {}
def get_tile(z, x, y):
    k = (z, x, y)
    if k in _tiles: return _tiles[k]
    p = os.path.join(CACHE, 'terrarium', str(z), str(x), f'{y}.png')
    if not os.path.exists(p):
        os.makedirs(os.path.dirname(p), exist_ok=True)
        req = urllib.request.Request(f'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png', headers={'User-Agent': UA})
        with urllib.request.urlopen(req, timeout=60) as r: open(p, 'wb').write(r.read())
    a = np.asarray(Image.open(p).convert('RGB'), dtype=np.float32)
    h = a[..., 0] * 256 + a[..., 1] + a[..., 2] / 256 - 32768
    _tiles[k] = h
    return h

def prefetch(lat, lon, z):
    tx, ty = tile_xy(lat, lon, z)
    need = sorted(set(zip(np.floor(tx).astype(int).ravel(), np.floor(ty).astype(int).ravel())))
    def f(t):
        p = os.path.join(CACHE, 'terrarium', str(z), str(t[0]), f'{t[1]}.png')
        if not os.path.exists(p): get_tile(z, *t)
    with ThreadPoolExecutor(8) as ex: list(ex.map(f, need))
    return len(need)

def dem(lat, lon, z):
    """bilinear elevation (m) at arrays of lat/lon"""
    lat = np.asarray(lat, dtype=np.float64); lon = np.asarray(lon, dtype=np.float64)
    tx, ty = tile_xy(lat, lon, z)
    px, py = tx * 256 - 0.5, ty * 256 - 0.5
    x0, y0 = np.floor(px).astype(np.int64), np.floor(py).astype(np.int64)
    fx, fy = px - x0, py - y0
    out = np.zeros(lat.shape, dtype=np.float64)
    def val(X, Y):
        res = np.empty(X.shape, dtype=np.float64)
        TX, TY = X // 256, Y // 256
        keys = TX * 100000 + TY
        for kk in np.unique(keys):
            m = keys == kk; t = get_tile(z, int(kk // 100000), int(kk % 100000))
            res[m] = t[Y[m] % 256, X[m] % 256]
        return res
    v00, v10, v01, v11 = val(x0, y0), val(x0 + 1, y0), val(x0, y0 + 1), val(x0 + 1, y0 + 1)
    out = (v00 * (1 - fx) + v10 * fx) * (1 - fy) + (v01 * (1 - fx) + v11 * fx) * fy
    return out


# ───────────────────────── OSM
LAND_TAGS = {
    ('landuse', 'farmland'): FARM, ('landuse', 'farmyard'): FARM, ('landuse', 'orchard'): FARM, ('landuse', 'vineyard'): FARM,
    ('landuse', 'meadow'): GRASS, ('landuse', 'grass'): GRASS, ('leisure', 'park'): GRASS, ('leisure', 'golf_course'): GRASS,
    ('leisure', 'pitch'): GRASS, ('landuse', 'recreation_ground'): GRASS, ('landuse', 'village_green'): GRASS, ('landuse', 'cemetery'): GRASS,
    ('natural', 'grassland'): HEATH, ('natural', 'heath'): HEATH, ('natural', 'scrub'): HEATH, ('natural', 'fell'): HEATH,
    ('natural', 'wood'): WOOD, ('landuse', 'forest'): WOOD,
    ('natural', 'beach'): SAND, ('natural', 'sand'): SAND, ('natural', 'dune'): SAND,
    ('natural', 'bare_rock'): ROCK, ('natural', 'scree'): ROCK, ('natural', 'shingle'): ROCK, ('landuse', 'quarry'): ROCK,
    ('landuse', 'residential'): URBAN, ('landuse', 'industrial'): URBAN, ('landuse', 'retail'): URBAN, ('landuse', 'commercial'): URBAN,
    ('amenity', 'parking'): URBAN, ('landuse', 'railway'): URBAN,
    ('natural', 'water'): WATER, ('natural', 'wetland'): WATER, ('landuse', 'reservoir'): WATER, ('landuse', 'basin'): WATER,
}
DRAW_ORDER = [FARM, GRASS, HEATH, URBAN, WOOD, ROCK, SAND, WATER]
PATH_KIND = {'footway': 0, 'path': 0, 'bridleway': 0, 'steps': 0, 'track': 0, 'cycleway': 0, 'pedestrian': 1,
             'residential': 1, 'unclassified': 1, 'service': 1, 'living_street': 1, 'tertiary': 1, 'road': 1,
             'secondary': 2, 'primary': 2, 'trunk': 2, 'motorway': 2, 'tertiary_link': 1, 'secondary_link': 2, 'primary_link': 2, 'trunk_link': 2, 'motorway_link': 2}


def read_osm(files, bbox_ll):
    """returns dict of lists in lat/lon: areas[(cls, ring_lists)], paths[(kind, coords)], buildings[(levels, outer)], coast[coords], pois[...]"""
    s, w, n, e = bbox_ll
    inside = lambda lat, lon: s <= lat <= n and w <= lon <= e
    areas, paths, buildings, coast, pois, seen = [], [], [], [], [], set()
    for fn in files:
        log('  reading', os.path.basename(fn))
        fp = osmium.FileProcessor(fn).with_locations().with_areas()
        for o in fp:
            if o.is_node():
                t = o.tags
                if not inside(o.location.lat, o.location.lon): continue
                kind = None
                if t.get('man_made') == 'lighthouse': kind = 'lighthouse'
                elif t.get('natural') == 'peak' and 'name' in t: kind = 'peak'
                elif t.get('place') in ('city', 'town', 'village', 'hamlet', 'suburb') and 'name' in t: kind = t.get('place')
                elif t.get('tourism') == 'viewpoint' and 'name' in t: kind = 'viewpoint'
                elif t.get('historic') in ('castle', 'monument') and 'name' in t: kind = t.get('historic')
                elif t.get('amenity') == 'pub' and 'name' in t: kind = 'pub'
                if kind and ('n', o.id) not in seen:
                    seen.add(('n', o.id)); pois.append((kind, t.get('name', ''), o.location.lat, o.location.lon, t.get('ele')))
            elif o.is_way():
                t = o.tags
                hw, nat = t.get('highway'), t.get('natural')
                if hw is None and nat != 'coastline': continue
                try: pts = [(nd.location.lat, nd.location.lon) for nd in o.nodes]
                except osmium.InvalidLocationError: continue
                if len(pts) < 2 or not any(inside(a, b) for a, b in pts): continue
                if ('w', o.id) in seen: continue
                seen.add(('w', o.id))
                if nat == 'coastline': coast.append(pts)
                elif hw in PATH_KIND: paths.append((PATH_KIND[hw], pts, t.get('name', '')))
            elif o.is_area():
                t = o.tags
                cls = None
                for k in ('landuse', 'natural', 'leisure', 'amenity'):
                    v = t.get(k)
                    if v and (k, v) in LAND_TAGS: cls = LAND_TAGS[(k, v)]; break
                bld = t.get('building')
                if cls is None and not bld: continue
                key = ('a', o.id)
                if key in seen: continue
                try:
                    rings = []
                    for outer in o.outer_rings():
                        ring = [(nd.lat, nd.lon) for nd in outer]
                        holes = [[(nd.lat, nd.lon) for nd in inner] for inner in o.inner_rings(outer)]
                        rings.append((ring, holes))
                except osmium.InvalidLocationError: continue
                if not rings or not any(inside(a, b) for r, _ in rings for a, b in r[::4]): continue
                seen.add(key)
                if bld and bld != 'no':
                    lv = t.get('building:levels'); h = t.get('height')
                    try: lv = float(lv) if lv else (float(h.split()[0]) / 3 if h else None)
                    except ValueError: lv = None
                    for r, _ in rings: buildings.append((lv, r))
                elif cls is not None: areas.append((cls, rings))
    return dict(areas=areas, paths=paths, buildings=buildings, coast=coast, pois=pois)


# ───────────────────────── sun (NOAA) for the predicted night slowdown
def sun_times(d, lat, lon):
    """UTC hours of sunrise and sunset on date d"""
    n = d.timetuple().tm_yday
    g = 2 * math.pi / 365 * (n - 1)
    eqt = 229.18 * (0.000075 + 0.001868 * math.cos(g) - 0.032077 * math.sin(g) - 0.014615 * math.cos(2 * g) - 0.040849 * math.sin(2 * g))
    decl = 0.006918 - 0.399912 * math.cos(g) + 0.070257 * math.sin(g) - 0.006758 * math.cos(2 * g) + 0.000907 * math.sin(2 * g) - 0.002697 * math.cos(3 * g) + 0.00148 * math.sin(3 * g)
    ha = math.degrees(math.acos(math.cos(math.radians(90.833)) / (math.cos(math.radians(lat)) * math.cos(decl)) - math.tan(math.radians(lat)) * math.tan(decl)))
    noon = 720 - 4 * lon - eqt
    return (noon - 4 * ha) / 60, (noon + 4 * ha) / 60


def minetti(g):
    g = np.clip(g, -0.45, 0.45)
    c = 155.4 * g ** 5 - 30.4 * g ** 4 - 43.3 * g ** 3 + 46.3 * g ** 2 + 19.5 * g + 3.6
    return np.clip(c / 3.6, 0.85, 4.0)  # technical trail: steep descents aren't free


def effort(d, ele):
    ds = np.diff(d); dh = np.diff(ele)
    g = np.where(ds > 0, dh / np.maximum(ds, 1e-6), 0)
    return ds * minetti(g)


def smooth(a, n):
    if n < 2: return a
    k = np.ones(n) / n
    pad = np.pad(a, (n // 2, n - 1 - n // 2), mode='edge')
    return np.convolve(pad, k, mode='valid')


def resample(lat, lon, extra, step):
    d = np.concatenate([[0], np.cumsum(hav(lat[:-1], lon[:-1], lat[1:], lon[1:]))])
    keep = np.concatenate([[True], np.diff(d) > 0])
    d, lat, lon = d[keep], lat[keep], lon[keep]; extra = [e[keep] for e in extra]
    D = np.arange(0, d[-1], step); D = np.append(D, d[-1])
    return D, np.interp(D, d, lat), np.interp(D, d, lon), [np.interp(D, d, e) for e in extra]


# ───────────────────────── main bake
def bake(slug):
    cfg = RUNS[slug]
    out_dir = os.path.join(ROOT, 'real', slug); os.makedirs(out_dir, exist_ok=True)
    log(f'== {slug}')
    # 1. track
    if cfg['src'] == 'gpx':
        import xml.etree.ElementTree as ET
        ns = {'g': 'http://www.topografix.com/GPX/1/1'}
        root = ET.parse(os.path.join(HERE, 'src', cfg['file'])).getroot()
        tp = root.findall('.//g:trkpt', ns)
        lat = np.array([float(p.get('lat')) for p in tp]); lon = np.array([float(p.get('lon')) for p in tp])
        wpts = [(w.findtext('g:cmt', '', ns) or w.findtext('g:name', '', ns), float(w.get('lat')), float(w.get('lon'))) for w in root.findall('g:wpt', ns)]
        times = None; name, sub, start_local, utc, race = cfg['name'], cfg['sub'], cfg['start'], cfg['utc'], True
        weather = cfg.get('weather', 'Cloudy')
    else:
        js = json.load(open(os.path.join(HERE, 'src', 'strava', slug + '.json')))
        P = np.array(js['pts'], dtype=np.float64)
        lat, lon, times = P[:, 0], P[:, 1], P[:, 3] - P[0, 3]
        wpts = []; name, start_local, utc, race, weather = js['name'], js['start_local'], js['utc_offset'], js['race'], js['weather']
        sub = datetime.fromisoformat(start_local).strftime('%-d %b %Y') + (' · race' if race else '')
    extra = [times] if times is not None else []
    D, lat, lon, ex = resample(lat, lon, extra, 10.0)
    pr = Proj(float(lat[0]), float(lon[0]))
    X, Z = pr.fwd(lat, lon)
    total = D[-1]
    log(f'  track {total / 1000:.1f} km, {len(D)} pts')

    # 2. areas
    W, FAR, CS = cfg['W'], cfg['FAR'], cfg['CS']
    x0, x1, z0, z1 = X.min() - FAR, X.max() + FAR, Z.min() - FAR, Z.max() + FAR
    cnx, cnz = int((x1 - x0) / CS) + 1, int((z1 - z0) / CS) + 1
    la_s, lo_w = pr.inv(x0, z1); la_n, lo_e = pr.inv(x1, z0)
    line = LineString(np.c_[X, Z]).simplify(3)
    corridor = line.buffer(W, quad_segs=4)
    cor_prep = _prep(corridor)
    # 3. coarse elevation (z12) over the whole area
    CLA, CLO = pr.inv(*np.meshgrid(x0 + np.arange(cnx) * CS, z0 + np.arange(cnz) * CS))
    log('  coarse tiles', prefetch(CLA, CLO, 12), f'grid {cnx}x{cnz}')
    CH = dem(CLA, CLO, 12)
    # 4. fine blocks along the route
    bs = BLK * FS
    bx0, bz0 = math.floor((X.min() - W) / bs), math.floor((Z.min() - W) / bs)
    bx1, bz1 = math.floor((X.max() + W) / bs), math.floor((Z.max() + W) / bs)
    blocks = [(i, j) for j in range(bz0, bz1 + 1) for i in range(bx0, bx1 + 1) if cor_prep.intersects(box(i * bs, j * bs, (i + 1) * bs, (j + 1) * bs))]
    log(f'  fine blocks {len(blocks)}')
    gx = np.arange(BLK + 1) * FS
    FX = np.array([[i * bs + gx] for i, j in blocks]).reshape(len(blocks), 1, BLK + 1).repeat(BLK + 1, 1)
    FZ = np.array([[j * bs + gx] for i, j in blocks]).reshape(len(blocks), BLK + 1, 1).repeat(BLK + 1, 2)
    FLA, FLO = pr.inv(FX, FZ)
    log('  fine tiles', prefetch(FLA[:, ::8, ::8], FLO[:, ::8, ::8], 14))
    prefetch(FLA[:, ::4, -1:], FLO[:, ::4, -1:], 14); prefetch(FLA[:, -1:, ::4], FLO[:, -1:, ::4], 14)
    FH = dem(FLA, FLO, 14)

    # 5. OSM
    pbfs = [os.path.join(OSM_DIR, p + '.osm.pbf') for p in cfg['pbf']]
    osm = read_osm(pbfs, (la_s, lo_w, la_n, lo_e))
    log(f"  osm: {len(osm['areas'])} areas, {len(osm['paths'])} paths, {len(osm['buildings'])} buildings, {len(osm['coast'])} coast ways, {len(osm['pois'])} pois")

    def to_xy(pts):
        a = np.array(pts); x, z = pr.fwd(a[:, 0], a[:, 1]); return np.c_[x, z]

    # 6. coast: signed distance (land +) → crisp shoreline
    def coast_fix(px, pz, H, maxd):
        if not osm['coast']: return H
        segs = []
        for c in osm['coast']:
            xy = to_xy(c)
            for k in range(len(xy) - 1): segs.append((xy[k], xy[k + 1]))
        A = np.array([s[0] for s in segs]); Bv = np.array([s[1] for s in segs])
        tree = STRtree(shapely.linestrings(np.stack([A, Bv], 1)))
        pts = shapely.points(px.ravel(), pz.ravel())
        idx, dist = tree.query_nearest(pts, max_distance=maxd, return_distance=True, all_matches=False)
        pi, si = idx
        a, b = A[si], Bv[si]; p = np.c_[px.ravel()[pi], pz.ravel()[pi]]
        cross = (b[:, 0] - a[:, 0]) * (p[:, 1] - a[:, 1]) - (b[:, 1] - a[:, 1]) * (p[:, 0] - a[:, 0])
        # z points south, so "left of the way" (land) flips sign
        sd = np.where(cross < 0, dist, -dist)
        h = H.ravel().copy(); v = h[pi]
        sea = sd < 0
        v = np.where(sea, np.minimum(v, -1.2 + sd * 0.12), np.maximum(v, 0.5 + sd * 0.04))
        h[pi] = v
        return h.reshape(H.shape), (pi, sd)
    sea_info = None
    if osm['coast']:
        FH, sea_info = coast_fix(FX, FZ, FH, 70)
        CH, _ = coast_fix(*np.meshgrid(x0 + np.arange(cnx) * CS, z0 + np.arange(cnz) * CS), CH, 160)

    # 7. land cover raster (10 m canvas over the corridor bbox, coarse via sampling)
    rx0, rz0 = bx0 * bs, bz0 * bs
    RW, RH = (bx1 - bx0 + 1) * BLK + 1, (bz1 - bz0 + 1) * BLK + 1
    canvas = Image.new('L', (RW, RH), NONE); dr = ImageDraw.Draw(canvas)
    big = Image.new('L', (cnx, cnz), NONE); dB = ImageDraw.Draw(big)
    rng = np.random.default_rng(7)
    by_cls = {c: [] for c in DRAW_ORDER}
    for cls, rings in osm['areas']: by_cls[cls].append(rings)
    for cls in DRAW_ORDER:
        for rings in by_cls[cls]:
            tone = int(rng.integers(0, 16)) if cls in (FARM, GRASS, HEATH) else 0
            for ring, holes in rings:
                xy = to_xy(ring)
                dr.polygon([((x - rx0) / FS, (z - rz0) / FS) for x, z in xy], fill=cls | tone << 4)
                if len(xy) > 2: dB.polygon([((x - x0) / CS, (z - z0) / CS) for x, z in xy], fill=cls | tone << 4)
                for hole in holes:
                    hx = to_xy(hole)
                    dr.polygon([((x - rx0) / FS, (z - rz0) / FS) for x, z in hx], fill=NONE)
    land = np.asarray(canvas, dtype=np.uint8)
    FL = np.stack([land[(j - bz0) * BLK:(j - bz0) * BLK + BLK + 1, (i - bx0) * BLK:(i - bx0) * BLK + BLK + 1] for i, j in blocks])
    CL = np.asarray(big, dtype=np.uint8).copy()
    FL = np.where(FH < -0.5, SEA, FL).astype(np.uint8); CL = np.where(CH < -0.5, SEA, CL).astype(np.uint8)

    # 8. track elevation from the terrain we render (smoothed), and timing
    TE = smooth(dem(lat, lon, 14), 9)  # ~90 m: DEM noise at cliff edges otherwise inflates the climbing
    if sea_info is not None:  # the trail is always on land
        TE = np.maximum(TE, 1.0)
    cps = []
    if times is not None:
        T = ex[0]
    else:
        T, cps = predict(slug, D, TE, lat, lon, wpts, start_local, utc)
    gain = float(np.sum(np.clip(np.diff(smooth(TE, 3)), 0, None)))
    log(f'  gain {gain:.0f} m, time {T[-1] / 3600:.2f} h')

    # 9. vectors clipped to the corridor
    def simp(xy, tol):
        ls = LineString(xy).simplify(tol); return np.asarray(ls.coords)
    paths = []
    for kind, pts, nm in osm['paths']:
        xy = to_xy(pts)
        ls = LineString(xy)
        if not cor_prep.intersects(ls): continue
        g = ls.intersection(corridor)
        for part in (g.geoms if hasattr(g, 'geoms') else [g]):
            if part.length < 5 or part.geom_type != 'LineString': continue
            c = np.asarray(part.simplify(1.5).coords)
            paths.append([kind] + np.round(c).astype(int).ravel().tolist())
    bl_zone = line.buffer(min(W * 0.7, 450))
    bz_prep = _prep(bl_zone)
    blds = []
    for lv, ring in osm['buildings']:
        xy = to_xy(ring)
        if len(xy) < 4: continue
        c = xy.mean(0)
        if not bz_prep.contains(Point(c)): continue
        pg = Polygon(xy).simplify(0.8)
        if pg.is_empty or pg.area < 12 or pg.geom_type != 'Polygon': continue
        cc = np.asarray(pg.exterior.coords)[:-1]
        blds.append([round(lv or 0, 1)] + np.round(cc, 1).ravel().tolist())
    poi_out = []
    for kind, nm, la, lo, ele in osm['pois']:
        x, z = pr.fwd(la, lo); x, z = float(x), float(z)
        d = line.distance(Point(x, z))
        lim = {'lighthouse': 4000, 'peak': 2500, 'city': 6000, 'town': 5000, 'village': 2500, 'hamlet': 900, 'suburb': 1200, 'viewpoint': 800, 'castle': 2500, 'monument': 1200, 'pub': 250}.get(kind, 500)
        if d <= lim: poi_out.append([kind, nm, round(x), round(z)])
    log(f'  kept {len(paths)} paths, {len(blds)} buildings, {len(poi_out)} places')

    # 10. write
    data = dict(slug=slug, name=name, sub=sub, kind=cfg.get('kind', 'done'), race=race, start=start_local, utc=utc, weather=weather,
                season=cfg['season'], lat0=pr.lat0, lon0=pr.lon0, km=round(total / 1000, 2), gain=round(gain), secs=round(float(T[-1])),
                track=np.round(np.c_[X, Z, TE, T], 1).ravel().tolist(), cps=cps, paths=paths, buildings=blds, pois=poi_out,
                grid=dict(x0=x0, z0=z0, cs=CS, nx=cnx, nz=cnz, fs=FS, blk=BLK, nblocks=len(blocks)))
    with gzip.open(os.path.join(out_dir, 'data.json.gz'), 'wt', compresslevel=9) as f: json.dump(data, f, separators=(',', ':'))
    buf = io.BytesIO()
    buf.write(np.clip(np.round(CH * 10), -32000, 32000).astype('<i2').tobytes()); buf.write(CL.tobytes())
    buf.write(np.array(blocks, dtype='<i2').tobytes())
    buf.write(np.clip(np.round(FH * 10), -32000, 32000).astype('<i2').tobytes()); buf.write(FL.tobytes())
    with gzip.open(os.path.join(out_dir, 'grid.bin.gz'), 'wb', compresslevel=9) as f: f.write(buf.getvalue())
    for fn in ('data.json.gz', 'grid.bin.gz'): log(f'  {fn}: {os.path.getsize(os.path.join(out_dir, fn)) / 1e6:.2f} MB')


def predict(slug, D, TE, lat, lon, wpts, start_local, utc):
    """Predicted race timing from Xavier's own Strava: calibrated on his longest run (Buckingham Palace → Southend,
    75.5 km in 10:19:05 elapsed incl. stops), scaled by effort (grade-adjusted) with a Riegel-style fatigue exponent,
    then slowed for the technical winter coast path and for running in the dark."""
    ref = json.load(open(os.path.join(HERE, 'src', 'strava', 'southend.json')))
    R = np.array(ref['pts'])
    rd, rla, rlo, (ralt,) = resample(R[:, 0], R[:, 1], [R[:, 2]], 10.0)
    E_ref = effort(rd, smooth(ralt, 5)).sum(); T_ref = R[-1, 3] - R[0, 3]
    e = effort(D, TE); E = e.sum()
    tech, winter = 1.15, 1.06
    T_total = T_ref * (E / E_ref) ** 1.07 * tech * winter
    t0 = datetime.fromisoformat(start_local).replace(tzinfo=timezone(timedelta(hours=utc)))
    # checkpoints: map official names to the GPX aid-station waypoints → distance along our track
    X, Z = Proj(lat[0], lon[0]).fwd(lat, lon)
    def nearest_d(la, lo):
        x, z = Proj(lat[0], lon[0]).fwd(la, lo); i = int(np.argmin((X - x) ** 2 + (Z - z) ** 2)); return float(D[i])
    cps = []
    for nm, km, cut, assist in ARC_CPS:
        d = None
        for wn, wla, wlo in wpts:
            if nm.split(' ')[0].split("'")[0].lower() in wn.lower(): d = nearest_d(wla, wlo); break
        if d is None: d = 0.0 if km == 0 else (float(D[-1]) if nm.startswith('Finish') else km / 174.4 * float(D[-1]))
        cps.append(dict(name=nm, km=km, d=round(d), cut=cut, assist=assist, stop=(12 if assist else 5) * 60 if 0 < km < 174 else 0))
    cps.sort(key=lambda c: c['d'])
    # spread time along the course: effort x fatigue x darkness, plus aid-station stops
    fat = 1 + 0.3 * D[1:] / D[-1]
    stops = sum(c['stop'] for c in cps)
    for _ in range(3):
        mid_t = np.concatenate([[0], np.cumsum(e * fat)]); mid_t = mid_t / mid_t[-1] * (T_total - stops)
        dark = np.zeros(len(e))
        for k in range(len(e)):
            tt = t0 + timedelta(seconds=float(mid_t[k]))
            sr, ss = sun_times(tt.date(), float(lat[k]), float(lon[k]))
            hu = (tt.astimezone(timezone.utc).hour + tt.astimezone(timezone.utc).minute / 60)
            dark[k] = 1.0 if (hu < sr - 0.4 or hu > ss + 0.4) else 0.0
        wgt = e * fat * (1 + 0.12 * dark)
    run_t = np.concatenate([[0], np.cumsum(wgt)]); run_t = run_t / run_t[-1] * (T_total - stops)
    T = run_t.copy()
    for c in cps:
        if c['stop']: T[D >= c['d']] += c['stop']
    for c in cps:
        i = int(np.searchsorted(D, c['d'])); i = min(i, len(T) - 1)
        c['eta'] = round(float(T[i])); c['eta_local'] = (t0 + timedelta(seconds=float(T[i]))).strftime('%a %H:%M')
    log(f'  predicted {T[-1] / 3600:.2f} h (effort ratio {E / E_ref:.2f}); ' + ', '.join(f"{c['name']} {c['eta_local']}" + (f" (cut {c['cut'][11:]})" if c['cut'] else '') for c in cps))
    return T, cps


if __name__ == '__main__':
    which = sys.argv[1:] or ['arc']
    if which == ['all']: which = list(RUNS)
    for s in which: bake(s)
