{
const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const clone = o => JSON.parse(JSON.stringify(o)), V3 = THREE.Vector3;
const uid = () => 'f' + Math.random().toString(36).slice(2, 9);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v)), mm = v => +(+v).toFixed(1), r3 = v => +(+v).toFixed(3);
const calm = matchMedia('(prefers-reduced-motion: reduce)');

/* ---------- icons ---------- */
const box = '<path d="M3 7l7-4 7 4v7l-7 4-7-4zM3 7l7 4 7-4M10 11v7"/>';
const I = {
  copy: '<path d="M7 7h9v9H7z"/><path d="M13 7V4H4v9h3"/>', camera: '<path d="M2.5 6h10v8.5h-10z"/><path class="f" d="M12.5 9l5-2.5V14l-5-2.5z"/>', snapshot: '<path d="M2.5 6.5h3L7 4h6l1.5 2.5h3V16h-15z"/><circle class="f" cx="10" cy="11" r="3"/>', rename: '<path d="M4 16l1-4 8-8 3 3-8 8z"/>',
  select: '<path d="M5 3l10 7-5 1-2 5z"/>',
  sketch: '<path d="M3 13l5-9 9 3-4 9z"/><path class="f" d="M9 11l5-5 2 2-5 5H9z"/>',
  rect: '<path d="M4 5h12v10H4z"/><circle class="f" cx="4" cy="5" r="1.6"/><circle class="f" cx="16" cy="15" r="1.6"/>',
  circle: '<circle cx="10" cy="10" r="7"/><circle class="f" cx="10" cy="10" r="1.5"/>',
  dim: '<path d="M3 5v10M17 5v10M3 10h14M6 7l-3 3 3 3M14 7l3 3-3 3"/>',
  extrude: '<path d="M3 12l7-3 7 3-7 4z"/><path class="f" d="M10 11V2M7 5l3-3 3 3"/>',
  cut: '<path d="M3 7l7-4 7 4v7l-7 4-7-4z"/><path class="f" d="M7 7l3-1.6L13 7l-3 1.7z"/><path d="M10 9v5M8 12l2 2 2-2"/>',
  fillet: '<path d="M4 17V10a6 6 0 016-6h7"/><path class="f" d="M4 10a6 6 0 016-6"/><path d="M4 4h1M4 7V4h3" stroke-dasharray="1 2"/>',
  measure: '<path d="M2 13L13 2l5 5L7 18z"/><path d="M5 10l2 2M8 7l2 2M11 4l2 2"/>',
  revolve: '<path d="M10 2v16"/><path class="f" d="M12 5h4v10h-4z"/><path d="M7 5c-5 2-5 8 0 10"/>',
  sweep: '<path d="M3 16C3 8 9 9 16 4"/><circle class="f" cx="3.5" cy="15" r="2"/>', loft: '<path d="M3 16h14M7 5h6M3 16L7 5M17 16L13 5"/>',
  shell: '<path d="M3 5h14v11H3z"/><path d="M6 5v8h8V5"/>', pattern: '<path d="M3 3h5v5H3zM12 3h5v5h-5zM3 12h5v5H3zM12 12h5v5h-5z"/>',
  mirror: '<path d="M10 2v16M8 5L3 15h5zM12 5l5 10h-5z"/>', chamfer: '<path d="M4 17v-7l6-6h7"/>', line: '<path d="M4 16L16 4"/>', arc: '<path d="M4 15a11 11 0 0112-11"/>', slot: '<path d="M6.5 6h7a4 4 0 010 8h-7a4 4 0 010-8z"/>', polygon: '<path d="M10 3l6.5 3.75v6.5L10 17l-6.5-3.75v-6.5z"/>', spline: '<path d="M3 14c4-14 9 10 14-8"/>',
  coin: '<path d="M3 15L15 3"/><circle class="f" cx="9" cy="9" r="2.6"/>', hv: '<path d="M3 16h9M16 3v9"/><circle class="f" cx="3.5" cy="16" r="1.7"/><circle class="f" cx="16" cy="3.5" r="1.7"/>',
  combine: '<path class="f" d="M3 3h9v5h5v9H8v-5H3z"/><path d="M8 12V8h4" stroke-dasharray="1.5 1.5"/>',
  mate: '<circle class="f" cx="10" cy="10" r="2"/><path d="M10 10V3M10 10l6 4M10 10l-6 4"/>', part: box, insert: box, undo: '<path d="M7 5L3 9l4 4M3 9h9a4 4 0 010 8H9"/>', redo: '<path d="M13 5l4 4-4 4M17 9H8a4 4 0 000 8h3"/>',
  del: '<path d="M4 6h12M8 6V4h4v2M6 6l1 11h6l1-11"/>', file: '<path d="M5 2h7l4 4v12H5zM12 2v4h4"/>', home: '<path d="M1.8 9.8L10 3l8.2 6.8M4.5 8v9h11V8"/><path class="f" d="M8.25 17v-5.5h3.5V17z"/>',
  shaded: '<path class="f" d="M3 7l7-4 7 4v7l-7 4-7-4z"/>', edges: box.replace('<path', '<path class="f"'), wire: box, preview: '<circle cx="10" cy="10" r="7"/><path class="f" d="M10 3a7 7 0 010 14c-4-4-4-10 0-14z"/>',
  xray: '<path d="M3 3h10v10H3z" stroke-dasharray="2 2"/><path d="M7 7h10v10H7z"/>', grid: '<path d="M3 3h14v14H3zM3 8h14M3 12.5h14M8 3v14M12.5 3v14"/>',
  ortho: '<path d="M4 7h9v9H4zM4 7l4-3h9v9l-4 3M13 7l4-3"/>', persp: '<path d="M3 5h10v11H3zM3 5l8-1h6v7l-4 5M13 5l4-1"/>', axes: '<path d="M8 12V3M8 12h9M8 12l-5 5"/><circle class="f" cx="8" cy="12" r="2"/>', section: '<path d="M3 7l7-4 7 4v7l-7 4-7-4z"/><path class="f" d="M3 7l7 4v7l-7-4z"/>',
  light: '<circle class="f" cx="10" cy="10" r="3.4"/><path d="M10 2v2M10 16v2M2 10h2M16 10h2M4.5 4.5l1.3 1.3M14.2 14.2l1.3 1.3M15.5 4.5l-1.3 1.3M5.8 14.2l-1.3 1.3"/>', save: '<path d="M4 4h10l2 2v10H4zM7 4v4h6V4M7 16v-5h6v5"/>',
  snap: '<path d="M4 3v7a6 6 0 0012 0V3h-4v7a2 2 0 01-4 0V3zM4 6h4M12 6h4"/>', center: '<circle cx="10" cy="10" r="6"/><circle class="f" cx="10" cy="10" r="1.5"/>', corner: '<path d="M4 16V4h12"/><circle class="f" cx="4" cy="4" r="2"/>', mid: '<path d="M3 10h14"/><circle class="f" cx="10" cy="10" r="2"/>',
};
const ic = n => `<svg class="i" viewBox="0 0 20 20" aria-hidden="true">${I[n] || I.part}</svg>`;

/* ---------- documents ---------- */
const sk = (id, n, part, host, x, y, extra) => ({ id, type: 'sketch', name: 'Sketch ' + n, part, host, shape: 'rect', x, y, lock: { w: 'dim', h: 'dim' }, cons: [], ...extra });
const Dx = (id, ax, a, b, v, s, o) => ({ id, t: 'dist', ax, a, b, v, s, o }), Kx = (id, a, b, t = 'coin') => ({ id, t, a, b });
const ex = (id, n, part, sketch, depth, op = 'Add') => ({ id, type: 'extrude', name: (op === 'Remove' ? 'Cut ' : 'Extrude ') + n, part, sketch, depth, op });
const seed = () => ({
  name: 'Practice', di: 0, mats: [],
  vars: [{ id: 'v1', name: 'thickness', expr: '16 mm', note: 'Base plates' }, { id: 'v2', name: 'edge', expr: '3 mm', note: 'Rounding on top edges' }, { id: 'v3', name: 'shank', expr: '6 mm', note: 'Hammer shank, square' }, { id: 'v4', name: 'head', expr: '2 * shank', note: 'Hammer head width' }],
  docs: [
    { name: 'Bracket', open: 'p1', parts: [{ id: 'p1', name: 'Bracket' }], feats: [sk('a', 1, 'p1', null, [-60, 60], [-40, 40], { cons: [Kx('k1', 's:m,m', 'o')] }), { ...ex('A', 1, 'p1', 'a', 16), e: { depth: 'thickness' } }] },
    { name: 'Finished example', open: 'p1', parts: [{ id: 'p1', name: 'Bracket', mat: 'cast-iron' }], feats: [
      sk('a', 1, 'p1', null, [-60, 60], [-40, 40], { cons: [Kx('k1', 's:m,m', 'o')] }), { ...ex('A', 1, 'p1', 'a', 16), e: { depth: 'thickness' } },
      sk('b', 2, 'p1', { ext: 'A', face: 'top' }, [-45, 5], [-25, 25], { cons: [Dx('k1', 'x', 'f:0,0', 's:0,0', 15, 1, -8), Dx('k2', 'y', 'f:0,0', 's:0,0', 15, 1, -8)] }), ex('B', 2, 'p1', 'b', 30),
      { id: 'F', type: 'fillet', name: 'Fillet 1', part: 'p1', r: 10, edges: [0, 1, 2, 3].flatMap(i => [{ ext: 'A', kind: 'v', i }, { ext: 'B', kind: 'v', i }]) },
      sk('c', 3, 'p1', { ext: 'B', face: 'top' }, [0, 0], [0, 0], { shape: 'circle', cx: -20, cy: 0, r: 13, lock: { r: 'dim' }, cons: [Kx('k1', 's:c', 'f:m,m')] }), ex('C', 1, 'p1', 'c', 18, 'Remove'),
      { id: 'G', type: 'fillet', name: 'Fillet 2', part: 'p1', r: 3, e: { r: 'edge' }, edges: [{ ext: 'A', kind: 'top' }, { ext: 'B', kind: 'top' }] }] },
    { name: 'Hammer', open: 'p2', parts: [{ id: 'p1', name: 'Shank', mat: 'maple' }, { id: 'p2', name: 'Head', mat: 'felt' }], feats: [
      sk('a', 1, 'p1', null, [-75, 55], [-3, 3], { e: { h: 'shank' }, cons: [Dx('k1', 'x', 's:0,m', 'o', 75, 1, 14), { ...Kx('k2', 's:0,m', 'o', 'align'), ax: 'y' }] }), { ...ex('A', 1, 'p1', 'a', 6), e: { depth: 'shank' } },
      sk('b', 2, 'p2', { ext: 'A', face: 'top' }, [30, 52], [-6, 6], { e: { h: 'head' }, cons: [Dx('k1', 'x', 's:1,m', 'f:1,m', 3, 1, 14), { ...Kx('k2', 's:m,m', 'f:m,m', 'align'), ax: 'y' }] }), ex('B', 2, 'p2', 'b', 40, 'New part'),
      { id: 'F', type: 'fillet', name: 'Fillet 1', part: 'p2', r: 5, edges: [{ ext: 'B', kind: 'top' }] },
      { id: 'M', type: 'mate', name: 'Head to Shank', part: 'mates', kind: 'Fixed', on: 'Head and Shank' }] },
    { name: 'Coat hook', open: 'p1', parts: [{ id: 'p1', name: 'Plate' }, { id: 'p2', name: 'Peg' }, { id: 'p3', name: 'Pin' }], feats: [
      sk('a', 1, 'p1', null, [-60, 60], [-40, 40]), ex('A', 1, 'p1', 'a', 12),
      sk('b', 2, 'p2', null, [0, 0], [0, 0], { shape: 'circle', cx: -20, cy: 0, r: 14, lock: { r: 'dim' } }), ex('B', 2, 'p2', 'b', 45),
      sk('c', 3, 'p3', null, [0, 0], [0, 0], { shape: 'circle', cx: -20, cy: 0, r: 5, lock: { r: 'dim' } }), ex('C', 3, 'p3', 'c', 70),
      { id: 'J', type: 'combine', name: 'Combine 1', part: 'p2', others: ['p3'] }, { id: 'K', type: 'combine', name: 'Combine 2', part: 'p1', others: ['p2'] },
      { id: 'F', type: 'fillet', name: 'Fillet 1', part: 'p1', r: 10, edges: [0, 1, 2, 3].map(i => ({ ext: 'A', kind: 'v', i })) }] }] });
// The material alone decides how a part looks. A part has the id of one, and plain without. One that is built in has all of these numbers, which nobody can change.
const mat = (group, name, color, rough, metal, dens, words, more) => ({ id: name.toLowerCase().replace(/ /g, '-'), group, name, color, rough, metal, opacity: 1, coat: 0, coatRough: .1, sheen: 0, sheenRough: .5, dens, words, ...more });
const LIB = [
  // Painted
  mat('Painted', 'Plain', '#a9bccd', .45, 0, 0, 'paint painted satin smooth default'),
  mat('Painted', 'Matte paint', '#7f9a7a', 1, 0, 0, 'painted flat dull rough'),
  mat('Painted', 'Glossy paint', '#b3261e', .45, 0, 0, 'painted shiny lacquer enamel smooth', { coat: 1, coatRough: .03 }),
  mat('Painted', 'Metallic paint', '#2f5f9e', .42, .75, 0, 'painted shiny car flakes sparkle', { coat: 1, coatRough: .05 }),
  // Metal
  mat('Metal', 'Steel', '#9da1a7', .36, 1, 7.85, 'metal satin stainless iron'),
  mat('Metal', 'Polished steel', '#9a9fa6', .13, 1, 7.85, 'metal shiny smooth stainless mirror'),
  mat('Metal', 'Brushed steel', '#b9bcbf', .45, 1, 7.85, 'metal satin stainless lines'),
  mat('Metal', 'Blackened steel', '#3b3c42', .46, .85, 7.85, 'metal dark black oxide burnished gun'),
  mat('Metal', 'Galvanized steel', '#a3acb2', .62, .9, 7.85, 'metal zinc spangle dull gray'),
  mat('Metal', 'Aluminum', '#d9dbde', .25, 1, 2.7, 'aluminium metal smooth shiny satin'),
  mat('Metal', 'Brushed aluminum', '#dcdee0', .5, 1, 2.7, 'aluminium metal satin lines'),
  mat('Metal', 'Anodized aluminum', '#23727d', .42, 1, 2.7, 'aluminium metal satin dyed colored matte'),
  mat('Metal', 'Brass', '#d6a24a', .2, 1, 8.5, 'metal shiny smooth yellow'),
  mat('Metal', 'Aged brass', '#86703f', .56, 1, 8.5, 'metal antique old patina dull'),
  mat('Metal', 'Copper', '#d98a63', .2, 1, 8.96, 'metal shiny smooth red'),
  mat('Metal', 'Aged copper', '#7a4a33', .56, 1, 8.96, 'metal antique old patina dull brown'),
  mat('Metal', 'Bronze', '#9a6b3a', .32, 1, 8.8, 'metal satin brown'),
  mat('Metal', 'Cast iron', '#4c4f53', .72, .6, 7.2, 'metal rough dark sand'),
  mat('Metal', 'Nickel', '#c8bda8', .13, 1, 8.9, 'metal shiny smooth warm plated'),
  mat('Metal', 'Chrome', '#f0f3f6', .02, 1, 0, 'metal shiny smooth mirror'),
  mat('Metal', 'Gold', '#ffcb45', .12, 1, 19.3, 'metal shiny smooth yellow'),
  // Wood
  mat('Wood', 'Spruce', '#ecd6a4', .85, 0, .45, 'wood wooden bare matte rough light pale yellow pine fir softwood piano soundboard'),
  mat('Wood', 'Varnished spruce', '#dfae5c', .5, 0, .45, 'wood wooden varnish lacquer shiny glossy smooth light yellow pine fir softwood piano soundboard', { coat: 1, coatRough: .04 }),
  mat('Wood', 'Maple', '#e6c79c', .85, 0, .7, 'wood wooden bare matte rough light pale beech birch'),
  mat('Wood', 'Oiled maple', '#d2a058', .5, 0, .7, 'wood wooden satin oil light pale beech birch'),
  mat('Wood', 'Varnished maple', '#cc8a3e', .5, 0, .7, 'wood wooden varnish lacquer shiny glossy smooth light pale beech birch', { coat: 1, coatRough: .04 }),
  mat('Wood', 'Oak', '#c0925a', .85, 0, .7, 'wood wooden bare matte rough medium brown ash'),
  mat('Wood', 'Oiled oak', '#aa7437', .5, 0, .7, 'wood wooden satin oil medium brown ash'),
  mat('Wood', 'Varnished oak', '#9f6427', .5, 0, .7, 'wood wooden varnish lacquer shiny glossy smooth medium brown ash', { coat: 1, coatRough: .04 }),
  mat('Wood', 'Walnut', '#6d4a32', .85, 0, .6, 'wood wooden bare matte rough dark brown'),
  mat('Wood', 'Oiled walnut', '#543420', .5, 0, .6, 'wood wooden satin oil dark brown'),
  mat('Wood', 'Varnished walnut', '#472716', .5, 0, .6, 'wood wooden varnish lacquer shiny glossy smooth dark brown', { coat: 1, coatRough: .04 }),
  // Plastic
  mat('Plastic', 'Matte plastic', '#5b6068', .72, 0, 1.24, 'rough dull nylon print'),
  mat('Plastic', 'Plastic', '#17181a', .38, 0, 1.24, 'satin smooth abs'),
  mat('Plastic', 'Glossy plastic', '#e9b51f', .12, 0, 1.24, 'shiny smooth abs'),
  mat('Plastic', 'Carbon fiber', '#26272b', .45, .5, 1.6, 'fibre weave woven black shiny composite', { coat: 1, coatRough: .03 }),
  // Acrylic and glass
  mat('Acrylic and glass', 'Acrylic', '#dfeef2', .05, 0, 1.18, 'clear transparent see-through plastic shiny plexiglass', { opacity: .25 }),
  mat('Acrylic and glass', 'Frosted acrylic', '#eef3f5', .75, 0, 1.18, 'matte satin translucent see-through plastic plexiglass milky', { opacity: .6 }),
  mat('Acrylic and glass', 'Tinted acrylic', '#d9661f', .05, 0, 1.18, 'clear transparent see-through plastic shiny colored plexiglass orange', { opacity: .5 }),
  mat('Acrylic and glass', 'Solid acrylic', '#1d4f8c', .05, 0, 1.18, 'shiny glossy opaque plastic plexiglass', { coat: 1, coatRough: 0 }),
  mat('Acrylic and glass', 'Glass', '#8fb8a6', 0, 0, 2.5, 'clear transparent see-through shiny window', { opacity: .35 }),
  // Cloth and leather
  mat('Cloth and leather', 'Felt', '#e6e1d3', 1, 0, .35, 'cloth fabric soft wool matte', { sheen: .3, sheenRough: .8 }),
  mat('Cloth and leather', 'Wool', '#6f7f93', 1, 0, 0, 'cloth fabric soft woven matte cotton canvas', { sheen: .4, sheenRough: .6 }),
  mat('Cloth and leather', 'Velvet', '#5e1230', 1, 0, 0, 'cloth fabric soft plush', { sheen: 1, sheenRough: .35 }),
  mat('Cloth and leather', 'Leather', '#74432a', .62, 0, 0, 'hide skin brown'),
  // Rubber, stone and ceramic
  mat('Rubber, stone and ceramic', 'Rubber', '#26282a', .95, 0, 0, 'matte black soft tire'),
  mat('Rubber, stone and ceramic', 'Concrete', '#a3a19b', .95, 0, 0, 'stone cement gray rough matte'),
  mat('Rubber, stone and ceramic', 'Marble', '#ecebe7', .3, 0, 0, 'stone polished shiny white smooth', { coat: 1, coatRough: .08 }),
  mat('Rubber, stone and ceramic', 'Ceramic', '#f3f1ea', .35, 0, 0, 'porcelain glazed shiny glossy white smooth', { coat: 1, coatRough: .02 }),
  mat('Rubber, stone and ceramic', 'Terracotta', '#b9653f', .95, 0, 0, 'clay ceramic pottery rough matte brick'),
];

const LAY = { left: { size: 176, tabs: ['actions'], on: 'actions' }, right: { size: 250, tabs: ['model'], on: 'model' }, bottom: { size: 190, tabs: ['steps', 'vars', 'material', 'cams'], on: 'steps' } };
const PINS = [['Sketch', ['sketch', 'rect', 'circle', 'dim']], ['Constraints', ['coin', 'hv', 'mid']], ['Solid', ['extrude', 'cut', 'fillet']]];
// Of what an earlier version kept, only the sizes, what is folded and the tab in front count. Each panel has its place.
const tidy = L => { const R = clone(LAY); for (const a of ['left', 'right', 'bottom']) { const k = L?.[a] || {}; if (k.size > 0) R[a].size = k.size; R[a].closed = !!k.closed; if (R[a].tabs.includes(k.on)) R[a].on = k.on; } return R; };
let S = { v: 3, file: seed(), dirty: false, L: clone(LAY), recent: [], pins: clone(PINS), shut: {}, shade: 'edges', edgeOp: 1, xray: false, grid: true, eyes: {}, foldO: true, foldP: false, foldS: false, foldC: false, only: '', mark: null, sketches: true,
  snapOn: true, ortho: false, light: { k: 'Studio', rot: 0, bright: 1 }, steps: {} };
let edit = null, sel = [], want = null, tool = 'select', H = { u: [], r: [] }, msg = '', hover = null, cam, dirty = true, geo, prisms;
const file = () => S.file, doc = () => file().docs[file().di], feat = id => doc().feats.find(f => f.id === id?.split('~')[0]); // a copy in an array is B~2
const editing = t => edit && (!t || feat(edit.id)?.type === t) ? feat(edit.id) : null;
const step = k => { if (!S.steps[k]) { S.steps[k] = 1; drawLab(); } };

/* ---------- variables ---------- */
const DIMS = { sketch: ['w', 'h', 'r'], extrude: ['depth'], fillet: ['r'], array: ['dist'] }, WORD = { w: 'width', h: 'height', r: 'radius', depth: 'distance', dist: 'distance' };
const dimKeys = f => f.type !== 'sketch' ? DIMS[f.type] || [] : [...DIMS.sketch.filter(k => f.lock[k] === 'dim'), ...(f.cons || []).filter(c => c.t === 'dist').map(c => c.id)];
const con = (f, k) => f.cons?.find(c => c.id === k), wordOf = (f, k) => WORD[k] || (con(f, k)?.ax === 'x' ? 'left-right distance' : 'up-down distance');
const eachDim = fn => file().docs.forEach(d => d.feats.forEach(f => dimKeys(f).forEach(k => fn(f, k, d))));
const named = () => { const m = new Map(file().vars.map(v => [v.name, v.expr])); eachDim((f, k) => { if (f.nm?.[k]) m.set(f.nm[k], f.e[k]); }); return m; };
let env = null;
const ENV = () => { if (!env) { const m = named(); env = { get: n => m.get(n), names: () => [...m.keys()] }; } return env; };
function setSize(f, k, v) { // sketch sizes are only noted here; the solver applies them along with everything else
  const c = f.type === 'sketch' && con(f, k); if (c) c.v = v; else if (f.type === 'sketch' && k !== 'r') (f.sz ??= {})[k] = v; else f[k] = v;
}
// Work out every formula in the file. A broken one keeps its last good value and is flagged, so the model never vanishes.
function recalc() {
  env = null; const sizeOf = (f, k) => con(f, k) ? con(f, k).v : f.type === 'sketch' && k !== 'r' ? Math.abs((k === 'w' ? f.x : f.y)[1] - (k === 'w' ? f.x : f.y)[0]) : f[k];
  eachDim((f, k) => { (f.e ??= {})[k] ??= String(r3(sizeOf(f, k))); });
  const m = named(); let n = 1;
  eachDim((f, k) => { if (f.type === 'sketch' && !(f.nm ??= {})[k]) { while (m.has('d' + n)) n++; m.set(f.nm[k] = 'd' + n, f.e[k]); } });
  env = null; const E = ENV();
  eachDim((f, k) => { f.bad &&= { ...f.bad, [k]: '' }; try { setSize(f, k, Expr.length(f.e[k], E, f.nm?.[k] ? [f.nm[k]] : [])); } catch (x) { (f.bad ??= {})[k] = x.message; } });
}
const goneMsg = k => k.startsWith('h:') ? 'The hole or shape this was tied to no longer exists.' : k.startsWith('fc:') ? 'The rounded corner this was tied to no longer exists.' : /^f:[01],[01]/.test(k) ? 'The corner this was tied to no longer exists.' : 'What this was tied to no longer exists.';
const trouble = f => (f.type === 'array' && f.both && f.count % 2 === 0 && ODD) || (f.bad && Object.values(f.bad).find(Boolean)) || (f.cons || []).map(c => c.lost ? goneMsg(c.lost) : c.over ? 'Two dimensions disagree with each other.' : '').find(Boolean);
function usesOf(n) { const o = []; for (const v of file().vars) if (Expr.uses(v.expr, n)) o.push({ v }); eachDim((f, k, d) => { if (Expr.uses(f.e[k], n)) o.push({ f, k, d }); }); return o; }
const snapFile = () => clone(file());
function touch(b) { S.dirty = true; if (!edit) { H.u.push(b); H.r = []; } drawTop(); }
function renameVar(a, b) { for (const v of file().vars) v.expr = Expr.rename(v.expr, a, b); eachDim((f, k) => { f.e[k] = Expr.rename(f.e[k], a, b); }); }
const nameTaken = n => { const b = Expr.badName(n); return b || (named().has(n) ? `There's already a variable called ${n}.` : ''); };
// Understands "wall * 2" and also "wall = 3", which makes a new variable on the spot.
function readField(src, self) {
  const m = src.match(/^\s*([A-Za-z_]\w*)\s*=\s*(.+)$/), E = ENV();
  if (!m) return { v: Expr.length(src, E, self ? [self] : []), src: src.trim() };
  const t = nameTaken(m[1]); if (t) throw new Error(t); const q = Expr.calc(m[2], E, self ? [self] : []), v = Expr.length(m[2], E, self ? [self] : []);
  return { v, make: m[1], src: !q.L && !q.A && /^\s*[\d.]+\s*$/.test(m[2]) ? m[2].trim() + ' mm' : m[2].trim() };
}
function useField(r) { if (!r.make) return r.src; file().vars.push({ id: uid(), name: r.make, expr: r.src, note: '' }); env = null; step('vars'); return r.make; }

