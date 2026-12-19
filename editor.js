'use strict';
// Retouches dans l'aperçu : couleurs (swipe) et textes (bouton T).
// L'original n'est jamais modifié : on crée une copie retouchée au moment d'enregistrer.

const MEDIABUNNY = 'https://cdn.jsdelivr.net/npm/mediabunny@1.66.8/dist/bundles/mediabunny.min.mjs';

const byId = (id) => document.getElementById(id);
const layer = byId('layer'), graded = byId('graded'), writer = byId('writer'), writing = byId('writing');
const gradedCtx = graded.getContext('2d', { alpha: false });

let edits = 0;          // change à chaque retouche
let rendered = null;    // { edits, file }
let conversion = null;  // montage vidéo en cours

// --- Couleurs ---------------------------------------------------------------

const tint = (mode, color, alpha = 1) => ({ mode, color, alpha });
const GRADES = [
  { name: 'Normal', tints: [] },
  { name: 'Chaud', tints: [tint('soft-light', '#ff8c00', 0.5), tint('multiply', '#ffedd6')] },
  { name: 'Froid', tints: [tint('soft-light', '#0078ff', 0.5), tint('multiply', '#e0ecff')] },
  { name: 'Noir et blanc', tints: [tint('saturation', '#808080')] },
  {
    name: 'Vintage',
    tints: [tint('saturation', '#808080', 0.45), tint('soft-light', '#c87828', 0.5), tint('lighten', '#38281e')],
  },
  { name: 'Éclatant', tints: [tint('saturation', '#ff0000', 0.35), tint('soft-light', '#ffffff', 0.12)] },
];
let gradeIndex = 0;

function paintGrade(c) {
  const { width, height } = c.canvas;
  c.save();
  for (const { mode, color, alpha } of GRADES[gradeIndex].tints) {
    c.globalCompositeOperation = mode;
    c.globalAlpha = alpha;
    c.fillStyle = color;
    c.fillRect(0, 0, width, height);
  }
  c.restore();
}

function showGrade() {
  const active = GRADES[gradeIndex].tints.length > 0 && capture;
  const media = clip.hidden ? photo : clip;
  const ready = clip.hidden ? photo.naturalWidth : clip.readyState >= 2;
  if (active && ready) {
    gradedCtx.drawImage(media, 0, 0, graded.width, graded.height);
    paintGrade(gradedCtx);
  }
  graded.hidden = !active;
  if (active) requestAnimationFrame(showGrade);
}

function chooseGrade(index) {
  const next = Math.min(GRADES.length - 1, Math.max(0, index));
  if (next === gradeIndex) return;
  const wasOff = !GRADES[gradeIndex].tints.length;
  gradeIndex = next;
  edits += 1;
  toast(GRADES[next].name, 900);
  if (wasOff) showGrade();
}

// --- Textes -----------------------------------------------------------------

const FONTS = [
  { name: 'Classique', css: '800 100px -apple-system, system-ui, sans-serif' },
  { name: 'Élégant', css: 'italic 400 108px Didot, Georgia, serif' },
  { name: 'Manuscrit', css: '700 124px "Snell Roundhand", "Segoe Script", cursive' },
  { name: 'Feutre', css: '400 108px "Marker Felt", "Comic Sans MS", cursive' },
  { name: 'Machine', css: '700 92px "American Typewriter", "Courier New", monospace' },
  { name: 'Affiche', css: '400 124px Impact, "Arial Narrow", sans-serif' },
];
const COLORS = ['#ffffff', '#000000', '#ff3b30', '#ff9500', '#ffd60a', '#34c759', '#00c7ff', '#0a60ff', '#af52de', '#ff5fa2'];
const SHARP = 2;         // les textes sont dessinés en double pour rester nets une fois agrandis
const TEXT_WIDTH = 900;  // largeur maxi d'une ligne, sur les 1080 de l'image

let texts = [];          // { value, font, color, back, x, y, angle, scale, sprite, span }
let current = null;      // texte en cours d'écriture
let style = { font: 0, color: COLORS[0], back: null };
let painting = 'color';  // ce que changent les pastilles : 'color' (texte) ou 'back' (fond)
let stamp = null;        // date et heure, déplaçable comme un texte
let stampOn = false;

