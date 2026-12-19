'use strict';
// Filtres de la caméra. Les visages sont cherchés sur le téléphone : aucune image n'est envoyée.

const MEDIAPIPE = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.5.0';
const FACE_MODEL = 'https://storage.googleapis.com/mediapipe-models/face_detector/'
  + 'blaze_face_short_range/float16/1/blaze_face_short_range.tflite';

// Pour ajouter un filtre : une entrée ici, et son rendu dans paintCameraFilter.
const CAMERA_FILTERS = [
  { id: 'none', name: 'Sans filtre', icon: '<path d="M5 19L19 5"/><circle cx="12" cy="12" r="9"/>' },
  {
    id: 'noface',
    name: 'No face',
    icon: '<circle cx="12" cy="12" r="9" stroke-dasharray="2.5 2.5"/><path d="M8 10h2M14 10h2M9 15h6"/>',
  },
];
let cameraFilter = 0;

// --- Détection --------------------------------------------------------------

const FACE_HOLD = 900; // ms : un visage perdu de vue un instant reste flouté
let faceDetector = null;
let faceLoading = null;
let faces = [];        // { x, y, w, h, seen } en pixels de l'image sans zoom
let faceScan = 0;
let faceTurn = 0;
let faceCost = 0;      // ms par recherche, en moyenne

const makeCanvas = (width, height) => Object.assign(document.createElement('canvas'), { width, height });
const probe = makeCanvas(540, 960);
const probeCtx = probe.getContext('2d', { alpha: false });
const square = makeCanvas(256, 256);
const squareCtx = square.getContext('2d', { alpha: false });
const middle = makeCanvas(48, 56);
const middleCtx = middle.getContext('2d', { alpha: false });
const tiny = makeCanvas(5, 6);
const tinyCtx = tiny.getContext('2d', { alpha: false });

function loadFaceDetector() {
  faceLoading ??= (async () => {
    const { FilesetResolver, FaceDetector } = await import(`${MEDIAPIPE}/vision_bundle.mjs`);
    const files = await FilesetResolver.forVisionTasks(`${MEDIAPIPE}/wasm`);
    faceDetector = await FaceDetector.createFromOptions(files, {
      baseOptions: { modelAssetPath: FACE_MODEL, delegate: 'CPU' },
      runningMode: 'IMAGE',
      minDetectionConfidence: 0.4,
    });
  })().catch((error) => {
    faceLoading = null;
    throw error;
  });
  return faceLoading;
}

function rememberFaces(detections, left, top, scale, now) {
  for (const { boundingBox: box, categories } of detections) {
    const found = {
      x: left + box.originX * scale, y: top + box.originY * scale,
      w: box.width * scale, h: box.height * scale, seen: now, speed: 0,
    };
    const distance = (face) => Math.hypot(
      face.x + face.w / 2 - found.x - found.w / 2,
      face.y + face.h / 2 - found.y - found.h / 2,
    );
    // Même endroit et même taille : sinon c'est un autre visage, ou une erreur, et on garde les deux.
    const known = faces
      .filter((face) => Math.max(face.w / found.w, found.w / face.w) < 1.6
        && distance(face) < Math.max(face.w, found.w) * 0.9)
      .sort((one, two) => distance(one) - distance(two))[0];
    if (known) {
      const elapsed = now - known.seen;
      found.speed = elapsed > 0 ? Math.min(3, distance(known) / elapsed) : known.speed;
      Object.assign(known, found);
    } else if (categories[0].score >= 0.5) {
      faces.push(found);
    }
  }
}

/** Cherche dans un carré de l'image : `left`, `top` et `size` en pixels de `probe`. */
function scanSquare(left, top, size, now) {
  const unit = 1080 / probe.width;
  squareCtx.fillRect(0, 0, 256, 256);
  squareCtx.drawImage(probe, left, top, size, size, 0, 0, 256, 256);
  rememberFaces(faceDetector.detect(square).detections, left * unit, top * unit, unit * size / 256, now);
}

