'use strict';
// Change la voix d'un son déjà enregistré, sans changer sa durée. Tourne à part pour ne pas figer l'écran.

// pitch(f, t, middle) : hauteur voulue en Hz. body : taille de la « bouche », < 1 plus grosse voix.
const semitones = (n) => 2 ** (n / 12);
const wave = (t, hz) => Math.sin(2 * Math.PI * hz * t);
const SCALE = [0, 2, 4, 7, 9]; // gamme pentatonique : toutes les notes vont ensemble

function nearestNote(f) {
  const note = 12 * Math.log2(f / 261.63);
  let best = 0, gap = Infinity;
  for (let octave = -4; octave <= 3; octave += 1) {
    for (const step of SCALE) {
      const candidate = octave * 12 + step;
      if (Math.abs(candidate - note) < gap) { gap = Math.abs(candidate - note); best = candidate; }
    }
  }
  return 261.63 * semitones(best);
}

const VOICES = {
  aigu: { body: 1.22, pitch: (f) => f * semitones(8) },
  grave: { body: 0.82, pitch: (f) => f * semitones(-6) },
  tremblante: {
    body: 1,
    pitch: (f, t) => f * (1 + 0.1 * wave(t, 6.5)),
    after: (x, r) => tremolo(x, r, 6.5, 0.55),
  },
  alien: {
    body: 1.12,
    pitch: (f, t) => f * semitones(3 + 3 * wave(t, 2.7)),
    after: (x, r) => echo(ring(x, r, 75, 0.6), r, 0.045, 0.45),
  },
  autotune: {
    body: 1.03,
    pitch: (f) => nearestNote(f * 1.12),
    after: (x, r) => echo(chorus(filter(x, r, 'high-shelf', 3500, 0.7, 5), r), r, 0.17, 0.2),
  },
  robot: { body: 0.97, pitch: () => 105, after: (x, r) => echo(ring(x, r, 50, 0.3), r, 0.012, 0.55) },
  papy: {
    body: 0.96,
    // Une voix âgée tremble lentement et irrégulièrement, avec du souffle.
    pitch: (f, t) => f * (1.08 + 0.05 * wave(t, 4.7) + 0.03 * wave(t, 7.9) + 0.02 * wave(t, 23)),
    after: (x, r) => tremolo(filter(filter(breath(x, r, 0.3), r, 'high-pass', 280), r, 'low-pass', 3600), r, 4.7, 0.35),
  },
  tonton: {
    body: 0.88,
    // Intonation exagérée, voix dans le nez et qui force.
    pitch: (f, t, middle) => middle * 0.84 * (f / middle) ** 1.6,
    after: (x, r) => drive(filter(filter(x, r, 'peak', 1150, 1.4, 9), r, 'low-pass', 5000), 3),
  },
  bebe: { body: 1.42, pitch: (f, t) => Math.max(330, f * semitones(12)) * (1 + 0.03 * wave(t, 5)) },
  geant: { body: 0.68, pitch: (f) => f * semitones(-11), after: (x, r) => echo(filter(x, r, 'peak', 130, 0.8, 5), r, 0.11, 0.3) },
  talkie: {
    body: 1,
    pitch: (f) => f,
    after: (x, r) => breath(drive(filter(filter(filter(x, r, 'high-pass', 500), r, 'high-pass', 500), r, 'low-pass', 2600), 5), r, 0.06, 0.004),
  },
};

// --- Effets -----------------------------------------------------------------

