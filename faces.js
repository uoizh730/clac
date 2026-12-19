'use strict';
// Filtres de la caméra. Les visages sont cherchés sur le téléphone : aucune image n'est envoyée.

const MEDIAPIPE = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.5.0';
const FACE_MODEL = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/'
  + 'face_landmarker/float16/1/face_landmarker.task';

// Pour ajouter un filtre : une entrée ici, et son rendu dans paintCameraFilter.
const CAMERA_FILTERS = [
  { id: 'none', name: 'Sans filtre', icon: '<path d="M5 19L19 5"/><circle cx="12" cy="12" r="9"/>' },
  {
    id: 'noface',
    name: 'No face',
    icon: '<circle cx="12" cy="12" r="11" stroke-dasharray="2.6 2.16"/>'
      + '<text x="12" y="11">NO</text><text x="12" y="17.4">FACE</text>',
  },
];
let cameraFilter = 0;

// --- Détection --------------------------------------------------------------

const FACE_HOLD = 400; // ms : un visage perdu de vue un instant reste caché
const FACE_OVAL = [
  10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377,
  152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109,
]; // contour du visage, du front au menton, sans cheveux ni oreilles
let faceDetector = null;
let faceLoading = null;
let faces = [];        // { points, x, y, w, h, vx, vy, seen } en pixels de l'image sans zoom
let faceScan = 0;
let faceTurn = 0;
let faceCost = 0;      // ms par recherche, en moyenne

const makeCanvas = (width, height) => Object.assign(document.createElement('canvas'), { width, height });
const probe = makeCanvas(720, 1280);
const probeCtx = probe.getContext('2d', { alpha: false });
const square = makeCanvas(256, 256);
const squareCtx = square.getContext('2d', { alpha: false });
const blocks = makeCanvas(128, 128);
const blocksCtx = blocks.getContext('2d', { alpha: false });

function loadFaceDetector() {
  faceLoading ??= (async () => {
    const { FilesetResolver, FaceLandmarker } = await import(`${MEDIAPIPE}/vision_bundle.mjs`);
    const files = await FilesetResolver.forVisionTasks(`${MEDIAPIPE}/wasm`);
    faceDetector = await FaceLandmarker.createFromOptions(files, {
      baseOptions: { modelAssetPath: FACE_MODEL, delegate: 'CPU' },
      runningMode: 'IMAGE',
      numFaces: 5,
      minFaceDetectionConfidence: 0.4,
      minFacePresenceConfidence: 0.6,
    });
  })().catch((error) => {
    faceLoading = null;
    throw error;
  });
  return faceLoading;
}

