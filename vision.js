'use strict';
// Recherche des visages et de la personne dans l'image. Tourne à part, dans un Worker : l'écran, les
// doigts et la vidéo ne l'attendent jamais. Si le téléphone ne le permet pas, la page s'en sert directement.

(() => {
const MEDIAPIPE = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.5.0';
const FACE_MODEL = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/'
  + 'face_landmarker/float16/1/face_landmarker.task';
const FINDER_MODEL = 'https://storage.googleapis.com/mediapipe-models/face_detector/'
  + 'blaze_face_short_range/float16/1/blaze_face_short_range.tflite';

const PERSON_MODEL = 'https://storage.googleapis.com/mediapipe-models/image_segmenter/'
  + 'selfie_segmenter/float16/1/selfie_segmenter.tflite';

const FACE_HOLD = 1200; // ms : un visage perdu de vue un instant reste caché
// De combien le flou dépasse le contour mesuré, vers le front, le menton et les oreilles.
const COVER_TOP = 0.3, COVER_CHIN = 0.12, COVER_SIDES = 0.22;
// Ovale de secours, par rapport au carré que donne le détecteur.
const OVAL_WIDTH = 1.25, OVAL_HEIGHT = 1.6, OVAL_MIDDLE = 0.4;

const models = {};
let probe = { width: 720, height: 1280 }; // image en cours
let square = null, squareCtx = null;      // morceau agrandi ou réduit
let faces = [];
let faceScan = 0;
let faceId = 0;
let scannedAt = -Infinity;
let library = null;

const openLibrary = () => {
  library ??= (async () => {
    const tools = await import(`${MEDIAPIPE}/vision_bundle.mjs`);
    return { tools, files: await tools.FilesetResolver.forVisionTasks(`${MEDIAPIPE}/wasm`) };
  })().catch((error) => {
    library = null;
    throw error;
  });
  return library;
};

// L'outil ne supporte pas deux chargements à la fois : ils passent l'un après l'autre.
let line = Promise.resolve();
function load(kind) {
  const turn = line.then(() => open(kind));
  line = turn.catch(() => {});
  return turn;
}

async function open(kind) {
  const { tools, files } = await openLibrary();
  const setup = (modelAssetPath) => ({ baseOptions: { modelAssetPath, delegate: 'CPU' }, runningMode: 'IMAGE' });
  if (kind === 'person') {
    if (!models.person) models.person = await tools.ImageSegmenter.createFromOptions(files, {
      ...setup(PERSON_MODEL), outputConfidenceMasks: true, outputCategoryMask: false,
    });
    return;
  }
  if (!models.finder) models.finder = await tools.FaceDetector.createFromOptions(files, {
    ...setup(FINDER_MODEL), minDetectionConfidence: 0.35,
  });
  if (!models.outline) models.outline = await tools.FaceLandmarker.createFromOptions(files, {
    ...setup(FACE_MODEL), numFaces: 3, minFaceDetectionConfidence: 0.4, minFacePresenceConfidence: 0.6,
  });
  square = typeof OffscreenCanvas === 'undefined'
    ? Object.assign(document.createElement('canvas'), { width: 256, height: 256 }) : new OffscreenCanvas(256, 256);
  squareCtx = square.getContext('2d', { alpha: false, willReadFrequently: true });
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
  return models.outline.detect(image).faceLandmarks.map((landmarks) => {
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
  return models.finder.detect(image).detections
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

function scanNext(now, onlyBig) {
  const turn = faceScan++;
  const zones = turn % 2 && !onlyBig ? SMALL_ZONES : BIG_ZONES;
  const zone = zones[(onlyBig ? turn : turn >> 1) % zones.length];
  for (const found of ovalsIn(zone, cutZone(zone), 0.45)) {
    const known = faces.find((face) => isSameFace(face, found));
    if (known) {
      if (known.seen < now) moveFace(known, found, now);
      continue;
    }
    // Nouveau : on vérifie tout de suite de plus près, pour ne pas prendre un objet pour un visage.
    const confirmed = lookCloser(found, 0.7);
    if (confirmed) faces.push({ ...confirmed, id: faceId += 1, vx: 0, vy: 0, seen: now });
  }
}

/** Visages dans l'image prise à `now`. `fresh` : le filtre vient d'être choisi, on cherche partout. */
function findFaces(image, now, fresh, hints = []) {
  probe = image;
  if (fresh) {
    faces = [];
    faceScan = 0;
  }
  faces = faces.filter((face) => now - face.seen < FACE_HOLD);

  // Chaque visage connu est retrouvé dans cette image-ci, celle qui sera montrée : le flou tombe juste.
  let lost = false;
  for (const face of faces) {
    const ahead = Math.min(250, now - face.seen);
    const expected = { ...face, x: face.x + face.vx * ahead, y: face.y + face.vy * ahead, ...hints.find(({ id }) => id === face.id) };
    const found = lookCloser(expected, 0.35) ?? lookCloser(face, 0.35);
    if (found) moveFace(face, found, now);
    else if (now - face.seen < 500) lost = true;
  }
  // Puis on cherche de nouveaux visages, quelques fois par seconde : le reste du temps, les suivre suffit.
  const everywhere = fresh || lost; // visage qui vient d'échapper : on le cherche partout
  if (everywhere || !faces.length || now - scannedAt > 220) {
    scannedAt = now;
    for (let i = 0; i < (faces.length && !everywhere ? 3 : 4); i += 1) scanNext(now, everywhere);
  }  return faces;
}

const person = new Float32Array(256 * 256);
const stack = new Int32Array(256 * 256);

/** Parcourt chaque morceau d'un seul tenant où `inside` est vrai : `done(début, fin)` dans `stack`. */
function eachPiece(inside, done) {
  const seen = new Uint8Array(256 * 256);
  let end = 0;
  for (let first = 0; first < seen.length; first += 1) {
    if (seen[first] || !inside(first)) continue;
    const start = end;
    stack[end++] = first;
    seen[first] = 1;
    for (let k = start; k < end; k += 1) {
      const at = stack[k], x = at % 256;
      for (const next of [x > 0 ? at - 1 : -1, x < 255 ? at + 1 : -1, at - 256, at + 256]) {
        if (next < 0 || next >= seen.length || seen[next] || !inside(next)) continue;
        seen[next] = 1;
        stack[end++] = next;
      }
    }
    done(start, end);
  }
}

/** Transparence de chaque point : 255 sur la personne, 0 sur le décor. */
function findPerson(image, now, fresh) {
  const result = models.person.segment(image), found = result.confidenceMasks[0].getAsFloat32Array();
  for (let i = 0; i < person.length; i += 1) {
    // Les bords immobiles ne tremblent pas ; ce qui bouge change tout de suite, sans traînée.
    const gap = found[i] - person[i];
    person[i] += gap * (fresh ? 1 : Math.min(1, 0.5 + Math.abs(gap) * 1.5));
  }
  result.close();

  // Seulement la personne : les bouts isolés du décor partent, les petits trous dans le corps se bouchent.
  const pieces = [];
  eachPiece((i) => person[i] > 0.25, (start, end) => {
    let solid = 0;
    for (let k = start; k < end; k += 1) if (person[stack[k]] > 0.5) solid += 1;
    pieces.push({ solid, list: stack.slice(start, end) });
  });
  const biggest = Math.max(0, ...pieces.map(({ solid }) => solid));
  const clean = Float32Array.from(person);
  for (const { solid, list } of pieces) if (solid < biggest * 0.12) for (const i of list) clean[i] = 0;
  eachPiece((i) => clean[i] <= 0.5, (start, end) => {
    if (end - start < 120) for (let k = start; k < end; k += 1) clean[stack[k]] = 1;
  });

  const pixels = new Uint8ClampedArray(256 * 256 * 4);
  for (let i = 0; i < clean.length; i += 1) {
    const part = Math.min(1, Math.max(0, (clean[i] - 0.35) / 0.45));
    pixels[i * 4 + 3] = part * part * (3 - 2 * part) * 255;
  }
  return pixels;
}

const look = (kind, ...details) => (kind === 'person' ? findPerson : findFaces)(...details);

if (typeof document !== 'undefined') {
  self.Vision = { load, look };
  return;
}
self.onmessage = async ({ data: { kind, image, now, fresh, hints } }) => {
  try {
    if (!image) {
      await load(kind);
      // Le premier calcul est toujours lent : on le fait à vide, avant le premier vrai.
      const blank = new OffscreenCanvas(kind === 'person' ? 256 : 720, kind === 'person' ? 256 : 1280);
      blank.getContext('2d').fillRect(0, 0, 1, 1);
      look(kind, blank, 0, true);
      self.postMessage({ kind, loaded: true });
      return;
    }
    const found = look(kind, image, now, fresh, hints);
    image.close();
    self.postMessage({ kind, found, now }, kind === 'person' ? [found.buffer] : []);
  } catch (error) {
    self.postMessage({ kind, error: String(error) });
  }
};
})();