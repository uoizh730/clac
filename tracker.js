'use strict';
// Suit le téléphone dans la pièce avec l'image de la caméra, pour pouvoir tourner autour d'un dessin 3D.
// Les capteurs donnent la rotation. L'image donne le déplacement : on repère des détails de la pièce, et la
// façon dont ils glissent les uns par rapport aux autres dit où est la caméra. Tourne dans un Worker.
//
// Repères : R passe du téléphone à la pièce (9 nombres, par lignes), p est la position du téléphone.
// Un point est vu depuis une image clé `key`, dans la direction `ray`, à l'inverse de distance `rho`.

(() => {
const W = 180, H = 320, CX = W / 2, CY = H / 2;
const LEVELS = 3;          // image entière, demi, quart
const HALF = 4;            // demi-côté des morceaux comparés
const SIDE = 2 * HALF + 1;
const AREA = SIDE * SIDE;
const PIXEL = 0.8;         // précision attendue d'un repérage, en pixels
const SCENE = 1.6;         // distance moyenne de la pièce ; le dessin est à 1
const CELL_X = 10, CELL_Y = 16;

// --- Petits calculs ---------------------------------------------------------

const turn = (R, v) => [
  R[0] * v[0] + R[1] * v[1] + R[2] * v[2], R[3] * v[0] + R[4] * v[1] + R[5] * v[2], R[6] * v[0] + R[7] * v[1] + R[8] * v[2]];
const unturn = (R, v) => [
  R[0] * v[0] + R[3] * v[1] + R[6] * v[2], R[1] * v[0] + R[4] * v[1] + R[7] * v[2], R[2] * v[0] + R[5] * v[1] + R[8] * v[2]];
const times = (A, B) => {
  const C = new Array(9);
  for (let i = 0; i < 3; i += 1) {
    for (let j = 0; j < 3; j += 1) C[i * 3 + j] = A[i * 3] * B[j] + A[i * 3 + 1] * B[3 + j] + A[i * 3 + 2] * B[6 + j];
  }
  return C;
};
const flip = (R) => [R[0], R[3], R[6], R[1], R[4], R[7], R[2], R[5], R[8]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a) => Math.hypot(a[0], a[1], a[2]);
const median = (list) => [...list].sort((a, b) => a - b)[list.length >> 1];

/** Rotation de vecteur w (Rodrigues). */
function spin(w) {
  const angle = norm(w);
  if (angle < 1e-9) return [1, -w[2], w[1], w[2], 1, -w[0], -w[1], w[0], 1];
  const [x, y, z] = w.map((value) => value / angle), c = Math.cos(angle), s = Math.sin(angle), t = 1 - c;
  return [t * x * x + c, t * x * y - s * z, t * x * z + s * y, t * x * y + s * z, t * y * y + c, t * y * z - s * x,
    t * x * z - s * y, t * y * z + s * x, t * z * z + c];
}

/** Résout A x = b, A symétrique de taille n (Cholesky). Renvoie null si c'est impossible. */
function solve(A, b, n) {
  const L = Float64Array.from(A), x = Float64Array.from(b);
  for (let j = 0; j < n; j += 1) {
    for (let i = j; i < n; i += 1) {
      let sum = L[i * n + j];
      for (let k = 0; k < j; k += 1) sum -= L[i * n + k] * L[j * n + k];
      if (i === j) {
        if (sum <= 1e-12) return null;
        L[j * n + j] = Math.sqrt(sum);
      } else L[i * n + j] = sum / L[j * n + j];
    }
  }
  for (let i = 0; i < n; i += 1) {
    for (let k = 0; k < i; k += 1) x[i] -= L[i * n + k] * x[k];
    x[i] /= L[i * n + i];
  }
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let k = i + 1; k < n; k += 1) x[i] -= L[k * n + i] * x[k];
    x[i] /= L[i * n + i];
  }
  return x;
}

// --- Image ------------------------------------------------------------------

function makeLevels(pixels) {
  const raw = new Float32Array(W * H), gray = new Float32Array(W * H);
  for (let i = 0; i < raw.length; i += 1) raw[i] = pixels[i * 4] * 0.3 + pixels[i * 4 + 1] * 0.59 + pixels[i * 4 + 2] * 0.11;
  gray.set(raw);
  for (let y = 1; y < H - 1; y += 1) {
    for (let i = y * W + 1; i < y * W + W - 1; i += 1) {
      gray[i] = (raw[i] * 4 + (raw[i - 1] + raw[i + 1] + raw[i - W] + raw[i + W]) * 2
        + raw[i - W - 1] + raw[i - W + 1] + raw[i + W - 1] + raw[i + W + 1]) / 16;
    }
  }
  const levels = [{ g: gray, w: W, h: H }];
  while (levels.length < LEVELS) {
    const { g, w, h } = levels.at(-1), w2 = w >> 1, h2 = h >> 1, small = new Float32Array(w2 * h2);
    for (let y = 0; y < h2; y += 1) {
      for (let x = 0; x < w2; x += 1) {
        const i = y * 2 * w + x * 2;
        small[y * w2 + x] = (g[i] + g[i + 1] + g[i + w] + g[i + w + 1]) / 4;
      }
    }
    levels.push({ g: small, w: w2, h: h2 });
  }
  return levels;
}