/** Tout ce qui est posé sur l'image, du dessous vers le dessus. */
const layers = () => (stampOn ? [stamp, ...texts] : texts);

function wrapLines(c, value) {
  const lines = [];
  for (const paragraph of value.split('\n')) {
    let line = '';
    for (const word of paragraph.split(' ')) {
      const longer = line ? `${line} ${word}` : word;
      if (line && c.measureText(longer).width > TEXT_WIDTH) {
        lines.push(line);
        line = word;
      } else {
        line = longer;
      }
    }
    lines.push(line);
  }
  return lines;
}

/** Le même dessin sert à l'écran et dans le fichier final : ce qu'on voit est ce qu'on obtient. */
function drawSprite(text) {
  const { css } = FONTS[text.font];
  const size = Number(css.match(/(\d+)px/)[1]);
  const c = text.sprite.getContext('2d');
  c.font = css;
  const lines = wrapLines(c, text.value);
  const lineHeight = size * 1.25;
  const width = Math.max(...lines.map((line) => c.measureText(line).width)) + 90;
  const height = lines.length * lineHeight + 50;
  text.sprite.width = Math.ceil(width * SHARP);
  text.sprite.height = Math.ceil(height * SHARP);

  c.scale(SHARP, SHARP);
  if (text.back) {
    c.fillStyle = text.back;
    c.beginPath();
    c.roundRect(0, 0, width, height, 28);
    c.fill();
  } else {
    c.shadowColor = 'rgb(0 0 0 / .45)';
    c.shadowBlur = 14 * SHARP;
  }
  c.fillStyle = text.color;
  c.font = css;
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  lines.forEach((line, index) => c.fillText(line, width / 2, 25 + (index + 0.5) * lineHeight));
  text.sprite.setAttribute('aria-label', text.value);
}

/** Date et heure de la prise, en haut au milieu tant qu'on ne les a pas bougées. */
function toggleStamp() {
  stampOn = !stampOn;
  edits += 1;
  if (!stamp) {
    const sprite = document.createElement('canvas');
    sprite.className = 'sprite';
    const { takenAt } = capture;
    const time = takenAt.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
    const date = takenAt.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
    sprite.width = 560 * SHARP;
    sprite.height = 220 * SHARP;
    sprite.setAttribute('aria-label', `Le ${date} à ${time}`);
    const c = sprite.getContext('2d');
    c.scale(SHARP, SHARP);
    c.shadowColor = 'rgb(0 0 0 / .5)';
    c.shadowBlur = 14 * SHARP;
    c.fillStyle = '#fff';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.font = '700 130px -apple-system, system-ui, sans-serif';
    c.fillText(time, 280, 80);
    c.font = '600 50px -apple-system, system-ui, sans-serif';
    c.fillText(date, 280, 180);
    stamp = { x: 0.5, y: 0.1, angle: 0, scale: 1, sprite };
    layer.prepend(sprite);
    placeSprite(stamp);
  }
  stamp.sprite.hidden = !stampOn;
  byId('date').classList.toggle('on', stampOn);
}

function placeSprite({ sprite, x, y, angle, scale }) {
  sprite.style.width = `${sprite.width / SHARP / 10.8}%`;
  sprite.style.left = `${x * 100}%`;
  sprite.style.top = `${y * 100}%`;
  sprite.style.transform = `translate(-50%, -50%) rotate(${angle}rad) scale(${scale})`;
}

function paintTexts(c, time) {
  const unit = c.canvas.width / 1080;
  for (const { sprite, x, y, angle, scale } of layers().filter((one) => isShown(one, time))) {
    const w = sprite.width / SHARP * unit, h = sprite.height / SHARP * unit;
    c.save();
    c.translate(x * c.canvas.width, y * c.canvas.height);
    c.rotate(angle);
    c.scale(scale, scale);
    c.drawImage(sprite, -w / 2, -h / 2, w, h);
    c.restore();
  }
}

function openWriter(text = null) {
  current = text;
  if (text) style = { font: text.font, color: text.color, back: text.back };
  painting = 'color';
  if (text) text.sprite.hidden = true;
  writing.value = text?.value ?? '';
  writer.hidden = false;
  showStyle();
  writing.focus(); // pendant le toucher, sinon l'iPhone n'ouvre pas le clavier
}

