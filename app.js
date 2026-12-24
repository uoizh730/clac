'use strict';

const HOLD_DELAY = 250;      // ms avant qu'un appui devienne une vidéo
const LOCK_DISTANCE = 70;    // px à glisser vers la droite pour verrouiller
const UNLOCK_DISTANCE = 35;  // px du bouton où le cadenas se libère
const MIN_RECORDING = 500;   // ms
const MAX_ZOOM = 6;
const ZOOM_DOUBLE = 110;     // px à glisser vers le haut pour doubler le zoom
const DRAG_THRESHOLD = 15;   // px avant qu'un toucher devienne un glissement
const DOUBLE_TAP_DELAY = 300;
const MIRROR_SELFIE = true;  // selfie enregistré comme à l'écran

const $ = (id) => document.getElementById(id);
const stage = $('stage'), source = $('source'), view = $('view'), shutter = $('shutter');
const review = $('review'), photo = $('photo'), clip = $('clip');
const ctx = view.getContext('2d', { alpha: false });

/** starting | idle | takingPhoto | recording | finishing | reviewing */
let state = 'starting';
let facing = 'environment';
let videoTrack = null;
let audioTrack = null;
let opening = false;

// --- Caméra ---------------------------------------------------------------

const videoConstraints = (mode, wide = mode === facing && lensZoom < 1) => ({
  ...(wide ? { deviceId: { exact: wideCameraId } } : { facingMode: { ideal: mode } }),
  width: { ideal: 1920 },
  height: { ideal: 1080 },
  frameRate: { ideal: 30 },
});

/** Ouvre une caméra, et le micro avec. Sur iPhone, rouvrir une caméra peut couper le micro
 *  déjà ouvert sans le signaler : on en reprend donc un neuf à chaque fois. */
async function openCamera(mode, { wide = false, keepZoom = false } = {}) {
  if (opening) return;
  opening = true;
  try {
    // L'iPhone n'ouvre qu'une caméra à la fois. La dernière image reste affichée entre-temps.
    videoTrack?.stop();
    videoTrack = null;

    const video = videoConstraints(mode, wide);
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video, audio: microphoneConstraints() });
    } catch {
      // Micro refusé : on filme quand même, et startRecording prévient qu'il n'y a pas de son.
      stream = await navigator.mediaDevices.getUserMedia({ video });
    }

    if (document.hidden) {
      // App quittée pendant l'ouverture : on ne garde rien d'allumé.
      stream.getTracks().forEach((track) => track.stop());
      return;
    }

    const newAudio = stream.getAudioTracks()[0];
    if (newAudio) connectMicrophone(newAudio);

    const track = stream.getVideoTracks()[0];
    facing = mode;
    lensZoom = wide ? WIDE_ZOOM : 1;
    if (!keepZoom) setZoom(1);
    shownZoom = 1;
    videoTrack = track;
    track.addEventListener('ended', reopenIfNeeded);
    source.srcObject = new MediaStream([track]);
    playSource();
  } finally {
    opening = false;
  }
}

// Le micro passe par une sortie audio fixe. La vidéo enregistre cette sortie : on peut donc
// changer de micro en filmant sans couper ni décaler le son.
// Son brut, comme Dictaphone : aucun filtre de l'iPhone sur le bruit ou l'écho.
const RAW_MICROPHONE = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
let rawMicrophoneWorks = true;
let phoneMicrophoneId = null;
let microphoneOpening = false;

function microphoneConstraints() {
  const device = phoneMicrophoneId ? { deviceId: { ideal: phoneMicrophoneId } } : {};
  return { ...device, ...(rawMicrophoneWorks ? RAW_MICROPHONE : {}) };
}

/** Ouvre le micro seul, sans toucher à la caméra. */
async function openMicrophone() {
  if (microphoneOpening) return;
  microphoneOpening = true;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: microphoneConstraints() });
    const track = stream.getAudioTracks()[0];
    if (document.hidden || state === 'reviewing') track.stop(); else connectMicrophone(track);
  } catch {
  } finally {
    microphoneOpening = false;
  }
}

/** Toujours le micro du téléphone, même si des écouteurs Bluetooth sont connectés. */
async function preferPhoneMicrophone(track) {
  const isPhone = (label) => /iphone|ipad/i.test(label);
  if (isPhone(track.label)) return;
  const devices = await navigator.mediaDevices.enumerateDevices().catch(() => []);
  const phone = devices.find((device) => device.kind === 'audioinput' && isPhone(device.label));
  if (!phone || phone.deviceId === phoneMicrophoneId || audioTrack !== track) return;
  phoneMicrophoneId = phone.deviceId;
  await openMicrophone();
}

