'use strict';
// Choisir quand un texte, la date, la voix ou un dessin est là dans la vidéo.
// `span` vaut null (tout le temps) ou [début, fin] en secondes.

const SHORTEST = 0.3; // s
const timeline = byId('timeline'), timelineRows = byId('timeline-rows');
let rows = [];        // { item, bar, range, when }
let timeHint = false; // l'explication ne s'affiche qu'une fois

const clipLength = () => (Number.isFinite(clip.duration) && clip.duration > 0 ? clip.duration : 0);

function timedItems() {
  return [
    ...texts.map((item) => ({ item, name: item.value })),
    ...(stampOn ? [{ item: stamp, name: 'Date et heure' }] : []),
    ...(voice ? [{ item: voiceTiming, name: `Voix : ${VOICE_LIST.find(([id]) => id === voice)[1]}` }] : []),
    ...drawingGroups().map((item, index, all) => ({ item, name: all.length > 1 ? `Dessin ${index + 1}` : 'Dessin' })),
  ];
}

const seconds = (value) => `${value.toFixed(1).replace('.', ',').replace(',0', '')} s`;

function showRow({ item, range, when }) {
  const length = clipLength() || 1, [from, to] = item.span ?? [0, length];
  range.style.left = `${from / length * 100}%`;
  range.style.right = `${100 - to / length * 100}%`;
  when.textContent = item.span ? `${seconds(from)} → ${seconds(to)}` : 'Tout le temps';
}

function openTimeline() {
  timelineRows.replaceChildren();
  rows = timedItems().map(({ item, name }) => {
    const row = document.createElement('div');
    row.className = 'time-row';
    row.innerHTML = '<span class="time-name"></span><span class="time-when"></span>'
      + '<div class="time-bar"><div class="time-range"></div><i class="time-head"></i></div>';
    const [label, when, bar] = row.children;
    label.textContent = name;
    timelineRows.append(row);
    const entry = { item, bar, range: bar.firstChild, when };
    bar.addEventListener('pointerdown', (event) => grabRange(event, entry));
    showRow(entry);
    return entry;
  });
  review.classList.add('timing');
}

function closeTimeline() {
  review.classList.remove('timing');
  rows = [];
}

// --- Glisser les bords ------------------------------------------------------

let grabbed = null; // { id, entry, part, x, from, to }

function grabRange(event, entry) {
  const length = clipLength();
  if (grabbed || !length) return;
  const box = entry.bar.getBoundingClientRect();
  const [from, to] = entry.item.span ?? [0, length];
  const x = event.clientX - box.left, left = from / length * box.width, right = to / length * box.width;
  // Un bord s'il est proche du doigt, sinon toute la zone.
  const near = Math.abs(x - left) < Math.abs(x - right) ? 'from' : 'to';
  const gap = Math.min(Math.abs(x - left), Math.abs(x - right));
  const inside = x > left && x < right;
  const part = !entry.item.span || !inside || gap < Math.min(26, (right - left) / 3) ? near : 'all';
  grabbed = { id: event.pointerId, entry, part, x: event.clientX, from, to, width: box.width, length };
  entry.bar.classList.add('held');
  clip.pause();
  event.preventDefault();
}

window.addEventListener('pointermove', (event) => {
  if (event.pointerId !== grabbed?.id) return;
  const { entry, part, width, length } = grabbed;
  const shift = (event.clientX - grabbed.x) / width * length;
  let { from, to } = grabbed;
  if (part === 'from') from = Math.min(to - SHORTEST, Math.max(0, from + shift));
  if (part === 'to') to = Math.max(from + SHORTEST, Math.min(length, to + shift));
  if (part === 'all') {
    const move = Math.max(-from, Math.min(length - to, shift));
    from += move;
    to += move;
  }
  // Tout près du début ou de la fin, on colle au bord.
  if (part !== 'all' && from < length * 0.02) from = 0;
  if (part !== 'all' && to > length * 0.98) to = length;
  entry.item.span = from <= 0 && to >= length ? null : [Math.max(0, from), to];
  showRow(entry);
  // L'image suit le doigt : on voit exactement le moment choisi.
  if (!clip.seeking) clip.currentTime = Math.min(length - 0.05, part === 'to' ? to : from);
});

for (const type of ['pointerup', 'pointercancel']) {
  window.addEventListener(type, async (event) => {
    if (event.pointerId !== grabbed?.id) return;
    const { entry, part, from, to } = grabbed;
    grabbed = null;
    entry.bar.classList.remove('held');
    const [start, end] = entry.item.span ?? [0, clipLength()];
    const changed = start !== from || end !== to;
    if (changed) edits += 1;
    // On rejoue juste avant le moment choisi, pour voir l'effet.
    const replay = Math.max(0, part === 'to' ? end - 1 : start - 0.7);
    if (changed && entry.item === voiceTiming) {
      entry.bar.classList.add('busy');
      await refreshVoice(voice, replay);
      entry.bar.classList.remove('busy');
      return;
    }
    clip.currentTime = replay;
    clip.play().catch(() => {});
  });
}

// --- Affichage au bon moment ------------------------------------------------

const isShown = ({ span }, time) => time === undefined || !span || (time >= span[0] && time < span[1]);

function followTime() {
  requestAnimationFrame(followTime);
  if (!capture) return;
  const time = clip.hidden ? undefined : clip.currentTime;
  for (const one of layers()) {
    const visible = one === held || isShown(one, time) ? '' : 'hidden';
    if (one.sprite.style.visibility !== visible) one.sprite.style.visibility = visible;
  }
  if (!review.classList.contains('drawing')) showDrawing(time);
  if (clip.hidden) return;

  const any = timedItems().length > 0;
  if (byId('moments').hidden === any) {
    byId('moments').hidden = !any;
    if (any && !timeHint) {
      timeHint = true;
      toast('Touche |↔| à droite pour choisir quand ça apparaît', 2600);
    }
  }
  const length = clipLength();
  if (length) for (const { bar } of rows) bar.lastChild.style.left = `${time / length * 100}%`;
}

byId('moments').addEventListener('click', openTimeline);
byId('timeline-done').addEventListener('click', closeTimeline);

function resetTimeline() {
  grabbed = null;
  byId('moments').hidden = true;
  closeTimeline();
}