function sample({ g, w, h }, x, y) {
  const ix = Math.floor(x), iy = Math.floor(y);
  if (ix < 0 || iy < 0 || ix >= w - 1 || iy >= h - 1) return -1;
  const u = x - ix, v = y - iy, i = iy * w + ix;
  return (g[i] * (1 - u) + g[i + 1] * u) * (1 - v) + (g[i + w] * (1 - u) + g[i + w + 1] * u) * v;
}
// Le centre d'un pixel de la demi-image tombe entre deux pixels de la grande.
const toLevel = (x, scale) => (x + 0.5) / scale - 0.5;
const fromLevel = (x, scale) => (x + 0.5) * scale - 0.5;

/** Détails faciles à suivre (des coins), bien répartis, dans les cases où on ne suit encore rien. */
function findCorners({ g }, taken) {
  const score = (x, y) => {
    let xx = 0, yy = 0, xy = 0;
    for (let j = -2; j <= 2; j += 1) {
      for (let i = -2; i <= 2; i += 1) {
        const at = (y + j) * W + x + i, dx = g[at + 1] - g[at - 1], dy = g[at + W] - g[at - W];
        xx += dx * dx;
        yy += dy * dy;
        xy += dx * dy;
      }
    }
    return (xx + yy - Math.sqrt((xx - yy) ** 2 + 4 * xy * xy)) / 2;
  };
  const found = [], cw = W / CELL_X, ch = H / CELL_Y;
  for (let cy = 0; cy < CELL_Y; cy += 1) {
    for (let cx = 0; cx < CELL_X; cx += 1) {
      if (taken[cy * CELL_X + cx]) continue;
      let best = 500, at = null;
      for (let y = Math.max(12, Math.ceil(cy * ch)); y < Math.min(H - 12, (cy + 1) * ch); y += 2) {
        for (let x = Math.max(12, Math.ceil(cx * cw)); x < Math.min(W - 12, (cx + 1) * cw); x += 2) {
          const value = score(x, y);
          if (value > best) {
            best = value;
            at = [x, y];
          }
        }
      }
      if (!at) continue;
      for (const [x, y] of [[at[0] - 1, at[1]], [at[0] + 1, at[1]], [at[0], at[1] - 1], [at[0], at[1] + 1]]) {
        const value = score(x, y);
        if (value > best) {
          best = value;
          at = [x, y];
        }
      }
      found.push(at);
    }
  }
  return found;
}

// --- Géométrie --------------------------------------------------------------

const rayOf = (u, v, F) => [(u - CX) / F, (CY - v) / F, -1];

function project({ R, p, F }, X) {
  const q = unturn(R, [X[0] - p[0], X[1] - p[1], X[2] - p[2]]), d = -q[2];
  return d < 0.05 ? null : [CX + q[0] / d * F, CY - q[1] / d * F, d];
}

/** Place d'un point dans la pièce. Sa distance se compte le long de l'axe de l'image clé. */
function placeOf({ key, ray, rho }) {
  const r = turn(key.R, ray);
  return [key.p[0] + r[0] / rho, key.p[1] + r[1] / rho, key.p[2] + r[2] / rho];
}

/** Effet d'un petit déplacement dX du point sur l'image : [du, dv]. */
function slide(q, F, dq) {
  const d = -q[2];
  return [F / d * dq[0] + F * q[0] / (d * d) * dq[2], -F / d * dq[1] - F * q[1] / (d * d) * dq[2]];
}

// --- Retrouver un morceau d'image -------------------------------------------

const model = new Float64Array((SIDE + 2) ** 2);
const gx = new Float64Array(AREA), gy = new Float64Array(AREA), flat = new Float64Array(AREA), seen = new Float64Array(AREA);

/** Déformation du morceau de `point` entre son image clé et `view` : rotation et taille. */
function warpOf({ key, ku, kv, rho }, view) {
  const shifted = (du, dv) => {
    const r = turn(key.R, rayOf(ku + du, kv + dv, key.F));
    return project(view, [key.p[0] + r[0] / rho, key.p[1] + r[1] / rho, key.p[2] + r[2] / rho]);
  };
  const o = shifted(0, 0), a = shifted(4, 0), b = shifted(0, 4);
  if (!o || !a || !b) return null;
  const a11 = (a[0] - o[0]) / 4, a21 = (a[1] - o[1]) / 4, a12 = (b[0] - o[0]) / 4, a22 = (b[1] - o[1]) / 4;
  const det = a11 * a22 - a12 * a21;
  if (det < 0.3 || det > 3.2) return null; // trop différent : un autre point prendra le relais
  return [a22 / det, -a12 / det, -a21 / det, a11 / det];
}

