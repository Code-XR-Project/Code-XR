import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { MenuItemConstructorOptions } from '../src/main/host/desktop.ts';
import {
    formatMessage, getLocale, isLocaleSetting, localeFromQuery, LOCALES, MESSAGE_CATALOGUES, placeholdersOf, resolveLocale, setLocale, supportedLocaleOf, t, translate, type MessageKey,
} from '../src/shared/i18n/i18n.ts';
import { en } from '../src/shared/i18n/messages.en.ts';
import { localizedSetting, SETTING_CATALOGUES } from '../src/shared/i18n/settingsText.ts';
import { SETTINGS, settingDefinition } from '../src/shared/settings.ts';
import { menuTemplate } from '../src/main/menuTemplate.ts';
import type { IdeCommand } from '../src/shared/api.ts';
import { workbenchCommands, type WorkbenchCommandTargets } from '../src/renderer/commands/workbenchCommands.ts';
import { ANALYSIS_KIND_INFO } from '../src/shared/analysisKinds.ts';
import { createLanguageReloadTracker, displayLanguageChoices } from '../src/renderer/settings/displayLanguageModel.ts';
import { closePrompt } from '../src/main/closePrompt.ts';
import { TOUR_STEP_IDS } from '../src/renderer/tour/tourModel.ts';
import { fillTourString, paletteKeys, TOUR_STRINGS } from '../src/renderer/tour/tourStrings.ts';

/** CI13 (#405): the display language. Every test leaves the process in English, the default the other suites assume. */
afterEach(() => setLocale('en'));

const ENGLISH_KEYS = Object.keys(en) as MessageKey[];

describe('message catalogues', () => {
    for (const locale of LOCALES) {
        it(`${locale} has every English key, nothing else, and the same placeholders`, () => {
            const catalogue = MESSAGE_CATALOGUES[locale];
            const missing = ENGLISH_KEYS.filter((key) => typeof catalogue[key] !== 'string' || catalogue[key] === '');
            assert.deepEqual(missing, [], `${locale} lacks ${missing.join(', ')}`);
            const extra = Object.keys(catalogue).filter((key) => !Object.hasOwn(en, key));
            assert.deepEqual(extra, [], `${locale} has keys English does not: ${extra.join(', ')}`);
            for (const key of ENGLISH_KEYS) {
                assert.deepEqual(placeholdersOf(catalogue[key] ?? ''), placeholdersOf(en[key]), `${locale}: ${key} placeholders`);
            }
        });
    }

    it('keep the Spanish catalogue free of the symbol characters the UI policy bans', () => {
        for (const value of Object.values(MESSAGE_CATALOGUES.es)) {
            assert.doesNotMatch(value ?? '', /[\u2026\u2190-\u21FF\u2600-\u27BF]/u, value);
        }
    });

    it('give every setting a Spanish title and description, and option labels that fit its options', () => {
        for (const [locale, catalogue] of Object.entries(SETTING_CATALOGUES)) {
            for (const setting of SETTINGS) {
                const text = catalogue.settings[setting.key];
                assert.ok(text && text.title !== '' && text.description !== '', `${locale}: setting ${setting.key} has no text`);
                assert.ok(Object.hasOwn(catalogue.categories, setting.category), `${locale}: category ${setting.category}`);
                if (setting.type === 'enum' && setting.optionLabels) {
                    assert.equal(text.optionLabels?.length, setting.options.length, `${locale}: ${setting.key} option labels`);
                } else {
                    assert.equal(text.optionLabels, undefined, `${locale}: ${setting.key} has option labels English does not`);
                }
            }
            for (const key of Object.keys(catalogue.settings)) {
                assert.ok(settingDefinition(key), `${locale}: ${key} is not a setting`);
            }
        }
    });
});

describe('t()', () => {
    it('fills named and numbered placeholders and leaves unknown ones', () => {
        assert.equal(formatMessage('{0} of {total}', { 0: 3, total: 9 }), '3 of 9');
        assert.equal(formatMessage('{missing} stays', {}), '{missing} stays');
        assert.equal(t('launch.fileOf', { current: 2, total: 5 }), 'Analysing file 2 of 5');
    });

    it('translates into the current language and falls back to English for a key a catalogue lacks', () => {
        setLocale('es');
        assert.equal(getLocale(), 'es');
        assert.equal(t('view.explorer'), 'Explorador');
        assert.equal(t('launch.fileOf', { current: 2, total: 5 }), 'Analizando el archivo 2 de 5');
        const catalogue = MESSAGE_CATALOGUES.es as Record<string, string>;
        const saved = catalogue['view.search'];
        delete catalogue['view.search'];
        try {
            assert.equal(t('view.search'), 'Search');
        } finally {
            catalogue['view.search'] = saved ?? '';
        }
        assert.equal(translate('en', 'view.explorer'), 'Explorer');
    });
});

