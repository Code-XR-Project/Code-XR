// #1461: the scene header's Share asks first, with what the guests will see,
// and "Cancel" opens no link. "Share it" is not pressed: with cloudflared on
// the computer it would open a real one.
import assert from 'node:assert/strict';
import { ideLayerUnavailable } from './ideSession.mjs';
import { clickInWindow, dialogWindows, launchIsolated, skipLaunchAnimation, sleep, waitAnalysisReady } from '../../lib/overnightHelpers.mjs';

async function nextDialog(ide, seconds = 15) {
    for (let i = 0; i < seconds * 4; i += 1) {
        const dialog = dialogWindows(ide)[0];
        if (dialog) { return dialog; }
        await sleep(250);
    }
    return undefined;
}

export default {
    id: 'ide-share-consent',
    title: 'IDE: sharing a scene asks first, and says what the guests will see',
    layer: 'ide',
    issues: [1461],
    manual: [
        { name: '"Share it" opens the link, and a phone on mobile data enters with it', why: 'the run opens nothing to the internet', issues: [1461] },
    ],
    async run({ evidence }) {
        const why = ideLayerUnavailable();
        if (why) { evidence.needsHuman('IDE layer', why); return; }
        const { ide } = await launchIsolated({ settings: { 'workbench.welcomeTour': false, 'workbench.startupAnimation': false } });
        const share = () => ide.exec(() => document.querySelector('[data-testid="scene-share"]').click());
        const canShare = () => ide.waitFor(() => {
            const button = document.querySelector('[data-testid="scene-share"]');
            return Boolean(button?.offsetParent) && !button.disabled && button.getAttribute('aria-busy') !== 'true';
        }, { timeout: 20000, what: 'the Share button' });
        try {
            await waitAnalysisReady(ide);
            await skipLaunchAnimation(ide);
            await ide.trustFolder();
            await canShare();

            await evidence.check('#1461: Share asks before there is a link, and Cancel leaves the scene unshared', async () => {
                await share();
                const dialog = await nextDialog(ide);
                await sleep(500);
                await evidence.shot(ide.screenTarget(), 'share-question', 'The question before a scene is opened to the internet');
                assert.ok(dialog, `no question; windows: ${JSON.stringify(dialogWindows(ide))}`);
                clickInWindow(ide, dialog.id, 0.75, 16);
                await canShare();
                assert.equal(await nextDialog(ide, 2), undefined);
                return `${dialog.width}x${dialog.height}`;
            }, { issues: [1461] });
        } finally {
            await ide.close();
        }
    },
};