/** Suit de près un visage déjà trouvé. */
function followFace(face, now) {
  const unit = 1080 / probe.width;
  const size = Math.min(540, Math.max(200, face.w / unit * 3));
  const left = Math.min(540 - size, Math.max(0, (face.x + face.w / 2) / unit - size / 2));
  const top = Math.min(960 - size, Math.max(0, (face.y + face.h / 2) / unit - size / 2));
  scanSquare(left, top, size, now);
}

/** Les recherches balaient l'image à tour de rôle : haut, bas, milieu, puis tout d'un coup. */
function scanNext(now) {
  const turn = faceScan++ % 4;
  if (turn < 3) scanSquare(0, [0, 420, 210][turn], 540, now);
  else rememberFaces(faceDetector.detect(probe).detections, 0, 0, 1080 / probe.width, now);
}

function findFaces(paint) {
  const now = performance.now();
  paint(probeCtx, probe.width, probe.height, 1);
  faces = faces.filter((face) => now - face.seen < FACE_HOLD);

  const oldest = faces.reduce((old, face) => (!old || face.seen < old.seen ? face : old), null);
  const slow = faceCost > 10; // ms par recherche : sur un téléphone lent on en fait moins
  let searches = 0;
  if (oldest && (!slow || faceTurn++ % 3)) {
    followFace(oldest, now);
    searches += 1;
  }
  while (searches < (slow ? 1 : 2)) {
    scanNext(now);
    searches += 1;
  }
  faceCost += ((performance.now() - now) / searches - faceCost) * 0.1;
}
// --- Rendu ------------------------------------------------------------------

/** Réduit la zone à quelques pixels : les traits sont détruits, on ne peut pas les retrouver. */
function crush(c, x, y, w, h) {
  middleCtx.drawImage(c.canvas, x, y, w, h, 0, 0, middle.width, middle.height);
  tinyCtx.imageSmoothingQuality = 'high';
  tinyCtx.drawImage(middle, 0, 0, tiny.width, tiny.height);
  c.imageSmoothingQuality = 'high';
  c.drawImage(tiny, x, y, w, h);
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
    // Tant qu'on ne sait pas où sont les visages, on floute tout plutôt que d'en laisser passer un.
    crush(c, 0, 0, width, height);
    showFilterStatus('Chargement du filtre…');
    return;
  }

  const now = performance.now();
  for (const face of faces) {
    const grow = zoomed * (1 + (now - face.seen) / 1500);
    // Plus ça bouge vite, plus la zone est large.
    const travel = Math.min(face.w, face.speed * (now - face.seen + 50)) * 2 * zoomed;
    const w = face.w * 1.7 * grow + travel, h = face.h * 2 * grow + travel;
    const cx = width / 2 + (face.x + face.w / 2 - width / 2) * zoomed;
    const cy = height / 2 + (face.y + face.h * 0.42 - height / 2) * zoomed;
    const left = Math.max(0, cx - w / 2), top = Math.max(0, cy - h / 2);
    const right = Math.min(width, cx + w / 2), bottom = Math.min(height, cy + h / 2);
    if (right - left < 2 || bottom - top < 2) continue;
    c.save();
    c.beginPath();
    c.ellipse(cx, cy, w / 2, h / 2, 0, 0, Math.PI * 2);
    c.clip();
    crush(c, left, top, right - left, bottom - top);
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
const bubbles = CAMERA_FILTERS.map(({ name, icon }) => {
  const bubble = document.createElement('button');
  bubble.className = 'bubble';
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
    else if (Math.abs(moved) > 30) chooseFilter(cameraFilter - Math.sign(moved));
    else if (touched >= 0) chooseFilter(touched);
    else layoutTray();
  });
}
tray.addEventListener('touchstart', (event) => event.preventDefault(), { passive: false });
layoutTray();