/** Cherche grossièrement le morceau, loin autour de `at`, dans la plus petite image. Renvoie son décalage ou null. */
function searchAround(point, view, at) {
  const warp = warpOf(point, view);
  if (!warp) return null;
  const level = LEVELS - 1, scale = 2 ** level, from = point.key.levels[level], { g, w, h } = view.levels[level];
  const x0 = toLevel(point.ku, scale), y0 = toLevel(point.kv, scale);
  let mean = 0, power = 0;
  for (let j = 0, n = 0; j < SIDE; j += 1) {
    for (let i = 0; i < SIDE; i += 1, n += 1) {
      const dx = i - HALF, dy = j - HALF;
      flat[n] = sample(from, x0 + warp[0] * dx + warp[1] * dy, y0 + warp[2] * dx + warp[3] * dy);
      if (flat[n] < 0) return null;
      mean += flat[n] / AREA;
    }
  }
  for (let n = 0; n < AREA; n += 1) {
    flat[n] -= mean;
    power += flat[n] * flat[n];
  }
  if (power < 400) return null;
  const cx = Math.round(toLevel(at[0], scale)), cy = Math.round(toLevel(at[1], scale)), reach = 13;
  let best = 0.75, gap = null;
  for (let y = Math.max(HALF, cy - reach); y <= Math.min(h - 1 - HALF, cy + reach); y += 1) {
    for (let x = Math.max(HALF, cx - reach); x <= Math.min(w - 1 - HALF, cx + reach); x += 1) {
      let sum = 0, squares = 0, both = 0;
      for (let j = 0, n = 0; j < SIDE; j += 1) {
        for (let i = 0, k = (y + j - HALF) * w + x - HALF; i < SIDE; i += 1, n += 1, k += 1) {
          const value = g[k];
          sum += value;
          squares += value * value;
          both += value * flat[n];
        }
      }
      const like = both / Math.sqrt(power * (squares - sum * sum / AREA) + 1e-9);
      if (like > best) {
        best = like;
        gap = [(x - toLevel(at[0], scale)) * scale, (y - toLevel(at[1], scale)) * scale];
      }
    }
  }
  return gap;
}

/** Cherche le morceau de `point` dans l'image `view`, à partir de [u, v]. Renvoie sa place exacte ou null. */
function match(point, view, guess, far = 28) {
  const { key, ku, kv } = point, warp = warpOf(point, view);
  if (!warp) return null;
  const [b11, b12, b21, b22] = warp;

  let [u, v] = guess, likeness = 0;
  for (let level = LEVELS - 1; level >= 0; level -= 1) {
    const scale = 2 ** level, from = key.levels[level], into = view.levels[level];
    const x0 = toLevel(ku, scale), y0 = toLevel(kv, scale), big = SIDE + 2;
    for (let j = 0; j < big; j += 1) {
      for (let i = 0; i < big; i += 1) {
        const dx = i - HALF - 1, dy = j - HALF - 1;
        const value = sample(from, x0 + b11 * dx + b12 * dy, y0 + b21 * dx + b22 * dy);
        if (value < 0) {
          if (level) { model[0] = -1; break; }
          return null;
        }
        model[j * big + i] = value;
      }
      if (model[0] < 0) break;
    }
    if (model[0] < 0) { model[0] = 0; continue; }
    let mean = 0, mx = 0, my = 0;
    for (let j = 0, n = 0; j < SIDE; j += 1) {
      for (let i = 0; i < SIDE; i += 1, n += 1) {
        const at = (j + 1) * big + i + 1;
        flat[n] = model[at];
        gx[n] = (model[at + 1] - model[at - 1]) / 2;
        gy[n] = (model[at + big] - model[at - big]) / 2;
        mean += flat[n];
        mx += gx[n];
        my += gy[n];
      }
    }
    mean /= AREA;
    mx /= AREA;
    my /= AREA;
    let h11 = 1e-3, h12 = 0, h22 = 1e-3, power = 0;
    for (let n = 0; n < AREA; n += 1) {
      flat[n] -= mean;
      gx[n] -= mx;
      gy[n] -= my;
      h11 += gx[n] * gx[n];
      h12 += gx[n] * gy[n];
      h22 += gy[n] * gy[n];
      power += flat[n] * flat[n];
    }
    const hd = h11 * h22 - h12 * h12;
    if (hd < 1 || power < 60) {
      if (level) continue;
      return null;
    }
    let x = toLevel(u, scale), y = toLevel(v, scale);
    for (let round = 0; round < 10; round += 1) {
      let average = 0;
      for (let j = 0, n = 0; j < SIDE; j += 1) {
        for (let i = 0; i < SIDE; i += 1, n += 1) {
          const value = sample(into, x + i - HALF, y + j - HALF);
          if (value < 0) return null;
          seen[n] = value;
          average += value;
        }
      }
      average /= AREA;
      let e1 = 0, e2 = 0, both = 0, other = 0;
      for (let n = 0; n < AREA; n += 1) {
        const value = seen[n] - average, gap = value - flat[n];
        e1 += gx[n] * gap;
        e2 += gy[n] * gap;
        both += value * flat[n];
        other += value * value;
      }
      likeness = both / Math.sqrt(power * other + 1e-9);
      const dx = (h22 * e1 - h12 * e2) / hd, dy = (h11 * e2 - h12 * e1) / hd;
      x -= dx;
      y -= dy;
      if (Math.abs(dx) + Math.abs(dy) < 0.03) break;
    }
    u = fromLevel(x, scale);
    v = fromLevel(y, scale);
  }
  return likeness > 0.8 && Math.hypot(u - guess[0], v - guess[1]) < far ? [u, v] : null;
}

