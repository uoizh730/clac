'use strict';
// Filtres de la caméra. Les visages sont cherchés sur le téléphone : aucune image n'est envoyée.

const MEDIAPIPE = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.5.0';
const FACE_MODEL = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/'
  + 'face_landmarker/float16/1/face_landmarker.task';
const FINDER_MODEL = 'https://storage.googleapis.com/mediapipe-models/face_detector/'
  + 'blaze_face_short_range/float16/1/blaze_face_short_range.tflite';

// Pour ajouter un filtre : une entrée dans EXTRA_FILTERS (filters.js).
const CAMERA_FILTERS = [
  { id: 'none', name: 'Sans filtre', icon: '<path d="M5 19L19 5"/><circle cx="12" cy="12" r="9"/>' },
  {
    id: 'noface',
    name: 'No face',
    icon: '<circle cx="12" cy="12" r="11" stroke-dasharray="2.6 2.16"/>'
      + '<text x="12" y="11">NO</text><text x="12" y="17.4">FACE</text>',
    load: () => loadFaceDetector(),
    paint: (c, zoomed, paint) => paintNoFace(c, zoomed, paint),
  },
  ...EXTRA_FILTERS,
];
let cameraFilter = 0;

// --- Détection --------------------------------------------------------------

const FACE_HOLD = 1200; // ms : un visage perdu de vue un instant reste caché
// De combien le flou dépasse le contour mesuré, vers le front, le menton et les oreilles.
const COVER_TOP = 0.3, COVER_CHIN = 0.12, COVER_SIDES = 0.22;
// Ovale de secours, par rapport au carré que donne le détecteur.
const OVAL_WIDTH = 1.25, OVAL_HEIGHT = 1.6, OVAL_MIDDLE = 0.4;
let faceDetector = null;
let faceLoading = null;
let faces = [];        // { points, anchor, x, y, w, h, vx, vy, seen } en pixels de l'image sans zoom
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
    const { FilesetResolver, FaceLandmarker, FaceDetector } = await import(`${MEDIAPIPE}/vision_bundle.mjs`);
    const files = await FilesetResolver.forVisionTasks(`${MEDIAPIPE}/wasm`);
    const [outline, finder] = await Promise.all([
      FaceLandmarker.createFromOptions(files, {
        baseOptions: { modelAssetPath: FACE_MODEL, delegate: 'CPU' },
        runningMode: 'IMAGE',
        numFaces: 3,
        minFaceDetectionConfidence: 0.4,
        minFacePresenceConfidence: 0.6,
      }),
      FaceDetector.createFromOptions(files, {
        baseOptions: { modelAssetPath: FINDER_MODEL, delegate: 'CPU' },
        runningMode: 'IMAGE',
        minDetectionConfidence: 0.35,
      }),
    ]);
    faceDetector = { outline, finder };
  })().catch((error) => {
    faceLoading = null;
    throw error;
  });
  return faceLoading;
}

/** Prépare un morceau de `probe` pour les détecteurs. */
function cutZone([left, top, width, height]) {
  if (width === probe.width && height === probe.height) return probe;
  squareCtx.drawImage(probe, left, top, width, height, 0, 0, 256, 256);
  return square;
}

/** Plus petite forme sans creux qui contient tous les points. */
function wrapPoints(points) {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  const side = (list) => {
    const kept = [];
    for (const point of list) {
      while (kept.length > 1) {
        const a = kept.at(-2), b = kept.at(-1);
        if ((b.x - a.x) * (point.y - a.y) - (b.y - a.y) * (point.x - a.x) > 0) break;
        kept.pop();
      }
      kept.push(point);
    }
    return kept.slice(0, -1);
  };
  return [...side(sorted), ...side(sorted.reverse())];
}

