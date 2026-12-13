// Statistiniai testai rezultatų analizei (be išorinių bibliotekų).

// ln Γ(x), Lanczos aproksimacija.
const LANCZOS = [676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059,
  12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
export function lnGamma(x) {
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - lnGamma(1 - x);
  x -= 1;
  let a = 0.99999999999980993;
  const t = x + 7.5;
  for (let i = 0; i < 8; i++) a += LANCZOS[i] / (x + i + 1);
  return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a);
}

// Reguliarizuota viršutinė nepilnoji gama funkcija Q(a, x).
function gammaQ(a, x) {
  if (x <= 0) return 1;
  if (x < a + 1) {
    let sum = 1 / a, term = sum, ap = a;
    for (let n = 0; n < 1000; n++) { ap += 1; term *= x / ap; sum += term; if (Math.abs(term) < Math.abs(sum) * 1e-15) break; }
    return Math.max(0, 1 - sum * Math.exp(-x + a * Math.log(x) - lnGamma(a)));
  }
  let b = x + 1 - a, c = 1 / 1e-300, d = 1 / b, h = d;
  for (let i = 1; i < 1000; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b; if (Math.abs(d) < 1e-300) d = 1e-300;
    c = b + an / c; if (Math.abs(c) < 1e-300) c = 1e-300;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-15) break;
  }
  return Math.min(1, Math.exp(-x + a * Math.log(x) - lnGamma(a)) * h);
}

export const chi2Sf = (x, df) => (x <= 0 ? 1 : gammaQ(df / 2, x / 2));
// Dvipusė normaliojo skirstinio p reikšmė: P(|Z| > |z|).
export const normalTwoSided = z => gammaQ(0.5, (z * z) / 2);

export const mean = xs => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
export function quantile(xs, q) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b), pos = (s.length - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos);
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
}
export const median = xs => quantile(xs, 0.5);

const sum = xs => xs.reduce((a, b) => a + b, 0);
const rowSums = t => t.map(sum);
const colSums = t => t[0].map((_, j) => sum(t.map(r => r[j])));

export function cramersV(chi2, n, rows, cols) {
  const k = Math.min(rows, cols) - 1;
  return n > 0 && k > 0 ? Math.sqrt(chi2 / (n * k)) : null;
}

// Pirsono χ² priklausomybės testas dažnių lentelei (be Yates pataisos).
export function chiSquare(table) {
  const r = rowSums(table), c = colSums(table), n = sum(r);
  const expected = table.map((row, i) => row.map((_, j) => (r[i] * c[j]) / n));
  let chi2 = 0;
  table.forEach((row, i) => row.forEach((o, j) => { const e = expected[i][j]; if (e > 0) chi2 += ((o - e) ** 2) / e; }));
  const df = (table.length - 1) * (table[0].length - 1);
  const residuals = table.map((row, i) => row.map((o, j) => {
    const e = expected[i][j], v = e * (1 - r[i] / n) * (1 - c[j] / n);
    return v > 0 ? (o - e) / Math.sqrt(v) : 0;
  }));
  const flat = expected.flat();
  return {
    chi2, df, n, p: chi2Sf(chi2, df), expected, residuals,
    v: cramersV(chi2, n, table.length, table[0].length),
    minExpected: Math.min(...flat),
    lowExpectedShare: flat.filter(e => e < 5).length / flat.length
  };
}

// Fišerio tikslusis testas 2×2 lentelei (dvipusis).
export function fisherExact(table) {
  const [[a, b], [c, d]] = table, r1 = a + b, r2 = c + d, c1 = a + c, n = r1 + r2;
  const lf = k => lnGamma(k + 1);
  const logP = x => lf(r1) + lf(r2) + lf(c1) + lf(n - c1) - lf(n) - lf(x) - lf(r1 - x) - lf(c1 - x) - lf(r2 - c1 + x);
  const observed = logP(a);
  let p = 0;
  for (let x = Math.max(0, c1 - r2); x <= Math.min(r1, c1); x++) {
    const lp = logP(x);
    if (lp <= observed + 1e-7) p += Math.exp(lp);
  }
  return Math.min(1, p);
}