/** Un vrai micro capte toujours un peu de bruit. Si le son brut reste à zéro pile, c'est que
 *  l'iPhone ne le fournit pas : on repasse au micro filtré plutôt que de filmer en muet. */
async function checkRawMicrophone(track) {
  if (!rawMicrophoneWorks) return;
  let silentChecks = 0;
  while (silentChecks < 15) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    if (audioTrack !== track || track.readyState !== 'live') return;
    if (document.hidden || audio.context.state !== 'running') continue;
    if (microphoneLevel() > 0) return;
    silentChecks += 1;
  }
  rawMicrophoneWorks = false;
  await openMicrophone();
}

// Sans ses filtres, l'iPhone livre un son très faible : on remonte le volume nous-mêmes.
// On ne touche qu'au volume, lentement, et le bruit de fond seul ne le fait pas monter.
const VOICE_LEVEL = 0.5;   // niveau visé pour une voix
const SOUND_FLOOR = 0.01;  // en dessous, c'est du bruit de fond
const MAX_GAIN = 12;
let gain = 4;

function adjustGain() {
  if (!audioTrack || audio?.context.state !== 'running') return;
  const peak = microphoneLevel();
  if (!rawMicrophoneWorks) gain = 1;
  else if (peak * gain > 0.9) gain = Math.max(1, 0.8 / peak);
  else if (peak > SOUND_FLOOR && peak * gain < VOICE_LEVEL) {
    gain = Math.min(MAX_GAIN, VOICE_LEVEL / peak, gain * 1.06);
  }
  audio.volume.gain.setTargetAtTime(gain, audio.context.currentTime, 0.05);
}
setInterval(adjustGain, 100);

let audio = null; // { context, meter, volume, output, samples, input }

function connectMicrophone(track) {
  if (!audio) {
    const context = new AudioContext();
    const meter = context.createAnalyser();
    const output = context.createMediaStreamDestination();
    meter.fftSize = 8192;
    const volume = context.createGain();
    volume.gain.value = gain;
    // Évite que ça sature quand un bruit fort arrive d'un coup.
    const limiter = context.createDynamicsCompressor();
    limiter.threshold.value = -6;
    limiter.knee.value = 0;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.1;
    meter.connect(volume).connect(limiter).connect(output);
    audio = { context, meter, volume, output, samples: new Float32Array(meter.fftSize), input: null };
  }
  audio.input?.disconnect();
  if (audioTrack !== track) audioTrack?.stop();
  audioTrack = track;
  audio.input = audio.context.createMediaStreamSource(new MediaStream([track]));
  audio.input.connect(audio.meter);
  wakeAudio();
  checkRawMicrophone(track);
  preferPhoneMicrophone(track);
}

/** L'iPhone met l'audio en pause au lancement ou après un appel : chaque toucher le relance. */
function wakeAudio() {
  if (audio && !document.hidden && state !== 'reviewing' && audio.context.state !== 'running') audio.context.resume().catch(() => {});
}

function microphoneLevel() {
  if (!audio) return 0;
  audio.meter.getFloatTimeDomainData(audio.samples);
  return audio.samples.reduce((peak, sample) => Math.max(peak, Math.abs(sample)), 0);
}

/** La caméra est ouverte, mais l'iPhone peut refuser de lancer l'image sans un toucher.
 *  Ce n'est pas un refus d'autorisation : un simple toucher suffit à débloquer. */
function playSource() {
  source.play().catch((error) => {
    // AbortError : une autre caméra a pris la place entre-temps.
    if (error.name === 'AbortError' || !source.paused) return;
    showMessage('Touche le bouton pour lancer la caméra.', 'Lancer', `image : ${error.name}`);
  });
}

function showMessage(text, button, detail) {
  $('message-text').textContent = text;
  $('retry').textContent = button;
  $('message-detail').textContent = detail;
  $('message').hidden = false;
}

let denials = 0;

async function start() {
  if (opening) return;
  $('message').hidden = true;
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('unsupported');
    await openCamera(facing);
    findWideCamera();
    denials = 0;
    if (state === 'starting') state = 'idle';
  } catch (error) {
    if (state === 'recording') stopRecording();
    const detail = `caméra : ${error.name} ${error.message}`;
    if (error.name === 'NotAllowedError') {
      denials += 1;
      showMessage('L’iPhone bloque la caméra. Va dans Réglages → Apps → Safari → Appareil photo, '
        + 'choisis « Autoriser », fais pareil pour Micro, puis reviens ici.', 'Réessayer', detail);
    } else {
      showMessage('Caméra indisponible. Ferme les autres applis qui l’utilisent, puis réessaie.',
        'Réessayer', detail);
    }
  }
}