/* ---------- actions ---------- */
const stub = (id, name, menu, icon = id) => ({ id, name, menu, icon, stub: 1 });
const way = (shape, id, name, icon) => ({ ...stub(id, name, 'Create', icon), shape });
const A = [
  { id: 'newdoc', name: 'New document', where: 'Documents', icon: 'file', run: newDoc }, '-', stub('open', 'Open file…', 'File', 'file'), stub('copypath', 'Copy file path', 'File', 'copy'), { id: 'save', name: 'Save', menu: 'File', key: 'Ctrl S', run: () => { S.dirty = false; drawTop(); say("Marked as saved. This mockup doesn't really store files."); } }, { ...stub('saveas', 'Save as…', 'File', 'save'), key: 'Ctrl Shift S' }, '-',
  stub('import', 'Import from another file…', 'File', 'insert'), '-', stub('step', 'Export STEP…', 'File', 'file'), stub('gltf', 'Export glTF…', 'File', 'file'), stub('stl', 'Export STL or 3MF…', 'File', 'file'),
  { id: 'undo', name: 'Undo', menu: 'Edit', key: 'Ctrl Z', run: () => undo('u', 'r') }, { id: 'redo', name: 'Redo', menu: 'Edit', key: 'Ctrl Y', run: () => undo('r', 'u') },
  { id: 'del', name: 'Delete', menu: 'Edit', key: 'Del', run: del },
  { id: 'sketch', name: 'New sketch', menu: 'Create', key: 'S', run: () => newSketch(), desc: 'Starts a 2D drawing on a plane or a flat face.', how: 'Pick the XY, XZ or YZ plane, or click a flat face.' },
  { id: 'rect', name: 'Rectangle', menu: 'Create', key: 'R', run: () => draw('rect'), desc: 'Draws a rectangle from two opposite corners.', how: 'Click one corner, then the other.' },
  { id: 'circle', name: 'Circle', menu: 'Create', key: 'C', run: () => draw('circle'), desc: 'Draws a circle from its center.', how: 'Click the center, then move out to set the radius.' },
  // Each way to draw a shape is a tool of its own. In the app these are in the More menu of the tools panel, under the same labels, and Create has a submenu for each shape.
  way('Line', 'line', 'Line'), way('Line', 'midline', 'Midpoint line', 'line'), way('Line', 'spline', 'Spline'),
  way('Rectangle', 'centerrect', 'Center rectangle', 'rect'), way('Rectangle', 'rect3', '3-point rectangle', 'rect'),
  way('Circle', 'circle2', '2-point circle', 'circle'), way('Circle', 'circle3', '3-point circle', 'circle'), way('Circle', 'touch2', '2-tangent circle', 'circle'), way('Circle', 'touch3', '3-tangent circle', 'circle'),
  way('Arc', 'arc', 'Arc'), way('Arc', 'centerarc', 'Center arc', 'arc'), way('Arc', 'tangentarc', 'Tangent arc', 'arc'),
  way('Slot', 'slot', 'Slot'), way('Slot', 'centerslot', 'Center slot', 'slot'), way('Slot', 'endslot', 'End-to-end slot', 'slot'), way('Slot', 'arcslot', 'Arc slot', 'slot'),
  way('Polygon', 'polygon', 'Polygon'), way('Polygon', 'midpolygon', 'Mid-side polygon', 'polygon'), way('Polygon', 'edgepolygon', 'Edge polygon', 'polygon'), '-',
  { id: 'extrude', name: 'Extrude', menu: 'Create', key: 'E', run: () => extrude('Add'), desc: 'Pushes a sketch out into a solid.', how: 'Pick a sketch, then drag the arrow or type a distance.' },
  stub('revolve', 'Revolve', 'Create'), stub('sweep', 'Sweep', 'Create'), stub('loft', 'Loft', 'Create'),
  { id: 'cut', name: 'Cut', menu: 'Modify', key: 'X', run: () => extrude('Remove'), desc: 'Pushes a sketch into a solid to remove material.', how: 'Pick a sketch, then drag the arrow inward or type a depth.' },
  { id: 'fillet', name: 'Fillet', menu: 'Modify', key: 'F', run: fillet, desc: 'Rounds sharp edges.', how: 'Click one or more edges, then set the radius.' },
  stub('chamfer', 'Chamfer', 'Modify'), stub('shell', 'Shell', 'Modify'), '-', { id: 'array', name: 'Array', menu: 'Modify', icon: 'pattern', run: array, desc: 'Repeats something in a row. Copies go one way, or both ways from the original.', how: 'Pick an extrude that stands on a face, or a pocket.' }, stub('mirror', 'Mirror', 'Modify'),
  { id: 'dim', name: 'Dimension', menu: 'Modify', key: 'D', run: dimension, desc: 'Sets a size, or a distance from the origin or the face.', how: 'Click a line for its length, or click two things for the distance between them.' },
  { id: 'coin', name: 'Coincident', menu: 'Modify', run: () => usePick('coin'), desc: 'Keeps a point on another point or on a line.', how: 'Click a point in your sketch, then the origin, a corner of the face, or an edge.' },
  { id: 'hv', name: 'Horizontal / Vertical', menu: 'Modify', run: () => usePick('hv'), desc: 'Keeps two points level, or one straight above the other.', how: 'Click two points. It uses whichever is closer to true.' },
  { id: 'mid', name: 'Midpoint', menu: 'Modify', run: () => usePick('mid'), desc: 'Keeps a point on the middle of a line.', how: 'Click a point, then a line.' },
  { id: 'newvar', name: 'New variable', menu: 'Modify', icon: 'dim', run: newVar, desc: 'Gives a number a name you can use anywhere in the file.', how: 'You can also type "wall = 3" in any size field.' },
  stub('mate', 'Mate connector', 'Assemble'), stub('insert', 'Insert part…', 'Assemble'),
  { id: 'vfront', name: 'Front', menu: 'View', key: '1', icon: 'part', run: () => face(0, -1, 0) }, { id: 'vright', name: 'Right', menu: 'View', key: '3', icon: 'part', run: () => face(1, 0, 0) }, { id: 'vtop', name: 'Top', menu: 'View', key: '7', icon: 'part', run: () => face(0, 0, 1) },
  { id: 'vback', name: 'Back', menu: 'View', key: 'Ctrl 1', icon: 'part', run: () => face(0, 1, 0) }, { id: 'vleft', name: 'Left', menu: 'View', key: 'Ctrl 3', icon: 'part', run: () => face(-1, 0, 0) }, { id: 'vbottom', name: 'Bottom', menu: 'View', key: 'Ctrl 7', icon: 'part', run: () => face(0, 0, -1) },
  { id: 'vflip', name: 'Opposite side', menu: 'View', key: '9', icon: 'mirror', run: () => { const g = goal(), top = Math.abs(g.pitch) > 1.5; turn(top ? g.yaw : g.yaw + Math.PI, -g.pitch, straight(g)); } }, '-',
  { id: 'vortho', name: 'Orthographic or perspective', menu: 'View', key: '5', icon: 'ortho', run: flipOrtho }, { id: 'vsel', name: 'Zoom to selection', menu: 'View', key: '.', icon: 'corner', run: () => zoomTo(true) }, { id: 'vall', name: 'Zoom to everything', menu: 'View', key: 'Home', icon: 'part', run: () => zoomTo(false) },
  { id: 'vsketch', name: 'Back to sketch', menu: 'View', key: 'N', icon: 'sketch', run: () => backToSketch() }, { id: 'home', name: 'Reset view', menu: 'View', key: 'H', run: goHome }, '-',
  { id: 'vx', name: 'X-ray', menu: 'View', key: 'Alt Z', icon: 'xray', run: () => toggle('xray') }, { id: 'vg', name: 'Grid', menu: 'View', icon: 'grid', run: () => toggle('grid') }, { id: 'va', name: 'Axes', menu: 'View', icon: 'axes', run: flipAxes }, { id: 'vs', name: 'Sketches', menu: 'View', icon: 'sketch', run: () => toggle('sketches') }, '-',
  { id: 'vpanels', name: 'Reset panels', menu: 'View', icon: 'part', run: () => resetPanels() }];
const IS_PICK = new Set(['dim', 'coin', 'hv', 'mid', 'repick']);
const act = id => A.find(a => a.id === id);
const kinds = () => new Set(sel.map(s => s.t === 'feat' ? (feat(s.id)?.type === 'sketch' ? 'sk' : 'step') : s.t === 'face' ? (s.ref ? 'flat' : 'curved') : s.t));
const spare = () => { const used = new Set(doc().feats.map(f => f.sketch)); return doc().feats.filter(f => f.type === 'sketch' && !used.has(f.id)).pop(); };
const inSketch = id => !!editing('sketch') && (id === 'rect' || id === 'circle' || id === 'del' || IS_PICK.has(id));
// The one place that knows when an action applies. Empty string: go ahead. Otherwise: what to do first.
function why(id) {
  if (id === 'vsketch') return editing('sketch') ? '' : 'Open a sketch first';
  const a = act(id); if (!a || a.stub || a.menu === 'View' || id === 'save' || id === 'newvar') return '';
  const f = editing();
  if (id === 'del' && f?.type === 'sketch') return conSel ? '' : 'Click a constraint or dimension first';
  if (id === 'undo') return f?.type === 'sketch' ? (edit.u.length ? '' : 'Nothing to undo in this sketch') : H.u.length || f ? '' : 'Nothing to undo';
  if (inSketch(id)) return id === 'rect' || id === 'circle' || (f.shape && !drawing) ? '' : 'Draw a shape first';
  return elsewhere(id, f);
}
// Starting it closes what is open, and an extrude takes the sketch that was.
function elsewhere(id, f) {
  const k = f?.type === 'sketch' && f.shape ? new Set(['sk']) : kinds();
  if (id === 'redo') return !f && H.r.length ? '' : 'Nothing to redo';
  if (id === 'del') return k.has('sk') || k.has('step') ? '' : 'Select a step in the list first';
  if (IS_PICK.has(id)) return 'Open a sketch first';
  if (id === 'sketch' || id === 'rect' || id === 'circle') return '';
  if (id === 'extrude' || id === 'cut') {
    const s = k.has('sk') ? f || feat(sel.find(s => s.t === 'feat').id) : k.size ? null : spare();
    if (!s) return k.size && doc().feats.some(f => f.type === 'sketch') ? 'Select a sketch in the list first' : 'Draw a sketch first';
    return id === 'cut' && !s.host?.ext ? 'Pick a sketch drawn on a part first' : '';
  }
  if (id === 'fillet') return (f && geo.edges.some(e => e.ref)) || sel.some(s => s.t === 'edge' && s.ref) || (!k.size && geo.edges.some(e => e.ref)) ? '' : k.has('edge') ? (sel.every(s => s.t !== 'edge' || s.label.startsWith('Smooth')) ? 'This edge is already smooth' : "This mockup can't round that edge") : k.size ? 'Select an edge first' : 'No sharp edges left to round';
  if (id === 'array') return arrayable() ? '' : 'Select an extrude on a face first';
  return '';
}
function run(id) {
  const a = act(id); if (!a) return;
  closePop(); hideCard();
  if (a.stub) return say(`${a.name} is a placeholder in this mockup.`);
  const no = why(id); if (no) return say(no + '.');
  if (!['undo', 'redo', 'save'].includes(id) && a.menu !== 'View') S.recent = [id, ...S.recent.filter(r => r !== id)].slice(0, 5);
  if (a.menu !== 'View') want = null; // turning the view doesn't interrupt choosing a plane
  if (a.menu !== 'View' && !['undo', 'redo', 'save', 'newvar'].includes(id) && !inSketch(id)) giveWay();
  a.run();
}
const say = t => { msg = t; hint(); };
function undo(from, to) { msg = "";
  if (editing('sketch')) { S.file = edit.u.pop(); drawing = drag = null; clearPick(); tool = 'select'; return all(); }
  giveWay(); const h = H; if (!h[from].length) return;
  const was = JSON.stringify(looking()); h[to].push(snapFile()); S.file = h[from].pop(); S.dirty = true; sel = []; all();
  if (looking() && JSON.stringify(looking()) !== was) look(lookId); // the view goes along with the camera that it looks through
}
const mark1 = () => edit.u.push(snapFile());
const nextName = (t, base) => { const n = doc().feats.map(f => f.name.match(new RegExp('^' + base + ' (\\d+)$'))?.[1] | 0); return `${base} ${Math.max(0, ...n) + 1}`; };
function begin(f) { const backup = snapFile(); f.id = uid(); doc().feats.push(f); edit = { id: f.id, backup, u: [] }; sel = []; }
// Nothing waits for an open panel. What was done in it stays.
function giveWay() {
  if (!edit) return;
  if (drawing) { S.file = edit.u.pop(); drawing = null; mark = null; }
  if (!commit(true)) say("The last change wasn't kept.");
}
function open(id) {
  if (edit?.id === id) return; giveWay();
  const f = feat(id); if (!f) return;
  edit = { id, backup: snapFile(), u: [] }; sel = []; want = null; tool = 'select'; msg = '';
  if (f.type === 'sketch') { rebuild(); lookAt(f); }
  all();
}
function commit(anyway) {
  const f = editing(), isKept = !f || settle(); if (!f || (!isKept && !anyway)) return isKept;
  if ((f.type === 'sketch' && !f.shape) || (f.type === 'fillet' && !f.edges.length)) { cancel(); return isKept; }
  if (JSON.stringify(edit.backup) !== JSON.stringify(snapFile())) { H.u.push(edit.backup); H.r = []; S.dirty = true; }
  if (f.type === 'sketch') { sel = [{ t: 'feat', id: f.id, label: f.name }]; step('draw'); }
  if (f.type === 'extrude') step('extrude'); if (f.type === 'fillet') step('fillet');
  leave(); msg = ''; all(); return isKept;
}
function cancel() { if (edit) S.file = edit.backup; leave(); msg = ''; all(); }
function leave() { if (edit?.cam) { autoO = edit.cam.auto; fly(edit.cam); drawView(); } edit = null; tool = 'select'; drawing = drag = null; clearPick(); $('#dimin').hidden = true; }
function dependents(id) { const out = new Set([id]); for (const f of doc().feats) if (out.has(f.sketch) || out.has(f.host?.ext) || out.has(f.of) || (f.type === 'fillet' && f.edges.every(e => out.has(e.ext)))) out.add(f.id); return out; }
function del() {
  if (editing('sketch')) return drop(editing(), conSel);
  const id = sel.find(s => s.t === 'feat').id;
  const d = dependents(id), n = feat(id).name; touch(snapFile());
  doc().feats = doc().feats.filter(f => !d.has(f.id)); prune(); sel = []; all();
  say(`Deleted ${n}${d.size > 1 ? ` and ${d.size - 1} step${d.size > 2 ? 's' : ''} built on it` : ''}. Ctrl Z brings it back.`);
}
function prune() { const d = doc(); d.parts = d.parts.filter((p, i) => !i || d.feats.some(f => f.part === p.id)); d.feats = d.feats.filter(f => f.type !== 'combine' || (f.others = f.others.filter(id => d.parts.some(p => p.id === id))).length); if (!d.parts.some(p => p.id === d.open)) d.open = d.parts[0].id; }
function newDoc() {
  const f = file(); touch(snapFile()); let n = f.docs.length + 1;
  f.docs.push({ name: 'Document ' + n, open: 'p1', parts: [{ id: 'p1', name: 'Part 1' }], feats: [] }); f.di = f.docs.length - 1; sel = []; all(); say('Empty document. Choose New sketch, then pick a plane.');
}
function newSketch(then) {
  const go = ref => {
    begin({ type: 'sketch', name: nextName(0, 'Sketch'), host: ref ? clone(ref) : null, part: ref?.ext ? feat(ref.ext).part : doc().open, shape: null, lock: {}, cons: [] });
    tool = then || 'select'; step('sketch'); msg = ''; rebuild(); lookAt(feat(edit.id)); all();
  };
  const s = sel.find(s => s.t === 'face' && s.ref);
  if (s) return go(s.ref);
  want = { planes: 1, msg: geo.faces.length ? 'Click a plane or a flat face to sketch on. Esc cancels.' : 'Click a plane to sketch on. Esc cancels.', test: s => s.t === 'face' && s.ref, go: s => go(s.ref), plane: k => { step('plane'); go(k === 'xy' ? null : { base: k }); } };
  sel = []; msg = ''; planeHot = null; all();
  const o = px(new V3()); if (o.x < 60 || o.x > W - 60 || o.y < 90 || o.y > Hh - 60) fly({ ...goal(), t: new V3() }); // the planes sit at the origin, so make sure it's in view
}
function draw(t) { if (!editing('sketch')) return newSketch(t); tool = t; drawing = null; all(); }
function usePick(t) { tool = t; clearPick(); msg = ''; all(); }
function dimension() { usePick('dim'); }
const focusField = id => { const i = $(id); if (i) { i.focus(); i.select(); acHide(); } };
function extrude(op) {
  const f = feat(sel.find(s => s.t === 'feat')?.id) || spare();
  begin({ type: 'extrude', name: nextName(0, op === 'Remove' ? 'Cut' : 'Extrude'), sketch: f.id, depth: op === 'Remove' ? 8 : 20, op, part: f.part }); msg = ''; all(); focusField('#xd');
}
const ODD = 'Both ways needs an odd count, such as 3 or 5.';
function arrayable() {
  const s = sel[0], ok = f => f?.type === 'extrude' && f.op !== 'New part' && feat(f.sketch)?.host?.ext && !doc().feats.some(a => a.type === 'array' && a.of === f.id) ? f : null;
  return sel.length ? sel.length === 1 && ok(feat(s.t === 'feat' ? s.id : s.ext)) : doc().feats.filter(ok).pop();
}
function array() {
  const f = arrayable();
  begin({ type: 'array', name: nextName(0, 'Array'), of: f.id, part: f.part, axis: 'X', count: 3, dist: 20, both: false, whole: false, back: false }); msg = ''; all(); focusField('#an');
}
const addEdge = (list, ref) => { if (!list.some(e => e.ext === ref.ext && e.kind === ref.kind && e.i === ref.i)) list.push(ref); };
const wholeTop = refs => refs.some(e => e.kind === 'top') ? 'This mockup rounds a whole top at once, not single edges of it.' : '';
function fillet() {
  const edges = []; sel.filter(s => s.t === 'edge' && s.ref).forEach(s => addEdge(edges, clone(s.ref)));
  begin({ type: 'fillet', name: nextName(0, 'Fillet'), edges, r: 4, part: edges[0] ? feat(edges[0].ext).part : doc().open }); msg = wholeTop(edges); all(); if (edges.length) focusField('#fr');
}
function setOp(f, op) {
  const d = doc(), s = feat(f.sketch), host = s.host && feat(s.host.ext);
  f.op = op;
  if (op === 'New part') { if (f.part === host?.part || !host) { const id = uid(); d.parts.push({ id, name: 'Part ' + (d.parts.length + 1) }); f.part = s.part = d.open = id; } }
  else if (host) { f.part = s.part = d.open = host.part; prune(); }
}

