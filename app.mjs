import {stickers, PoseTracker, handPose, hasTongueColor} from './poses.mjs?v=1.7';
import {animations} from './animations.mjs';
import {TrackingBudget} from './tracking-budget.mjs';
import {fitPreview, openCamera} from './camera-preview.mjs';

const byId = id => document.getElementById(id);
const camera = byId('preview');
const cameraStage = byId('camera-stage');
const avatar = byId('avatar');
const stage = byId('stage');
const start = byId('start');
const stop = byId('stop');
const auto = byId('auto');
const badge = byId('track-status');
const count = byId('camera-count');
const info = byId('camera-status');
const idle = byId('camera-idle');
const quality = byId('quality');
const mobile = matchMedia('(any-pointer: coarse) and (max-width: 960px)').matches;
const poses = new Map([
  ...stickers.map(([key, file, label]) => [key, {url: `assets/${file}.png`, label}]),
  ...animations.map(({key, ...entry}) => [key, entry]),
]);
const poseOrder = [...poses.keys()];
const thumbnailButtons = new Map();
const tracker = new PoseTracker();
const CDN = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21';
const MODELS = 'https://storage.googleapis.com/mediapipe-models';
let pose = 'smile', isAuto = true, stream = null, modelPromise = null;
let requestId = 0, frameCallback = null, models = null, frameContext = null;
let useNativeFrames = false;
const lastNativeFrame = {face: -Infinity, hands: -Infinity};
let mirrored = true;
const budget = new TrackingBudget(mobile);
let lastVideoTime = -1, lastInferenceAt = -Infinity;
let rawFace = null, trackedFace = null, hands = [], tongue = false;
let mouthContext;

function announce(message) { byId('announcement').textContent = message; }

function layoutPreview() {
  const fit = fitPreview(cameraStage.clientWidth, cameraStage.clientHeight, camera.videoWidth, camera.videoHeight);
  if (!fit) return;
  camera.style.setProperty('--preview-width', `${fit.width}px`);
  camera.style.setProperty('--preview-height', `${fit.height}px`);
}

function select(key, force = false) {
  if (key === pose && !force) return;
  const {url, label, source} = poses.get(key);
  pose = key;
  avatar.src = url;
  avatar.alt = label;
  byId('pose').textContent = label;
  const save = byId('save');
  save.href = source ?? url;
  save.textContent = source ? 'View on Tenor' : 'Save PNG';
  if (source) {
    save.removeAttribute('download');
    save.target = '_blank';
    save.rel = 'noopener noreferrer';
  } else {
    save.setAttribute('download', '');
    save.removeAttribute('target');
    save.removeAttribute('rel');
  }
  stage.dataset.mode = ['rainbow','unicorn'].includes(key) ? 'art' : 'paper';
  for (const [id, btn] of thumbnailButtons) btn.setAttribute('aria-pressed', String(id === key));
}

function useAuto(on) {
  isAuto = on;
  auto.textContent = on ? 'Auto' : 'Resume auto';
  auto.setAttribute('aria-pressed', String(on));
  if (on) select(tracker.pose);
  if (!on) {
    avatar.style.removeProperty('--x');
    avatar.style.removeProperty('--y');
  }
  syncTracking();
}

for (const [key, {url, label, source}] of poses) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'sticker';
  button.setAttribute('aria-pressed', String(key === pose));
  const image = new Image();
  image.alt = '';
  image.loading = 'lazy';
  image.src = url;
  image.decoding = 'async';
  const title = document.createElement('span');
  title.textContent = source ? `${label} · GIF` : label;
  button.append(image, title);
  button.addEventListener('click', () => { useAuto(false); select(key); });
  thumbnailButtons.set(key, button);
  byId('stickers').append(button);
}
select(pose, true);
auto.addEventListener('click', () => useAuto(!isAuto));
byId('guide-button').addEventListener('click', event => {
  const help = byId('guide');
  help.hidden = !help.hidden;
  event.currentTarget.setAttribute('aria-expanded', String(!help.hidden));
});
byId('share').addEventListener('click', async () => {
  const button = byId('share');
  try {
    await navigator.clipboard.writeText(window.location.href);
    button.textContent = 'Link copied';
    announce('Link copied to clipboard.');
    window.clearTimeout(button.resetLabel);
    button.resetLabel = window.setTimeout(() => { button.textContent = 'Copy link'; }, 1800);
  } catch {
    const shareUrl = new URL(window.location.href).href;
    window.prompt('Copy this link to share Gesture Meme.', shareUrl);
  }
});

