'use strict';
// Suit un visage sur chaque image de la caméra. La recherche (vision.js) est lente : elle répond
// pour une image déjà passée. Ici on mesure de combien la zone a bougé depuis, sur une image minuscule : le filtre
// tombe juste sur l'image du moment, et la caméra s'affiche toujours à pleine vitesse.

const TINY_W = 72, TINY_H = 128, TINY = 1080 / TINY_W;
const STAY = { x: 0, y: 0, a: 0, b: 0 }; // déplacement, agrandissement, rotation
let tinyCtx = null, smallCtx = null;
let seenFrames = []; // { time, facing, levels } : les dernières images, la plus récente à la fin
let seeCost = 0;     // ms pour lire une petite image
let seeNext = 0;     // pas de nouvelle lecture avant : lire ne doit jamais prendre plus d'un quart du temps

/** Image en gris, et la même deux fois plus petite. */
function grayLevels(data, w, h) {
  const full = new Float32Array(w * h), half = new Float32Array(w * h / 4);
  for (let i = 0; i < full.length; i += 1) full[i] = data[i * 4] * 0.3 + data[i * 4 + 1] * 0.59 + data[i * 4 + 2] * 0.11;
  for (let y = 0, n = 0; y < h; y += 2) {
    for (let x = 0; x < w; x += 2, n += 1) {
      const i = y * w + x;
      half[n] = (full[i] + full[i + 1] + full[i + w] + full[i + w + 1]) / 4;
    }
  }
  return [{ g: full, w, h, scale: 1 }, { g: half, w: w / 2, h: h / 2, scale: 2 }];
}

/** Garde une copie minuscule de l'image affichée. Renvoie null si le téléphone est lent et qu'on saute cette image. */
function seeFrame(paint) {
  const now = performance.now();
  if (seeCost > 6 && now < seeNext) return null;
  tinyCtx ??= makeCanvas(TINY_W, TINY_H).getContext('2d', { alpha: false, willReadFrequently: true });
  tinyCtx.imageSmoothingQuality = 'medium';
  // En deux temps : la puce graphique réduit l'image, on ne relit que la petite. Relire la caméra en grand fait saccader.
  smallCtx ??= makeCanvas(TINY_W * 4, TINY_H * 4).getContext('2d', { alpha: false });
  paint(smallCtx, TINY_W * 4, TINY_H * 4, 1);
  tinyCtx.drawImage(smallCtx.canvas, 0, 0, TINY_W, TINY_H);
  const { data } = tinyCtx.getImageData(0, 0, TINY_W, TINY_H);
  const frame = { time: now, facing: cameraKey(), levels: grayLevels(data, TINY_W, TINY_H) };
  if (seenFrames.at(-1)?.facing !== frame.facing || now - seenFrames.at(-1).time > 500) seenFrames = [];
  seenFrames.push(frame);
  if (seenFrames.length > 40) seenFrames.shift();
  const spent = performance.now() - now;
  seeCost += (spent - seeCost) * (spent > seeCost ? 0.5 : 0.1);
  seeNext = now + seeCost * 4;
  return frame;
}

/** Lit l'image entre deux pixels. Renvoie -1 au dehors. */
function peek({ g, w, h }, x, y) {
  const ix = Math.floor(x), iy = Math.floor(y);
  if (ix < 0 || iy < 0 || ix >= w - 1 || iy >= h - 1) return -1;
  const u = x - ix, v = y - iy, i = iy * w + ix;
  return (g[i] * (1 - u) + g[i + 1] * u) * (1 - v) + (g[i + w] * (1 - u) + g[i + w + 1] * u) * v;
}

/** Zone à suivre, en pixels de 1080 x 1920 : les points où `inside` est vrai, autour de leur centre. */
function makeTrack(frame, left, top, right, bottom, inside) {
  const x0 = Math.max(1, Math.floor(left / TINY)), x1 = Math.min(TINY_W - 2, Math.ceil(right / TINY));
  const y0 = Math.max(1, Math.floor(top / TINY)), y1 = Math.min(TINY_H - 2, Math.ceil(bottom / TINY));
  const step = Math.max(1, Math.floor(Math.sqrt((x1 - x0) * (y1 - y0) / 450)));
  const spots = [];
  for (let y = y0; y <= y1; y += step) {
    for (let x = x0; x <= x1; x += step) if (inside((x + 0.5) * TINY, (y + 0.5) * TINY)) spots.push(x, y);
  }
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  return {
    ref: frame, spots, cx, cy, radius: Math.max(4, Math.hypot(x1 - x0, y1 - y0) / 3),
    move: STAY, speed: { x: 0, y: 0 }, time: frame.time,
  };
}

