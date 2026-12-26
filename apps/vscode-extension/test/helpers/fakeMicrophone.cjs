/**
 * A browser that can record, for the voice runtime in a vm: `log.block(samples)` is one block of what the microphone
 * hears (the AudioWorklet of microphone.js posts them), `log.constraints` what the page asked for, `log.stopped` and
 * `log.closed` that it let the microphone go.
 */
function fakeMicrophone(log, sampleRate = 48000) {
    class FakeContext {
        constructor() {
            this.sampleRate = sampleRate;
            this.destination = {};
            this.state = 'running';
            this.audioWorklet = { addModule: async () => undefined };
        }
        createMediaStreamSource() { return { connect() {} }; }
        resume() {}
        close() { log.closed = true; }
    }
    class FakeWorkletNode {
        constructor() { this.port = {}; log.block = (samples) => this.port.onmessage({ data: samples }); }
        connect() {}
    }
    return {
        AudioContext: FakeContext,
        AudioWorkletNode: FakeWorkletNode,
        Blob: class {},
        URL: { createObjectURL: () => 'blob:worklet', revokeObjectURL() {} },
        navigator: { mediaDevices: { getUserMedia: async (constraints) => { log.opened = (log.opened || 0) + 1; log.constraints = constraints; return { getTracks: () => [{ stop() { log.stopped = true; } }] }; } } },
    };
}

module.exports = { fakeMicrophone };
