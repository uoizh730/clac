'use strict';
// Voix off : on parle pendant que la vidéo défile, et la voix s'ajoute par-dessus le son d'origine.
// Ce micro est ouvert ici, à part, seulement pendant l'enregistrement : celui qui filme n'est pas concerné.

// { samples, peaks, gain, duration, start, span } : `start` est le moment de la vidéo où tombe le début
// de l'enregistrement, `span` la partie gardée, en secondes de la vidéo.
let voiceovers = [];
let taking = null;         // enregistrement en cours
let backgroundPeaks = null; // forme du son de la vidéo

const PEAK_RATE = 100; // points par seconde dans la forme du son
const narratorBar = byId('narrator-bar'), narratorWave = narratorBar.querySelector('canvas');

const blockPeak = (samples, from, to) => {
  let peak = 0;
  for (let i = from; i < to; i += 1) peak = Math.max(peak, Math.abs(samples[i]));
  return peak;
};

function readPeaks(samples) {
  const size = SOUND_RATE / PEAK_RATE;
  return Float32Array.from({ length: Math.ceil(samples.length / size) },
    (_, i) => blockPeak(samples, i * size, Math.min(samples.length, (i + 1) * size)));
}

/** Volume qui amène la voix au niveau d'une vidéo. Les bruits isolés, comme un choc, ne comptent pas. */
function levelOf(peaks) {
  const loud = [...peaks].sort((a, b) => b - a)[Math.min(peaks.length - 1, 12)] ?? 0;
  return loud ? Math.min(12, 0.7 / loud) : 1;
}

/** Ajoute les voix off au son de la vidéo, qui reste entier dessous. */
function addVoiceovers(samples) {
  if (!voiceovers.length) return samples;
  const end = Math.max(...voiceovers.map(({ span }) => span[1]));
  const mix = new Float32Array(Math.max(samples.length, Math.ceil(end * SOUND_RATE)));
  mix.set(samples);
  const fade = SOUND_RATE * 0.01;
  for (const { samples: spoken, gain: volume, start, span } of voiceovers) {
    const from = Math.round(span[0] * SOUND_RATE), to = Math.round(span[1] * SOUND_RATE);
    const shift = Math.round(start * SOUND_RATE);
    for (let i = from; i < to; i += 1) {
      const sum = mix[i] + (spoken[i - shift] ?? 0) * volume * Math.min(1, (i - from) / fade, (to - i) / fade);
      const level = Math.abs(sum);
      // Au-delà de 0,85, on arrondit au lieu de saturer.
      mix[i] = level > 0.85 ? Math.sign(sum) * (0.85 + 0.14 * Math.tanh((level - 0.85) / 0.14)) : sum;
    }
  }
  return mix;
}

const voiceoverKey = () => voiceovers.map(({ id, start, span }) => [id, start, ...span].join(' ')).join('|');

// --- Forme du son -----------------------------------------------------------

/** Dessine des barres : hautes quand ça parle, plates quand c'est silencieux. `start` et `length` en secondes. */
function drawPeaks(canvas, peaks, { start = 0, length, scale = 1, colorAt }) {
  const width = canvas.width = canvas.clientWidth * 2, height = canvas.height = canvas.clientHeight * 2;
  const c = canvas.getContext('2d'), step = 6;
  for (let x = 0; x < width; x += step) {
    const time = x / width * length, next = (x + step) / width * length;
    const from = Math.floor((time - start) * PEAK_RATE), to = Math.max(from + 1, Math.floor((next - start) * PEAK_RATE));
    if (to <= 0 || from >= peaks.length) continue;
    const level = Math.min(1, blockPeak(peaks, Math.max(0, from), Math.min(peaks.length, to)) * scale);
    const h = Math.max(3, Math.sqrt(level) * height * 0.92);
    c.fillStyle = colorAt(time);
    c.fillRect(x, (height - h) / 2, 4, h);
  }
}

function drawVoiceover(canvas, { peaks, gain: volume, start, span }) {
  drawPeaks(canvas, peaks, {
    start,
    length: clipLength() || span[1],
    scale: volume,
    colorAt: (time) => (time >= span[0] && time < span[1] ? '#fff' : 'rgb(255 255 255 / .3)'),
  });
}

/** Le son d'origine en gris, et par-dessus ce qu'on est en train de dire. */
function drawNarrator() {
  const length = clipLength() || taking?.length;
  if (!length) return;
  drawPeaks(narratorWave, backgroundPeaks ?? [], { length, colorAt: () => 'rgb(255 255 255 / .35)' });
  if (!taking?.peaks.length || taking.start === null) return;
  const c = narratorWave.getContext('2d'), { width, height } = narratorWave;
  const level = Math.min(12, 0.7 / Math.max(0.02, blockPeak(taking.peaks, 0, taking.peaks.length)));
  c.fillStyle = '#ff3b30';
  taking.peaks.forEach((peak, i) => {
    const time = taking.start + i * taking.peakTime;
    if (time < taking.position) return;
    const h = Math.max(3, Math.sqrt(Math.min(1, peak * level)) * height * 0.92);
    c.fillRect(time / length * width, (height - h) / 2, 4, h);
  });
}

