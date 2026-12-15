// Keep the original mobile camera framing. Only the inference canvas is downscaled.
export async function openCamera(mediaDevices, mobile) {
  const video = {
    frameRate: {ideal: mobile ? 24 : 30, max: 30},
    facingMode: mobile ? {exact: 'user'} : {ideal: 'user'},
  };
  if (mobile) {
    if (mediaDevices.getSupportedConstraints?.().resizeMode) video.resizeMode = {ideal: 'none'};
  } else {
    video.width = {ideal: 640};
    video.height = {ideal: 480};
  }
  try {
    return await mediaDevices.getUserMedia({audio: false, video});
  } catch (error) {
    if (!mobile || !['OverconstrainedError', 'NotFoundError'].includes(error.name)) throw error;
    return mediaDevices.getUserMedia({audio: false, video: {...video, facingMode: {ideal: 'user'}}});
  }
}

export function fitPreview(width, height, sourceWidth, sourceHeight) {
  if (![width, height, sourceWidth, sourceHeight].every(n => Number.isFinite(n) && n > 0)) return null;
  const scale = Math.min(width / sourceWidth, height / sourceHeight);
  return {width: sourceWidth * scale, height: sourceHeight * scale};
}