// --- Ajustement d'ensemble --------------------------------------------------

/**
 * Corrige ensemble la position des images `keys` et la distance des points, pour que tout ce qui a été vu
 * tombe juste. Les `fixed` premières images ne bougent pas. `loose` : force du rappel vers la position actuelle.
 */
function adjust(keys, fixed, rounds, loose) {
  const free = keys.length - fixed, n = free * 6;
  const slot = new Map(keys.map((key, i) => [key, i - fixed]));
  const points = new Map();
  const useful = new Set();
  for (const key of keys.slice(fixed)) for (const point of key.sights.keys()) useful.add(point);
  for (const key of keys) {
    for (const [point, at] of key.sights) {
      if (point.key === key || !useful.has(point) || !slot.has(point.key) || point.dead) continue;
      if (!points.has(point)) points.set(point, []);
      points.get(point).push([key, at]);
    }
  }
  const start = keys.map(({ p, R }) => ({ p, R }));
  for (let round = 0; round < rounds; round += 1) {
    const A = new Float64Array(n * n), b = new Float64Array(n), kept = [];
    for (const [point, sights] of points) {
      const { key, rho } = point, r = turn(key.R, point.ray), arm = r.map((value) => value / rho), X = placeOf(point);
      const anchor = slot.get(key), side = new Map();
      let hh = 0.02 / (rho * rho), hb = 0;
      for (const [view, at] of sights) {
        const Y = [X[0] - view.p[0], X[1] - view.p[1], X[2] - view.p[2]], q = unturn(view.R, Y);
        if (-q[2] < 0.05) continue;
        const d = -q[2], e = [at[0] - CX - q[0] / d * view.F, at[1] - CY + q[1] / d * view.F];
        const miss = Math.hypot(...e), weight = (miss < 2 ? 1 : 2 / miss) / (PIXEL * PIXEL);
        const jr = slide(q, view.F, unturn(view.R, r.map((value) => -value / (rho * rho))));
        const where = [], J = [[], []];
        const add = (index, column, change) => {
          const j = slide(q, view.F, unturn(view.R, change));
          where.push(index * 6 + column);
          J[0].push(j[0]);
          J[1].push(j[1]);
        };
        for (let k = 0; k < 3; k += 1) {
          const unit = [0, 0, 0];
          unit[k] = 1;
          const mine = slot.get(view);
          if (mine >= 0) {
            add(mine, k, unit.map((value) => -value));
            add(mine, 3 + k, cross(Y, unit));
          }
          if (anchor >= 0) {
            add(anchor, k, unit);
            add(anchor, 3 + k, cross(unit, arm));
          }
        }
        hh += weight * (jr[0] * jr[0] + jr[1] * jr[1]);
        hb += weight * (jr[0] * e[0] + jr[1] * e[1]);
        for (let i = 0; i < where.length; i += 1) {
          b[where[i]] += weight * (J[0][i] * e[0] + J[1][i] * e[1]);
          side.set(where[i], (side.get(where[i]) ?? 0) + weight * (J[0][i] * jr[0] + J[1][i] * jr[1]));
          for (let j = 0; j < where.length; j += 1) A[where[i] * n + where[j]] += weight * (J[0][i] * J[0][j] + J[1][i] * J[1][j]);
        }
      }
      const list = [...side];
      for (const [i, value] of list) {
        b[i] -= value * hb / hh;
        for (const [j, other] of list) A[i * n + j] -= value * other / hh;
      }
      kept.push([point, hh, hb, list]);
    }
    for (let i = 0; i < free; i += 1) {
      const key = keys[i + fixed], from = start[i + fixed];
      // Les capteurs connaissent bien la rotation ; la position est presque libre.
      const D = times(key.R, flip(from.R)), drift = [(D[7] - D[5]) / 2, (D[2] - D[6]) / 2, (D[3] - D[1]) / 2];
      for (let k = 0; k < 3; k += 1) {
        const at = i * 6 + k, about = at + 3;
        A[at * n + at] += loose;
        b[at] += loose * (from.p[k] - key.p[k]);
        A[about * n + about] += 1 / key.doubt ** 2;
        b[about] -= drift[k] / key.doubt ** 2;
      }
    }
    const step = solve(A, b, n);
    if (!step) return false;
    for (let i = 0; i < free; i += 1) {
      const key = keys[i + fixed];
      key.p = key.p.map((value, k) => value + step[i * 6 + k]);
      key.R = times(spin([step[i * 6 + 3], step[i * 6 + 4], step[i * 6 + 5]]), key.R);
    }
    for (const [point, hh, hb, side] of kept) {
      let change = hb;
      for (const [i, value] of side) change -= value * step[i];
      point.rho = Math.min(12, Math.max(0.03, Math.min(point.rho * 1.6, Math.max(point.rho * 0.6, point.rho + change / hh))));
      point.spread = Math.min(point.spread, Math.sqrt(1 / hh) * 1.5);
    }
  }
  return true;
}