// --- Enregistrement ---------------------------------------------------------

// Reçoit le son brut du micro, avec l'heure exacte de chaque morceau.
const TAPE = `registerProcessor('tape', class extends AudioWorkletProcessor {
  constructor() { super(); this.block = new Float32Array(2048); this.filled = 0; this.at = 0; }
  process([input]) {
    if (!input[0]) return true;
    if (!this.filled) this.at = currentTime;
    this.block.set(input[0], this.filled);
    this.filled += input[0].length;
    if (this.filled === this.block.length) {
      this.port.postMessage({ at: this.at, samples: this.block.slice() });
      this.filled = 0;
    }
    return true;
  }
});`;

function showNarrator() {
  const on = Boolean(taking);
  byId('narrate-record').classList.toggle('on', on);
  byId('narrate-record').setAttribute('aria-label', on ? 'Arrêter la voix off' : 'Enregistrer la voix off');
  byId('narrator-text').textContent = on
    ? 'Parle ! Le son de la vidéo est coupé le temps d’enregistrer'
    : 'Touche le rond rouge et parle pendant la vidéo';
}

function openNarrator() {
  if (!capture || clip.hidden || saving) return;
  review.classList.remove('choosing-voice');
  review.classList.add('narrating');
  clip.pause();
  clip.currentTime = 0;
  showNarrator();
  drawNarrator();
  const current = capture;
  if (!backgroundPeaks) {
    import(MEDIABUNNY).then((M) => originalSound(M, current.file)).then((samples) => {
      if (capture !== current) return;
      backgroundPeaks = readPeaks(samples);
      const loud = 1 / Math.max(0.05, blockPeak(backgroundPeaks, 0, backgroundPeaks.length));
      backgroundPeaks = backgroundPeaks.map((peak) => peak * loud);
      drawNarrator();
    }).catch(() => {});
  }
}

function releaseTake(take) {
  take.stream?.getTracks().forEach((track) => track.stop());
  take.context.close().catch(() => {});
  clip.loop = true;
}

function closeNarrator() {
  if (taking) {
    const take = taking;
    taking = null;
    releaseTake(take);
  }
  review.classList.remove('narrating');
}

function leaveNarrator() {
  closeNarrator();
  clip.muted = false;
  clip.currentTime = 0;
  clip.play().catch(() => {});
}

async function startTake() {
  // Créé pendant le toucher : sinon l'iPhone le laisse en pause.
  const take = {
    context: new AudioContext(), stream: null, blocks: [], peaks: [], peakTime: 0,
    position: clip.currentTime, length: clipLength(), start: null, capture,
  };
  taking = take;
  take.context.resume().catch(() => {});
  showNarrator();
  clip.muted = true;
  byId('unmute').hidden = true;
  const gone = () => taking !== take;
  let problem = 'Voix off impossible';
  try {
    if (!navigator.onLine) problem = 'Il faut du réseau la première fois';
    // Prêt avant de parler : on ne perd pas une voix off parce qu'il manque un outil à la fin.
    const M = await import(MEDIABUNNY);
    await prepareEncoder(M);
    problem = 'Micro bloqué : autorise-le pour la voix off';
    const stream = await navigator.mediaDevices.getUserMedia({ audio: microphoneConstraints() });
    if (gone()) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    take.stream = stream;
    problem = 'Voix off impossible';

    const { context } = take;
    const code = URL.createObjectURL(new Blob([TAPE], { type: 'text/javascript' }));
    await context.audioWorklet.addModule(code);
    URL.revokeObjectURL(code);
    const tape = new AudioWorkletNode(context, 'tape'), silent = context.createGain();
    silent.gain.value = 0;
    tape.port.onmessage = ({ data }) => {
      take.firstAt ??= data.at;
      take.blocks.push(data.samples);
      take.peaks.push(blockPeak(data.samples, 0, data.samples.length));
      if (taking === take) drawNarrator();
    };
    take.peakTime = 2048 / context.sampleRate;
    context.createMediaStreamSource(stream).connect(tape).connect(silent).connect(context.destination);
    await context.resume();

    clip.loop = false;
    if (Math.abs(clip.currentTime - take.position) > 0.05) clip.currentTime = take.position;
    await clip.play();
    if (gone()) return;
    // L'image affichée maintenant donne le lien entre l'heure du micro et celle de la vidéo.
    const link = (time) => {
      const at = context.currentTime;
      const waitForSound = () => {
        if (gone()) return;
        if (take.firstAt === undefined) setTimeout(waitForSound, 20);
        else take.start = time - (at - take.firstAt);
      };
      waitForSound();
    };
    if (clip.requestVideoFrameCallback) clip.requestVideoFrameCallback((_, { mediaTime }) => link(mediaTime));
    else link(clip.currentTime);
  } catch {
    if (gone()) return;
    closeNarrator();
    toast(problem, 3000);
    clip.muted = false;
    clip.play().catch(() => {});
  }
}

