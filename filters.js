'use strict';
// Filtres ajoutés à droite de No face. Aucun ne modifie le visage ni le corps : on pose un objet
// par-dessus ou autour.

const EXTRA_FILTERS = [
  {
    id: 'air',
    name: 'Dessin 3D',
    icon: '<path d="M3 17c3-9 6-9 7-3s4 5 5-1 3-7 6-7"/><circle cx="3.5" cy="18.5" r="1.5"/>',
    enter: () => enterAir(),
    leave: () => leaveAir(),
    paint: (c, zoomed, paint) => paintAir(c, zoomed, paint),
  },
  {
    id: 'hat',
    name: 'Chapeau',
    icon: '<path d="M2 15c3 4 17 4 20 0-2 0-3.5 .5 -4.5 .5 L16 7c-1.5 -2-3 0-4 0s-2.5 -2-4 0l-1.5  8.5 C5.5  15.5  4 15 2 15z"/>',
    load: () => loadVision('face'),
    paint: (c, zoomed, paint) => paintOnFaces(c, zoomed, paint, drawHat),
  },
  {
    id: 'crown',
    name: 'Couronne',
    icon: '<path d="M4 18h16l1.5 -11-5 4L12 4.5  7.5  11l-5-4z"/>',
    load: () => loadVision('face'),
    paint: (c, zoomed, paint) => paintOnFaces(c, zoomed, paint, drawCrown),
  },
  {
    id: 'shades',
    name: 'Lunettes de soleil',
    icon: '<path d="M2 9h20M3 9c0 5 1 7 4 7s4-3 4-5.5 M13 10.5 c0 2.5  1 5.5  4 5.5 s4-2 4-7"/>',
    load: () => loadVision('face'),
    paint: (c, zoomed, paint) => paintOnFaces(c, zoomed, paint, drawShades),
  },
  {
    id: 'armor',
    name: 'Casque d’armure',
    icon: '<path d="M12 2.5c5 0 8 3.5 8 8.5 0 5-2 8-8 10.500-6-2.500-8-5.500-8-10.500 0-5 3-8.500 8-8.500z"/><path d="M5 9.500l7 3.500 7-3.500M12 16v3"/>',
    load: () => loadVision('face'),
    enter: () => enterArmor(),
    leave: () => leaveArmor(),
    paint: (c, zoomed, paint) => paintOnFaces(c, zoomed, paint, drawArmor),
  },
  {
    id: 'planets',
    name: 'Planètes',
    icon: '<circle cx="12" cy="12" r="5"/><path d="M7.5  14.5 C2 18 2 20 5 19s13-7 15-11-1-3-4 0"/>',
    load: () => loadVision('face'),
    paint: (c, zoomed, paint) => paintOnFaces(c, zoomed, paint, drawPlanets),
  },
  {
    id: 'fireworks',
    name: 'Feu d’artifice',
    icon: '<path d="M12 3v5M12 16v5M3 12h5M16 12h5M5.6 5.6l3.2 3.2M15.2 15.2l3.2 3.2M18.4 5.6l-3.2 3.2M8.8 15.2l-3.2 3.2"/>',
    paint: (c) => drawFireworks(c),
  },
  {
    id: 'snow',
    name: 'Neige',
    icon: '<path d="M12 3v18M4.2  7.5 l15.6  9M19.8  7.5 l-15.6  9"/>',
    paint: (c) => drawSnow(c),
  },
];

// --- Objets posés sur la tête -----------------------------------------------

