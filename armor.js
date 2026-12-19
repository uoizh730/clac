'use strict';
// Casque d'armure : il couvre toute la tête. Ouvrir grand la bouche baisse ou relève la visière.
// Chaque pièce est dessinée une seule fois par couleur, puis seulement recopiée : la vidéo reste fluide.

const ARMORS = [
  { name: 'Jade', main: '#15805e', light: '#54dcaa', dark: '#06382a', trim: '#d98f55', trimDark: '#7a4420', glow: '130 255 225' },
  { name: 'Titane', main: '#7b8392', light: '#e2e7ef', dark: '#2a2f39', trim: '#343a46', trimDark: '#12151b', glow: '255 160 50' },
  { name: 'Améthyste', main: '#6b38c8', light: '#bd94ff', dark: '#260f4c', trim: '#d5d9e6', trimDark: '#767d92', glow: '255 110 215' },
  { name: 'Arctique', main: '#dfe5ec', light: '#ffffff', dark: '#8794a5', trim: '#ff7d22', trimDark: '#9c3f06', glow: '70 205 255' },
];
// Ouverture de la bouche, en part de la hauteur du visage : parler ou sourire ne suffit pas.
const MOUTH_OPEN = 0.17, MOUTH_SHUT = 0.11;
const VISOR_TIME = 320; // ms pour baisser ou relever la visière

let armor = ARMORS[0];
let visorShut = false;        // dernier état : un visage perdu de vue un instant le retrouve
const visors = new Map();     // id du visage -> { shut, lift, ready, time }

/** Fait avancer la visière d'un visage : 1 = relevée, 0 = baissée. */
function moveVisor(id, mouth) {
  const now = performance.now();
  if (visors.size > 12) visors.clear();
  let visor = visors.get(id);
  if (!visor) visors.set(id, visor = { shut: visorShut, lift: visorShut ? 0 : 1, ready: mouth < MOUTH_SHUT, time: now });
  if (visor.ready && mouth > MOUTH_OPEN) {
    visor.ready = false; // il faut refermer la bouche avant de recommencer
    visorShut = visor.shut = !visor.shut;
  } else if (mouth < MOUTH_SHUT) visor.ready = true;
  const step = Math.min(100, now - visor.time) / VISOR_TIME;
  visor.lift = visor.shut ? Math.max(0, visor.lift - step) : Math.min(1, visor.lift + step);
  visor.time = now;
  return visor.lift * visor.lift * (3 - 2 * visor.lift);
}

// --- Les pièces, dans un repère où la tête fait 100 de large, les yeux à 0 ---

const BROW = -46, CHIN = 88;                          // front et menton d'un visage moyen
const ROOF = BROW - 56, BASE = CHIN + 22;             // haut et bas du casque
const VISOR_TOP = BROW - 7, VISOR_LOW = CHIN + 13;
const SHEET = { x: -100, y: ROOF - 22, w: 200, h: BASE - ROOF + 50, detail: 3 }; // feuille de chaque pièce

/** Forme symétrique aux coins adoucis : on donne le côté droit, de haut en bas. */
function mirrored(points) {
  const path = new Path2D();
  const all = [...points, ...points.filter(([x]) => x).reverse().map(([x, y]) => [-x, y])];
  for (let i = 0; i <= all.length; i += 1) {
    const [x, y] = all[i % all.length], [nx, ny] = all[(i + 1) % all.length], soft = 0.22;
    const from = [x + (nx - x) * soft, y + (ny - y) * soft];
    if (i) path.quadraticCurveTo(x, y, ...from); else path.moveTo(...from);
    if (i < all.length) path.lineTo(nx + (x - nx) * soft, ny + (y - ny) * soft);
  }
  path.closePath();
  return path;
}

const metal = (c, { dark, main, light }, wide) => gradient(c, -wide, 0, wide, 0, dark, main, light, main, dark);

function edge(c, path, color, width) {
  c.strokeStyle = color;
  c.lineWidth = width;
  c.stroke(path);
}

