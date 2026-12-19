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
const voiced = new Map();  // voix -> promesse de { file, url }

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
  const begin = Math.max(0, await oldSound.getFirstTimestamp());
  if (!await M.canEncodeAudio('aac', { numberOfChannels: 1, sampleRate: SOUND_RATE, bitrate: 128_000 })) {
    (await import(AAC_ENCODER)).registerAacEncoder();
  }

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

function voicedClip(id) {
  if (!voiced.has(id)) {
    const { file } = capture;
    const job = (async () => {
      const M = await import(MEDIABUNNY);
      sound ??= readSound(M, file);
      const blob = await replaceSound(M, file, await transform(await sound, id));
      const result = new File([blob], file.name.replace(/\.\w+$/, '.mp4'), { type: blob.type });
      return { file: result, url: URL.createObjectURL(result) };
    })();
    job.catch(() => { voiced.delete(id); sound = null; });
    voiced.set(id, job);
  }
  return voiced.get(id);
}

/** La vidéo à montrer et à enregistrer : avec la voix choisie, ou l'originale. */
const currentClip = async () => (voice ? voicedClip(voice) : capture);

async function chooseVoice(id) {
  if (!capture || saving || id === voice) return;
  const current = capture, previous = voice;
  voice = id;
  edits += 1;
  // Pendant le toucher : l'iPhone autorise alors le son pour la suite.
  clip.muted = false;
  clip.play().catch(() => {});
  byId('unmute').hidden = true;
  showVoice(Boolean(id));
  try {
    await currentClip();
    if (capture !== current || voice !== id) return;
    if (!document.hidden) await playClip();
  } catch {
    if (capture !== current || voice !== id) return;
    voice = previous === id ? '' : previous;
    edits += 1;
    toast(navigator.onLine ? 'Voix impossible sur cette vidéo' : 'Il faut du réseau la première fois', 3000);
  }
  showVoice();
}

function resetVoice() {
  for (const job of voiced.values()) job.then(({ url }) => URL.revokeObjectURL(url)).catch(() => {});
  voiced.clear();
  sound = null;
  voice = '';
  byId('voices').scrollLeft = 0;
  review.classList.remove('choosing-voice');
  showVoice();
}

byId('voice').addEventListener('click', () => review.classList.toggle('choosing-voice'));