/* ---------- 3D ---------- */
const HOME = { t: new V3(0, 0, 14), yaw: -1.05, pitch: .55, dist: 270 };
cam = { ...HOME, t: HOME.t.clone() };
const gl = $('#gl'), over = $('#over'), g2 = over.getContext('2d');
const R = new THREE.WebGLRenderer({ canvas: gl, antialias: true, alpha: true }), scene = new THREE.Scene(), CP = new THREE.PerspectiveCamera(32, 1, 1, 5000), CO = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 6000);
let C = CP, autoO = false; // autoO: orthographic only because the view is straight on
CP.up.set(0, 0, 1); CO.up.set(0, 0, 1); R.shadowMap.enabled = true; R.shadowMap.type = THREE.PCFSoftShadowMap;
const lights = s => { const g = new THREE.Group(); s.add(g); g.add(new THREE.HemisphereLight(0xffffff, 0x59626b, .62)); const d = new THREE.DirectionalLight(0xffffff, .62); d.position.set(-120, -190, 260); g.add(d); return g; };
const plainLight = lights(scene), pvLight = new THREE.Group(); scene.add(pvLight);
const sun = new THREE.DirectionalLight(0xffffff, 1); sun.castShadow = true; Object.assign(sun.shadow.camera, { left: -170, right: 170, top: 170, bottom: -170, far: 900 }); sun.shadow.mapSize.set(2048, 2048); sun.shadow.bias = -.0005; sun.shadow.normalBias = .7; sun.shadow.radius = 5; pvLight.add(sun);
const ground = new THREE.Mesh(new THREE.PlaneGeometry(1600, 1600), new THREE.ShadowMaterial({ opacity: .34 })); ground.position.z = -.1; ground.receiveShadow = true; pvLight.add(ground);
const grid = new THREE.GridHelper(400, 40, 0x6a737b, 0x4b5258); grid.rotation.x = Math.PI / 2; grid.position.z = -.15; scene.add(grid);
const axes = new THREE.Group(); [['#f0616d', 65, 0, 0], ['#7cc04b', 0, 65, 0], ['#5a9cf8', 0, 0, 65]].forEach(([c, ...to]) => axes.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints([new V3(), new V3(...to)]), new THREE.LineBasicMaterial({ color: c })))); scene.add(axes);
const body = new THREE.Group(); scene.add(body);
const lin = c => new THREE.Color(c).convertSRGBToLinear();
// Lighting presets: a tiny room of glowing panels for reflections, plus one sun for shadows.
const LIGHT = {
  Studio: { bg: [.16, .17, .19], sun: [1.1, '#ffffff', -130, -120, 240], p: [[9, 9, 0, 0, 8, 5, 5, 5], [5, 9, -8, -4, 3, 3.4, 3.4, 3.4], [3, 8, 8, -3, 2, 2.2, 2.2, 2.2], [12, 3, 0, 9, 1, .9, .9, .9]] },
  Workshop: { bg: [.2, .17, .14], sun: [.7, '#ffe2b8', 110, -150, 230], p: [[1.4, 14, -3, 0, 7, 9, 9.4, 10], [1.4, 14, 3, 0, 7, 9, 9.4, 10], [7, 5, -9, 2, 3, 2.2, 2.6, 3.2], [18, 18, 0, 0, -6, .3, .2, .12]] },
  Outdoors: { bg: [.5, .68, 1], sun: [2.3, '#fff0d2', -190, -90, 190], p: [[60, 60, 0, 0, -5, .34, .31, .24], [3, 3, -7, -3.4, 7, 26, 23, 18], [30, 4, 0, 14, 0, .8, .85, .95]] },
};
function envFor(r, k = 'Studio', rot = 0) {
  const s = new THREE.Scene(), L = LIGHT[k], g = new THREE.Group(); s.add(g); s.background = new THREE.Color(...L.bg);
  for (const [w, h, x, y, z, ...c] of L.p) { const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(...c), side: 2 })); m.position.set(x, y, z); m.lookAt(0, 0, 0); g.add(m); }
  g.rotation.z = rot * Math.PI / 180; const p = new THREE.PMREMGenerator(r), t = p.fromScene(s, .03); p.dispose(); g.children.forEach(m => { m.geometry.dispose(); m.material.dispose(); }); return t;
}
const real = (m, o) => new THREE.MeshPhysicalMaterial({ side: 2, color: lin(m.color), roughness: m.rough, metalness: m.metal, clearcoat: m.coat, clearcoatRoughness: m.coatRough, sheen: m.sheen, sheenRoughness: m.sheenRough, sheenColor: lin(m.color).lerp(new THREE.Color('#ffffff'), .5), ...o, ...(m.opacity < 1 ? { transparent: true, opacity: m.opacity, depthWrite: false } : {}) });
// One of your own has a name, a base, which is one of those, and two colors. `shaded` is the one outside Realistic, if that is another one.
const full = m => ({ ...LIB.find(x => x.id === (m.base ?? m.finish)), ...m, group: 'Custom' }), mats = () => [...file().mats.map(full), ...LIB], matOf = id => { const m = doc().parts.find(p => p.id === id)?.mat; return mats().find(x => x.id === m) || LIB[0]; };
let env1, envKey = '';
function relight() {
  const l = S.light, L = LIGHT[l.k], key = l.k + l.rot; if (key !== envKey) { env1?.dispose(); env1 = envFor(R, l.k, l.rot); envKey = key; }
  const [i, c, x, y, z] = L.sun, a = l.rot * Math.PI / 180; sun.intensity = i; sun.color = lin(c); sun.position.set(x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a), z); R.toneMappingExposure = .85 * l.bright;
}
function rebuild() {
  recalc(); const d = doc(), k = edit ? d.feats.findIndex(f => f.id === edit.id) + 1 : markAt();
  prisms = Model.replay(d.feats.slice(0, k));
  const hid = hiddenParts(), vis = new Map([...prisms].filter(([, p]) => !hid.has(p.part)));
  if (geo) for (const f of geo.faces) f.geo.dispose();
  geo = Model.mesh(vis);
  body.traverse(o => { if (o.isLineSegments) o.geometry.dispose(); }); body.clear();
  geo.faces.forEach((f, i) => { f.id = f.ext + '|' + (f.ref ? Model.hostKey(f.ref) : f.label + i); f.mesh = new THREE.Mesh(f.geo); f.mesh.userData = f; f.mesh.castShadow = f.mesh.receiveShadow = true; body.add(f.mesh); });
  const seg = (pts, o) => { const l = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ transparent: true, opacity: o })); l.userData.o = o; body.add(l); };
  seg(geo.lines, 1); seg(geo.soft, .35);
  sel = sel.filter(s => s.t === 'origin' || (s.t === 'feat' ? feat(s.id) : s.t === 'part' ? d.parts.some(p => p.id === s.id) : item(s)));
  paint();
}
const item = s => ({ face: geo.faces, edge: geo.edges, point: geo.points })[s.t]?.find(g => g.id === s.id);
let ring3 = null; // outline around a selected part in the Realistic mode, so the selection color doesn't hide the material
function paint() {
  const d = doc(), featSel = new Set(sel.filter(s => s.t === 'feat').map(s => s.id)), faceSel = new Set(sel.filter(s => s.t === 'face').map(s => s.id)), partSel = new Set(sel.filter(s => s.t === 'part').map(s => s.id)), cur = edit?.id, pv = S.shade === 'preview';
  if (pv) relight();
  if (ring3) { scene.remove(ring3); ring3.geometry.dispose(); ring3.material.dispose(); ring3 = null; }
  if (pv && partSel.size) { const pts = []; for (const e of geo.edges) if (partSel.has(e.part)) for (let i = 1; i < e.pts.length; i++) pts.push(e.pts[i - 1], e.pts[i]); ring3 = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: lin('#ff9142'), toneMapped: false })); scene.add(ring3); }
  scene.environment = pv ? env1.texture : null; plainLight.visible = !pv; pvLight.visible = pv; R.outputEncoding = pv ? THREE.sRGBEncoding : THREE.LinearEncoding; R.toneMapping = pv ? THREE.ACESFilmicToneMapping : THREE.NoToneMapping; grid.material.color.setScalar(pv ? .16 : 1);
  for (const m of body.children) {
    if (m.isLineSegments) { m.visible = S.shade === 'edges' || S.shade === 'wire'; m.material.color.set(S.shade === 'wire' ? '#dfe4e8' : '#15181b'); m.material.opacity = m.userData.o * (S.shade === 'edges' ? S.edgeOp : 1); continue; }
    const f = m.userData, s = faceSel.has(f.id) || featSel.has(f.ext) || (!pv && partSel.has(f.part)), h = hover?.t === 'face' && hover.id === f.id;
    m.material?.dispose?.();
    const o = { side: 2, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1, transparent: S.xray, opacity: S.xray ? .42 : 1, depthWrite: !S.xray };
    m.material = pv ? real(matOf(f.part), o) : new THREE.MeshLambertMaterial({ ...o, color: f.ext === cur ? '#8fbdf2' : matOf(f.part).shaded || matOf(f.part).color });
    if (s) { m.material.color.copy(pv ? lin('#ff9d57') : new THREE.Color('#ff9d57')); if (!pv) m.material.emissive.set('#6b3208'); } else if (h) m.material.color.lerp(new THREE.Color('#ffffff'), .35);
    if (S.shade === 'wire') m.material.visible = s;
  }
  grid.visible = S.grid; axes.children.forEach((a, i) => { const k = ORIGIN[i + 1][0]; a.visible = !want?.planes && (lit(k) || shows(k) && !editing('sketch')); }); const gf = editing('sketch'), gM = gf?.host?.base ? Model.frame(gf.host) : new THREE.Matrix4(); // on an origin plane, the grid turns to match
  grid.quaternion.setFromRotationMatrix(gM).multiply(new THREE.Quaternion().setFromAxisAngle(new V3(1, 0, 0), Math.PI / 2)); grid.position.setFromMatrixColumn(gM, 2).multiplyScalar(-.15); dirty = true;
}
let W = 1, Hh = 1;
function size() {
  const b = $('#view').getBoundingClientRect(); W = Math.max(1, b.width); Hh = Math.max(1, b.height); $('#view').classList.toggle('slim', W < 520);
  const p = Math.min(2, devicePixelRatio || 1);
  R.setPixelRatio(p); R.setSize(W, Hh, false); over.width = W * p; over.height = Hh * p; g2.setTransform(p, 0, 0, p, 0, 0);
  const bar = $('#viewbar').offsetHeight; $('#nav').style.top = (bar || 32) + 16 + 'px';
  drawLook(); dirty = true; placePanel();
}
const VF = asp => asp < 1 ? clamp(32 / asp, 32, 75) : 32, halfH = (k, asp) => k.dist * Math.tan(VF(asp) * Math.PI / 360);
function place(c, k, asp) {
  const cp = Math.cos(k.pitch), o = c.isOrthographicCamera, D = o ? 2500 : k.dist; c.position.set(k.t.x + D * cp * Math.cos(k.yaw), k.t.y + D * cp * Math.sin(k.yaw), k.t.z + D * Math.sin(k.pitch));
  if (o) { const h = halfH(k, asp); c.top = h; c.bottom = -h; c.right = h * asp; c.left = -h * asp; } else { c.aspect = asp; c.fov = VF(asp); } c.lookAt(k.t); c.updateProjectionMatrix(); c.updateMatrixWorld();
}
let anim = null;
function fly(k, done) {
  leaveCam();
  const a = { t: cam.t.clone(), yaw: cam.yaw, pitch: cam.pitch, dist: cam.dist }; let dy = (k.yaw - a.yaw) % (2 * Math.PI); if (dy > Math.PI) dy -= 2 * Math.PI; if (dy < -Math.PI) dy += 2 * Math.PI;
  anim = { a, k: { ...k, t: k.t.clone() }, dy, done, s: performance.now(), d: calm.matches ? 1 : 380 }; dirty = true;
}
function sketchBox(f) { // the face, plus everything drawn on it and its dimension lines
  const b = { ...Model.faceRect(f.host, prisms) }, add = (x, y) => { if (x !== undefined) { b.x0 = Math.min(b.x0, x); b.x1 = Math.max(b.x1, x); } if (y !== undefined) { b.y0 = Math.min(b.y0, y); b.y1 = Math.max(b.y1, y); } };
  if (!f.shape) return b; const r = Model.sketchRect(f), { R } = Model.refs(f.host, prisms, f.part); add(r.x0, r.y0); add(r.x1, r.y1);
  for (const c of f.cons || []) for (const k of [c.a, c.b]) { const p = Sk.at(f, k, R); if (p) add(p.x, p.y); }
  for (const c of f.cons || []) if (c.t === 'dist' && !c.lost) { const v = side(f, c, R) + c.o; c.ax === 'x' ? add(undefined, v) : add(v); }
  for (const [k, q] of [['w', 'y'], ['h', 'x']]) { const t = f.lock[k] === 'dim' && f.at?.[k]; if (t) { const v = (t.i ? Math.max(...f[q]) : Math.min(...f[q])) + t.o; q === 'y' ? add(undefined, v) : add(v); } }
  if (f.lock.r && f.at?.r) { const { a, o } = f.at.r; add(f.cx + (f.r + o) * Math.cos(a), f.cy + (f.r + o) * Math.sin(a)); }
  return b;
}
function sketchView(f) { // straight at the sketch plane, with all of that in view
  const M = Model.frame(f.host, prisms); if (!M) return null;
  const n = new V3().setFromMatrixColumn(M, 2), rc = sketchBox(f), c = new V3((rc.x0 + rc.x1) / 2, (rc.y0 + rc.y1) / 2, 0).applyMatrix4(M), up = Math.abs(n.z) > .9;
  const dist = Math.min(1500, Math.max(110, Math.max(rc.x1 - rc.x0, rc.y1 - rc.y0) * 2.1)); if (W > 700) c.addScaledVector(new V3().setFromMatrixColumn(M, 0), dist * .085); // leave room for the edit panel
  return { t: c, yaw: up ? -Math.PI / 2 : Math.atan2(n.y, n.x), pitch: up ? Math.sign(n.z) * 1.5695 : Math.asin(clamp(n.z, -1, 1)), dist, rc, M };
}
function lookAt(f) { if (!sketchView(f)) return; edit.cam = { ...cam, t: cam.t.clone(), auto: autoO }; backToSketch(f); }
function backToSketch(f = editing('sketch')) { const v = f && sketchView(f); if (v) fly(v, () => { autoO = true; drawView(); }); }
function strayed(f) { // turned away from the sketch plane; zoom and pan don't count
  const v = sketchView(f); return !!v && (Math.abs(cam.pitch - v.pitch) > .01 || Math.cos(cam.yaw - v.yaw) < .9999);
}
const straight = k => Math.abs(k.pitch) > 1.5 || (Math.abs(k.pitch) < .01 && Math.abs(Math.sin(2 * k.yaw)) < .01);
const goal = () => anim ? anim.k : cam; // where the view is heading, so quick key presses add up
function turn(yaw, pitch, flat) { if (!flat) autoO = false; fly({ ...goal(), yaw, pitch: clamp(pitch, -1.5695, 1.5695) }, () => { autoO = !!flat; drawView(); }); drawView(); step('cube'); }
function face(x, y, z) { const f = !x + !y + !z === 2; turn(x || y ? Math.atan2(y, x) : -Math.PI / 2, Math.atan2(z, Math.hypot(x, y)), f); }
function flipOrtho() { leaveCam(); if (S.ortho || autoO) S.ortho = autoO = false; else S.ortho = true; dirty = true; drawView(); }
function goHome() { autoO = false; fly(HOME); drawView(); }
function zoomTo(picked) {
  const pts = [], add = g => { const o = g.attributes.position; for (let i = 0; i < o.count; i++) pts.push(new V3().fromBufferAttribute(o, i)); };
  if (picked) for (const s of sel) { if (s.t === 'feat' || s.t === 'part') geo.faces.filter(f => (s.t === 'part' ? f.part : f.ext) === s.id).forEach(f => add(f.geo)); else if (s.t === 'face') add(item(s).geo); else pts.push(...(s.t === 'edge' ? item(s).pts : [item(s).p])); }
  if (!pts.length) geo.faces.forEach(f => add(f.geo)); if (!pts.length) return goHome();
  const b = new THREE.Box3().setFromPoints(pts), q = b.getBoundingSphere(new THREE.Sphere()), a = Math.min(1, W / Hh); fly({ ...cam, t: q.center, dist: clamp(Math.max(6, q.radius) * 1.15 / Math.sin(VF(W / Hh) * Math.PI / 360) / a, 40, 1500) });
}
/* Saved cameras. Either the view looks through one, or it is free. Whatever moves it leaves the camera. */
let lookId = null, edgeOn = true;
const cams = () => file().docs[file().di].cams ??= [], looking = () => cams().find(c => c.id === lookId);
const viewNow = () => { const { t, yaw, pitch, dist } = goal(); return { t: t.toArray(), yaw, pitch, dist, flat: S.ortho || autoO }; };
function leaveCam() { if (!lookId) return false; lookId = null; drawCams(); return true; }
function look(id) { const c = cams().find(c => c.id === id); if (!c) return; fly({ ...c, t: new V3(...c.t) }); autoO = false; S.ortho = c.flat; lookId = id; drawView(); drawCams(); }
function saveCam() { const shape = looking()?.shape || '4:3', id = uid(); let n = 1; while (cams().some(c => c.name === 'Camera ' + n)) n++; touch(snapFile()); cams().push({ id, name: 'Camera ' + n, shape, ...viewNow() }); look(id); }
function moveCam(c) { touch(snapFile()); Object.assign(c, viewNow()); look(c.id); }
function drawLook() { // its name with the way out, and the edge of its picture
  const c = looking(), b = $('#lookb'), p = $('#pic'); b.hidden = !c; p.hidden = !c || !edgeOn || !!editing('sketch'); if (!c) return;
  b.innerHTML = `${ic('camera')}<span>${esc(c.name)}</span><button aria-label="Leave this camera" title="Leave this camera (Esc). The view stays where it is.">✕</button>`; b.querySelector('button').onclick = leaveCam;
  const [w, h] = c.shape.split(':'), r = w / h; p.style.aspectRatio = r; p.style.height = 100 / 1.1 * Math.min(1, W / Hh / r) + '%';
}
function drawCams() {
  const now = looking(), e = P.cams.el; if (lookId && !now) lookId = null;
  e.innerHTML = `<div><button class="save">+ Save this view</button>${cams().map(c => `<div class="row ${c === now ? 'sel' : ''}" data-cam="${c.id}" tabindex="0">${ic('camera')}<span class="n">${esc(c.name)}</span><button data-cm="${c.id}" aria-label="Options for ${esc(c.name)}">⋯</button></div>`).join('') || '<p>No cameras yet. Save a view to come back to it later.</p>'}</div>` + (now ? `<div class="set"><label>Shape <select data-k="shape">${['16:9', '3:2', '4:3', '1:1', '3:4', '2:3', '9:16'].map(x => `<option ${x === now.shape ? 'selected' : ''}>${x}</option>`).join('')}</select></label><label>Lens <select data-k="flat"><option>Perspective</option><option ${now.flat ? 'selected' : ''}>Orthographic</option></select></label><label><input type="checkbox" ${edgeOn ? 'checked' : ''}> Edge of the picture</label></div>` : '');
  drawLook();
}
const px = v => { const p = v.clone().project(C); return { x: (p.x + 1) / 2 * W, y: (1 - p.y) / 2 * Hh }; };
const ray = new THREE.Raycaster(), setRay = (x, y) => ray.setFromCamera({ x: x / W * 2 - 1, y: 1 - y / Hh * 2 }, C);
function onPlane(x, y, M) {
  setRay(x, y); const n = new V3().setFromMatrixColumn(M, 2), o = new V3().setFromMatrixPosition(M), hit = ray.ray.intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(n, o), new V3());
  return hit && hit.applyMatrix4(M.clone().invert());
}
const segDist = (p, a, b) => { const dx = b.x - a.x, dy = b.y - a.y, t = clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1), 0, 1); return { d: Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy), t }; };
const deep = w => w.clone().sub(ray.ray.origin).dot(ray.ray.direction);
// halfway along an edge on screen isn't halfway along it in space, because the far end looks shorter
function along3(a, b, t) { if (C.isPerspectiveCamera) { const z = v => -v.clone().applyMatrix4(C.matrixWorldInverse).z, za = z(a), zb = z(b); t = t * za / (zb + t * (za - zb)); } return a.clone().lerp(b, t); }
function pick(x, y, only) { // points beat edges, edges beat the faces behind them
  setRay(x, y); const meshes = body.children.filter(m => m.isMesh), hit = ray.intersectObjects(meshes)[0], thru = S.xray || S.shade === 'wire', seen = w => { if (thru) return true; const s = px(w); setRay(s.x, s.y); const h = ray.intersectObjects(meshes)[0]; return !h || deep(w) <= h.distance + .5; }; let best = null, pt = null;
  if (!only) for (const q of geo.points) { const s = px(q.p), d = Math.hypot(s.x - x, s.y - y); if (d < 7 && (!pt || d < pt.d) && seen(q.p)) pt = { d, q }; }
  if (pt) return { t: 'point', id: pt.q.id, label: pt.q.label };
  for (const e of geo.edges) { if (only && !e.ref) continue; for (let i = 1; i < e.pts.length; i++) {
    const s = segDist({ x, y }, px(e.pts[i - 1]), px(e.pts[i])), d = s.d - (e.ref ? .5 : 0); if (s.d > 9 || (best && d >= best.d)) continue;
    if (seen(along3(e.pts[i - 1], e.pts[i], s.t))) best = { d, e };
  } }
  if (best) return { t: 'edge', id: best.e.id, ref: best.e.ref, label: best.e.label };
  if (hit) { const f = hit.object.userData; return { t: 'face', id: f.id, ref: f.ref, label: f.label, ext: f.ext }; }
  return null;
}

/* ---------- origin planes ---------- */
let planeHot = null, listHot = null; // the plane under the mouse in the view, and what of the origin is under it in the list
const ORIGIN = [['origin', 'Origin point', 'center'], ['x', 'X axis', 'line'], ['y', 'Y axis', 'line'], ['z', 'Z axis', 'line'], ['xy', 'XY plane', 'rect'], ['xz', 'XZ plane', 'rect'], ['yz', 'YZ plane', 'rect']];
const atFirst = k => 'xyz'.includes(k) && k.length === 1 || feat(k)?.type === 'sketch' && !doc().feats.some(o => o.sketch === k); // the axes and unused sketches show at first, the planes and the point don't
const shows = (k, first = atFirst(k)) => S.eyes[k] ?? first, lit = k => listHot === k || sel.some(s => s.t === 'origin' && s.id === k);
// A sketch on a face is in the part of that, and any other one in the only part that uses it, if there is one.
const homeOf = f => { if (f.type !== 'sketch' || f.host) return f.part; const by = new Set(doc().feats.filter(o => o.sketch === f.id).map(o => o.part)); return by.size === 1 ? [...by][0] : null; };
// Which combine has used up a part. Such a part isn't in the Outline, and is hidden with the part that stays.
// The marker in the Steps panel is right before the step S.mark, or at the end. What comes after it is left out. An open tool has all steps.
const markAt = () => { const i = edit ? -1 : doc().feats.findIndex(f => f.id === S.mark); return i < 0 ? doc().feats.length : i; }, isLeft = f => f.part !== 'mates' && doc().feats.indexOf(f) >= markAt();
const putMark = id => { if (edit) return say('An open tool or sketch works with all steps. Close it first.'); S.mark = id || null; all(); };
const usedUp = () => new Map(doc().feats.slice(0, markAt()).flatMap(f => f.type === 'combine' && !f.keep ? f.others.map(p => [p, f]) : []));
const hiddenParts = () => { const up = usedUp(), whole = id => up.has(id) ? whole(up.get(id).part) : id; return new Set(doc().parts.filter(p => doc().parts.find(q => q.id === whole(p.id)).hidden).map(p => p.id)); };
const flipEyes = ks => { const on = !ks.some(k => shows(k)); ks.forEach(k => { S.eyes[k] = on; }); }, axesOn = () => ['x', 'y', 'z'].some(k => shows(k));
function flipAxes() { flipEyes(['x', 'y', 'z']); all(); }
const PLANES = [['xy', null], ['xz', { base: 'xz' }], ['yz', { base: 'yz' }]].map(([k, h]) => ({ k, n: k.toUpperCase() + ' plane', M: Model.frame(h) }));
function planeQuads() { // one corner of each plane, on the side facing you, so the three never cover each other
  const g = cam.dist * .012, s = cam.dist * .15, d = new V3().subVectors(C.position, cam.t).normalize(), up = v => v < 0 ? -1 : 1, X = up(d.x), Y = up(d.y), Z = up(d.z), sg = { xy: [X, Y], xz: [X, Z], yz: [Y, Z] };
  return PLANES.map(p => ({ ...p, g, s, sg: sg[p.k], thin: Math.abs(new V3().setFromMatrixColumn(p.M, 2).dot(d)) < .06 })).filter(p => !p.thin);
}
function hitPlane(x, y) {
  let best = null; for (const p of planeQuads()) { const q = onPlane(x, y, p.M); if (!q) continue; const u = q.x * p.sg[0], v = q.y * p.sg[1]; if (u < p.g || v < p.g || u > p.s || v > p.s) continue; const d = deep(q.clone().applyMatrix4(p.M)); if (!best || d < best.d) best = { d, k: p.k }; }
  return best?.k || null;
}
function drawPlanes(only, faint) { // all of them to pick from, or the ones that show by their eye
  const o = px(new V3()), L = cam.dist * .19, qs = planeQuads().filter(p => !only || only.includes(p.k));
  for (const { k, M, g, s, sg } of qs) {
    const pts = [[g, g], [s, g], [s, s], [g, s]].map(([u, v]) => px(new V3(u * sg[0], v * sg[1], 0).applyMatrix4(M))), h = planeHot === k || listHot === k;
    g2.beginPath(); pts.forEach(p => g2.lineTo(p.x, p.y)); g2.closePath(); g2.fillStyle = h ? 'rgba(255,240,222,.8)' : faint ? 'rgba(255,160,92,.22)' : 'rgba(255,160,92,.45)'; g2.fill(); g2.strokeStyle = h ? '#ffffff' : '#ffc18f'; g2.lineWidth = h ? 2.5 : 1.25; g2.stroke();
  }
  if (faint) { if (shows('origin') || lit('origin')) dot(o, 5, lit('origin') ? '#ffd0a8' : '#ffffff'); return; }
  const d = new V3().subVectors(C.position, cam.t); AXC.forEach(([a, c]) => line([o, px(new V3().setComponent('xyz'.indexOf(a), d[a] < 0 ? -L : L))], c, 3)); dot(o, 5, '#ffffff');
  const q = qs.find(p => p.k === planeHot); if (q) { const c = px(new V3((q.g + q.s) / 2 * q.sg[0], (q.g + q.s) / 2 * q.sg[1], 0).applyMatrix4(q.M)); tag(q.n, c.x, c.y); }
}

/* ---------- sketching ---------- */
let drawing = null, drag = null, mark = null, conHits = [], conHot = null, conSel = null; // conHits: every constraint icon and dimension on screen
const rectOf = f => Model.sketchRect(f), frameOf = f => Model.frame(f.host, prisms);
let flip = false; // Ctrl held: does the opposite of the magnet button
function snap(f, p) { // only decides where a point lands; it never ties anything together
  const { R, out } = live(f), Q = screen(f), q = Q(p.x, p.y), on = S.snapOn !== flip, g = on && S.grid ? 5 : .5, rnd = (v, o) => Math.round((v - o) / g) * g + o, near = (x, y) => { const w = Q(x, y); return Math.hypot(w.x - q.x, w.y - q.y); };
  if (on) {
    let best = null; for (const r of Object.values(R)) if (r.x !== undefined && r.y !== undefined) { const d = near(r.x, r.y); if (d < 13 && (!best || d < best.d)) best = { d, x: r.x, y: r.y, n: r.n }; }
    if (best) return best;
    for (const r of Object.values(R)) if (r.x === undefined || r.y === undefined) {
      const up = r.y === undefined, along = up ? p.y : p.x; if (r.seg && (along < r.seg[0] || along > r.seg[1])) continue;
      if (near(r.x ?? p.x, r.y ?? p.y) < 9) return { x: r.x ?? rnd(p.x, R.o.x), y: r.y ?? rnd(p.y, R.o.y), n: 'On ' + (r.seg ? 'edge' : r.n.toLowerCase()) };
    }
    const h = f.host && prisms.get(f.host.ext); if (h?.round && f.host.face === 'top') { const c = R['f:m,m'], R0 = Math.hypot(out[0][0][0] - c.x, out[0][0][1] - c.y), a = Math.atan2(p.y - c.y, p.x - c.x), x = c.x + R0 * Math.cos(a), y = c.y + R0 * Math.sin(a); if (near(x, y) < 9) return { x, y, n: 'On edge' }; }
  }
  return { x: rnd(p.x, R.o.x), y: rnd(p.y, R.o.y) };
}
const screen = f => { const M = frameOf(f); return (u, v) => px(new V3(u, v, 0).applyMatrix4(M)); };
let kept = null; // the references for the sketch being edited, worked out again only when the model changes
const live = f => { if (kept?.p !== prisms || kept.f !== f.id) kept = { p: prisms, f: f.id, ...Model.refs(f.host, prisms, f.part) }; return kept; };
function pull(f, want) { // drag towards a spot, as far as the constraints allow
  const was = f.shape === 'rect' && [[...f.x], [...f.y]]; Sk.solve(f, live(f).R, want);
  if (was && (Math.abs(f.x[1] - f.x[0]) < 1 || Math.abs(f.y[1] - f.y[0]) < 1)) [f.x, f.y] = was;
}
const free = f => Sk.free(f, live(f).R);

function hitSketch(f, x, y) {
  if (!f.shape) return null; const M = frameOf(f), P = (u, v) => px(new V3(u, v, 0).applyMatrix4(M)), m = { x, y };
  if (f.shape === 'circle') {
    const c = P(f.cx, f.cy); if (Math.hypot(c.x - x, c.y - y) < 11) return { k: 'c' };
    const p = onPlane(x, y, M), e = P(f.cx + f.r, f.cy), k = Math.hypot(e.x - c.x, e.y - c.y) / f.r; return p && Math.abs(Math.hypot(p.x - f.cx, p.y - f.cy) - f.r) * k < 9 ? { k: 'r' } : null;
  }
  for (const i of [0, 1]) for (const j of [0, 1]) { const c = P(f.x[i], f.y[j]); if (Math.hypot(c.x - x, c.y - y) < 12) return { k: 'p', i, j }; }
  for (const i of [0, 1]) { if (segDist(m, P(f.x[i], f.y[0]), P(f.x[i], f.y[1])).d < 8) return { k: 'e', ax: 'x', i }; if (segDist(m, P(f.x[0], f.y[i]), P(f.x[1], f.y[i])).d < 8) return { k: 'e', ax: 'y', i }; }
  return null;
}
function place1(f, s) { // first click
  mark1(); f.lock = {}; f.cons = []; f.sz = {}; f.e = {}; f.nm = {}; f.at = {}; f.bad = null; f.shape = tool; drawing = { s };
  if (tool === 'rect') { f.x = [s.x, s.x + .1]; f.y = [s.y, s.y + .1]; } else { f.cx = s.x; f.cy = s.y; f.r = .1; }
}
function place2(f, s, done) {
  if (f.shape === 'rect') { f.x[1] = s.x; f.y[1] = s.y; } else f.r = Math.max(.1, mm(Math.hypot(s.x - f.cx, s.y - f.cy)));
  if (!done) return;
  const big = f.shape === 'rect' ? Math.abs(f.x[1] - f.x[0]) > 1 && Math.abs(f.y[1] - f.y[0]) > 1 : f.r > 1; if (!big) return;
  drawing = null; tool = 'select'; mark = null; all();
}
let picks = [], placing = null, pend = null, hot = null, fixing = null;
const clearPick = () => { picks = []; placing = pend = hot = fixing = conHot = conSel = null; $('#dimin').hidden = true; };
const isDim = (f, k) => f.lock[k] === 'dim' || !!con(f, k);
function askDim(f, k, x, y) { // k: 'w', 'h', 'r', the id of a distance, or 'new' for the one in `pend`
  if (k !== 'new' && k !== 'r' && !isDim(f, k) && !Sk.testSize(f, live(f).R, k)) { msg = 'Other dimensions already set that length. Click something else to measure to it.'; hint(); return false; }
  const i = $('#dimin'), val = k === 'new' ? pend.v : k === 'r' ? f.r : k === 'w' ? Math.abs(f.x[1] - f.x[0]) : k === 'h' ? Math.abs(f.y[1] - f.y[0]) : con(f, k).v;
  i.hidden = false; i.value = isDim(f, k) ? f.e[k] : r3(val); i.style.left = clamp(x, 80, W - 80) + 'px'; i.style.top = clamp(y, 20, Hh - 20) + 'px'; i.dataset.k = k; i.dataset.self = isDim(f, k) ? f.nm?.[k] || '' : ''; i.classList.remove('bad'); i.focus(); i.select();
}
$('#dimin').onkeydown = e => {
  e.stopPropagation(); if (e.key === 'Escape') { clearPick(); msg = ''; hint(); dirty = true; over.focus(); } if (e.key !== 'Enter') return;
  const f = editing('sketch'), i = e.target; let k = i.dataset.k; if (!f) return; let q; try { q = readField(i.value, i.dataset.self); } catch (x) { return say(x.message); }
  mark1(); if (k === 'new') { f.cons.push(pend); k = pend.id; } else if (!con(f, k)) f.lock[k] = 'dim';
  (f.e ??= {})[k] = useField(q); if (con(f, k)) step('tie'); over.focus(); afterPick();
};
function afterPick() { clearPick(); msg = ''; all(); if (tool !== 'select' && !free(editing('sketch')).length) { tool = 'select'; all(); } }
function drop(f, k) { // remove a dimension or constraint
  if (k[0] === ':') return say(BUILT);
  const n = f.nm?.[k], u = n ? usesOf(n) : []; mark1(); if (con(f, k)) f.cons = f.cons.filter(c => c.id !== k); else delete f.lock[k];
  for (const o of [f.e, f.nm, f.bad, f.sz, f.at]) if (o) delete o[k]; clearPick(); msg = ''; all(); if (u.length) say(`${n} was also used by ${where(u)}. Ctrl Z brings it back.`);
}