// --- Suivi ------------------------------------------------------------------

let keys = [];       // images clés { levels, R, p, F, sights: Map(point -> [u, v]) }
let points = [];
let ready = false;   // la pièce est comprise : le déplacement est suivi
let place = [0, 0, 0];
let speed = [0, 0, 0];
let fix = [1, 0, 0, 0, 1, 0, 0, 0, 1]; // écart entre les capteurs et l'image
let lost = 0;
let lastKeyAt = 0;
let toTidy = null;    // dernière image clé, pas encore mise d'accord avec les autres
let before = null;     // { gyro, now } de l'image précédente

function reset() {
  keys = [];
  points = [];
  ready = false;
  place = [0, 0, 0];
  speed = [0, 0, 0];
  fix = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  lost = 0;
  before = toTidy = null;
}

const cellOf = (u, v) => Math.min(CELL_Y - 1, Math.max(0, Math.floor(v / H * CELL_Y))) * CELL_X
  + Math.min(CELL_X - 1, Math.max(0, Math.floor(u / W * CELL_X)));

function addKey(view, sights) {
  const key = { levels: view.levels, R: view.R, p: view.p, F: view.F, doubt: view.doubt, now: view.now, sights: new Map(sights.map(({ point, at }) => [point, at])) };
  const taken = new Uint8Array(CELL_X * CELL_Y);
  for (const { at } of sights) taken[cellOf(...at)] = 1;
  // Distance de départ des nouveaux points : celle des points voisins déjà connus.
  const known = sights.filter(({ point }) => point.spread / point.rho < 0.3).map(({ point, at }) => [at, 1 / project(view, placeOf(point))[2]]);
  const usual = known.length ? median(known.map(([, rho]) => rho)) : 1 / SCENE;
  for (const [u, v] of findCorners(view.levels[0], taken)) {
    const near = known.map(([at, rho]) => [Math.hypot(at[0] - u, at[1] - v), rho]).sort((a, b) => a[0] - b[0]).slice(0, 3);
    const rho = near.length === 3 && near[2][0] < 45 ? median(near.map(([, value]) => value)) : usual;
    const point = { key, ku: u, kv: v, ray: rayOf(u, v, view.F), rho, spread: rho * 0.7, hits: 1, misses: 0, seenAt: view.now };
    points.push(point);
    key.sights.set(point, [u, v]);
  }
  keys.push(key);
  lastKeyAt = view.now;
  return key;
}

/** Première compréhension de la pièce, à partir de deux images prises d'endroits un peu différents. */
function begin(view) {
  const first = keys[0], sights = [];
  for (const point of points) {
    const at = match(point, view, project(view, point.along ?? placeOf(point)) ?? [-99, -99]);
    if (!at) {
      point.misses += 1;
      continue;
    }
    sights.push({ point, at, d0: turn(first.R, point.ray), d1: turn(view.R, rayOf(...at, view.F)) });
  }
  // La prochaine fois on cherche là où le point a été vu, corrigé de la rotation.
  for (const { point, d1 } of sights) point.along = d1;
  if (sights.length < 30) {
    // On regarde ailleurs : on recommence d'ici.
    keys = [];
    points = [];
    addKey(view, []);
    return;
  }
  const angles = sights.map(({ d0, d1 }) => norm(cross(d0, d1)) / (norm(d0) * norm(d1)));
  if (median(angles) < 0.035 || view.doubt > 0.012) return; // pas encore assez bougé, ou ça tourne trop vite

  // Direction du déplacement : perpendiculaire à tous les d0 x d1.
  const lines = sights.map(({ d0, d1 }) => cross(d0, d1).map((value) => value / (norm(d0) * norm(d1))));
  const weights = lines.map(() => 1);
  let t = null, sure = false;
  for (let round = 0; round < 12; round += 1) {
    const M = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    lines.forEach((line, i) => {
      for (let a = 0; a < 3; a += 1) for (let c = 0; c < 3; c += 1) M[a * 3 + c] += weights[i] * line[a] * line[c];
    });
    const trace = M[0] + M[4] + M[8], N = M.map((value, i) => (i % 4 ? 0 : trace) - value);
    t ??= [0.577, 0.577, 0.577];
    for (let k = 0; k < 60; k += 1) {
      t = turn(N, t);
      const size = norm(t);
      t = t.map((value) => value / size);
    }
    const least = dot(t, turn(M, t)), gaps = lines.map((line) => Math.abs(dot(line, t)));
    sure = least < trace * 0.06;
    const limit = Math.max(0.002, median(gaps) * 2);
    gaps.forEach((gap, i) => { weights[i] = gap < limit ? 1 : (limit / gap) ** 2; });
  }
  if (!sure) return;
  const depths = (way) => sights.map(({ point, d0, d1 }) => {
    // Distance le long de d0 où les deux regards se croisent.
    const c = cross(d0, d1), size = dot(c, c), base = t.map((value) => value * way);
    return size < 1e-7 ? 0 : dot(cross(base, d1), c) / size;
  });
  let list = depths(1);
  if (list.filter((z) => z > 0).length < list.length / 2) {
    t = t.map((value) => -value);
    list = depths(1);
  }
  const good = list.filter((z) => z > 0);
  if (good.length < list.length * 0.75) return;
  const scale = SCENE / median(good);
  view.p = t.map((value) => value * scale + 0);
  sights.forEach(({ point }, i) => {
    point.rho = list[i] > 0 ? Math.min(8, Math.max(0.05, 1 / (list[i] * scale))) : 1 / SCENE;
    point.spread = point.rho * 0.3;
  });
  const second = { levels: view.levels, R: view.R, p: view.p, F: view.F, doubt: view.doubt, sights: new Map(sights.map(({ point, at }) => [point, at])) };
  const trial = [first, second];
  if (!adjust(trial, 1, 12, 0.01)) return;
  // On garde seulement ce qui tombe juste.
  const right = sights.filter(({ point, at }) => {
    const seenAt = project(second, placeOf(point));
    return seenAt && Math.hypot(seenAt[0] - at[0], seenAt[1] - at[1]) < 1.5;
  });
  if (right.length < Math.max(24, sights.length * 0.6)) {
    for (const { point } of sights) point.rho = 1 / SCENE;
    return;
  }
  const rescale = SCENE / median(right.map(({ point }) => 1 / point.rho));
  for (const { point } of sights) {
    point.rho /= rescale;
    point.spread = Math.min(point.spread / rescale, point.rho * 0.5);
  }
  const solid = new Set(right.map(({ point }) => point));
  points = points.filter((point) => solid.has(point));
  for (const point of [...first.sights.keys()]) if (!solid.has(point)) first.sights.delete(point);
  view.R = second.R;
  view.p = second.p.map((value) => value * rescale);
  addKey(view, right);
  place = view.p;
  fix = times(view.R, flip(view.gyro));
  ready = true;
}

