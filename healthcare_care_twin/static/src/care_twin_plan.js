/** @odoo-module **/

/**
 * The free plan of a floor: each room, common area or corridor is a
 * rectangle of its own with doors on its walls, and people find their way
 * on a grid. Pure functions, no three.js: metres in the frame of the
 * building's group (the lift end at the origin, x along the building, z
 * across it, before any mirror).
 *
 * A space: `{type: "room" | "area" | "corridor", id?, x, z, w, d, doors}`,
 * `x`/`z` its middle, `w` along x, `d` along z; a door: `{side: "n" | "e" |
 * "s" | "w", at}`, `at` metres from the middle of its wall. Two corridors
 * touching are one corridor: the wall between them stays open.
 */

export const DOOR = 1.3;        // width of a door
const CELL = 0.5;               // the grid of the way finding
const CLEAR = 0.3;              // a walker keeps this far from a wall
const NORMALS = { n: [0, -1], s: [0, 1], w: [-1, 0], e: [1, 0] };
export const TURNED = { n: "e", e: "s", s: "w", w: "n" };   // a quarter turn

export function edgesOf(s) {
    return { x0: s.x - s.w / 2, x1: s.x + s.w / 2, z0: s.z - s.d / 2, z1: s.z + s.d / 2 };
}

export function boundsOf(spaces) {
    if (!spaces.length) {
        return { x0: 0, x1: 1, z0: -0.5, z1: 0.5 };
    }
    const r = spaces.map(edgesOf);
    return {
        x0: Math.min(...r.map((e) => e.x0)), x1: Math.max(...r.map((e) => e.x1)),
        z0: Math.min(...r.map((e) => e.z0)), z1: Math.max(...r.map((e) => e.z1)),
    };
}

export function inside(s, x, z, margin = 0) {
    const e = edgesOf(s);
    return x >= e.x0 + margin && x <= e.x1 - margin && z >= e.z0 + margin && z <= e.z1 - margin;
}

/** The space under a point, the smallest when several hold it, or -1; `reach` widens each one (a click on its wall). */
export function spaceAt(spaces, x, z, reach = 0) {
    let best = -1;
    spaces.forEach((s, i) => {
        if (inside(s, x, z, -reach) && (best < 0 || s.w * s.d < spaces[best].w * spaces[best].d)) {
            best = i;
        }
    });
    return best;
}

/** Two spaces sharing floor, beyond a touch. */
export function overlaps(a, b) {
    const p = edgesOf(a);
    const q = edgesOf(b);
    return p.x0 < q.x1 - 0.01 && q.x0 < p.x1 - 0.01 && p.z0 < q.z1 - 0.01 && q.z0 < p.z1 - 0.01;
}

/** The middle of a door on its wall, and the way out of the space. */
export function doorPoint(s, door) {
    const e = edgesOf(s);
    const [nx, nz] = NORMALS[door.side];
    const x = door.side === "w" ? e.x0 : door.side === "e" ? e.x1 : s.x + door.at;
    const z = door.side === "n" ? e.z0 : door.side === "s" ? e.z1 : s.z + door.at;
    return { x, z, nx, nz, along: nz ? "x" : "z" };
}

/** The door nearest to a point of a space: the wall it is closest to, the offset along it. */
export function doorNear(s, x, z) {
    const e = edgesOf(s);
    const gaps = { n: Math.abs(z - e.z0), s: Math.abs(z - e.z1), w: Math.abs(x - e.x0), e: Math.abs(x - e.x1) };
    const side = Object.keys(gaps).sort((a, b) => gaps[a] - gaps[b])[0];
    const across = side === "n" || side === "s";
    const room = Math.max(0, ((across ? s.w : s.d) - DOOR) / 2);
    const raw = across ? x - s.x : z - s.z;
    return { side, at: Math.round(Math.max(-room, Math.min(room, raw)) * 2) / 2 };
}