window.addEventListener('keydown', event => {
  if (event.ctrlKey || event.metaKey || event.altKey || event.repeat) return;
  if (event.key.toLowerCase() === 'a') useAuto(true);
  if (['[', ']', ',', '.'].includes(event.key)) {
    const index = poseOrder.indexOf(pose);
    const step = ['[', ','].includes(event.key) ? -1 : 1;
    useAuto(false);
    select(poseOrder[(index + step + poseOrder.length) % poseOrder.length]);
  }
});

async function initModels(preferred = 'GPU') {
  const {FilesetResolver, FaceLandmarker, HandLandmarker} = await import(CDN + '/vision_bundle.mjs');
  const wasm = await FilesetResolver.forVisionTasks(CDN + '/wasm');
  const modelPath = key => `${MODELS}/${key}/${key}/float16/1/${key}.task`;
  const create = async delegate => {
    const face = await FaceLandmarker.createFromOptions(wasm, {
      baseOptions: {modelAssetPath: modelPath('face_landmarker'), delegate}, runningMode: 'VIDEO', numFaces: 1,
      minFaceDetectionConfidence: .45, minFacePresenceConfidence: .45, minTrackingConfidence: .45,
    });
    try {
      const hands = await HandLandmarker.createFromOptions(wasm, {
        baseOptions: {modelAssetPath: modelPath('hand_landmarker'), delegate}, runningMode: 'VIDEO', numHands: 2,
        minHandDetectionConfidence: .45, minHandPresenceConfidence: .45, minTrackingConfidence: .45,
      });
      return {face, hands, delegate};
    } catch (error) {
      face.close();
      throw error;
    }
  };
  if (preferred === 'CPU') return create('CPU');
  try { return await create(preferred); }
  catch { return create('CPU'); }
}

function stopCamera(message = 'Your camera stays on this device.', state = 'Off') {
  requestId++;
  cancelFrame();
  models = null;
  resetTracking();
  stream?.getTracks().forEach(track => track.stop());
  stream = null;
  camera.pause();
  camera.srcObject = null;
  camera.hidden = true;
  camera.style.removeProperty('--preview-width');
  camera.style.removeProperty('--preview-height');
  idle.hidden = false;
  start.disabled = false;
  start.textContent = 'Start camera';
  stop.hidden = true;
  badge.textContent = state;
  count.textContent = 'Camera off';
  info.textContent = message;
  avatar.style.removeProperty('--x');
  avatar.style.removeProperty('--y');
  if (isAuto) select(tracker.pose);
}

function tongueVisible(points) {
  const px = i => ({x: points[i].x * camera.videoWidth, y: points[i].y * camera.videoHeight});
  const a = px(61), b = px(291), upper = px(13), lower = px(14);
  const width = Math.max(1, Math.hypot(a.x-b.x, a.y-b.y));
  const gap = lower.y-upper.y;
  if (gap < width*.24 || gap < 4 || lower.x < 0 || lower.y > camera.videoHeight) return false;
  if (!mouthContext) {
    const sample = document.createElement('canvas');
    sample.width = 24;
    sample.height = 16;
    mouthContext = sample.getContext('2d', {willReadFrequently: true});
  }
  if (!mouthContext) return false;
  mouthContext.drawImage(camera, (upper.x+lower.x)/2-width*.37, upper.y+gap*.36,
    width*.74, gap*.55, 0, 0, 24, 16);
  return hasTongueColor(mouthContext.getImageData(0,0,24,16).data, 24, 16);
}