/** Position et petite correction de rotation qui expliquent le mieux où sont vus les points. */
function locate(view, sights) {
  const known = sights.filter(({ point }) => point.spread / point.rho < 0.35);
  if (known.length < 10) return 0;
  const p0 = view.p, R0 = view.R;
  let inside = 0;
  for (let round = 0; round < 8; round += 1) {
    const A = new Float64Array(36), b = new Float64Array(6);
    inside = 0;
    for (const { point, at } of known) {
      const X = placeOf(point), Y = [X[0] - view.p[0], X[1] - view.p[1], X[2] - view.p[2]], q = unturn(view.R, Y), d = -q[2];
      if (d < 0.05) continue;
      const e = [at[0] - CX - q[0] / d * view.F, at[1] - CY + q[1] / d * view.F];
      const r = turn(point.key.R, point.ray).map((value) => -value / (point.rho * point.rho) * point.spread);
      const a = slide(q, view.F, unturn(view.R, r)), doubt = PIXEL * PIXEL + a[0] * a[0] + a[1] * a[1];
      const cut = (a[0] * e[0] + a[1] * e[1]) / doubt, w = [(e[0] - a[0] * cut), (e[1] - a[1] * cut)];
      const miss = Math.sqrt(Math.max(0, e[0] * w[0] + e[1] * w[1])), limit = round < 3 ? 4 : 2;
      if (miss < 3) inside += 1;
      const weight = (miss < limit ? 1 : (limit / miss) ** 2) / (PIXEL * PIXEL);
      const J = [];
      for (let k = 0; k < 3; k += 1) {
        const unit = [0, 0, 0];
        unit[k] = 1;
        J[k] = slide(q, view.F, unturn(view.R, unit.map((value) => -value)));
        J[k + 3] = slide(q, view.F, unturn(view.R, cross(Y, unit)));
      }
      for (let i = 0; i < 6; i += 1) {
        b[i] += weight * (J[i][0] * w[0] + J[i][1] * w[1]);
        const along = (a[0] * J[i][0] + a[1] * J[i][1]) / doubt;
        const wi = [J[i][0] - a[0] * along, J[i][1] - a[1] * along];
        for (let j = 0; j < 6; j += 1) A[i * 6 + j] += weight * (wi[0] * J[j][0] + wi[1] * J[j][1]);
      }
    }
    const D = times(view.R, flip(R0)), drift = [(D[7] - D[5]) / 2, (D[2] - D[6]) / 2, (D[3] - D[1]) / 2];
    for (let k = 0; k < 3; k += 1) {
      A[k * 7] += 1 / 0.2 ** 2;
      b[k] += (p0[k] - view.p[k]) / 0.2 ** 2;
      A[(k + 3) * 7] += 1 / view.doubt ** 2;
      b[k + 3] -= drift[k] / view.doubt ** 2;
    }
    const step = solve(A, b, 6);
    if (!step) break;
    view.p = view.p.map((value, k) => value + step[k]);
    view.R = times(spin([step[3], step[4], step[5]]), view.R);
  }
  // Après avoir été perdu, il faut être bien plus sûr de soi pour se recaler.
  if (lost > 2 ? inside >= 22 && inside > known.length * 0.65 : inside >= 10 && inside > known.length * 0.5) return inside;
  view.p = p0;
  view.R = R0;
  return 0;
}

