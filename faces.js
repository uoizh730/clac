'use strict';
// Filtres de la caméra. Les visages sont cherchés sur le téléphone (vision.js) : aucune image n'est envoyée.
// Pour ajouter un filtre : une entrée dans EXTRA_FILTERS (filters.js).
const CAMERA_FILTERS = [
  { id: 'none', name: 'Sans filtre', icon: '<path d="M5 19L19 5"/><circle cx="12" cy="12" r="9"/>' },
  {
    id: 'noface',
    name: 'No face',
    icon: '<circle cx="12" cy="12" r="11" stroke-dasharray="2.6 2.16"/>'
      + '<text x="12" y="11">NO</text><text x="12" y="17.4">FACE</text>',
    load: () => loadVision('face'),
    paint: (c, zoomed, paint) => paintNoFace(c, zoomed, paint),
  },
  ...EXTRA_FILTERS,
];
let cameraFilter = 0;

// --- Recherche dans l'image -------------------------------------------------

// --- La caméra d'abord ------------------------------------------------------
// Si les images s'espacent quand un filtre est mis, le téléphone est trop chargé (chaud, batterie faible) :
// on cherche les visages moins souvent. Le suivi garde le filtre en place entre deux recherches.
const SEARCH_RESTS = [60, 160, 350, 700]; // ms au moins entre deux recherches
const pace = { level: 0, gap: 33, usual: 34, last: 0, changed: 0 };

function watchPace(filtered) {
  const now = performance.now(), gap = now - pace.last;
  pace.last = now;
  if (gap > 1200) return; // l'appli revient de l'arrière-plan
  pace.gap += (gap - pace.gap) * 0.15;
  if (!filtered) { // sans filtre : le rythme normal de la caméra (plus lent dans le noir)
    pace.usual += (Math.min(70, gap) - pace.usual) * 0.05;
    return;
  }
  const limit = Math.max(42, pace.usual * 1.3);
  if (pace.gap > limit && now - pace.changed > 500) setPace(pace.level + (pace.gap > limit * 2 ? 2 : 1));
  else if (pace.gap < limit * 0.9 && now - pace.changed > 6000) setPace(pace.level - 1);
}

function setPace(level) {
  pace.level = Math.max(0, Math.min(SEARCH_RESTS.length - 1, level));
  pace.changed = performance.now();
}
const FACE_HOLD = 1200; // ms : un visage perdu de vue un instant reste caché
let faces = [];         // { id, points, anchor, x, y, w, h, seen } en pixels de l'image sans zoom
let tracks = new Map(); // id -> { face, track, slip } : où en est chaque visage sur l'image du moment
let facesAt = -Infinity;    // heure de la dernière image fouillée

const makeCanvas = (width, height) => Object.assign(document.createElement('canvas'), { width, height });
const makeSender = (width, height) => {
  const canvas = typeof OffscreenCanvas === 'undefined' ? makeCanvas(width, height) : new OffscreenCanvas(width, height);
  return { canvas, c: canvas.getContext('2d', { alpha: false }) };
};
const blocks = makeCanvas(128, 128);
const blocksCtx = blocks.getContext('2d', { alpha: false });

let seeker = null;       // Worker, ou false s'il ne marche pas sur ce téléphone
let seekerWaits = {};    // chargements demandés au Worker
const visionLoads = {};  // 'face' -> promesse
const visionReady = {};
let asked = null;        // { kind, answer, frames } : une seule recherche à la fois
let askCost = 0;         // ms pour préparer et envoyer une image à fouiller
let restUntil = 0;       // pause entre deux recherches : le téléphone ne chauffe pas et la vidéo reste fluide

function openSeeker() {
  const worker = seeker = new Worker('vision.js');
  const giveUp = () => {
    Object.values(seekerWaits).forEach(({ reject }) => reject(new Error('worker')));
    seekerWaits = {};
    asked = null;
  };
  worker.onerror = giveUp;
  worker.onmessage = ({ data: { kind, loaded, error, found, now } }) => {
    if (worker !== seeker) return;
    const wait = seekerWaits[kind];
    if (wait) {
      if (!loaded && !error) return;
      delete seekerWaits[kind];
      if (loaded) wait.resolve(); else wait.reject(new Error(error));
      return;
    }
    const question = asked;
    asked = null;
    const spent = performance.now() - now;
    restUntil = now + Math.max(SEARCH_RESTS[pace.level], spent * (1.25 + pace.level), askCost * 10);
    if (!error) question?.answer(found, now);
  };
}

async function askSeeker(kind) {
  if (!seeker) openSeeker();
  await new Promise((resolve, reject) => {
    seekerWaits[kind] = { resolve, reject };
    seeker.postMessage({ kind });
    setTimeout(() => reject(new Error('trop long')), 30000);
  });
}

