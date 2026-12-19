'use strict';

const HOLD_DELAY = 250;      // ms avant qu'un appui devienne une vidéo
const LOCK_DISTANCE = 60;    // px à glisser vers le haut pour verrouiller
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

const videoConstraints = (mode) => ({
  facingMode: { ideal: mode },
  width: { ideal: 1920 },
  height: { ideal: 1080 },
  frameRate: { ideal: 30 },
});

/** Ouvre une caméra. Le micro n'est demandé que s'il manque : il continue pendant un changement. */
async function openCamera(mode) {
  if (opening) return;
  opening = true;
  try {
    // L'iPhone n'ouvre qu'une caméra à la fois. La dernière image reste affichée entre-temps.
    videoTrack?.stop();
    videoTrack = null;

    const video = videoConstraints(mode);
    const needsAudio = audioTrack?.readyState !== 'live' && state !== 'recording';
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video,
        audio: needsAudio ? { echoCancellation: false } : false,
      });
    } catch (error) {
      if (!needsAudio) throw error;
      // Micro refusé : on filme quand même, sans le son.
      stream = await navigator.mediaDevices.getUserMedia({ video });
    }

    if (needsAudio) audioTrack = stream.getAudioTracks()[0] ?? null;
    const track = stream.getVideoTracks()[0];
    facing = mode;
    videoTrack = track;
    track.addEventListener('ended', reopenIfNeeded);
    source.srcObject = new MediaStream([track]);
    playSource();
  } finally {
    opening = false;
  }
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
  } catch {
    facing = previous;
    start();
  }
}

function reopenIfNeeded() {
  if (document.hidden || opening || state === 'starting') return;
  if (videoTrack?.readyState !== 'live') start();
  else playSource();
}

/** Copie la caméra dans le canvas, recadrée en 9:16. La vidéo enregistre le canvas, pas la
 *  caméra : c'est ce qui permet de changer de caméra sans couper le fichier. */
function draw() {
  requestAnimationFrame(draw);
  const w = source.videoWidth, h = source.videoHeight;
  if (!videoTrack || !w || !h || source.readyState < 2) return;
  // Photo : l'image se fige dès l'appui, le temps de créer le fichier.
  if (state === 'takingPhoto' || state === 'reviewing') return;

  const scale = Math.max(view.width / w, view.height / h);
  const dw = w * scale, dh = h * scale;
  ctx.save();
  if (facing === 'user' && MIRROR_SELFIE) {
    ctx.translate(view.width, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(source, (view.width - dw) / 2, (view.height - dh) / 2, dw, dh);
  ctx.restore();
}

// --- Photo et vidéo -------------------------------------------------------

async function takePhoto() {
  if (state !== 'idle' || !videoTrack) return;
  state = 'takingPhoto';
  let blob = null;
  try {
    // toDataURL plutôt que toBlob, que le navigateur peut retarder de plusieurs secondes.
    blob = await (await fetch(view.toDataURL('image/jpeg', 0.95))).blob();
  } catch {}
  showReview(blob, 'photo');
}

let recorder = null;
let wakeLock = null;

function recordingType() {
  return ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4', 'video/webm']
    .find((type) => MediaRecorder.isTypeSupported(type)) ?? '';
}

function startRecording() {
  if (state !== 'idle' || !videoTrack) return false;

  const stream = view.captureStream(30);
  const canvasTrack = stream.getVideoTracks()[0];
  if (audioTrack?.readyState === 'live') stream.addTrack(audioTrack);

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
    };
    recorder.start(1000);
  } catch {
    canvasTrack.stop();
    toast('Impossible de filmer');
    return false;
  }

  state = 'recording';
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
  if (recorder.state !== 'inactive') recorder.stop();
}

function setRecordingLook(on) {
  stage.classList.toggle('recording', on);
  if (!on) stage.classList.remove('locked');
  shutter.setAttribute('aria-label', on ? 'Arrêter la vidéo' : 'Prendre une photo, ou maintenir pour filmer');
}

// --- Aperçu ---------------------------------------------------------------

let capture = null; // { file, url }

function showReview(blob, kind) {
  if (!blob) {
    state = 'idle';
    toast('Capture ratée, réessaie');
    return;
  }
  const extension = kind === 'photo' ? 'jpg' : blob.type.includes('webm') ? 'webm' : 'mp4';
  const file = new File([blob], `clac-${Date.now()}.${extension}`, { type: blob.type });
  capture = { file, url: URL.createObjectURL(file) };
  state = 'reviewing';

  photo.hidden = kind !== 'photo';
  clip.hidden = kind !== 'video';
  if (kind === 'photo') {
    photo.src = capture.url;
  } else {
    clip.muted = false;
    clip.src = capture.url;
    clip.play().catch(() => {
      clip.muted = true;
      clip.play().catch(() => {});
    });
  }
  review.hidden = false;
}