/** Précise la distance d'un point d'après l'endroit où il vient d'être vu. */
function refine(point, view, at) {
  const X = placeOf(point), q = unturn(view.R, [X[0] - view.p[0], X[1] - view.p[1], X[2] - view.p[2]]), d = -q[2];
  if (d < 0.05) return false;
  const e = [at[0] - CX - q[0] / d * view.F, at[1] - CY + q[1] / d * view.F];
  const j = slide(q, view.F, unturn(view.R, turn(point.key.R, point.ray).map((value) => -value / (point.rho * point.rho))));
  const jj = j[0] * j[0] + j[1] * j[1], change = jj > 1e-6 ? (j[0] * e[0] + j[1] * e[1]) / jj : 0;
  const aside = Math.hypot(e[0] - j[0] * change, e[1] - j[1] * change);
  if (aside > 3) return false;
  const spread = point.spread * point.spread, doubt = 1.5 * 1.5, part = spread * jj / (doubt + spread * jj);
  point.rho = Math.min(12, Math.max(0.03, point.rho + Math.min(point.rho, Math.max(-point.rho * 0.5, change * part))));
  point.spread = Math.max(point.rho * 0.01, Math.sqrt(spread * (1 - part)));
  return true;
}

function follow(view) {
  // Points qui devraient être à l'image, les plus sûrs d'abord, deux par case au plus.
  const wanted = [], used = new Uint8Array(CELL_X * CELL_Y);
  for (const point of points) {
    const at = project(view, placeOf(point));
    if (at && at[0] > 8 && at[1] > 8 && at[0] < W - 8 && at[1] < H - 8) wanted.push({ point, guess: [at[0], at[1]] });
  }
  // D'abord ceux qu'on suit en ce moment, puis les anciens qu'on pourrait retrouver.
  const worth = ({ point }) => point.hits - point.misses * 2 + (view.now - point.seenAt < 400 ? 100 : 0);
  wanted.sort((a, b) => worth(b) - worth(a));
  const recent = new Set(keys.slice(-10));
  const sights = [];
  let tries = 0;
  for (const one of wanted) {
    const cell = cellOf(...one.guess);
    if (used[cell] > 1 || tries > 190) continue;
    tries += 1;
    const at = match(one.point, view, one.guess);
    if (at) {
      used[cell] += 1;
      sights.push({ point: one.point, at });
    } else if (recent.has(one.point.key)) one.point.misses += 1; // un ancien peut juste être un peu décalé
  }

  const inside = locate(view, sights);
  if (!inside) {
    lost += 1;
    speed = [0, 0, 0];
    return { found: 0 };
  }
  lost = 0;
  const right = sights.filter(({ point, at }) => {
    const ok = refine(point, view, at);
    if (ok) {
      point.hits = Math.min(40, point.hits + 1);
      point.seenAt = view.now;
    } else if (recent.has(point.key)) point.misses += 2;
    return ok;
  });
  points = points.filter((point) => {
    point.dead = point.misses > 12 && point.misses > point.hits;
    return !point.dead;
  });
  speed = view.p.map((value, k) => (value - place[k]) * 0.8);
  if (norm(speed) > 0.25) speed = [0, 0, 0];
  place = view.p;
  fix = times(view.R, flip(view.gyro));

  // Nouvelle image clé quand on a bougé, ou qu'on découvre un coin de la pièce.
  const ahead = turn(view.R, [0, 0, -1]);
  // Une image clé ancienne ne compte que si on y est vraiment rattaché : sinon il faut faire le raccord.
  const tied = (key) => right.reduce((sum, { point }) => sum + key.sights.has(point), 0) > 25;
  const closest = Math.min(...keys.filter((key, i) => i >= keys.length - 10 || tied(key)).map((key) => Math.hypot(...key.p.map((value, k) => value - view.p[k])) / 0.16
    + Math.acos(Math.min(1, dot(ahead, turn(key.R, [0, 0, -1])))) / 0.3));
  const solid = right.filter(({ point }) => point.spread / point.rho < 0.35).length;
  if (view.now - lastKeyAt > 120 && (closest > 1 || (solid < 45 && closest > 0.35))) {
    addKey(view, right);
    toTidy = view;
  }
  return { found: inside };
}

const heading = (key) => turn(key.R, [0, 0, -1]);

/**
 * De retour à un endroit déjà vu, après un tour : la position a un peu dérivé, et les anciens points ne tombent
 * plus tout à fait juste. Retrouve leur décalage commun et les rattache à `last`. Renvoie vrai si c'est fait.
 */
