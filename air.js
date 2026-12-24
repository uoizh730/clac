'use strict';
// Dessin 3D accroché à la pièce. Les capteurs du téléphone disent où il regarde, et l'image de la caméra dit
// où il est (tracker.js) : chaque trait est une suite de points dans la pièce, dont on peut faire le tour.

const AIR_COLORS = ['#ff3b30', '#ff9500', '#ffd60a', '#34c759', '#00c7ff', '#0a60ff', '#af52de', '#ff5fa2', '#ffffff', '#111111'];
const AIR_SIZES = [0.014, 0.03, 0.06]; // en mètres, pour un dessin à un mètre
const AIR_BRUSHES = ['tube', 'neon', 'beads'];
const AIR_MEMORY = 800; // ms d'historique des capteurs

let airStrokes = [];  // { color, size, brush, points: [[x, y, z]] }
let airStroke = null; // trait en cours
let airFinger = null; // position du doigt, en pixels de l'image
let airOn = false;    // capteurs reçus
let airBrush = { color: AIR_COLORS[0], size: 1, brush: 0 };
let airTurns = [];    // { time, m } : orientation du téléphone au fil du temps, d'après les capteurs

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
  // Réglé, ou le déplacement est suivi avec ce réglage : on n'y touche plus.
  if (lenses[facing].pairs > 150 || (walk.ready && facing === 'environment')) return;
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

// --- Déplacement dans la pièce ----------------------------------------------

const NO_TURN = [1, 0, 0, 0, 1, 0, 0, 0, 1];
// `at`, `speed` : où est le téléphone (distance 1 = celle du dessin) et sa vitesse par ms, à l'instant `time`.
// `fix` : petite correction des capteurs d'après l'image. `shift` : évite un saut quand le suivi (re)commence.
let walk = { at: [0, 0, 0], speed: [0, 0, 0], time: 0, fix: NO_TURN, shift: [0, 0, 0], ready: false, lost: 0 };
let guide = null;       // Worker, ou false s'il ne marche pas : le dessin suit alors seulement les rotations
let guideAsked = 0;     // images sans réponse
let guideSince = 0;
let guideAt = 0;        // dernière image envoyée
const SHRINK = [[720, 1280], [360, 640], [180, 320]];
const shrunk = [];

const product = (a, b) => a.map((_, i) => {
  const row = i - i % 3, column = i % 3;
  return a[row] * b[column] + a[row + 1] * b[column + 3] + a[row + 2] * b[column + 6];
});

/** Rapproche la correction `from` de `to`, en gardant une vraie rotation. */
function blendTurn(from, to, part) {
  const m = from.map((value, i) => value + (to[i] - value) * part);
  const unit = (v) => { const size = Math.hypot(...v); return v.map((value) => value / size); };
  const x = unit(m.slice(0, 3)), along = x[0] * m[3] + x[1] * m[4] + x[2] * m[5];
  const y = unit([m[3] - along * x[0], m[4] - along * x[1], m[5] - along * x[2]]);
  return [...x, ...y, x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]];
}

function openGuide() {
  try {
    guide = new Worker('tracker.js');
  } catch {
    guide = false;
    return;
  }
  guideAsked = 0;
  guideSince = performance.now();
  guide.onerror = () => { guide = false; walk.ready = false; walk.speed = [0, 0, 0]; };
  guide.onmessage = ({ data }) => {
    guideAsked = 0;
    if (!data.error) onWalk(data);
  };
}