/* ---------- picking things to constrain ---------- */
const NAMES = { 's:c': 'Center of circle', 's:m,m': 'Center of shape', 's:r': 'Circle' };
const nameOf = (k, R) => Sk.own(k) ? NAMES[k] || (k[1] !== ':' ? 'Line' : k.includes('m') ? 'Middle of line' : 'Corner') : R[k]?.n || 'Missing';
const isPt = p => p && p.x !== undefined && p.y !== undefined;
function hitThing(f, x, y) { // your own shape comes first; once you've picked part of it, references do
  const { R } = live(f), Q = screen(f), m = { x, y }, mids = tool === 'coin' || tool === 'hv' || tool === 'repick', got = [], had = picks[0], ownFirst = tool !== 'repick' && !(had && Sk.own(had));
  const pt = (k, p) => { const s = Q(p.x, p.y), d = Math.hypot(s.x - x, s.y - y); if (d < 12) got.push({ k, d, o: 0 }); };
  const ln = (k, a, b) => { const d = segDist(m, Q(...a), Q(...b)).d; if (d < 8) got.push({ k, d, o: 1 }); };
  if (tool !== 'repick') {
    if (f.shape === 'circle') { pt('s:c', { x: f.cx, y: f.cy }); if (tool === 'dim') { const p = onPlane(x, y, frameOf(f)), c = Q(f.cx, f.cy), e = Q(f.cx + f.r, f.cy), k = Math.hypot(e.x - c.x, e.y - c.y) / f.r, d = p ? Math.abs(Math.hypot(p.x - f.cx, p.y - f.cy) - f.r) * k : 99; if (d < 9) got.push({ k: 's:r', d, o: 1 }); } }
    else {
      for (const i of [0, 1, 'm']) for (const j of [0, 1, 'm']) if (mids || (i === 'm') === (j === 'm')) pt(`s:${i},${j}`, Sk.at(f, `s:${i},${j}`, R));
      if (tool !== 'hv') for (const i of [0, 1]) { ln('sx:' + i, [f.x[i], f.y[0]], [f.x[i], f.y[1]]); ln('sy:' + i, [f.x[0], f.y[i]], [f.x[1], f.y[i]]); }
    }
  }
  for (const k in R) { const r = R[k]; if (isPt(r)) { if (mids || !r.mid) pt(k, r); } else if (tool !== 'hv') { const s = r.seg || span(r, R); ln(k, r.x === undefined ? [s[0], r.y] : [r.x, s[0]], r.x === undefined ? [s[1], r.y] : [r.x, s[1]]); } }
  return got.filter(g => g.k !== had).sort((a, b) => a.o - b.o || (Sk.own(b.k) - Sk.own(a.k)) * (ownFirst ? 1 : -1) || a.d - b.d)[0]?.k || null;
}
const span = (r, R) => { const o = r.x === undefined ? R.o.x : R.o.y, l = autoO ? 900 : 120; return [o - l, o + l]; }; // how much of an axis to show
const PICK = { dim: ['Click a line for its length, or a point to measure from.', 'Now click what to measure to.'], coin: ['Click a point in your sketch.', 'Now click a point or line to keep it on.'], hv: ['Click a point in your sketch.', 'Now click the point to line it up with.'], mid: ['Click a point.', 'Now click the line.'], repick: ['Click what it should be tied to now.', ''] };
function clickThing(f, x, y) {
  const { R } = live(f), again = t => { say(t); dirty = true; };
  if (placing) { const c = placing, p = onPlane(x, y, frameOf(f)); if (p) aimDim(f, p); placing = null; return askNew(f, c, x, y); }
  if (!picks.length && tool !== 'repick') { const h = conOver(f, x, y); if (h) { if (tool === 'dim' && h.dim) return askDim(f, h.k, h.x, h.y); tool = 'select'; clearPick(); all(); return chooseCon(f, h); } }
  const k = hitThing(f, x, y); if (!k) { picks = []; pend = null; return again(PICK[tool][0]); }
  if (tool === 'repick') return retie(f, k);
  if (!picks.length) {
    picks = [k === 's:r' ? 's:c' : k]; msg = ''; hint(); dirty = true;
    if (tool === 'dim' && k === 's:r') return askDim(f, 'r', x, y); if (tool === 'dim' && /^s[xy]:/.test(k)) { if (askDim(f, k[1] === 'x' ? 'h' : 'w', x, y) !== false) { msg = 'Type a length, or click something else to measure to it.'; hint(); } return; }
    return;
  }
  let a = picks[0], b = k === 's:r' ? 's:c' : k; const own = Sk.own(a) + Sk.own(b);
  if (!own) return again('Both of those are fixed. Click something in your sketch.');
  if (own === 2 && tool !== 'dim') return again('Those are both in your sketch. Click the origin or the face outline.');
  const A = Sk.at(f, a, R), B = Sk.at(f, b, R), id = uid();
  if (tool === 'dim') {
    const both = ['x', 'y'].filter(ax => A[ax] !== undefined && B[ax] !== undefined); if (!both.length) return again('Those lines run in different directions. Click a point instead.');
    const axs = both.filter(ax => Math.abs(B[ax] - A[ax]) > .01); if (!axs.length) return again('Those are in the same place. Use Coincident to keep them together.');
    const c = { id, t: 'dist', a, b, ax: axs[0] }, p = onPlane(x, y, frameOf(f)); picks = [a, b];
    if (axs.length === 2) { placing = c; aimDim(f, p); msg = 'Move to choose level or upright, then click to place it.'; hint(); dirty = true; return; }
    c.o = p[c.ax === 'x' ? 'y' : 'x'] - side(f, c, R); return askNew(f, c, x, y);
  }
  let c = { id, t: 'coin', a, b };
  if (tool === 'hv') c = { ...c, t: 'align', ax: Math.abs(B.x - A.x) <= Math.abs(B.y - A.y) ? 'x' : 'y' };
  if (tool === 'mid') {
    if (isPt(A) === isPt(B)) return again('Midpoint needs one point and one line.'); const [q, l] = isPt(A) ? [a, b] : [b, a]; if (l[0] === 'o') return again('An axis has no middle. Click the origin with Coincident instead.');
    c = { id, t: 'mid', a: q, b: l[0] === 's' ? (l[1] === 'x' ? `s:${l[3]},m` : `s:m,${l[3]}`) : (l[1] === 'x' ? `f:${l[3]},m` : `f:m,${l[3]}`) };
  }
  if (tool === 'coin' && !isPt(A) && !isPt(B) && (A.x === undefined) !== (B.x === undefined)) return again('Those lines cross. Click a point and a line instead.');
  const no = Sk.test(f, R, c); if (no !== 'new') { picks = []; return again(no === 'same' ? 'Those are already held together.' : "Other dimensions already hold that somewhere else. Remove one of them first."); }
  mark1(); f.cons.push(c); step('tie'); afterPick();
}
const side = (f, c, R) => { const p = c.ax === 'x' ? 'y' : 'x', [o, i] = Sk.own(c.a) ? [c.b, c.a] : [c.a, c.b]; return Sk.at(f, o, R)?.[p] ?? Sk.at(f, i, R)?.[p] ?? (f.shape === 'rect' ? (f[p][0] + f[p][1]) / 2 : 0); }; // dimension lines stay put beside the reference while your shape moves
function aimDim(f, p) { // while placing: above or below measures left-right, beside measures up-down
  const { R } = live(f), c = placing, A = Sk.at(f, c.a, R), B = Sk.at(f, c.b, R), out = ax => Math.max(Math.min(A[ax], B[ax]) - p[ax], p[ax] - Math.max(A[ax], B[ax]));
  c.ax = out('y') >= out('x') ? 'x' : 'y'; c.o = p[c.ax === 'x' ? 'y' : 'x'] - side(f, c, R);
}
function askNew(f, c, x, y) {
  const { R } = live(f), d = Sk.at(f, c.b, R)[c.ax] - Sk.at(f, c.a, R)[c.ax]; c.s = Math.sign(d) || 1; c.v = r3(Math.abs(d));
  if (Sk.test(f, R, c) !== 'new') { picks = []; return say('Other dimensions already set that distance.'); } pend = c; msg = ''; hint(); dirty = true; askDim(f, 'new', x, y);
}
function retie(f, k) { // point a broken constraint at something that exists
  const { R } = live(f), c = con(f, fixing), w = c.lost ? (c.lost === c.a ? 'a' : 'b') : Sk.own(c.a) ? 'b' : 'a';
  if (c.t === 'mid') { const m = k.match(/^f([xy]):(\d)$/); if (m) k = m[1] === 'x' ? `f:${m[2]},m` : `f:m,${m[2]}`; if (!R[k].mid) return say('Midpoint needs an edge of the face. Click one of those.'); }
  const n = { ...c, [w]: k }, P1 = Sk.at(f, k, R);
  if (c.ax && P1[c.ax] === undefined) return say('That line runs the wrong way for this one. Click a point or another line.');
  if (c.t === 'dist') n.s = Math.sign(Sk.at(f, n.b, R)[c.ax] - Sk.at(f, n.a, R)[c.ax]) || c.s;
  if (c.t === 'dist') { const p = c.ax === 'x' ? 'y' : 'x', mine = Sk.at(f, w === 'a' ? c.b : c.a, R)?.[p] ?? 0; n.o = (Math.sign(side(f, n, R) - mine) || -1) * 10; } // redraw it just outside its new neighbor
  if (Sk.test({ ...f, cons: f.cons.filter(q => q !== c) }, R, n) !== 'new') return say('Other dimensions already hold that direction. Remove one of them first.');
  mark1(); Object.assign(con(f, fixing), n, { lost: '' }); tool = 'select'; afterPick();
}
const BUILT = "This one comes with the rectangle. The mockup can't draw tilted sides yet, so it has to stay.";
function conRows(f) { // every dimension and constraint in words
  const { R } = live(f), rows = DIMS.sketch.filter(k => f.lock[k] === 'dim').map(k => ({ k, n: WORD[k][0].toUpperCase() + WORD[k].slice(1), t: f.e[k] + (isNaN(f.e[k]) ? '' : ' mm') }));
  for (const c of f.cons || []) { const N = k => nameOf(k, R).toLowerCase(), other = Sk.own(c.a) ? c.b : c.a, me = Sk.own(c.a) ? c.a : c.b; rows.push({ k: c.id, bad: c.lost ? goneMsg(c.lost) : c.over ? 'This disagrees with another dimension.' : '', lost: c.lost, n: c.t === 'dist' ? f.e[c.id] + (isNaN(f.e[c.id]) ? '' : ' mm') : { coin: 'Coincident', mid: 'Midpoint', align: c.ax === 'x' ? 'Vertical' : 'Horizontal' }[c.t], t: c.lost ? '' : `${N(me)} to ${N(other)}` }); }
  return rows;
}
const conInfo = (f, k) => k[0] === ':' ? { k, n: k[2] === 'x' ? 'Vertical' : 'Horizontal', t: 'side of rectangle', built: 1 } : conRows(f).find(r => r.k === k);
function conEnds(f, k) { // what to light up for one of them
  if (k[0] === ':') return [k.slice(1)]; if (k === 'r') return ['s:r']; if (k === 'w') return ['sy:' + +(f.y[1] < f.y[0])]; if (k === 'h') return ['sx:' + +(f.x[1] < f.x[0])]; const c = con(f, k); return c ? [c.a, c.b] : [];
}
function hitCon(x, y, lines) { // icons and values first; the thin dimension lines only when nothing else is there
  return conHits.findLast(h => Math.abs(h.x - x) <= h.w && Math.abs(h.y - y) <= h.h) || (lines && conHits.find(h => h.seg && segDist({ x, y }, ...h.seg).d < 6)) || null;
}
const conOver = (f, x, y) => { const h = hitCon(x, y), { R } = live(f), Q = screen(f); return h && Object.values(R).some(q => { if (!isPt(q) || q.mid) return false; const s = Q(q.x, q.y); return Math.hypot(s.x - x, s.y - y) < 7; }) ? null : h; }; // while picking, a point right under the cursor wins
const syncRows = () => { $$('#edit [data-con]').forEach(r => { r.classList.toggle('hot', r.dataset.con === conHot); r.classList.toggle('on', r.dataset.con === conSel); }); selPanel(); };
function heatCon(k) { if (k === conHot) return; conHot = k; syncRows(); dirty = true; }
function chooseCon(f, h) { // select it; what can be done with it is in the panel under the sketch's own
  conSel = h.k; msg = ''; step('icon'); hint(); syncRows(); dirty = true;
}
function selPanel() {
  const p = $('#sel'), f = editing('sketch'), k = conSel, i = f && k && !drawing && tool === 'select' && conInfo(f, k); if (!i) { p.hidden = true; p.innerHTML = ''; return; }
  const c = con(f, k), dim = f.lock[k] === 'dim' || c?.t === 'dist', row = (n, icon, key, what, off) => `<button class="m ${off ? 'stub' : ''}" ${off ? 'disabled' : ''} data-do="${what}">${ic(icon)}<span>${n}</span><kbd>${key}</kbd></button>`;
  const html = `<header>${dim ? 'Dimension' : esc(i.n)}<button class="shut" data-do="none" aria-label="Deselect" title="Deselect (Esc)">✕</button></header><div class="do"><p>${esc(i.bad || (dim ? `${i.n} ${i.t}` : i.t))}</p>${dim ? row('Change the size', 'dim', '', 'size') : ''}${c ? row('Pick again', 'coin', '', 'swap') : ''}${dim || c ? '<hr>' : ''}${row('Delete', 'del', i.built ? '' : 'Del', 'drop', i.built)}</div>`;
  if (p.dataset.html !== html || p.hidden) { p.innerHTML = html; p.dataset.html = html; } p.hidden = false; placeSel();
}
function placeSel() { // under the sketch's panel, or beside it where there is no room
  const p = $('#sel'), q = $('#edit').getBoundingClientRect(); if (p.hidden) return; const under = innerHeight - q.bottom - 14 >= 200, w = p.offsetWidth, left = q.left - w - 8;
  p.style.left = (under ? q.left : left >= 6 ? left : q.right + 8) + 'px'; const top = under ? q.bottom + 8 : Math.max(6, Math.min(q.top, innerHeight - 400)); p.style.top = top + 'px'; p.style.maxHeight = innerHeight - top - 6 + 'px';
}
$('#sel').onclick = e => {
  const what = e.target.closest('[data-do]')?.dataset.do, f = editing(), k = conSel, h = conHits.find(h => h.k === k); if (!what) return;
  if (what === 'none') { conSel = null; msg = ''; hint(); syncRows(); dirty = true; } if (what === 'size') askDim(f, k, h?.x ?? 200, h?.y ?? 200); if (what === 'swap') swap(k); if (what === 'drop') drop(f, k);
  if ($('#dimin').hidden) over.focus({ preventScroll: true });
};
function swap(k) { usePick('repick'); fixing = conSel = k; syncRows(); dirty = true; }
function moveDim(f, k, p) { // drag a dimension's line to where it reads best
  const c = con(f, k), at = f.at ??= {}; if (c) { c.o = p[c.ax === 'x' ? 'y' : 'x'] - side(f, c, live(f).R); return; }
  if (k === 'r') { at.r = { a: Math.atan2(p.y - f.cy, p.x - f.cx), o: Math.max(1, Math.hypot(p.x - f.cx, p.y - f.cy) - f.r) }; return; }
  const q = k === 'w' ? 'y' : 'x', lo = Math.min(...f[q]), hi = Math.max(...f[q]), i = +(p[q] > (lo + hi) / 2); at[k] = { i, o: p[q] - (i ? hi : lo) };
}
function listCons(f) {
  const rows = conRows(f);
  return rows.length ? `<div class="cons" aria-label="Dimensions and constraints">${rows.map(r => `<div class="${r.bad ? 'bad' : ''}" data-con="${r.k}"><span><b>${esc(r.n)}</b> ${esc(r.t)}${r.bad ? `<em>${esc(r.bad)}</em>` : ''}</span>${r.lost ? `<button data-fix="${r.k}">Pick new</button>` : ''}<button data-drop="${r.k}" aria-label="Remove ${esc(r.n)}">✕</button></div>`).join('')}</div>` : '';
}
$('#dimin').onblur = e => { e.target.hidden = true; pend = null; dirty = true; };

/* ---------- extrude handle ---------- */
function handle() {
  const f = editing('extrude'), p = f && prisms.get(f.id); if (!p) return null;
  const c = new V3((p.rc.x0 + p.rc.x1) / 2, (p.rc.y0 + p.rc.y1) / 2, 0).applyMatrix4(p.M), n = new V3().setFromMatrixColumn(p.M, 2).multiplyScalar(p.sign), tip = c.clone().addScaledVector(n, p.h);
  const a = px(tip), k = cam.dist * .085, b = px(tip.clone().addScaledVector(n, k)); return { f, c, n, a, b, k };
}