function closeLoop(last) {
  const ahead = heading(last);
  let shown = [], already = 0;
  for (const key of keys.slice(0, -10)) {
    const gap = Math.hypot(...key.p.map((value, k) => value - last.p[k])) + (1 - dot(ahead, heading(key))) * 2;
    if (gap > 1) continue;
    const list = [];
    let known = 0;
    for (const point of key.sights.keys()) {
      if (point.dead || point.spread / point.rho > 0.35) continue;
      if (last.sights.has(point)) {
        known += 1;
        continue;
      }
      const at = project(last, placeOf(point));
      if (at && at[0] > 4 && at[1] > 4 && at[0] < W - 4 && at[1] < H - 4) list.push({ point, at });
    }
    if (list.length > shown.length) {
      shown = list;
      already = known;
    }
  }
  if (shown.length < 14 || already > shown.length) return false;
  const some = shown.filter((_, i) => i % Math.ceil(shown.length / 40) === 0);
  const gaps = [];
  for (const { point, at } of some) {
    const gap = searchAround(point, last, at);
    if (gap) gaps.push({ point, gap });
  }  // Le bon décalage est celui sur lequel le plus de points différents sont d'accord.
  let best = null, votes = 0;
  for (const { gap } of gaps) {
    const agree = gaps.filter((other) => Math.hypot(other.gap[0] - gap[0], other.gap[1] - gap[1]) < 9).length;
    if (agree > votes) {
      votes = agree;
      best = gap;
    }
  }
  if (votes < 8 || votes < some.length * 0.3) return false;
  const tied = [];
  for (const { point, at } of shown) {
    const found = match(point, last, [at[0] + best[0], at[1] + best[1]], 14);
    if (found) tied.push([point, found]);
  }
  if (tied.length < 12) return false;
  for (const [point, found] of tied) {
    last.sights.set(point, found);
    point.misses = 0;
  }
  return true;
}

/** Remet tout d'accord après une nouvelle image clé. À part, pour ne pas retarder la réponse. */
function tidy() {
  if (!toTidy) return;
  const last = keys.at(-1), view = toTidy;
  toTidy = null;
  // Les images clés qui voient les mêmes points que la nouvelle sont corrigées avec elle ; de temps en temps, toutes.
  const anchors = keys.length > 6 ? 2 : 1, looped = closeLoop(last), all = looped || keys.length % 6 === 0;
  const shared = (key) => [...last.sights.keys()].reduce((sum, point) => sum + key.sights.has(point), 0);
  const moving = new Set(all ? keys.slice(anchors) : keys.slice(anchors).map((key) => [key, shared(key)])
    .filter(([, count]) => count > 8).sort((a, b) => b[1] - a[1]).slice(0, 9).map(([key]) => key));
  moving.add(last);
  const still = keys.filter((key) => !moving.has(key));
  adjust([...still, ...moving], still.length, looped ? 6 : all ? 2 : 3, looped ? 4 : 25);
  place = last.p;
  fix = times(last.R, flip(view.gyro));
  if (keys.length > 70) forget();
}

/** Trop d'images clés : on oublie celle qui ressemble le plus à sa voisine. */
function forget() {
  let worst = 1, least = Infinity;
  for (let i = 1; i < keys.length - 8; i += 1) {
    const gap = Math.hypot(...keys[i].p.map((value, k) => value - keys[i - 1].p[k]))
      + Math.acos(Math.min(1, dot(turn(keys[i].R, [0, 0, -1]), turn(keys[i - 1].R, [0, 0, -1]))));
    if (gap < least) {
      least = gap;
      worst = i;
    }
  }
  const [gone] = keys.splice(worst, 1);
  points = points.filter((point) => {
    point.dead ||= point.key === gone;
    return !point.dead;
  });
}

/** `pixels` : image de 180 x 320. `gyro` : rotation donnée par les capteurs. `F` : objectif, en pixels. */
function track(pixels, gyro, F, now, tuned) {
  const R = times(fix, gyro);
  const turned = before ? Math.acos(Math.min(1, dot(turn(gyro, [0, 0, -1]), turn(before.gyro, [0, 0, -1])))) / Math.max(1, now - before.now) : 0;
  before = { gyro, now };
  const view = {
    levels: makeLevels(pixels), gyro, R, F, now, doubt: Math.min(0.04, 0.004 + turned * 20),
    p: ready ? place.map((value, k) => value + speed[k]) : [0, 0, 0],
  };
  // Perdu : on essaie tour à tour les endroits déjà visités d'où on regardait dans la même direction.
  if (lost > 3) {
    const ahead = turn(R, [0, 0, -1]);
    const known = keys.filter((key) => dot(ahead, turn(key.R, [0, 0, -1])) > 0.8);
    if (known.length) view.p = known[lost % known.length].p;
  }
  let found = 0;
  if (!keys.length) {
    if (tuned) addKey(view, []);
  } else if (!ready) begin(view);
  else ({ found } = follow(view));
  if (ready && !found) view.p = place;
  return { R: view.R, p: view.p, fix, now, ready, found, keys: keys.length, points: points.length, since: keys[0]?.now };
}

self.Tracker = { W, H, track, tidy, reset };
if (typeof document !== 'undefined') return;

const canvas = new OffscreenCanvas(W, H), c = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
self.onmessage = ({ data: { image, gyro, F, now, tuned, restart } }) => {
  if (restart) {
    reset();
    return;
  }
  try {
    c.drawImage(image, 0, 0, W, H);
    image.close();
    self.postMessage(track(c.getImageData(0, 0, W, H).data, gyro, F, now, tuned));
    tidy();
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
};
})();