const PIECES = {
  /** Col et coque : tout le tour de la tête, avec une ouverture pour le visage. */
  shell(c, paint) {
    c.fillStyle = gradient(c, -66, 0, 66, 0, '#08090c', '#3a3f4a', '#08090c');
    c.fill(mirrored([[0, BASE - 22], [46, BASE - 26], [66, BASE - 4], [52, BASE + 12], [0, BASE + 22]]));
    const shell = mirrored([[0, ROOF], [40, ROOF + 5], [68, ROOF + 34], [79, -22], [77, 34], [63, CHIN + 2], [34, BASE], [0, BASE + 4]]);
    const hole = mirrored([[0, BROW + 1], [34, BROW + 4], [50, -18], [51, 22], [40, CHIN - 8], [17, CHIN + 5], [0, CHIN + 6]]);
    const body = new Path2D(shell);
    body.addPath(hole);
    c.fillStyle = metal(c, paint, 80);
    c.fill(body, 'evenodd');
    c.fillStyle = gradient(c, 0, ROOF, 0, BASE, 'rgb(255 255 255 / .28)', 'rgb(255 255 255 / 0)', 'rgb(0 0 0 / .38)');
    c.fill(body, 'evenodd');
    edge(c, hole, '#0a0b0f', 7); // mousse intérieure
    edge(c, hole, paint.trimDark, 2);
    edge(c, shell, 'rgb(0 0 0 / .55)', 1.6);
    c.strokeStyle = 'rgb(0 0 0 / .4)';
    c.lineWidth = 1.4;
    for (const side of [-1, 1]) {
      c.beginPath();
      c.moveTo(side * 22, ROOF + 5);
      c.quadraticCurveTo(side * 58, ROOF + 26, side * 62, -30);
      c.moveTo(side * 76, 30);
      c.lineTo(side * 56, CHIN - 12);
      c.stroke();
    }
  },
  /** Module d'oreille : un hexagone et son anneau lumineux. */
  ear(c, { trim, trimDark, glow }) {
    const hex = (r, squash) => {
      c.beginPath();
      for (let i = 0; i < 6; i += 1) c.lineTo(Math.cos(i * Math.PI / 3 + Math.PI / 6) * r * squash, 4 + Math.sin(i * Math.PI / 3 + Math.PI / 6) * r);
      c.closePath();
    };
    hex(24, 0.5);
    c.fillStyle = gradient(c, 0, -20, 0, 28, trim, trimDark);
    c.fill();
    c.strokeStyle = 'rgb(0 0 0 / .5)';
    c.lineWidth = 1.4;
    c.stroke();
    hex(13, 0.48);
    c.fillStyle = '#0b0c11';
    c.fill();
    c.strokeStyle = `rgb(${glow})`;
    c.lineWidth = 2.2;
    c.stroke();
  },
  visor(c, paint) {
    const plate = mirrored([[0, VISOR_TOP], [42, VISOR_TOP + 6], [61, -20], [60, 26], [46, CHIN - 4], [20, VISOR_LOW - 1], [0, VISOR_LOW]]);
    c.fillStyle = metal(c, paint, 64);
    c.fill(plate);
    c.fillStyle = gradient(c, 0, VISOR_TOP, 0, VISOR_LOW, 'rgb(255 255 255 / .34)', 'rgb(255 255 255 / .04)', 'rgb(0 0 0 / .34)');
    c.fill(plate);
    edge(c, plate, 'rgb(0 0 0 / .6)', 1.6);
    const slit = mirrored([[0, 2], [30, -8], [56, -15], [55, 0], [32, 11], [0, 21]]); // fente unique en chevron
    c.fillStyle = '#07080c';
    c.fill(slit);
    edge(c, slit, paint.trimDark, 2.4);
    const blade = mirrored([[0, 28], [7, 33], [10, CHIN - 14], [5, VISOR_LOW - 5], [0, VISOR_LOW - 3]]);
    c.fillStyle = gradient(c, -10, 0, 10, 0, paint.trimDark, paint.trim, paint.trimDark);
    c.fill(blade);
    edge(c, blade, 'rgb(0 0 0 / .45)', 1.1);
    c.lineWidth = 3.6;
    c.strokeStyle = 'rgb(5 6 9 / .85)';
    c.beginPath();
    for (const side of [-1, 1]) {
      for (let i = 0; i < 3; i += 1) { // ouïes
        c.moveTo(side * (20 + i * 0.5), 39 + i * 11);
        c.lineTo(side * (45 - i * 6), 31 + i * 11);
      }
    }
    c.stroke();
  },
  /** Lumière de la fente : elle s'allume quand la visière se ferme. */
  light(c, { glow }) {
    const beam = mirrored([[0, 8], [30, -1.5], [51, -9], [50, -4], [31, 5], [0, 14.5]]);
    edge(c, beam, `rgb(${glow} / .3)`, 9);
    c.fillStyle = `rgb(${glow})`;
    c.fill(beam);
    c.fillStyle = 'rgb(255 255 255 / .75)';
    c.fill(mirrored([[0, 10.2], [30, 0.8], [46, -5.4], [46, -4.8], [30, 2.6], [0, 12.4]]));
  },
  crest(c, { trim, trimDark }) {
    const crest = mirrored([[0, ROOF - 16], [5, ROOF - 12], [8.5, ROOF + 22], [5, BROW - 14], [0, BROW - 9]]);
    c.fillStyle = gradient(c, -8, 0, 8, 0, trimDark, trim, '#fff', trim, trimDark);
    c.fill(crest);
    edge(c, crest, 'rgb(0 0 0 / .45)', 1.2);
  },
};

