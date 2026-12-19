'use strict';
// Filtres ajoutés à droite de No face. Aucun ne modifie le visage ni le corps : on pose un objet
// par-dessus, ou on change le décor derrière.

const PERSON_MODEL = 'https://storage.googleapis.com/mediapipe-models/image_segmenter/'
  + 'selfie_segmenter/float16/1/selfie_segmenter.tflite';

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
    load: () => loadFaceDetector(),
    paint: (c, zoomed, paint) => paintOnFaces(c, zoomed, paint, drawHat),
  },
  {
    id: 'crown',
    name: 'Couronne',
    icon: '<path d="M4 18h16l1.5 -11-5 4L12 4.5  7.5  11l-5-4z"/>',
    load: () => loadFaceDetector(),
    paint: (c, zoomed, paint) => paintOnFaces(c, zoomed, paint, drawCrown),
  },
  {
    id: 'shades',
    name: 'Lunettes de soleil',
    icon: '<path d="M2 9h20M3 9c0 5 1 7 4 7s4-3 4-5.5 M13 10.5 c0 2.5  1 5.5  4 5.5 s4-2 4-7"/>',
    load: () => loadFaceDetector(),
    paint: (c, zoomed, paint) => paintOnFaces(c, zoomed, paint, drawShades),
  },
  {
    id: 'beach',
    name: 'Plage',
    icon: '<circle cx="12" cy="9" r="4"/><path d="M2 16q2.5 -2 5 0t5 0 5 0 5 0M2 20q2.5 -2 5 0t5 0 5 0 5 0"/>',
    load: () => loadPersonFinder(),
    paint: (c) => paintElsewhere(c, drawBeach),
  },
  {
    id: 'space',
    name: 'Espace',
    icon: '<circle cx="12" cy="12" r="5"/><path d="M7.5  14.5 C2 18 2 20 5 19s13-7 15-11-1-3-4 0"/>',
    load: () => loadPersonFinder(),
    paint: (c) => paintElsewhere(c, drawSpace),
  },
  {
    id: 'city',
    name: 'Ville la nuit',
    icon: '<path d="M3 21V10h5v11M8 21V4h7v17M15 21v-9h6v9M11 8h1M11 12h1M11 16h1"/>',
    load: () => loadPersonFinder(),
    paint: (c) => paintElsewhere(c, drawCity),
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
  if (!faceDetector) {
    showFilterStatus('Chargement du filtre…');
    return;
  }
  findFaces(paint);
  const { width, height } = c.canvas, now = performance.now();
  let shown = 0;
  for (const { anchor, seen, vx, vy } of faces) {
    const age = now - seen;
    if (!anchor || age > 450) continue;
    shown += 1;
    const lead = Math.min(100, age);
    c.save();
    c.translate(
      width / 2 + (anchor.x + vx * lead - width / 2) * zoomed,
      height / 2 + (anchor.y + vy * lead - height / 2) * zoomed,
    );
    c.rotate(anchor.angle);
    c.scale(anchor.w * zoomed / 100, anchor.w * zoomed / 100);
    c.lineJoin = c.lineCap = 'round';
    draw(c, anchor);
    c.restore();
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

// --- Autre décor, comme un fond vert ----------------------------------------

let personFinder = null;
let personLoading = null;
let cutout = null; // { mask, maskCtx, image, alpha, person, personCtx }

function loadPersonFinder() {
  personLoading ??= (async () => {
    const { FilesetResolver, ImageSegmenter } = await import(`${MEDIAPIPE}/vision_bundle.mjs`);
    personFinder = await ImageSegmenter.createFromOptions(await FilesetResolver.forVisionTasks(`${MEDIAPIPE}/wasm`), {
      baseOptions: { modelAssetPath: PERSON_MODEL, delegate: 'CPU' },
      runningMode: 'IMAGE',
      outputConfidenceMasks: true,
      outputCategoryMask: false,
    });
  })().catch((error) => {
    personLoading = null;
    throw error;
  });
  return personLoading;
}

function paintElsewhere(c, drawScene) {
  const { width, height } = c.canvas;
  if (!personFinder) {
    showFilterStatus('Chargement du filtre…');
    return;
  }
  if (!cutout) {
    const mask = makeCanvas(256, 256), person = makeCanvas(width, height);
    const maskCtx = mask.getContext('2d');
    cutout = {
      mask, maskCtx, person, personCtx: person.getContext('2d'),
      image: maskCtx.createImageData(256, 256), alpha: new Float32Array(256 * 256),
    };
  }
  const { mask, maskCtx, image, alpha, person, personCtx } = cutout;
  squareCtx.drawImage(c.canvas, 0, 0, 256, 256);
  const result = personFinder.segment(square);
  const found = result.confidenceMasks[0].getAsFloat32Array();
  for (let i = 0; i < alpha.length; i += 1) {
    // Un peu de mémoire d'une image à l'autre : les bords ne tremblent pas.
    alpha[i] += (found[i] - alpha[i]) * 0.65;
    const part = Math.min(1, Math.max(0, (alpha[i] - 0.4) / 0.35));
    image.data[i * 4 + 3] = part * part * (3 - 2 * part) * 255;
  }
  result.close();
  maskCtx.putImageData(image, 0, 0);

  personCtx.globalCompositeOperation = 'copy';
  personCtx.imageSmoothingQuality = 'high';
  personCtx.drawImage(mask, 0, 0, width, height);
  personCtx.globalCompositeOperation = 'source-in';
  personCtx.drawImage(c.canvas, 0, 0);

  c.save();
  drawScene(c, performance.now() / 1000);
  c.restore();
  c.drawImage(person, 0, 0);
  showFilterStatus('');
}

/** Suite de nombres toujours identique : le décor ne change pas d'une image à l'autre. */
function steadyRandom(seed) {
  let value = seed;
  return () => {
    value = (value * 16807) % 2147483647;
    return value / 2147483647;
  };
}

const sceneCache = new Map();
/** Partie fixe d'un décor, dessinée une seule fois. */
function still(name, draw) {
  if (!sceneCache.has(name)) {
    const canvas = makeCanvas(1080, 1920);
    draw(canvas.getContext('2d'));
    sceneCache.set(name, canvas);
  }
  return sceneCache.get(name);
}

function drawBeach(c, time) {
  c.drawImage(still('beach', (s) => {
    s.fillStyle = gradient(s, 0, 0, 0, 1060, '#2f8fe0', '#7cc7f2', '#ffe2b0', '#ffb876');
    s.fillRect(0, 0, 1080, 1060);
    const sun = s.createRadialGradient(800, 620, 30, 800, 620, 420);
    sun.addColorStop(0, '#fffbe8');
    sun.addColorStop(0.16, '#fff2c0');
    sun.addColorStop(0.3, 'rgb(255 220 140 / .45)');
    sun.addColorStop(1, 'rgb(255 200 120 / 0)');
    s.fillStyle = sun;
    s.fillRect(0, 0, 1080, 1060);
    s.fillStyle = 'rgb(255 255 255 / .75)';
    for (const [x, y, r] of [[190, 330, 60], [260, 300, 80], [350, 335, 58], [640, 190, 46], [705, 170, 60], [770, 195, 42]]) {
      s.beginPath();
      s.ellipse(x, y, r * 1.5, r * 0.62, 0, 0, Math.PI * 2);
      s.fill();
    }
    s.fillStyle = gradient(s, 0, 1060, 0, 1480, '#1583b8', '#1fa9c9', '#6fdcd6');
    s.fillRect(0, 1060, 1080, 430);
    s.fillStyle = gradient(s, 0, 1440, 0, 1920, '#f3d9a4', '#e2b976');
    s.beginPath();
    s.moveTo(0, 1470);
    s.quadraticCurveTo(540, 1410, 1080, 1480);
    s.lineTo(1080, 1920);
    s.lineTo(0, 1920);
    s.fill();
    s.strokeStyle = '#6d4420'; // palmier
    s.lineCap = 'round';
    s.lineWidth = 34;
    s.beginPath();
    s.moveTo(60, 1560);
    s.quadraticCurveTo(70, 1080, 190, 720);
    s.stroke();
    s.lineWidth = 12;
    for (const [dx, dy] of [[-230, 20], [-190, -110], [-60, -190], [110, -190], [240, -90], [260, 60], [150, 170], [-120, 160]]) {
      for (let i = 1; i <= 16; i += 1) {
        const p = i / 16, x = 190 + dx * p, y = 720 + dy * p + 110 * p * p, size = 66 * Math.sin(Math.PI * Math.min(1, p * 0.85 + 0.12));
        s.strokeStyle = i % 2 ? '#1f7a3d' : '#2c9a4e';
        s.beginPath();
        s.moveTo(x, y);
        s.lineTo(x - size * 0.3 * Math.sign(dy || 1), y + size);
        s.stroke();
      }
    }
  }), 0, 0);
  c.strokeStyle = 'rgb(255 255 255 / .55)';
  for (let row = 0; row < 7; row += 1) {
    const y = 1100 + row * row * 8 + Math.sin(time * 0.8 + row) * 6;
    c.lineWidth = 2 + row * 1.3;
    c.beginPath();
    for (let x = -60; x <= 1140; x += 60) {
      const wave = y + Math.sin(x / (50 + row * 14) + time * (1.2 + row * 0.1) + row * 2) * (3 + row * 1.4);
      c.lineTo(x, wave);
    }
    c.stroke();
  }
}

const stars = (() => {
  const random = steadyRandom(7);
  return Array.from({ length: 170 }, () => ({ x: random() * 1080, y: random() * 1920, r: 1 + random() * 3, at: random() * 7 }));
})();

function drawSpace(c, time) {
  c.drawImage(still('space', (s) => {
    s.fillStyle = gradient(s, 0, 0, 1080, 1920, '#05030f', '#140a33', '#060414');
    s.fillRect(0, 0, 1080, 1920);
    for (const [x, y, r, color] of [[250, 1300, 620, '140 60 220'], [900, 500, 560, '30 110 220'], [620, 1750, 480, '230 70 140']]) {
      const cloud = s.createRadialGradient(x, y, 0, x, y, r);
      cloud.addColorStop(0, `rgb(${color} / .42)`);
      cloud.addColorStop(1, `rgb(${color} / 0)`);
      s.fillStyle = cloud;
      s.fillRect(0, 0, 1080, 1920);
    }
    const planet = s.createRadialGradient(170, 330, 20, 230, 400, 190);
    planet.addColorStop(0, '#ffe0a8');
    planet.addColorStop(0.5, '#e2894a');
    planet.addColorStop(1, '#4b1c22');
    const ring = (from, to) => {
      s.strokeStyle = 'rgb(255 222 170 / .75)';
      s.lineWidth = 20;
      s.beginPath();
      s.ellipse(230, 400, 290, 66, -0.35, from, to);
      s.stroke();
    };
    ring(Math.PI, Math.PI * 2);
    s.fillStyle = planet;
    s.beginPath();
    s.arc(230, 400, 170, 0, Math.PI * 2);
    s.fill();
    ring(0, Math.PI);
  }), 0, 0);
  c.fillStyle = '#fff';
  for (const { x, y, r, at } of stars) {
    c.globalAlpha = 0.45 + 0.55 * Math.abs(Math.sin(time * 0.9 + at));
    c.beginPath();
    c.arc((x + time * r * 5) % 1080, y, r, 0, Math.PI * 2);
    c.fill();
  }
}

function drawCity(c, time) {
  c.drawImage(still('city', (s) => {
    s.fillStyle = gradient(s, 0, 0, 0, 1920, '#0a0b2e', '#3a1c6b', '#c13c86', '#ff8a5c');
    s.fillRect(0, 0, 1080, 1920);
    s.fillStyle = '#fff6dc';
    s.beginPath();
    s.arc(820, 300, 90, 0, Math.PI * 2);
    s.fill();
    const random = steadyRandom(21);
    [['#3b2470', 760, 0.15], ['#20154a', 960, 0.35], ['#0d0a26', 1180, 0.5]].forEach(([color, base, lit]) => {
      for (let x = -40; x < 1080;) {
        const w = 110 + random() * 120, y = base + random() * 330;
        s.fillStyle = color;
        s.fillRect(x, y, w, 1920 - y);
        for (let wy = y + 24; wy < 1900; wy += 40) {
          for (let wx = x + 16; wx < x + w - 24; wx += 32) {
            if (random() > lit) continue;
            s.fillStyle = ['#ffd98a', '#ffc04d', '#9fe8ff'][Math.floor(random() * 3)];
            s.fillRect(wx, wy, 14, 20);
          }
        }
        x += w + 6;
      }
    });
  }), 0, 0);
  for (const [x, y, color, speed] of [[180, 1010, '255 60 90', 1.4], [560, 900, '255 60 90', 1.1], [930, 1060, '90 220 255', 1.8]]) {
    const glow = c.createRadialGradient(x, y, 2, x, y, 46);
    glow.addColorStop(0, `rgb(${color} / ${0.5 + 0.5 * Math.sin(time * speed * 3)})`);
    glow.addColorStop(1, `rgb(${color} / 0)`);
    c.fillStyle = glow;
    c.fillRect(x - 46, y - 46, 92, 92);
  }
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
    c.beginPath();
    c.arc((x + Math.sin(time * 0.9 + at) * 46) % 1200 - 60, (y + time * speed) % 2000 - 40, r, 0, Math.PI * 2);
    c.fill();
  }
  c.restore();
}