/** The stretches of wall two corridors share: open. */
function junctions(spaces) {
    const ways = spaces.filter((s) => s.type === "corridor").map(edgesOf);
    const open = [];
    for (let i = 0; i < ways.length; i++) {
        for (let j = 0; j < ways.length; j++) {
            const a = ways[i];
            const b = ways[j];
            if (i !== j && Math.abs(a.x1 - b.x0) < 0.05) {
                const lo = Math.max(a.z0, b.z0);
                const hi = Math.min(a.z1, b.z1);
                if (hi - lo > 0.5) {
                    open.push({ along: "z", c: a.x1, a: lo, b: hi });
                }
            }
            if (i !== j && Math.abs(a.z1 - b.z0) < 0.05) {
                const lo = Math.max(a.x0, b.x0);
                const hi = Math.min(a.x1, b.x1);
                if (hi - lo > 0.5) {
                    open.push({ along: "x", c: a.z1, a: lo, b: hi });
                }
            }
        }
    }
    return open;
}

/**
 * The walls of a floor as boxes `{x, z, w, d}`: every side of every space,
 * the same line drawn once, cut where a door of either side or an open
 * junction of two corridors stands.
 */
export function wallsOf(spaces, thickness) {
    const cuts = junctions(spaces);
    const lines = new Map();
    const line = (along, c) => {
        const key = `${along}:${Math.round(c * 20)}`;
        if (!lines.has(key)) {
            lines.set(key, { along, c, parts: [] });
        }
        return lines.get(key);
    };
    for (const s of spaces) {
        const e = edgesOf(s);
        line("x", e.z0).parts.push([e.x0, e.x1]);
        line("x", e.z1).parts.push([e.x0, e.x1]);
        line("z", e.x0).parts.push([e.z0, e.z1]);
        line("z", e.x1).parts.push([e.z0, e.z1]);
        for (const door of s.doors || []) {
            const p = doorPoint(s, door);
            const middle = p.along === "x" ? p.x : p.z;
            cuts.push({ along: p.along, c: p.along === "x" ? p.z : p.x, a: middle - DOOR / 2, b: middle + DOOR / 2 });
        }
    }
    const boxes = [];
    for (const { along, c, parts } of lines.values()) {
        // The parts merged, then the doors taken out.
        parts.sort((p, q) => p[0] - q[0]);
        let pieces = [];
        for (const [a, b] of parts) {
            const last = pieces[pieces.length - 1];
            if (last && a <= last[1] + 0.01) {
                last[1] = Math.max(last[1], b);
            } else {
                pieces.push([a, b]);
            }
        }
        for (const cut of cuts) {
            if (cut.along !== along || Math.abs(cut.c - c) > 0.05) {
                continue;
            }
            pieces = pieces.flatMap(([a, b]) => {
                if (cut.b <= a || cut.a >= b) {
                    return [[a, b]];
                }
                return [[a, cut.a], [cut.b, b]].filter(([p, q]) => q - p > 0.05);
            });
        }
        for (const [a, b] of pieces) {
            boxes.push(along === "x"
                ? { x: (a + b) / 2, z: c, w: b - a, d: thickness }
                : { x: c, z: (a + b) / 2, w: thickness, d: b - a });
        }
    }
    return boxes;
}

/** The doors opening on no space: the ways in and out of the floor. */
export function outerDoors(spaces) {
    const doors = [];
    spaces.forEach((s, index) => {
        for (const door of s.doors || []) {
            const p = doorPoint(s, door);
            const ox = p.x + p.nx * 0.8;
            const oz = p.z + p.nz * 0.8;
            if (spaceAt(spaces, ox, oz) < 0) {
                doors.push({ index, door, p });
            }
        }
    });
    return doors;
}

/**
 * The way in of a ground floor, by preference (`rank`, lower first): its
 * door, the point just inside it and the step outside where the path to the
 * walkway starts; null without any door to the outside.
 */
export function exitOf(spaces, rank = () => 0) {
    const doors = outerDoors(spaces);
    if (!doors.length) {
        return null;
    }
    doors.sort((a, b) => rank(spaces[a.index]) - rank(spaces[b.index]));
    const { p } = doors[0];
    return {
        door: { x: p.x, z: p.z },
        edge: { x: p.x - p.nx * 0.6, z: p.z - p.nz * 0.6 },
        exit: { x: p.x + p.nx * 1.7, z: p.z + p.nz * 1.7 },
    };
}

