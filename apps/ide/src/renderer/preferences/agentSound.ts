/**
 * #713: the chime of notifications.agentSound, synthesised with WebAudio (no
 * audio file, nothing fetched): two short sine tones a fifth apart, rising
 * for a finished turn and falling for one that needs the person (approval or
 * failure), at a low volume with soft edges so it never clicks.
 */

let context: AudioContext | null = null;

const TONES: Readonly<Record<'up' | 'down', readonly [number, number]>> = {
    up: [660, 990],
    down: [880, 587],
};
/** Peak gain: quiet next to a system notification sound. */
const VOLUME = 0.06;
const TONE_SECONDS = 0.14;
const GAP_SECONDS = 0.05;

export function playAgentChime(direction: 'up' | 'down'): void {
    try {
        const Ctor = window.AudioContext;
        if (!Ctor) {
            return;
        }
        context ??= new Ctor();
        const audio = context;
        if (audio.state === 'suspended') {
            void audio.resume().catch(() => undefined);
        }
        const start = audio.currentTime + 0.02;
        TONES[direction].forEach((frequency, index) => {
            const at = start + index * (TONE_SECONDS + GAP_SECONDS);
            const oscillator = audio.createOscillator();
            const gain = audio.createGain();
            oscillator.type = 'sine';
            oscillator.frequency.setValueAtTime(frequency, at);
            gain.gain.setValueAtTime(0, at);
            gain.gain.linearRampToValueAtTime(VOLUME, at + 0.015);
            gain.gain.exponentialRampToValueAtTime(0.0001, at + TONE_SECONDS);
            oscillator.connect(gain).connect(audio.destination);
            oscillator.start(at);
            oscillator.stop(at + TONE_SECONDS + 0.02);
        });
    } catch {
        // No audio device or no WebAudio: the notification itself still shows.
    }
}