function retry() {
  if (videoTrack?.readyState === 'live') {
    // Lancé directement pendant le toucher, sans attente : c'est ce que l'iPhone exige.
    $('message').hidden = true;
    playSource();
  } else if (denials >= 2) {
    // Safari garde un refus en mémoire tant que la page n'est pas rechargée.
    location.reload();
  } else {
    start();
  }
}

async function switchCamera() {
  if ((state !== 'idle' && state !== 'recording') || opening) return;
  const previous = facing;
  try {
    await openCamera(previous === 'environment' ? 'user' : 'environment');
    updateLight();
  } catch {
    facing = previous;
    start();
  }
}

function releaseMicrophone() {
  audioTrack?.stop();
  audioTrack = null;
  audio?.input?.disconnect();
  if (audio) audio.input = null;
  audio?.context.suspend().catch(() => {});
}

/** Coupe caméra et micro quand on quitte l'app : l'iPhone n'affiche plus qu'ils sont utilisés. */
function releaseDevices() {
  videoTrack?.stop();
  videoTrack = null;
  source.srcObject = null;
  releaseMicrophone();
}

function reopenIfNeeded() {
  if (document.hidden || opening || state === 'starting') return;
  // Pendant l'aperçu la caméra peut rester éteinte : closeReview la rallume.
  if (state === 'finishing' || state === 'reviewing') return;
  if (videoTrack?.readyState !== 'live') start();
  else playSource();
}

let zoom = 1;       // demandé par le doigt
let shownZoom = 1;  // affiché, il le rattrape en douceur

// Objectif ultra grand-angle : une autre caméra arrière, ouverte seulement quand on descend à ×0,5.
const WIDE_ZOOM = 0.5;
let wideCameraId = null;   // null : ce téléphone n'en a pas
let lensZoom = 1;          // zoom de l'objectif ouvert quand son image n'est pas recadrée
let wideRefusedAt = -Infinity;

/** Objectif ouvert en ce moment : les filtres recommencent leur suivi quand il change. */
const cameraKey = () => `${facing} ${lensZoom}`;
const canGoWide = () => facing === 'environment' && wideCameraId !== null;

async function findWideCamera() {
  const devices = await navigator.mediaDevices.enumerateDevices().catch(() => []);
  wideCameraId = devices.find(({ kind, label }) => (
    kind === 'videoinput' && /ultra/i.test(label) && !/front|avant/i.test(label)))?.deviceId || null;
}

/** Ouvre l'objectif qui va avec le zoom demandé. L'image garde le même cadrage pendant le changement. */
async function matchLens() {
  const wide = zoom < 1;
  if (wide === lensZoom < 1 || opening || !videoTrack || (state !== 'idle' && state !== 'recording')) return;
  if (!wide && shownZoom < 0.97) return; // le recadrage finit d'abord de rejoindre l'autre objectif
  try {
    await openCamera('environment', { wide, keepZoom: true });
    updateLight();
  } catch {
    if (wide) wideCameraId = null;
    start();
  }
}

function setZoom(value) {
  zoom = value < 1 && canGoWide() ? WIDE_ZOOM : Math.min(MAX_ZOOM, Math.max(1, value));
  $('zoom').textContent = `${zoom.toFixed(1).replace('.', ',')}×`;
  $('zoom').classList.toggle('visible', zoom > 1.05 || zoom < 1);
}

/** Zoom après un glissement vertical de `up` px vers le haut, en partant de `from`. */
function zoomByDrag(from, up) {
  const distance = Math.sign(up) * Math.max(0, Math.abs(up) - DRAG_THRESHOLD);
  const value = from * 2 ** (distance / ZOOM_DOUBLE);
  // Pas d'image entre les deux objectifs : on saute de l'un à l'autre, sans hésiter au milieu.
  const wide = value < (zoom < 1 ? 0.7 : 0.85);
  if (wide && from <= 1 && !canGoWide() && performance.now() - wideRefusedAt > 4000) {
    wideRefusedAt = performance.now();
    toast(facing === 'user' ? 'Pas de ×0,5 sur la caméra avant' : 'Pas d’objectif ×0,5 sur ce téléphone');
  }
  setZoom(wide ? WIDE_ZOOM : Math.max(1, value));
}