/** The walkable cells of a floor, and the shortest ways across them. */
export class FloorGrid {
    constructor(spaces) {
        const b = boundsOf(spaces);
        this.x0 = b.x0 - 2;
        this.z0 = b.z0 - 2;
        this.nx = Math.ceil((b.x1 + 2 - this.x0) / CELL);
        this.nz = Math.ceil((b.z1 + 2 - this.z0) / CELL);
        this.open = new Uint8Array(this.nx * this.nz);
        this.cache = new Map();
        for (const s of spaces) {
            const e = edgesOf(s);
            this._mark(e.x0 + CLEAR, e.x1 - CLEAR, e.z0 + CLEAR, e.z1 - CLEAR);
            for (const door of s.doors || []) {
                const p = doorPoint(s, door);
                const out = spaceAt(spaces, p.x + p.nx * 0.8, p.z + p.nz * 0.8) < 0 ? 1.8 : 0.7;
                const half = DOOR / 2 - 0.2;
                const reachIn = -0.7;
                const [a, c] = [reachIn, out].map((k) => [p.x + p.nx * k, p.z + p.nz * k]);
                if (p.along === "x") {
                    this._mark(p.x - half, p.x + half, Math.min(a[1], c[1]), Math.max(a[1], c[1]));
                } else {
                    this._mark(Math.min(a[0], c[0]), Math.max(a[0], c[0]), p.z - half, p.z + half);
                }
            }
        }
        for (const j of junctions(spaces)) {
            if (j.along === "z") {
                this._mark(j.c - 0.7, j.c + 0.7, j.a + CLEAR, j.b - CLEAR);
            } else {
                this._mark(j.a + CLEAR, j.b - CLEAR, j.c - 0.7, j.c + 0.7);
            }
        }
    }

    _mark(x0, x1, z0, z1) {
        for (let i = 0; i < this.nx; i++) {
            const x = this.x0 + (i + 0.5) * CELL;
            if (x < x0 || x > x1) {
                continue;
            }
            for (let k = 0; k < this.nz; k++) {
                const z = this.z0 + (k + 0.5) * CELL;
                if (z >= z0 && z <= z1) {
                    this.open[k * this.nx + i] = 1;
                }
            }
        }
    }

    _cell(x, z) {
        const i = Math.floor((x - this.x0) / CELL);
        const k = Math.floor((z - this.z0) / CELL);
        return i < 0 || k < 0 || i >= this.nx || k >= this.nz ? -1 : k * this.nx + i;
    }

    _isOpen(x, z) {
        const c = this._cell(x, z);
        return c >= 0 && this.open[c] === 1;
    }

    _center(c) {
        return { x: this.x0 + ((c % this.nx) + 0.5) * CELL, z: this.z0 + (Math.floor(c / this.nx) + 0.5) * CELL };
    }

    /** The open cell nearest to a point (a bed by a wall, a desk), within a few metres. */
    _nearestOpen(x, z) {
        const c = this._cell(x, z);
        if (c >= 0 && this.open[c]) {
            return c;
        }
        let best = -1;
        let bestD = Infinity;
        const r = Math.ceil(3 / CELL);
        const i0 = Math.floor((x - this.x0) / CELL);
        const k0 = Math.floor((z - this.z0) / CELL);
        for (let i = Math.max(0, i0 - r); i <= Math.min(this.nx - 1, i0 + r); i++) {
            for (let k = Math.max(0, k0 - r); k <= Math.min(this.nz - 1, k0 + r); k++) {
                const n = k * this.nx + i;
                if (this.open[n]) {
                    const p = this._center(n);
                    const d = (p.x - x) ** 2 + (p.z - z) ** 2;
                    if (d < bestD) {
                        bestD = d;
                        best = n;
                    }
                }
            }
        }
        return best;
    }

    /** A straight walk from p to q stays on open cells (the first and last steps may start off them). */
    _clear(p, q, loose) {
        const len = Math.hypot(q.x - p.x, q.z - p.z);
        const steps = Math.ceil(len / 0.2);
        for (let s = 1; s < steps; s++) {
            const t = s / steps;
            const d = t * len;
            if ((loose.p && d < 0.6) || (loose.q && len - d < 0.6)) {
                continue;
            }
            if (!this._isOpen(p.x + (q.x - p.x) * t, p.z + (q.z - p.z) * t)) {
                return false;
            }
        }
        return true;
    }

