// Fake geometry kernel for the mockup. Every solid is a "prism": a rounded
// rectangle (or circle) pushed out of, or cut into, a flat face.
// Replaying the feature list rebuilds everything, so edits to early steps ripple forward.
const Model = (() => {
  const SEG = 10, V3 = THREE.Vector3, M4 = THREE.Matrix4;

  // Outline of a rounded rectangle, shrunk inward by d. Counter-clockwise.
  function ring(rc, vr, d = 0) {
    const cs = [[rc.x0 + d, rc.y0 + d, 1, 1, 180], [rc.x1 - d, rc.y0 + d, -1, 1, 270],
                [rc.x1 - d, rc.y1 - d, -1, -1, 0], [rc.x0 + d, rc.y1 - d, 1, -1, 90]];
    const out = [];
    cs.forEach(([x, y, sx, sy, a0], i) => {
      const r = Math.max(0, vr[i] - d), cx = x + sx * r, cy = y + sy * r;
      for (let k = 0; k <= SEG; k++) {
        const a = (a0 + 90 * k / SEG) * Math.PI / 180, nx = Math.cos(a), ny = Math.sin(a);
        out.push({ x: cx + nx * r, y: cy + ny * r, nx, ny });
      }
    });
    return out;
  }

  function sketchRect(sk) {
    if (sk.shape === 'circle') return { x0: sk.cx - sk.r, x1: sk.cx + sk.r, y0: sk.cy - sk.r, y1: sk.cy + sk.r };
    return { x0: Math.min(...sk.x), x1: Math.max(...sk.x), y0: Math.min(...sk.y), y1: Math.max(...sk.y) };
  }

  const sideInfo = (p, i) => {
    const { x0, y0, x1, y1 } = p.rc, c = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
    const a = c[i], b = c[(i + 1) % 4], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return { a, d: [(b[0] - a[0]) / L, (b[1] - a[1]) / L], L };
  };

  // Local coordinate frame of the face a sketch sits on.
  function frame(host, prisms) {
    if (!host) return new M4();                // the XY plane
    if (host.base) return host.base === 'xz' ? new M4().makeBasis(new V3(1, 0, 0), new V3(0, 0, 1), new V3(0, -1, 0)) : new M4().makeBasis(new V3(0, 1, 0), new V3(0, 0, 1), new V3(1, 0, 0));
    const p = prisms.get(host.ext);
    if (!p) return null;
    if (host.face === 'top') return p.M.clone().multiply(new M4().makeTranslation(0, 0, p.sign * p.h));
    const { a, d } = sideInfo(p, host.i);
    const f = new M4().makeBasis(new V3(d[0], d[1], 0), new V3(0, 0, 1), new V3(d[1], -d[0], 0)).setPosition(a[0], a[1], 0);
    return p.M.clone().multiply(f);
  }

  function faceRect(host, prisms) {
    if (!host?.ext) return { x0: -60, y0: -40, x1: 60, y1: 40 };
    const p = prisms.get(host.ext);
    if (host.face === 'top') { const { x0, y0, x1, y1 } = p.rc, t = p.tr; return { x0: x0 + t, y0: y0 + t, x1: x1 - t, y1: y1 - t }; }
    return { x0: p.vr[host.i], y0: 0, x1: sideInfo(p, host.i).L - p.vr[(host.i + 1) % 4], y1: p.h - p.tr };
  }

  // Everything a sketch can be measured from without drawing it: the document's origin dropped straight
  // onto the sketch plane, and the outline of the face, with anything already built on that face.
  function refs(host, prisms, part) {
    const R = {}, out = [], M = frame(host, prisms); if (!M) return { R, out };
    const o = new V3(0, 0, 0).applyMatrix4(M.clone().invert());
    R.o = { x: o.x, y: o.y, n: 'Origin' }; R.ox = { y: o.y, n: 'Horizontal axis' }; R.oy = { x: o.x, n: 'Vertical axis' };
    if (!host?.ext) return { R, out };
    const p = prisms.get(host.ext), rc = faceRect(host, prisms), top = host.face === 'top', xs = { 0: rc.x0, m: (rc.x0 + rc.x1) / 2, 1: rc.x1 }, ys = { 0: rc.y0, m: (rc.y0 + rc.y1) / 2, 1: rc.y1 };
    R['f:m,m'] = { x: xs.m, y: ys.m, n: 'Center of face' };
    if (top && p.round) { const q = Math.max(0, p.vr[0] - p.tr); out.push(Array.from({ length: 65 }, (_, i) => [xs.m + q * Math.cos(i * Math.PI / 32), ys.m + q * Math.sin(i * Math.PI / 32)])); }
    else {
      const rad = top ? p.vr.map(v => Math.max(0, v - p.tr)) : [0, 0, 0, 0], ij = [[0, 0], [1, 0], [1, 1], [0, 1]]; // corner order matches ring()
      ij.forEach(([i, j], k) => {
        if (rad[k] < .01) R[`f:${i},${j}`] = { x: xs[i], y: ys[j], n: 'Corner of face' };
        else R['fc:' + k] = { x: xs[i] + (i ? -1 : 1) * rad[k], y: ys[j] + (j ? -1 : 1) * rad[k], n: 'Center of rounded corner' };
      });
      const cut = (i, j) => rad[ij.findIndex(q => q[0] === i && q[1] === j)];
      for (const i of [0, 1]) {
        R['fx:' + i] = { x: xs[i], n: 'Edge of face', seg: [ys[0] + cut(i, 0), ys[1] - cut(i, 1)] }; R[`f:${i},m`] = { x: xs[i], y: ys.m, n: 'Middle of edge', mid: 1 };
        R['fy:' + i] = { y: ys[i], n: 'Edge of face', seg: [xs[0] + cut(0, i), xs[1] - cut(1, i)] }; R[`f:m,${i}`] = { x: xs.m, y: ys[i], n: 'Middle of edge', mid: 1 };
      }
      const q = top ? ring(p.rc, p.vr, p.tr).map(v => [v.x, v.y]) : ij.map(([i, j]) => [xs[i], ys[j]]); out.push([...q, q[0]]);
    }
    for (const h of prisms.values()) if (hostKey(h.host) === hostKey(host) && h.part === part) {
      const k = 'h:' + h.id, hole = h.sign < 0, c = h.rc, q = ring(h.rc, h.vr).map(v => [v.x, v.y]);
      R[k] = { x: (c.x0 + c.x1) / 2, y: (c.y0 + c.y1) / 2, n: `Center of ${h.name}` }; out.push([...q, q[0]]);
      if (!h.round) [[0, 0], [1, 0], [1, 1], [0, 1]].forEach(([i, j], n) => { if (h.vr[n] < .01) R[`${k}:${i},${j}`] = { x: i ? c.x1 : c.x0, y: j ? c.y1 : c.y0, n: `Corner of ${h.name}` }; });
    }
    return { R, out };
  }

  function replay(feats) {
    const prisms = new Map(), by = new Map();
    for (const f of feats) {
      by.set(f.id, f);
      // Sketches are solved here, in order, so each one sees the faces exactly as they were at that step.
      if (f.type === 'sketch' && f.shape && (!f.host?.ext || prisms.has(f.host.ext))) Sk.solve(f, refs(f.host, prisms, f.part).R);
      if (f.type === 'extrude') {
        const sk = by.get(f.sketch);
        if (!sk || !sk.shape) continue;
        const M = frame(sk.host, prisms);
        if (!M) continue;
        const rc = sketchRect(sk), round = sk.shape === 'circle';
        if (rc.x1 - rc.x0 < .2 || rc.y1 - rc.y0 < .2) continue;
        let h = Math.max(.5, +f.depth || .5);
        const sign = f.op === 'Remove' ? -1 : 1;
        if (sign < 0 && sk.host?.ext) {               // the mockup only cuts pockets, never all the way through
          const p = prisms.get(sk.host.ext);
          const thick = sk.host.face === 'top' ? p.h : (sk.host.i % 2 ? p.rc.x1 - p.rc.x0 : p.rc.y1 - p.rc.y0);
          h = Math.min(h, Math.max(.5, thick - 1));
        }
        prisms.set(f.id, { id: f.id, name: f.name, M, rc, vr: Array(4).fill(round ? sk.r : 0), round, h, tr: 0, sign, part: f.part, host: sk.host });
      } else if (f.type === 'fillet') {
        for (const e of f.edges) {
          const p = prisms.get(e.ext);
          if (!p) continue;
          const m = Math.min(p.rc.x1 - p.rc.x0, p.rc.y1 - p.rc.y0) / 2, r = Math.max(0, +f.r || 0);
          for (const q of [p, ...[...prisms.values()].filter(c => c.of === p.id)]) // the original leads, so its copies get it too
            if (e.kind === 'v') q.vr[e.i] = Math.min(r, m); else q.tr = Math.min(r, m * .96, q.h * .96);
        }
      } else if (f.type === 'array') {
        const p = prisms.get(f.of), n = Math.round(+f.count);
        if (!p || !(n > 1) || n > 50 || (f.both && n % 2 === 0)) continue;
        const d = (f.dist || 0) * (f.whole ? 1 / (n - 1) : 1) * (f.back && !f.both ? -1 : 1);
        for (let k = 1; k < n; k++) { // both ways, they go out from the middle by turns
          const at = d * (f.both ? Math.ceil(k / 2) * (k % 2 ? 1 : -1) : k), x = f.axis === 'Y' ? 0 : at, y = f.axis === 'Y' ? at : 0;
          const id = `${p.id}~${k + 1}`, rc = { x0: p.rc.x0 + x, x1: p.rc.x1 + x, y0: p.rc.y0 + y, y1: p.rc.y1 + y };
          prisms.set(id, { ...p, id, of: p.id, rc, vr: [...p.vr], name: `${p.name}, copy ${k + 1}` });
        }
      }
    }
    return prisms;
  }

  const shapeOf = pts => new THREE.Shape(pts.map(p => new THREE.Vector2(p.x, p.y)));
  const hostKey = h => h?.base ? h.base : h ? h.ext + ':' + h.face + (h.face === 'side' ? h.i : '') : '';

  function strips(rows) { // rows of {x,y,z,nx,ny,nz}
    const pos = [], nor = [], idx = [], n = rows[0].length;
    rows.forEach(r => r.forEach(p => { pos.push(p.x, p.y, p.z); nor.push(p.nx, p.ny, p.nz); }));
    for (let r = 0; r < rows.length - 1; r++) for (let k = 0; k < n - 1; k++) {
      const a = r * n + k, b = a + 1, c = a + n, d = c + 1;
      idx.push(a, b, d, a, d, c);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    g.setIndex(idx);
    return g;
  }

  // Exact sizes, so the readout doesn't inherit the faceting of the display mesh.
  const areaAt = (p, d = 0) => { const w = p.rc.x1 - p.rc.x0 - 2 * d, h = p.rc.y1 - p.rc.y0 - 2 * d; return Math.max(0, w * h - (1 - Math.PI / 4) * p.vr.reduce((s, r) => s + Math.max(0, r - d) ** 2, 0)); };
  function volume(prisms, part) {
    let v = 0;
    for (const p of prisms.values()) if (p.part === part) {
      let q = areaAt(p) * (p.h - p.tr); const n = 60;
      for (let k = 0; p.tr && k < n; k++) q += areaAt(p, p.tr * (1 - Math.sqrt(1 - ((k + .5) / n) ** 2))) * p.tr / n;
      v += p.sign * q;
    }
    return v;
  }

  function mesh(prisms) {
    const faces = [], edges = [], lines = [], soft = [], holes = {}, taken = {};
    for (const p of prisms.values()) {
      const k = hostKey(p.host);
      if (p.sign < 0) (holes[k] ??= []).push(ring(p.rc, p.vr));
      if (p.host && (p.sign < 0 || prisms.get(p.host.ext)?.part === p.part)) taken[k] = (taken[k] || 0) + areaAt(p);
    }
    for (const p of prisms.values()) {
      const N = SEG + 1, W = (x, y, z) => new V3(x, y, z).applyMatrix4(p.M);
      const add = (geo, M, o) => { geo.applyMatrix4(M); faces.push({ geo, part: p.part, ext: p.id, ...o }); };
      const flat = (pts, M, o) => {
        const s = shapeOf(pts);
        if (o.ref) for (const h of holes[hostKey(o.ref)] || []) s.holes.push(new THREE.Path(h.map(q => new THREE.Vector2(q.x, q.y)).reverse()));
        add(new THREE.ShapeGeometry(s), M, { kind: 'flat', ...o, area: o.area - (o.ref && taken[hostKey(o.ref)] || 0) });
      };
      const loop = (pts, z, to) => pts.forEach((q, i) => { const r = pts[(i + 1) % pts.length]; to.push(W(q.x, q.y, z), W(r.x, r.y, z)); });
      const base = ring(p.rc, p.vr), at = (r, z, c = 1, s = 0) => r.map(q => ({ x: q.x, y: q.y, z, nx: q.nx * c, ny: q.ny * c, nz: s }));
      const topRef = { ext: p.id, face: 'top' }, closed = r => [...r, r[0]];
      const edge = (key, label, pts, o = {}) => edges.push({ id: p.id + '|' + key, ext: p.id, part: p.part, label, pts, ref: null, ...o });
      // Every boundary can be picked, piece by piece. Only sharp ones carry a ref, which is what a fillet needs.
      const rim = (pts, z, d, key, name, ref = null) => {
        if (p.round) { const r = p.vr[0] - d; if (r > .01) edge(key, `Round ${name.toLowerCase()} of ${p.name}`, closed(pts).map(q => W(q.x, q.y, z)), { ref, r, full: true, len: 2 * Math.PI * r }); return; }
        for (let i = 0; i < 4; i++) {
          const arc = pts.slice(i * N, i * N + N), next = pts[(i + 1) % 4 * N], end = arc[SEG], r = Math.max(0, p.vr[i] - d);
          if (r > .01) edge(key + 'a' + i, `${name} of ${p.name}, corner`, arc.map(q => W(q.x, q.y, z)), { ref, r, len: r * Math.PI / 2 });
          if (Math.hypot(next.x - end.x, next.y - end.y) > .01) edge(key + 's' + i, `${name} of ${p.name}`, [W(end.x, end.y, z), W(next.x, next.y, z)], { ref });
        }
      };
      const girth = 2 * (p.rc.x1 - p.rc.x0 + p.rc.y1 - p.rc.y0) - (8 - 2 * Math.PI) * p.vr.reduce((s, r) => s + r, 0) / 4;

      if (p.sign < 0) {
        add(strips([closed(at(base, -p.h)), closed(at(base, 0))]), p.M, { kind: 'curved', label: 'Pocket wall of ' + p.name, area: girth * p.h, r: p.round ? p.vr[0] : 0 });
        flat(base, frame(topRef, prisms), { ref: topRef, label: 'Floor of ' + p.name, area: areaAt(p) });
        loop(base, 0, lines); loop(base, -p.h, lines);
        rim(base, 0, 0, 'o', 'Opening edge'); rim(base, -p.h, 0, 'f', 'Floor edge');
      } else {
        const zt = p.h - p.tr;
        if (p.round) add(strips([closed(at(base, 0)), closed(at(base, zt))]), p.M, { kind: 'curved', label: 'Round side of ' + p.name, area: girth * zt, r: p.vr[0] });
        else for (let i = 0; i < 4; i++) {
          const { L } = sideInfo(p, i), a = p.vr[i], b = L - p.vr[(i + 1) % 4], ref = { ext: p.id, face: 'side', i };
          if (b - a > .01) flat([{ x: a, y: 0 }, { x: b, y: 0 }, { x: b, y: zt }, { x: a, y: zt }], frame(ref, prisms), { ref, label: 'Side of ' + p.name, area: (b - a) * zt });
          if (p.vr[i] > 0) {
            const arc = base.slice(i * N, i * N + N);
            add(strips([at(arc, 0), at(arc, zt)]), p.M, { kind: 'curved', label: 'Rounded corner of ' + p.name, area: a * Math.PI / 2 * zt, r: a });
            [arc[0], arc[SEG]].forEach((q, j) => { const s = [W(q.x, q.y, 0), W(q.x, q.y, zt)]; soft.push(...s); edge('c' + i + j, 'Smooth edge of ' + p.name, s); });
          }
        }
        if (p.tr > 0) {
          const rows = [], t = p.tr; let area;
          for (let k = 0; k <= SEG; k++) {
            const a = k / SEG * Math.PI / 2, r = ring(p.rc, p.vr, t * (1 - Math.cos(a)));
            rows.push(at(closed(r), zt + t * Math.sin(a), Math.cos(a), Math.sin(a)));
          }
          if (p.vr.every(r => r >= t)) area = (girth - Math.PI / 2 * p.vr.reduce((s, r) => s + r, 0)) * t * Math.PI / 2 + p.vr.reduce((s, r) => s + Math.PI / 2 * t * ((r - t) * Math.PI / 2 + t), 0);
          add(strips(rows), p.M, { kind: 'curved', label: 'Rounded edge of ' + p.name, area, r: t });
          loop(base, zt, soft); rim(base, zt, 0, 'm', 'Smooth edge');
        }
        const cap = ring(p.rc, p.vr, p.tr);
        flat(cap, frame(topRef, prisms), { ref: topRef, label: 'Top of ' + p.name, area: areaAt(p, p.tr) });
        loop(cap, p.h, p.tr > 0 ? soft : lines);
        loop(base, 0, lines);
        rim(base, 0, 0, 'b', 'Bottom edge');
        if (p.tr > 0) rim(cap, p.h, p.tr, 't', 'Smooth edge'); else rim(cap, p.h, 0, 't', 'Top edge', { ext: p.id, kind: 'top' });
        if (!p.host?.ext) flat(base, p.M, { label: 'Bottom of ' + p.name, area: areaAt(p) });
      }
      const [lo, hi] = p.sign > 0 ? [0, p.h - p.tr] : [-p.h, 0];
      for (let i = 0; i < 4; i++) if (!p.vr[i]) {
        const [x, y] = sideInfo(p, i).a, s = [W(x, y, lo), W(x, y, hi)];
        lines.push(...s);
        edge('v' + i, 'Corner edge of ' + p.name, s, { ref: { ext: p.id, kind: 'v', i } });
      }
    }
    const points = new Map();
    for (const e of edges) {
      e.len ??= e.pts[0].distanceTo(e.pts[e.pts.length - 1]);
      if (!e.full) for (const q of [e.pts[0], e.pts[e.pts.length - 1]]) { const id = [q.x, q.y, q.z].map(v => v.toFixed(2)).join(); if (!points.has(id)) points.set(id, { id, p: q, part: e.part, label: 'Point' }); }
    }
    for (const f of faces) if (f.area === undefined) { const q = f.geo.index, o = f.geo.attributes.position, V = i => new V3().fromBufferAttribute(o, q.getX(i)); f.area = 0; for (let i = 0; i < q.count; i += 3) f.area += V(i + 1).sub(V(i)).cross(V(i + 2).sub(V(i))).length() / 2; }
    return { faces, edges, lines, soft, points: [...points.values()] };
  }

  return { refs, ring, sketchRect, frame, faceRect, replay, mesh, hostKey, volume };
})();
