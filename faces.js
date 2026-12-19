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

const FACE_HOLD = 1200; // ms : un visage perdu de vue un instant reste caché
let faces = [];         // { points, anchor, x, y, w, h, vx, vy, seen } en pixels de l'image sans zoom
let facesAt = -Infinity;    // heure de la dernière image fouillée
let filterSince = 0;        // heure du choix du filtre

const makeCanvas = (width, height) => Object.assign(document.createElement('canvas'), { width, height });
const makeSender = (width, height) => {
  const canvas = typeof OffscreenCanvas === 'undefined' ? makeCanvas(width, height) : new OffscreenCanvas(width, height);
  return { canvas, c: canvas.getContext('2d', { alpha: false }) };
};
const blocks = makeCanvas(128, 128);
const blocksCtx = blocks.getContext('2d', { alpha: false });

let seeker = null;       // Worker, ou false s'il ne marche pas sur ce téléphone
let seekerWaits = {};    // chargements demandés au Worker
const visionLoads = {};  // 'face' | 'person' -> promesse
const visionReady = {};
let asked = null;        // { kind, answer, frames } : une seule recherche à la fois
let restUntil = 0;       // sans Worker : laisse respirer l'écran entre deux recherches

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
  if (!asked) return seeker !== false || performance.now() >= restUntil;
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

async function ask(kind, { canvas }, now, fresh, answer) {
  if (seeker === false) {
    const began = performance.now();
    answer(Vision.look(kind, canvas, now, fresh), now);
    restUntil = performance.now() + (performance.now() - began) * 2;
    return;
  }
  const question = asked = { kind, answer, frames: 0 };
  const image = canvas.transferToImageBitmap?.() ?? await createImageBitmap(canvas);
  if (asked === question) seeker.postMessage({ kind, image, now, fresh }, [image]);
}

const probe = makeSender(720, 1280);
let sentFrame = null;  // { c, zoomed } : image partie à la recherche
let foundFrame = null; // dernière image fouillée

/** Envoie l'image à la recherche, sans attendre, et remet à l'écran la dernière image fouillée : ce qu'on
 *  pose dessus tombe toujours juste, même si ça bouge vite. Renvoie son zoom, ou 0 si rien n'est prêt. */
function findFaces(c, zoomed, paint) {
  if (!visionReady.face) return 0;
  const fresh = facesAt < filterSince;
  if (canAsk()) {
    const now = performance.now();
    sentFrame ??= { c: makeCanvas(c.canvas.width, c.canvas.height).getContext('2d', { alpha: false }) };
    sentFrame.c.drawImage(c.canvas, 0, 0);
    sentFrame.zoomed = zoomed;
    paint(probe.c, 720, 1280, 1);
    ask('face', probe, now, fresh, (found, at) => {
      faces = found;
      facesAt = at;
      [foundFrame, sentFrame] = [sentFrame, foundFrame];
    });
  }
  if (facesAt < filterSince || performance.now() - facesAt > FACE_HOLD) return 0;
  c.drawImage(foundFrame.c.canvas, 0, 0);
  return foundFrame.zoomed;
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

function paintNoFace(c, liveZoom, paint) {
  const { width, height } = c.canvas, zoomed = findFaces(c, liveZoom, paint);
  if (!zoomed) {
    // Tant qu'on ne sait pas où sont les visages, on cache tout plutôt que d'en laisser passer un.
    pixelate(c, 0, 0, 9, 16, width / 9);
    showFilterStatus(visionReady.face ? '' : 'Chargement du filtre…');
    return;
  }
  const now = facesAt;
  for (const face of faces) {
    if (now - face.seen > FACE_HOLD) continue;
    // Entre deux recherches, le contour continue sur sa lancée et s'élargit un peu.
    const age = Math.min(200, now - face.seen);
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
  // Prépare les filtres dès qu'on les regarde : ils sont prêts quand on en choisit un.
  if (tray.classList.toggle('open')) loadVision('face').then(() => loadVision('person')).catch(() => {});
}

const noFilter = document.getElementById('no-filter');
noFilter.addEventListener('pointerdown', () => {
  chooseFilter(0);
  tray.classList.remove('open');
});

function chooseFilter(index) {
  const next = Math.min(CAMERA_FILTERS.length - 1, Math.max(0, index));
  if (next !== cameraFilter) {
    CAMERA_FILTERS[cameraFilter].leave?.();
    cameraFilter = next;
    filterSince = performance.now();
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