let newFrame = false;
let lastFrameAt = 0;
let lastDrawAt = 0;

/** Signale chaque nouvelle image de la caméra : on dessine à son rythme, sans saccade. */
function watchFrames() {
  source.requestVideoFrameCallback?.(() => {
    newFrame = true;
    lastFrameAt = performance.now();
    watchFrames();
  });
}

/** Copie la caméra dans le canvas, recadrée en 9:16. La vidéo enregistre le canvas, pas la
 *  caméra : c'est ce qui permet de changer de caméra sans couper le fichier. */
function draw() {
  // Photo : l'image se fige dès l'appui, le temps de créer le fichier.
  if (state === 'takingPhoto' || state === 'reviewing') return;

  const now = performance.now();
  const cameraSilent = now - lastFrameAt > 100;
  if (!newFrame && !(cameraSilent && now - lastDrawAt > 30)) return;
  newFrame = false;
  lastDrawAt = now;
  if (state === 'recording') loudest = Math.max(loudest, microphoneLevel());

  const w = source.videoWidth, h = source.videoHeight;
  if (!videoTrack || !w || !h || source.readyState < 2) {
    // Changement de caméra : on répète la dernière image, sinon la vidéo aurait un trou
    // et l'aperçu saccaderait à cet endroit.
    if (state === 'recording' || state === 'finishing') ctx.drawImage(view, 0, 0);
    return;
  }

  matchLens();
  if (!videoTrack) return;
  shownZoom += (Math.max(zoom, lensZoom) - shownZoom) * 0.35;
  viewZoom = Math.max(shownZoom, lensZoom * STEADY_CROP);
  try {
    holdSteady(viewZoom);
  } catch (error) {
    console.error(error); // le stabilisateur en panne ne doit pas arrêter la caméra
    steady = { x: 0, y: 0 };
  }
  paintCamera(ctx, view.width, view.height, viewZoom, steady);
  paintCameraFilter(ctx, viewZoom, paintCamera);
}

function paintCamera(c, width, height, zoomed, shift = { x: 0, y: 0 }) {
  const w = source.videoWidth, h = source.videoHeight;
  const scale = Math.max(width / w, height / h) * zoomed / lensZoom;
  const dw = w * scale, dh = h * scale;
  c.save();
  c.translate(shift.x * width / 1080, shift.y * height / 1920);
  if (facing === 'user' && MIRROR_SELFIE) {
    c.translate(width, 0);
    c.scale(-1, 1);
  }
  c.drawImage(source, (width - dw) / 2, (height - dh) / 2, dw, dh);
  c.restore();
}

/** Fait le point à l'endroit touché, si le navigateur le permet. */
async function focusAt(event) {
  if (!videoTrack || (state !== 'idle' && state !== 'recording')) return;
  const box = view.getBoundingClientRect();
  const x = event.clientX - box.left, y = event.clientY - box.top;
  const modes = videoTrack.getCapabilities?.().focusMode ?? [];
  const mode = ['single-shot', 'continuous'].find((name) => modes.includes(name));
  const supported = navigator.mediaDevices.getSupportedConstraints().pointsOfInterest;

  // Safari ne le permet pas : pas de faux carré de focus, ce serait mentir.
  if (!mode || !supported) return;

  const ring = $('focus');
  ring.style.left = `${x}px`;
  ring.style.top = `${y}px`;
  ring.classList.remove('visible');
  void ring.offsetWidth; // relance l'animation
  ring.classList.add('visible');

  const centered = (value) => 0.5 + (value - 0.5) / viewZoom * lensZoom;
  let px = centered(x / box.width);
  if (facing === 'user' && MIRROR_SELFIE) px = 1 - px;
  await videoTrack.applyConstraints({
    advanced: [{ pointsOfInterest: [{ x: px, y: centered(y / box.height) }], focusMode: mode }],
  }).catch(() => {});
}

// --- Flash ----------------------------------------------------------------

const pauseFor = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let flashOn = false;
let lightChange = Promise.resolve();

/** Arrière : la lampe du téléphone. Avant : il n'y en a pas, l'écran éclaire en blanc. */
function setLight(on) {
  stage.classList.toggle('screen-light', on && facing === 'user');
  stage.classList.toggle('photo-light', state === 'flashing');
  const track = videoTrack;
  if (facing === 'user' || !track?.getCapabilities?.().torch) return Promise.resolve();
  lightChange = lightChange.then(() => track.applyConstraints({
    ...videoConstraints(facing), advanced: [{ torch: on }],
  })).catch(() => {});
  return lightChange;
}

