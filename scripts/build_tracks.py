#!/usr/bin/env python3
"""Routes every station-to-station hop along real track lines -> public/trains/tracks.json.

    git clone --depth 1 https://github.com/datta07/INDIAN-SHAPEFILES
    python3 scripts/build_tracks.py INDIAN-SHAPEFILES/INDIA/INDIAN_RAILWAYS.geojson public/trains/india.json public/trains/tracks.json
"""
import heapq, json, math, sys
from collections import defaultdict


def km(a, b):
    dx = math.radians(b[0] - a[0]) * math.cos(math.radians((a[1] + b[1]) / 2))
    return 6371 * math.hypot(dx, math.radians(b[1] - a[1]))


def simplify(pts, tol=0.006):  # Douglas-Peucker, tolerance 6 m
    keep = {0, len(pts) - 1}
    stack = [(0, len(pts) - 1)]
    while stack:
        i, j = stack.pop()
        c = math.cos(math.radians(pts[i][1])) * 111.2
        ax, ay = pts[i][0] * c, pts[i][1] * 111.2
        dx, dy = pts[j][0] * c - ax, pts[j][1] * 111.2 - ay
        best, at = tol, None
        for k in range(i + 1, j):
            px, py = pts[k][0] * c - ax, pts[k][1] * 111.2 - ay
            t = max(0, min(1, (px * dx + py * dy) / (dx * dx + dy * dy))) if dx or dy else 0
            d = math.hypot(px - t * dx, py - t * dy)
            if d > best:
                best, at = d, k
        if at:
            keep.add(at)
            stack += [(i, at), (at, j)]
    return [pts[k] for k in sorted(keep)]


def encode(pts):  # deltas in units of 1e-5 degrees
    out, x, y = [], 0, 0
    for p in pts:
        nx, ny = round(p[0] * 1e5), round(p[1] * 1e5)
        out += [nx - x, ny - y]
        x, y = nx, ny
    return out


def main(track_file, data_file, out_file):
    ids, pts, graph = {}, [], defaultdict(dict)

    def node(p):
        key = (round(p[0], 5), round(p[1], 5))
        if key not in ids:
            ids[key] = len(pts)
            pts.append(key)
        return ids[key]

    def link(a, b):
        if a != b:
            graph[a][b] = graph[b][a] = km(pts[a], pts[b])

    for f in json.load(open(track_file, encoding='utf-8'))['features']:
        g = f.get('geometry')
        if not g:
            continue
        for line in g['coordinates'] if g['type'] == 'MultiLineString' else [g['coordinates']]:
            chain = [node(p) for p in line]
            for a, b in zip(chain, chain[1:]):
                link(a, b)

    cell = lambda p: (int(p[0] * 100), int(p[1] * 100))
    grid = defaultdict(list)
    for i, p in enumerate(pts):
        grid[cell(p)].append(i)

    def near(p, radius):
        cx, cy = cell(p)
        r = int(radius) + 1
        found = []
        for x in range(cx - r, cx + r + 1):
            for y in range(cy - r, cy + r + 1):
                for i in grid.get((x, y), []):
                    d = km(p, pts[i])
                    if d <= radius:
                        found.append((d, i))
        return sorted(found)

    # close small digitising gaps: join dead ends to anything within 60 m
    for i in [i for i in graph if len(graph[i]) == 1]:
        for d, j in near(pts[i], 0.06):
            if j != i and j not in graph[i]:
                link(i, j)
                break

    component, sizes = {}, []
    for start in graph:
        if start in component:
            continue
        stack, n = [start], 0
        component[start] = len(sizes)
        while stack:
            a = stack.pop()
            n += 1
            for b in graph[a]:
                if b not in component:
                    component[b] = len(sizes)
                    stack.append(b)
        sizes.append(n)

    data = json.load(open(data_file, encoding='utf-8'))
    stations = [(s[2], s[3]) for s in data['stations']]
    candidates = {}

    def options(s):
        if s not in candidates:
            found = [(d, i) for d, i in near(stations[s], 1.5) if i in component and sizes[component[i]] > 200]
            picked = []
            for d, i in found:  # spread out, so that several separate tracks are represented
                if all(km(pts[i], pts[j]) > 0.12 for _, j in picked):
                    picked.append((d, i))
                if len(picked) == 8:
                    break
            candidates[s] = picked
        return candidates[s]

    anchor = {}

    def route(a, b, ends_a=None, ends_b=None):
        straight = km(stations[a], stations[b])
        limit = straight * 1.5 + 2
        goals = {i: d for d, i in (ends_b or options(b))}
        heap, best, prev = [], {}, {}
        for d, i in (ends_a or options(a)):
            best[i] = d * 3
            heapq.heappush(heap, (d * 3, i))
        end, end_cost = None, float('inf')
        while heap:
            cost, n = heapq.heappop(heap)
            if cost >= end_cost or cost > limit + 6:
                break
            if cost > best[n]:
                continue
            if n in goals and cost + goals[n] * 3 < end_cost:
                end, end_cost = n, cost + goals[n] * 3
            for m, d in graph[n].items():
                if cost + d < best.get(m, float('inf')):
                    best[m] = cost + d
                    prev[m] = n
                    heapq.heappush(heap, (cost + d, m))
        if end is None:
            return None
        path = [end]
        while path[-1] in prev:
            path.append(prev[path[-1]])
        line = [pts[i] for i in reversed(path)]
        length = sum(km(x, y) for x, y in zip(line, line[1:]))
        if len(line) < 2 or not straight * 0.7 - 0.5 <= length <= limit:
            return None
        return line

    hops = {tuple(sorted(h)) for seg in data['segments'] for h in zip(seg, seg[1:])}
    out, total_km, routed_km = {}, 0, 0
    # first pass: see which track point each station is usually reached at, then make every hop use it
    votes = defaultdict(lambda: defaultdict(int))
    for a, b in sorted(hops):
        line = route(a, b) if km(stations[a], stations[b]) < 200 else None
        if line:
            votes[a][ids[line[0]]] += 1
            votes[b][ids[line[-1]]] += 1
    for s, v in votes.items():
        i = max(v, key=v.get)
        anchor[s] = [(km(stations[s], pts[i]), i)]
    for a, b in sorted(hops):
        d = km(stations[a], stations[b])
        total_km += d
        line = (route(a, b, anchor.get(a), anchor.get(b)) or route(a, b)) if d < 200 else None
        if line:
            routed_km += d
            out[f'{a}-{b}'] = encode(simplify(line))
    json.dump(out, open(out_file, 'w'), separators=(',', ':'))
    print(f'hops {len(hops)} on track {len(out)} ({len(out) / len(hops):.0%}), by length {routed_km / total_km:.0%}')


if __name__ == '__main__':
    main(*sys.argv[1:4])
