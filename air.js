'use strict';
// Dessin 3D accroché à la pièce. Les capteurs du téléphone disent où il regarde : chaque trait est gardé
// comme une suite de points autour de soi, et redessiné là où il doit être quand la caméra tourne.

const AIR_COLORS = ['#ff3b30', '#ff9500', '#ffd60a', '#34c759', '#00c7ff', '#0a60ff', '#af52de', '#ff5fa2', '#ffffff', '#111111'];
const AIR_SIZES = [0.014, 0.03, 0.06]; // en mètres, pour un dessin à un mètre
const AIR_BRUSHES = ['tube', 'neon', 'beads'];
const AIR_MEMORY = 800; // ms d'historique des capteurs

let airStrokes = [];  // { color, size, brush, points: [[x, y, z]] }
let airStroke = null; // trait en cours
let airFinger = null; // position du doigt, en pixels de l'image
let airOn = false;    // capteurs reçus
let airBrush = { color: AIR_COLORS[0], size: 1, brush: 0 };
let airTurns = [];    // { time, m } : orientation du téléphone au fil du temps

// --- Orientation ------------------------------------------------------------

/** Matrice qui passe du téléphone à la pièce (norme W3C : Z, puis X', puis Y''). */
function turnMatrix(alpha, beta, gamma) {
  const rad = Math.PI / 180;
  const ca = Math.cos(alpha * rad), sa = Math.sin(alpha * rad);
  const cb = Math.cos(beta * rad), sb = Math.sin(beta * rad);
  const cg = Math.cos(gamma * rad), sg = Math.sin(gamma * rad);
  return [
    ca * cg - sa * sb * sg, -cb * sa, cg * sa * sb + ca * sg,
    cg * sa + ca * sb * sg, ca * cb, sa * sg - ca * cg * sb,
    -cb * sg, sb, cb * cg,
  ];
}

const toRoom = (m, [x, y, z]) => [
  m[0] * x + m[1] * y + m[2] * z, m[3] * x + m[4] * y + m[5] * z, m[6] * x + m[7] * y + m[8] * z];
const toPhone = (m, [x, y, z]) => [
  m[0] * x + m[3] * y + m[6] * z, m[1] * x + m[4] * y + m[7] * z, m[2] * x + m[5] * y + m[8] * z];

function onTurn({ alpha, beta, gamma }) {
  if (alpha === null || beta === null) return;
  airOn = true;
  const now = performance.now();
  airTurns.push({ time: now, m: turnMatrix(alpha, beta, gamma) });
  while (airTurns.length > 2 && airTurns[0].time < now - AIR_MEMORY) airTurns.shift();
}

/** Orientation à un instant donné, entre les deux mesures les plus proches. */
function turnAt(time) {
  let after = airTurns.length - 1;
  while (after > 0 && airTurns[after - 1].time >= time) after -= 1;
  const b = airTurns[after], a = airTurns[after - 1];
  if (!a || b.time <= time) return b?.m;
  const part = Math.max(0, (time - a.time) / (b.time - a.time));
  return a.m.map((value, i) => value + (b.m[i] - value) * part);
}

// --- Réglage automatique de l'objectif --------------------------------------

// `focal` : distance focale en hauteurs d'image ; `lag` : retard de l'image sur les capteurs, en ms.
// On compare l'image avant et après un petit mouvement, et on garde les valeurs qui l'expliquent le mieux.
const FOCALS = Array.from({ length: 15 }, (_, i) => 0.6 + i * 0.035);
const LAGS = [0, 25, 50, 75, 100, 125, 150];
const lenses = {
  environment: { focal: 0.83, lag: 60, costs: null, pairs: 0 },
  user: { focal: 0.83, lag: 60, costs: null, pairs: 0 },
};
const EYE_W = 72, EYE_H = 128;
let eye = null;       // petit canevas
let lastLook = null;  // { time, gray, facing }

const forward = () => (facing === 'environment' ? -1 : 1);