/** Pendant une vidéo, la lumière suit le bouton, même entre deux coupures. */
function updateLight() {
  setLight(flashOn && state === 'recording');
}

/** Comme l'appareil photo : un premier éclair court, puis le vrai, le temps que l'image s'adapte. */
async function flashForPhoto() {
  await setLight(true);
  if (facing === 'user') {
    await pauseFor(800); // l'écran éclaire moins qu'une lampe : la caméra a besoin de s'adapter
    return;
  }
  await pauseFor(220);
  await setLight(false);
  await pauseFor(120);
  await setLight(true);
  await pauseFor(450);
}

function toggleFlash() {
  if (!flashOn && facing === 'environment' && videoTrack && !videoTrack.getCapabilities?.().torch) {
    toast('Safari ne donne pas accès au flash arrière', 3000);
    return;
  }
  flashOn = !flashOn;
  $('flash').classList.toggle('on', flashOn);
  $('flash').setAttribute('aria-pressed', String(flashOn));
  updateLight();
}

// --- Photo et vidéo -------------------------------------------------------

async function takePhoto() {
  if (state !== 'idle' || !videoTrack) return;
  let blob = null;
  if (flashOn) {
    state = 'flashing';
    await flashForPhoto();
    if (state !== 'flashing') return;
    newFrame = true;
    draw();
  }
  state = 'takingPhoto';
  if (flashOn) setLight(false);
  try {
    // toDataURL plutôt que toBlob, que le navigateur peut retarder de plusieurs secondes.
    blob = await (await fetch(view.toDataURL('image/jpeg', 0.95))).blob();
  } catch {}
  showReview(blob, 'photo');
}

let recorder = null;
let wakeLock = null;
let recordingSince = 0;
let recordedAt = null;
let loudest = 0; // son le plus fort capté pendant la vidéo

function recordingType() {
  return ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4', 'video/webm']
    .find((type) => MediaRecorder.isTypeSupported(type)) ?? '';
}

function startRecording() {
  if (state !== 'idle' || !videoTrack) return false;

  const stream = view.captureStream();
  const canvasTrack = stream.getVideoTracks()[0];
  const hasMicrophone = audioTrack?.readyState === 'live' || microphoneOpening;
  if (hasMicrophone) {
    wakeAudio();
    const routed = !audioTrack || audio.context.state === 'running';
    stream.addTrack(routed ? audio.output.stream.getAudioTracks()[0] : audioTrack);
  } else {
    toast('Micro bloqué : vidéo sans son', 3500);
  }
  loudest = 0;

  const chunks = [];
  try {
    recorder = new MediaRecorder(stream, {
      mimeType: recordingType(),
      videoBitsPerSecond: 10_000_000,
      audioBitsPerSecond: 128_000,
    });
    recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
    recorder.onerror = () => stopRecording();
    recorder.onstop = () => {
      canvasTrack.stop();
      setRecordingLook(false);
      wakeLock?.release().catch(() => {});
      wakeLock = null;
      resetShutter();
      const type = (recorder.mimeType || 'video/mp4').split(';')[0];
      showReview(chunks.length ? new Blob(chunks, { type }) : null, 'video');
      if (hasMicrophone && loudest < 0.0005) toast('Le micro n’a capté aucun son', 3500);
    };
    recorder.start(1000);
  } catch {
    canvasTrack.stop();
    toast('Impossible de filmer');
    return false;
  }

  state = 'recording';
  recordingSince = performance.now();
  recordedAt = new Date();
  setRecordingLook(true);
  // Empêche la mise en veille pendant une longue vidéo verrouillée.
  navigator.wakeLock?.request('screen').then((lock) => {
    if (state === 'recording') wakeLock = lock; else lock.release();
  }).catch(() => {});
  return true;
}

function stopRecording() {
  if (state !== 'recording') return;
  state = 'finishing';
  setRecordingLook(false);
  // Arrêté trop tôt, l'enregistreur n'a encore rien écrit : on lui laisse une demi-seconde.
  // Sauf si on quitte l'app : là, tout doit s'arrêter immédiatement.
  const wait = document.hidden ? 0 : Math.max(0, MIN_RECORDING - (performance.now() - recordingSince));
  const stop = () => { if (recorder.state !== 'inactive') recorder.stop(); };
  if (wait) setTimeout(stop, wait); else stop();
}