// Mann–Whitney U testas (normalioji aproksimacija su ryšių ir tolydumo pataisomis).
export function mannWhitney(x, y) {
  const n1 = x.length, n2 = y.length, N = n1 + n2;
  if (!n1 || !n2) return null;
  const all = [...x.map(v => [v, 0]), ...y.map(v => [v, 1])].sort((a, b) => a[0] - b[0]);
  const ranks = new Array(N);
  let tieTerm = 0;
  for (let i = 0; i < N;) {
    let j = i;
    while (j + 1 < N && all[j + 1][0] === all[i][0]) j++;
    const rank = (i + j + 2) / 2, t = j - i + 1;
    for (let k = i; k <= j; k++) ranks[k] = rank;
    tieTerm += t ** 3 - t;
    i = j + 1;
  }
  const r1 = sum(all.map((v, i) => (v[1] === 0 ? ranks[i] : 0)));
  const u1 = r1 - (n1 * (n1 + 1)) / 2, mu = (n1 * n2) / 2;
  const sigma = Math.sqrt(((n1 * n2) / 12) * (N + 1 - tieTerm / (N * (N - 1))));
  if (!(sigma > 0)) return { u: u1, z: 0, p: 1, r: 0, n1, n2 };
  const diff = u1 - mu, z = (diff - Math.sign(diff) * Math.min(0.5, Math.abs(diff))) / sigma;
  return { u: u1, z, p: normalTwoSided(z), r: Math.abs(z) / Math.sqrt(N), n1, n2 };
}

function invert(m) {
  const n = m.length, a = m.map((row, i) => [...row, ...row.map((_, j) => (i === j ? 1 : 0))]);
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(a[r][col]) > Math.abs(a[piv][col])) piv = r;
    if (Math.abs(a[piv][col]) < 1e-12) return null;
    [a[col], a[piv]] = [a[piv], a[col]];
    const d = a[col][col];
    for (let j = 0; j < 2 * n; j++) a[col][j] /= d;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = a[r][col];
      for (let j = 0; j < 2 * n; j++) a[r][j] -= f * a[col][j];
    }
  }
  return a.map(row => row.slice(n));
}

// Cochrano–Mantelio–Haenszelio bendrosios priklausomybės testas (I×J×K).
// strata – vienodo dydžio dažnių lentelės, po vieną kiekvienam kontrolinio kintamojo lygiui.
export function cmh(strata) {
  const used = strata.filter(t => sum(rowSums(t)) >= 2);
  if (!used.length) return null;
  const I = used[0].length, J = used[0][0].length, dim = (I - 1) * (J - 1);
  const idx = []; for (let i = 0; i < I - 1; i++) for (let j = 0; j < J - 1; j++) idx.push([i, j]);
  const diff = new Array(dim).fill(0), cov = Array.from({ length: dim }, () => new Array(dim).fill(0));
  for (const t of used) {
    const r = rowSums(t), c = colSums(t), n = sum(r);
    idx.forEach(([i, j], a) => {
      diff[a] += t[i][j] - (r[i] * c[j]) / n;
      idx.forEach(([k, l], b) => {
        cov[a][b] += (r[i] * ((i === k ? n : 0) - r[k]) * c[j] * ((j === l ? n : 0) - c[l])) / (n * n * (n - 1));
      });
    });
  }
  const inv = invert(cov);
  if (!inv) return null;
  let q = 0;
  for (let a = 0; a < dim; a++) for (let b = 0; b < dim; b++) q += diff[a] * inv[a][b] * diff[b];
  return { stat: q, df: dim, p: chi2Sf(q, dim), strata: used.length };
}

// Holmo–Bonferronio korekcija.
export function holm(ps) {
  const order = ps.map((p, i) => [p, i]).sort((a, b) => a[0] - b[0]), m = ps.length, out = new Array(m);
  let running = 0;
  order.forEach(([p, i], k) => { running = Math.max(running, Math.min(1, (m - k) * p)); out[i] = running; });
  return out;
}

// Reguliarizuota nepilnoji beta funkcija I_x(a, b) (grandininė trupmena).
function betaCf(a, b, x) {
  const tiny = 1e-300;
  let c = 1, d = 1 - ((a + b) * x) / (a + 1);
  if (Math.abs(d) < tiny) d = tiny;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= 1000; m++) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((a + m2 - 1) * (a + m2));
    d = 1 + aa * d; if (Math.abs(d) < tiny) d = tiny;
    c = 1 + aa / c; if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d; h *= d * c;
    aa = (-(a + m) * (a + b + m) * x) / ((a + m2) * (a + m2 + 1));
    d = 1 + aa * d; if (Math.abs(d) < tiny) d = tiny;
    c = 1 + aa / c; if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-15) break;
  }
  return h;
}
export function betaInc(x, a, b) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const front = Math.exp(lnGamma(a + b) - lnGamma(a) - lnGamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  return x < (a + 1) / (a + b + 2) ? (front * betaCf(a, b, x)) / a : 1 - (front * betaCf(b, a, 1 - x)) / b;
}
// Dvipusė Stjudento t skirstinio p reikšmė ir F skirstinio viršutinė uodega.
export const tTwoSided = (t, df) => (df > 0 && Number.isFinite(t) ? betaInc(df / (df + t * t), df / 2, 0.5) : null);
export const fSf = (f, d1, d2) => (f > 0 && d1 > 0 && d2 > 0 ? betaInc(d2 / (d2 + d1 * f), d2 / 2, d1 / 2) : 1);

