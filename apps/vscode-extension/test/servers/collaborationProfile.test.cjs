'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const { createFakeVscode, fakeExtensionContext, withFakeVscode } = require('../helpers/fakeVscode.cjs');

test('#1427 two windows change the profile, and each keeps what the other saved', async () => {
    await withFakeVscode(createFakeVscode(), async ({ requireOut }) => {
        const { CollaborationProfileManager } = requireOut('core/collaboration/collaborationProfileManager.js');
        const context = fakeExtensionContext();
        const openWindow = () => {
            CollaborationProfileManager.instance = null;
            return CollaborationProfileManager.initialize(context);
        };
        const profile = (window) => window.getConfiguration().profile;
        const [one, two] = [openWindow(), openWindow()];
        const folder = path.join(context.globalStorageUri.fsPath, 'collaboration');
        try {
            await one.updateProfile({ identityMode: 'custom', customName: 'Ana' });
            await two.updateProfile({ avatarId: 'avatar-3' });
            await one.updateProfile((now) => ({ ...now, customName: 'Ana B' }));
            const both = { identityMode: 'custom', customName: 'Ana B', avatarId: 'avatar-3' };
            assert.deepEqual([profile(one), profile(openWindow())], [both, both]);

            // Two changes at once in one window, over a file that somebody broke.
            fs.writeFileSync(path.join(folder, 'profile.v1.json'), '{"identityMode":');
            await Promise.all([one.updateProfile({ avatarId: 'avatar-1' }), one.updateProfile({ customName: 'Eva' })]);
            assert.deepEqual(profile(openWindow()), { identityMode: 'custom', customName: 'Eva', avatarId: 'avatar-1' });
            assert.deepEqual(fs.readdirSync(folder).sort(), ['installation-id', 'profile.v1.json']);
        } finally {
            one.dispose();
            two.dispose();
        }
    });
});