/* ---------- pointer ---------- */
let down = null, lastX = 0, lastY = 0;
function orbit(dx, dy) { leaveCam(); if (autoO) { autoO = false; drawView(); } cam.yaw -= dx * .008; cam.pitch = clamp(cam.pitch + dy * .008, -1.5695, 1.5695); dirty = true; }
const at = e => { const r = over.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
over.oncontextmenu = e => { // for what is under the mouse, and for all that is selected if that is
  e.preventDefault(); if (edit || drawing || want || drag?.moved) return; const n = pick(...at(e), false); if (!n) return; if (!sel.some(s => s.id === n.id)) { sel = [n]; all(); } if (!matParts().length) return; const ps = matParts(), hid = ps.every(p => p.hidden), here = { getBoundingClientRect: () => new DOMRect(e.clientX, e.clientY, 0, 0) }; popup(e.clientX, e.clientY, [{ n: 'Material', f: () => pickFor(here) }, { n: hid ? 'Show' : 'Hide', f: () => { ps.forEach(p => { p.hidden = !hid; }); all(); } }], { cap: ps.length === 1 ? ps[0].name : count(ps.length) }); };
over.onpointerdown = e => {
  over.focus({ preventScroll: true }); over.setPointerCapture(e.pointerId); flip = e.ctrlKey; const [x, y] = at(e); down = { x, y, px: x, py: y, b: e.button, sh: e.shiftKey };
  if (e.button) return; const f = editing('sketch'), h = handle();
  if (h && Math.min(Math.hypot(h.b.x - x, h.b.y - y), segDist({ x, y }, h.a, h.b).d) < 18) { down.ext = h; down.d0 = h.f.depth; down.t0 = along(h, x, y); return; }
  if (!f) return; const p = onPlane(x, y, frameOf(f));
  if (p && (tool === 'rect' || tool === 'circle')) { if (!drawing) { place1(f, snap(f, p)); down.first = 1; msg = ''; hint(); } down.draw = 1; paint(); }
  else if (tool === 'select' && p) { const t = hitSketch(f, x, y), h = hitCon(x, y, !t); if (h) { down.con = h; return; } if (t) { drag = { t, p, f0: clone(f) }; } }
};
function along(h, x, y) { // closest point on the push direction to the mouse ray
  setRay(x, y); const o = ray.ray.origin, d = ray.ray.direction, w = h.c.clone().sub(o), b = h.n.dot(d), den = 1 - b * b; return den < 1e-4 ? 0 : (b * d.dot(w) - h.n.dot(w)) / den;
}
over.onpointermove = e => {
  flip = e.ctrlKey; const [x, y] = at(e); lastX = e.clientX; lastY = e.clientY; const f = editing('sketch');
  if (down) {
    const dx = x - down.px, dy = y - down.py; down.px = x; down.py = y; if (Math.hypot(x - down.x, y - down.y) > 4) down.moved = 1;
    if (down.ext) { const v = down.d0 + along(down.ext, x, y) - down.t0; const q = feat(down.ext.f.id); q.depth = Math.max(1, S.snapOn !== flip ? Math.round(v) : mm(v)); (q.e ??= {}).depth = String(q.depth); rebuild(); syncPanel(); return; }
    if (down.draw) { const p = onPlane(x, y, frameOf(f)); if (p) { mark = snap(f, p); place2(f, mark); } dirty = true; return; }
    if (down.con) { const p = onPlane(x, y, frameOf(f)); if (!down.moved || !p || !down.con.dim) return; if (!down.saved) { down.saved = 1; mark1(); closePop(); } moveDim(editing('sketch'), down.con.k, p); dirty = true; return; }
    if (drag) {
      const p = onPlane(x, y, frameOf(f)); if (!p || !down.moved) return; if (!drag.saved) { drag.saved = 1; mark1(); } const s = snap(f, p), t = drag.t; mark = s;
      if (t.k === 'p') pull(f, { x: { i: t.i, v: s.x }, y: { i: t.j, v: s.y } }); else if (t.k === 'e') pull(f, { [t.ax]: { i: t.i, v: s[t.ax] } });
      else if (t.k === 'c') pull(f, { x: { i: 0, v: s.x }, y: { i: 0, v: s.y } }); else if (!f.lock.r) f.r = Math.max(1, Math.round(Math.hypot(p.x - f.cx, p.y - f.cy)));
      dirty = true; return;
    }
    if (!down.moved) return; if (anim) { const g = anim.done; anim = null; if (editing('sketch')) g?.(); }
    if (down.b === 2 || down.sh) { leaveCam(); const k = 2 * halfH(cam, W / Hh) / Hh, m = C.matrixWorld.elements; cam.t.addScaledVector(new V3(m[0], m[1], m[2]), -dx * k).addScaledVector(new V3(m[4], m[5], m[6]), dy * k); }
    else orbit(dx, dy);
    dirty = true; return;
  }
  if (f) {
    const p = onPlane(x, y, frameOf(f)); mark = null; hover = null;
    if (p && (tool === 'rect' || tool === 'circle')) { mark = snap(f, p); if (drawing) place2(f, mark); }
    if (IS_PICK.has(tool)) { if (placing && p) aimDim(f, p); const h = !picks.length && !placing && tool !== 'repick' && conOver(f, x, y); heatCon(h ? h.k : null); hot = placing || h ? null : hitThing(f, x, y); skHover = null; if (h) over.style.cursor = 'pointer'; else over.style.cursor = hot || placing ? 'pointer' : 'default'; dirty = true; return; } hot = null;
    const t0 = hitSketch(f, x, y), h = tool === 'select' ? hitCon(x, y, !t0) : null, t = h ? null : t0; heatCon(h ? h.k : null); over.style.cursor = h ? 'pointer' : tool === 'rect' || tool === 'circle' ? 'crosshair' : t ? 'move' : 'default'; skHover = t; dirty = true; return;
  }
  const h = handle(); if (h && segDist({ x, y }, h.a, h.b).d < 18) { over.style.cursor = 'grab'; if (hover) { hover = null; paint(); } return; }
  if (want?.planes) { const k = hitPlane(x, y); if (k !== planeHot) { planeHot = k; dirty = true; } if (k) { over.style.cursor = 'pointer'; if (hover) { hover = null; paint(); } return; } }
  const n = pick(x, y, !!editing('fillet')), changed = n?.id !== hover?.id; hover = n; over.style.cursor = n ? 'pointer' : 'default'; if (changed) paint();
};
let skHover = null;
over.onpointerleave = () => { if (!down) { heatCon(null); if (planeHot) { planeHot = null; dirty = true; } } if (!down && hover) { hover = null; paint(); } };
over.onpointerup = e => {
  const d = down; down = null; if (!d) return; const [x, y] = at(e), f = editing('sketch');
  if (d.ext) return all();
  if (d.draw) { const p = onPlane(x, y, frameOf(f)); if (p && drawing && (!d.first || d.moved)) place2(f, snap(f, p), true); return; }
  if (d.con) { if (d.saved) return all(); return d.moved ? undefined : chooseCon(f, d.con); }
  if (drag) { const moved = d.moved; drag = null; mark = null; if (moved) step('drag'); return all(); }
  if (d.moved || d.b) return;
  if (f) {
    if (IS_PICK.has(tool)) clickThing(f, x, y); else if (conSel) { conSel = null; msg = ''; hint(); syncRows(); dirty = true; } return;
  }
  if (want?.planes) { const k = hitPlane(x, y); if (k) { const w = want; want = planeHot = null; return w.plane(k); } }
  const ff = editing('fillet'), n = pick(x, y, !!ff);
  if (ff) { if (n?.t === 'edge') { if (!ff.edges.length) ff.part = feat(n.ref.ext).part; addEdge(ff.edges, clone(n.ref)); msg = wholeTop([n.ref]); all(); } else say('Click a sharp edge to round it.'); return; }
  if (edit) return;
  if (want) { if (n && want.test(n)) { const w = want; want = null; return w.go(n); } return say(want.msg); }
  if (!n) sel = []; else if (e.shiftKey) sel = sel.some(s => s.id === n.id) ? sel.filter(s => s.id !== n.id) : [...sel.filter(s => s.t !== 'feat' && s.t !== 'part'), n]; else sel = [n];
  if (n?.t === 'face' && n.ref) step('face'); msg = ''; all();
};
over.ondblclick = e => { const f = editing('sketch'), [x, y] = at(e); if (!f) return; const h = hitCon(x, y, !hitSketch(f, x, y)); if (h?.dim) { closePop(); askDim(f, h.k, h.x, h.y); } };
over.onpointercancel = () => { down = drag = null; };
over.addEventListener('wheel', e => { e.preventDefault(); leaveCam(); cam.dist = clamp(cam.dist * Math.exp(clamp(e.deltaY, -120, 120) * .0013), 40, 1500); if (anim) { const g = anim.done; anim = null; if (editing('sketch')) g?.(); } dirty = true; }, { passive: false });

/* ---------- overlay drawing ---------- */
const line = (pts, c, w, dash = []) => { g2.beginPath(); pts.forEach((p, i) => i ? g2.lineTo(p.x, p.y) : g2.moveTo(p.x, p.y)); g2.strokeStyle = c; g2.lineWidth = w; g2.setLineDash(dash); g2.stroke(); g2.setLineDash([]); };
const dot = (p, r, c, s = '#17191a') => { g2.beginPath(); g2.arc(p.x, p.y, r, 0, 7); g2.fillStyle = c; g2.fill(); g2.strokeStyle = s; g2.lineWidth = 1.5; g2.stroke(); };
function tag(t, x, y, bg = '#17191a', c = '#fff', edge) { g2.font = '500 13px Inter,system-ui,sans-serif'; const w = g2.measureText(t).width + 14; g2.fillStyle = bg; g2.beginPath(); if (edge) { g2.roundRect(x - w / 2 + .5, y - 10.5, w - 1, 21, 6); g2.fill(); g2.strokeStyle = edge; g2.lineWidth = 1; g2.stroke(); } else { g2.roundRect(x - w / 2, y - 12, w, 24, 5); g2.fill(); } g2.fillStyle = c; g2.textAlign = 'center'; g2.textBaseline = 'middle'; g2.fillText(t, x, y + .5); return w; }
const REF = '#c792ea', AXC = [['x', '#f0616d'], ['y', '#7cc04b'], ['z', '#5a9cf8']];
function drawRefs(f) { // the origin, its axes and the face outline, in colors your own lines never use
  const { R, out } = live(f), Q = screen(f), M = frameOf(f), picking = IS_PICK.has(tool), hue = c => { const v = new V3().setFromMatrixColumn(M, c), i = ['x', 'y', 'z'].reduce((a, k) => Math.abs(v[k]) > Math.abs(v[a]) ? k : a, 'x'); return AXC.find(a => a[0] === i)[1]; };
  g2.globalAlpha = .75; const sx = span(R.ox, R), sy = span(R.oy, R); line([Q(sx[0], R.o.y), Q(sx[1], R.o.y)], hue(0), 1.25); line([Q(R.o.x, sy[0]), Q(R.o.x, sy[1])], hue(1), 1.25); g2.globalAlpha = 1;
  for (const p of out) line(p.map(q => Q(...q)), REF, 2.5, [7, 4]);
  for (const k in R) if (k !== 'o' && isPt(R[k]) && (!R[k].mid || tool === 'coin' || tool === 'hv' || tool === 'repick')) dot(Q(R[k].x, R[k].y), picking ? 4 : 3, REF);
  const o = Q(R.o.x, R.o.y); dot(o, 6, '#17191a', '#ffd866'); dot(o, 2, '#ffd866', '#ffd866');
}
function glow(f, k, name) { // highlight one thing you can constrain
  const { R } = live(f), Q = screen(f), p = Sk.at(f, k === 's:r' ? 's:c' : k, R), c = '#ff9142'; if (!p) return; let q;
  if (k === 's:r') { line(Array.from({ length: 65 }, (_, i) => Q(f.cx + f.r * Math.cos(i * Math.PI / 32), f.cy + f.r * Math.sin(i * Math.PI / 32))), c, 4); q = Q(f.cx, f.cy + f.r); }
  else if (isPt(p)) { q = Q(p.x, p.y); dot(q, 7, c); }
  else { const up = p.y === undefined, s = Sk.own(k) ? f[up ? 'y' : 'x'] : R[k].seg || span(R[k], R), e = s.map(v => up ? Q(p.x, v) : Q(v, p.y)); line(e, c, 4); q = Sk.own(k) || R[k].seg ? { x: (e[0].x + e[1].x) / 2, y: (e[0].y + e[1].y) / 2 } : up ? Q(p.x, R.o.y) : Q(R.o.x, p.y); }
  if (name) tag(nameOf(k, R), clamp(q.x, 80, W - 80), clamp(q.y - 24, 16, Hh - 16), '#7a3b0c');
}
// Constraints and sizes both hold a sketch, so their icons and labels look the same.
const HOLD = (k, bad) => bad ? '#a33630' : k === conSel ? '#b85614' : k === conHot ? '#50575d' : '#24272a', EDGE = k => k === conSel || k === conHot ? '#eceeef' : '#5d656c', HLINE = '#b4bbc1';
const INK = k => k === conSel ? '#ff9142' : k === conHot ? '#ffffff' : HLINE;
function arrow(p, q, c) { const a = Math.atan2(q.y - p.y, q.x - p.x); g2.beginPath(); for (const [r, o] of [[0, 0], [9, .32], [9, -.32]]) g2.lineTo(p.x + r * Math.cos(a + o), p.y + r * Math.sin(a + o)); g2.closePath(); g2.fillStyle = c; g2.fill(); }
// One straight dimension: extension lines, arrows and the value. a, b: line ends. ea, eb: where the extension lines start.
function drawSpan(k, a, b, ea, eb, t, o = {}) {
  const c = o.new ? HLINE : INK(k), L = Math.hypot(b.x - a.x, b.y - a.y), ux = (b.x - a.x) / (L || 1), uy = (b.y - a.y) / (L || 1), out = L < 26, flat = Math.abs(ux) > .7;
  for (const [e, q] of [[ea, a], [eb, b]]) if (e) { const d = Math.hypot(q.x - e.x, q.y - e.y); if (d > 5) line([{ x: e.x + (q.x - e.x) * 4 / d, y: e.y + (q.y - e.y) * 4 / d }, { x: q.x + (q.x - e.x) * 5 / d, y: q.y + (q.y - e.y) * 5 / d }], c, 1); }
  const ends = out ? [{ x: a.x - ux * 18, y: a.y - uy * 18 }, { x: b.x + ux * 18, y: b.y + uy * 18 }] : [a, b]; line(ends, c, k === conSel || k === conHot ? 2.5 : 1.5); arrow(a, out ? ends[0] : b, c); arrow(b, out ? ends[1] : a, c);
  if (o.quiet) return; g2.font = '500 13px Inter,system-ui,sans-serif'; const w = g2.measureText(t).width + 14; let x = (a.x + b.x) / 2, y = (a.y + b.y) / 2;
  if (flat ? L < w + 24 : L < 48) { if (flat) y += (ea && a.y < ea.y ? -1 : 1) * 18; else x += (ea && a.x > ea.x ? 1 : -1) * (w / 2 + 8); }
  value(k, t, x, y, w, o, [a, b]);
}
function value(k, t, x, y, w, o, seg) { x = clamp(x, w / 2 + 6, W - w / 2 - 6); y = clamp(y, 16, Hh - 16); tag(t, x, y, HOLD(k, o.bad), '#eceeef', EDGE(k)); if (!o.new) conHits.push({ k, x, y, w: w / 2 + 2, h: 13, dim: 1, seg }); }
const shown = (f, k, v) => f.e?.[k] !== undefined && isNaN(f.e[k]) ? `${f.e[k]} = ${v}` : String(v);
function drawDist(f, c, isNew) {
  const { R } = live(f), Q = screen(f), A = Sk.at(f, c.a, R), B = Sk.at(f, c.b, R); if (!A || !B) return;
  const ax = c.ax, p = ax === 'x' ? 'y' : 'x', o = side(f, c, R) + c.o, T = (u, v) => ax === 'x' ? Q(u, v) : Q(v, u), v = mm(Math.abs(B[ax] - A[ax]));
  drawSpan(c.id, T(A[ax], o), T(B[ax], o), A[p] !== undefined && T(A[ax], A[p]), B[p] !== undefined && T(B[ax], B[p]), isNew ? String(v) : shown(f, c.id, v), { new: isNew, quiet: isNew && pend, bad: c.over });
}
function drawSizes(f) { // the shape's own width, height and radius
  const Q = screen(f), O = Q(0, 0), unit = Math.hypot(Q(1, 0).x - O.x, Q(1, 0).y - O.y) || 1, at = f.at || {}, l = f.lock;
  if (f.shape === 'circle') {
    if (!l.r) return; const { a, o } = at.r || { a: Math.PI / 4, o: 34 / unit }, c = Q(f.cx, f.cy), P = r => Q(f.cx + r * Math.cos(a), f.cy + r * Math.sin(a)), e = P(f.r), q = P(f.r + o), t = 'R ' + shown(f, 'r', mm(f.r)), k = INK('r');
    line([c, q], k, conSel === 'r' || conHot === 'r' ? 2.5 : 1.5); arrow(e, c, k); g2.font = '500 13px Inter,system-ui,sans-serif'; const w = g2.measureText(t).width + 14; return value('r', t, q.x + (q.x < c.x ? -1 : 1) * w / 2, q.y, w, { bad: f.bad?.r }, [c, q]);
  }
  for (const [k, ax, p] of [['w', 'x', 'y'], ['h', 'y', 'x']]) if (l[k] === 'dim') {
    const lo = Math.min(...f[p]), hi = Math.max(...f[p]), { i, o } = at[k] || { i: 0, o: -34 / unit }, e = i ? hi : lo, T = (u, v) => ax === 'x' ? Q(u, v) : Q(v, u), [m, n] = [Math.min(...f[ax]), Math.max(...f[ax])];
    drawSpan(k, T(m, e + o), T(n, e + o), T(m, e), T(n, e), shown(f, k, mm(n - m)), { bad: f.bad?.[k] });
  }
}
function glyph(t, x, y, c) { // 16 px pictures for the constraint icons
  const S1 = (...p) => line(p.map(([u, v]) => ({ x: x + u, y: y + v })), c, 2), D = (u, v, r) => { g2.beginPath(); g2.arc(x + u, y + v, r, 0, 7); g2.fillStyle = c; g2.fill(); };
  if (t === 'Distance') { S1([-7, 0], [7, 0]); S1([-7, -4], [-7, 4]); S1([7, -4], [7, 4]); } else if (t === 'Horizontal') { S1([-6, 0], [6, 0]); D(-6, 0, 2.2); D(6, 0, 2.2); } else if (t === 'Vertical') { S1([0, -6], [0, 6]); D(0, -6, 2.2); D(0, 6, 2.2); }
  else if (t === 'Midpoint') { S1([-7, 4], [7, 4]); g2.beginPath(); g2.moveTo(x, y + 2); g2.lineTo(x - 5, y - 6); g2.lineTo(x + 5, y - 6); g2.closePath(); g2.fillStyle = c; g2.fill(); } else { S1([-6, 6], [6, -6]); D(0, 0, 3.4); }
}
function drawIcons(f) { // one icon per constraint, beside what it controls; those sharing a spot line up in a row
  const { R } = live(f), Q = screen(f), rect = f.shape === 'rect', at = {}, put = (g, k, t, o = {}) => (at[g] ??= []).push({ k, t, ...o });
  if (rect) for (const g of ['sx:0', 'sx:1', 'sy:0', 'sy:1']) put(g, ':' + g, g[1] === 'x' ? 'Vertical' : 'Horizontal', { built: 1 });
  for (const c of f.cons || []) if (c.t !== 'dist' || c.lost) { const k = Sk.own(c.a) ? c.a : c.b, m = k.match(/^s:(\w),(\w)$/), g = m && (m[1] === 'm') !== (m[2] === 'm') ? (m[1] === 'm' ? 'sy:' + m[2] : 'sx:' + m[1]) : k; put(g, c.id, { dist: 'Distance', coin: 'Coincident', mid: 'Midpoint', align: c.ax === 'x' ? 'Vertical' : 'Horizontal' }[c.t], { bad: c.lost || c.over }); }
  const mid = rect ? Q((f.x[0] + f.x[1]) / 2, (f.y[0] + f.y[1]) / 2) : Q(f.cx, f.cy), z = rect && Q(f.x[0], f.y[0]), roomy = rect && Math.abs(mid.x - z.x) > 46 && Math.abs(mid.y - z.y) > 46, G = 24, near = Object.values(R).filter(q => isPt(q) && !q.mid).map(q => Q(q.x, q.y));
  for (const g in at) {
    const line1 = g[1] !== ':', p = line1 ? (g[1] === 'x' ? Q(f.x[g[3]], (f.y[0] + f.y[1]) / 2) : Q((f.x[0] + f.x[1]) / 2, f.y[g[3]])) : (q => Q(q.x, q.y))(Sk.at(f, g, R)), L = at[g], n = L.length;
    const s = (a, b) => a < b ? -1 : 1, center = !line1 && Math.hypot(p.x - mid.x, p.y - mid.y) < 1;
    const spot = (i, slide) => { const inn = roomy ? -1 : 1, off = (i - (n - 1) / 2) * G + slide; return g[1] === 'x' ? [p.x + s(p.x, mid.x) * inn * 17, p.y + off] : [p.x + off, p.y + s(p.y, mid.y) * inn * 17]; };
    const slide = line1 ? [0, 30, -30, 60, -60].find(v => L.every((m, i) => { const [x, y] = spot(i, v); return near.every(q => Math.hypot(q.x - x, q.y - y) > 20); })) ?? 0 : 0; // never sit on a point you might want to click
    L.forEach((m, i) => {
      let x, y, low = 0; if (line1) [x, y] = spot(i, slide);
      else { const dx = center ? 1 : s(p.x, mid.x), dy = center ? 1 : s(p.y, mid.y); x = p.x + dx * (20 + i * G); y = p.y + dy * 20; low = dy > 0; }
      const on = m.k === conSel, h = m.k === conHot; g2.fillStyle = HOLD(m.k, m.bad);
      g2.beginPath(); g2.roundRect(x - 10.5, y - 10.5, 21, 21, 6); g2.fill(); g2.strokeStyle = EDGE(m.k); g2.lineWidth = 1; g2.stroke(); glyph(m.t, x, y, m.built && !on && !h ? '#c9d0d6' : '#fff'); conHits.push({ k: m.k, x, y, w: 12, h: 12, low });
    });
  }
  const k = conHot && conHot !== conSel ? conHot : null, h = k && conHits.find(q => q.k === k); if (h && !h.dim && $('#pop').hidden) { const i = conInfo(f, k); if (i) { const t = i.bad || `${i.n}, ${i.t}`; g2.font = '500 13px Inter,system-ui,sans-serif'; const w = g2.measureText(t).width / 2 + 7; tag(t, clamp(h.x, w + 6, W - w - 6), h.low || h.y - 28 < 14 ? h.y + 28 : h.y - 28); } }
}
function linkCon(f, k) { // light up both ends of one constraint, and the gap between them
  const { R } = live(f), Q = screen(f), E = conEnds(f, k), P = E.map(e => Sk.at(f, e === 's:r' ? 's:c' : e, R)); if (P.length === 2 && isPt(P[0]) && isPt(P[1]) && con(f, k).t !== 'dist') line(P.map(p => Q(p.x, p.y)), '#ff9142', 1.5, [5, 4]); E.forEach(e => glow(f, e));
}
function drawSketch(f, live1) {
  if (live1) drawRefs(f); const M = frameOf(f); if (!f.shape || !M) return; const P = screen(f), l = f.lock, blue = '#5cb0ff', done = '#ffffff', chosen = sel.some(s => s.id === f.id), w = live1 ? 3 : 2, R = live1 && live(f).R, set = (ax, i) => !live1 || (!drawing && Sk.held(f, R, ax, i));
  const extras = () => {
    if (drawing) return; for (const k of new Set([conSel, conHot])) if (k) linkCon(f, k); drawSizes(f); for (const c of f.cons || []) if (c.t === 'dist') drawDist(f, c); drawIcons(f);
    for (const k of picks) glow(f, k); if (placing || pend) drawDist(f, placing || pend, true); if (hot && !pend) glow(f, hot, true);
  };
  if (f.shape === 'circle') {
    const pts = []; for (let i = 0; i <= 64; i++) pts.push(P(f.cx + f.r * Math.cos(i / 32 * Math.PI), f.cy + f.r * Math.sin(i / 32 * Math.PI))); const fx = set('x', 0) && set('y', 0);
    line(pts, chosen ? '#ff9142' : l.r && fx || !live1 ? done : blue, w); if (!live1) return;
    dot(P(f.cx, f.cy), 5, fx ? done : blue);
    return extras();
  }
  const [a, b] = f.x, [c, d] = f.y, fx = [set('x', 0), set('x', 1)], fy = [set('y', 0), set('y', 1)];
  for (const i of [0, 1]) { line([P(f.x[i], c), P(f.x[i], d)], chosen ? '#ff9142' : fx[i] ? done : blue, w); line([P(a, f.y[i]), P(b, f.y[i])], chosen ? '#ff9142' : fy[i] ? done : blue, w); }
  if (!live1) return;
  if (skHover?.k === 'e' && !drawing) line(skHover.ax === 'x' ? [P(f.x[skHover.i], c), P(f.x[skHover.i], d)] : [P(a, f.y[skHover.i]), P(b, f.y[skHover.i])], '#ff9142', 4);
  for (const i of [0, 1]) for (const j of [0, 1]) dot(P(f.x[i], f.y[j]), skHover?.k === 'p' && skHover.i === i && skHover.j === j ? 8 : 5.5, fx[i] && fy[j] ? done : blue);
  if (IS_PICK.has(tool)) dot(P((a + b) / 2, (c + d) / 2), 4, fx[0] && fx[1] && fy[0] && fy[1] ? done : blue);
  const lo = P((a + b) / 2, Math.min(c, d)), le = P(Math.min(a, b), (c + d) / 2), show = drawing || drag; // while you draw or drag, sizes that aren't fixed yet show as plain numbers
  if (!l.w && show) tag(`${mm(Math.abs(b - a))}`, lo.x, lo.y + 34); if (!l.h && show) { const t = `${mm(Math.abs(d - c))}`; tag(t, le.x - 30 - t.length * 4, le.y); }
  extras();
}
function frameLoop(now) {
  requestAnimationFrame(frameLoop);
  if (anim) { const t = clamp((now - anim.s) / anim.d, 0, 1), e = 1 - (1 - t) ** 3, { a, k } = anim; cam.t = a.t.clone().lerp(k.t, e); cam.yaw = a.yaw + anim.dy * e; cam.pitch = a.pitch + (k.pitch - a.pitch) * e; cam.dist = a.dist + (k.dist - a.dist) * e; if (t >= 1) { const g = anim.done; anim = null; g?.(); } dirty = true; }
  if (!dirty) return; dirty = false; C = S.ortho || autoO ? CO : CP; place(C, cam, W / Hh); R.render(scene, C); g2.clearRect(0, 0, W, Hh); conHits = [];
  const live = editing('sketch'), cur = editing('extrude'), used = new Set(doc().feats.map(f => f.sketch)), seen = new Set(sel.map(s => s.id)), k = edit ? doc().feats.findIndex(f => f.id === edit.id) : markAt(), hid = hiddenParts();
  if (S.sketches) doc().feats.forEach((f, i) => { if (f.type === 'sketch' && f !== live && i < k && !hid.has(f.part) && (shows(f.id, !used.has(f.id)) || seen.has(f.id) || cur?.sketch === f.id)) drawSketch(f, false); });
  for (const e of geo.edges) if (seen.has(e.id) || hover?.id === e.id) line(e.pts.map(px), seen.has(e.id) ? '#ff9142' : '#ffd0a8', seen.has(e.id) ? 4 : 3);
  for (const q of geo.points) if (seen.has(q.id) || hover?.id === q.id) dot(px(q.p), 6, seen.has(q.id) ? '#ff9142' : '#ffd0a8');
  if (live) drawSketch(live, true); if (live && !anim) $('#backb').hidden = !strayed(live);
  if (live && mark && (drawing || drag || tool === 'rect' || tool === 'circle')) { const q = px(new V3(mark.x, mark.y, 0).applyMatrix4(frameOf(live))); dot(q, 5, mark.n ? '#58d68d' : '#ffd0a8'); if (mark.n) tag(mark.n, q.x, q.y - 24, '#24583a'); }
  if (want?.planes) drawPlanes(); else if (!live) drawPlanes(PLANES.map(p => p.k).filter(k => shows(k) || lit(k)), true);
  const h = handle(); if (h) { const an = Math.atan2(h.b.y - h.a.y, h.b.x - h.a.x); line([h.a, h.b], '#ff9142', 5); g2.beginPath(); for (const [r, o] of [[15, 0], [11, 2.3], [11, -2.3]]) g2.lineTo(h.b.x + r * Math.cos(an + o), h.b.y + r * Math.sin(an + o)); g2.closePath(); g2.fillStyle = '#ff9142'; g2.fill(); tag(`${mm(prisms.get(h.f.id).h)} mm`, h.b.x + 52, h.b.y); }
  drawCube();
}

/* ---------- view cube ---------- */
const CUBE = [['Front', [0, -1, 0], [1, 0, 0], [0, 0, 1]], ['Back', [0, 1, 0], [-1, 0, 0], [0, 0, 1]], ['Right', [1, 0, 0], [0, 1, 0], [0, 0, 1]], ['Left', [-1, 0, 0], [0, -1, 0], [0, 0, 1]], ['Top', [0, 0, 1], [1, 0, 0], [0, 1, 0]], ['Bottom', [0, 0, -1], [1, 0, 0], [0, -1, 0]]].map(([t, n, u, v]) => ({ t, n: new V3(...n), u: new V3(...u), v: new V3(...v) }));
const cc = $('#cube'), g4 = cc.getContext('2d'), CS = 132, CR = 29; let cells = [], cubeHot = null, cubeDown = null;
{ const q = Math.min(2, devicePixelRatio || 1); cc.width = cc.height = CS * q; g4.setTransform(q, 0, 0, q, 0, 0); }
function drawCube() {
  const cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw), cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch), D = new V3(cp * cy, cp * sy, sp), X = new V3(-sy, cy, 0), Y = new V3(-sp * cy, -sp * sy, cp), g = g4;
  const q = v => [CS / 2 + v.dot(X) * CR, CS / 2 - v.dot(Y) * CR], poly = pts => { g.beginPath(); pts.forEach(p => g.lineTo(...p)); g.closePath(); }, vis = f => f.n.dot(D) > .02;
  g.clearRect(0, 0, CS, CS); cells = [];
  const axes = near => [['X', '#f0616d', new V3(1, 0, 0), [0, 5]], ['Y', '#7cc04b', new V3(0, 1, 0), [3, 5]], ['Z', '#5a9cf8', new V3(0, 0, 1), [0, 3]]].forEach(([t, c, a, sides]) => {
    if (sides.some(i => vis(CUBE[i])) !== near) return; const o = new V3(-1.04, -1.04, -1.04), e = o.clone().addScaledVector(a, 2.75), A1 = q(o), B1 = q(e), l = q(o.clone().addScaledVector(a, 3.15));
    g.beginPath(); g.moveTo(...A1); g.lineTo(...B1); g.strokeStyle = c; g.lineWidth = 2; g.stroke(); if (Math.abs(a.dot(D)) > .97) return; g.fillStyle = c; g.font = '600 13px Inter,system-ui,sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(t, ...l);
  });
  axes(false);
  for (const f of CUBE) {
    if (!vis(f)) continue; const at = (a, b) => q(f.n.clone().addScaledVector(f.u, a).addScaledVector(f.v, b)), k = [-1, -.62, .62, 1], sh = Math.round(150 + 62 * Math.max(0, f.n.dot(new V3(-.35, -.45, .82))) + 14 * f.n.dot(D));
    poly([at(-1, -1), at(1, -1), at(1, 1), at(-1, 1)]); g.fillStyle = `rgb(${sh},${sh + 4},${sh + 9})`; g.fill();
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) { const d = f.n.clone().addScaledVector(f.u, i - 1).addScaledVector(f.v, j - 1), pts = [at(k[i], k[j]), at(k[i + 1], k[j]), at(k[i + 1], k[j + 1]), at(k[i], k[j + 1])]; cells.push({ d, pts }); if (cubeHot && cubeHot.distanceTo(d) < .1) { poly(pts); g.fillStyle = '#5ca6ff'; g.fill(); } }
    poly([at(-1, -1), at(1, -1), at(1, 1), at(-1, 1)]); g.strokeStyle = '#3a4046'; g.lineWidth = 1; g.stroke();
    const c = at(0, 0); g.save(); g.transform(f.u.dot(X), -f.u.dot(Y), -f.v.dot(X), f.v.dot(Y), ...c); g.fillStyle = '#1b2025'; g.font = '600 13px Inter,system-ui,sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(f.t, 0, 0); g.restore();
  }
  axes(true);
}
const cubeAt = e => { const b = cc.getBoundingClientRect(), x = e.clientX - b.left, y = e.clientY - b.top; return cells.find(({ pts }) => { let c = false; for (let i = 0, j = 3; i < 4; j = i++) { const [a, b] = pts[i], [m, n] = pts[j]; if ((b > y) !== (n > y) && x < (m - a) * (y - b) / (n - b) + a) c = !c; } return c; })?.d || null; };
cc.onpointerdown = e => { cc.setPointerCapture(e.pointerId); cubeDown = { x: e.clientX, y: e.clientY, px: e.clientX, py: e.clientY }; };
cc.onpointermove = e => { const d = cubeDown; if (!d) { cubeHot = cubeAt(e); cc.style.cursor = cubeHot ? 'pointer' : 'grab'; dirty = true; return; } if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 4) d.moved = 1; if (d.moved) { anim = null; cubeHot = null; orbit(e.clientX - d.px, e.clientY - d.py); } d.px = e.clientX; d.py = e.clientY; };
cc.onpointerup = e => { const d = cubeDown; cubeDown = null; if (!d || d.moved) return; const c = cubeAt(e); if (c) face(c.x, c.y, c.z); };
cc.onpointercancel = () => { cubeDown = null; }; cc.onpointerleave = () => { cubeHot = null; dirty = true; };
$('#backb').onclick = () => { run('vsketch'); over.focus({ preventScroll: true }); };

/* ---------- readout ---------- */
function solidOf(s) { // points, segments and triangles, for measuring between any two things
  const g = item(s); if (s.t === 'point') return { v: [g.p], s: [], t: [] };
  if (s.t === 'edge') return { v: g.pts, s: g.pts.slice(1).map((q, i) => [g.pts[i], q]), t: [] };
  const q = g.geo.index, o = g.geo.attributes.position, v = Array.from({ length: o.count }, (_, i) => new V3().fromBufferAttribute(o, i)), t = [], n = []; for (let i = 0; i < q.count; i += 3) { const a = [0, 1, 2].map(j => v[q.getX(i + j)]); t.push(new THREE.Triangle(...a)); n.push([a[0], a[1]], [a[1], a[2]], [a[2], a[0]]); } return { v, s: n, t };
}
function segGap(p, q, a, b) {
  const u = q.clone().sub(p), v = b.clone().sub(a), w = p.clone().sub(a), A = u.dot(u), B = u.dot(v), C = v.dot(v), D = u.dot(w), E = v.dot(w), den = A * C - B * B; let s = den > 1e-9 ? clamp((B * E - C * D) / den, 0, 1) : 0, t = C > 1e-12 ? (B * s + E) / C : 0;
  t = clamp(t, 0, 1); s = A > 1e-12 ? clamp((B * t - D) / A, 0, 1) : 0; return p.clone().addScaledVector(u, s).distanceTo(a.clone().addScaledVector(v, t));
}
function gap(a, b) {
  const P = solidOf(a), Q = solidOf(b), z = new V3(), l = new THREE.Line3(); let m = Infinity; const near = (v, o) => { for (const p of v) { for (const q of o.v) m = Math.min(m, p.distanceTo(q)); for (const [c, d] of o.s) m = Math.min(m, l.set(c, d).closestPointToPoint(p, true, z).distanceTo(p)); for (const t of o.t) m = Math.min(m, t.closestPointToPoint(p, z).distanceTo(p)); } };
  near(P.v, Q); near(Q.v, P); for (const [p, q] of P.s) for (const [c, d] of Q.s) m = Math.min(m, segGap(p, q, c, d)); return m;
}
const aim = s => { const g = item(s); return s.t === 'edge' && g.pts.length === 2 ? { d: g.pts[1].clone().sub(g.pts[0]).normalize() } : s.t === 'face' && g.kind === 'flat' ? { d: new V3().fromBufferAttribute(g.geo.attributes.normal, 0).normalize(), n: 1 } : null; };
function facts() {
  if (editing('sketch') || !sel.length) return []; const L = v => r3(v).toFixed(2).replace(/\.?0+$/, '') + ' mm', Q = v => (+v.toFixed(1)).toLocaleString('en-US') + ' mm²', s = sel[0], g = item(s), sum = (t, k) => sel.reduce((a, x) => a + item(x)[k], 0);
  if (s.t === 'part') { const p = Model.replay(doc().feats), v = Model.volume(p, s.id) / 1000, w = v * matOf(s.id).dens; return v ? [['Volume', `${r3(v).toFixed(1)} cm³`], ...(w ? [['Weight', w >= 1000 ? (w / 1000).toFixed(2) + ' kg' : w.toFixed(1) + ' g']] : [])] : []; }
  if (s.t === 'feat' || s.t === 'origin') return [];
  if (sel.length === 1) return s.t === 'point' ? ['x', 'y', 'z'].map(k => [k.toUpperCase(), L(g.p[k])]) : s.t === 'edge' ? [...(g.r ? [g.full ? ['Diameter', L(g.r * 2)] : ['Radius', L(g.r)]] : []), ['Length', L(g.len)]] : [...(g.r ? [['Radius', L(g.r)]] : []), ['Area', Q(g.area)]];
  const o = [], one = new Set(sel.map(x => x.t)).size === 1;
  if (sel.length === 2) { const [a, b] = sel, d = gap(a, b), m = aim(a), n = aim(b); o.push(['Distance', d < 1e-3 ? 'Touching' : L(d)]); if (m && n) { let x = Math.acos(Math.min(1, Math.abs(m.d.dot(n.d)))) * 180 / Math.PI; if (!!m.n !== !!n.n) x = 90 - x; if (x > .05) o.push(['Angle', r3(x).toFixed(1).replace(/\.0$/, '') + '°']); } }
  else o.push(['Selected', String(sel.length)]);
  if (one && s.t === 'edge') o.push(['Total length', L(sum('edge', 'len'))]); if (one && s.t === 'face') o.push(['Total area', Q(sum('face', 'area'))]); return o;
}
function drawRead() { const f = facts(); $('#read').hidden = !f.length; $('#read').innerHTML = f.map(([k, v]) => `<button data-copy="${esc(v)}" title="Click to copy"><span>${k}</span> ${esc(v)}</button>`).join(''); }
$('#read').onclick = e => { const v = e.target.closest('[data-copy]')?.dataset.copy; if (!v) return; const n = v.replace(/[^\d.\-]/g, '').replace(/\.$/, '') || v; navigator.clipboard?.writeText(n).then(() => say(`Copied ${n}.`), () => say("The browser didn't allow copying here.")); };