function closeReview() {
  review.hidden = true;
  clip.pause();
  clip.removeAttribute('src');
  clip.load();
  photo.removeAttribute('src');
  if (capture) URL.revokeObjectURL(capture.url);
  capture = null;
  state = 'idle';
  reopenIfNeeded();
}

let saving = false;

async function save() {
  if (!capture || saving) return;
  saving = true;
  try {
    if (navigator.canShare?.({ files: [capture.file] })) {
      // Le web n'a pas accès à la galerie : on passe par « Enregistrer » du menu iPhone.
      await navigator.share({ files: [capture.file] });
    } else {
      const link = document.createElement('a');
      link.href = capture.url;
      link.download = capture.file.name;
      link.click();
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    closeReview();
  } catch (error) {
    // Menu fermé sans rien choisir : on garde l'aperçu, rien n'est perdu.
    if (error.name !== 'AbortError') toast('Pas enregistré, réessaie');
  } finally {
    saving = false;
  }
}

let toastTimer;
function toast(text) {
  $('toast').textContent = text;
  $('toast').classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.remove('visible'), 2000);
}

// --- Bouton ---------------------------------------------------------------

/** idle | pressed | recording | locked (doigt encore posé) | free (doigt levé) */
let press = 'idle';
let pressPointer = null;
let pressY = 0;
let holdTimer;

function resetShutter() {
  clearTimeout(holdTimer);
  press = 'idle';
  pressPointer = null;
}

shutter.addEventListener('pointerdown', (event) => {
  if (pressPointer !== null) return;
  pressPointer = event.pointerId;
  shutter.setPointerCapture(event.pointerId);
  if (press !== 'idle') return;
  press = 'pressed';
  pressY = event.clientY;
  holdTimer = setTimeout(() => {
    if (startRecording()) press = 'recording'; else resetShutter();
  }, HOLD_DELAY);
});

shutter.addEventListener('pointermove', (event) => {
  if (event.pointerId !== pressPointer || press !== 'recording') return;
  if (pressY - event.clientY < LOCK_DISTANCE) return;
  press = 'locked';
  stage.classList.add('locked');
});

function releaseShutter(event) {
  if (event.pointerId !== pressPointer) return;
  pressPointer = null;
  const previous = press;
  if (previous === 'locked') {
    press = 'free';
    return;
  }
  resetShutter();
  if (previous === 'pressed' && event.type === 'pointerup') takePhoto();
  if (previous === 'recording' || previous === 'free') stopRecording();
}
shutter.addEventListener('pointerup', releaseShutter);
shutter.addEventListener('pointercancel', releaseShutter);

// --- Double-tap -----------------------------------------------------------

let lastTap = { time: -Infinity, x: 0, y: 0 };
view.addEventListener('pointerup', (event) => {
  const near = Math.hypot(event.clientX - lastTap.x, event.clientY - lastTap.y) < 60;
  if (near && event.timeStamp - lastTap.time < DOUBLE_TAP_DELAY) {
    lastTap.time = -Infinity;
    switchCamera();
  } else {
    lastTap = { time: event.timeStamp, x: event.clientX, y: event.clientY };
  }
});

// Bloque le zoom, la loupe et le menu de Safari sur la caméra et le bouton.
for (const element of [view, shutter]) {
  element.addEventListener('touchstart', (event) => event.preventDefault(), { passive: false });
}
document.addEventListener('contextmenu', (event) => event.preventDefault());
document.addEventListener('gesturestart', (event) => event.preventDefault());

// --- Démarrage ------------------------------------------------------------

$('retry').addEventListener('click', retry);
source.addEventListener('playing', () => { $('message').hidden = true; });
$('discard').addEventListener('click', () => { if (!saving) closeReview(); });
$('save').addEventListener('click', save);

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    if (press === 'pressed') resetShutter();
    stopRecording();
  } else {
    reopenIfNeeded();
    if (state === 'reviewing' && !clip.hidden) clip.play().catch(() => {});
  }
});

// Permet d'ouvrir l'app sans réseau.
navigator.serviceWorker?.register('sw.js').catch(() => {});

requestAnimationFrame(draw);
start();