/** Coupe la vidéo sans l'arrêter : la suite se colle dans le même fichier. */
function togglePause() {
  if (state !== 'recording') return;
  const pausing = recorder.state === 'recording';
  if (pausing) recorder.pause(); else recorder.resume();
  stage.classList.toggle('paused', pausing);
  $('pause').setAttribute('aria-label', pausing ? 'Reprendre la vidéo' : 'Mettre la vidéo en pause');
}

function setRecordingLook(on) {
  stage.classList.toggle('recording', on);
  if (!on) stage.classList.remove('locked', 'paused');
  updateLight();
  shutter.setAttribute('aria-label', on ? 'Arrêter la vidéo' : 'Prendre une photo, ou maintenir pour filmer');
}

// --- Aperçu ---------------------------------------------------------------

let capture = null; // { file, url, takenAt }

function showReview(blob, kind) {
  if (!blob) {
    state = 'idle';
    toast('Capture ratée, réessaie');
    reopenIfNeeded();
    return;
  }
  const extension = kind === 'photo' ? 'jpg' : blob.type.includes('webm') ? 'webm' : 'mp4';
  const file = new File([blob], `snoop-${Date.now()}.${extension}`, { type: blob.type });
  capture = { file, url: URL.createObjectURL(file), takenAt: kind === 'video' ? recordedAt : new Date() };
  state = 'reviewing';
  // Micro coupé pendant l'aperçu : sinon l'iPhone lit le son tout bas, comme en appel.
  releaseMicrophone();

  $('voice').hidden = $('narrate').hidden = kind !== 'video';
  photo.hidden = kind !== 'photo';
  clip.hidden = kind !== 'video';
  if (kind === 'photo') {
    photo.src = capture.url;
  } else if (!document.hidden) {
    playClip();
  }
  review.hidden = false;
}

async function playClip(from = 0) {
  const current = capture, { url } = await currentClip();
  if (capture !== current || document.hidden) return;
  $('unmute').hidden = true;
  clip.muted = false;
  clip.src = url;
  if (from) clip.addEventListener('loadedmetadata', () => { clip.currentTime = from; }, { once: true });
  clip.play().catch((error) => {
    if (error.name === 'AbortError') return;
    // L'iPhone veut un toucher pour mettre le son : on lit en muet et on le propose.
    clip.muted = true;
    $('unmute').hidden = false;
    clip.play().catch(() => {});
  });
}

/** Vide le lecteur : tant qu'une vidéo est chargée, l'iPhone l'affiche sur l'écran verrouillé. */
function unloadClip() {
  clip.pause();
  clip.removeAttribute('src');
  clip.load();
  if (navigator.mediaSession) {
    navigator.mediaSession.metadata = null;
    navigator.mediaSession.playbackState = 'none';
  }
}

function unmute() {
  clip.muted = false;
  clip.currentTime = 0;
  clip.play().catch(() => {});
  $('unmute').hidden = true;
}

function closeReview() {
  resetEditor();
  review.hidden = true;
  $('unmute').hidden = true;
  setZoom(1);
  unloadClip();
  photo.removeAttribute('src');
  if (capture) URL.revokeObjectURL(capture.url);
  capture = null;
  state = 'idle';
  reopenIfNeeded();
  if (videoTrack?.readyState === 'live' && audio) {
    openMicrophone();
    wakeAudio();
  }
}

let saving = false;

async function save() {
  if (!capture || saving) return;
  saving = true;
  let label = 'Enregistrer';
  $('save').textContent = 'Chargement…';
  const current = capture;
  try {
    const file = await fileToSave((done) => {
      $('save').textContent = `Montage… ${Math.round(done * 100)} %`;
    });
    if (capture !== current) return;
    $('save').textContent = 'Chargement…';
    if (navigator.canShare?.({ files: [file] })) {
      // Le web n'a pas accès à la galerie : on passe par « Enregistrer » du menu iPhone.
      await navigator.share({ files: [file] });
    } else {
      const link = document.createElement('a');
      link.href = URL.createObjectURL(file);
      link.download = file.name;
      link.click();
      await new Promise((resolve) => setTimeout(resolve, 500));
      URL.revokeObjectURL(link.href);
    }
    closeReview();
    toast('C’est bon ✓');
  } catch (error) {
    // Menu fermé sans rien choisir : on garde l'aperçu, rien n'est perdu.
    if (capture !== current) return;
    if (error.name === 'NotAllowedError') {
      // Le montage a duré : l'iPhone redemande un toucher. Le fichier est prêt, c'est immédiat.
      label = 'Prêt ! Touche pour enregistrer';
    } else if (error.name !== 'AbortError') {
      toast('Pas enregistré, réessaie');
    }
  } finally {
    saving = false;
    $('save').textContent = label;
  }
}