/** Cherche des visages dans un morceau de `probe`, et renvoie leurs contours. */
function detectIn(left, top, width, height) {
  const unit = 1080 / probe.width;
  let image = probe;
  if (width < probe.width || height < probe.height) {
    squareCtx.drawImage(probe, left, top, width, height, 0, 0, 256, 256);
    image = square;
  }
  return faceDetector.detect(image).faceLandmarks.map((landmarks) => {
    const points = FACE_OVAL.map((index) => ({
      x: (left + landmarks[index].x * width) * unit,
      y: (top + landmarks[index].y * height) * unit,
    }));
    const xs = points.map(({ x }) => x), ys = points.map(({ y }) => y);
    const x = Math.min(...xs), y = Math.min(...ys);
    return { points, x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
  }).filter(({ w, h }) => w > 20 && h / w > 0.75 && h / w < 2.4);
}

/** Regarde de près autour d'un visage. */
function lookCloser(face) {
  const unit = 1080 / probe.width;
  const size = Math.min(720, Math.max(120, Math.max(face.w, face.h) / unit * 2.2));
  const left = Math.min(720 - size, Math.max(0, (face.x + face.w / 2) / unit - size / 2));
  const top = Math.min(1280 - size, Math.max(0, (face.y + face.h / 2) / unit - size / 2));
  return detectIn(left, top, size, size);
}

const isSameFace = (one, two) => Math.max(one.w / two.w, two.w / one.w) < 1.7 && Math.hypot(
  one.x + one.w / 2 - two.x - two.w / 2,
  one.y + one.h / 2 - two.y - two.h / 2,
) < Math.max(one.w, two.w) * 0.8;

function rememberFaces(found, now) {
  for (let face of found) {
    const known = faces.find((other) => isSameFace(other, face));
    if (known) {
      const elapsed = now - known.seen;
      if (elapsed > 0) {
        face.vx = (face.x + face.w / 2 - known.x - known.w / 2) / elapsed;
        face.vy = (face.y + face.h / 2 - known.y - known.h / 2) / elapsed;
      }
      Object.assign(known, face, { seen: now });
      continue;
    }
    // Nouveau : on vérifie tout de suite de plus près, pour ne pas prendre un objet pour un visage.
    const confirmed = lookCloser(face).find((other) => isSameFace(other, face));
    if (confirmed) faces.push({ ...confirmed, vx: 0, vy: 0, seen: now });
  }
}

// Morceaux de l'image fouillés à tour de rôle : un grand pour les visages proches,
// puis un petit, agrandi, pour les visages éloignés.
const BIG_ZONES = [[0, 0, 720, 720], [0, 560, 720, 720], [0, 280, 720, 720], [0, 0, 720, 1280]];
const SMALL_ZONES = [];
for (const top of [300, 580, 20, 860]) {
  for (const left of [180, 0, 360]) SMALL_ZONES.push([left, top, 360, 360]);
}

function scanNext(now) {
  const turn = faceScan++;
  const zones = turn % 2 ? SMALL_ZONES : BIG_ZONES;
  rememberFaces(detectIn(...zones[(turn >> 1) % zones.length]), now);
}
function findFaces(paint) {
  const now = performance.now();
  paint(probeCtx, probe.width, probe.height, 1);
  faces = faces.filter((face) => now - face.seen < FACE_HOLD);

  const oldest = faces.reduce((old, face) => (!old || face.seen < old.seen ? face : old), null);
  const slow = faceCost > 14; // ms par recherche : sur un téléphone lent on en fait moins
  let searches = 0;
  if (oldest && (!slow || faceTurn++ % 3)) {
    rememberFaces(lookCloser(oldest).filter((face) => isSameFace(face, oldest)), now);
    searches += 1;
  }
  while (searches < (slow ? 1 : 2)) {
    scanNext(now);
    searches += 1;
  }
  faceCost += ((performance.now() - now) / searches - faceCost) * 0.1;
}

// --- Rendu ------------------------------------------------------------------

/** Remplace la zone par de gros carrés de couleur moyenne : les traits sont détruits pour de bon. */
function pixelate(c, x, y, columns, rows, size) {
  let w = columns * 8, h = rows * 8;
  blocksCtx.fillRect(0, 0, w, h);
  blocksCtx.drawImage(c.canvas, x, y, columns * size, rows * size, 0, 0, w, h);
  // Divisé par deux trois fois : chaque carré est une vraie moyenne.
  for (let step = 0; step < 3; step += 1) {
    blocksCtx.drawImage(blocks, 0, 0, w, h, 0, 0, w / 2, h / 2);
    w /= 2;
    h /= 2;
  }
  c.save();
  c.imageSmoothingEnabled = false;
  c.drawImage(blocks, 0, 0, columns, rows, x, y, columns * size, rows * size);
  c.restore();
}

function paintNoFace(c, zoomed, paint) {
  const { width, height } = c.canvas;
  let ready = Boolean(faceDetector);
  if (ready) {
    try {
      findFaces(paint);
    } catch {
      ready = false;
    }
  }
  if (!ready) {
    // Tant qu'on ne sait pas où sont les visages, on cache tout plutôt que d'en laisser passer un.
    pixelate(c, 0, 0, 9, 16, width / 9);
    showFilterStatus('Chargement du filtre…');
    return;
  }

  const now = performance.now();
  for (const face of faces) {
    // Entre deux recherches, le contour continue sur sa lancée et s'élargit un peu.
    const age = Math.min(150, now - face.seen);
    const travel = Math.hypot(face.vx, face.vy) * (age + 15);
    const grow = 1.04 + Math.min(0.3, travel / face.w);
    const cx = face.x + face.w / 2, cy = face.y + face.h / 2;
    const toX = (x) => width / 2 + (cx + (x - cx) * grow + face.vx * age - width / 2) * zoomed;
    const toY = (y) => height / 2 + (cy + (y - cy) * grow + face.vy * age - height / 2) * zoomed;
    const size = face.w * grow * zoomed / 5;
    c.save();
    c.beginPath();
    for (const { x, y } of face.points) c.lineTo(toX(x), toY(y));
    c.closePath();
    c.clip();
    pixelate(c, toX(face.x), toY(face.y), 5, Math.ceil(face.h / face.w * 5), size);
    c.restore();
  }
  showFilterStatus(faces.length ? '' : 'Aucun visage détecté');
}
/** Appelé sur chaque image, avant qu'elle soit affichée ou enregistrée. */
function paintCameraFilter(c, zoomed, paint) {
  if (CAMERA_FILTERS[cameraFilter].id === 'noface') paintNoFace(c, zoomed, paint);
}

// --- Ronds à côté du bouton -------------------------------------------------

const tray = document.getElementById('tray');
const trayStatus = document.getElementById('filter-status');
const bubbles = CAMERA_FILTERS.map(({ id, name, icon }) => {
  const bubble = document.createElement('button');
  bubble.className = `bubble ${id}`;
  bubble.setAttribute('aria-label', name);
  bubble.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${icon}</svg>`;
  tray.append(bubble);
  return bubble;
});

function showFilterStatus(text) {
  if (trayStatus.textContent !== text) trayStatus.textContent = text;
}

function layoutTray(dragged = 0) {
  bubbles.forEach((bubble, index) => {
    bubble.style.setProperty('--x', `${(index - cameraFilter) * 96 + dragged}px`);
    bubble.classList.toggle('chosen', index === cameraFilter);
  });
}

function toggleTray() {
  tray.classList.toggle('open');
}

function chooseFilter(index) {
  const next = Math.min(CAMERA_FILTERS.length - 1, Math.max(0, index));
  if (next !== cameraFilter) {
    cameraFilter = next;
    faces = [];
    showFilterStatus('');
    toast(CAMERA_FILTERS[next].name, 1000);
    if (CAMERA_FILTERS[next].id === 'noface') {
      loadFaceDetector().catch(() => {
        chooseFilter(0);
        toast('Filtre indisponible : il faut du réseau la première fois', 3500);
      });
    }
  }
  layoutTray();
}

/** Un swipe, dans un sens ou dans l'autre, passe au filtre voisin ; après le dernier, on revient au début. */
function slideFilter(dx) {
  const count = CAMERA_FILTERS.length;
  chooseFilter((cameraFilter - Math.sign(dx) + count) % count);
}

const canSlideFilter = () => tray.classList.contains('open') || cameraFilter > 0;

let traySwipe = null;
tray.addEventListener('pointerdown', (event) => {
  traySwipe ??= { id: event.pointerId, x: event.clientX, target: event.target };
});
tray.addEventListener('pointermove', (event) => {
  if (event.pointerId === traySwipe?.id) layoutTray(event.clientX - traySwipe.x);
});
for (const type of ['pointerup', 'pointercancel']) {
  tray.addEventListener(type, (event) => {
    if (event.pointerId !== traySwipe?.id) return;
    const moved = event.clientX - traySwipe.x;
    const touched = bubbles.indexOf(traySwipe.target);
    traySwipe = null;
    if (type === 'pointercancel') layoutTray();
    else if (Math.abs(moved) > 30) slideFilter(moved);
    else if (touched >= 0) chooseFilter(touched);
    else layoutTray();
  });
}
tray.addEventListener('touchstart', (event) => event.preventDefault(), { passive: false });
layoutTray();