function tuneLens(paint, now) {
  if (lastLook && now - lastLook.time < 110) return;
  if (lenses[facing].pairs > 150) return; // réglé : plus rien à calculer
  eye ??= Object.assign(document.createElement('canvas'), { width: EYE_W, height: EYE_H })
    .getContext('2d', { alpha: false, willReadFrequently: true });
  eye.imageSmoothingQuality = 'high';
  paint(eye, EYE_W, EYE_H, 1);
  const { data } = eye.getImageData(0, 0, EYE_W, EYE_H);
  const gray = new Float32Array(EYE_W * EYE_H);
  for (let i = 0; i < gray.length; i += 1) gray[i] = data[i * 4] * 0.3 + data[i * 4 + 1] * 0.6 + data[i * 4 + 2] * 0.1;
  const before = lastLook;
  lastLook = { time: now, gray, facing };
  if (!before || before.facing !== facing || now - before.time > 400) return;

  const lens = lenses[facing], z = forward();
  const ma = turnAt(before.time - lens.lag), mb = turnAt(now - lens.lag);
  if (!ma || !mb) return;
  const ahead = toPhone(mb, toRoom(ma, [0, 0, z]));
  const angle = Math.acos(Math.min(1, Math.abs(ahead[2]))) * 180 / Math.PI;
  if (angle < 1.2 || angle > 14) return;

  lens.costs ??= new Float32Array(FOCALS.length * LAGS.length);
  const costs = LAGS.flatMap((lag) => {
    const a = turnAt(before.time - lag), b = turnAt(now - lag);
    const r = [0, 1, 2].map((column) => toPhone(b, toRoom(a, [0, 1, 2].map((i) => Number(i === column)))));
    return FOCALS.map((focal) => {
      const f = focal * EYE_H;
      let sum = 0, squares = 0, count = 0;
      for (let y = 6; y < EYE_H; y += 8) {
        for (let x = 4; x < EYE_W; x += 5) {
          const dx = (x - EYE_W / 2) / f, dy = (EYE_H / 2 - y) / f;
          const depth = (r[0][2] * dx + r[1][2] * dy + r[2][2] * z) * z;
          if (depth < 0.1) continue;
          const px = EYE_W / 2 + (r[0][0] * dx + r[1][0] * dy + r[2][0] * z) / depth * f;
          const py = EYE_H / 2 - (r[0][1] * dx + r[1][1] * dy + r[2][1] * z) / depth * f;
          const ix = Math.floor(px), iy = Math.floor(py);
          if (ix < 0 || iy < 0 || ix >= EYE_W - 1 || iy >= EYE_H - 1) continue;
          const u = px - ix, v = py - iy, at = iy * EYE_W + ix;
          const seen = (gray[at] * (1 - u) + gray[at + 1] * u) * (1 - v)
            + (gray[at + EYE_W] * (1 - u) + gray[at + EYE_W + 1] * u) * v;
          const gap = seen - before.gray[y * EYE_W + x];
          sum += gap;
          squares += gap * gap;
          count += 1;
        }
      }
      // La différence moyenne est retirée : un changement de luminosité ne compte pas.
      return count > 60 ? squares / count - (sum / count) ** 2 : NaN;
    });
  });
  if (costs.some(Number.isNaN)) return;
  const mean = costs.reduce((total, cost) => total + cost, 0) / costs.length || 1;
  costs.forEach((cost, i) => { lens.costs[i] = lens.costs[i] * 0.97 + cost / mean; });
  lens.pairs += 1;
  if (lens.pairs < 10) return;

  let best = 0, all = 0;
  lens.costs.forEach((cost, i) => { all += cost; if (cost < lens.costs[best]) best = i; });
  if (lens.costs[best] > all / lens.costs.length * 0.8) return; // image trop floue ou trop unie
  // Pas de réajustement pendant un trait, pour ne pas le tordre.
  if (airStroke) return;
  lens.focal += (FOCALS[best % FOCALS.length] - lens.focal) * 0.15;
  lens.lag += (LAGS[Math.floor(best / FOCALS.length)] - lens.lag) * 0.15;
}

// --- Du doigt à la pièce, et de la pièce à l'écran --------------------------

function pointInRoom(m, x, y, zoomed) {
  const f = lenses[facing].focal * 1920 * zoomed;
  const ray = [(x - 540) / f, (960 - y) / f, forward()];
  const length = Math.hypot(...ray);
  return toRoom(m, ray.map((value) => value / length));
}

function onScreen(m, point, zoomed) {
  const [x, y, z] = toPhone(m, point), depth = z * forward();
  if (depth < 0.08) return null; // derrière nous
  const f = lenses[facing].focal * 1920 * zoomed;
  return { x: 540 + x / depth * f, y: 960 - y / depth * f };
}

function addAirPoint(m, zoomed) {
  const point = pointInRoom(m, airFinger.x, airFinger.y, zoomed), last = airStroke.points.at(-1);
  if (last && Math.hypot(point[0] - last[0], point[1] - last[1], point[2] - last[2]) < 0.008) return;
  airStroke.points.push(point);
}

const airReady = () => CAMERA_FILTERS[cameraFilter].id === 'air' && airOn && (state === 'idle' || state === 'recording');
const currentTurn = () => turnAt(performance.now() - lenses[facing].lag);

