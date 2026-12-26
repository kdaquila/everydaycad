// Formulas for number fields. Values carry their units as powers of length (L) and angle (A),
// so "a length plus an angle" can be caught and explained instead of quietly giving nonsense.
const Expr = (() => {
  const UNIT = { mm: [1, 1, 0], cm: [10, 1, 0], m: [1000, 1, 0], in: [25.4, 1, 0], deg: [1, 0, 1] };
  const rad = q => q.v * Math.PI / 180, plain = q => !q.L && !q.A;
  const kind = q => plain(q) ? 'a plain number' : q.L === 1 && !q.A ? 'a length' : q.L === 2 && !q.A ? 'an area' : q.L === 3 && !q.A ? 'a volume' : q.A === 1 && !q.L ? 'an angle' : 'a mix of units';
  const fail = m => { throw new Error(m); };
  function same(a, b, verb) { // a plain number takes on the unit of whatever it meets
    if (plain(a)) return { ...b, v: a.v }; if (!plain(b) && (a.L !== b.L || a.A !== b.A)) fail(`You can't ${verb} ${kind(a)} and ${kind(b)}.`); return a;
  }
  const keep = f => ([a]) => ({ ...a, v: f(a.v) }), pickOne = f => a => { let u = a[0]; for (const b of a) u = same(u, b, 'compare'); return { ...u, v: f(...a.map(x => x.v)) }; };
  const trig = f => ([a]) => { if (a.L) fail('This needs an angle, but got ' + kind(a) + '.'); return { v: f(rad(a)), L: 0, A: 0 }; };
  const FN = {
    sqrt: ['Square root', ([a]) => { if (a.v < 0) fail("You can't take the square root of a negative number."); if (a.L % 2 || a.A % 2) fail(`The square root of ${kind(a)} has no meaning here.`); return { v: Math.sqrt(a.v), L: a.L / 2, A: a.A / 2 }; }],
    abs: ['Drops the minus sign', keep(Math.abs)], round: ['Nearest whole number', keep(Math.round)], floor: ['Rounds down', keep(Math.floor)], ceil: ['Rounds up', keep(Math.ceil)],
    min: ['Smallest of several', pickOne(Math.min)], max: ['Largest of several', pickOne(Math.max)],
    sin: ['Sine of an angle in degrees', trig(Math.sin)], cos: ['Cosine of an angle in degrees', trig(Math.cos)], tan: ['Tangent of an angle in degrees', trig(Math.tan)],
  };
  const reserved = n => n in UNIT || Object.hasOwn(FN, n) || n === 'pi';
  function near(a, b) {
    let p = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) { const r = [i]; for (let j = 1; j <= b.length; j++) r[j] = Math.min(p[j] + 1, r[j - 1] + 1, p[j - 1] + (a[i - 1] !== b[j - 1])); p = r; } return p[b.length];
  }
  // env: { get(name) -> formula or undefined, names() -> [] }. stack: names being worked out, to catch loops.
  function calc(src, env, stack = []) {
    const T = [], re = /\s*(?:(\d+\.?\d*|\.\d+)(?:\s*(mm|cm|m|in|deg)\b)?|([A-Za-z_]\w*)|(\S))/y; let m; src = String(src ?? '');
    while (re.lastIndex < src.length && (m = re.exec(src))) T.push(m[1] ? { n: +m[1], u: m[2] } : m[3] ? { id: m[3] } : { op: m[4] });
    if (!T.length) fail('Type a number or a formula.');
    let i = 0; const is = o => T[i]?.op === o;
    const name = n => {
      if (n === 'pi') return { v: Math.PI, L: 0, A: 0 };
      if (stack.includes(n)) { const c = [...stack.slice(stack.indexOf(n)), n]; fail(c.length === 2 ? `${n} can't depend on itself.` : `Going in circles: ${c[0]} depends on ${c.slice(1).join(', which depends on ')}.`); }
      const e = env.get(n); if (e !== undefined) return calc(e, env, [...stack, n]);
      const g = env.names().filter(x => !stack.includes(x)).map(x => [near(n.toLowerCase(), x.toLowerCase()), x]).sort((a, b) => a[0] - b[0])[0]; fail(`There's no variable called ${n}.` + (g && g[0] <= Math.max(1, n.length / 3) ? ` Did you mean ${g[1]}?` : ''));
    };
    const atom = () => {
      const t = T[i++]; if (!t) fail('The formula stops too early.');
      if (t.n !== undefined) { const u = UNIT[t.u]; return { v: t.n * (u ? u[0] : 1), L: u ? u[1] : 0, A: u ? u[2] : 0 }; }
      if (t.id) {
        if (Object.hasOwn(FN, t.id)) { if (!is('(')) fail(`${t.id} needs brackets, like ${t.id}(9).`); i++; const a = []; if (!is(')')) do a.push(sum()); while (is(',') && ++i); if (!is(')')) fail('A closing bracket is missing.'); i++; if (!a.length) fail(`Put something inside ${t.id}( ).`); return FN[t.id][1](a); }
        return name(t.id);
      }
      if (t.op === '(') { const v = sum(); if (!is(')')) fail('A closing bracket is missing.'); i++; return v; }
      fail(`Didn't expect "${t.op}" here.`);
    };
    const sign = () => { if (is('-')) { i++; const q = sign(); return { ...q, v: -q.v }; } if (is('+')) { i++; return sign(); } return pow(); };
    const pow = () => { const a = atom(); if (!is('^')) return a; i++; const b = sign(); if (!plain(b)) fail('A power has to be a plain number.'); return { v: a.v ** b.v, L: a.L * b.v, A: a.A * b.v }; };
    const prod = () => { let a = sign(); while (is('*') || is('/')) { const d = T[i++].op === '/', b = sign(); if (d && !b.v) fail("You can't divide by zero."); a = d ? { v: a.v / b.v, L: a.L - b.L, A: a.A - b.A } : { v: a.v * b.v, L: a.L + b.L, A: a.A + b.A }; } return a; };
    const sum = () => { let a = prod(); while (is('+') || is('-')) { const s = T[i++].op === '-', b = prod(), u = same(a, b, s ? 'subtract' : 'add'); a = { ...u, v: a.v + (s ? -b.v : b.v) }; } return a; };
    const out = sum(); if (i < T.length) { const t = T[i]; fail(t.op ? `Didn't expect "${t.op}" here.` : `Put a sign like + or * before "${t.id ?? t.n}".`); }
    if (!Number.isFinite(out.v)) fail("That doesn't work out to a number."); return out;
  }
  function length(src, env, stack) { const q = calc(src, env, stack); if (!plain(q) && (q.L !== 1 || q.A)) fail(`This needs a length, but the result is ${kind(q)}.`); if (!(q.v > 0)) fail('This has to be more than 0.'); return q.v; }
  const show = q => { const n = +q.v.toFixed(3); return q.A === 1 && !q.L ? n + '°' : plain(q) ? String(n) : q.L >= 1 && q.L <= 3 && !q.A ? n + ' mm' + ['', '', '²', '³'][q.L] : String(n); };
  const token = n => new RegExp(`(?<![\\w.])${n}(?!\\w)`, 'g');
  const uses = (src, n) => token(n).test(String(src)), rename = (src, a, b) => String(src).replace(token(a), b);
  const badName = n => !/^[A-Za-z_]\w*$/.test(n) ? 'Names start with a letter and have no spaces.' : reserved(n) ? `${n} already means something in formulas.` : '';
  return { calc, length, show, uses, rename, badName, FN };
})();
if (typeof module !== 'undefined') module.exports = Expr;
