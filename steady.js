'use strict';
// Stabilisateur : mesure de combien l'image a bougé depuis la précédente, sépare le tremblement de la main
// du mouvement voulu, et décale l'image dans l'autre sens. La marge vient du zoom : plus on zoome, plus il y en a.

const STEADY_CROP = 1.05; // sans zoom, on rogne un tout petit peu les bords pour pouvoir décaler l'image
const STEADY_W = 90, STEADY_H = 160, STEADY_PIXEL = 1080 / STEADY_W;
const STEADY_SIGHT = 2;   // on mesure au plus à ×2 : à fort zoom, l'image saute trop loin pour être suivie
const STEADY_REACH = 45;  // au-delà (en pixels sans zoom), c'est un mouvement voulu : l'image suit
const STEADY_BUDGET = 22; // ms par image, sur 33 : au-delà, la vidéo perdrait des images et on s'arrête un moment

let steady = { x: 0, y: 0 }; // décalage de l'image affichée, en pixels de 1080 x 1920
let viewZoom = STEADY_CROP;  // zoom réel de l'image affichée, bords rognés compris
let steadyTiny = null, steadySmall = null;
let steadyLast = null;       // { frame, rel, at } : image précédente, et où en était le décor
let steadyRef = null;        // image à laquelle on compare : la même plusieurs fois de suite, pour ne pas dériver
let steadyMove = STAY;
let steadyPath = { x: 0, y: 0 }; // trajet adouci
let steadySpeed = { x: 0, y: 0 }; // vitesse du geste voulu, en pixels par seconde, sans le tremblement
let steadyCost = 0;
let steadyRest = 0;          // arrêté jusqu'à cette heure
let steadyPause = 8000;      // de plus en plus long, pour ne pas s'arrêter et repartir sans cesse
let steadySpots = {};

/** Points regardés. En selfie on évite la personne : si elle bouge la tête, le décor ne doit pas la suivre. */
function steadyTrack(frame) {
  steadySpots[facing] ??= (() => {
    const spots = [];
    for (let y = 6; y < STEADY_H - 5; y += 6) {
      for (let x = 5; x < STEADY_W - 4; x += 5) {
        if (facing === 'user' && Math.abs(x / STEADY_W - 0.5) < 0.32 && y > STEADY_H * 0.2) continue;
        spots.push(x, y);
      }
    }
    return spots;
  })();
  return { ref: frame, spots: steadySpots[facing], cx: STEADY_W / 2 - 0.5, cy: STEADY_H / 2 - 0.5, radius: 55 };
}

function steadyLook(zoomed) {
  steadyTiny ??= makeCanvas(STEADY_W, STEADY_H).getContext('2d', { alpha: false, willReadFrequently: true });
  steadySmall ??= makeCanvas(STEADY_W * 4, STEADY_H * 4).getContext('2d', { alpha: false });
  steadyTiny.imageSmoothingQuality = 'medium';
  paintCamera(steadySmall, STEADY_W * 4, STEADY_H * 4, zoomed);
  steadyTiny.drawImage(steadySmall.canvas, 0, 0, STEADY_W, STEADY_H);
  return { levels: grayLevels(steadyTiny.getImageData(0, 0, STEADY_W, STEADY_H).data, STEADY_W, STEADY_H) };
}

/** Appelé avant de dessiner chaque image : met `steady` à jour. */
function holdSteady(zoomed) {
  const now = performance.now(), rel = zoomed / lensZoom, key = cameraKey(), sight = Math.min(rel, STEADY_SIGHT);
  if (!steadyLast || steadyLast.key !== key || now - steadyLast.time > 400) {
    steadyLast = steadyRef = null;
    steadyPath = { x: 0, y: 0 };
    steadySpeed = { x: 0, y: 0 };
  }
  let at = steadyLast?.at ?? { x: 0, y: 0 }, frame = null;
  if (now >= steadyRest) {
    frame = steadyLook(sight * lensZoom);
    if (steadyLast?.frame) {
      const far = Math.hypot(steadyMove.x, steadyMove.y) > 8;
      if (!steadyRef || far || steadyRef.sight !== sight || ++steadyRef.age > 20) {
        steadyRef = { track: steadyTrack(steadyLast.frame), at: steadyLast.at, sight, age: 0 };
        steadyMove = STAY;
      }
      const found = measure(steadyRef.track, frame, steadyMove);
      if (found) {
        steadyMove = found;
        at = { x: steadyRef.at.x + found.x * STEADY_PIXEL / sight, y: steadyRef.at.y + found.y * STEADY_PIXEL / sight };
      } else steadyRef = null; // geste trop rapide, ou image unie : rien à corriger
    }
    steadyCost += (performance.now() - now - steadyCost) * 0.08;
    if (steadyCost > STEADY_BUDGET || pace.level === SEARCH_RESTS.length - 1) {
      steadyRest = now + steadyPause;
      steadyPause = Math.min(120000, steadyPause * 3);
      steadyCost = 0;
      steadyRef = null;
    }
  }
  // Petit écart : l'image tient en place. Plus l'écart grandit, plus elle suit la main.
  const wait = steadyLast ? now - steadyLast.time : 33;
  const roomX = 540 * (1 - 1 / rel), roomY = 960 * (1 - 1 / rel);
  // Geste voulu (tourner le téléphone) : l'image avance à la même vitesse, tremblement en moins.
  if (steadyLast && wait > 0) {
    const part = 1 - Math.exp(-wait / 250), before = steadyLast.at;
    steadySpeed.x += ((at.x - before.x) / wait * 1000 - steadySpeed.x) * part;
    steadySpeed.y += ((at.y - before.y) / wait * 1000 - steadySpeed.y) * part;
  }
  const meant = Math.max(0, Math.min(1, (Math.hypot(steadySpeed.x, steadySpeed.y) - 40) / 80)) * wait / 1000;
  let x = steadyPath.x + steadySpeed.x * meant - at.x, y = steadyPath.y + steadySpeed.y * meant - at.y;
  const reach = (room) => Math.max(1, Math.min(STEADY_REACH, room * 0.85));
  const effort = Math.min(1, Math.hypot(x / reach(roomX), y / reach(roomY)));
  const keep = Math.exp(-wait / (60 + 1100 * (1 - effort) ** 2));
  x = Math.max(-roomX, Math.min(roomX, x * keep));
  y = Math.max(-roomY, Math.min(roomY, y * keep));
  steadyPath = { x: at.x + x, y: at.y + y };
  steady = { x: x * rel, y: y * rel };
  steadyLast = { frame, at, key, time: now };
}