export function variance(xs) {
  if (xs.length < 2) return null;
  const m = mean(xs);
  return xs.reduce((s, v) => s + (v - m) ** 2, 0) / (xs.length - 1);
}

// Welch t-testas dviem nepriklausomoms imtims.
export function welchTTest(x, y) {
  if (x.length < 2 || y.length < 2) return null;
  const mx = mean(x), my = mean(y), vx = variance(x), vy = variance(y);
  const se2 = vx / x.length + vy / y.length;
  if (!(se2 > 0)) return { t: 0, df: x.length + y.length - 2, p: mx === my ? 1 : 0, diff: mx - my };
  const t = (mx - my) / Math.sqrt(se2);
  const df = se2 ** 2 / ((vx / x.length) ** 2 / (x.length - 1) + (vy / y.length) ** 2 / (y.length - 1));
  return { t, df, p: tTwoSided(t, df), diff: mx - my };
}

// Vienfaktorinė ANOVA.
export function anova(groups) {
  const gs = groups.filter(g => g.length > 0), all = gs.flat(), N = all.length, k = gs.length;
  if (k < 2 || N - k < 1) return null;
  const grand = mean(all);
  const ssb = gs.reduce((s, g) => s + g.length * (mean(g) - grand) ** 2, 0);
  const ssw = gs.reduce((s, g) => s + g.reduce((a, v) => a + (v - mean(g)) ** 2, 0), 0);
  const df1 = k - 1, df2 = N - k;
  if (!(ssw > 0)) return { f: ssb > 0 ? Infinity : 0, df1, df2, p: ssb > 0 ? 0 : 1 };
  const f = (ssb / df1) / (ssw / df2);
  return { f, df1, df2, p: fSf(f, df1, df2) };
}

// Mažiausių kvadratų regresija: koeficientai, jų standartinės paklaidos ir p reikšmės.
export function ols(X, y) {
  const n = X.length, p = X[0]?.length || 0;
  if (!n || n - p < 1) return null;
  const xtx = Array.from({ length: p }, (_, i) => Array.from({ length: p }, (_, j) => X.reduce((s, r) => s + r[i] * r[j], 0)));
  const inv = invert(xtx);
  if (!inv) return null;
  const xty = Array.from({ length: p }, (_, i) => X.reduce((s, r, k) => s + r[i] * y[k], 0));
  const beta = inv.map(row => row.reduce((s, v, j) => s + v * xty[j], 0));
  const rss = X.reduce((s, r, k) => s + (y[k] - r.reduce((a, v, j) => a + v * beta[j], 0)) ** 2, 0);
  const df = n - p, sigma2 = rss / df;
  const se = inv.map((row, i) => Math.sqrt(Math.max(0, row[i] * sigma2)));
  const pv = beta.map((b, i) => (se[i] > 0 ? tTwoSided(b / se[i], df) : null));
  // Diagnostika: prognozės, liekanos, sverto reikšmės (hat), R², modelio F.
  const fitted = X.map(r => r.reduce((a, v, j) => a + v * beta[j], 0));
  const resid = y.map((v, k) => v - fitted[k]);
  const hat = X.map(r => r.reduce((a, v, i) => a + v * r.reduce((b, w, j) => b + inv[i][j] * w, 0), 0));
  const ym = y.reduce((a, b) => a + b, 0) / n, tss = y.reduce((a, v) => a + (v - ym) ** 2, 0);
  const r2 = tss > 0 ? 1 - rss / tss : null, adjR2 = r2 == null ? null : 1 - (1 - r2) * (n - 1) / df;
  const modelF = p > 1 && rss > 0 ? ((tss - rss) / (p - 1)) / sigma2 : null;
  return { beta, se, p: pv, rss, tss, df, n, k: p, mse: sigma2, rmse: Math.sqrt(sigma2), r2, adjR2,
    modelF, modelP: modelF == null ? null : fSf(Math.max(modelF, 0), p - 1, df), fitted, resid, hat };
}