function closeWriter() {
  if (writer.hidden) return;
  writing.blur();
  writer.hidden = true;
  const value = writing.value.trim();
  if (current && !value) {
    current.sprite.remove();
    texts = texts.filter((text) => text !== current);
  } else if (value) {
    if (!current) {
      const sprite = document.createElement('canvas');
      sprite.className = 'sprite';
      current = { x: 0.5, y: 0.4, angle: 0, scale: 1, sprite };
      texts.push(current);
      layer.append(sprite);
    }
    Object.assign(current, style, { value });
    current.sprite.hidden = false;
    drawSprite(current);
    placeSprite(current);
  }
  current = null;
  edits += 1;
}

const fontButtons = FONTS.map(({ name, css }, index) => {
  const button = document.createElement('button');
  button.textContent = name;
  button.style.font = css.replace(/\d+px/, '17px');
  button.addEventListener('click', () => { style.font = index; showStyle(); });
  byId('fonts').append(button);
  return button;
});
const noBack = document.createElement('button');
noBack.id = 'no-back';
noBack.setAttribute('aria-label', 'Sans fond');
noBack.addEventListener('click', () => { style.back = null; showStyle(); });
byId('colors').append(noBack);
const colorButtons = COLORS.map((color) => {
  const button = document.createElement('button');
  button.style.background = color;
  button.setAttribute('aria-label', `Couleur ${color}`);
  button.addEventListener('click', () => { style[painting] = color; showStyle(); });
  byId('colors').append(button);
  return button;
});

function showStyle() {
  fontButtons.forEach((button, index) => button.classList.toggle('chosen', index === style.font));
  colorButtons.forEach((button, index) => button.classList.toggle('chosen', COLORS[index] === style[painting]));
  noBack.hidden = painting !== 'back';
  noBack.classList.toggle('chosen', !style.back);
  byId('paint-text').classList.toggle('chosen', painting === 'color');
  byId('paint-back').classList.toggle('chosen', painting === 'back');
  writing.style.background = style.back ?? 'none';
  writing.style.font = FONTS[style.font].css.replace(/\d+px/, '34px');
  writing.style.color = style.color;
}

byId('paint-text').addEventListener('click', () => { painting = 'color'; showStyle(); });
byId('paint-back').addEventListener('click', () => { painting = 'back'; showStyle(); });
// Garde le clavier ouvert quand on change de police ou de couleur.
for (const id of ['fonts', 'colors', 'targets']) {
  byId(id).addEventListener('pointerdown', (event) => event.preventDefault());
}
byId('date').addEventListener('click', toggleStamp);
byId('add-text').addEventListener('click', () => openWriter());
byId('text-done').addEventListener('click', closeWriter);

// --- Gestes : un doigt déplace, deux doigts tournent et agrandissent --------

const fingers = new Map(); // pointerId -> { x, y }
let held = null;           // texte tenu
let swipeStart = null;
let moved = false;

function pinch() {
  const [a, b] = [...fingers.values()];
  return {
    x: (a.x + (b ?? a).x) / 2,
    y: (a.y + (b ?? a).y) / 2,
    distance: b ? Math.hypot(b.x - a.x, b.y - a.y) : 0,
    angle: b ? Math.atan2(b.y - a.y, b.x - a.x) : 0,
  };
}

layer.addEventListener('pointerdown', (event) => {
  if (fingers.size >= 2) return;
  if (!fingers.size) {
    held = layers().findLast(({ sprite }) => sprite === event.target) ?? null;
    swipeStart = { x: event.clientX, y: event.clientY };
    moved = false;
  } else if (!held) {
    // Deux doigts à côté : on prend le dernier texte, sinon la date.
    held = layers().findLast(({ sprite }) => sprite.style.visibility !== 'hidden') ?? null;
  }
  fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  if (fingers.size === 2) moved = true;
});