/** Le doigt glisse sur l'image : renvoie vrai si ça dessine. */
function airMove(event, start) {
  if (CAMERA_FILTERS[cameraFilter].id !== 'air') return false;
  if (!airReady()) return true;
  // Avec le flash avant, l'image est plus petite, au milieu d'un cadre blanc.
  const box = view.getBoundingClientRect(), edge = 2 * parseFloat(getComputedStyle(view).paddingLeft);
  const scale = Math.min((box.width - edge) / 1080, (box.height - edge) / 1920);
  const place = (x, y) => ({
    x: 540 + (x - box.left - box.width / 2) / scale,
    y: 960 + (y - box.top - box.height / 2) / scale,
  });
  const m = currentTurn();
  if (!airStroke) {
    const { color, size, brush } = airBrush;
    airStroke = { color, size: AIR_SIZES[size], brush: AIR_BRUSHES[brush], points: [] };
    airStrokes.push(airStroke);
    airFinger = place(start.x, start.y);
    addAirPoint(m, shownZoom);
    showAirTools();
  }
  for (const one of event.getCoalescedEvents?.().concat(event) ?? [event]) {
    airFinger = place(one.clientX, one.clientY);
    addAirPoint(m, shownZoom);
  }
  return true;
}

function airLift() {
  airStroke = null;
  return CAMERA_FILTERS[cameraFilter].id === 'air';
}

// --- Rendu ------------------------------------------------------------------

function mixColor(color, other, part) {
  const read = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const a = read(color), b = read(other);
  return `rgb(${a.map((value, i) => Math.round(value + (b[i] - value) * part)).join(' ')})`;
}

function tracePath(c, runs, dx, dy) {
  c.beginPath();
  for (const run of runs) {
    c.moveTo(run[0].x + dx, run[0].y + dy);
    for (let i = 1; i < run.length; i += 1) {
      const a = run[i - 1], b = run[i];
      c.quadraticCurveTo(a.x + dx, a.y + dy, (a.x + b.x) / 2 + dx, (a.y + b.y) / 2 + dy);
    }
    c.lineTo(run.at(-1).x + dx, run.at(-1).y + dy);
  }
}

function paintAirStroke(c, m, zoomed, { color, size, brush, points }) {
  const width = size * lenses[facing].focal * 1920 * zoomed;
  const runs = [];
  let run = null;
  for (const point of points) {
    const at = onScreen(m, point, zoomed);
    if (!at) { run = null; continue; }
    if (!run) runs.push(run = []);
    run.push(at);
  }
  if (!runs.some((one) => one.some(({ x, y }) => x > -width && x < 1080 + width && y > -width && y < 1920 + width))) return;

  const line = (stroke, scale, shift = 0, alpha = 1) => {
    c.globalAlpha = alpha;
    c.strokeStyle = stroke;
    c.lineWidth = width * scale;
    tracePath(c, runs, -width * shift, -width * shift * 1.15);
    c.stroke();
  };
  c.save();
  c.lineCap = c.lineJoin = 'round';
  if (brush === 'tube') {
    // Ombre, bord sombre, corps, puis reflets vers la lumière : le trait a l'air rond.
    line('#000', 1.05, -0.22, 0.22);
    line(mixColor(color, '#000000', 0.55), 1);
    line(mixColor(color, '#000000', 0.2), 0.84, 0.05);
    line(color, 0.64, 0.1);
    line(mixColor(color, '#ffffff', 0.4), 0.34, 0.17);
    line('#fff', 0.1, 0.23, 0.85);
  } else if (brush === 'neon') {
    line(color, 2.8, 0, 0.14);
    line(color, 1.9, 0, 0.24);
    line(color, 1.2, 0, 0.6);
    line(mixColor(color, '#ffffff', 0.8), 0.5);
  } else {
    const radius = width * 0.62;
    for (const one of runs) {
      let left = 0;
      one.forEach((at, i) => {
        const from = one[i - 1] ?? at, gap = Math.hypot(at.x - from.x, at.y - from.y);
        for (; left <= gap; left += radius * 1.9) {
          const part = gap ? left / gap : 0;
          paintBead(c, from.x + (at.x - from.x) * part, from.y + (at.y - from.y) * part, radius, color);
        }
        left -= gap;
      });
    }
  }
  c.restore();
}

function paintBead(c, x, y, radius, color) {
  const light = c.createRadialGradient(x - radius * 0.35, y - radius * 0.4, radius * 0.05, x, y, radius);
  light.addColorStop(0, '#fff');
  light.addColorStop(0.25, mixColor(color, '#ffffff', 0.35));
  light.addColorStop(0.65, color);
  light.addColorStop(1, mixColor(color, '#000000', 0.6));
  c.fillStyle = light;
  c.beginPath();
  c.arc(x, y, radius, 0, Math.PI * 2);
  c.fill();
}

