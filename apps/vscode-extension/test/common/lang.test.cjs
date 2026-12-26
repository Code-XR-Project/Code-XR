const test = require('node:test');
const assert = require('node:assert/strict');

const { langOf } = require('../../out/core/common/lang.js');
const { briefingLocaleOf } = require('../../out/core/briefing/briefingLocale.js');
const { dictationLanguage } = require('../../out/core/voice/dictationText.js');

test('Spanish is any Spanish tag; everything else is English', () => {
    for (const tag of ['es', 'ES', 'es-ES', 'es-419', 'es_ES', ' es ', 'es,en;q=0.9']) {
        assert.equal(langOf(tag), 'es', tag);
    }
    for (const tag of ['', 'en', 'en-US', 'est', 'esperanto', 'en-ES', 'eu', 'ca-ES', undefined, null, 5, {}]) {
        assert.equal(langOf(tag), 'en', String(tag));
    }
});

test('the briefing and the dictation decide it the same way', () => {
    for (const tag of ['es', 'es-MX', 'es_ES', 'en', 'est', '']) {
        assert.equal(briefingLocaleOf(tag), langOf(tag));
        assert.equal(dictationLanguage('auto', tag), langOf(tag));
    }
    assert.equal(dictationLanguage('en', 'es'), 'en', 'the setting wins');
});
