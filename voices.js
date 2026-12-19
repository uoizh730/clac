'use strict';
// Voix dans l'aperçu d'une vidéo. Tout se fait après coup, sur le fichier : le micro n'est pas concerné.

const AAC_ENCODER = 'https://cdn.jsdelivr.net/npm/@mediabunny/aac-encoder@1.66.8/dist/bundles/mediabunny-aac-encoder.min.mjs';
const SOUND_RATE = 48000;

const VOICE_LIST = [
  ['', 'Normale'], ['aigu', 'Aiguë'], ['grave', 'Grave'], ['tremblante', 'Tremblante'], ['alien', 'Alien'],
  ['autotune', 'Autotune'], ['robot', 'Robot'], ['papy', 'Papy'], ['tonton', 'Tonton'], ['bebe', 'Bébé'],
  ['geant', 'Géant'], ['talkie', 'Talkie'],
];
let voice = '';
let sound = null;          // son d'origine décodé, en promesse
const voiced = new Map();  // voix -> { key, job } ; job promet { file, url }
const changedSounds = new Map(); // voix -> son entier avec cette voix, en promesse
const outdated = [];       // vidéos remplacées, à libérer
const voiceTiming = { span: null };

const voiceButtons = VOICE_LIST.map(([id, name]) => {
  const button = document.createElement('button');
  button.textContent = name;
  button.addEventListener('click', () => chooseVoice(id));
  byId('voices').append(button);
  return button;
});

function showVoice(busy = false) {
  voiceButtons.forEach((button, index) => {
    const chosen = VOICE_LIST[index][0] === voice;
    button.classList.toggle('chosen', chosen);
    button.classList.toggle('busy', chosen && busy);
  });
  byId('voice').classList.toggle('on', Boolean(voice));
}

/** Son de la vidéo, en mono. */
async function readSound(M, file) {
  const context = new OfflineAudioContext(1, 1, SOUND_RATE);
  const decode = async (blob) => context.decodeAudioData(await blob.arrayBuffer());
  const buffer = await decode(file).catch(async () => {
    // Certains iPhone ne lisent pas le son d'une vidéo directement : on l'en sort d'abord.
    const input = new M.Input({ source: new M.BlobSource(file), formats: M.ALL_FORMATS });
    const output = new M.Output({ format: new M.Mp4OutputFormat(), target: new M.BufferTarget() });
    const extraction = await M.Conversion.init({ input, output, video: { discard: true } });
    await extraction.execute();
    return decode(new Blob([output.target.buffer]));
  });
  const mono = buffer.getChannelData(0).slice();
  for (let channel = 1; channel < buffer.numberOfChannels; channel += 1) {
    buffer.getChannelData(channel).forEach((value, i) => { mono[i] += value; });
  }
  if (buffer.numberOfChannels > 1) mono.forEach((value, i) => { mono[i] = value / buffer.numberOfChannels; });
  return mono;
}

/** Son d'origine, décodé une seule fois. Une vidéo muette donne un silence. */
function originalSound(M, file) {
  sound ??= (async () => {
    const input = new M.Input({ source: new M.BlobSource(file), formats: M.ALL_FORMATS });
    if (await input.getPrimaryAudioTrack()) return readSound(M, file);
    return new Float32Array(Math.ceil(await input.computeDuration() * SOUND_RATE));
  })();
  return sound;
}

async function prepareEncoder(M) {
  if (await M.canEncodeAudio('aac', { numberOfChannels: 1, sampleRate: SOUND_RATE, bitrate: 128_000 })) return;
  (await import(AAC_ENCODER)).registerAacEncoder();
}

function transform(samples, id) {
  return new Promise((resolve, reject) => {
    const worker = new Worker('voice-worker.js');
    const finish = (action) => (event) => { worker.terminate(); action(event.data ?? event); };
    worker.onmessage = finish(resolve);
    worker.onerror = finish(reject);
    worker.postMessage({ samples, rate: SOUND_RATE, voice: id }); // copie : l'original resservira
  });
}