function filter(x, rate, type, hz, q = 0.707, db = 0) {
  const w = 2 * Math.PI * hz / rate, cos = Math.cos(w), alpha = Math.sin(w) / (2 * q), a = 10 ** (db / 40);
  let b0, b1, b2, a0, a1, a2;
  if (type === 'low-pass') {
    [b0, b1, b2, a0, a1, a2] = [(1 - cos) / 2, 1 - cos, (1 - cos) / 2, 1 + alpha, -2 * cos, 1 - alpha];
  } else if (type === 'high-pass') {
    [b0, b1, b2, a0, a1, a2] = [(1 + cos) / 2, -1 - cos, (1 + cos) / 2, 1 + alpha, -2 * cos, 1 - alpha];
  } else if (type === 'peak') {
    [b0, b1, b2, a0, a1, a2] = [1 + alpha * a, -2 * cos, 1 - alpha * a, 1 + alpha / a, -2 * cos, 1 - alpha / a];
  } else {
    const s = 2 * Math.sqrt(a) * alpha;
    b0 = a * (a + 1 + (a - 1) * cos + s);
    b1 = -2 * a * (a - 1 + (a + 1) * cos);
    b2 = a * (a + 1 + (a - 1) * cos - s);
    a0 = a + 1 - (a - 1) * cos + s;
    a1 = 2 * (a - 1 - (a + 1) * cos);
    a2 = a + 1 - (a - 1) * cos - s;
  }
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i += 1) {
    const y = (b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
    x2 = x1; x1 = x[i]; y2 = y1; y1 = y;
    x[i] = y;
  }
  return x;
}

function tremolo(x, rate, hz, depth) {
  for (let i = 0; i < x.length; i += 1) x[i] *= 1 - depth * (0.5 + 0.5 * wave(i / rate, hz));
  return x;
}

function ring(x, rate, hz, mix) {
  for (let i = 0; i < x.length; i += 1) x[i] *= 1 - mix + mix * 1.4 * wave(i / rate, hz);
  return x;
}

function echo(x, rate, seconds, feedback) {
  const delay = Math.round(seconds * rate);
  for (let i = delay; i < x.length; i += 1) x[i] += x[i - delay] * feedback;
  return x;
}

function chorus(x, rate) {
  const dry = x.slice();
  for (let i = 0; i < x.length; i += 1) {
    const at = i - rate * (0.014 + 0.004 * wave(i / rate, 0.9)), low = Math.floor(at);
    if (low >= 0) x[i] = 0.75 * dry[i] + 0.5 * (dry[low] + (dry[low + 1] - dry[low]) * (at - low));
  }
  return x;
}

function drive(x, amount) {
  const peak = x.reduce((most, value) => Math.max(most, Math.abs(value)), 1e-6);
  for (let i = 0; i < x.length; i += 1) x[i] = Math.tanh(x[i] / peak * amount) * peak;
  return x;
}

/** Ajoute un souffle qui suit le volume de la voix, plus un fond constant éventuel. */
function breath(x, rate, amount, floor = 0) {
  let level = 0, last = 0;
  for (let i = 0; i < x.length; i += 1) {
    level += (Math.abs(x[i]) - level) * (60 / rate);
    const noise = Math.random() * 2 - 1;
    x[i] += (noise - last) * (level * amount + floor);
    last = noise;
  }
  return x;
}

// --- Hauteur de la voix -----------------------------------------------------

const HOP = 0.01;

/** Hauteur en Hz toutes les 10 ms, 0 quand ce n'est pas une voix (souffle, « s », silence). */
function trackPitch(x, rate) {
  const step = Math.round(rate / 8000), low = rate / step;
  const small = new Float32Array(Math.floor(x.length / step));
  for (let i = 0; i < small.length; i += 1) {
    let sum = 0;
    for (let k = 0; k < step; k += 1) sum += x[i * step + k];
    small[i] = sum / step;
  }
  const size = Math.round(low * 0.032), shortest = Math.floor(low / 450), longest = Math.ceil(low / 65);
  const count = Math.ceil(x.length / rate / HOP) + 1;
  const pitches = new Float32Array(count), scores = new Float32Array(longest + 2);
  for (let frame = 0; frame < count; frame += 1) {
    const from = Math.round(frame * HOP * low - (size + longest) / 2);
    if (from < 0 || from + size + longest + 1 >= small.length) continue;
    let energy = 0;
    for (let i = 0; i < size; i += 1) energy += small[from + i] ** 2;
    if (energy / size < 1e-6) continue;
    let best = 0, shifted = 0;
    for (let i = 0; i < size; i += 1) shifted += small[from + shortest + i] ** 2;
    for (let lag = shortest; lag <= longest; lag += 1) {
      let sum = 0;
      for (let i = 0; i < size; i += 1) sum += small[from + i] * small[from + lag + i];
      scores[lag] = sum / Math.sqrt(energy * shifted + 1e-12);
      best = Math.max(best, scores[lag]);
      shifted += small[from + lag + size] ** 2 - small[from + lag] ** 2;
    }
    if (best < 0.55) continue;
    // Le premier pic presque aussi haut que le meilleur : évite de se tromper d'octave.
    for (let lag = shortest + 1; lag < longest; lag += 1) {
      const a = scores[lag - 1], b = scores[lag], c = scores[lag + 1];
      if (b > best * 0.88 && b >= a && b >= c) {
        pitches[frame] = low / (lag + (a - c) / (2 * (a - 2 * b + c) || 1));
        break;
      }
    }
  }
  // Efface les erreurs isolées.
  return pitches.map((value, i) => {
    const near = Array.from(pitches.subarray(Math.max(0, i - 2), i + 3)).sort((a, b) => a - b);
    return value && near[near.length >> 1];
  });
}