let toastTimer;
function toast(text, duration = 2000) {
  $('toast').textContent = text;
  $('toast').classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.remove('visible'), duration);
}

// --- Bouton ---------------------------------------------------------------

/** idle | pressed | sliding (change de filtre) | recording | locked (doigt encore posé) | free (doigt levé) */
let press = 'idle';
let pressPointer = null;
let pressX = 0;
let pressY = 0;
let pressZoom = 1;
let pressedAt = 0;
let holdTimer;

function resetShutter() {
  clearTimeout(holdTimer);
  press = 'idle';
  pressPointer = null;
}

/** Premier doigt posé alors qu'on en croit un autre sur le bouton : le téléphone l'a perdu, on l'oublie. */
function forgetLostFinger(event) {
  if (!event.isPrimary || pressPointer === null) return;
  if (press === 'recording' || press === 'locked') {
    pressPointer = null;
    press = 'free';
    stage.classList.add('locked');
  } else {
    resetShutter();
    layoutTray();
  }
}

shutter.addEventListener('pointerdown', (event) => {
  forgetLostFinger(event);
  if (pressPointer !== null) return;
  pressPointer = event.pointerId;
  shutter.setPointerCapture(event.pointerId);
  if (press !== 'idle') return;
  press = 'pressed';
  pressX = event.clientX;
  pressY = event.clientY;
  pressZoom = zoom;
  pressedAt = event.timeStamp;
  holdTimer = setTimeout(holdShutter, HOLD_DELAY);
});

function holdShutter() {
  clearTimeout(holdTimer);
  // Caméra en train de s'ouvrir : tant que le doigt reste posé, on filme dès qu'elle est là.
  if (!videoTrack && (opening || state === 'starting')) holdTimer = setTimeout(holdShutter, 100);
  else if (startRecording()) press = 'recording';
  else resetShutter();
}

function moveShutter(event) {
  if (event.pointerId !== pressPointer) return;
  const right = event.clientX - pressX, up = pressY - event.clientY;
  if (press === 'locked' && right < UNLOCK_DISTANCE) {
    // Retour du cadenas vers le bouton : c'est de nouveau le doigt qui filme.
    press = 'recording';
    stage.classList.remove('locked');
  }
  // Glisser depuis le rond du milieu change de filtre au lieu de prendre une photo.
  if (press === 'pressed' && event.timeStamp - pressedAt >= HOLD_DELAY) holdShutter();
  if (press === 'pressed' && canSlideFilter() && Math.abs(right) > 24 && Math.abs(right) > Math.abs(up)) {
    clearTimeout(holdTimer);
    press = 'sliding';
  }
  if (press === 'sliding') layoutTray(right);
  if (press !== 'recording') return;
  if (right >= LOCK_DISTANCE && right > Math.abs(up) * 0.6) {
    press = 'locked';
    stage.classList.add('locked');
  } else if (Math.abs(up) > Math.abs(right)) {
    zoomByDrag(pressZoom, up);
  }
}
shutter.addEventListener('pointermove', moveShutter);

// Doigt déjà levé : on attrape le cadenas et on le ramène sur le bouton pour déverrouiller.
const lock = $('lock');
lock.addEventListener('pointerdown', (event) => {
  if (press !== 'free' || pressPointer !== null) return;
  pressPointer = event.pointerId;
  lock.setPointerCapture(event.pointerId);
  const box = shutter.getBoundingClientRect();
  press = 'locked';
  pressX = box.left + box.width / 2;
  pressY = event.clientY;
  pressZoom = zoom;
});
lock.addEventListener('pointermove', moveShutter);
lock.addEventListener('pointerup', releaseShutter);
lock.addEventListener('pointercancel', releaseShutter);

// pointerdown et pas click : l'iPhone n'envoie pas de click si un autre doigt filme déjà.
$('pause').addEventListener('pointerdown', togglePause);
$('pause').addEventListener('click', (event) => { if (event.detail === 0) togglePause(); });

function releaseShutter(event) {
  if (event.pointerId !== pressPointer) return;
  pressPointer = null;
  const previous = press;
  if (previous === 'locked') {
    press = 'free';
    return;
  }
  if (previous === 'recording' && recorder.state === 'paused') {
    // Doigt levé pendant une pause : la vidéo reste ouverte, verrouillée, en attendant la suite.
    press = 'free';
    stage.classList.add('locked');
    return;
  }
  resetShutter();
  if (previous === 'sliding') {
    const slid = event.clientX - pressX;
    if (event.type === 'pointerup' && Math.abs(slid) > 30) slideFilter(slid); else layoutTray();
  }
  if (previous === 'pressed' && event.type === 'pointerup') takePhoto();
  if (previous === 'recording' || previous === 'free') stopRecording();
}
shutter.addEventListener('pointerup', releaseShutter);
shutter.addEventListener('pointercancel', releaseShutter);

