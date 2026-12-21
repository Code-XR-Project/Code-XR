// Preloaded into the IDE's Node processes by the `ide-overnight-robustness`
// scenario (NODE_OPTIONS=--require <this file>). It does nothing except in the
// sidecar (out/sidecar/index.cjs): there, SIGUSR2 makes one background task
// reject with nobody handling it and one timer throw, the two errors #503
// says must be logged instead of ending the IDE. A test stand-in, never
// shipped: the product is unchanged.
'use strict';

if (/sidecar[\\/]index\.cjs$/.test(process.argv[1] || '')) {
    process.on('SIGUSR2', () => {
        Promise.reject(new Error('acceptance: a background task failed (unhandled rejection)'));
        setTimeout(() => {
            throw new Error('acceptance: a timer threw (uncaught exception)');
        }, 50);
    });
}
