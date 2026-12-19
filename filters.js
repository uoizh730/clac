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
    id: 'music',
    name: 'Casque audio',
    icon: '<path d="M4 15v-2a8 8 0 0 1 16 0v2"/><rect x="2.5" y="14" width="4" height="7" rx="1.6"/><rect x="17.5" y="14" width="4" height="7" rx="1.6"/>',
    load: () => loadVision('face'),
    paint: (c, zoomed, paint) => paintOnFaces(c, zoomed, paint, drawHeadphones),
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
  for (const { face: { anchor, seen }, track, slip } of tracks.values()) {
    if (!anchor || facesAt - seen > 450) continue;
    shown += 1;
    const motion = motionOf(track), at = carried(motion, anchor.x, anchor.y);
    c.save();
    c.translate(width / 2 + (at.x + slip.x - width / 2) * zoomed, height / 2 + (at.y + slip.y - height / 2) * zoomed);
    c.rotate(anchor.angle + Math.atan2(motion.q, motion.p));
    const size = anchor.w * Math.hypot(motion.p, motion.q) * zoomed / 100;
    c.scale(size, size);
    c.lineJoin = c.lineCap = 'round';
    draw(c, anchor);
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

function drawHeadphones(c, { top, turn }) {
  const time = performance.now() / 1000;
  const beat = Math.max(0, Math.sin(time * Math.PI * 4)) ** 3; // deux battements par seconde
  const cupX = (side) => side * 58 + turn * 10, cupY = 8, high = -top - 24;
  // Ondes qui partent des écouteurs, vers l'extérieur.
  for (const side of [-1, 1]) {
    for (let i = 0; i < 3; i += 1) {
      const age = (time * 1.6 + i / 3) % 1;
      c.strokeStyle = `rgb(${side < 0 ? '60 220 255' : '255 70 200'} / ${0.85 * (1 - age)})`;
      c.lineWidth = 3.5;
      c.beginPath();
      c.arc(cupX(side), cupY, 22 + age * 34, side < 0 ? Math.PI - 0.7 : -0.7, side < 0 ? Math.PI + 0.7 : 0.7);
      c.stroke();
    }
  }
  // Arceau, par-dessus les cheveux.
  const band = (width, color) => {
    c.strokeStyle = color;
    c.lineWidth = width;
    c.beginPath();
    c.moveTo(cupX(-1), cupY - 14);
    c.bezierCurveTo(-64 + turn * 10, high - 12, -34 + turn * 14, high - 14, turn * 14, high - 14);
    c.bezierCurveTo(34 + turn * 14, high - 14, 64 + turn * 10, high - 12, cupX(1), cupY - 14);
    c.stroke();
  };
  band(13, '#0e0f14');
  band(9, gradient(c, -60, 0, 60, 0, '#2b2e3a', '#5b6075', '#2b2e3a'));
  band(1.6, 'rgb(255 255 255 / .45)');
  for (const side of [-1, 1]) {
    const x = cupX(side), wide = 12 * Math.max(0.45, 1 - side * turn), glow = side < 0 ? '60 220 255' : '255 70 200';
    c.fillStyle = '#0b0c10'; // coussinet
    c.beginPath();
    c.ellipse(x - side * 3, cupY, wide, 25, 0, 0, Math.PI * 2);
    c.fill();
    c.fillStyle = gradient(c, x - wide, 0, x + wide, 0, '#3a3e4e', '#70768e', '#2a2d39');
    c.beginPath();
    c.ellipse(x + side * 3, cupY, wide * 0.85, 22, 0, 0, Math.PI * 2);
    c.fill();
    c.strokeStyle = `rgb(${glow} / ${0.6 + beat * 0.4})`; // anneau lumineux
    c.lineWidth = 2.4 + beat * 1.6;
    c.beginPath();
    c.ellipse(x + side * 4, cupY, wide * 0.5, 14, 0, 0, Math.PI * 2);
    c.stroke();
  }
  // Notes de musique qui s'envolent.
  for (let i = 0; i < 4; i += 1) {
    const age = (time * 0.35 + i / 4) % 1, side = i % 2 ? 1 : -1;
    const x = side * (80 + age * 26) + Math.sin(time * 3 + i * 2) * 6, y = -10 - age * 110;
    c.globalAlpha = Math.min(1, age * 6, (1 - age) * 3);
    c.strokeStyle = c.fillStyle = ['#3cdcff', '#ff46c8', '#ffe14d', '#7dff8a'][i];
    c.lineWidth = 2.6;
    c.beginPath();
    c.ellipse(x, y, 6, 4.4, -0.4, 0, Math.PI * 2);
    c.fill();
    c.beginPath();
    c.moveTo(x + 5, y - 1);
    c.lineTo(x + 5, y - 24);
    c.quadraticCurveTo(x + 8, y - 16, x + 15, y - 14);
    c.stroke();
  }
  c.globalAlpha = 1;
}

const PLANETS = [
  { r: 19, at: 0, colors: ['#ffe9c4', '#e8a055', '#6e3416'], ring: '#ffdca0' },
  { r: 13, at: 1.35, colors: ['#d8f4ff', '#3d8bff', '#0d2470'] },
  { r: 10, at: 2.5, colors: ['#ffd2c2', '#f0563a', '#6b140d'] },
  { r: 15, at: 3.7, colors: ['#f3dcff', '#a45cf0', '#3c1276'] },
  { r: 12, at: 5, colors: ['#e2ffdc', '#3fce7c', '#0c5030'] },
];

/** Planètes qui tournent autour du haut de la tête : elles passent derrière, puis devant les cheveux. */
function drawPlanets(c, { top, turn }) {
  const time = performance.now() / 1000;
  c.translate(turn * 14, -top - 38); // au-dessus du front : rien ne passe sur le visage
  c.rotate(-0.12);
  const wide = 106, deep = 22, hidden = 46; // derrière la tête, entre -hidden et hidden, on ne voit rien
  c.lineWidth = 1.6;
  c.strokeStyle = 'rgb(255 255 255 / .5)';
  const edge = Math.acos(hidden / wide);
  c.beginPath();
  c.ellipse(0, 0, wide, deep, 0, -edge, Math.PI + edge);
  c.stroke();
  for (let i = 0; i < 14; i += 1) { // poussière d'étoiles sur le trajet
    const angle = time * 0.9 + i * 0.449, x = Math.cos(angle) * wide, y = Math.sin(angle) * deep;
    if (Math.sin(angle) < 0 && Math.abs(x) < hidden) continue;
    c.globalAlpha = 0.35 + 0.6 * Math.abs(Math.sin(time * 4 + i * 1.7));
    drawDot(c, x, y + Math.sin(i * 5) * 6, 1.5);
  }
  c.globalAlpha = 1;
  const placed = PLANETS.map((planet) => {
    const angle = time * 0.9 + planet.at;
    return { ...planet, x: Math.cos(angle) * wide, near: Math.sin(angle) };
  }).sort((a, b) => a.near - b.near);
  for (const { r, colors, ring, x, near } of placed) {
    if (near < 0 && Math.abs(x) < hidden - r) continue;
    const size = r * (1 + near * 0.22), y = near * deep;
    c.save();
    if (near < 0) { // la tête en cache une partie
      c.beginPath();
      c.rect(x < 0 ? -200 : hidden, -60, 200 - hidden, 120);
      c.clip();
    }
    const half = (from, to) => {
      c.strokeStyle = ring;
      c.lineWidth = size * 0.26;
      c.beginPath();
      c.ellipse(x, y, size * 1.75, size * 0.5, -0.35, from, to);
      c.stroke();
    };
    if (ring) half(Math.PI, Math.PI * 2);
    drawBall(c, x, y, size, ...colors);
    if (ring) half(0, Math.PI);
    c.restore();
  }
}

// --- Feu d'artifice ---------------------------------------------------------

const FIREWORK_COLORS = ['255 80 90', '255 200 60', '90 220 255', '200 110 255', '110 255 140', '255 130 210'];
const ROCKETS = 5, ROCKET_LIFE = 2.6; // s entre le départ et la dernière étincelle

function drawFireworks(c) {
  const time = performance.now() / 1000;
  c.save();
  c.lineCap = 'round';
  for (let i = 0; i < ROCKETS; i += 1) {
    const clock = time / ROCKET_LIFE + i / ROCKETS, turn = Math.floor(clock), age = clock - turn;
    const random = steadyRandom(turn * 977 + i * 131 + 11);
    for (let k = 0; k < 3; k += 1) random(); // les premiers nombres se ressemblent d'un tir à l'autre
    const x = 140 + random() * 800, y = 210 + random() * 430, size = 270 + random() * 170;
    const color = FIREWORK_COLORS[Math.floor(random() * FIREWORK_COLORS.length)];
    if (age < 0.25) { // la fusée monte
      const up = age / 0.25, from = 1100 + (y - 1100) * (1 - (1 - up) ** 2);
      const line = c.createLinearGradient(0, from, 0, from + 110);
      line.addColorStop(0, '#fff');
      line.addColorStop(1, `rgb(${color} / 0)`);
      c.globalAlpha = Math.min(1, up * 4);
      c.strokeStyle = line;
      c.lineWidth = 7;
      c.beginPath();
      c.moveTo(x, from);
      c.lineTo(x, from + 110);
      c.stroke();
      continue;
    }
    const open = (age - 0.25) / 0.75, spread = 1 - (1 - open) ** 3, tail = Math.max(0, spread - 0.2 * (1 - open) - 0.05);
    const trails = new Path2D();
    for (let k = 0; k < 90; k += 1) {
      const angle = k / 90 * Math.PI * 2 * 3 + random(), far = size * (k % 3 ? (k % 3) * 0.28 + 0.2 : 1);
      const dx = Math.cos(angle) * far, dy = Math.sin(angle) * far, drop = 130 * open * open;
      trails.moveTo(x + dx * tail, y + dy * tail + drop * 0.85);
      trails.lineTo(x + dx * spread, y + dy * spread + drop);
    }
    const left = (1 - open) ** 0.7;
    for (const [width, ink, alpha] of [[26, `rgb(${color})`, 0.28], [12, `rgb(${color})`, 1], [4.5, '#fff', 0.9]]) {
      c.globalAlpha = alpha * left;
      c.strokeStyle = ink;
      c.lineWidth = width * (0.5 + left * 0.5);
      c.stroke(trails);
    }
    if (open < 0.12) { // éclair du départ
      c.globalAlpha = 1 - open / 0.12;
      c.fillStyle = '#fff';
      drawDot(c, x, y, 60 * (0.5 + open * 4));
    }
  }
  c.restore();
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
