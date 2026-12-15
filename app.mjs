import {stickers, PoseTracker, handPose, hasTongueColor} from './poses.mjs';

const byId = id => document.getElementById(id);
const camera = byId('preview');
const avatar = byId('avatar');
const stage = byId('stage');
const start = byId('start');
const stop = byId('stop');
const auto = byId('auto');
const badge = byId('track-status');
const count = byId('camera-count');
const info = byId('camera-status');
const idle = byId('camera-idle');
const poses = new Map(stickers.map(([key, file, label]) => [key, {url: `assets/${file}.png`, label}]));
const thumbnailButtons = new Map();
const tracker = new PoseTracker();
const CDN = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21';
const MODELS = 'https://storage.googleapis.com/mediapipe-models';
let pose = 'smile', isAuto = true, stream = null, modelPromise = null;
let requestId = 0, animationId = 0;
let mouthContext;

function announce(message) { byId('announcement').textContent = message; }

function select(key, force = false) {
  if (key === pose && !force) return;
  const {url, label} = poses.get(key);
  pose = key;
  avatar.src = url;
  avatar.alt = label;
  byId('pose').textContent = label;
  byId('save').href = url;
  stage.dataset.mode = ['rainbow','unicorn'].includes(key) ? 'art' : 'paper';
  for (const [id, btn] of thumbnailButtons) btn.setAttribute('aria-pressed', String(id === key));
}

function useAuto(on) {
  isAuto = on;
  auto.textContent = on ? 'Auto' : 'Manual';
  auto.setAttribute('aria-pressed', String(on));
  if (on) select(tracker.pose);
  if (!on) {
    avatar.style.removeProperty('--x');
    avatar.style.removeProperty('--y');
  }
}

for (const [key, {url, label}] of poses) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'sticker';
  button.setAttribute('aria-pressed', String(key === pose));
  const image = new Image();
  image.alt = '';
  image.src = url;
  image.decoding = 'async';
  const title = document.createElement('span');
  title.textContent = label;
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
    const index = stickers.findIndex(([key]) => key === pose);
    const step = ['[', ','].includes(event.key) ? -1 : 1;
    useAuto(false);
    select(stickers[(index + step + stickers.length) % stickers.length][0]);
  }
});

async function initModels() {
  const {FilesetResolver, FaceLandmarker, HandLandmarker} = await import(CDN + '/vision_bundle.mjs');
  const wasm = await FilesetResolver.forVisionTasks(CDN + '/wasm');
  const modelPath = key => `${MODELS}/${key}/${key}/float16/1/${key}.task`;
  const create = async delegate => {
    const face = await FaceLandmarker.createFromOptions(wasm, {
      baseOptions: {modelAssetPath: modelPath('face_landmarker'), delegate}, runningMode: 'VIDEO', numFaces: 1,
    });
    try {
      const hands = await HandLandmarker.createFromOptions(wasm, {
        baseOptions: {modelAssetPath: modelPath('hand_landmarker'), delegate}, runningMode: 'VIDEO', numHands: 2,
      });
      return {face, hands};
    } catch (error) {
      face.close();
      throw error;
    }
  };
  try {
    return await create('GPU');
  } catch {
    return await create('CPU');
  }
}

function stopCamera(message = 'Your camera stays on this device.', state = 'Off') {
  requestId++;
  window.cancelAnimationFrame(animationId);
  stream?.getTracks().forEach(track => track.stop());
  stream = null;
  camera.pause();
  camera.srcObject = null;
  camera.hidden = true;
  idle.hidden = false;
  start.disabled = false;
  start.textContent = 'Start camera';
  stop.hidden = true;
  badge.textContent = state;
  count.textContent = 'Camera off';
  info.textContent = message;
  avatar.style.removeProperty('--x');
  avatar.style.removeProperty('--y');
  tracker.reset();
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

function trackFrames(models, version) {
  let lastVideoTime = -1, lastRun = -Infinity, lastCount = '';
  function tick(now) {
    if (version !== requestId || !stream) return;
    if (now - lastRun >= 60 && camera.readyState >= 2 && camera.currentTime !== lastVideoTime) {
      lastVideoTime = camera.currentTime;
      lastRun = now;
      try {
        const width = camera.videoWidth;
        const height = camera.videoHeight;
        const points = result => result.map(p => ({x: (1-p.x)*width, y: p.y*height}));
        const f = models.face.detectForVideo(camera, now).faceLandmarks[0];
        const hands = models.hands.detectForVideo(camera, now).landmarks.map(p => handPose(points(p)));
        const key = tracker.update(f ? points(f) : null, hands, now, f ? tongueVisible(f) : false);
        const status = `Face ${f ? 1 : 0} · Hands ${hands.length}`;
        if (lastCount !== status) count.textContent = lastCount = status;
        if (isAuto) {
          select(key);
          avatar.style.setProperty('--x', f ? `${(0.5-f[1].x)*67}px` : '0px');
          avatar.style.setProperty('--y', f ? `${(f[1].y-0.48)*42}px` : '0px');
        }
      } catch (error) {
        console.error('Gesture tracking failed:', error);
        modelPromise = null;
        models.face.close();
        models.hands.close();
        stopCamera('Tracking stopped. Try restarting the camera, or pick a sticker below.', 'Unavailable');
        return;
      }
    }
    animationId = window.requestAnimationFrame(tick);
  }
  animationId = window.requestAnimationFrame(tick);
}

start.addEventListener('click', async () => {
  if (!navigator.mediaDevices?.getUserMedia) {
    info.textContent = 'Open the HTTPS link directly in Safari or Chrome for camera access. The stickers work without a camera.';
    return;
  }
  const version = ++requestId;
  start.disabled = true;
  start.textContent = 'Waiting for camera…';
  badge.textContent = 'Starting';
  stop.hidden = false;
  let granted = false;
  try {
    const available = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {width: {ideal: 640}, height: {ideal: 480}, facingMode: {ideal: 'user'}},
    });
    if (version !== requestId) {
      available.getTracks().forEach(track => track.stop());
      return;
    }
    stream = available;
    granted = true;
    stream.getVideoTracks()[0].addEventListener('ended', () => {
      if (version === requestId) stopCamera('The device stopped sharing the camera.');
    });
    start.textContent = 'Loading tracking…';
    info.textContent = 'The first load can take a moment.';
    camera.srcObject = stream;
    await camera.play();
    modelPromise ??= initModels().catch(error => { modelPromise = null; throw error; });
    const models = await modelPromise;
    if (version !== requestId) return;
    idle.hidden = true;
    camera.hidden = false;
    badge.textContent = 'Live';
    count.textContent = 'Looking for a face…';
    trackFrames(models, version);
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
window.addEventListener('pagehide', () => stopCamera());