function loadVision(kind) {
  visionLoads[kind] ??= (async () => {
    if (seeker !== false) {
      try {
        await askSeeker(kind);
        visionReady[kind] = true;
        return;
      } catch (error) {
        delete seekerWaits[kind];
        if (!navigator.onLine) throw error;
      }
    }
    // Pas de Worker possible : on cherche depuis la page, moins souvent.
    await Vision.load(kind);
    if (seeker) seeker.terminate();
    seeker = false;
    for (const other of Object.keys(visionReady)) {
      if (other !== kind) await Vision.load(other);
    }
    asked = null;
    visionReady[kind] = true;
  })().catch((error) => {
    delete visionLoads[kind];
    throw error;
  });
  return visionLoads[kind];
}

/** Peut-on envoyer une image ? Si le Worker ne répond plus du tout, on en relance un. */
function canAsk() {
  if (!asked) return performance.now() >= restUntil;
  asked.frames += 1;
  if (asked.frames > 150 && seeker) {
    seeker.terminate();
    seeker = null;
    asked = null;
    for (const kind of Object.keys(visionReady)) {
      delete visionReady[kind];
      delete visionLoads[kind];
      loadVision(kind).catch(() => {});
    }
  }
  return false;
}

/** `hints` : où le suivi voit déjà les visages, pour que la recherche regarde au bon endroit. */
async function ask(kind, { canvas }, now, fresh, answer, hints = []) {
  if (seeker === false) {
    const began = performance.now();
    answer(Vision.look(kind, canvas, now, fresh, hints), now);
    restUntil = performance.now() + (performance.now() - began) * 2;
    return;
  }
  const question = asked = { kind, answer, frames: 0 };
  const image = canvas.transferToImageBitmap?.() ?? await createImageBitmap(canvas);
  if (asked === question) seeker.postMessage({ kind, image, now, fresh, hints }, [image]);
}

const probe = makeSender(720, 1280);
const FACES_FRESH = 2000; // ms : au-delà, on ne sait plus où sont les visages

function askFaces(frame, paint) {
  const began = performance.now();
  paint(probe.c, 720, 1280, 1);
  const hints = [...tracks.values()].map(({ face, track }) => {
    const motion = motionOf(track), size = Math.hypot(motion.p, motion.q);
    const { x, y } = carried(motion, face.x + face.w / 2, face.y + face.h / 2);
    return { id: face.id, x: x - face.w * size / 2, y: y - face.h * size / 2, w: face.w * size, h: face.h * size };
  });
  ask('face', probe, frame.time, frame.time - facesAt > 700, (found, at) => {
    if (frame.facing !== cameraKey()) return; // l'autre caméra est arrivée entre-temps
    facesAt = at;
    faces = found;
    const next = new Map();
    for (const face of found) {
      const old = tracks.get(face.id);
      // Pas revu cette fois-ci (caché, tourné) : on continue de suivre l'image où on l'avait vu.
      if (face.seen < at && old) {
        next.set(face.id, old);
        continue;
      }
      const cx = face.x + face.w / 2, cy = face.y + face.h / 2, rx = Math.max(90, face.w * 0.42), ry = Math.max(90, face.h * 0.42);
      const track = catchUp(makeTrack(frame, cx - rx, cy - ry, cx + rx, cy + ry,
        (x, y) => ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 < 1));
      const slip = { x: 0, y: 0 };
      if (old && face.anchor && old.face.anchor) {
        // L'objet rejoint sa nouvelle place en douceur au lieu de sauter.
        const before = carried(motionOf(old.track), old.face.anchor.x, old.face.anchor.y);
        const after = carried(motionOf(track), face.anchor.x, face.anchor.y);
        const x = before.x + old.slip.x - after.x, y = before.y + old.slip.y - after.y;
        if (Math.hypot(x, y) < face.w * 0.25) Object.assign(slip, { x, y });
      }
      next.set(face.id, { face, track, slip });
    }
    tracks = next;
  }, hints);
  if (seeker) askCost += (performance.now() - began - askCost) * 0.4;
}

/** Suit les visages sur l'image du moment, et relance la recherche quand elle est libre. */
function followFaces(paint) {
  if (!visionReady.face) return false;
  const frame = seeFrame(paint);
  if (frame) {
    if (frame.facing !== facesFacing) {
      facesFacing = frame.facing;
      facesAt = -Infinity;
      tracks.clear();
    }
    for (const { track } of tracks.values()) advance(track, frame);
    if (canAsk()) askFaces(frame, paint);
  }
  return performance.now() - facesAt < FACES_FRESH;
}
let facesFacing = '';

// Tant qu'on choisit un filtre, les visages restent suivis doucement : changer est instantané.
let trayUsedAt = -Infinity;
const choosing = () => state === 'idle' && performance.now() - trayUsedAt < 8000;
const FACE_FILTERS = CAMERA_FILTERS.filter(({ load }) => load);