/* ---------- panels ---------- */
const P = { actions: { name: 'Actions', el: el('div', 'p-actions') }, model: { name: 'Outline', el: el('div', 'p-model') }, material: { name: 'Materials', el: el('div', 'p-material') }, steps: { name: 'Steps', el: el('div', 'p-steps') }, vars: { name: 'Variables', el: el('div', 'p-vars') }, cams: { name: 'Cameras', el: el('div', 'p-cams') } };
function el(t, id) { const e = document.createElement(t); e.id = id; return e; }

/* ---------- hover cards, pictures rendered by the app itself ---------- */
let R3; const thumbs = {};
function thumb(id) {
  if (thumbs[id] !== undefined) return thumbs[id];
  const base = [sk('a', 1, 'p', null, [-60, 60], [-40, 40]), ex('A', 1, 'p', 'a', 18)], top = { ext: 'A', face: 'top' }, r = sk('b', 2, 'p', top, [-38, 22], [-22, 22]), c = { ...r, shape: 'circle', cx: 0, cy: 0, r: 26 };
  const F = { sketch: [...base], rect: base, circle: base, dim: base, extrude: [...base, r, ex('B', 2, 'p', 'b', 30)], cut: [...base, r, ex('B', 2, 'p', 'b', 10, 'Remove')], fillet: [...base, { id: 'F', type: 'fillet', r: 16, edges: [0, 1, 2, 3].map(i => ({ ext: 'A', kind: 'v', i })) }] }[id];
  if (!F) return thumbs[id] = '';
  try {
    const w = 488, h = 290; R3 ??= new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true }); R3.setSize(w, h, false); R3.outputEncoding = THREE.LinearEncoding; R3.toneMapping = THREE.NoToneMapping;
    const s = new THREE.Scene(); lights(s); const pr = Model.replay(F), m = Model.mesh(pr), cc = new THREE.PerspectiveCamera(32, 1, 1, 2000); cc.up.set(0, 0, 1);
    for (const f of m.faces) s.add(new THREE.Mesh(f.geo, new THREE.MeshLambertMaterial({ side: 2, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1, color: f.ext === 'B' || (id === 'fillet' && f.kind === 'curved') || (id === 'sketch' && f.label.startsWith('Top')) ? '#4f97ee' : '#c2ccd5' })));
    s.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(m.lines), new THREE.LineBasicMaterial({ color: '#26303a' })));
    place(cc, { t: new V3(0, 0, id === 'extrude' ? 16 : 6), yaw: -1.05, pitch: .62, dist: 250 }, w / h); R3.render(s, cc);
    const cv = document.createElement('canvas'); cv.width = w; cv.height = h; const g = cv.getContext('2d'); g.fillStyle = '#cfdae6'; g.fillRect(0, 0, w, h); g.drawImage(R3.domElement, 0, 0);
    const M = Model.frame(top, pr), Q = (u, v) => { const p = new V3(u, v, 0).applyMatrix4(M).project(cc); return [(p.x + 1) / 2 * w, (1 - p.y) / 2 * h]; };
    const path = (pts, col, lw) => { g.beginPath(); pts.forEach(p => g.lineTo(...Q(...p))); g.strokeStyle = col; g.lineWidth = lw; g.stroke(); }, spot = p => { g.beginPath(); g.arc(...Q(...p), 7, 0, 7); g.fillStyle = '#ff7a1f'; g.fill(); };
    if (id === 'rect' || id === 'dim') path([[-38, -22], [22, -22], [22, 22], [-38, 22], [-38, -22]], '#1560bd', 5);
    if (id === 'rect') { spot([-38, -22]); spot([22, 22]); }
    if (id === 'circle') { path(Array.from({ length: 65 }, (_, i) => [26 * Math.cos(i / 32 * Math.PI), 26 * Math.sin(i / 32 * Math.PI)]), '#1560bd', 5); spot([0, 0]); }
    if (id === 'dim') { const y = -32, a = [-38, 22]; path([[a[0], y], [a[1], y]], '#ff7a1f', 5); const [x, yy] = Q((a[0] + a[1]) / 2, y); g.fillStyle = '#16202b'; g.fillRect(x - 40, yy - 18, 80, 36); g.fillStyle = '#fff'; g.font = '600 24px Inter,sans-serif'; g.textAlign = 'center'; g.fillText('60', x, yy + 9); }
    m.faces.forEach(f => f.geo.dispose()); return thumbs[id] = cv.toDataURL('image/png');
  } catch { return thumbs[id] = ''; }
}
const balls = {}; let env3, ball;
function swatch(m) {
  const k = JSON.stringify([m.color, m.rough, m.metal, m.opacity, m.coat, m.coatRough, m.sheen, m.sheenRough]); if (balls[k]) return balls[k];
  try {
    R3 ??= new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true }); R3.setSize(112, 112, false); R3.outputEncoding = THREE.sRGBEncoding; R3.toneMapping = THREE.ACESFilmicToneMapping; R3.toneMappingExposure = .85;
    env3 ??= envFor(R3); ball ??= new THREE.SphereGeometry(1, 48, 32); const s = new THREE.Scene(), c = new THREE.PerspectiveCamera(28, 1, .1, 20), l = new THREE.DirectionalLight(0xffffff, 1), q = real(m, {}); c.up.set(0, 0, 1); c.position.set(1.4, -4, 1.6); c.lookAt(0, 0, 0); l.position.set(-2, -3, 4); s.environment = env3.texture; s.add(l, new THREE.Mesh(ball, q)); R3.render(s, c); q.dispose(); return balls[k] = R3.domElement.toDataURL();
  } catch { return ''; }
}
let ct;
function hideCard() { clearTimeout(ct); $('#card').hidden = true; }
document.addEventListener('pointerover', e => {
  const b = e.target.closest?.('[data-tip],[data-act]'); hideCard(); if (!b || e.pointerType === 'touch' || !$('#find').hidden) return;
  ct = setTimeout(() => {
    const a = act(b.dataset.act), c = $('#card'), r = b.getBoundingClientRect(); if (!b.isConnected || (a && !a.desc && !a.stub && !why(a.id))) return;
    const img = a ? thumb(a.id) : '', no = a ? why(a.id) : '';
    c.innerHTML = a ? `<b>${esc(a.name)}<kbd>${esc(a.key || '')}</kbd></b>${no ? `<p class="no">${esc(no)}</p>` : ''}<p>${esc(a.stub ? 'Not built in this mockup. It is here to show where it would live.' : a.desc || '')}</p>${a.how ? `<p>${esc(a.how)}</p>` : ''}${img ? `<img src="${img}" alt="">` : ''}` : `<b>${esc(b.getAttribute('aria-label'))}<kbd>${esc(b.dataset.key || '')}</kbd></b><p>${esc(b.dataset.tip)}</p>`;
    c.hidden = false; const q = c.getBoundingClientRect(), bar = b.closest('#viewbar');
    c.style.left = clamp(bar ? r.right - q.width : r.right + 10 + q.width > innerWidth ? r.left - q.width - 10 : r.right + 10, 8, innerWidth - q.width - 8) + 'px'; c.style.top = clamp(bar ? r.bottom + 8 : r.top - 4, 8, innerHeight - q.height - 8) + 'px';
  }, 480);
});