function resetTracking() {
  lastVideoTime = -1;
  lastInferenceAt = -Infinity;
  lastNativeFrame.face = lastNativeFrame.hands = -Infinity;
  rawFace = trackedFace = null;
  hands = [];
  tongue = false;
  budget.resetFrameTimes();
  tracker.reset();
}

function cancelFrame() {
  if (frameCallback === null) return;
  window.cancelAnimationFrame(frameCallback);
  frameCallback = null;
}

function scheduleFrame() {
  if (frameCallback !== null || !models || !stream || !isAuto || document.hidden) return;
  const version = requestId;
  frameCallback = window.requestAnimationFrame(now => {
    if (version !== requestId) return;
    frameCallback = null;
    if (!models || !stream || !isAuto || document.hidden) return;
    const videoTime = camera.currentTime;
    const kind = budget.next(now);
    // Some live streams keep the reported media time unchanged while playing.
    const shouldSample = videoTime !== lastVideoTime || now - lastInferenceAt >= 200;
    if (kind && camera.readyState >= 2 && camera.videoWidth && camera.videoHeight && shouldSample) {
      lastVideoTime = videoTime;
      lastInferenceAt = now;
      try { inferFrame(kind, now); }
      catch (error) { recoverTracking(error, version); return; }
    }
    scheduleFrame();
  });
}

function syncTracking() {
  cancelFrame();
  resetTracking();
  if (!stream || !models) return;
  if (!isAuto) {
    count.textContent = 'Tracking paused';
    return;
  }
  if (!document.hidden) {
    if (camera.paused) camera.play().catch(() => {});
    count.textContent = 'Looking for a face…';
    scheduleFrame();
  }
}

function trackingInput(kind, now, width, height) {
  const missing = kind === 'face' ? !trackedFace : !hands.length;
  const probe = missing && now - lastNativeFrame[kind] > 480;
  const downscale = !useNativeFrames && (quality.value === 'low' || budget.tier >= 2);
  if (!downscale || probe || Math.max(width, height) <= budget.edge) {
    lastNativeFrame[kind] = now;
    return camera;
  }
  frameContext ??= document.createElement('canvas').getContext('2d', {alpha: false});
  if (!frameContext) {
    useNativeFrames = true;
    return camera;
  }
  const sample = frameContext.canvas;
  const scale = Math.min(1, budget.edge / Math.max(width, height));
  const sw = Math.max(1, Math.round(width * scale));
  const sh = Math.max(1, Math.round(height * scale));
  if (sample.width !== sw || sample.height !== sh) {
    sample.width = sw;
    sample.height = sh;
  }
  frameContext.drawImage(camera, 0, 0, sw, sh);
  return sample;
}

function inferFrame(kind, now) {
  const started = performance.now();
  const width = camera.videoWidth, height = camera.videoHeight;
  const points = result => result.map(p => ({x: (mirrored ? 1-p.x : p.x)*width, y: p.y*height}));
  let input;
  let freshHands = false;
  try {
    input = trackingInput(kind, now, width, height);
    if (kind === 'face') {
      rawFace = models.face.detectForVideo(input, now).faceLandmarks[0] ?? null;
      trackedFace = rawFace ? points(rawFace) : null;
    } else {
      hands = models.hands.detectForVideo(input, now).landmarks.map(p => handPose(points(p)));
      freshHands = true;
    }
  } catch (error) {
    if (input === camera) throw error;
    console.warn('Switching tracking to the camera stream:', error);
    useNativeFrames = true;
  }
  if (kind === 'face') {
    try { tongue = rawFace ? tongueVisible(rawFace) : false; }
    catch { tongue = false; } // A failed color sample should never stop the face and hand models.
  }
  budget.record(kind, now, performance.now() - started);
  select(tracker.update(trackedFace, hands, now, tongue, freshHands));
  const status = `Face ${trackedFace ? 1 : 0} · Hands ${hands.length}`;
  if (count.textContent !== status) count.textContent = status;
  if (kind === 'face') {
    const displayX = rawFace ? (mirrored ? 1-rawFace[1].x : rawFace[1].x) : .5;
    avatar.style.setProperty('--x', `${(displayX-.5)*(mobile ? 38 : 67)}px`);
    avatar.style.setProperty('--y', rawFace ? `${(rawFace[1].y-0.48)*(mobile ? 29 : 42)}px` : '0px');
  }
}