/** Dessine dans un repère où la tête fait 100 de large et où 0,0 est entre les deux yeux. */
function paintOnFaces(c, zoomed, paint, draw) {
  if (!followFaces(paint)) {
    showFilterStatus(visionReady.face ? '' : 'Chargement du filtre…');
    return;
  }
  const { width, height } = c.canvas;
  let shown = 0;
  for (const { face, track, slip } of tracks.values()) {
    const { anchor, seen } = face;
    if (!anchor || facesAt - seen > 450) continue;
    shown += 1;
    const motion = motionOf(track), at = carried(motion, anchor.x, anchor.y);
    c.save();
    c.translate(width / 2 + (at.x + slip.x - width / 2) * zoomed + steady.x, height / 2 + (at.y + slip.y - height / 2) * zoomed + steady.y);
    c.rotate(anchor.angle + Math.atan2(motion.q, motion.p));
    const size = anchor.w * Math.hypot(motion.p, motion.q) * zoomed / 100;
    c.scale(size, size);
    c.lineJoin = c.lineCap = 'round';
    draw(c, anchor, face);
    c.restore();
    slip.x *= 0.7;
    slip.y *= 0.7;
  }
  showFilterStatus(shown ? '' : 'Aucun visage détecté');
}

function gradient(c, x0, y0, x1, y1, ...colors) {
  const fill = c.createLinearGradient(x0, y0, x1, y1);
  colors.forEach((color, i) => fill.addColorStop(i / (colors.length - 1), color));
  return fill;
}

function drawHat(c, { top, turn }) {
  c.translate(turn * 16, -top - 4);
  c.scale(1.08, 1.08);
  c.fillStyle = 'rgb(0 0 0 / .2)'; // ombre sur le front
  c.beginPath();
  c.ellipse(0, 12, 60, 11, 0, 0, Math.PI * 2);
  c.fill();

  c.fillStyle = gradient(c, -60, 0, 60, 0, '#5e3515', '#a9682f', '#c98a4b', '#8a5122', '#4f2b10');
  c.beginPath();
  c.moveTo(-58, 4);
  c.bezierCurveTo(-60, -46, -52, -92, -30, -90);
  c.bezierCurveTo(-14, -89, -10, -76, 0, -76);
  c.bezierCurveTo(10, -76, 14, -89, 30, -90);
  c.bezierCurveTo(52, -92, 60, -46, 58, 4);
  c.closePath();
  c.fill();
  c.strokeStyle = 'rgb(60 30 8 / .45)'; // pli du dessus
  c.lineWidth = 3;
  c.beginPath();
  c.moveTo(0, -75);
  c.quadraticCurveTo(turn * 12, -60, turn * 6, -44);
  c.stroke();

  c.fillStyle = gradient(c, -58, 0, 58, 0, '#1b0f07', '#43291a', '#1b0f07'); // ruban
  c.beginPath();
  c.moveTo(-58.5, -18);
  c.quadraticCurveTo(0, 2, 58.5, -18);
  c.lineTo(58, 4);
  c.quadraticCurveTo(0, 24, -58, 4);
  c.closePath();
  c.fill();
  c.fillStyle = '#e5b94e';
  c.beginPath();
  c.roundRect(-8 + turn * 30, -7, 16, 14, 3);
  c.fill();

  c.fillStyle = gradient(c, 0, -30, 0, 26, '#d39a5c', '#a5652c', '#6b3c18'); // bord relevé
  c.beginPath();
  c.moveTo(-110, -24);
  c.bezierCurveTo(-84, 4, -44, 6, 0, 6);
  c.bezierCurveTo(44, 6, 84, 4, 110, -24);
  c.bezierCurveTo(112, 4, 66, 27, 0, 27);
  c.bezierCurveTo(-66, 27, -112, 4, -110, -24);
  c.fill();
  c.strokeStyle = 'rgb(255 220 170 / .5)';
  c.lineWidth = 1.5;
  c.beginPath();
  c.moveTo(-108, -23);
  c.bezierCurveTo(-84, 4, -44, 7, 0, 7);
  c.bezierCurveTo(44, 7, 84, 4, 108, -23);
  c.stroke();
}