function keepWarm(paint) {
  if (!choosing() || !visionReady.face || FACE_FILTERS.includes(CAMERA_FILTERS[cameraFilter])) return;
  const frame = seenFrames.at(-1)?.time >= performance.now() - 12 ? seenFrames.at(-1) : seeFrame(paint);
  if (!frame) return;
  if (frame.facing !== facesFacing) tracks.clear();
  for (const { track } of tracks.values()) advance(track, frame);
  if (canAsk() && frame.time - facesAt > 350) askFaces(frame, paint);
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
  if (!followFaces(paint)) {
    // Tant qu'on ne sait pas où sont les visages, on cache tout plutôt que d'en laisser passer un.
    pixelate(c, 0, 0, 9, 16, width / 9);
    showFilterStatus(visionReady.face ? '' : 'Chargement du filtre…');
    return;
  }
  let shown = 0;
  for (const { face, track } of tracks.values()) {
    if (facesAt - face.seen > FACE_HOLD) continue;
    shown += 1;
    const motion = motionOf(track), cx = face.x + face.w / 2, cy = face.y + face.h / 2;
    // Plus ça bouge vite, ou plus il y a longtemps qu'on ne l'a pas revu, plus le flou déborde.
    const travel = Math.hypot(track.speed.x, track.speed.y) * TINY * 22;
    const grow = 1.06 + Math.min(0.25, travel / face.w) + Math.min(0.12, (facesAt - face.seen) / 5000);
    const outline = face.points.map(({ x, y }) => {
      const at = carried(motion, cx + (x - cx) * grow, cy + (y - cy) * grow);
      return { x: width / 2 + (at.x - width / 2) * zoomed + steady.x, y: height / 2 + (at.y - height / 2) * zoomed + steady.y };
    });
    const xs = outline.map(({ x }) => x), ys = outline.map(({ y }) => y);
    const left = Math.min(...xs), top = Math.min(...ys), w = Math.max(...xs) - left, h = Math.max(...ys) - top;
    // De profil le visage est étroit : les carrés gardent la taille d'un visage de face.
    const size = Math.max(w, h * 0.7) / 5;
    c.save();
    c.beginPath();
    for (const { x, y } of outline) c.lineTo(x, y);
    c.closePath();
    c.clip();
    pixelate(c, left, top, Math.ceil(w / size), Math.ceil(h / size), size);
    c.restore();
  }
  showFilterStatus(shown ? '' : 'Aucun visage détecté');
}
/** Appelé sur chaque image, avant qu'elle soit affichée ou enregistrée. */
function paintCameraFilter(c, zoomed, paint) {
  try {
    watchPace(cameraFilter > 0 || choosing());
    const filter = CAMERA_FILTERS[cameraFilter];
    // En ×0,5 les visages sont cherchés dans toute la largeur. Le dessin 3D, lui, garde l'angle de l'objectif normal.
    const whole = (into, w, h, z) => paint(into, w, h, z * lensZoom);
    if (filter.id === 'air') filter.paint(c, zoomed, paint);
    else filter.paint?.(c, zoomed / lensZoom, whole);
    keepWarm(whole);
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

// Charge la recherche des visages d'avance : les filtres sont prêts quand on en choisit un.
document.getElementById('source').addEventListener('playing', () => {
  setTimeout(() => loadVision('face').catch(() => {}).then(prepareSprites), 1500);
}, { once: true });
function toggleTray() {
  trayUsedAt = performance.now();
  if (tray.classList.toggle('open')) loadVision('face').catch(() => {});
}

const noFilter = document.getElementById('no-filter');
noFilter.addEventListener('pointerdown', () => {
  chooseFilter(0);
  tray.classList.remove('open');
});

function chooseFilter(index) {
  trayUsedAt = performance.now();
  const next = Math.min(CAMERA_FILTERS.length - 1, Math.max(0, index));
  if (next !== cameraFilter) {
    CAMERA_FILTERS[cameraFilter].leave?.();
    cameraFilter = next;
    noFilter.hidden = next === 0;
    showFilterStatus('');
    toast(CAMERA_FILTERS[next].name, 1000);
    CAMERA_FILTERS[next].enter?.();
    loadChosen(next);
  }
  layoutTray();
}

function loadChosen(index) {
  CAMERA_FILTERS[index].load?.().catch(() => {
    if (cameraFilter !== index) return;
    chooseFilter(0);
    toast('Filtre indisponible : il faut du réseau la première fois', 3500);
  });
}

/** Un swipe = un filtre, dans un sens ou dans l'autre ; après le dernier, on revient au début. */
function slideFilter(dx) {
  const count = CAMERA_FILTERS.length;
  chooseFilter((cameraFilter - Math.sign(dx) + count) % count);
}

const canSlideFilter = () => tray.classList.contains('open') || cameraFilter > 0;

let traySwipe = null;
tray.addEventListener('pointerdown', (event) => {
  trayUsedAt = performance.now();
  if (event.isPrimary) traySwipe = null; // un doigt perdu par le téléphone ne bloque rien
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
    else if (touched >= 0) {
      chooseFilter(touched);
      airTapped();
    }
    else layoutTray();
  });
}
tray.addEventListener('touchstart', (event) => event.preventDefault(), { passive: false });
layoutTray();