function onWalk({ p, fix, now, ready, found }) {
  if (!ready) return;
  if (!walk.ready) {
    // Le suivi commence : le dessin reste exactement où on le voit.
    walk.shift = walk.at.map((value, i) => value - p[i]);
    Object.assign(walk, { ready: true, lost: 0, time: now, speed: [0, 0, 0], since: now });
    return;
  }
  // Si l'image contredit les capteurs dès le début, la pièce a été mal comprise : on recommence.
  if (now - walk.since < 4000 && fix[0] + fix[4] + fix[8] < 1 + 2 * Math.cos(0.08)) {
    restartGuide();
    return;
  }
  if (!found) {
    walk.speed = [0, 0, 0];
    walk.lost += 1;
    // Plus rien de connu à l'image : on réapprend la pièce d'ici.
    if (walk.lost > (airStrokes.length ? 120 : 45)) restartGuide();
    return;
  }
  walk.lost = 0;
  const wait = Math.max(1, now - walk.time), seen = p.map((value, i) => value + walk.shift[i]);
  const gap = seen.map((value, i) => value - walk.at[i] - walk.speed[i] * Math.min(wait, 150));
  walk.at = seen.map((value, i) => value - gap[i] * 0.35);
  walk.speed = wait > 250 ? [0, 0, 0] : walk.speed.map((value, i) => value + gap[i] * 0.3 / wait);
  walk.fix = blendTurn(walk.fix, fix, 0.35);
  walk.time = now;
}

function restartGuide() {
  guide?.postMessage?.({ restart: true });
  guideSince = performance.now();
  Object.assign(walk, { ready: false, lost: 0, speed: [0, 0, 0] });
}

/** Envoie une petite image au suivi, sans attendre la réponse. */
function watchRoom(paint, now) {
  if (facing !== 'environment' || guide === false || typeof createImageBitmap === 'undefined') return;
  if (!guide) openGuide();
  if (!guide) return;
  if (guideAsked) {
    guideAsked += 1;
    if (guideAsked > 150) { // ne répond plus : on en relance un
      guide.terminate();
      guide = null;
      Object.assign(walk, { ready: false, lost: 0, speed: [0, 0, 0] });
    }
    return;
  }
  const lens = lenses.environment, gyro = turnAt(now - lens.lag);
  if (!gyro || now - guideAt < 45) return; // entre deux, le dessin continue sur sa lancée
  guideAt = now;
  guideAsked = 1;
  // Réduite par moitiés : chaque pixel est une vraie moyenne, sans scintillement.
  SHRINK.forEach(([w, h], i) => {
    shrunk[i] ??= makeSender(w, h);
    if (i) shrunk[i].c.drawImage(shrunk[i - 1].canvas, 0, 0, w, h); else paint(shrunk[0].c, w, h, 1);
  });
  const { canvas } = shrunk[2], to = guide;
  const send = (image) => to.postMessage({
    image, gyro, F: lens.focal * 320, now, tuned: lens.pairs >= 12 || now - guideSince > 4000 }, [image]);
  if (canvas.transferToImageBitmap) send(canvas.transferToImageBitmap());
  else createImageBitmap(canvas).then(send, () => { guideAsked = 0; });
}

/** Où est le téléphone et où il regarde, au moment de l'image affichée. */
function currentPose() {
  const now = performance.now(), m = turnAt(now - lenses[facing].lag);
  const wait = facing === 'environment' && walk.ready ? Math.min(120, Math.max(0, now - walk.time)) : 0;
  return { m: product(walk.fix, m), at: walk.at.map((value, i) => value + walk.speed[i] * wait) };
}

// --- Du doigt à la pièce, et de la pièce à l'écran --------------------------

function pointInRoom({ m, at }, x, y, zoomed) {
  const f = lenses[facing].focal * 1920 * zoomed;
  const ray = [(x - steady.x - 540) / f, (960 + steady.y - y) / f, forward()];
  const length = Math.hypot(...ray);
  return toRoom(m, ray.map((value) => value / length)).map((value, i) => value + at[i]);
}

function onScreen({ m, at }, point, zoomed) {
  const [x, y, z] = toPhone(m, [point[0] - at[0], point[1] - at[1], point[2] - at[2]]), depth = z * forward();
  if (depth < 0.08) return null; // derrière nous
  const f = lenses[facing].focal * 1920 * zoomed;
  return { x: 540 + x / depth * f + steady.x, y: 960 - y / depth * f + steady.y, depth };
}

function addAirPoint(pose, zoomed) {
  const point = pointInRoom(pose, airFinger.x, airFinger.y, zoomed), last = airStroke.points.at(-1);
  if (last && Math.hypot(point[0] - last[0], point[1] - last[1], point[2] - last[2]) < 0.008) return;
  airStroke.points.push(point);
}

