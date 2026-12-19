'use strict';
// Choisir quand un texte, la date, la voix ou un dessin est là dans la vidéo.
// `span` vaut null (tout le temps) ou [début, fin] en secondes.

const SHORTEST = 0.3; // s
const timeline = byId('timeline'), timelineRows = byId('timeline-rows');
let rows = [];        // { item, bar, range, when, wave }
let timeHint = false; // l'explication ne s'affiche qu'une fois

const clipLength = () => (Number.isFinite(clip.duration) && clip.duration > 0 ? clip.duration : 0);

function timedItems() {
  return [
    ...voiceovers.map((item, index, all) => ({ item, name: all.length > 1 ? `Voix off ${index + 1}` : 'Voix off' })),
    ...texts.map((item) => ({ item, name: item.value })),
    ...(stampOn ? [{ item: stamp, name: 'Date et heure' }] : []),
    ...(voice ? [{ item: voiceTiming, name: `Voix : ${VOICE_LIST.find(([id]) => id === voice)[1]}` }] : []),
    ...drawingGroups().map((item, index, all) => ({ item, name: all.length > 1 ? `Dessin ${index + 1}` : 'Dessin' })),
  ];
}

const seconds = (value) => `${value.toFixed(1).replace('.', ',').replace(',0', '')} s`;

function showRow({ item, range, when, wave }) {
  const length = clipLength() || 1, [from, to] = item.span ?? [0, length];
  range.style.left = `${from / length * 100}%`;
  range.style.right = `${100 - to / length * 100}%`;
  when.textContent = item.span ? `${seconds(from)} → ${seconds(to)}` : 'Tout le temps';
  if (wave) drawVoiceover(wave, item);
}

function openTimeline() {
  review.classList.add('timing');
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
    if (voiceovers.includes(item)) {
      row.classList.add('spoken');
      entry.wave = document.createElement('canvas');
      bar.prepend(entry.wave);
      const remove = document.createElement('button');
      remove.textContent = 'Supprimer';
      remove.addEventListener('click', () => removeVoiceover(item));
      label.after(remove);
    }
    bar.addEventListener('pointerdown', (event) => grabRange(event, entry));
    showRow(entry);
    return entry;
  });
}

function closeTimeline() {
  review.classList.remove('timing');
  rows = [];
}

// --- Glisser les bords ------------------------------------------------------

let grabbed = null; // { id, entry, part, x, from, to, start }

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
  const whole = from <= 0 && to >= length;
  const part = whole || !inside || gap < Math.min(26, (right - left) / 3) ? near : 'all';
  grabbed = { id: event.pointerId, entry, part, x: event.clientX, from, to, width: box.width, length, start: entry.item.start };
  entry.bar.classList.add('held');
  clip.pause();
  event.preventDefault();
}

window.addEventListener('pointermove', (event) => {
  if (event.pointerId !== grabbed?.id) return;
  const { entry, part, width, length } = grabbed;
  const shift = (event.clientX - grabbed.x) / width * length;
  let { from, to } = grabbed;
  // Une voix off ne peut pas s'étirer plus loin que ce qui a été enregistré.
  const spoken = voiceovers.includes(entry.item);
  const first = spoken ? Math.max(0, grabbed.start) : 0;
  const last = spoken ? Math.min(length, grabbed.start + entry.item.duration) : length;
  if (part === 'from') from = Math.min(to - SHORTEST, Math.max(first, from + shift));
  if (part === 'to') to = Math.max(from + SHORTEST, Math.min(last, to + shift));
  if (part === 'all') {
    const move = Math.max(-from, Math.min(length - to, shift));
    from += move;
    to += move;
    if (spoken) entry.item.start = grabbed.start + move; // la voix se déplace avec sa zone
  }
  // Tout près du début ou de la fin, on colle au bord.
  if (part !== 'all' && from < first + length * 0.02) from = first;
  if (part !== 'all' && to > last - length * 0.02) to = last;
  entry.item.span = !spoken && from <= 0 && to >= length ? null : [Math.max(0, from), to];
  showRow(entry);
  // L'image suit le doigt : on voit exactement le moment choisi.
  if (!clip.seeking) clip.currentTime = Math.min(length - 0.05, part === 'to' ? to : from);
});

for (const type of ['pointerup', 'pointercancel']) {
  window.addEventListener(type, async (event) => {
    if (event.pointerId !== grabbed?.id) return;
    const { entry, part, from, to, start: placed } = grabbed;
    grabbed = null;
    entry.bar.classList.remove('held');
    const [start, end] = entry.item.span ?? [0, clipLength()];
    const changed = start !== from || end !== to;
    if (changed) edits += 1;
    // On rejoue juste avant le moment choisi, pour voir l'effet.
    const replay = Math.max(0, part === 'to' ? end - 1 : start - 0.7);
    const { item } = entry, spoken = voiceovers.includes(item);
    if (changed && (item === voiceTiming || spoken)) {
      const full = from <= 0 && to >= clipLength();
      await refreshRow(item, () => {
        item.span = full && !spoken ? null : [from, to];
        if (spoken) item.start = placed;
      }, replay);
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
  if (!length) return;
  for (const { bar } of rows) bar.lastChild.style.left = `${time / length * 100}%`;
  followNarrator(time, length);
}

byId('moments').addEventListener('click', openTimeline);
byId('timeline-done').addEventListener('click', closeTimeline);

function resetTimeline() {
  grabbed = null;
  byId('moments').hidden = true;
  closeTimeline();
}