function drawCrown(c, { top, turn }) {
  c.translate(turn * 14, -top - 12);
  c.fillStyle = gradient(c, -54, 0, 54, 0, '#a86f00', '#ffd84a', '#fff3b0', '#f2b705', '#8f5c00');
  c.strokeStyle = '#7d5200';
  c.lineWidth = 1.6;
  c.beginPath();
  c.moveTo(-50, 8);
  c.lineTo(-60, -44);
  c.lineTo(-33, -18);
  c.lineTo(-20, -58);
  c.lineTo(0, -22);
  c.lineTo(20, -58);
  c.lineTo(33, -18);
  c.lineTo(60, -44);
  c.lineTo(50, 8);
  c.quadraticCurveTo(0, 24, -50, 8);
  c.closePath();
  c.fill();
  c.stroke();
  c.beginPath();
  c.moveTo(-52, -4);
  c.quadraticCurveTo(0, 12, 52, -4);
  c.stroke();
  const jewel = (x, y, r, color) => {
    const shine = c.createRadialGradient(x - r * 0.3, y - r * 0.4, r * 0.1, x, y, r);
    shine.addColorStop(0, '#fff');
    shine.addColorStop(0.4, color);
    shine.addColorStop(1, '#300');
    c.fillStyle = shine;
    c.beginPath();
    c.arc(x, y, r, 0, Math.PI * 2);
    c.fill();
  };
  jewel(-60, -46, 5, '#ff4d6d');
  jewel(-20, -60, 6, '#3ea6ff');
  jewel(20, -60, 6, '#3ea6ff');
  jewel(60, -46, 5, '#ff4d6d');
  jewel(-30, 7, 4.5, '#34d17a');
  jewel(0, 10, 6, '#ff2d55');
  jewel(30, 7, 4.5, '#34d17a');
}

function drawShades(c, { turn }) {
  const shift = turn * 9;
  c.strokeStyle = '#0c0c0e';
  c.lineWidth = 4;
  c.beginPath(); // branches, jusqu'aux oreilles
  c.moveTo(-44 + shift, -4);
  c.lineTo(-52, -2);
  c.moveTo(44 + shift, -4);
  c.lineTo(52, -2);
  c.moveTo(-8 + shift, -3); // pont
  c.quadraticCurveTo(shift, -9, 8 + shift, -3);
  c.stroke();
  for (const side of [-1, 1]) {
    const lens = new Path2D();
    const x = (value) => side * value + shift;
    lens.moveTo(x(6), -9);
    lens.lineTo(x(42), -11);
    lens.bezierCurveTo(x(50), -10, x(47), 20, x(27), 20);
    lens.bezierCurveTo(x(9), 20, x(6), 4, x(6), -9);
    lens.closePath();
    c.fillStyle = gradient(c, 0, -12, 0, 20, '#08080b', '#1d2030', '#3d4668');
    c.fill(lens);
    c.lineWidth = 3;
    c.stroke(lens);
    c.save();
    c.clip(lens);
    c.fillStyle = 'rgb(255 255 255 / .2)'; // reflet
    c.beginPath();
    c.moveTo(side * 26 + shift - 8, -14);
    c.lineTo(side * 26 + shift + 2, -14);
    c.lineTo(side * 26 + shift - 12, 24);
    c.lineTo(side * 26 + shift - 22, 24);
    c.fill();
    c.restore();
  }
}

/** Boule éclairée d'en haut à gauche. */
function drawBall(c, x, y, r, light, color, dark) {
  const shine = c.createRadialGradient(x - r * 0.35, y - r * 0.4, r * 0.1, x, y, r);
  shine.addColorStop(0, light);
  shine.addColorStop(0.5, color);
  shine.addColorStop(1, dark);
  c.fillStyle = shine;
  c.beginPath();
  c.arc(x, y, r, 0, Math.PI * 2);
  c.fill();
}

const PLANETS = [
  { r: 19, at: 0, colors: ['#ffe9c4', '#e8a055', '#6e3416'], ring: '#ffdca0' },
  { r: 13, at: 1.35, colors: ['#d8f4ff', '#3d8bff', '#0d2470'] },
  { r: 10, at: 2.5, colors: ['#ffd2c2', '#f0563a', '#6b140d'] },
  { r: 15, at: 3.7, colors: ['#f3dcff', '#a45cf0', '#3c1276'] },
  { r: 12, at: 5, colors: ['#e2ffdc', '#3fce7c', '#0c5030'] },
];