function toFace(points) {
  const xs = points.map(({ x }) => x), ys = points.map(({ y }) => y);
  const x = Math.min(...xs), y = Math.min(...ys);
  return { points, x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

/** Où poser un objet : milieu des yeux, inclinaison, largeur de la tête, front (en % de la largeur), rotation. */
function faceAnchor(points) {
  const left = points[33], right = points[263], brow = points[10], chin = points[152];
  const gap = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const x = (left.x + right.x) / 2, y = (left.y + right.y) / 2;
  const w = Math.max(gap(points[234], points[454]), gap(brow, chin) * 0.78);
  const a = gap(points[234], points[168]), b = gap(points[454], points[168]);
  return { x, y, w, angle: Math.atan2(chin.x - brow.x, chin.y - brow.y) * -1, top: gap({ x, y }, brow) / w * 100, turn: (a - b) / (a + b) };
}

/** Contours précis des visages : de la racine des cheveux au menton et d'une oreille à l'autre. */
function outlinesIn(zone, image) {
  const [left, top, width, height] = zone, unit = 1080 / probe.width;
  return faceDetector.outline.detect(image).faceLandmarks.map((landmarks) => {
    const points = landmarks.map(({ x, y }) => ({ x: (left + x * width) * unit, y: (top + y * height) * unit }));
    const brow = points[10], chin = points[152];
    const cx = (brow.x + chin.x) / 2, cy = (brow.y + chin.y) / 2;
    const half = Math.hypot(brow.x - chin.x, brow.y - chin.y) / 2 || 1;
    const ux = (brow.x - chin.x) / 2 / half, uy = (brow.y - chin.y) / 2 / half; // vers le haut de la tête
    // Les points s'arrêtent sous les cheveux et avant les oreilles : on déborde un peu partout, surtout en haut.
    const outline = toFace(wrapPoints(points.map(({ x, y }) => {
      const up = (x - cx) * ux + (y - cy) * uy, across = (y - cy) * ux - (x - cx) * uy;
      const newUp = up > 0 ? up * (1 + COVER_TOP) : up * (1 + COVER_CHIN);
      const newAcross = across * (1 + COVER_SIDES);
      return { x: cx + newUp * ux - newAcross * uy, y: cy + newUp * uy + newAcross * ux };
    })));
    return { ...outline, anchor: faceAnchor(points) };
  }).filter(({ w, h }) => w > 20 && h / w > 0.6 && h / w < 3.2);
}

/** Visages trouvés sans contour précis : marche aussi de profil ou à moitié caché. */
function ovalsIn(zone, image, confidence) {
  const [left, top, width, height] = zone, unit = 1080 / probe.width;
  const sx = width / image.width * unit, sy = height / image.height * unit;
  return faceDetector.finder.detect(image).detections
    .filter(({ categories }) => categories[0].score >= confidence)
    .map(({ boundingBox: box }) => {
      const cx = left * unit + (box.originX + box.width / 2) * sx, cy = top * unit + (box.originY + box.height * OVAL_MIDDLE) * sy;
      const rx = box.width * sx * OVAL_WIDTH / 2, ry = box.height * sy * OVAL_HEIGHT / 2;
      return toFace(Array.from({ length: 32 }, (_, i) => {
        const angle = i / 16 * Math.PI;
        return { x: cx + rx * Math.cos(angle), y: cy + ry * Math.sin(angle) };
      }));
    });
}

const isSameFace = (one, two) => Math.max(one.w / two.w, two.w / one.w) < 2 && Math.hypot(
  one.x + one.w / 2 - two.x - two.w / 2,
  one.y + one.h / 2 - two.y - two.h / 2,
) < Math.max(one.w, two.w) * 0.8;

/** Regarde de près autour d'un visage : contour précis si possible, ovale sinon. */
function lookCloser(face, confidence) {
  const unit = 1080 / probe.width;
  const size = Math.min(720, Math.max(120, Math.max(face.w, face.h) / unit * 2));
  const left = Math.min(720 - size, Math.max(0, (face.x + face.w / 2) / unit - size / 2));
  const top = Math.min(1280 - size, Math.max(0, (face.y + face.h / 2) / unit - size / 2));
  const zone = [left, top, size, size], image = cutZone(zone);
  return outlinesIn(zone, image).find((other) => isSameFace(other, face))
    ?? ovalsIn(zone, image, confidence).find((other) => isSameFace(other, face));
}

/** Suit l'ancien repère en douceur : sans ça, un chapeau tremblerait. */
function moveAnchor(known, found) {
  const before = known.anchor, after = found.anchor;
  if (!before) return after;
  if (!after) {
    return { ...before, x: before.x + found.x + found.w / 2 - known.x - known.w / 2, y: before.y + found.y + found.h / 2 - known.y - known.h / 2 };
  }
  const part = Math.min(1, 0.3 + Math.hypot(after.x - before.x, after.y - before.y) / before.w * 12);
  return Object.fromEntries(Object.entries(after).map(([key, value]) => [key, before[key] + (value - before[key]) * part]));
}

function moveFace(known, found, now) {
  const anchor = moveAnchor(known, found);
  const elapsed = now - known.seen;
  if (elapsed > 0) {
    known.vx = (found.x + found.w / 2 - known.x - known.w / 2) / elapsed;
    known.vy = (found.y + found.h / 2 - known.y - known.h / 2) / elapsed;
  }
  Object.assign(known, found, { anchor, seen: now });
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
  const zone = zones[(turn >> 1) % zones.length];
  for (const found of ovalsIn(zone, cutZone(zone), 0.45)) {
    const known = faces.find((face) => isSameFace(face, found));
    if (known) {
      if (now - known.seen > 100) moveFace(known, found, now);
      continue;
    }
    // Nouveau : on vérifie tout de suite de plus près, pour ne pas prendre un objet pour un visage.
    const confirmed = lookCloser(found, 0.7);
    if (confirmed) faces.push({ ...confirmed, vx: 0, vy: 0, seen: now });
  }
}

function findFaces(paint) {
  const now = performance.now();
  paint(probeCtx, probe.width, probe.height, 1);
  faces = faces.filter((face) => now - face.seen < FACE_HOLD);

  const oldest = faces.reduce((old, face) => (!old || face.seen < old.seen ? face : old), null);
  const slow = faceCost > 14; // ms par recherche : sur un téléphone lent on en fait moins
  let searches = 0;
  if (oldest && (!slow || faceTurn++ % 3)) {
    const found = lookCloser(oldest, 0.35);
    if (found) moveFace(oldest, found, now);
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
    // De profil le visage est étroit : les carrés gardent la taille d'un visage de face.
    const size = Math.max(face.w, face.h * 0.7) * grow * zoomed / 5;
    c.save();
    c.beginPath();
    for (const { x, y } of face.points) c.lineTo(toX(x), toY(y));
    c.closePath();
    c.clip();
    pixelate(c, toX(face.x), toY(face.y), Math.ceil(face.w * grow * zoomed / size), Math.ceil(face.h * grow * zoomed / size), size);
    c.restore();
  }
  showFilterStatus(faces.length ? '' : 'Aucun visage détecté');
}
/** Appelé sur chaque image, avant qu'elle soit affichée ou enregistrée. */
function paintCameraFilter(c, zoomed, paint) {
  try {
    CAMERA_FILTERS[cameraFilter].paint?.(c, zoomed, paint);
  } catch (error) {
    console.error(error); // un filtre en panne ne doit pas arrêter la caméra
  }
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
    CAMERA_FILTERS[cameraFilter].leave?.();
    cameraFilter = next;
    faces = [];
    showFilterStatus('');
    toast(CAMERA_FILTERS[next].name, 1000);
    CAMERA_FILTERS[next].enter?.();
    CAMERA_FILTERS[next].load?.().catch(() => {
      if (cameraFilter !== next) return;
      chooseFilter(0);
      toast('Filtre indisponible : il faut du réseau la première fois', 3500);
    });
  }
  layoutTray();
}

/** Un swipe passe au filtre voisin, un grand swipe en saute plusieurs ; après le dernier, on revient au début. */
function slideFilter(dx) {
  const last = CAMERA_FILTERS.length - 1;
  const next = cameraFilter - Math.sign(dx) * Math.max(1, Math.round(Math.abs(dx) / 96));
  if (next < 0) chooseFilter(cameraFilter === 0 ? last : 0);
  else if (next > last) chooseFilter(cameraFilter === last ? 0 : last);
  else chooseFilter(next);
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