layer.addEventListener('pointermove', (event) => {
  if (!fingers.has(event.pointerId)) return;
  const before = pinch();
  fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  if (!moved && Math.hypot(event.clientX - swipeStart.x, event.clientY - swipeStart.y) < 8) return;
  moved = true;
  if (!held) return;

  const after = pinch(), box = layer.getBoundingClientRect();
  held.x = Math.min(1, Math.max(0, held.x + (after.x - before.x) / box.width));
  held.y = Math.min(1, Math.max(0, held.y + (after.y - before.y) / box.height));
  if (before.distance > 0 && after.distance > 0) {
    held.scale = Math.min(6, Math.max(0.25, held.scale * after.distance / before.distance));
    held.angle += after.angle - before.angle;
  }
  placeSprite(held);
  edits += 1;
});

function liftFinger(event) {
  if (!fingers.delete(event.pointerId) || fingers.size) return;
  const text = held;
  held = null;
  if (event.type === 'pointercancel') return;
  if (text) {
    if (!moved && text !== stamp) openWriter(text);
    return;
  }
  const dx = event.clientX - swipeStart.x, dy = event.clientY - swipeStart.y;
  if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy)) chooseGrade(gradeIndex - Math.sign(dx));
}
layer.addEventListener('pointerup', liftFinger);
layer.addEventListener('pointercancel', liftFinger);

// --- Copie retouchée --------------------------------------------------------

async function renderPhoto() {
  const canvas = makeCanvas(photo.naturalWidth, photo.naturalHeight);
  const c = canvas.getContext('2d', { alpha: false });
  c.drawImage(photo, 0, 0);
  paintGrade(c);
  paintDrawing(c);
  paintTexts(c);
  return (await fetch(canvas.toDataURL('image/jpeg', 0.95))).blob();
}

/** Refait les images avec les retouches. Le son est recopié tel quel, sans être réencodé. */
async function renderVideo(file, onProgress) {
  const M = await import(MEDIABUNNY);
  const input = new M.Input({ source: new M.BlobSource(file), formats: M.ALL_FORMATS });
  const output = new M.Output({ format: new M.Mp4OutputFormat(), target: new M.BufferTarget() });
  const canvas = makeCanvas(1080, 1920);
  const c = canvas.getContext('2d', { alpha: false });
  const hadSound = Boolean(await input.getPrimaryAudioTrack());

  conversion = await M.Conversion.init({
    input,
    output,
    video: {
      codec: 'avc',
      bitrate: 10_000_000,
      process(sample) {
        sample.draw(c, 0, 0, canvas.width, canvas.height);
        paintGrade(c);
        paintDrawing(c, sample.timestamp);
        paintTexts(c, sample.timestamp);
        return canvas;
      },
    },
  });
  const lostSound = conversion.discardedTracks.some(({ track }) => track.type === 'audio');
  if (!conversion.isValid || (hadSound && lostSound)) throw new Error('conversion');
  conversion.onProgress = onProgress;
  await conversion.execute();
  return new Blob([output.target.buffer], { type: 'video/mp4' });
}

/** Le fichier à enregistrer : l'original s'il n'y a aucune retouche. */
async function fileToSave(onProgress) {
  const version = edits, isVideo = !clip.hidden;
  const { file } = await currentClip();
  if (!gradeIndex && !layers().length && !strokes.length) return file;
  if (rendered?.edits === version) return rendered.file;

  if (isVideo) clip.pause();
  try {
    const blob = isVideo ? await renderVideo(file, onProgress) : await renderPhoto();
    const name = file.name.replace(/\.\w+$/, isVideo ? '.mp4' : '.jpg');
    rendered = { edits: version, file: new File([blob], name, { type: blob.type }) };
    return rendered.file;
  } finally {
    conversion = null;
    if (isVideo && capture && !document.hidden) clip.play().catch(() => {});
  }
}

function cancelRender() {
  conversion?.cancel().catch(() => {});
}

function resetEditor() {
  cancelRender();
  resetDrawing();
  resetVoiceover();
  resetVoice();
  resetTimeline();
  texts.forEach(({ sprite }) => sprite.remove());
  texts = [];
  stamp?.sprite.remove();
  stamp = null;
  stampOn = false;
  byId('date').classList.remove('on');
  rendered = null;
  current = held = null;
  fingers.clear();
  gradeIndex = 0;
  graded.hidden = true;
  writer.hidden = true;
  writing.blur();
  style = { font: 0, color: COLORS[0], back: null };
  painting = 'color';
}