/** Planète et son anneau, dessinés une fois : `half` vaut la moitié du côté de l'image. */
function planetSprite(planet) {
  if (planet.sprite) return planet;
  const scale = 3.4, half = planet.r * (planet.ring ? 1.95 : 1.1);
  const canvas = makeCanvas(Math.ceil(half * 2 * scale), Math.ceil(half * 2 * scale)), p = canvas.getContext('2d');
  p.scale(scale, scale);
  p.translate(half, half);
  const ring = (from, to) => {
    p.strokeStyle = planet.ring;
    p.lineWidth = planet.r * 0.26;
    p.beginPath();
    p.ellipse(0, 0, planet.r * 1.75, planet.r * 0.5, -0.35, from, to);
    p.stroke();
  };
  if (planet.ring) ring(Math.PI, Math.PI * 2);
  drawBall(p, 0, 0, planet.r, ...planet.colors);
  if (planet.ring) ring(0, Math.PI);
  return Object.assign(planet, { sprite: canvas, half });
}

/** Planètes qui tournent autour du haut de la tête : elles passent derrière, puis devant les cheveux. */
function drawPlanets(c, { top, turn }) {
  const time = performance.now() / 1000;
  c.translate(turn * 14, -top - 38); // au-dessus du front : rien ne passe sur le visage
  c.rotate(-0.12);
  const wide = 106, deep = 22, hidden = 46; // derrière la tête, entre -hidden et hidden, on ne voit rien
  c.lineWidth = 1.6;
  c.strokeStyle = 'rgb(255 255 255 / .5)';
  const edgeAngle = Math.acos(hidden / wide);
  c.beginPath();
  c.ellipse(0, 0, wide, deep, 0, -edgeAngle, Math.PI + edgeAngle);
  c.stroke();
  for (let i = 0; i < 8; i += 1) { // poussière d'étoiles sur le trajet
    const angle = time * 0.9 + i * 0.785, x = Math.cos(angle) * wide, y = Math.sin(angle) * deep;
    if (Math.sin(angle) < 0 && Math.abs(x) < hidden) continue;
    c.globalAlpha = 0.35 + 0.6 * Math.abs(Math.sin(time * 4 + i * 1.7));
    drawDot(c, x, y + Math.sin(i * 5) * 6, 1.6);
  }
  c.globalAlpha = 1;
  const placed = PLANETS.map((planet) => ({ planet, angle: time * 0.9 + planet.at }))
    .sort((a, b) => Math.sin(a.angle) - Math.sin(b.angle));
  for (const { planet, angle } of placed) {
    const { sprite, half } = planetSprite(planet), near = Math.sin(angle), x = Math.cos(angle) * wide;
    const size = half * (1 + near * 0.22);
    let left = x - size, right = x + size;
    if (near < 0) { // la tête en cache une partie
      if (x < 0) right = Math.min(right, -hidden); else left = Math.max(left, hidden);
      if (right - left < 1) continue;
    }
    const cut = sprite.width / (size * 2);
    c.drawImage(sprite, (left - x + size) * cut, 0, (right - left) * cut, sprite.height, left, near * deep - size, right - left, size * 2);
  }
}

// --- Feu d'artifice ---------------------------------------------------------

const FIREWORK_COLORS = ['255 80 90', '255 200 60', '90 220 255', '200 110 255', '110 255 140', '255 130 210'];
const ROCKETS = 5, ROCKET_LIFE = 2.6; // s entre le départ et la dernière étincelle
const bursts = []; // une explosion par couleur, dessinée une seule fois puis agrandie

function burstOf(color) {
  if (bursts[color]) return bursts[color];
  const canvas = makeCanvas(640, 640), b = canvas.getContext('2d'), random = steadyRandom(color * 977 + 31), trails = new Path2D();
  for (let k = 0; k < 90; k += 1) {
    const angle = k / 90 * Math.PI * 6 + random() * 0.12, far = 300 * (k % 3 ? (k % 3) * 0.28 + 0.2 : 1) * (0.9 + random() * 0.1);
    trails.moveTo(320 + Math.cos(angle) * far * 0.74, 320 + Math.sin(angle) * far * 0.74);
    trails.lineTo(320 + Math.cos(angle) * far, 320 + Math.sin(angle) * far);
  }
  b.lineCap = 'round';
  for (const [width, ink] of [[18, `rgb(${FIREWORK_COLORS[color]} / .28)`], [9, `rgb(${FIREWORK_COLORS[color]})`], [3.4, 'rgb(255 255 255 / .9)']]) {
    b.strokeStyle = ink;
    b.lineWidth = width;
    b.stroke(trails);
  }
  return bursts[color] = canvas;
}