/** Redécoupe la voix période par période et la recolle à la hauteur voulue (PSOLA). */
function reshape(x, rate, { pitch, body }) {
  const pitches = trackPitch(x, rate);
  const heard = pitches.filter((f) => f > 0).sort();
  const middle = heard.length ? heard[heard.length >> 1] : 150;
  const pitchAt = (i) => pitches[Math.min(pitches.length - 1, Math.round(i / rate / HOP))];

  const out = new Float32Array(x.length), weight = new Float32Array(x.length);
  let mark = 0, nextMark = 0, period = rate * 0.008, nextPeriod = period;
  const advance = () => {
    mark = nextMark;
    period = nextPeriod;
    const f = pitchAt(mark);
    nextPeriod = f ? rate / f : rate * 0.008;
    nextMark = mark + nextPeriod;
    if (!f) return;
    // Cale chaque morceau sur le sommet de l'onde, sinon la voix grésille.
    const from = Math.round(mark + nextPeriod * 0.8), to = Math.min(x.length - 1, mark + nextPeriod * 1.2);
    let top = -Infinity;
    for (let i = from; i <= to; i += 1) if (x[i] > top) { top = x[i]; nextMark = i; }
  };
  advance();

  for (let at = 0; at < x.length;) {
    while (nextMark < at && nextMark < x.length) advance();
    const source = at - mark < nextMark - at ? mark : nextMark;
    const f = pitchAt(at);
    const length = f ? rate / f : period;
    const half = length / body;
    const start = Math.max(0, Math.ceil(at - half)), end = Math.min(x.length - 1, Math.floor(at + half));
    for (let i = start; i <= end; i += 1) {
      const from = source + (i - at) * body, low = Math.floor(from);
      if (low < 0 || low + 1 >= x.length) continue;
      const w = 0.5 + 0.5 * Math.cos(Math.PI * (i - at) / half);
      out[i] += w * (x[low] + (x[low + 1] - x[low]) * (from - low));
      weight[i] += w;
    }
    at += f ? rate / Math.min(1000, Math.max(40, pitch(f, at / rate, middle))) : length;
  }
  for (let i = 0; i < out.length; i += 1) out[i] /= Math.max(0.6, weight[i]);
  return out;
}

const loudness = (x) => Math.sqrt(x.reduce((sum, value) => sum + value * value, 0) / x.length);

function changeVoice(x, rate, id) {
  const voice = VOICES[id];
  let out = reshape(x, rate, voice);
  if (voice.after) out = voice.after(out, rate);
  // Même volume qu'au départ, sans saturer.
  const gain = Math.min(6, loudness(x) / (loudness(out) || 1));
  for (let i = 0; i < out.length; i += 1) {
    const value = out[i] * gain, size = Math.abs(value);
    out[i] = size < 0.8 ? value : Math.sign(value) * (0.8 + 0.18 * Math.tanh((size - 0.8) / 0.18));
  }
  return out;
}

self.onmessage = ({ data: { samples, rate, voice } }) => {
  const result = changeVoice(samples, rate, voice);
  self.postMessage(result, [result.buffer]);
};