/** Pièces déjà dessinées de cette couleur. */
function piecesOf(choice) {
  choice.pieces ??= Object.fromEntries(Object.entries(PIECES).map(([name, draw]) => {
    const canvas = makeCanvas(SHEET.w * SHEET.detail, SHEET.h * SHEET.detail), c = canvas.getContext('2d');
    c.scale(SHEET.detail, SHEET.detail);
    c.translate(-SHEET.x, -SHEET.y);
    c.lineJoin = c.lineCap = 'round';
    draw(c, choice);
    return [name, canvas];
  }));
  return choice.pieces;
}

function drawArmor(c, anchor, face) {
  const turn = Math.max(-0.75, Math.min(0.75, anchor.turn)), lift = moveVisor(face.id, anchor.mouth ?? 0);
  const { shell, ear, visor, light, crest } = piecesOf(armor);
  const put = (piece, x = 0, y = 0, wide = 1, tall = 1) => {
    c.drawImage(piece, x + SHEET.x * wide, y + SHEET.y * tall, SHEET.w * wide, SHEET.h * tall);
  };
  // Le casque s'allonge avec le visage : la bouche grande ouverte reste dedans.
  c.scale(1, Math.max(0.92, Math.min(1.2, (anchor.top + (anchor.chin ?? CHIN)) / (CHIN - BROW))));
  c.translate(turn * 7, 0);
  put(shell);
  for (const side of [-1, 1]) put(ear, side * 74, 0, Math.max(0.35, 1 - side * turn * 0.9));
  // Relevée, la visière est vue en raccourci et repose sur le haut du casque.
  const tall = 1 - lift * 0.64, low = VISOR_LOW + (BROW + 2 - VISOR_LOW) * lift, y = low - VISOR_LOW * tall;
  put(visor, turn * 11, y, 1, tall);
  c.globalAlpha = 1 - lift * 0.75;
  put(light, turn * 11, y, 1, tall);
  c.globalAlpha = 1;
  put(crest, turn * 15);
}

// --- Choix de la couleur ----------------------------------------------------

const armorPicker = document.getElementById('armors');
const armorButtons = ARMORS.map((choice) => {
  const button = document.createElement('button');
  button.style.background = `linear-gradient(135deg, ${choice.light}, ${choice.main} 49%, ${choice.trim} 51%)`;
  button.setAttribute('aria-label', `Casque ${choice.name}`);
  // pointerdown et pas click : on peut changer de casque pendant qu'un autre doigt filme.
  button.addEventListener('pointerdown', () => {
    armor = choice;
    showArmors();
    toast(choice.name, 800);
  });
  armorPicker.append(button);
  return button;
});

function showArmors() {
  armorButtons.forEach((button, i) => button.classList.toggle('chosen', ARMORS[i] === armor));
}

function enterArmor() {
  showArmors();
  document.getElementById('stage').classList.add('armored');
}

function leaveArmor() {
  document.getElementById('stage').classList.remove('armored');
}
