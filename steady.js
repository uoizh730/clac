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
let steadyLast = null;       // { frame, sight, at } : image précédente, et où en était le décor
let steadyRef = null;        // image à laquelle on compare : la même plusieurs fois de suite, pour ne pas dériver
let steadyMove = STAY;
let steadyPath = { x: 0, y: 0 }; // trajet adouci
let steadySpeed = { x: 0, y: 0 }; // vitesse du geste voulu, en pixels par seconde, sans le tremblement
let steadyCost = 0;
let steadyRest = 0;          // arrêté jusqu'à cette heure
let steadyPause = 8000;      // de plus en plus long, pour ne pas s'arrêter et repartir sans cesse

// --- Le téléphone bouge, ou quelqu'un devant ? ------------------------------
// L'image est découpée en petites zones, suivies chacune de leur côté. Quand c'est le téléphone qui bouge,
// tout le décor bouge ensemble. Si une partie du décor n'a pas bougé, le téléphone est immobile.

const ZONES_X = 6, ZONES_Y = 10, ZONE_W = 13, ZONE_H = 14, ZONE_EDGE = 6;
const STILL = 0.08;       // en petits pixels : en dessous, une zone n'a pas bougé
const STILL_FRAMES = 8;   // images de suite sans bouger : à la main, aucune zone n'y arrive
const CALM_SHARE = 0.2;   // part de l'image presque immobile qui passe avant tout autre mouvement

/** Zones d'une image, avec ce qu'il faut pour les retrouver dans les suivantes. Les zones unies sont écartées. */
function steadyZones({ levels }) {
  const zones = [];
  for (let row = 0; row < ZONES_Y; row += 1) {
    for (let column = 0; column < ZONES_X; column += 1) {
      const left = ZONE_EDGE + column * ZONE_W, top = ZONE_EDGE + 4 + row * ZONE_H;
      const looks = levels.map((level) => zoneLook(level, left, top));
      if (!looks[0]) continue;
      // Les gens sont plutôt au milieu, le décor plutôt sur les bords et en haut.
      const edge = column === 0 || column === ZONES_X - 1 || row < 2;
      zones.push({ looks, weight: edge ? 1 : 0.25,
        dx: left + ZONE_W / 2 - STEADY_W / 2, dy: top + ZONE_H / 2 - STEADY_H / 2 });
    }
  }
  return zones;
}

function zoneLook({ g, w, scale }, left, top) {
  const step = scale === 1 ? 2 : 1, x0 = Math.round(left / scale), y0 = Math.round(top / scale), spots = [];
  let mean = 0, mx = 0, my = 0;
  for (let y = 0; y < ZONE_H / scale; y += step) {
    for (let x = 0; x < ZONE_W / scale; x += step) {
      const i = (y0 + y) * w + x0 + x, gx = (g[i + 1] - g[i - 1]) / 2, gy = (g[i + w] - g[i - w]) / 2;
      spots.push(x0 + x, y0 + y, g[i], gx, gy);
      mean += g[i];
      mx += gx;
      my += gy;
    }
  }
  const count = spots.length / 5;
  let xx = 0, xy = 0, yy = 0;
  for (let k = 0; k < spots.length; k += 5) {
    spots[k + 2] -= mean / count;
    spots[k + 3] -= mx / count;
    spots[k + 4] -= my / count;
    xx += spots[k + 3] ** 2;
    xy += spots[k + 3] * spots[k + 4];
    yy += spots[k + 4] ** 2;
  }
  const area = xx * yy - xy * xy, weak = (xx + yy - Math.hypot(xx - yy, 2 * xy)) / 2;
  return weak < count * 1.5 ? null : { spots: Float32Array.from(spots), xx, xy, yy, area, scale };
}

/** Retrouve une zone dans `frame` en partant de (x, y). Renvoie null si elle a changé (cachée, floue). */
function followZone(zone, frame, x, y) {
  const fromX = x, fromY = y;
  for (const level of [1, 0]) {
    const look = zone.looks[level], into = frame.levels[level];
    if (!look) continue;
    const { spots, xx, xy, yy, area, scale } = look, count = spots.length / 5;
    let misfit = 0;
    for (let round = 0; round < 6; round += 1) {
      let bx = 0, by = 0, mean = 0, seen = 0;
      misfit = 0;
      for (let k = 0; k < spots.length; k += 5) {
        const here = peek(into, spots[k] + x / scale, spots[k + 1] + y / scale);
        if (here < 0) continue;
        zoneSeen[seen] = here;
        zoneSpot[seen] = k;
        seen += 1;
        mean += here;
      }
      if (seen < count * 0.7) return null;
      mean /= seen;
      for (let n = 0; n < seen; n += 1) {
        const k = zoneSpot[n], gap = zoneSeen[n] - mean - spots[k + 2];
        bx += spots[k + 3] * gap;
        by += spots[k + 4] * gap;
        misfit += Math.abs(gap);
      }
      misfit /= seen;
      const mx = (yy * bx - xy * by) / area * scale, my = (xx * by - xy * bx) / area * scale;
      x -= mx;
      y -= my;
      if (Math.hypot(x - fromX, y - fromY) > 8) return null;
      if (Math.abs(mx) + Math.abs(my) < 0.01) break;
    }
    if (level === 0 && misfit > 9) return null;
  }
  return { x, y };
}
const zoneSeen = new Float32Array(100), zoneSpot = new Int16Array(100);