/** Même vidéo, images recopiées telles quelles, avec la nouvelle voix. */
async function replaceSound(M, file, samples) {
  const input = new M.Input({ source: new M.BlobSource(file), formats: M.ALL_FORMATS });
  const track = await input.getPrimaryVideoTrack(), oldSound = await input.getPrimaryAudioTrack();
  const begin = Math.max(0, await oldSound?.getFirstTimestamp() ?? 0);
  await prepareEncoder(M);

  const output = new M.Output({ format: new M.Mp4OutputFormat(), target: new M.BufferTarget() });
  const images = new M.EncodedVideoPacketSource(track.codec);
  const audioSource = new M.AudioSampleSource({ codec: 'aac', bitrate: 128_000 });
  output.addVideoTrack(images);
  output.addAudioTrack(audioSource);
  await output.start();

  const copyImages = async () => {
    const decoderConfig = await track.getDecoderConfig();
    for await (const packet of new M.EncodedPacketSink(track).packets()) await images.add(packet, { decoderConfig });
    images.close();
  };
  const addSound = async () => {
    for (let from = 0; from < samples.length; from += SOUND_RATE / 2) {
      const sample = new M.AudioSample({
        data: samples.subarray(from, from + SOUND_RATE / 2),
        format: 'f32',
        numberOfChannels: 1,
        sampleRate: SOUND_RATE,
        timestamp: begin + from / SOUND_RATE,
      });
      await audioSource.add(sample);
      sample.close();
    }
    audioSource.close();
  };
  await Promise.all([copyImages(), addSound()]);
  await output.finalize();
  return new Blob([output.target.buffer], { type: 'video/mp4' });
}

/** La voix changée seulement entre les deux moments choisis, avec un fondu très court aux bords. */
function mixSpan(original, changed, span) {
  if (!span) return changed;
  const fade = SOUND_RATE * 0.015, [from, to] = span.map((value) => value * SOUND_RATE);
  return original.map((value, i) => {
    const part = Math.min(1, Math.max(0, Math.min(i - from, to - i) / fade + 0.5));
    return value + (changed[i] - value) * part;
  });
}

const soundKey = () => `${voice} ${voiceTiming.span ?? ''} ${voiceoverKey()}`;

function voicedClip(id) {
  const key = soundKey();
  const known = voiced.get(id);
  if (known?.key === key) return known.job;

  const { file } = capture, { span } = voiceTiming;
  const job = (async () => {
    const M = await import(MEDIABUNNY);
    const original = await originalSound(M, file);
    if (id && !changedSounds.has(id)) changedSounds.set(id, transform(original, id));
    const spoken = id ? mixSpan(original, await changedSounds.get(id), span) : original;
    const blob = await replaceSound(M, file, addVoiceovers(spoken));
    const result = new File([blob], file.name.replace(/\.\w+$/, '.mp4'), { type: blob.type });
    return { file: result, url: URL.createObjectURL(result) };
  })();
  job.catch(() => {
    if (voiced.get(id)?.job === job) voiced.delete(id);
    changedSounds.delete(id);
    sound = null;
  });
  if (known) outdated.push(known.job);
  voiced.set(id, { key, job });
  return job;
}

/** La vidéo à montrer et à enregistrer : avec la voix choisie et les voix off, ou l'originale. */
const currentClip = async () => (voice || voiceovers.length ? voicedClip(voice) : capture);

const forget = (job) => job.then(({ url }) => URL.revokeObjectURL(url)).catch(() => {});

/** Prépare la vidéo avec le son actuel et la joue. En cas d'échec, `undo` remet le son d'avant. */
async function refreshVoice(undo, from = 0) {
  const current = capture, key = soundKey();
  const changed = () => capture !== current || soundKey() !== key;
  showVoice(Boolean(voice));
  try {
    await currentClip();
    if (changed()) return;
    if (!document.hidden) await playClip(from);
    outdated.splice(0).forEach(forget);
  } catch {
    if (changed()) return;
    undo();
    edits += 1;
    if (!document.hidden) clip.play().catch(() => {});
    toast(navigator.onLine ? 'Voix impossible sur cette vidéo' : 'Il faut du réseau la première fois', 3000);
  }
  showVoice();
}

async function chooseVoice(id) {
  if (!capture || saving || id === voice) return;
  const previous = voice, { span } = voiceTiming;
  voice = id;
  if (!id) voiceTiming.span = null;
  edits += 1;
  // Pendant le toucher : l'iPhone autorise alors le son pour la suite.
  clip.muted = false;
  clip.play().catch(() => {});
  byId('unmute').hidden = true;
  await refreshVoice(() => {
    voice = previous;
    voiceTiming.span = span;
  });
}

function resetVoice() {
  [...outdated.splice(0), ...[...voiced.values()].map(({ job }) => job)].forEach(forget);
  voiced.clear();
  changedSounds.clear();
  voiceTiming.span = null;
  sound = null;
  voice = '';
  byId('voices').scrollLeft = 0;
  review.classList.remove('choosing-voice');
  showVoice();
}

byId('voice').addEventListener('click', () => review.classList.toggle('choosing-voice'));