const btn = (id, cls = "", n = act(id).name) => { const a = act(id); return `<button class="act ${cls}" data-act="${id}" ${cls === "grey" ? 'aria-disabled="true"' : ""}>${ic(a.icon || id)}<span>${esc(n)}</span></button>`; };
function drawActions() {
  const on = { [tool]: tool !== 'select' };
  P.actions.el.innerHTML = S.pins.filter(p => p[1].length).map(([g, ids]) => `<div class="grp"><h4><button data-shut="${g}" class="${S.shut[g] ? 'shut' : ''}" aria-expanded="${!S.shut[g]}">${g}</button></h4>${S.shut[g] ? '' : ids.map(i => btn(i, on[i] ? 'on' : why(i) ? 'grey' : '')).join('')}</div>`).join('');
}
P.actions.el.onclick = e => { const s = e.target.closest('[data-shut]'); if (s) { S.shut[s.dataset.shut] = !S.shut[s.dataset.shut]; drawActions(); } };
document.addEventListener('click', e => { const b = e.target.closest('[data-act]'); if (b) run(b.dataset.act); });
document.addEventListener('contextmenu', e => {
  const b = e.target.closest('[data-act]'); if (!b) return; e.preventDefault(); hideCard(); const id = b.dataset.act, g = S.pins.find(p => p[1].includes(id));
  popup(e.clientX, e.clientY, [{ n: g ? 'Remove from sidebar' : 'Add to sidebar', f: () => { if (g) g[1].splice(g[1].indexOf(id), 1); else { const m = act(id).menu; let t = S.pins.find(p => p[0] === (act(id).shape ? 'Sketch' : ['Create', 'Modify'].includes(m) ? 'Solid' : m)); if (!t) S.pins.push(t = [m, []]); t[1].push(id); } drawActions(); } }]);
});
const FI = { sketch: 'sketch', extrude: 'extrude', fillet: 'fillet', array: 'pattern', mate: 'mate', combine: 'combine' };
// The Outline shows what there is, and the Steps panel how it was made.
const madeFrom = id => doc().feats.some(f => f.sketch === id), sketchShows = f => shows(f.id, !madeFrom(f.id)), troubles = fs => fs.filter(f => trouble(f)), chosen = id => sel.some(s => s.id === id);
const folderKeys = k => k === 'foldO' ? ORIGIN.map(o => o[0]) : k === 'foldS' ? doc().feats.filter(f => f.type === 'sketch').map(f => f.id) : [];
function drawModel() {
  const d = doc(), up = usedUp(), gone = hiddenParts(), eye = (k, on) => `<button data-look="${k}">${on ? 'Hide' : 'Show'}</button>`, warn = t => t ? `<span class="warn" title="${esc(t)}">!</span>` : '';
  const folder = (k, n, isOff, rows) => `<div class="part ${S[k] ? 'shut' : ''} ${isOff ? 'off' : ''}" data-fold="${k}"><span class="tw"></span>${n}${k === 'foldC' ? '' : `<button data-looks="${k}">${isOff ? 'Show' : 'Hide'}</button>`}</div>` + (S[k] ? '' : rows.join('') || '<p class="none">None yet</p>');
  const origin = ORIGIN.map(([k, n, i]) => { const no = want?.planes && k.length !== 2; return `<div class="row ${sel.some(s => s.t === 'origin' && s.id === k) ? 'sel' : ''} ${no || !want?.planes && !shows(k) ? 'off' : ''}" data-o="${k}" ${no ? 'title="Pick a plane or a flat face."' : ''}>${ic(i)}<span class="n">${n}</span>${eye(k, shows(k))}</div>`; });
  // A used up part is a piece of another one, so that stands out for its steps.
  const whole = id => up.has(id) ? whole(up.get(id).part) : id, lit = new Set(sel.filter(s => s.t === 'feat').map(s => whole(feat(s.id)?.part)));
  const isHere = p => { const own = d.feats.filter(f => f.part === p.id && f.type !== 'sketch'); return !own.length || own.some(f => !isLeft(f)); };
  const parts = d.parts.filter(p => !up.has(p.id) && isHere(p)).map(p => `<div class="row ${chosen(p.id) ? 'sel' : lit.has(p.id) ? 'lit' : ''} ${gone.has(p.id) ? 'off' : ''}" data-p="${p.id}">${ic('part')}<span class="n">${esc(p.name)}</span>${warn(troubles(d.feats.filter(f => whole(f.part) === p.id)).map(f => `${f.name} needs a look. The Steps panel says why.`).join(' '))}${p.id === d.open && d.parts.length > 1 ? '<span class="open">open</span>' : ''}<button data-eye="${p.id}">${p.hidden ? 'Show' : 'Hide'}</button></div>`);
  const sketches = d.feats.filter(f => f.type === 'sketch' && !isLeft(f)).map(f => `<div class="row ${chosen(f.id) ? 'sel' : ''} ${edit?.id === f.id ? 'edit' : ''} ${!sketchShows(f) || gone.has(f.part) ? 'off' : ''}" data-f="${f.id}">${ic('sketch')}<span class="n">${esc(f.name)}</span>${warn(trouble(f))}${eye(f.id, sketchShows(f))}<button data-open="${f.id}" aria-label="Edit ${esc(f.name)}">Edit</button></div>`);
  const joints = d.feats.filter(f => f.part === 'mates').map(f => `<div class="row ${chosen(f.id) ? 'sel' : ''} ${d.feats.some(isLeft) ? 'off' : ''}" data-f="${f.id}">${ic('mate')}<span class="n">${esc(f.name)}</span>${warn(trouble(f))}<button data-open="${f.id}" aria-label="Edit ${esc(f.name)}">Edit</button></div>`);
  const isOff = k => !folderKeys(k).some(i => feat(i) ? sketchShows(feat(i)) : shows(i));
  P.model.el.innerHTML = `<button id="docbtn" style="width:calc(100% - 16px)" aria-label="Current document: ${esc(d.name)}. Switch document">${ic('file')}<span>${esc(d.name)}</span></button>` + folder('foldO', 'Origin', isOff('foldO'), origin) + folder('foldP', 'Parts', d.parts.length > 0 && d.parts.every(p => gone.has(p.id)), parts) + folder('foldS', 'Sketches', sketches.length > 0 && isOff('foldS'), sketches) + folder('foldC', 'Construction', false, []) + (joints.length ? `<div class="part ${S.foldJ ? 'shut' : ''}" data-fold="foldJ"><span class="tw"></span>Joints</div>` + (S.foldJ ? '' : joints.join('')) : '');
}
// Every step in its order. They go from left to right.
function drawSteps() {
  const d = doc(), e = P.steps.el, box = e.querySelector('.strip'), gone = box?.scrollLeft, atEnd = !box || box.scrollWidth - box.clientWidth - gone < 2, at = edit ? d.feats.findIndex(f => f.id === edit.id) : markAt() - .5, nameOf = f => f.type === 'sketch' ? '' : d.parts.find(p => p.id === f.part)?.name || '';
  const needs = id => { const own = new Set(), go = f => { if (!f || own.has(f.id)) return; own.add(f.id); go(feat(f.sketch)); d.feats.filter(o => (f.others || []).includes(o.part)).forEach(go); }; d.feats.filter(f => homeOf(f) === id).forEach(go); return own; };
  if (!['', 'sketch'].includes(S.only) && !d.parts.some(p => p.id === S.only)) S.only = '';
  const own = S.only && S.only !== 'sketch' ? needs(S.only) : null, list = d.feats.filter(f => f.part !== 'mates' && (own ? own.has(f.id) : !S.only || f.type === 'sketch')), opt = (v, n) => `<option value="${v}" ${S.only === v ? 'selected' : ''}>${esc(n)}</option>`;
  const next = edit ? null : list.find(isLeft), n = list.length, here = next ? list.indexOf(next) : n, last = d.feats[markAt() - 1]?.name, mark = n ? `<div class="mark" role="slider" tabindex="0" aria-label="Steps that show" aria-valuemin="0" aria-valuemax="${n}" aria-valuenow="${here}" aria-valuetext="${next ? `After ${esc(last || 'nothing')}` : 'At the end, all steps'}"></div>` : '';
  e.innerHTML = `<select aria-label="Which steps">${opt('', 'All steps')}${opt('sketch', 'Sketches')}${d.parts.map(p => opt(p.id, p.name)).join('')}</select><div class="strip">${list.map(f => { const i = d.feats.indexOf(f); return `${f === next ? mark : ''}<button class="step ${chosen(f.id) ? 'sel' : chosen(f.part) ? 'lit' : ''} ${i === at ? 'edit' : ''} ${i > at ? 'later' : ''}" data-f="${f.id}" title="${esc(trouble(f) || '')}">${trouble(f) ? '<span class="warn">!</span>' : ''}${ic(f.op === 'Remove' ? 'cut' : FI[f.type])}<span class="n">${esc(f.name)}</span><small>${esc(nameOf(f))}</small></button>`; }).join('') + (next ? '' : mark) || '<p class="none">No steps yet</p>'}</div>`; drawLeft();
  const now = e.querySelector('.strip'), one = now.querySelector('.sel'); now.scrollLeft = atEnd && !one ? now.scrollWidth : gone; one?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
function pickStep(id) { if (edit) return; const f = feat(id); sel = [{ t: 'feat', id: f.id, label: f.name }]; msg = ''; want = null; paint(); drawModel(); drawSteps(); drawActions(); drawMat(); drawRead(); hint(); P.model.el.querySelector('.sel')?.scrollIntoView({ block: 'nearest' }); }
// Says in the view that steps are left out, with a button that brings them back.
function drawLeft() { const d = doc(), i = markAt(), b = $('#leftout'); b.hidden = !d.feats.some(isLeft); if (!b.hidden) b.innerHTML = `${i ? `Steps after ${esc(d.feats[i - 1].name)}` : 'All steps'} are left out. <button>Show all steps</button>`; }
$('#leftout').onclick = e => { if (e.target.closest('button')) putMark(null); };
// Drag the marker, or use the arrow keys, Home and End while it has the keyboard. It goes to the nearest place between two steps.
const markTo = i => { const ids = [...P.steps.el.querySelectorAll('.step')].map(b => b.dataset.f), id = ids[clamp(i, 0, ids.length)] || null; if (id !== S.mark) putMark(id); P.steps.el.querySelector('.mark')?.focus({ preventScroll: true }); };
P.steps.el.onpointerdown = e => { if (!e.target.closest('.mark')) return; e.preventDefault(); if (edit) return putMark(null);
  const down = P.steps.el.className === 'down', go = v => markTo([...P.steps.el.querySelectorAll('.step')].filter(b => { const q = b.getBoundingClientRect(); return down ? v.clientY > q.top + q.height / 2 : v.clientX > q.left + q.width / 2; }).length), up = () => { removeEventListener('pointermove', go); removeEventListener('pointerup', up); removeEventListener('pointercancel', up); };
  addEventListener('pointermove', go); addEventListener('pointerup', up); addEventListener('pointercancel', up); P.steps.el.querySelector('.mark').focus({ preventScroll: true }); };
P.steps.el.onkeydown = e => { const m = e.target.closest('.mark'); if (!m) return; const now = +m.getAttribute('aria-valuenow'), to = { ArrowLeft: now - 1, ArrowUp: now - 1, ArrowRight: now + 1, ArrowDown: now + 1, Home: 0, End: 1e9 }[e.key]; if (to === undefined) return; e.preventDefault(); e.stopPropagation(); markTo(to); };
P.steps.el.onchange = e => { S.only = e.target.value; drawSteps(); };
P.steps.el.onclick = e => { const b = e.target.closest('[data-f]'); if (!b) return; if (e.detail > 1) return open(b.dataset.f); pickStep(b.dataset.f); };
P.model.el.onclick = e => {
  const t = e.target, d = doc(); let b;
  if (t.closest('#docbtn')) return docMenu(); if (b = t.closest('[data-open]')) return open(b.dataset.open);
  if (b = t.closest('[data-looks]')) { const k = b.dataset.looks; if (k === 'foldP') { const on = d.parts.every(p => p.hidden); d.parts.forEach(p => { p.hidden = !on; }); } else { const ks = folderKeys(k), on = !ks.some(i => feat(i) ? sketchShows(feat(i)) : shows(i)); ks.forEach(i => { S.eyes[i] = on; }); } return all(); }
  if (b = t.closest('[data-look]')) { const k = b.dataset.look, f = feat(k); S.eyes[k] = !shows(k, f ? !madeFrom(k) : undefined); listHot = null; sel = sel.filter(s => s.id !== k); return all(); }
  if (b = t.closest('[data-fold]')) { S[b.dataset.fold] = !S[b.dataset.fold]; return drawModel(); }
  if (b = t.closest('[data-o]')) { const k = b.dataset.o; if (want?.planes) { if (k.length !== 2) return say('Pick a plane or a flat face.'); const w = want; want = planeHot = listHot = null; return w.plane(k); } sel = [{ t: 'origin', id: k, label: ORIGIN.find(o => o[0] === k)[1] }]; msg = ''; return all(); }
  if (b = t.closest('[data-eye]')) { const p = d.parts.find(p => p.id === b.dataset.eye); p.hidden = !p.hidden; return all(); }
  if (b = t.closest('[data-p]')) { const p = d.parts.find(p => p.id === b.dataset.p); giveWay(); doc().open = p.id; sel = [{ t: 'part', id: p.id, label: p.name }]; msg = ''; want = null; return all(); }
  if (b = t.closest('.row')) { if (e.detail > 1) return open(b.dataset.f); pickStep(b.dataset.f); }
};
P.model.el.onmouseover = e => { const k = e.target.closest('[data-o]')?.dataset.o ?? null; if (k !== listHot) { listHot = k; dirty = true; } };
P.model.el.onmouseleave = () => { if (listHot) { listHot = null; dirty = true; } };
P.model.el.oncontextmenu = P.steps.el.oncontextmenu = e => { const b = e.target.closest('[data-f]'); if (!b) return; e.preventDefault(); const id = b.dataset.f; popup(e.clientX, e.clientY, [{ n: 'Edit', f: () => open(id) }, ...(b.closest('#p-steps') ? [{ n: 'Show up to here', f: () => putMark(doc().feats[doc().feats.findIndex(f => f.id === id) + 1]?.id) }, { n: 'Show all steps', off: S.mark === null, f: () => putMark(null) }] : []), { n: 'Delete', i: 'del', k: 'Del', f: () => { giveWay(); if (!feat(id)) return; sel = [{ t: 'feat', id }]; run('del'); } }]); };
function docMenu() {
  giveWay(); const r = $('#docbtn').getBoundingClientRect(), f = file(), list = f.docs.map((d, i) => ({ n: d.name, i: 'file', on: i === f.di, f: () => { f.di = i; sel = []; msg = ''; want = null; all(); zoomTo(false); }, more: (x, y) => popup(x, y, [
    { n: 'Rename', f: () => ask(r.left, r.bottom + 4, 'New name', d.name, n => { touch(snapFile()); d.name = n; all(); }) },
    { n: 'Duplicate', f: () => { touch(snapFile()); f.docs.splice(i + 1, 0, copyDoc(d)); f.di = i + 1; sel = []; all(); } },
    { n: 'Delete', off: f.docs.length < 2, f: () => { touch(snapFile()); f.docs.splice(i, 1); f.di = clamp(f.di > i ? f.di - 1 : f.di, 0, f.docs.length - 1); sel = []; all(); say(`Deleted ${d.name}. Ctrl Z brings it back.`); } }]) }));
  popup(r.left, r.bottom + 4, [...list, '-', { n: 'New document', i: 'file', f: () => run('newdoc') }], { w: r.width, find: 'Search documents' });
}
function copyDoc(d) { // the copy gets its own dimension names, and its formulas follow them
  const c = clone(d), m = named(), swap = []; let n = 1; c.name = d.name + ' copy';
  for (const f of c.feats) for (const k in f.nm || {}) { while (m.has('d' + n)) n++; swap.push([f.nm[k], 'd' + n]); m.set(f.nm[k] = 'd' + n, ''); }
  for (const f of c.feats) for (const k in f.e || {}) { swap.forEach(([a], i) => { f.e[k] = Expr.rename(f.e[k], a, `__${i}`); }); swap.forEach(([, b], i) => { f.e[k] = Expr.rename(f.e[k], `__${i}`, b); }); } return c;
}
function ask(x, y, label, val, done) { popup(x, y, [], { find: label }); const i = $('#pq'); i.value = val; i.select(); i.oninput = null; i.onkeydown = v => { v.stopPropagation(); if (v.key === 'Escape') closePop(); const n = i.value.trim(); if (v.key !== 'Enter' || !n) return; closePop(); done(n); }; }

/* ---------- the Cameras panel ---------- */
P.cams.el.onclick = e => {
  if (e.target.closest('.save')) return saveCam(); const m = e.target.closest('[data-cm]'), r = e.target.closest('[data-cam]'); if (!m) return r && look(r.dataset.cam);
  const c = cams().find(c => c.id === m.dataset.cm), q = m.getBoundingClientRect(), on = c === looking();
  popup(q.left, q.bottom + 4, [{ n: 'Rename', i: 'rename', f: () => ask(q.left, q.bottom + 4, 'New name', c.name, n => { touch(snapFile()); c.name = n; all(); }) }, { n: 'Move camera here', i: 'camera', off: on, tip: on ? "You look through it, so it's here already." : 'Gives this camera the view as it is now.', f: () => moveCam(c) }, { n: 'Delete', i: 'del', f: () => { touch(snapFile()); cams().splice(cams().indexOf(c), 1); all(); } }]);
};
P.cams.el.onkeydown = e => { if (e.key === 'Enter' && e.target.dataset.cam) { e.stopPropagation(); look(e.target.dataset.cam); } };
P.cams.el.onchange = e => {
  const c = looking(), k = e.target.dataset.k; if (!k) { edgeOn = e.target.checked; return drawLook(); }
  touch(snapFile()); if (k === 'shape') c.shape = e.target.value; else c.flat = e.target.value === 'Orthographic'; look(c.id);
};

/* ---------- formula fields: live result, suggestions, plain-language errors ---------- */
let ac = null;
const acHide = () => { ac = null; $('#ac').hidden = true; };
function acList(i) {
  const t = i.value.slice(0, i.selectionStart).match(/(?<![\w.])[A-Za-z_]\w*$/)?.[0]; if (!t) return []; const E = ENV(), low = t.toLowerCase(), self = i.dataset.self, out = [];
  for (const n of E.names()) if (n !== self && n !== t && n.toLowerCase().includes(low)) { let v = ''; try { v = Expr.show(Expr.calc(n, E)); } catch { v = 'has a problem'; } out.push({ n, v, k: n.toLowerCase().startsWith(low) ? 0 : 1 }); }
  for (const [n, [d]] of Object.entries(Expr.FN)) if (n.startsWith(low)) out.push({ n, v: d, fn: 1, k: 2 }); return out.sort((a, b) => a.k - b.k).slice(0, 6).map(o => ({ ...o, t }));
}
function acDraw(i) {
  let line = '', bad = false; const E = ENV(), self = i.dataset.self;
  try { if (i.dataset.grid === 'var') { const q = Expr.calc(i.value, E, [self]); line = '= ' + Expr.show(q); } else { const q = readField(i.value, self); line = q.make ? `Makes a variable: ${q.make} = ${r3(q.v)} mm` : `= ${r3(q.v)} mm`; } } catch (x) { bad = true; line = x.message; }
  const items = acList(i); if (bad && items.length) { bad = false; line = 'Pick one, or keep typing'; }
  ac = { i, items, at: -1, bad, line }; i.classList.toggle('bad', bad); acShow();
}
function acShow() {
  const { i, items, at, bad, line } = ac, b = $('#ac'), r = i.getBoundingClientRect(); b.innerHTML = `<p class="${bad ? 'bad' : ''}">${esc(line)}</p>` + items.map((o, j) => `<button data-j="${j}" class="${j === at ? 'on' : ''}"><b>${esc(o.n)}${o.fn ? '( )' : ''}</b><span>${esc(o.v)}</span></button>`).join('') + (items.length ? '<small>Tab fills in the first one</small>' : '');
  b.hidden = false; const q = b.getBoundingClientRect(); b.style.left = clamp(r.left, 6, innerWidth - q.width - 6) + 'px'; b.style.top = (r.bottom + q.height + 6 > innerHeight ? r.top - q.height - 4 : r.bottom + 4) + 'px';
}
function acTake(j) { const { i, items } = ac, o = items[j], c = i.selectionStart, a = c - o.t.length, put = o.n + (o.fn ? '(' : ''); i.value = i.value.slice(0, a) + put + i.value.slice(c); i.setSelectionRange(a + put.length, a + put.length); i.dispatchEvent(new Event('input', { bubbles: true })); if (ac) { ac.items = ac.items.filter(x => x.fn && 0); acShow(); } }
document.addEventListener('input', e => { if (e.target.matches('.ex')) acDraw(e.target); });
document.addEventListener('focusout', e => { if (e.target.matches?.('.ex')) acHide(); });
document.addEventListener('keydown', e => {
  if (!ac || e.target !== ac.i || !ac.items.length) return; const n = ac.items.length;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { ac.at = (ac.at + (e.key === 'ArrowDown' ? 1 : -1) + n + (ac.at < 0 && e.key === 'ArrowUp' ? 1 : 0)) % n; acShow(); } else if (e.key === 'Tab' || (e.key === 'Enter' && ac.at >= 0)) acTake(Math.max(0, ac.at)); else if (e.key === 'Escape') { ac.items = []; acShow(); } else return;
  e.preventDefault(); e.stopImmediatePropagation();
}, true);
$('#ac').onpointerdown = e => { e.preventDefault(); const b = e.target.closest('[data-j]'); if (b) acTake(+b.dataset.j); };

/* ---------- variables grid ---------- */
const vmsg = {};
function newVar() {
  const a = areaOf('vars'); S.L[a].closed = false; S.L[a].on = 'vars'; let n = 1; while (named().has('var' + n)) n++; const b = snapFile(); touch(b); const id = uid(); file().vars.push({ id, name: 'var' + n, expr: '10 mm', note: '' }); drawLayout(); all();
  const i = P.vars.el.querySelector(`[data-c="name|${id}"]`); i?.scrollIntoView({ block: 'nearest' }); i?.focus(); i?.select(); step('vars');
}
function drawVars() {
  const E = ENV(), a = document.activeElement; if (P.vars.el.contains(a) && a.matches('input') && a.value !== a.defaultValue) return; // someone is mid-word: their own change will redraw this
  const key = P.vars.el.contains(a) ? a.dataset.c : null, scroll = P.vars.el.parentNode?.scrollTop, inp = (c, v, l, x = '') => `<input type="text" data-c="${c}" value="${esc(v)}" aria-label="${l}" ${x}>`;
  const row = (id, n, src, self, note, isVar) => { let res, bad = vmsg[id] || ''; if (!bad) try { res = Expr.show(isVar ? Expr.calc(src, E, [self]) : { v: Expr.length(src, E, [self]), L: 1, A: 0 }); } catch (x) { bad = x.message; } const u = usesOf(self).length;
    return `<tr class="${bad ? 'bad' : ''}"><td>${inp('name|' + id, n, 'Name')}</td><td>${inp('expr|' + id, src, 'Value', `class="ex" data-self="${esc(self)}" ${isVar ? 'data-grid="var"' : ''}`)}</td><td class="res">${esc(bad || res)}</td><td>${u ? `<button data-use="${esc(self)}">${u} place${u > 1 ? 's' : ''}</button>` : '<span class="dimmed">Not used</span>'}</td><td>${isVar ? inp('note|' + id, note, 'Note', 'placeholder="Add a note"') : `<span class="dimmed">${esc(note)}</span>`}</td><td>${isVar ? `<button data-rm="${id}" aria-label="Delete ${esc(n)}">✕</button>` : ''}</td></tr>`; };
  const dims = doc().feats.flatMap(f => f.type === 'sketch' ? dimKeys(f).map(k => row(f.id + '|' + k, f.nm[k], f.e[k], f.nm[k], `${f.name}, ${wordOf(f, k)}`, false)) : []);
  P.vars.el.innerHTML = `<table><thead><tr><th>Name</th><th>Value</th><th>Result</th><th>Used in</th><th>Note</th><th></th></tr></thead><tbody>${file().vars.map(v => row(v.id, v.name, v.expr, v.name, v.note, true)).join('')}<tr><td colspan="6"><button id="addv">+ New variable</button></td></tr>${dims.length ? `<tr class="cap"><td colspan="6">Dimensions in ${esc(doc().name)}</td></tr>${dims.join('')}` : ''}</tbody></table>`;
  if (P.vars.el.parentNode) P.vars.el.parentNode.scrollTop = scroll; if (key) { const i = [...P.vars.el.querySelectorAll('[data-c]')].find(i => i.dataset.c === key); i?.focus(); i?.select(); }
}
P.vars.el.onchange = e => {
  const c = e.target.dataset.c; if (!c) return; const [what, id, k] = c.split('|'), v = e.target.value.trim(), f = k && feat(id), o = f || file().vars.find(x => x.id === id), b = snapFile(), key = k ? id + '|' + k : id; if (!o) return; delete vmsg[key];
  if (what === 'name') { const old = f ? f.nm[k] : o.name; if (v === old) return; const no = nameTaken(v); if (no) { vmsg[key] = `${no} Still called ${old}.`; setTimeout(() => { drawVars(); setTimeout(() => { delete vmsg[key]; }, 0); }); return; } if (f) f.nm[k] = v; else o.name = v; renameVar(old, v); }
  else if (what === 'note') o.note = v; else { if (f) f.e[k] = v; else o.expr = v; step('vars'); }
  touch(b); setTimeout(all);
};
P.vars.el.onclick = e => {
  const t = e.target; if (t.closest('#addv')) return newVar();
  const rm = t.closest('[data-rm]'), us = t.closest('[data-use]');
  if (rm) { const v = file().vars.find(v => v.id === rm.dataset.rm), u = usesOf(v.name), go = () => { touch(snapFile()); file().vars = file().vars.filter(x => x !== v); all(); say(`Deleted ${v.name}. Ctrl Z brings it back.`); }; if (!u.length) return go(); const r = rm.getBoundingClientRect(); return popup(r.left - 240, r.top - 90, [{ n: `Delete ${v.name} anyway`, i: 'del', f: go }, { n: 'Keep it', f: () => {} }], { cap: `Used by ${where(u)}. Those keep their current size but will show a problem.` }); }
  if (us) { giveWay(); const n = us.dataset.use, u = usesOf(n); sel = [...new Set(u.filter(x => x.d === doc()).map(x => x.f))].map(f => ({ t: 'feat', id: f.id, label: f.name })); want = null; msg = `${n} is used by ${where(u)}.`; all(); }
};
const where = u => [...u].sort((a, b) => (b.d === doc()) - (a.d === doc())).map(x => x.v ? x.v.name : `${x.f.name}${x.d === doc() ? '' : ' in ' + x.d.name}`).filter((x, i, a) => a.indexOf(x) === i).join(', ');

/* ---------- material panel ---------- */
// A face, an edge or a step that is selected stands for its whole part.
const matParts = () => { const ids = new Set(sel.map(s => s.t === 'part' ? s.id : s.t === 'feat' ? feat(s.id)?.part : item(s)?.part)); return doc().parts.filter(p => ids.has(p.id)); };
const usedBy = m => file().docs.flatMap(d => d.parts.filter(p => (p.mat || 'plain') === m.id));
const count = n => `${n} ${n === 1 ? 'part' : 'parts'}`;
const freeMat = base => { let n = 1, name = base; while (mats().some(x => x.name === name)) name = `${base} ${++n}`; return name; };
const addMat = (ps, m, base) => { const c = { ...m, id: `own-${Date.now()}`, name: freeMat(base) }; file().mats.push(c); ps.forEach(p => { p.mat = c.id; }); return c; };
const oneMat = ps => { const ms = ps.map(p => matOf(p.id)); return ms.every(m => m.id === ms[0].id) ? ms[0] : null; };
// The table of all materials. Its rows only move after a click on a head, or when the tab is opened again. New ones go on top.
const M = { by: 'used', turned: false, order: null, find: '', at: null };
const baseOf = m => m.group === 'Custom' ? LIB.find(x => x.id === (m.base ?? m.finish)) : null;
function matOrder() {
  const key = { name: m => m.name, family: m => m.group, base: m => baseOf(m)?.name || '', used: m => usedBy(m).length }[M.by], own = m => m.group === 'Custom' ? 0 : 1, turn = M.turned ? -1 : 1;
  return mats().sort((a, b) => (M.by === 'base' ? own(a) - own(b) : 0) || turn * (M.by === 'used' ? key(b) - key(a) : key(a).localeCompare(key(b))) || own(a) - own(b) || a.name.localeCompare(b.name)).map(m => m.id);
}
P.material.el.innerHTML = '<div class="top"><input type="text" placeholder="Search materials" aria-label="Search the table"><button data-new>+ New material</button><span class="say"></span></div><table></table>';
function drawMat() {
  const all = mats(), ps = matParts(), words = s => s.toLowerCase().split(/[\s,-]+/).filter(Boolean), ask = words(M.find);
  M.order ??= matOrder(); const made = all.filter(m => !M.order.includes(m.id)).reverse(), rows = [...made, ...M.order.map(id => all.find(m => m.id === id)).filter(Boolean)].filter(m => { const has = words(`${m.name} ${m.group} ${m.words}`); return ask.every(a => has.some(h => h.startsWith(a))); });
  P.material.el.querySelector('.say').textContent = ps.length ? `${count(ps.length)} selected` : 'Select parts first, to give them a material.';
  const head = (k, n) => `<th aria-sort="${M.by !== k ? 'none' : (k === 'used') !== M.turned ? 'descending' : 'ascending'}"><button data-sort="${k}">${n}${M.by === k ? ((k === 'used') !== M.turned ? ' ↓' : ' ↑') : ''}</button></th>`;
  const row = m => { const b = baseOf(m), n = usedBy(m).length, sw = c => b ? `<input type="color" data-m="${c}" value="${c === 'shaded' ? m.shaded || m.color : m.color}" aria-label="${c === 'shaded' ? 'Simple' : 'Realistic'} color of ${esc(m.name)}">` : `<i style="background:${m.color}"></i>`; return `<tr data-i="${m.id}" class="${M.at === m.id ? 'on' : ''}"><td><span class="nm"><img src="${swatch(m)}" alt="">${b ? `<input type="text" data-m="name" value="${esc(m.name)}" aria-label="Name of ${esc(m.name)}">` : esc(m.name)}</span></td><td class="dimmed">${m.group}</td><td>${b ? `<button class="matbtn" data-base aria-haspopup="dialog"><img src="${swatch(b)}" alt=""><span>${esc(b.name)}</span></button>` : ''}</td><td>${sw('shaded')}</td><td>${sw('color')}</td><td>${n ? `<button data-uses>${count(n)}</button>` : ''}</td><td>${ps.length ? `<button class="apply" data-apply>Apply to ${count(ps.length)}</button>` : ''}</td><td><button data-menu aria-label="Menu of ${esc(m.name)}">⋯</button></td></tr>`; };
  P.material.el.querySelector('table').innerHTML = `<thead><tr>${head('name', 'Material')}${head('family', 'Family')}${head('base', 'Base')}<th>Simple</th><th>Realistic</th>${head('used', 'Used by')}<th></th><th></th></tr></thead><tbody>${rows.map(row).join('')}</tbody>`;
}
const pickFor = btn => { const ps = matParts(), m = oneMat(ps); matGrid(btn, m?.id, mats(), () => addMat(ps, { base: 'plain', color: LIB[0].color }, 'Custom material'), id => { ps.forEach(p => { p.mat = id; }); }); };
// All the materials by kind, with a search, in a popup that closes once one is picked. For a base, only those that are built in.
function matGrid(btn, now, list, custom, pick) {
  const p = $('#pop'), r = btn.getBoundingClientRect(), wide = 5; popup(r.left, r.bottom + 4, [], { w: 420 });
  p.innerHTML = `<div class="find"><input type="text" placeholder="Search materials" aria-label="Search materials">${custom ? '<button data-new>+ Custom material</button>' : ''}</div><div class="kinds"></div>`;
  const find = p.querySelector('input'), box = p.querySelector('.kinds'), words = t => t.toLowerCase().split(/[\s,-]+/).filter(Boolean);
  const draw = () => {
    const ask = words(find.value), found = list.filter(x => { const has = words(`${x.name} ${x.words}`); return ask.every(a => has.some(h => h.startsWith(a))); });
    box.innerHTML = [...new Set(found.map(x => x.group))].map(g => `<h4>${g}</h4><div class="sw">${found.filter(x => x.group === g).map(x => `<button data-i="${x.id}" class="${x.id === now ? 'on' : ''}" aria-pressed="${x.id === now}"><img src="${swatch(x)}" alt=""><span>${esc(x.name)}</span></button>`).join('')}</div>`).join('') || '<div class="cap">No material fits that.</div>';
  };
  draw(); find.oninput = draw;
  const q = p.getBoundingClientRect(); p.style.left = Math.max(6, Math.min(r.left, innerWidth - q.width - 6)) + 'px'; p.style.top = (r.bottom + q.height + 10 > innerHeight ? Math.max(6, r.top - q.height - 4) : r.bottom + 4) + 'px'; box.querySelector('.on')?.scrollIntoView({ block: 'center' }); find.focus({ preventScroll: true });
  const give = id => { closePop(); if (id === now) return; touch(snapFile()); pick(id); step('mat'); all(); };
  p.onclick = e => { const b = e.target.closest('[data-i]'); if (b) return give(b.dataset.i); if (!e.target.closest('[data-new]')) return; closePop(); touch(snapFile()); custom(); step('mat'); all(); };
  p.onkeydown = e => {
    const at = document.activeElement, rows = [...box.querySelectorAll('.sw')].flatMap(g => { const b = [...g.children]; return b.filter((_, i) => i % wide === 0).map((_, i) => b.slice(i * wide, (i + 1) * wide)); }), bs = rows.flat();
    if (at === find) { if (e.key === 'Enter' && find.value.trim() && bs[0]) { e.preventDefault(); e.stopPropagation(); return give(bs[0].dataset.i); } if (e.key === 'ArrowDown') { e.preventDefault(); e.stopPropagation(); (box.querySelector('.on') || bs[0])?.focus(); } return; }
    if (!bs.includes(at)) return; const side = { ArrowLeft: -1, ArrowRight: 1 }[e.key], up = { ArrowUp: -1, ArrowDown: 1 }[e.key]; if (!side && !up) return; e.preventDefault(); e.stopPropagation();
    if (side) return bs[bs.indexOf(at) + side]?.focus(); const y = rows.findIndex(w => w.includes(at)), to = rows[y + up]; if (to) to[Math.min(rows[y].indexOf(at), to.length - 1)].focus(); else if (up < 0) find.focus();
  };
}
let matB = null; const rowMat = e => file().mats.find(x => x.id === e.target.closest('[data-i]')?.dataset.i);
P.material.el.oninput = e => { const k = e.target.dataset.m; if (!k) { M.find = e.target.value; return drawMat(); } if (k === 'name') return; matB ??= snapFile(); rowMat(e)[k] = e.target.value; paint(); };
P.material.el.onchange = e => { const k = e.target.dataset.m, own = rowMat(e); if (!k) return; const b = matB || snapFile(); matB = null; if (k === 'name') { const n = e.target.value.trim(); if (!n) return drawMat(); own.name = n; } touch(b); e.target.blur(); all(); };
const matDel = (m, x, y) => { const u = usedBy(m), go = () => { touch(snapFile()); u.forEach(p => { p.mat = 'plain'; }); file().mats = file().mats.filter(o => o.id !== m.id); all(); }; if (!u.length) return go(); popup(x, y, [{ n: `Delete ${m.name}`, i: 'del', f: go }, { n: 'Keep it', f: () => {} }], { cap: `${u.map(p => p.name).join(', ')} ${u.length === 1 ? 'gets' : 'get'} Plain instead.` }); };
const nameMat = c => { M.at = c.id; M.find = P.material.el.querySelector('.top input').value = ''; all(); const i = P.material.el.querySelector(`[data-i="${c.id}"] [data-m=name]`); i?.focus(); i?.select(); };
function matMenu(m, x, y) {
  const own = file().mats.find(o => o.id === m.id); M.at = m.id; drawMat();
  const copy = ps => { touch(snapFile()); const { id, name, ...more } = own || { base: m.id, color: m.color }; nameMat(addMat(ps, more, m.name.replace(/ \d+$/, ''))); };
  popup(x, y, !own ? [{ n: 'Copy to customize', f: () => copy([]) }] : [{ n: 'Rename', i: 'rename', f: () => nameMat(own) }, { n: 'Make a separate copy', f: () => copy(matParts().filter(p => p.mat === m.id)) }, ...(own.shaded ? [{ n: 'Same color for Simple', f: () => { touch(snapFile()); delete own.shaded; all(); } }] : []), '-', { n: 'Delete', i: 'del', f: () => matDel(own, x, y) }]);
}
P.material.el.onclick = e => {
  const t = e.target, s = t.closest('[data-sort]')?.dataset.sort; if (s) { M.turned = M.by === s && !M.turned; M.by = s; M.order = null; return drawMat(); }
  if (t.closest('[data-new]')) { touch(snapFile()); return nameMat(addMat([], { base: 'plain', color: LIB[0].color }, 'Custom material')); }
  const m = mats().find(x => x.id === t.closest('[data-i]')?.dataset.i), own = rowMat(e), ps = matParts(), b = t.closest('button'); if (!m) return;
  if (!b) { if (t.closest('input')) return; M.at = m.id; return drawMat(); }
  if ('base' in b.dataset) matGrid(b, own.base ?? own.finish, LIB, null, id => { own.base = id; });
  if ('uses' in b.dataset) { sel = doc().parts.filter(p => (p.mat || 'plain') === m.id).map(p => ({ t: 'part', id: p.id, label: p.name })); all(); }
  if ('apply' in b.dataset) { touch(snapFile()); ps.forEach(p => { p.mat = m.id; }); step('mat'); all(); }
  if ('menu' in b.dataset) { const r = b.getBoundingClientRect(); matMenu(m, r.left, r.bottom + 4); }
};
P.material.el.oncontextmenu = e => { const m = mats().find(x => x.id === e.target.closest('[data-i]')?.dataset.i); if (!m) return; e.preventDefault(); matMenu(m, e.clientX, e.clientY); };

/* ---------- editing panel ---------- */
const opt = (l, v) => l.map(o => `<option ${o === v ? 'selected' : ''}>${o}</option>`).join('');
const num = (id, n, f, k) => { const e = f.e?.[k] ?? String(r3(f[k])); return `<label class="f"><span>${n}</span><span class="num"><input id="${id}" class="ex ${f.bad?.[k] ? 'bad' : ''}" type="text" autocomplete="off" value="${esc(e)}"> <span class="res">${isNaN(e) ? '= ' + r3(f[k]) : ''} mm</span></span></label>`; };
// The edges of a fillet. Those with the same words are one row with how many there are, which unfolds.
const wordsOf = e => `${e.kind === 'v' ? 'Corner' : 'Top'} of ${feat(e.ext)?.name || ''}`;
function edgeList(f) {
  const groups = new Map(); f.edges.forEach((e, i) => { const w = wordsOf(e); groups.set(w, [...(groups.get(w) || []), i]); });
  const row = (is, text, name, more = '') => `<span class="edge">${more || `<i>${text}</i>`}<button data-x="${is}" aria-label="Remove ${name}">✕</button></span>`;
  const list = [...groups].map(([w, is]) => { const t = esc(w); if (is.length < 2) return row(is, t, t); const open = edit.open?.has(w);
    return row(is, t, `all ${is.length}: ${t}`, `<button class="fold" data-fold="${t}" aria-expanded="${!!open}">${open ? '▾' : '▸'} ${t} ×${is.length}</button>`) + (open ? `<div class="kids">${is.map((i, n) => row([i], `Edge ${n + 1}`, `${t}, Edge ${n + 1}`)).join('')}</div>` : ''); }).join('');
  return `<div class="edges"><span>Edges</span><div class="chips">${list}<div class="want">${f.edges.length ? 'Click to add more' : 'Click edges in the model'}</div></div></div>`;
}
function panel() {
  const f = editing(), p = $('#edit'), ins = f?.type === 'sketch'; if (!ins) $('#backb').hidden = true; if (!f) { selPanel(); return p.hidden = true; } let b = '';
  if (f.type === 'sketch') { const fr = free(f), hs = f.host && feat(f.host.ext); b = `<div class="f"><span>Plane</span><span>${hs ? `${f.host.face === 'top' ? (hs.op === 'Remove' ? 'Floor' : 'Top') : 'Side'} of ${esc(hs.name)}` : (f.host?.base || 'xy').toUpperCase() + ' plane'}</span></div><div class="f"><span>Still free</span><span id="free">${!f.shape ? 'Draw a shape first' : fr.length ? fr.join(', ') : 'Nothing, fully defined'}</span></div>` + (f.shape && !drawing ? listCons(f) : ''); }
  else if (f.type === 'extrude') { const s = feat(f.sketch); b = `<div class="f"><span>Profile</span><span>${esc(s.name)}</span></div><label class="f"><span>Operation</span><select id="xop">${opt(s.host?.ext ? ['Add', 'Remove', 'New part'] : ['Add'], f.op)}</select></label>` + num('xd', 'Distance', f, 'depth'); }
  else if (f.type === 'fillet') b = num('fr', 'Radius', f, 'r') + edgeList(f);
  else if (f.type === 'combine') { const n = id => esc(doc().parts.find(p => p.id === id)?.name || ''); b = `<div class="f"><span>Stays</span><span>${n(f.part)}</span></div><div class="f"><span>With</span><span>${f.others.map(n).join(', ')}</span></div><label class="f"><span>Keep the used parts too</span><input type="checkbox" id="keep" ${f.keep ? 'checked' : ''}></label>`; }
  else if (f.type === 'array') {
    const tick = (k, n) => `<label class="f tick"><input type="checkbox" data-tick="${k}" ${f[k] ? 'checked' : ''}>${n}</label>`, go = (v, n) => `<button data-both="${v}" aria-pressed="${f.both === !!v}">${n}</button>`;
    b = `<div class="f"><span>Repeat</span><span>${esc(feat(f.of)?.name || '')}</span></div><label class="f"><span>Along</span><select id="ax">${opt(['X', 'Y'], f.axis)}</select></label><label class="f"><span>Count</span><input id="an" type="number" min="1" max="50" value="${f.count}"></label><p class="odd" ${trouble(f) ? '' : 'hidden'}>${ODD}</p>`
      + num('ad', f.whole ? f.both ? 'End to end' : 'To the last' : 'Distance', f, 'dist') + `<div class="f go"><span>Copies go</span><span class="two" role="group" aria-label="Copies go">${go(0, 'One way')}${go(1, 'Both ways')}</span></div>` + tick('whole', f.both ? 'Measure from end to end' : 'Measure to the last copy') + (f.both ? '' : tick('back', 'Go the opposite way'));
  }
  else b = `<label class="f"><span>Type</span><select id="mk">${opt(['Fixed', 'Hinge', 'Slider'], f.kind)}</select></label><div class="f"><span>Connects</span><span>${esc(f.on)}</span></div>`;
  p.setAttribute('aria-label', f.name); p.classList.toggle('wide', f.type === 'fillet'); p.innerHTML = `<header>${esc(f.name)}<button class="shut" id="no" aria-label="Close" title="Close (Esc)">✕</button></header>${b}`; p.hidden = false; placePanel(); selPanel();
}
const FIELD = { xd: 'depth', fr: 'r', ad: 'dist' };
function settle() { // turn whatever is typed into a stored formula before accepting the step
  const f = editing(), i = $('#edit').querySelector('.ex'); if (!i || !f) return true;
  try { const q = readField(i.value); (f.e ??= {})[FIELD[i.id]] = useField(q); return true; } catch (x) { say(x.message); i.classList.add('bad'); i.focus(); return false; }
}
function syncPanel() { const f = editing(), i = $('#xd'); if (f?.type === 'extrude' && i && document.activeElement !== i) i.value = f.e.depth; }
function placePanel() {
  const p = $('#edit'); if (p.hidden) return; if (edit?.at) return movePanel(edit.at.x, edit.at.y); const row = edit && $(`.row[data-f="${edit.id}"]`), v = $('#view').getBoundingClientRect(), q = p.getBoundingClientRect(); let x = v.right - q.width - 10, y = v.top + 50;
  if (row && row.offsetParent) { const area = row.closest('.area'), a = area.getBoundingClientRect(), r = row.getBoundingClientRect(); y = clamp(r.top - 2, a.top, a.bottom); x = area.id === 'left' ? a.right + 8 : area.id === 'right' ? a.left - q.width - 8 : r.left + 180; if (area.id === 'bottom') y = a.top - q.height - 8; }
  y = clamp(y, 6, innerHeight - q.height - 6); const n = $('#nav').getBoundingClientRect(); // keep clear of the view cube
  if (x < n.right && x + q.width > n.left && y < n.bottom && y + q.height > n.top) { if (edit?.cam && n.bottom + 4 + q.height < v.bottom) y = n.bottom + 4; else if (n.left - q.width - 8 > v.left + 4) x = n.left - q.width - 8; else y = n.bottom + 4; }
  const k = $('#backb').getBoundingClientRect(); if (k.width && x < k.right && x + q.width > k.left && y < k.bottom && y + q.height > k.top) y = k.bottom + 6; // and of Back to sketch
  movePanel(x, y);
}
function movePanel(x, y) { const p = $('#edit'), q = p.getBoundingClientRect(); p.style.left = Math.max(6, Math.min(x, innerWidth - q.width - 6)) + 'px'; p.style.top = Math.max(6, Math.min(y, innerHeight - q.height - 6)) + 'px'; placeSel(); }
{ // drag the panel by its title bar; it stays put until this step is finished. Double-click sends it back.
  const p = $('#edit'); let g = null; const end = () => { g = null; p.classList.remove('moving'); };
  p.addEventListener('pointerdown', e => { if (e.button || !edit || !e.target.closest('header') || e.target.closest('button')) return; const q = p.getBoundingClientRect(); g = { x: e.clientX - q.left, y: e.clientY - q.top, sx: e.clientX, sy: e.clientY }; p.setPointerCapture(e.pointerId); });
  p.addEventListener('pointermove', e => { if (!g || !edit) return; if (!g.on && Math.hypot(e.clientX - g.sx, e.clientY - g.sy) < 4) return; g.on = true; p.classList.add('moving'); movePanel(e.clientX - g.x, e.clientY - g.y); const q = p.getBoundingClientRect(); edit.at = { x: q.left, y: q.top }; });
  p.addEventListener('pointerup', end); p.addEventListener('lostpointercapture', end);
  p.addEventListener('dblclick', e => { if (edit && !e.target.closest('button') && e.clientY - p.getBoundingClientRect().top < 36) { edit.at = null; placePanel(); } });
}
$('#edit').onclick = e => { const x = e.target.closest('[data-x]'), dr = e.target.closest('[data-drop]'), fx = e.target.closest('[data-fix]'); const bo = e.target.closest('[data-both]'); if (bo) { const f = editing(); settle(); f.both = bo.dataset.both === '1'; if (f.both && f.count % 2 === 0) f.count++; all(); return $(`#edit [data-both="${bo.dataset.both}"]`).focus(); } if (dr) return drop(editing(), dr.dataset.drop); if (fx) return swap(fx.dataset.fix); const cr = e.target.closest('[data-con]'); if (cr) { conSel = conSel === cr.dataset.con ? null : cr.dataset.con; msg = ''; hint(); syncRows(); dirty = true; return; } const fo = e.target.closest('[data-fold]'); if (fo) { const w = fo.dataset.fold, o = edit.open ??= new Set(); if (!o.delete(w)) o.add(w); panel(); return [...$('#edit').querySelectorAll('[data-fold]')].find(b => b.dataset.fold === w)?.focus(); } if (e.target.closest('#no')) giveWay(); else if (x && settle()) { const gone = x.dataset.x.split(',').map(Number), f = editing(); f.edges = f.edges.filter((_, i) => !gone.includes(i)); all(); } };
$('#edit').onpointerover = e => heatCon(e.target.closest('[data-con]')?.dataset.con || null); $('#edit').onpointerleave = () => heatCon(null);
$('#edit').oninput = e => { const f = editing(), k = FIELD[e.target.id]; if (e.target.id === 'an') { f.count = clamp(Math.round(+e.target.value) || 1, 1, 50); $('#edit .odd').hidden = !trouble(f); rebuild(); return drawSteps(); } if (!k) return; try { const q = readField(e.target.value); (f.e ??= {})[k] = q.make ? String(r3(q.v)) : q.src; rebuild(); const x = e.target.parentNode.querySelector('.res'); x.textContent = (isNaN(e.target.value) ? '= ' + r3(q.v) : '') + ' mm'; } catch {} };
$('#edit').onchange = e => { const f = editing(), tick = e.target.dataset.tick; if (tick) { settle(); f[tick] = e.target.checked; all(); $(`#edit [data-tick="${tick}"]`).focus(); } if (e.target.id === 'ax') { f.axis = e.target.value; all(); } if (e.target.id === 'xop') { settle(); setOp(f, e.target.value); all(); } if (e.target.id === 'mk') f.kind = e.target.value; if (e.target.id === 'keep') { f.keep = e.target.checked; all(); } };

/* ---------- popups, menus, search, pies ---------- */
function popup(x, y, items, o = {}) {
  const p = $('#pop'); let fs = []; p.onkeydown = null; p.style.width = o.w ? o.w + 'px' : ''; p.innerHTML = (o.cap ? `<div class="cap">${esc(o.cap)}</div>` : '') + (o.find ? `<input id="pq" type="text" placeholder="${o.find}" aria-label="${o.find}">` : '') + items.map(i => i === '-' ? '<hr>' : i.cap ? `<div class="cap">${esc(i.cap)}</div>` : i.slide ? `<div class="sl"><label><span>${esc(i.slide)}</span><input type="range" min="10" max="100" step="5" value="${S.edgeOp * 100}"></label></div>` : i.pick ? `<div class="sl"><label><span>${esc(i.pick)}</span><select>${i.from.map(k => `<option${k === i.now ? ' selected' : ''}>${esc(k)}</option>`).join('')}</select></label></div>` : (fs.push(i), `<div class="mr"><button class="m ${i.stub ? 'stub' : ''}" ${i.off ? 'disabled' : ''} ${i.tip ? `title="${esc(i.tip)}"` : ''} ${i.a ? `data-act="${i.a}"` : `data-n="${fs.length - 1}"`}>${i.i ? ic(i.i) : ''}<span>${esc(i.n)}</span><kbd>${esc(i.k || '')}</kbd>${o.keep ? `<kbd class="tick">${i.on ? '✓' : ''}</kbd>` : i.on ? '<kbd class="tick">✓</kbd>' : ''}</button>${i.more ? `<button class="more" data-more="${fs.length - 1}" aria-label="Options for ${esc(i.n)}">⋯</button>` : ''}</div>`)).join('');
  p.hidden = false; const q = p.getBoundingClientRect(); p.style.left = clamp(x, 6, innerWidth - q.width - 6) + 'px'; p.style.top = clamp(y, 6, innerHeight - q.height - 6) + 'px';
  p.onclick = e => { const mo = e.target.closest('[data-more]'); if (mo) { const q = mo.getBoundingClientRect(); return fs[mo.dataset.more].more(q.left, q.bottom); } const b = e.target.closest('[data-n]'); if (b) { closePop(); fs[b.dataset.n].f(); if (o.keep) { o.keep(); p.querySelector(`[data-n="${b.dataset.n}"]`)?.focus(); } } };
  const s = p.querySelector('#pq'); if (s) { s.oninput = () => p.querySelectorAll('.m').forEach(b => { b.parentNode.hidden = !b.textContent.toLowerCase().includes(s.value.toLowerCase()) && !b.textContent.includes('New document'); }); s.onkeydown = e => { if (e.key === 'Enter') [...p.querySelectorAll('.m')].find(b => !b.parentNode.hidden)?.click(); }; s.focus(); }
}
function closePop() { $('#pop').hidden = true; $$('#menus .on').forEach(b => b.classList.remove('on')); }
addEventListener('pointerdown', e => { if (!e.target.closest('#pop,#menus,#docbtn,.matbtn,[data-v=options]')) closePop(); if (!e.target.closest('#find')) $('#find').hidden = true; hideCard(); }, true);
const MENUS = [...new Set(A.filter(a => a.menu).map(a => a.menu))].sort((a, b) => ['File', 'Edit', 'View', 'Create', 'Modify', 'Assemble', 'Inspect'].indexOf(a) - ['File', 'Edit', 'View', 'Create', 'Modify', 'Assemble', 'Inspect'].indexOf(b));
$('#menus').innerHTML = MENUS.map(m => `<button data-menu="${m}" aria-haspopup="true">${m}</button>`).join('');
function menu(b) {
  closePop(); const m = b.dataset.menu, out = []; let last = false, shape; for (const a of A) { if (a === '-') { if (last) out.push('-'); continue; } last = a.menu === m; if (last && a.shape && a.shape !== shape) out.push({ cap: shape = a.shape }); if (last) out.push({ n: a.name + (a.stub ? '' : ''), i: a.icon || a.id, a: a.id, k: a.key, stub: a.stub || why(a.id) }); } if (out[out.length - 1] === '-') out.pop();
  const r = b.getBoundingClientRect(); popup(r.left, r.bottom + 2, out); b.classList.add('on');
}
$('#menus').onclick = e => { const b = e.target.closest('button'); if (b) b.classList.contains('on') ? closePop() : menu(b); };
$('#menus').onpointerover = e => { const b = e.target.closest('button'); if (b && $('#menus .on') && !b.classList.contains('on')) menu(b); };
let hi = 0, hits = [];
$('#findb').onclick = () => search();
function search() { closePop(); hideCard(); $('#find').hidden = false; const q = $('#q'); q.value = ''; hi = 0; q.focus(); drawHits(); }
function drawHits() {
  const q = $('#q').value.trim().toLowerCase(), all = A.filter(a => a.id), rec = q ? [] : S.recent.map(act);
  hits = q ? all.filter(a => a.name.toLowerCase().includes(q)).sort((a, b) => a.name.toLowerCase().indexOf(q) - b.name.toLowerCase().indexOf(q)) : [...rec, ...all.filter(a => !rec.includes(a))]; hi = clamp(hi, 0, Math.max(0, hits.length - 1));
  $('#hits').innerHTML = hits.map((a, i) => (!q && i === 0 && rec.length ? '<p>Recent</p>' : '') + (!q && i === rec.length ? '<p>Everything</p>' : '') + `<button data-h="${i}" class="${i === hi ? 'on' : ''} ${a.stub || why(a.id) ? 'grey' : ''}">${ic(a.icon || a.id)}<span>${esc(a.name)}</span> <small>${esc(why(a.id) || a.menu || a.where)}</small><kbd>${esc(a.key || '')}</kbd></button>`).join('') || '<p>No action has that name.</p>';
  $('#hits .on')?.scrollIntoView({ block: 'nearest' });
}
const fire = i => { const a = hits[i]; $('#find').hidden = true; over.focus(); if (a) { step('search'); run(a.id); } };
$('#q').oninput = () => { hi = 0; drawHits(); };
$('#q').onkeydown = e => { e.stopPropagation(); if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); hi += e.key === 'ArrowDown' ? 1 : -1; drawHits(); } if (e.key === 'Enter') { e.preventDefault(); fire(hi); } if (e.key === 'Escape') { $('#find').hidden = true; over.focus(); } };
$('#hits').onclick = e => { const b = e.target.closest('[data-h]'); if (b) fire(+b.dataset.h); };
let pie = null;
const PIES = { z: { t: 'Shading', o: [['wire', 'Wireframe', 'wire'], ['edges', 'Shaded with edges', 'edges'], ['preview', 'Realistic', 'preview'], ['shaded', 'Shaded', 'shaded']], cur: k => S.shade === k, f: k => { S.shade = k; } } };
const DIR = [[-1, 0, 4], [1, 0, 6], [0, 1, 2], [0, -1, 8]]; // left, right, bottom, top: positions never change
function openPie(k) {
  closePop(); hideCard(); const x = clamp(lastX || innerWidth / 2, 200, Math.max(200, innerWidth - 200)), y = clamp(lastY || innerHeight / 2, 100, innerHeight - 100), d = PIES[k], rx = Math.min(140, innerWidth * .27);
  pie = { d, x, y, i: -1 }; $('#pie').hidden = false; $('#pie').innerHTML = `<div class="t" style="left:${x}px;top:${y}px">${d.t}</div><div class="c" style="left:${x}px;top:${y}px"></div>` + d.o.map((o, i) => `<button data-i="${i}" class="${d.cur(o[0]) ? 'cur' : ''}" style="left:${x + DIR[i][0] * rx}px;top:${y + DIR[i][1] * 78}px">${ic(o[2])}${o[1]}<kbd>${DIR[i][2]}</kbd></button>`).join('');
}
function shutPie(i) { if (pie && i >= 0) { pie.d.f(pie.d.o[i][0]); drawView(); paint(); drawMat(); } pie = null; $('#pie').hidden = true; }
$('#pie').onpointermove = e => { if (!pie) return; const dx = e.clientX - pie.x, dy = e.clientY - pie.y; pie.i = Math.hypot(dx, dy) < 24 ? -1 : Math.abs(dx) > Math.abs(dy) * 1.2 ? (dx < 0 ? 0 : 1) : dy > 0 ? 2 : 3; $$('#pie button').forEach((b, i) => b.classList.toggle('on', i === pie.i)); };
$('#pie').onpointerdown = e => { e.preventDefault(); const b = e.target.closest('button'); shutPie(b ? +b.dataset.i : pie.i); };

