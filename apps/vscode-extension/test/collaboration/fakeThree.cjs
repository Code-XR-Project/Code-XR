// A minimal THREE for the presence/avatar tests: translation + yaw matrices,
// and a counter of Vector3 allocations (PRF-6).
let vectorAllocations = 0;
class Vector3 {
    constructor(x = 0, y = 0, z = 0) { vectorAllocations += 1; this.x = x; this.y = y; this.z = z; }
    set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
    copy(v) { return this.set(v.x, v.y, v.z); }
    clone() { return new Vector3(this.x, this.y, this.z); }
    sub(v) { return this.set(this.x - v.x, this.y - v.y, this.z - v.z); }
    lerp(v, t) { return this.set(this.x + (v.x - this.x) * t, this.y + (v.y - this.y) * t, this.z + (v.z - this.z) * t); }
    length() { return Math.hypot(this.x, this.y, this.z); }
    normalize() { const l = this.length() || 1; return this.set(this.x / l, this.y / l, this.z / l); }
    distanceTo(v) { return Math.hypot(this.x - v.x, this.y - v.y, this.z - v.z); }
    applyQuaternion() { return this; }
    applyMatrix4(m) {
        const e = m.elements; const { x, y, z } = this;
        return this.set(e[0] * x + e[4] * y + e[8] * z + e[12], e[1] * x + e[5] * y + e[9] * z + e[13], e[2] * x + e[6] * y + e[10] * z + e[14]);
    }
    transformDirection(m) {
        const e = m.elements; const { x, y, z } = this;
        return this.set(e[0] * x + e[4] * y + e[8] * z, e[1] * x + e[5] * y + e[9] * z, e[2] * x + e[6] * y + e[10] * z).normalize();
    }
}
class Quaternion { constructor() { this.x = 0; this.y = 0; this.z = 0; this.w = 1; } }
class Euler { setFromQuaternion() { this.x = 0; this.y = 0; this.z = 0; return this; } }
const FakeTHREE = {
    Vector3, Quaternion, Euler,
    MathUtils: { radToDeg: (r) => r * 180 / Math.PI, degToRad: (d) => d * Math.PI / 180 },
};

module.exports = {
    FakeTHREE,
    resetAllocations() { vectorAllocations = 0; },
    allocations() { return vectorAllocations; },
};