async function recoverTracking(error, version) {
  console.error('Gesture tracking failed:', error);
  const previous = models;
  models = null;
  modelPromise = null;
  for (const model of [previous.face, previous.hands]) {
    try { model.close(); } catch {}
  }
  if (previous.delegate === 'GPU') {
    badge.textContent = 'Switching tracking…';
    modelPromise = initModels('CPU').catch(error => { modelPromise = null; throw error; });
    try {
      const recovered = await modelPromise;
      if (version !== requestId) return;
      models = recovered;
      badge.textContent = 'Live';
      syncTracking();
      return;
    } catch (recoveryError) {
      console.error('CPU tracking could not start:', recoveryError);
    }
  }
  if (version === requestId) {
    stopCamera('Tracking stopped. Try restarting the camera, or pick a sticker below.', 'Unavailable');
  }
}

start.addEventListener('click', async () => {
  if (!navigator.mediaDevices?.getUserMedia) {
    info.textContent = 'Open the HTTPS link directly in Safari or Chrome for camera access. The stickers work without a camera.';
    return;
  }
  const version = ++requestId;
  useAuto(true);
  useNativeFrames = false;
  start.disabled = true;
  start.textContent = 'Waiting for camera…';
  badge.textContent = 'Starting';
  stop.hidden = false;
  let granted = false;
  try {
    const available = await openCamera(navigator.mediaDevices, mobile);
    if (version !== requestId) {
      available.getTracks().forEach(track => track.stop());
      return;
    }
    stream = available;
    granted = true;
    const videoTrack = stream.getVideoTracks()[0];
    const rear = videoTrack.getSettings?.()?.facingMode === 'environment';
    mirrored = !rear;
    camera.classList.toggle('rear-camera', rear);
    camera.setAttribute('aria-label', rear ? 'Rear camera preview' : 'Mirrored camera preview');
    videoTrack.addEventListener('ended', () => {
      if (version === requestId) stopCamera('The device stopped sharing the camera.');
    });
    start.textContent = 'Loading tracking…';
    info.textContent = 'The first load can take a moment.';
    camera.srcObject = stream;
    camera.hidden = false;
    await camera.play();
    if (version !== requestId) return;
    layoutPreview();
    modelPromise ??= initModels().catch(error => { modelPromise = null; throw error; });
    const loaded = await modelPromise;
    if (version !== requestId) return;
    models = loaded;
    idle.hidden = true;
    badge.textContent = 'Live';
    budget.configure(mobile, quality.value === 'low');
    syncTracking();
  } catch (error) {
    if (version !== requestId) return;
    console.error('Could not start tracking:', error);
    let message = 'Could not start the camera. Check if another app is using it.';
    if (error.name === 'NotAllowedError' && !granted) message = 'Camera access was blocked. Allow it in your browser settings, then try again.';
    else if (error.name === 'NotFoundError') message = 'No camera found. You can still play with the stickers.';
    else if (granted) message = 'The tracking models did not load. Try again or use the stickers below.';
    stopCamera(message, 'Unavailable');
  }
});
stop.addEventListener('click', () => stopCamera());
camera.addEventListener('loadedmetadata', layoutPreview);
camera.addEventListener('resize', layoutPreview);
if (typeof ResizeObserver === 'function') new ResizeObserver(layoutPreview).observe(cameraStage);
else window.addEventListener('resize', layoutPreview);
quality.addEventListener('change', () => {
  budget.configure(mobile, quality.value === 'low');
  syncTracking();
});
document.addEventListener('visibilitychange', syncTracking);
window.addEventListener('pagehide', () => stopCamera());