    /**
     * The turning points of the shortest walk from `from` to `to`, both
     * left out; null when no way joins them (a room without a door).
     */
    way(from, to) {
        const key = `${from.x.toFixed(1)},${from.z.toFixed(1)}>${to.x.toFixed(1)},${to.z.toFixed(1)}`;
        if (this.cache.has(key)) {
            return this.cache.get(key);
        }
        const result = this._search(from, to);
        this.cache.set(key, result);
        return result;
    }

    _search(from, to) {
        const start = this._nearestOpen(from.x, from.z);
        const goal = this._nearestOpen(to.x, to.z);
        if (start < 0 || goal < 0) {
            return null;
        }
        const n = this.nx * this.nz;
        const cost = new Float32Array(n).fill(Infinity);
        const came = new Int32Array(n).fill(-1);
        const closed = new Uint8Array(n);
        const g = this._center(goal);
        const h = (c) => {
            const p = this._center(c);
            const dx = Math.abs(p.x - g.x);
            const dz = Math.abs(p.z - g.z);
            return Math.max(dx, dz) + 0.414 * Math.min(dx, dz);
        };
        const heap = [];
        const push = (c, f) => {
            heap.push([f, c]);
            let i = heap.length - 1;
            while (i > 0) {
                const up = (i - 1) >> 1;
                if (heap[up][0] <= heap[i][0]) {
                    break;
                }
                [heap[up], heap[i]] = [heap[i], heap[up]];
                i = up;
            }
        };
        const pop = () => {
            const top = heap[0];
            const last = heap.pop();
            if (heap.length) {
                heap[0] = last;
                let i = 0;
                for (;;) {
                    const l = 2 * i + 1;
                    const r = l + 1;
                    let m = i;
                    if (l < heap.length && heap[l][0] < heap[m][0]) {
                        m = l;
                    }
                    if (r < heap.length && heap[r][0] < heap[m][0]) {
                        m = r;
                    }
                    if (m === i) {
                        break;
                    }
                    [heap[m], heap[i]] = [heap[i], heap[m]];
                    i = m;
                }
            }
            return top[1];
        };
        cost[start] = 0;
        push(start, h(start));
        const steps = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, 1.414], [1, -1, 1.414], [-1, 1, 1.414], [-1, -1, 1.414]];
        while (heap.length) {
            const c = pop();
            if (c === goal) {
                break;
            }
            if (closed[c]) {
                continue;
            }
            closed[c] = 1;
            const ci = c % this.nx;
            const ck = Math.floor(c / this.nx);
            for (const [di, dk, w] of steps) {
                const i = ci + di;
                const k = ck + dk;
                if (i < 0 || k < 0 || i >= this.nx || k >= this.nz) {
                    continue;
                }
                const next = k * this.nx + i;
                // Never across the corner of a wall.
                if (!this.open[next] || (di && dk && (!this.open[ck * this.nx + i] || !this.open[k * this.nx + ci]))) {
                    continue;
                }
                const c2 = cost[c] + w;
                if (c2 < cost[next]) {
                    cost[next] = c2;
                    came[next] = c;
                    push(next, c2 + h(next));
                }
            }
        }
        if (start !== goal && came[goal] < 0) {
            return null;
        }
        const cells = [];
        for (let c = goal; c !== start; c = came[c]) {
            cells.push(c);
        }
        cells.push(start);
        cells.reverse();
        // Smoothed: from each point, straight to the farthest one in sight.
        const points = [from, ...cells.map((c) => this._center(c)), to];
        const last = points.length - 1;
        const turns = [];
        let i = 0;
        while (i < last) {
            let j = last;
            while (j > i + 1 && !this._clear(points[i], points[j], { p: i === 0, q: j === last })) {
                j--;
            }
            if (j < last) {
                turns.push(points[j]);
            }
            i = j;
        }
        return turns;
    }
}