function paintAir(c, zoomed, paint) {
  if (!airOn) return;
  const now = performance.now();
  tuneLens(paint, now);
  const m = currentTurn();
  // Doigt posé sans bouger : c'est le téléphone qui dessine en se déplaçant.
  if (airStroke) addAirPoint(m, zoomed);
  for (const stroke of airStrokes) if (stroke.points.length > 1) paintAirStroke(c, m, zoomed, stroke);
  showFilterStatus(airStrokes.length ? '' : 'Dessine avec ton doigt');
}

// --- Activation et outils ---------------------------------------------------

const airElement = (id) => document.getElementById(id);
let airAllowed = typeof DeviceOrientationEvent !== 'undefined' && !DeviceOrientationEvent.requestPermission;

function listenToTurns() {
  window.addEventListener('deviceorientation', onTurn);
  setTimeout(() => {
    if (!airOn && CAMERA_FILTERS[cameraFilter].id === 'air') showFilterStatus('Capteurs de mouvement indisponibles');
  }, 2000);
}

function enterAir() {
  document.getElementById('stage').classList.add('air');
  airElement('air-start').hidden = airAllowed;
  if (airAllowed) listenToTurns();
  showAirTools();
}

function leaveAir() {
  document.getElementById('stage').classList.remove('air');
  airElement('air-start').hidden = true;
  // Les capteurs restent écoutés : relancés, ils pourraient repartir d'un autre nord et décaler les dessins.
  airStroke = null;
  lastLook = null;
}

// L'iPhone ne donne les capteurs qu'après un vrai toucher sur un bouton.
airElement('air-start').addEventListener('click', async () => {
  const answer = await DeviceOrientationEvent.requestPermission().catch(() => 'denied');
  if (answer === 'granted') {
    airAllowed = true;
    if (CAMERA_FILTERS[cameraFilter].id === 'air') enterAir();
  } else {
    toast('Mouvement refusé : ferme Snoop, rouvre-la et choisis « Autoriser »', 4500);
  }
});

const airColorButtons = AIR_COLORS.map((color) => {
  const button = document.createElement('button');
  button.style.background = color;
  button.setAttribute('aria-label', `Couleur ${color}`);
  // pointerup et pas click : on peut changer de couleur pendant qu'un autre doigt filme.
  button.addEventListener('pointerup', () => { airBrush.color = color; showAirTools(); });
  airElement('air-colors').append(button);
  return button;
});

function showAirTools() {
  airColorButtons.forEach((button, i) => button.classList.toggle('chosen', AIR_COLORS[i] === airBrush.color));
  airElement('air-undo').hidden = airElement('air-clear').hidden = !airStrokes.length;
  airElement('air-size').style.setProperty('--dot', `${8 + airBrush.size * 8}px`);
  // Aperçu du pinceau, dessiné avec le vrai rendu.
  const c = airElement('air-brush').firstElementChild.getContext('2d');
  c.clearRect(0, 0, 92, 92);
  const run = Array.from({ length: 24 }, (_, i) => ({ x: 18 + i * 2.4, y: 46 - Math.sin(i / 23 * Math.PI * 2) * 17 }));
  const brush = AIR_BRUSHES[airBrush.brush], { color } = airBrush;
  c.lineCap = c.lineJoin = 'round';
  if (brush === 'beads') {
    for (let i = 0; i < 24; i += 6) paintBead(c, run[i].x, run[i].y, 9, color);
    return;
  }
  const layersOf = brush === 'tube'
    ? [[mixColor(color, '#000000', 0.45), 17, 0], [color, 12, 1.5], ['#fff', 2, 4]]
    : [[mixColor(color, '#000000', 0.5), 20, 0], [color, 12, 0], [mixColor(color, '#ffffff', 0.8), 5, 0]];
  for (const [stroke, width, shift] of layersOf) {
    c.strokeStyle = stroke;
    c.lineWidth = width;
    tracePath(c, [run], -shift, -shift);
    c.stroke();
  }
}

// pointerdown et pas click : un autre doigt peut déjà être en train de filmer.
const onAirButton = (id, action) => {
  airElement(id).addEventListener('pointerdown', () => { action(); showAirTools(); });
};
onAirButton('air-undo', () => { airStroke = null; airStrokes.pop(); });
onAirButton('air-clear', () => { airStroke = null; airStrokes = []; });
onAirButton('air-size', () => { airBrush.size = (airBrush.size + 1) % AIR_SIZES.length; });
onAirButton('air-brush', () => { airBrush.brush = (airBrush.brush + 1) % AIR_BRUSHES.length; });