function drawFireworks(c) {
  const time = performance.now() / 1000;
  c.save();
  for (let i = 0; i < ROCKETS; i += 1) {
    const clock = time / ROCKET_LIFE + i / ROCKETS, shot = Math.floor(clock), age = clock - shot;
    const random = steadyRandom(shot * 977 + i * 131 + 11);
    for (let k = 0; k < 3; k += 1) random(); // les premiers nombres se ressemblent d'un tir à l'autre
    const x = 140 + random() * 800, y = 210 + random() * 430, size = 290 + random() * 170;
    const color = Math.floor(random() * FIREWORK_COLORS.length);
    if (age < 0.25) { // la fusée monte, avec sa traînée
      const up = age / 0.25, from = 1100 + (y - 1100) * (1 - (1 - up) ** 2);
      for (let k = 0; k < 6; k += 1) {
        c.globalAlpha = Math.min(1, up * 4) * (1 - k / 6);
        drawDot(c, x, from + k * 17, 6 - k * 0.7);
      }
      continue;
    }
    const open = (age - 0.25) / 0.75, spread = size * (0.06 + 0.94 * (1 - (1 - open) ** 3));
    c.globalAlpha = (1 - open) ** 0.7;
    c.drawImage(burstOf(color), x - spread, y - spread + 130 * open * open, spread * 2, spread * 2);
    if (open < 0.12) { // éclair du départ
      c.globalAlpha = 1 - open / 0.12;
      drawDot(c, x, y, 60 * (0.5 + open * 4));
    }
  }
  c.restore();
}

/** Dessine d'avance les images des filtres, une à la fois, sans jamais gêner la caméra. */
async function prepareSprites() {
  const jobs = [...FIREWORK_COLORS.map((_, i) => () => burstOf(i)), ...PLANETS.map((planet) => () => planetSprite(planet)), ...ARMORS.map((choice) => () => piecesOf(choice))];
  for (const job of jobs) {
    await new Promise((resolve) => setTimeout(resolve, 120));
    job();
  }
}
/** Suite de nombres toujours identique : le dessin ne change pas d'une image à l'autre. */
function steadyRandom(seed) {
  let value = seed;
  return () => {
    value = (value * 16807) % 2147483647;
    return value / 2147483647;
  };
}

/** Petite boule blanche toute prête : la recopier va bien plus vite que la redessiner. */
let dot = null;
function drawDot(c, x, y, r) {
  if (!dot) {
    dot = makeCanvas(64, 64);
    const d = dot.getContext('2d');
    d.fillStyle = '#fff';
    d.arc(32, 32, 31, 0, Math.PI * 2);
    d.fill();
  }
  c.drawImage(dot, x - r, y - r, r * 2, r * 2);
}

// --- Neige ------------------------------------------------------------------

const flakes = (() => {
  const random = steadyRandom(42);
  return Array.from({ length: 130 }, () => {
    const near = random() ** 2;
    return { x: random() * 1200, y: random() * 2000, r: 4 + near * 17, speed: 130 + near * 330, at: random() * 7 };
  });
})();

function drawSnow(c) {
  const time = performance.now() / 1000;
  c.save();
  c.fillStyle = '#fff';
  for (const { x, y, r, speed, at } of flakes) {
    c.globalAlpha = r > 14 ? 0.6 : 0.88;
    drawDot(c, (x + Math.sin(time * 0.9 + at) * 46) % 1200 - 60, (y + time * speed) % 2000 - 40, r);
  }
  c.restore();
}