/** Son enregistré d'un seul morceau, à la même cadence que celui de la vidéo. */
async function joinBlocks({ blocks, context: { sampleRate } }) {
  const samples = new Float32Array(blocks.length * 2048);
  blocks.forEach((block, i) => samples.set(block, i * 2048));
  if (sampleRate === SOUND_RATE || !samples.length) return samples;
  const offline = new OfflineAudioContext(1, Math.ceil(samples.length * SOUND_RATE / sampleRate), SOUND_RATE);
  const buffer = offline.createBuffer(1, samples.length, sampleRate), player = offline.createBufferSource();
  buffer.copyToChannel(samples, 0);
  player.buffer = buffer;
  player.connect(offline.destination);
  player.start();
  return (await offline.startRendering()).getChannelData(0);
}

let voiceoverCount = 0;

async function stopTake() {
  const take = taking;
  if (!take) return;
  closeNarrator();
  clip.pause();
  // Pendant le toucher : l'iPhone autorise alors le son pour la suite.
  clip.muted = false;
  clip.play().catch(() => {});
  const heard = take.peaks.reduce((most, peak) => Math.max(most, peak), 0);
  if (take.start === null || heard < 0.0005) {
    toast(take.start === null ? 'Trop court, réessaie' : 'Le micro n’a capté aucun son', 3000);
    return;
  }
  const all = await joinBlocks(take);
  if (capture !== take.capture) return;
  const samples = all.subarray(Math.max(0, Math.round((take.position - take.start) * SOUND_RATE)));
  const duration = samples.length / SOUND_RATE, start = Math.max(take.start, take.position);
  if (duration < SHORTEST || take.length - start < SHORTEST) {
    toast('Trop court, réessaie', 3000);
    return;
  }
  const peaks = readPeaks(samples);
  voiceoverCount += 1;
  const item = {
    id: voiceoverCount, samples, peaks, gain: levelOf(peaks), duration, start,
    span: [start, Math.min(take.length, start + duration)],
  };
  voiceovers.push(item);
  edits += 1;
  timeHint = true; // le panneau s'ouvre tout seul : pas besoin de l'expliquer
  openTimeline();
  await refreshRow(item, () => { voiceovers = voiceovers.filter((one) => one !== item); }, Math.max(0, start - 0.3));
}

/** Refait le son de la vidéo pendant que la ligne de `item` clignote. */
async function refreshRow(item, undo, from) {
  const bar = () => rows.find((row) => row.item === item)?.bar;
  bar()?.classList.add('busy');
  await refreshVoice(() => {
    undo();
    if (review.classList.contains('timing')) openTimeline();
  }, from);
  bar()?.classList.remove('busy');
}

async function removeVoiceover(item) {
  const before = voiceovers;
  voiceovers = voiceovers.filter((one) => one !== item);
  edits += 1;
  clip.play().catch(() => {});
  if (timedItems().length) openTimeline(); else closeTimeline();
  await refreshVoice(() => { voiceovers = before; }, clip.currentTime);
}

function resetVoiceover() {
  closeNarrator();
  voiceovers = [];
  backgroundPeaks = null;
}

/** Trait de lecture, dans le panneau d'enregistrement. */
function followNarrator(time, length) {
  narratorBar.lastElementChild.style.left = `${time / length * 100}%`;
}

// Avant d'enregistrer, on peut glisser sur la barre pour commencer plus loin.
function seekNarrator(event) {
  if (taking || !event.buttons) return;
  const box = narratorBar.getBoundingClientRect();
  const part = Math.min(1, Math.max(0, (event.clientX - box.left) / box.width));
  clip.currentTime = part * Math.max(0, clipLength() - SHORTEST * 2);
}
narratorBar.addEventListener('pointerdown', seekNarrator);
narratorBar.addEventListener('pointermove', seekNarrator);

byId('narrate').addEventListener('click', openNarrator);
byId('narrate-cancel').addEventListener('click', leaveNarrator);
byId('narrate-record').addEventListener('click', () => { if (taking) stopTake(); else startTake(); });
clip.addEventListener('ended', stopTake);
// App quittée en parlant : le micro s'éteint tout de suite, et ce qui est dit est gardé.
document.addEventListener('visibilitychange', () => { if (document.hidden) stopTake(); });
