#!/usr/bin/env python3
"""Builds public/trains/india.json from the RailGrid India dataset.

    git clone --depth 1 https://github.com/134shubhamyadav/railgrid-india
    python3 scripts/build_trains.py railgrid-india public/trains/india.json
"""
import gzip, heapq, json, math, os, sys
from collections import Counter, defaultdict

HOP_KM = 25          # longest station-to-station hop trusted as a piece of line
MAX_KMH = 200        # straight-line speed above this means bad coordinates or times
DAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']


def load(path):
    opener = gzip.open if path.endswith('.gz') else open
    with opener(path, 'rt', encoding='utf-8') as f:
        return json.load(f)


def main(src, out):
    p = os.path.join(src, 'data', 'processed')
    trains = load(os.path.join(p, 'trains.json.gz'))
    routes = load(os.path.join(p, 'routes.json.gz'))
    traversal = load(os.path.join(p, 'route_traversal.json.gz'))
    pos, names = {}, {}
    for s in load(os.path.join(p, 'stations.json')):
        lat, lon = s.get('latitude'), s.get('longitude')
        if lat is not None and lon is not None and 6 < lat < 38 and 68 < lon < 98:
            pos[s['station_code']] = (float(lon), float(lat))
            names[s['station_code']] = s['station_name']

    def km(a, b):
        (x1, y1), (x2, y2) = pos[a], pos[b]
        dx = math.radians(x2 - x1) * math.cos(math.radians((y1 + y2) / 2))
        return 6371 * math.hypot(dx, math.radians(y2 - y1))

    # line graph from every pair of neighbouring stations any train passes
    graph = defaultdict(dict)
    for nodes in traversal.values():
        codes = [n['code'] for n in nodes if n['code'] in pos]
        for a, b in zip(codes, codes[1:]):
            d = km(a, b)
            if a != b and d <= HOP_KM:
                graph[a][b] = graph[b][a] = d

    cache = {}

    def shortest(a, b):
        limit = km(a, b) * 1.4 + 4
        # weighting by d**1.2 prefers a chain of short hops over a long shortcut
        heap, seen = [(0.0, 0.0, a, [a])], set()
        while heap:
            cost, length, node, path = heapq.heappop(heap)
            if node == b:
                return path
            if node in seen:
                continue
            seen.add(node)
            for nxt, d in graph.get(node, {}).items():
                if nxt not in seen and length + d <= limit:
                    heapq.heappush(heap, (cost + d ** 1.2, length + d, nxt, path + [nxt]))
        return None

    def despike(path):
        i = 1
        while i < len(path) - 1:
            a, n, b = path[i - 1], path[i], path[i + 1]
            if km(a, n) + km(n, b) > 1.8 * km(a, b) + 3:
                del path[i]
                i = max(1, i - 1)
            else:
                i += 1
        return path

    def segment(a, b, hint):
        key = (a, b, tuple(hint))
        if key in cache:
            return cache[key]
        path = despike([a] + [c for c in hint if c in pos and c not in (a, b)] + [b])
        approx = False
        full = [path[0]]
        for x, y in zip(path, path[1:]):
            if km(x, y) > 12:
                via = shortest(x, y)
                if via:
                    full += via[1:]
                    continue
                approx = approx or km(x, y) > HOP_KM
            full.append(y)
        cache[key] = (tuple(despike(full)), approx)
        return cache[key]

    st_index, stations, seg_index, segments, approx_ids = {}, [], {}, [], []
    types, out_trains, dropped = [], [], Counter()

    def station(code):
        if code not in st_index:
            st_index[code] = len(stations)
            lon, lat = pos[code]
            stations.append([code, names[code], round(lon, 4), round(lat, 4)])
        return st_index[code]

    for t in trains:
        no = t['train_number']
        if t.get('train_status') != 'ACTIVE':
            continue
        cat = (t.get('source_classification') or '').upper()
        if 'PARCEL' in cat or 'CARGO' in (t.get('train_name') or '').upper():
            dropped['goods or parcel'] += 1
            continue
        days = sum(1 << i for i, d in enumerate(DAY) if d in (t.get('operating_days') or []))
        route = routes.get(no)
        if not days or not route:
            dropped['no days or route'] += 1
            continue
        stops, times, last = [], [], -1
        ok = True
        for k, r in enumerate(route):
            if r['code'] not in pos:
                continue
            arr, dep = r.get('arr') or r.get('dep'), r.get('dep') or r.get('arr')
            if not arr:
                continue
            a = (r.get('day') or 0) * 1440 + int(arr[:2]) * 60 + int(arr[3:5])
            d = (r.get('dep_day', r.get('day')) or 0) * 1440 + int(dep[:2]) * 60 + int(dep[3:5])
            while a < last:
                a += 1440
            while d < a:
                d += 1440
            if stops and r['code'] == stops[-1]:
                continue
            if stops:
                dist = km(stops[-1], r['code'])
                if dist > 15 and dist / (max(a - last, 1) / 60) > MAX_KMH:
                    ok = False
                if a - last > 30 * 60:
                    ok = False
            stops.append(r['code'])
            times += [a, d]
            last = d
        if not ok or len(stops) < 2 or times[-2] - times[1] > 6 * 1440:
            dropped['impossible times or coordinates'] += 1
            continue

        nodes = [n['code'] for n in traversal.get(no, [])]
        segs, cursor = [], 0
        for a, b in zip(stops, stops[1:]):
            hint = []
            try:
                i = nodes.index(a, cursor)
                j = nodes.index(b, i + 1)
                hint, cursor = nodes[i + 1:j], j
            except ValueError:
                pass
            path, approx = segment(a, b, hint)
            ids = tuple(station(c) for c in path)
            if ids not in seg_index:
                seg_index[ids] = len(segments)
                segments.append(list(ids))
                if approx:
                    approx_ids.append(seg_index[ids])
            segs.append(seg_index[ids])
        kind = t.get('train_type') or 'Express'
        if kind not in types:
            types.append(kind)
        out_trains.append([no, ' '.join(t['train_name'].split()), types.index(kind), days, segs, times])

    os.makedirs(os.path.dirname(out), exist_ok=True)
    with open(out, 'w', encoding='utf-8') as f:
        json.dump({'snapshot': '2026-12-15', 'types': types, 'stations': stations, 'segments': segments,
                   'approx': approx_ids, 'trains': out_trains}, f, separators=(',', ':'), ensure_ascii=False)
    print('trains', len(out_trains), 'stations', len(stations), 'segments', len(segments),
          'approx segments', len(approx_ids), 'dropped', dict(dropped), 'bytes', os.path.getsize(out))


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
