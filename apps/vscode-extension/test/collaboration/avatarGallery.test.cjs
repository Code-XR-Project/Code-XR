const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

/**
 * #548: the avatar gallery both hosts show (IDE Settings section, extension
 * "Choose Avatar" panel): one card per palette colour plus Automatic, each
 * with its own WebP preview of the scene's avatar model, under a size budget.
 */
const out = path.resolve(__dirname, '..', '..', 'out');
const { AVATAR_GALLERY, avatarPreview, isAvatarPreviewUri, nextAvatarIndex } = require(path.join(out, 'core/collaboration/avatarGallery.js'));
const { AUTO_AVATAR_ID, COLLABORATION_AVATARS } = require(path.join(out, 'core/collaboration/collaborationProfile.js'));
const { avatarPickerHtml, isAvatarPickMessage } = require(path.join(out, 'features/collaboration/views/avatarPickerPage.js'));

test('the gallery is Automatic then the whole palette, in order', () => {
    assert.deepEqual(AVATAR_GALLERY.map((card) => card.id), [AUTO_AVATAR_ID, ...COLLABORATION_AVATARS.map((avatar) => avatar.id)]);
    assert.equal(AVATAR_GALLERY[0].color, null);
    for (const [index, avatar] of COLLABORATION_AVATARS.entries()) {
        assert.equal(AVATAR_GALLERY[index + 1].color, avatar.color);
    }
});

test('every card has its own WebP preview, and all of them stay small', () => {
    const previews = AVATAR_GALLERY.map((card) => card.preview);
    assert.ok(previews.every(isAvatarPreviewUri), 'a preview is not a WebP data URI');
    assert.equal(new Set(previews).size, previews.length, 'two cards share a preview');
    const bytes = previews.reduce((sum, uri) => sum + Buffer.from(uri.split(',')[1], 'base64').length, 0);
    assert.ok(bytes < 80 * 1024, `previews weigh ${bytes} bytes; keep them under 80 KiB`);
    assert.equal(avatarPreview('avatar-99'), avatarPreview(AUTO_AVATAR_ID));
});

test('the preview guard refuses anything but our own WebP data URIs', () => {
    assert.equal(isAvatarPreviewUri('https://example.com/a.webp'), false);
    assert.equal(isAvatarPreviewUri('data:image/svg+xml;base64,PHN2Zz4='), false);
    assert.equal(isAvatarPreviewUri('data:image/webp;base64,AAA"onerror="x'), false);
});

test('arrow keys wrap around the gallery; Home and End jump to its ends', () => {
    assert.equal(nextAvatarIndex(6, 'ArrowRight', 7), 0);
    assert.equal(nextAvatarIndex(0, 'ArrowUp', 7), 6);
    assert.equal(nextAvatarIndex(4, 'Home', 7), 0);
    assert.equal(nextAvatarIndex(4, 'End', 7), 6);
    assert.equal(nextAvatarIndex(4, 'Enter', 7), -1);
    assert.equal(nextAvatarIndex(0, 'ArrowRight', 0), -1);
});

test('the extension panel marks the current avatar and loads nothing from outside', () => {
    const html = avatarPickerHtml('avatar-3', 'abc123');
    assert.match(html, /default-src 'none'; img-src data:; style-src 'nonce-abc123'; script-src 'nonce-abc123';/);
    assert.equal((html.match(/role="radio"/g) || []).length, AVATAR_GALLERY.length);
    assert.match(html, /aria-checked="true" tabindex="0" data-avatar="avatar-3"/);
    assert.equal((html.match(/aria-checked="true"/g) || []).length, 1);
    assert.doesNotMatch(html, /https?:\/\//);
    // An unknown id falls back to Automatic rather than leaving nothing selected.
    assert.match(avatarPickerHtml('avatar-99', 'n'), /aria-checked="true" tabindex="0" data-avatar="auto"/);
});

test('the panel only accepts picks of known avatars', () => {
    assert.equal(isAvatarPickMessage({ type: 'pick', avatarId: 'avatar-2' }), true);
    assert.equal(isAvatarPickMessage({ type: 'pick', avatarId: 'auto' }), true);
    assert.equal(isAvatarPickMessage({ type: 'pick', avatarId: 'avatar-99' }), false);
    assert.equal(isAvatarPickMessage({ type: 'other', avatarId: 'avatar-2' }), false);
    assert.equal(isAvatarPickMessage(null), false);
});