/** Mouvement de la zone entre `track.ref` et `frame`, cherché à partir de `start`. Renvoie null si c'est illisible. */
function measure(track, frame, start) {
  const { ref, spots, cx, cy, radius } = track;
  if (spots.length < 50) return null;
  const m = { ...start };
  let error = Infinity;
  for (const level of [1, 0]) {
    const from = ref.levels[level], into = frame.levels[level], { scale } = from;
    const size = level ? 3 : 5; // d'abord le déplacement seul, en gros
    for (let round = 0; round < (level ? 5 : 8); round += 1) {
      const A = new Float64Array(25), b = new Float64Array(5);
      let used = 0, misfit = 0;
      for (let k = 0; k < spots.length; k += 2) {
        const dx = spots[k] - cx, dy = spots[k + 1] - cy;
        const x = (cx + m.x + (1 + m.a) * dx - m.b * dy + 0.5) / scale - 0.5;
        const y = (cy + m.y + m.b * dx + (1 + m.a) * dy + 0.5) / scale - 0.5;
        const here = peek(into, x, y), l = peek(into, x - 0.5, y), r = peek(into, x + 0.5, y);
        const u = peek(into, x, y - 0.5), d = peek(into, x, y + 0.5);
        if (here < 0 || l < 0 || r < 0 || u < 0 || d < 0) continue;
        const gap = here - peek(from, (spots[k] + 0.5) / scale - 0.5, (spots[k + 1] + 0.5) / scale - 0.5) - (m.light ?? 0);
        const gx = (r - l) / scale, gy = (d - u) / scale;
        const weight = 1 / (1 + (gap / 18) ** 2); // ce qui ne bouge pas avec la zone compte peu
        const J = [gx, gy, -1, (gx * dx + gy * dy) / radius, (gy * dx - gx * dy) / radius];
        for (let i = 0; i < size; i += 1) {
          b[i] -= weight * J[i] * gap;
          for (let j = 0; j <= i; j += 1) A[i * 5 + j] += weight * J[i] * J[j];
        }
        used += 1;
        misfit += Math.min(40, Math.abs(gap));
      }
      if (used < spots.length * 0.2) return null;
      error = misfit / used;
      for (let i = 0; i < size; i += 1) A[i * 6] += used * (i > 2 ? 1.5 : 0.05); // sans détail visible, on ne bouge pas
      const change = solveSmall(A, b, size);
      if (!change) return null;
      m.x += change[0];
      m.y += change[1];
      m.light = (m.light ?? 0) + change[2];
      if (size > 3) {
        m.a += change[3] / radius;
        m.b += change[4] / radius;
      }
      if (Math.abs(change[0]) + Math.abs(change[1]) < 0.02) break;
    }
  }
  const jump = Math.hypot(m.x - start.x, m.y - start.y);
  return error < 22 && jump < 14 && Math.abs(m.a) < 0.6 && Math.abs(m.b) < 0.7 ? m : null;
}

/** Résout un petit système symétrique (moitié basse remplie, lignes de 5). */
function solveSmall(A, b, n) {
  for (let j = 0; j < n; j += 1) {
    for (let i = j; i < n; i += 1) {
      let sum = A[i * 5 + j];
      for (let k = 0; k < j; k += 1) sum -= A[i * 5 + k] * A[j * 5 + k];
      if (i === j) {
        if (sum <= 1e-9) return null;
        A[i * 6] = Math.sqrt(sum);
      } else A[i * 5 + j] = sum / A[j * 6];
    }
  }
  for (let i = 0; i < n; i += 1) {
    for (let k = 0; k < i; k += 1) b[i] -= A[i * 5 + k] * b[k];
    b[i] /= A[i * 6];
  }
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let k = i + 1; k < n; k += 1) b[i] -= A[k * 5 + i] * b[k];
    b[i] /= A[i * 6];
  }
  return b;
}

/** Amène la zone à l'image suivante. Illisible : elle continue un instant sur sa lancée. */
function advance(track, frame) {
  const wait = Math.min(120, frame.time - track.time);
  if (wait <= 0) return;
  const ahead = { ...track.move, x: track.move.x + track.speed.x * wait, y: track.move.y + track.speed.y * wait };
  const found = measure(track, frame, ahead) ?? measure(track, frame, track.move);
  if (found) {
    const part = 0.6;
    track.speed = {
      x: track.speed.x + ((found.x - track.move.x) / wait - track.speed.x) * part,
      y: track.speed.y + ((found.y - track.move.y) / wait - track.speed.y) * part,
    };
    track.move = found;
  } else {
    track.move = ahead;
    track.speed = { x: track.speed.x * 0.7, y: track.speed.y * 0.7 };
  }
  track.time = frame.time;
}

/** La réponse concerne une image passée : on refait le chemin jusqu'à maintenant. */
function catchUp(track) {
  for (const frame of seenFrames) if (frame.time > track.ref.time) advance(track, frame);
  return track;
}

/** Transformation du moment, en pixels de 1080 x 1920 sans zoom : x' = p x - q y + e, y' = q x + p y + f. */
function motionOf(track) {
  const wait = Math.min(140, Math.max(0, performance.now() - track.time - 12)), { move, speed } = track;
  const p = 1 + move.a, q = move.b, cx = (track.cx + 0.5) * TINY, cy = (track.cy + 0.5) * TINY;
  // L'image du moment a été lue : `wait` ne sert que si on a sauté une image.
  const skip = seenFrames.at(-1)?.time === track.time && performance.now() - track.time < 25 ? 0 : wait;
  return {
    p, q,
    e: cx + (move.x + speed.x * skip) * TINY - p * cx + q * cy,
    f: cy + (move.y + speed.y * skip) * TINY - q * cx - p * cy,
  };
}
const carried = ({ p, q, e, f }, x, y) => ({ x: p * x - q * y + e, y: q * x + p * y + f });