// --- Écran : toucher = focus, double-tap = caméra, glisser = zoom ----------

let drag = null; // { id, y, zoom, moved }
let lastTap = { time: -Infinity, x: 0, y: 0 };

view.addEventListener('pointerdown', (event) => {
  if (event.isPrimary) drag = null; // un doigt perdu par le téléphone ne bloque rien
  drag ??= { id: event.pointerId, x: event.clientX, y: event.clientY, zoom, moved: false };
});

view.addEventListener('pointermove', (event) => {
  if (event.pointerId !== drag?.id) return;
  const up = drag.y - event.clientY;
  if (Math.hypot(event.clientX - drag.x, up) > DRAG_THRESHOLD) drag.moved = true;
  if (drag.moved && airMove(event, drag)) return;
  drag.sideways ??= drag.moved ? Math.abs(event.clientX - drag.x) > Math.abs(up) : undefined;
  if (drag.moved && !drag.sideways && (state === 'idle' || state === 'recording')) zoomByDrag(drag.zoom, up);
});

view.addEventListener('pointercancel', (event) => {
  if (event.pointerId !== drag?.id) return;
  drag = null;
  airLift();
});

view.addEventListener('pointerup', (event) => {
  if (event.pointerId !== drag?.id) return;
  const { moved, sideways, x } = drag;
  drag = null;
  if (moved) {
    if (airLift()) return;
    // Ronds visibles : un swipe sur l'écran change aussi de filtre.
    const slid = event.clientX - x;
    if (sideways && Math.abs(slid) > 50 && state === 'idle' && canSlideFilter()) {
      slideFilter(Math.sign(slid));
    }
    return;
  }

  const near = Math.hypot(event.clientX - lastTap.x, event.clientY - lastTap.y) < 60;
  if (near && event.timeStamp - lastTap.time < DOUBLE_TAP_DELAY) {
    lastTap.time = -Infinity;
    clearTimeout(focusTimer);
    switchCamera();
  } else {
    lastTap = { time: event.timeStamp, x: event.clientX, y: event.clientY };
    // Attend de savoir si c'est un double-tap.
    focusTimer = setTimeout(() => {
      focusAt(event);
      if (state === 'idle') toggleTray();
    }, DOUBLE_TAP_DELAY);
  }
});

let focusTimer;

// Bloque le zoom, la loupe et le menu de Safari sur la caméra et le bouton.
for (const element of [view, shutter, lock, $('pause'), $('flash')]) {
  element.addEventListener('touchstart', (event) => event.preventDefault(), { passive: false });
}
document.addEventListener('contextmenu', (event) => event.preventDefault());
document.addEventListener('gesturestart', (event) => event.preventDefault());

// --- Démarrage ------------------------------------------------------------

$('retry').addEventListener('click', retry);
source.addEventListener('playing', () => { $('message').hidden = true; });
$('discard').addEventListener('click', () => { if (!saving || conversion) closeReview(); });
$('flash').addEventListener('pointerdown', toggleFlash);
$('flash').addEventListener('click', (event) => { if (event.detail === 0) toggleFlash(); });
$('save').addEventListener('click', save);
$('unmute').addEventListener('click', unmute);
document.addEventListener('pointerdown', wakeAudio, true);
document.addEventListener('pointerup', wakeAudio, true);

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    if (press === 'pressed') resetShutter();
    stopRecording();
    if (recorder && recorder.state !== 'inactive') recorder.stop();
    releaseDevices();
    unloadClip();
  } else {
    if (audioTrack) wakeAudio();
    reopenIfNeeded();
    if (state === 'reviewing' && !clip.hidden) playClip();
  }
});

// Permet d'ouvrir l'app sans réseau.
navigator.serviceWorker?.register('sw.js').catch(() => {});

function drawLoop() {
  draw();
  requestAnimationFrame(drawLoop);
}

watchFrames();
drawLoop();
followTime();
// Le navigateur peut suspendre requestAnimationFrame pendant un changement de caméra :
// ce minuteur prend le relais pour que la vidéo n'ait jamais de trou.
setInterval(() => { if (performance.now() - lastDrawAt > 45) draw(); }, 16);
start();