describe('resolveLocale', () => {
    it('follows a chosen language over the operating system', () => {
        assert.equal(resolveLocale('es', ['en-US']), 'es');
        assert.equal(resolveLocale('en', ['es-ES']), 'en');
    });

    it('follows the first OS language when the setting is auto, falling back to English', () => {
        for (const tag of ['es-ES', 'es-419', 'es', 'es_ES.UTF-8', 'ES-mx']) {
            assert.equal(resolveLocale('auto', [tag, 'en-US']), 'es', tag);
        }
        assert.equal(resolveLocale('auto', ['fr-FR', 'es-ES']), 'en', 'the first language decides, as in VS Code');
        assert.equal(resolveLocale('auto', ['', 'es-ES']), 'es', 'an empty entry is skipped');
        assert.equal(resolveLocale('auto', []), 'en');
        assert.equal(resolveLocale('auto', ['C']), 'en');
        assert.equal(resolveLocale('klingon', ['de-DE']), 'en');
        assert.equal(supportedLocaleOf('pt-BR'), null);
    });

    it('reads the window URL and knows the setting values', () => {
        assert.equal(localeFromQuery('?locale=es'), 'es');
        assert.equal(localeFromQuery('?locale=fr'), 'en');
        assert.equal(localeFromQuery(''), 'en');
        assert.ok(isLocaleSetting('auto') && isLocaleSetting('es') && !isLocaleSetting('fr'));
        assert.equal(settingDefinition('locale')?.default, 'auto');
        assert.equal(settingDefinition('locale')?.userOnly, true);
    });
});

describe('Spanish surfaces', () => {
    const items = (template: readonly MenuItemConstructorOptions[]): MenuItemConstructorOptions[] =>
        template.flatMap((item) => [item, ...(Array.isArray(item.submenu) ? items(item.submenu) : [])]);
    const build = (platform: string): MenuItemConstructorOptions[] => menuTemplate({
        platform,
        isDevelopment: true,
        toggles: { autoSave: true, wordWrap: false, minimap: true },
        command: (label: string, id: IdeCommand): MenuItemConstructorOptions => ({ label, id }),
        recent: [],
        help: [],
    });

    it('draw the native menu in Spanish, roles included', () => {
        setLocale('es');
        const linux = build('linux');
        assert.deepEqual(linux.map((item) => item.label), ['Archivo', 'Editar', 'Ver', 'Ir', 'Ventana', 'Ayuda']);
        const all = items(linux);
        for (const label of ['Abrir carpeta...', 'Guardar como...', 'Guardado automático', 'Revertir archivo', 'Cerrar carpeta', 'Configuración', 'Idioma de visualización', 'Paleta de comandos...', 'Buscar en archivos', 'Salir', 'Deshacer', 'Acercar', 'Minimizar']) {
            assert.ok(all.some((item) => item.label === label), label);
        }
        // Every role item carries a Spanish label: Electron would draw it in English.
        assert.deepEqual(all.filter((item) => item.role && !item.label).map((item) => item.role), []);
        assert.ok(all.some((item) => item.id === 'workbench.configureDisplayLanguage'));
        const mac = items(build('darwin'));
        assert.ok(mac.some((item) => item.label === 'Voz'));
    });

    it('leave the roles to Electron in English', () => {
        const all = items(build('linux'));
        assert.equal(all.find((item) => item.role === 'undo')?.label, undefined);
        assert.ok(all.some((item) => item.label === 'Display Language'));
    });

    it('name the commands, the analyses, the settings and the close prompt in Spanish', () => {
        setLocale('es');
        const targets = new Proxy({}, { get: () => () => true }) as WorkbenchCommandTargets;
        const save = workbenchCommands(targets).find((command) => command.id === 'file.save');
        assert.equal(save?.category, 'Archivo');
        assert.equal(save?.title, 'Guardar');
        assert.equal(ANALYSIS_KIND_INFO['project-xr-deep'].label, 'Analizar proyecto (XR profundo)');
        assert.equal(ANALYSIS_KIND_INFO.dom.label, 'Visualizar DOM');
        const autoSave = localizedSetting(settingDefinition('files.autoSave')!);
        assert.equal(autoSave.title, 'Guardado automático');
        assert.equal(autoSave.category, 'Archivos');
        assert.equal(closePrompt(3).options.message, '¿Quieres guardar los cambios de 3 archivos antes de cerrar?');
        setLocale('en');
        assert.equal(ANALYSIS_KIND_INFO['project-xr-deep'].label, 'Analyse Project (XR Deep)');
    });
});

describe('Configure Display Language', () => {
    it('lists Auto with the language it resolves to, then each language in its own words', () => {
        const choices = displayLanguageChoices('es', ['es-ES']);
        assert.deepEqual(choices.map((choice) => [choice.id, choice.label, choice.description ?? '']), [
            ['auto', 'Auto', 'Español'],
            ['en', 'English', ''],
            ['es', 'Español', 'current'],
        ]);
        assert.equal(displayLanguageChoices('auto', ['en-GB'])[0]?.description, 'English - current');
    });

    it('offers a reload once per change away from the language the window loaded with', () => {
        const changed = createLanguageReloadTracker();
        assert.equal(changed('auto'), false, 'the first report is what the window loaded with');
        assert.equal(changed('auto'), false);
        assert.equal(changed('es'), true);
        assert.equal(changed('es'), false, 'said once');
        assert.equal(changed('auto'), false, 'back to the loaded language: nothing to reload');
        assert.equal(changed('en'), true);
    });
});

describe('guided tour strings', () => {
    it('have a catalogue entry for every step, in every language', () => {
        for (const id of TOUR_STEP_IDS) {
            for (const part of ['title', 'text']) {
                assert.ok(Object.hasOwn(en, `tour.step.${id}.${part}`), `${id}.${part}`);
            }
        }
        setLocale('es');
        assert.equal(TOUR_STRINGS.steps.explorer.title, 'Explorador');
        assert.equal(fillTourString(TOUR_STRINGS.counter, { current: 2, total: 8 }), 'Paso 2 de 8');
        assert.equal(paletteKeys('linux'), 'F1 o Ctrl+Shift+P');
    });
});
