export const stickers = [
  ['thumb', '01-basparmak', 'Thumbs-up'],
  ['mask', '02-maskeli', 'Mask'],
  ['stare', '03-donuk-bakis-sticker', 'Deadpan'],
  ['sick', '04-kusma', 'Feeling sick'],
  ['smile', '05-gulumseme', 'Big smile'],
  ['rainbow', '06-gokkusagi', 'Rainbow'],
  ['headphones', '08-kulaklik', 'Headphones'],
  ['skeptical', '09-supheci-bakis', 'Side-eye'],
  ['laugh', '10-kahkaha', 'Laughing'],
  ['sad', '11-uzgun', 'Sad'],
  ['cry', '12-aglama', 'Tears'],
  ['unicorn', '13-tekboynuz', 'Unicorn'],
  ['blue_idle', '14-mavi-sakin', 'Blue mood'],
  ['blue_cry', '15-mavi-aglama', 'Sobbing'],
  ['finger_lips', '16-yukari-bakis', 'Finger to lips'],
  ['tongue', '17-dil-cikarma', 'Tongue out'],
  ['thinking', '18-dusunme', 'Thinking'],
];

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const mid = (a, b) => ({x: (a.x + b.x) / 2, y: (a.y + b.y) / 2});
const mean = (p, ids) => ({
  x: ids.reduce((sum, i) => sum + p[i].x, 0) / ids.length,
  y: ids.reduce((sum, i) => sum + p[i].y, 0) / ids.length,
});

export function handPose(p) {
  const size = Math.max(1, dist(p[0], p[9]));
  const open = [[5, 6, 8], [9, 10, 12], [13, 14, 16], [17, 18, 20]].map(([a, b, c]) => {
    const dot = (p[b].x - p[a].x) * (p[c].x - p[b].x) + (p[b].y - p[a].y) * (p[c].y - p[b].y);
    return dot > .48 * dist(p[a], p[b]) * dist(p[b], p[c]) && dist(p[a], p[c]) > .45 * size;
  });
  const fist = !open.some(Boolean);
  const indexUp = open[0] && p[8].y < p[5].y - .36 * size;
  return {
    center: mid(p[0], p[9]),
    size,
    fist,
    open: open.filter(Boolean).length >= 3,
    thumb: fist && p[4].y < p[2].y - .26 * size && dist(p[4], p[9]) > .65 * size,
    pointer: indexUp && !open.slice(1).some(Boolean),
    peace: indexUp && open[1] && !open[2] && !open[3] && dist(p[8], p[12]) > .28 * size,
    fingertips: [4, 8, 12, 16, 20].map(i => p[i]),
  };
}

function combinedHandGesture(hands, mouth, span) {
  if (hands.length !== 2 || !hands.every(h => h.fingertips && h.size)) return null;
  const [left, right] = hands;
  const scale = (left.size + right.size) * .5;
  const palmGap = dist(left.center, right.center);
  const [leftThumb, leftIndex, leftMiddle] = left.fingertips;
  const [rightThumb, rightIndex, rightMiddle] = right.fingertips;
  const indexGap = dist(leftIndex, rightIndex);
  const thumbs = mid(leftThumb, rightThumb);
  const indices = mid(leftIndex, rightIndex);
  if (left.open && right.open && palmGap < .72 * scale && indexGap < .30 * scale
      && dist(leftMiddle, rightMiddle) < .38 * scale
      && leftIndex.y < left.center.y && rightIndex.y < right.center.y
      && dist(indices, mouth) < .85 * span) return 'pray';
  if (palmGap > .9 * scale && indexGap < .45 * scale && dist(leftThumb, rightThumb) < .40 * scale
      && thumbs.y - indices.y > .36 * scale
      && (left.center.x - thumbs.x) * (right.center.x - thumbs.x) < 0
      && dist(mid(thumbs, indices), mouth) < 1.6 * span) return 'hand_heart';
  return null;
}

function scratchPosition(face, hands) {
  if (!face || hands.length !== 1) return null;
  const [hand] = hands;
  if (hand.open || !hand.fingertips) return null;
  const top = face[10], left = face[33], right = face[263];
  const span = dist(left, right);
  if (span < 1 || hand.size < .18 * span) return null;
  const direction = right.x < left.x ? -1 : 1;
  const axisX = direction * (right.x - left.x) / span;
  const axisY = direction * (right.y - left.y) / span;
  const tips = mid(hand.fingertips[1], hand.fingertips[2]);
  const dx = (tips.x - top.x) / span;
  const dy = (tips.y - top.y) / span;
  const x = dx * axisX + dy * axisY;
  const y = dy * axisX - dx * axisY;
  return Math.abs(x) <= .85 && y >= -.75 && y <= .3 ? [x, y] : null;
}

export function hasTongueColor(data, width, height) {
  let pink = 0, center = 0, dark = 0, sides = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y*width+x)*4;
      const [r,g,b] = [data[i],data[i+1],data[i+2]];
      if (x >= width*.30 && x < width*.70) {
        center++;
        if (r > 83 && r-g > 22 && r-b > 7 && b >= g*.71 && r-g > r*.17) pink++;
      } else {
        sides++;
        if (Math.max(r,g,b) < 92) dark++;
      }
    }
  }
  return pink >= center*.30 && dark >= sides*.12;
}

export class PoseTracker {
  reset() {
    this.pose = 'smile';
    this.candidate = 'smile';
    this.changedAt = -Infinity;
    this.sadSince = null;
    this.blueUntil = 0;
    this.scratchMotion = null;
    this.scratchUntil = -Infinity;
  }

  constructor() { this.reset(); }