const airReady = () => CAMERA_FILTERS[cameraFilter].id === 'air' && airOn && (state === 'idle' || state === 'recording');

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
  const pose = currentPose();
  if (!airStroke) {
    const { color, size, brush } = airBrush;
    airStroke = { color, size: AIR_SIZES[size], brush: AIR_BRUSHES[brush], points: [] };
    airStrokes.push(airStroke);
    airFinger = place(start.x, start.y);
    addAirPoint(pose, viewZoom);
    showAirTools();
  }
  for (const one of event.getCoalescedEvents?.().concat(event) ?? [event]) {
    airFinger = place(one.clientX, one.clientY);
    addAirPoint(pose, viewZoom);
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

/** Coupe un trait en morceaux d'épaisseur presque égale : plus gros de près, plus fin de loin. */
function splitByWidth(runs, widthAt) {
  const pieces = [];
  for (const run of runs) {
    let piece = null;
    run.forEach((at, i) => {
      const width = widthAt(at);
      if (!piece || Math.abs(width / piece.width - 1) > 0.07) pieces.push(piece = { width, run: i ? [run[i - 1]] : [] });
      piece.run.push(at);
    });
  }
  return pieces;
}

function paintAirStroke(c, pose, zoomed, { color, size, brush, points }) {
  const unit = size * lenses[facing].focal * 1920 * zoomed;
  const widthAt = ({ depth }) => Math.min(900, unit / depth);
  const runs = [];
  let run = null, depths = 0, count = 0;
  for (const point of points) {
    const at = onScreen(pose, point, zoomed);
    if (!at) { run = null; continue; }
    if (!run) runs.push(run = []);
    run.push(at);
    depths += at.depth;
    count += 1;
  }
  if (!count) return;
  const width = widthAt({ depth: depths / count });
  if (!runs.some((one) => one.some(({ x, y }) => x > -width && x < 1080 + width && y > -width && y < 1920 + width))) return;

  const pieces = brush === 'beads' ? [] : splitByWidth(runs, widthAt);
  const line = (stroke, scale, shift = 0, alpha = 1) => {
    c.globalAlpha = alpha;
    c.strokeStyle = stroke;
    // Transparent : d'un seul tenant, sinon les raccords se verraient.
    for (const part of alpha < 1 ? [{ width, runs }] : pieces) {
      c.lineWidth = part.width * scale;
      tracePath(c, part.runs ?? [part.run], -part.width * shift, -part.width * shift * 1.15);
      c.stroke();
    }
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
    for (const one of runs) {
      let left = 0;
      one.forEach((at, i) => {
        const radius = widthAt(at) * 0.62, from = one[i - 1] ?? at, gap = Math.hypot(at.x - from.x, at.y - from.y);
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
  watchRoom(paint, now);
  const pose = currentPose();
  // Doigt posé sans bouger : c'est le téléphone qui dessine en se déplaçant.
  if (airStroke) addAirPoint(pose, zoomed);
  // Les traits les plus loin d'abord : ceux de devant passent dessus quand on tourne autour.
  const far = ({ points }) => {
    const middle = points[points.length >> 1];
    return Math.hypot(middle[0] - pose.at[0], middle[1] - pose.at[1], middle[2] - pose.at[2]);
  };
  const ordered = airStrokes.filter(({ points }) => points.length > 1).map((stroke, i) => ({ stroke, i, far: far(stroke) }))
    .sort((a, b) => (Math.abs(a.far - b.far) > 0.03 ? b.far - a.far : a.i - b.i));
  for (const { stroke } of ordered) paintAirStroke(c, pose, zoomed, stroke);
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
async function allowTurns() {
  const answer = await DeviceOrientationEvent.requestPermission().catch(() => 'denied');
  if (answer === 'granted') {
    airAllowed = true;
    if (CAMERA_FILTERS[cameraFilter].id === 'air') enterAir();
  } else {
    toast('Mouvement refusé : ferme Snoop, rouvre-la et choisis « Autoriser »', 4500);
  }
}
airElement('air-start').addEventListener('click', allowTurns);

/** Toucher le rond du dessin 3D suffit : pas besoin de passer en plus par le bouton. */
function airTapped() {
  if (CAMERA_FILTERS[cameraFilter].id === 'air' && !airAllowed) allowTurns();
}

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
