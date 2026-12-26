// Sketch constraints for the mockup. Shapes here are never tilted, so left-right and up-down
// never affect each other and each is a tiny set of linear equations we can solve exactly.
//
// Things you can constrain are named by short keys:
//   your shape:  s:i,j  a corner (i, j are 0 or 1), an edge middle or the center (m)   s:c  circle center
//                sx:i   an upright edge    sy:i  a level edge
//   references:  o origin   ox, oy its axes   f:i,j  fx:i  fy:i  the face outline   fc:i  h:…  see Model.refs
const Sk = (() => {
  const AX = ['x', 'y'], own = k => k[0] === 's', size = f => f.shape === 'circle' ? 1 : 2;
  const now = (f, ax) => f.shape === 'circle' ? [ax === 'x' ? f.cx : f.cy] : [...f[ax]];
  const put = (f, ax, u) => { if (f.shape === 'circle') f[ax === 'x' ? 'cx' : 'cy'] = u[0]; else f[ax] = u; };

  // Where a key sits along one axis: some mix of the shape's unknowns plus a constant.
  // null: it has no position that way (an upright edge has no height). undefined: it no longer exists.
  function coord(f, key, ax, refs) {
    const n = size(f), zero = Array(n).fill(0);
    if (!own(key)) { const r = refs[key]; return !r ? undefined : r[ax] === undefined ? null : { a: zero, c: r[ax] }; }
    if (key === 's:c') return n === 1 ? { a: [1], c: 0 } : undefined;
    if (n === 1) return undefined;
    let i; if (key[1] === ':') i = key.slice(2).split(',')[ax === 'x' ? 0 : 1]; else if (key[1] === ax) i = key.slice(3); else return null;
    return { a: i === 'm' ? [.5, .5] : i === '0' ? [1, 0] : [0, 1], c: 0 };
  }
  const at = (f, key, refs) => { const o = {}; for (const ax of AX) { const q = coord(f, key, ax, refs); if (q === undefined) return null; if (q) { const u = now(f, ax); o[ax] = q.c + q.a.reduce((s, a, i) => s + a * u[i], 0); } } return o; };
  const lost = (f, c, refs) => [c.a, c.b].find(k => coord(f, k, 'x', refs) === undefined);

  // The equations one constraint adds along one axis.
  function rows(f, c, ax, refs) {
    if (c.ax && c.ax !== ax) return [];
    const A = coord(f, c.a, ax, refs), B = coord(f, c.b, ax, refs); if (!A || !B) return [];
    return [{ a: B.a.map((v, i) => v - A.a[i]), b: A.c - B.c + (c.t === 'dist' ? c.s * c.v : 0), from: c }];
  }
  function sizes(f, ax) {
    const k = ax === 'x' ? 'w' : 'h'; if (f.shape !== 'rect' || f.lock[k] !== 'dim' || f.sz?.[k] === undefined) return [];
    return [{ a: [-1, 1], b: (Math.sign(f[ax][1] - f[ax][0]) || 1) * f.sz[k] }];
  }
  const system = (f, ax, refs) => [...sizes(f, ax), ...(f.cons || []).flatMap(c => rows(f, c, ax, refs))];

  // Adds one equation to an independent set. 'new' removes a freedom, 'same' says nothing new, 'clash' can't also be true.
  function add(Q, r) {
    let a = [...r.a], b = r.b; for (const q of Q) { const d = a.reduce((s, v, i) => s + v * q.a[i], 0); a = a.map((v, i) => v - d * q.a[i]); b -= d * q.b; }
    const n = Math.hypot(...a); if (n < 1e-6) return Math.abs(b) < 1e-3 ? 'same' : 'clash'; Q.push({ a: a.map(v => v / n), b: b / n }); return 'new';
  }
  const base = (f, ax, refs) => { const Q = []; for (const r of system(f, ax, refs)) add(Q, r); return Q; };

  // Moves the shape as little as possible so that everything holds. `drag` asks for one position on top, if it is still free.
  function solve(f, refs, drag = {}) {
    if (!f.shape) return; for (const c of f.cons || []) { c.lost = lost(f, c, refs) || ''; c.over = false; }
    for (const ax of AX) {
      const Q = []; for (const r of system(f, ax, refs)) if (add(Q, r) === 'clash' && r.from) r.from.over = true;
      if (drag[ax]) { const a = Array(size(f)).fill(0); a[drag[ax].i] = 1; add(Q, { a, b: drag[ax].v }); }
      let u = now(f, ax); for (const q of Q) { const e = u.reduce((s, v, i) => s + v * q.a[i], 0) - q.b; u = u.map((v, i) => v - e * q.a[i]); } put(f, ax, u);
    }
  }
  // What would this constraint do if it were added now?
  function test(f, refs, c) {
    const got = AX.flatMap(ax => { const Q = base(f, ax, refs); return rows(f, c, ax, refs).map(r => add(Q, r)); });
    return got.includes('clash') ? 'clash' : got.includes('new') ? 'new' : 'same';
  }
  const testSize = (f, refs, k) => add(base(f, k === 'w' ? 'x' : 'y', refs), { a: [-1, 1], b: 0 }) === 'new';
  const held = (f, refs, ax, i) => { const a = Array(size(f)).fill(0); a[i] = 1; return add(base(f, ax, refs), { a, b: 0 }) !== 'new'; };
  function free(f, refs) {
    if (!f.shape) return []; const o = [], pos = { x: 'left-right position', y: 'up-down position' }, len = { x: 'width', y: 'height' };
    if (f.shape === 'circle' && !f.lock.r) o.push('radius');
    for (const ax of AX) {
      const Q = base(f, ax, refs); if (f.shape === 'circle') { if (!Q.length) o.push(pos[ax]); continue; }
      if (Q.length === 2) continue; if (!Q.length) o.push(len[ax], pos[ax]); else o.push(Math.abs(Q[0].a[0] + Q[0].a[1]) < 1e-6 ? pos[ax] : len[ax]);
    }
    return o;
  }
  return { own, at, solve, test, testSize, held, free };
})();
if (typeof module !== 'undefined') module.exports = Sk;
