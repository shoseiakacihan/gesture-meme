const profiles = {
  mobile: {edges: [352, 320, 288, 256], face: 76, hands: 104, limit: 18},
  desktop: {edges: [512, 448, 384, 320], face: 52, hands: 72, limit: 21},
  low: {edges: [288, 256, 224, 192], face: 108, hands: 143, limit: 15},
};

export function cameraConstraints(mobile) {
  return {
    audio: false,
    video: {
      width: {ideal: mobile ? 480 : 640},
      height: {ideal: mobile ? 360 : 480},
      frameRate: {ideal: mobile ? 24 : 30, max: 30},
      facingMode: {ideal: 'user'},
    },
  };
}

export class TrackingBudget {
  constructor(mobile, lowPower = false) {
    this.configure(mobile, lowPower);
  }

  configure(mobile, lowPower) {
    this.profile = profiles[lowPower ? 'low' : mobile ? 'mobile' : 'desktop'];
    this.tier = 0;
    this.cost = {face: 0, hands: 0};
    this.samples = {face: 0, hands: 0};
    this.nextChangeAt = 0;
    this.resetFrameTimes();
  }

  resetFrameTimes() {
    this.last = {face: -Infinity, hands: -Infinity};
  }

  get edge() { return this.profile.edges[this.tier]; }

  interval(kind) {
    return this.profile[kind] * (1 + this.tier * .28);
  }

  next(now) {
    const faceDue = (now - this.last.face) / this.interval('face');
    const handsDue = (now - this.last.hands) / this.interval('hands');
    if (faceDue < 1 && handsDue < 1) return null;
    return faceDue >= handsDue ? 'face' : 'hands';
  }

  record(kind, now, ms) {
    this.last[kind] = now;
    const n = ++this.samples[kind];
    if (n <= 2) return; // Leave first-use model and WebGL compilation out of the estimate.
    this.cost[kind] = n === 3 ? ms : this.cost[kind] * .78 + ms * .22;
    if (now < this.nextChangeAt || Math.min(this.samples.face, this.samples.hands) < 5) return;
    const worst = Math.max(this.cost.face, this.cost.hands);
    const target = this.profile.limit;
    if (worst > target && this.tier < this.profile.edges.length - 1) {
      this.tier++;
      this.nextChangeAt = now + 2200;
    } else if (worst < target * .48 && this.tier > 0) {
      this.tier--;
      this.nextChangeAt = now + 4200;
    }
  }
}