  update(face, hands, now, tongue = false, freshHands = true) {
    if (freshHands) this.trackScratch(face, hands, now);
    const wanted = now < this.scratchUntil ? 'tenor_hamster' : this.detect(face, hands, now, tongue);
    if (wanted !== this.candidate) {
      this.candidate = wanted;
      this.changedAt = now;
    }
    if (now - this.changedAt >= (wanted === 'smile' ? 230 : 130)) this.pose = wanted;
    return this.pose;
  }

  trackScratch(face, hands, now) {
    const position = scratchPosition(face, hands);
    if (!position) {
      if (face && hands.length) this.scratchMotion = null;
      return;
    }

    const motion = this.scratchMotion;
    if (!motion || now - motion.lastSeen > 420 || now - motion.started > 1300) {
      this.scratchMotion = {
        started: now,
        lastSeen: now,
        axes: position.map(value => ({extreme: value, direction: 0})),
      };
      return;
    }
    motion.lastSeen = now;

    // A scratch needs movement away from a starting point and back toward it.
    const minimumTravel = .065;
    for (const [i, axis] of motion.axes.entries()) {
      const value = position[i];
      const delta = value - axis.extreme;
      if (!axis.direction) {
        if (Math.abs(delta) >= minimumTravel) {
          axis.direction = Math.sign(delta);
          axis.extreme = value;
        }
      } else if (delta * axis.direction > 0) {
        axis.extreme = value;
      } else if (delta * axis.direction <= -minimumTravel) {
        axis.direction = -axis.direction;
        axis.extreme = value;
        this.scratchUntil = now + 850;
      }
    }
  }

  detect(p, hands, now, tongue = false) {
    const thumb = hands.some(hand => hand.thumb);
    const peace = hands.some(hand => hand.peace);
    if (!p) {
      this.sadSince = null;
      return thumb ? 'thumb' : peace ? 'peace' : 'smile';
    }
    const span = Math.max(1, dist(p[33], p[263]));
    const mouth = mid(p[13], p[14]);
    const mouthWidth = Math.max(1, dist(p[61], p[291]));
    const jaw = dist(p[13], p[14]) / mouthWidth;
    const corners = mid(p[61], p[291]);
    const tilt = (p[263].y - p[33].y) / (p[263].x - p[33].x || 1);
    const smile = (mouth.y - corners.y - tilt * (mouth.x - corners.x)) / mouthWidth;
    const happy = smile > .065 && mouthWidth / span > .44;
    const sad = smile < -.055 && jaw < .38;
    this.sadSince = sad ? (this.sadSince ?? now) : null;

    if (thumb) return 'thumb';
    const combined = combinedHandGesture(hands, mouth, span);
    if (combined) return combined;
    if (peace) return 'peace';
    const eyes = [mid(p[33], p[133]), mid(p[362], p[263])];
    const openEyes = [[33, 133, 159, 145], [362, 263, 386, 374]].map(([a, b, c, d]) =>
      dist(p[c], p[d]) / Math.max(1, dist(p[a], p[b])));
    const brows = [[63, 105, 66], [296, 334, 293]].map((ids, i) => dist(mean(p, ids), eyes[i]) / span);
    const high = hands.filter(h => Math.abs(h.center.x - p[1].x) > .47 * span && h.center.y < mouth.y - .12 * span);
    const bothSides = high.length === 2 && (high[0].center.x - p[1].x) * (high[1].center.x - p[1].x) < 0;
    if (hands.length === 2 && hands.every(h => h.fingertips)) {
      const [left,right] = hands;
      const a = left.fingertips[1], b = right.fingertips[1];
      const nearFace = dist(mid(a,b), mouth) < .55*span;
      const separatePalms = dist(left.center,right.center) > .48*span
        && (left.center.x-mouth.x)*(right.center.x-mouth.x) < 0;
      if (nearFace && separatePalms && dist(a,b) < .23*span) return 'thinking';
    }
    if (hands.some(hand => hand.pointer && hand.fingertips
        && dist(hand.fingertips[1], mouth) < .29 * span
        && hand.center.y - mouth.y > .26 * span
        && Math.abs(hand.center.x - mouth.x) < .36 * span)) return 'shush_gif';
    if (hands.some(hand => {
      if (hand.open || !hand.fingertips || dist(hand.center, mouth) < .19 * span) return false;
      const tips = hand.fingertips.map(tip => dist(tip, mouth)).sort((a,b) => a-b);
      return tips[0] < .18 * span && tips[1] > .27 * span;
    })) return 'finger_lips';
    if (bothSides && happy && high.every(h => h.open)) return 'rainbow';
    if (happy && jaw > .26 && hands.some(h => h.pointer)) return 'unicorn';
    if (bothSides && high.every(h => Math.min(...eyes.map(e => dist(e, h.center))) < .55 * span)) return 'headphones';
    if (hands.some(h => h.open && dist(h.center, mouth) < .48 * span)) return 'mask';
    if (jaw > .22 && hands.some(h => h.fist && h.center.y > mouth.y && dist(h.center, mouth) < .67 * span)) return 'sick';
    if (tongue && jaw > .24) return 'tongue';
    if (Math.max(...openEyes) < .19 && jaw > .42 && !happy) {
      this.blueUntil = now + 850;
      return 'blue_cry';
    }
    if (this.blueUntil > now) return this.pose === 'blue_cry' && jaw >= .32 ? 'blue_cry' : 'blue_idle';
    if (sad) return now - this.sadSince > 650 ? 'cry' : 'sad';
    if (happy) return jaw > .3 ? 'laugh' : 'smile';
    if (Math.abs(brows[0] - brows[1]) > .055 && jaw < .27) return 'skeptical';
    if (Math.min(...openEyes) > .29 && Math.min(...brows) > .16 && jaw < .18) return 'stare';
    return 'smile';
  }
}