/* ---------- viewport controls ---------- */
const toggle = k => { S[k] = !S[k]; drawView(); paint(); };
function drawView() {
  const b = (id, i, n, tip, on, key = '') => `<button data-v="${id}" aria-label="${n}" aria-pressed="${!!on}" data-tip="${tip}" data-key="${key}" class="${on ? 'on' : ''}">${ic(i)}</button>`;
  $('#viewbar').innerHTML = `<div>${b('snapOn', 'snap', 'Snapping', 'Pulls new points to corners, midpoints, centers, edges and the grid. Hold Ctrl to flip it for a moment.', S.snapOn)}</div>
  <div>${b('xray', 'xray', 'X-ray', 'See and select edges through the part.', S.xray, 'Alt Z')}${[['wire', 'Wireframe', 'Only the edges.'], ['shaded', 'Shaded', 'Surfaces without edge lines.'], ['edges', 'Shaded with edges', 'Surfaces with crisp edge lines.'], ['preview', 'Realistic', 'Shows materials, reflections and shadows.']].map(o => b('sh-' + o[0], o[0], o[1], o[2], S.shade === o[0], 'Z')).join('')}<button data-v="options" class="chev" aria-label="View options" data-tip="The rest of how the view looks."></button></div>`;
}
$('#viewbar').onclick = e => {
  const v = e.target.closest('[data-v]')?.dataset.v; if (!v) return; hideCard(); if (v.startsWith('sh-')) { S.shade = v.slice(3); drawView(); drawMat(); return paint(); }
  if (v === 'options') return $('#pop').hidden ? viewOptions() : closePop(); toggle(v);
};
function viewOptions() { // stays open while you change things, and never changes the mode
  const r = $('[data-v=options]').getBoundingClientRect(), show = (n, k) => ({ n, i: k, on: S[k], f: () => toggle(k) });
  popup(r.right - 256, r.bottom + 6, [{ cap: 'Camera' }, { n: 'Reset view', i: 'home', k: 'H', f: goHome }, { n: 'Zoom to fit', i: 'part', k: 'Home', f: () => zoomTo(false) }, { n: 'Orthographic', i: 'ortho', k: '5', on: S.ortho || autoO, f: flipOrtho }, '-', { cap: 'Section' }, ...[['Section view', 'section'], ['Edit section', 'section'], ['Flip section', 'mirror']].map(([n, i]) => ({ n, i, off: true, tip: 'Not built in this mockup.' })), '-', { cap: 'Show' }, show('Grid', 'grid'), { n: 'Axes', i: 'axes', on: axesOn(), f: () => { flipAxes(); viewOptions(); } }, '-', { cap: 'Shaded with edges' }, { slide: 'Opacity' }, '-', { cap: 'Realistic' }, { pick: 'Light', from: Object.keys(LIGHT), now: S.light.k }, '-', { n: 'Take snapshot', i: 'snapshot', f: () => setTimeout(openShot) }], { w: 256, keep: viewOptions });
  $('#pop .sl input').oninput = e => { S.edgeOp = e.target.value / 100; paint(); };
  $('#pop .sl select').onchange = e => { S.light.k = e.target.value; paint(); };
}
const shots = []; // the pictures that were "saved", to count up
function openShot() { // only its toolbar, as there is no path tracing here
  closePop(); S.shade = 'preview'; drawView(); paint(); const b = $('#shot'); b.hidden = false;
  b.innerHTML = '<label>Samples <select>' + [16, 64, 256, 1024].map(n => `<option ${n === 64 ? 'selected' : ''}>${n}</option>`).join('') + '</select></label><label><input type="checkbox" checked> Denoise</label><button class="go">Start</button><button aria-label="Close snapshot" title="Close snapshot (Esc)">✕</button>';
  const [go, x] = b.querySelectorAll('button'); go.onclick = () => { say("This mockup doesn't make the picture."); const s = document.createElement('button'); s.textContent = 'Save picture…'; s.style.cssText = 'padding:0 8px;color:var(--ink)'; s.onclick = saveShot; go.replaceWith(s); b.prepend('Done'); s.focus(); }; x.onclick = () => b.hidden = true; b.onkeydown = e => { if (e.key === 'Escape') { e.stopPropagation(); b.hidden = true; } }; go.focus();
}
function saveShot() { // in the app it has the folders too, as Save as
  const w = $('#shotsave'), last = shots.at(-1)?.replace(/\.\w+$/, '') ?? `${file().name}-0`, [, base, n] = /^(.+)-(\d+)$/.exec(last) ?? [0, last, 1];
  const has = t => shots.some(s => s.replace(/\.\w+$/, '').toLowerCase() === t.toLowerCase()); let k = +n + 1; while (has(`${base}-${k}`)) k++;
  w.innerHTML = `<p>In Documents / demo</p><ul>${shots.map(s => `<li>${esc(s)}</li>`).join('') || '<li>There are no pictures in here.</li>'}</ul><div><output></output><label>File name <input type="text" value="${esc(`${base}-${k}`)}"></label><select aria-label="Type"><option value="png">PNG</option><option value="jpg">JPEG</option><option value="webp">WebP</option></select><button class="go">Save</button></div>`;
  w.hidden = false; const q = w.querySelector('input'), t = w.querySelector('select'), close = () => { w.hidden = true; over.focus(); };
  q.select(); w.onkeydown = e => { e.stopPropagation(); if (e.key === 'Escape') close(); };
  w.onsubmit = e => { e.preventDefault(); const f = `${q.value.trim()}.${t.value}`, out = w.querySelector('output'); if (!q.value.trim()) return out.textContent = 'Type a name.'; if (shots.some(s => s.toLowerCase() === f.toLowerCase())) return out.textContent = "There's already a file with this name."; shots.push(f); close(); say(`Saved as ${f}. This mockup doesn't really store files.`); };
}
function drawTop() { $('#fname').innerHTML = `<span>demo / </span>${esc(file().name)}${S.dirty ? '<i title="Unsaved changes" aria-label="Unsaved changes"></i>' : ''}`; }
function hint() {
  const f = editing(); let t = msg; if (!t && want) t = want.msg;
  if (!t && f && conSel && tool === 'select') { const i = conInfo(f, conSel); t = i && (i.built ? `${i.n}, built into the rectangle.` : `${isDim(f, conSel) && con(f, conSel)?.t !== 'coin' && f.e?.[conSel] !== undefined ? 'Dimension' : i.n} selected. Press Delete to remove it.`); }
  if (!t && f) t = { sketch: drawing ? (f.shape === 'rect' ? 'Click the opposite corner.' : 'Click to set the radius.') : tool === 'rect' ? 'Click the first corner.' : tool === 'circle' ? 'Click the center.' : IS_PICK.has(tool) ? PICK[tool][picks.length ? 1 : 0] : !f.shape ? 'Pick Rectangle or Circle to start drawing.' : free(f).length ? 'Blue parts can still move. Drag them, or tie them to the origin' + (f.host?.ext ? ' or the face.' : '.') : 'Fully defined. Press Enter to close it.', extrude: 'Drag the orange arrow, or type a distance.', fillet: f.edges?.length ? 'Click more edges, or change the radius.' : 'Click the edges you want to round.', mate: '' }[f.type];
  if (!t && sel.length) t = sel.length > 1 ? `${sel.length} selected` : sel[0].label; $('#hint').textContent = t || '';
}

/* ---------- layout ---------- */
function drawLayout() {
  for (const a of ['left', 'right', 'bottom']) {
    const L = S.L[a], n = $('#' + a);
    n.classList.toggle('closed', !!L.closed); n.style[a === 'bottom' ? 'height' : 'width'] = L.size + 'px'; n.style[a === 'bottom' ? 'width' : 'height'] = '';
    const tabs = document.createElement('div'); tabs.className = 'tabs'; tabs.innerHTML = L.tabs.map(t => `<button data-tab="${t}" class="${!L.closed && L.on === t ? 'on' : ''}">${P[t].name}</button>`).join('') + `<button class="fold" aria-label="${L.closed ? 'Open' : 'Collapse'} this area">${{ left: '«»', right: '»«', bottom: '⌄⌃' }[a][L.closed ? 1 : 0]}</button>`;
    const kids = [tabs]; if (!L.closed) { const b = document.createElement('div'); b.className = 'pbody'; b.append(P[L.on].el); kids.push(b); } n.replaceChildren(...kids);
  }
  size();
}
const narrow = () => { if (innerWidth < 620) { S.L.bottom.closed = true; S.L.left.closed = innerWidth < 480; S.L.left.size = 150; S.L.right.closed = true; } else if (innerWidth < 860) { S.L.left.size = 158; S.L.right.size = Math.min(S.L.right.size, 220); } };
const areaOf = t => ['left', 'right', 'bottom'].find(a => S.L[a].tabs.includes(t));
for (const a of ['left', 'right', 'bottom']) {
  const n = $('#' + a);
  n.addEventListener('click', e => { const L = S.L[a], t = e.target.closest('[data-tab]'); if (e.target.closest('.fold')) L.closed = !L.closed; else if (t) { L.on = t.dataset.tab; L.closed = false; if (L.on === 'material') { M.order = null; drawMat(); } } else return; drawLayout(); });
}
$$('.grip').forEach(g => { g.onpointerdown = e => { const a = g.dataset.area, L = S.L[a], s = L.size, x = e.clientX, y = e.clientY; if (L.closed) return; g.setPointerCapture(e.pointerId); g.onpointermove = m => { const v = a === 'left' ? m.clientX - x : a === 'right' ? x - m.clientX : y - m.clientY; L.size = clamp(s + v, 130, (a === 'bottom' ? innerHeight : innerWidth) * .6); $('#' + a).style[a === 'bottom' ? 'height' : 'width'] = L.size + 'px'; size(); }; g.onpointerup = () => { g.onpointermove = null; }; }; });
const resetPanels = () => { S.L = clone(LAY); narrow(); drawLayout(); };

/* ---------- mockup strip ---------- */
const STEPS = [['plane', 'Press S and pick a plane'], ['face', 'Click a flat face'], ['sketch', 'Press R and draw'], ['drag', 'Drag a blue corner'], ['tie', 'Dimension it to a corner'], ['icon', 'Click a constraint icon'], ['draw', 'Close the sketch'], ['extrude', 'Extrude it'], ['fillet', 'Round an edge'], ['cube', 'Click the view cube'], ['vars', 'Change a variable'], ['mat', 'Pick a material'], ['search', 'Press Space']];
function drawLab() { $('#steps').innerHTML = STEPS.map(s => `<li class="${S.steps[s[0]] ? 'done' : ''}">${s[1]}</li>`).join(''); }
$('#reset').onclick = () => { edit = null; sel = []; want = null; msg = ''; tool = 'select'; drawing = drag = null; H = { u: [], r: [] }; autoO = false; Object.assign(S, { file: seed(), dirty: false, steps: {}, L: clone(LAY), pins: clone(PINS), recent: [], shut: {}, shade: 'edges', edgeOp: 1, xray: false, grid: true, eyes: {}, foldO: true, foldP: false, foldS: false, foldC: false, only: '', mark: null, sketches: true, snapOn: true, ortho: false, light: { k: 'Studio', rot: 0, bright: 1 } }); narrow(); cam = { ...HOME, t: HOME.t.clone() }; anim = null; everything(); };

/* ---------- keyboard ---------- */
let pieKey = null;
addEventListener('keydown', e => {
  const typing = e.target.matches?.('input,select'), dg = e.code?.match(/^(?:Digit|Numpad)(\d)$/)?.[1], k = dg && !e.shiftKey ? dg : e.code === 'NumpadDecimal' ? '.' : e.key.toLowerCase(), panelField = typing && e.target.closest('#p-vars,#p-material');
  if (k === 'control' && !flip) { flip = true; }
  if (panelField) { if (k === 'enter') e.target.blur(); if (k === 'escape') { if (e.target.dataset.c) e.target.value = e.target.defaultValue; e.target.blur(); } return; }
  if (pie) { const n = DIR.findIndex(d => String(d[2]) === k); if (n >= 0) shutPie(n); if (k === 'escape') shutPie(-1); e.preventDefault(); return; }
  if (k === 'escape') { if (!$('#pop').hidden) return closePop(); if (drawing) { S.file = edit.u.pop(); drawing = null; mark = null; return all(); } if (picks.length || placing) { clearPick(); msg = ''; hint(); dirty = true; return; } if (tool !== 'select') { tool = 'select'; clearPick(); mark = null; msg = ''; return all(); } if (conSel) { conSel = null; msg = ''; hint(); syncRows(); dirty = true; return; } if (edit) return giveWay(); if (!want && !sel.length && leaveCam()) return; want = null; sel = []; msg = ''; return all(); }
  if (k === 'enter' && edit && !e.target.matches?.('button') && !drawing) { e.preventDefault(); return commit(); }
  if (typing) return;
  if (k === ' ') { e.preventDefault(); return search(); }
  if ((e.ctrlKey || e.metaKey) && (k === 'z' || k === 'y')) { e.preventDefault(); return run(k === 'y' || e.shiftKey ? 'redo' : 'undo'); }
  if ((e.ctrlKey || e.metaKey) && k === 's') { e.preventDefault(); return run('save'); }
  if (e.ctrlKey && dg && '137'.includes(dg)) { e.preventDefault(); return run({ 1: 'vback', 3: 'vleft', 7: 'vbottom' }[dg]); }
  if ((e.ctrlKey || e.metaKey) && k === 'a') return e.preventDefault(); if (e.ctrlKey || e.metaKey || e.repeat) return; if (e.altKey) { if (k === 'z') { e.preventDefault(); toggle('xray'); } return; }
  if (k === 'z') { pieKey = k; return openPie(k); }
  const O = { 4: [-1, 0], 6: [1, 0], 8: [0, 1], 2: [0, -1] }[k]; if (O) { e.preventDefault(); return turn(goal().yaw + O[0] * Math.PI / 12, goal().pitch + O[1] * Math.PI / 12, false); }
  if (k === 'delete' || k === 'backspace') return run('del'); const a = A.find(a => a.key?.toLowerCase() === k); if (a) { e.preventDefault(); run(a.id); }
});
addEventListener('keyup', e => { if (e.key === 'Control') flip = false; if (e.key === ' ' && e.target.matches?.('button')) e.preventDefault(); if (pie && e.key.toLowerCase() === pieKey && pie.i >= 0) shutPie(pie.i); });

/* ---------- start ---------- */
function all() { rebuild(); drawModel(); drawSteps(); drawActions(); drawVars(); drawCams(); drawMat(); panel(); hint(); drawRead(); drawTop(); }
function everything() { drawLayout(); drawView(); drawLab(); all(); }
let booted = false;
function start(saved) {
  if (booted) return; booted = true; if (saved?.v === 3) { S = { ...S, ...saved }; S.L = tidy(S.L); } else narrow();
  $('#wait').hidden = true; rebuild(); everything();
  new ResizeObserver(size).observe($('#view')); requestAnimationFrame(frameLoop);
}
const hmr = window.claude?.hot; hmr?.snapshot?.(() => edit ? { ...S, file: edit.backup } : S);
if (hmr?.ready) hmr.ready(start); else start(hmr?.data ?? {});
}
