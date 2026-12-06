// A stand-in for out/sidecar/index.cjs (CODEXR_SIDECAR) used by the
// `ide-overnight-robustness` scenario: a sidecar that fails while the IDE
// starts, before it opens its IPC, the way a missing module or a broken
// install would. #506 says the IDE must then show a dialog naming its log.
'use strict';

process.stderr.write('Error: acceptance: the sidecar failed while starting (a stand-in for a broken install)\n');
setTimeout(() => process.exit(3), 1500);
