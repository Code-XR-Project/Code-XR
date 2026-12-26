'use strict';

/**
 * THIRD_PARTY_NOTICES.md of the staged plugin: the licence of everything in it
 * that is not Code-XR's. The npm packages are the ones webpack really bundled
 * (dist/bundled-packages/, written by webpack.config.cjs), with the licence file
 * each one ships. A package without that file stops the build until its text is
 * added to WITHOUT_FILE, so nothing goes out without its notice.
 */
const fs = require('node:fs');
const path = require('node:path');

const kitRoot = path.resolve(__dirname, '..');
const extensionRoot = path.resolve(kitRoot, '..', 'vscode-extension');
const licensesDir = path.join(kitRoot, 'licenses');

/** Copied into the plugin by webpack's CopyPlugin, so not among the bundled modules. */
const COPIED = ['sherpa-onnx'];

/** Packages that publish no licence file: whose they are, and the text of the licence they declare. */
const WITHOUT_FILE = {
    'qrcode-generator': { copyright: 'Copyright (c) 2009 Kazuhiko Arase', text: 'MIT.txt' },
    'onnxruntime-common': { copyright: 'Copyright (c) Microsoft Corporation', text: 'MIT.txt' },
    'onnxruntime-web': { copyright: 'Copyright (c) Microsoft Corporation', text: 'MIT.txt' },
    'sherpa-onnx': { copyright: 'Copyright (c) Xiaomi Corporation and the sherpa-onnx authors', text: 'Apache-2.0.txt' },
};

const ASSETS = [
    { name: '@modelcontextprotocol/ext-apps 2.2.0', licence: 'MIT', from: 'https://github.com/modelcontextprotocol/ext-apps', file: path.join(kitRoot, 'vendor', 'ext-apps', 'LICENSE') },
    { name: 'Devicon (language icons, in runtime/resources/languages_icons)', licence: 'MIT', from: 'https://github.com/devicons/devicon', file: path.join(licensesDir, 'devicon.txt') },
    {
        name: 'Roboto (the font of the scene, as an atlas)',
        licence: 'OFL-1.1',
        from: 'https://github.com/googlefonts/roboto-classic',
        file: path.join(extensionRoot, 'templates', 'components', 'codexr', 'text-font', 'OFL.txt'),
    },
    {
        name: 'Robot Expressive (runtime/resources/avatars), by Tomás Laulhé, modified by Don McCurdy',
        licence: 'CC0-1.0',
        from: 'https://github.com/mrdoob/three.js/tree/dev/examples/models/gltf/RobotExpressive',
    },
];

const NOT_INCLUDED = [
    '## Used, but not in this plugin',
    '',
    'Downloaded by the person\'s computer from their own sites, under their own licences:',
    '',
    '- A-Frame, aframe-extras, aframe-environment-component (MIT) and aframe-babia-components (GPL-3.0), by the browser when a scene opens.',
    '- tree-sitter-language-pack (MIT) and its parsers, when the Python environment is created.',
    '- NVIDIA Parakeet TDT 0.6B v3 (CC-BY-4.0), converted for sherpa-onnx: voice recognition.',
    '- Supertonic 2 (OpenRAIL-M): Code-XR\'s voice.',
    '- cloudflared (Apache-2.0): sharing on the internet.',
    '',
];

function packageDir(name) {
    for (let dir = kitRoot; ; dir = path.dirname(dir)) {
        const candidate = path.join(dir, 'node_modules', name);
        if (fs.existsSync(path.join(candidate, 'package.json'))) {
            return candidate;
        }
        if (dir === path.dirname(dir)) {
            throw new Error(`${name} is bundled but not installed.`);
        }
    }
}

function licenceTextOf(name, dir) {
    const file = fs.readdirSync(dir).find((entry) => /^licen[cs]e(\.|-|$)/i.test(entry));
    if (file) {
        return fs.readFileSync(path.join(dir, file), 'utf8');
    }
    const known = WITHOUT_FILE[name];
    if (!known) {
        throw new Error(`${name} is bundled and has no licence file: add it to WITHOUT_FILE in scripts/thirdPartyNotices.cjs.`);
    }
    return `${known.copyright}\n\n${fs.readFileSync(path.join(licensesDir, known.text), 'utf8')}`;
}

function bundledPackages(bundledDir) {
    const names = fs.readdirSync(bundledDir).flatMap((file) => JSON.parse(fs.readFileSync(path.join(bundledDir, file), 'utf8')));
    return [...new Set([...names, ...COPIED])].sort();
}

const section = (title, licence, from, text) => [
    `## ${title}`, '', `${licence}. ${from}`, '',
    ...(text ? ['```text', text.replace(/\r\n/g, '\n').trim(), '```', ''] : []),
];

function thirdPartyNotices(bundledDir) {
    const lines = ['# Third-party notices', '', 'Code-XR is GPL-3.0 (`LICENSE`). This plugin also contains the works below, each under its own licence.', ''];
    for (const name of bundledPackages(bundledDir)) {
        const dir = packageDir(name);
        const { version, license } = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
        lines.push(...section(`${name} ${version}`, license, `https://www.npmjs.com/package/${name}`, licenceTextOf(name, dir)));
    }
    for (const asset of ASSETS) {
        lines.push(...section(asset.name, asset.licence, asset.from, asset.file ? fs.readFileSync(asset.file, 'utf8') : ''));
    }
    return [...lines, ...NOT_INCLUDED].join('\n');
}

module.exports = { thirdPartyNotices };