// F testas įdėtiniams modeliams (ar papildomi nariai reikšmingi).
export function nestedF(full, reduced) {
  if (!full || !reduced) return null;
  const q = full.k - reduced.k;
  if (q < 1 || full.df < 1) return null;
  if (!(full.rss > 0)) return { f: Infinity, df1: q, df2: full.df, p: reduced.rss > 0 ? 0 : 1 };
  const f = ((reduced.rss - full.rss) / q) / (full.rss / full.df);
  return { f, df1: q, df2: full.df, p: fSf(Math.max(f, 0), q, full.df) };
}

// Aprašomoji statistika (kaip PROC MEANS / UNIVARIATE).
export function describe(xs) {
  const v = xs.filter(x => x != null && Number.isFinite(x)), n = v.length;
  if (!n) return { n: 0, mean: null, sd: null, se: null, min: null, max: null, q1: null, median: null, q3: null };
  const sd = n > 1 ? Math.sqrt(variance(v)) : null;
  return { n, mean: mean(v), sd, se: sd == null ? null : sd / Math.sqrt(n), min: Math.min(...v), max: Math.max(...v),
    q1: quantile(v, 0.25), median: quantile(v, 0.5), q3: quantile(v, 0.75) };
}

// Dviejų imčių t testas (kaip PROC TTEST): Pooled, Satterthwaite ir dispersijų lygybės (Folded F) testas.
export function tTestFull(x, y) {
  if (x.length < 2 || y.length < 2) return null;
  const n1 = x.length, n2 = y.length, m1 = mean(x), m2 = mean(y), v1 = variance(x), v2 = variance(y), diff = m1 - m2;
  const dfP = n1 + n2 - 2, sp2 = ((n1 - 1) * v1 + (n2 - 1) * v2) / dfP, seP = Math.sqrt(sp2 * (1 / n1 + 1 / n2));
  const seS = Math.sqrt(v1 / n1 + v2 / n2);
  const dfS = seS > 0 ? seS ** 4 / ((v1 / n1) ** 2 / (n1 - 1) + (v2 / n2) ** 2 / (n2 - 1)) : dfP;
  const tt = (se, df) => { const t = se > 0 ? diff / se : (diff === 0 ? 0 : Infinity); return { t, df, p: se > 0 ? tTwoSided(t, df) : (diff === 0 ? 1 : 0), se }; };
  let folded = null;
  if (v1 > 0 && v2 > 0) {
    const big = v1 >= v2, f = big ? v1 / v2 : v2 / v1, d1 = big ? n1 - 1 : n2 - 1, d2 = big ? n2 - 1 : n1 - 1;
    folded = { f, df1: d1, df2: d2, p: Math.min(1, 2 * fSf(f, d1, d2)) };
  }
  return { diff, sdPooled: Math.sqrt(sp2), pooled: tt(seP, dfP), satterthwaite: tt(seS, dfS), folded };
}

// Vienfaktorinės ANOVA lentelė (Šaltinis, DF, SS, MS, F, Pr > F) ir R².
export function anovaTable(groups) {
  const gs = groups.filter(g => g.length > 0), all = gs.flat(), N = all.length, k = gs.length;
  if (k < 2 || N - k < 1) return null;
  const grand = mean(all);
  const ssb = gs.reduce((s, g) => s + g.length * (mean(g) - grand) ** 2, 0);
  const ssw = gs.reduce((s, g) => s + g.reduce((a, v) => a + (v - mean(g)) ** 2, 0), 0);
  const df1 = k - 1, df2 = N - k, msb = ssb / df1, msw = ssw / df2;
  const f = msw > 0 ? msb / msw : (msb > 0 ? Infinity : 0);
  return { model: { df: df1, ss: ssb, ms: msb }, error: { df: df2, ss: ssw, ms: msw }, total: { df: N - 1, ss: ssb + ssw },
    f, p: msw > 0 ? fSf(f, df1, df2) : (msb > 0 ? 0 : 1), r2: ssb + ssw > 0 ? ssb / (ssb + ssw) : null, rmse: Math.sqrt(msw) };
}

// Standartinio normaliojo skirstinio kvantilis (Acklam aproksimacija) – Q-Q grafikams.
export function normalQuantile(p) {
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  const pl = 0.02425;
  if (p < pl) { const q = Math.sqrt(-2 * Math.log(p)); return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1); }
  if (p > 1 - pl) { const q = Math.sqrt(-2 * Math.log(1 - p)); return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1); }
  const q = p - 0.5, r = q * q;
  return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}