/** Mouvement du décor depuis l'image de référence, ou null si rien ne ressort clairement. */
function steadyMotion(ref, frame, start) {
  const seen = [];
  let all = 0;
  for (const zone of ref.zones) {
    all += zone.weight;
    const { dx, dy, weight } = zone;
    const at = followZone(zone, frame, start.x + start.a * dx - start.b * dy, start.y + start.b * dx + start.a * dy);
    zone.still = at && Math.hypot(at.x, at.y) < STILL ? (zone.still ?? 0) + 1 : 0;
    if (at) seen.push({ x: at.x, y: at.y, dx, dy, weight });
  }
  if (all < 3) return null; // image trop unie
  const near = (one, m, reach) => Math.hypot(one.x - m.x - m.a * one.dx + m.b * one.dy, one.y - m.y - m.b * one.dx - m.a * one.dy) < reach;
  const share = (m, reach) => seen.reduce((sum, one) => sum + (near(one, m, reach) ? one.weight : 0), 0) / all;

  // Téléphone posé : une partie du décor n'a pas bougé du tout depuis plusieurs images.
  const held = ref.zones.reduce((most, zone) => Math.max(most, zone.still), 0);
  const pairs = ref.zones.filter((zone) => zone.still >= STILL_FRAMES).length;
  if (pairs >= 2 || held >= STILL_FRAMES * 1.5 || (start.resting && held >= 3)) return { ...STAY, resting: true, doubt: 0 };  // Il était posé et le décor est caché : on ne croit qu'il bouge que si presque toute l'image le dit, ou si ça dure.
  if (start.resting) {
    const doubt = start.doubt + 1, moved = commonMotion(seen, share, near, STAY, false);
    // Image entièrement changée, ou doute qui dure : au bout d'un moment, on repart de zéro.
    const lost = doubt > 150 || (doubt > 75 && seen.reduce((sum, one) => sum + one.weight, 0) < all * 0.3);
    if (!lost && (doubt < 5 || !moved || moved.agree < (doubt < 75 ? 0.65 : 0.4))) return { ...STAY, resting: true, doubt };
    return null; // repris en main : on repart de l'image d'avant
  }

  // Sinon, on part du décor resté presque en place s'il y en a, ou du mouvement que le plus de zones partagent.
  return commonMotion(seen, share, near, start, share(start, 0.15) >= CALM_SHARE);
}

function commonMotion(seen, share, near, start, calm) {
  let best = start;
  if (!calm) {
    let most = 0;
    for (const one of seen) {
      const guess = { a: start.a, b: start.b, x: one.x - start.a * one.dx + start.b * one.dy, y: one.y - start.b * one.dx - start.a * one.dy };
      const agree = share(guess, 0.7);
      if (agree > most) { most = agree; best = guess; }
    }
  }
  for (const reach of calm ? [0.3, 0.2] : [0.9, 0.6, 0.45]) {
    const kept = seen.filter((one) => near(one, best, reach));
    let w = 0, x = 0, y = 0, dx = 0, dy = 0;
    for (const one of kept) {
      w += one.weight;
      x += one.x * one.weight;
      y += one.y * one.weight;
      dx += one.dx * one.weight;
      dy += one.dy * one.weight;
    }
    if (!w) return null;
    x /= w; y /= w; dx /= w; dy /= w;
    // Petite rotation et petit agrandissement, seulement si les zones le montrent bien.
    let size = 300 * w, grow = start.a * size, spin = start.b * size;
    for (const one of kept) {
      const ox = one.dx - dx, oy = one.dy - dy, ux = one.x - x, uy = one.y - y;
      size += (ox * ox + oy * oy) * one.weight;
      grow += (ox * ux + oy * uy) * one.weight;
      spin += (ox * uy - oy * ux) * one.weight;
    }
    const a = grow / size, b = spin / size;
    best = { a, b, x: x - a * dx + b * dy, y: y - b * dx - a * dy };
  }
  best.agree = share(best, 0.6);
  return best.agree >= (calm ? CALM_SHARE * 0.75 : 0.35) ? best : null;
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
    steadyMove = STAY;
  }
  let at = steadyLast?.at ?? { x: 0, y: 0 }, frame = null;
  if (now >= steadyRest) {
    frame = steadyLook(sight * lensZoom);
    if (steadyMove.resting && steadyLast?.frame && steadyLast.sight !== sight) {
      steadyRef = null; // téléphone posé et zoom en cours : seul le zoom change l'image
    } else if (steadyLast?.frame) {
      const far = Math.hypot(steadyMove.x, steadyMove.y) > 5;
      // Téléphone posé : on garde longtemps la même référence, pour ne pas dériver avec ce qui bouge devant.
      if (!steadyRef || far || steadyRef.sight !== sight || ++steadyRef.age > (steadyMove.doubt ? Infinity : steadyMove.resting ? 240 : 20)) {
        // Zoom en cours : le décor grossit depuis la dernière image, ce n'est pas un mouvement.
        const grown = steadyLast.sight ? sight / steadyLast.sight - 1 : 0;
        steadyRef = { zones: steadyZones(steadyLast.frame), at: steadyLast.at, sight: steadyLast.sight, age: 0 };
        steadyMove = { ...STAY, a: grown, resting: steadyMove.resting, doubt: steadyMove.doubt };
      }
      const found = steadyMotion(steadyRef, frame, steadyMove);
      if (found) {
        steadyMove = found;
        at = { x: steadyRef.at.x + found.x * STEADY_PIXEL / sight, y: steadyRef.at.y + found.y * STEADY_PIXEL / sight };
      } else {
        steadyRef = null; // geste trop rapide, ou image unie : rien à corriger
        steadyMove = STAY;
      }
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
  steadyLast = { frame, at, key, sight, time: now };
}