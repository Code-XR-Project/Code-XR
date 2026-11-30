import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
    ambientFraction, buildingsToRaise, cameraAt, cityFraction, fitViewport, hashUnit, horizonY, isSourceFile, LAUNCH_WINDOW_MS, layoutCity, MAX_BUILDINGS,
    MAX_DURATION_MS, parseColor, project, readAnalysisStep, sampleEvenly, sharedFolderDepth, shouldPlayLaunchAnimation,
} from '../src/renderer/startup/launchModel.ts';

describe('launch animation: when it plays (#403)', () => {
    const gate = { enabled: true, automatic: true, sinceStartMs: 1500, alreadyPlayed: false };

    it('plays for the first automatic analysis soon after start-up', () => {
        assert.equal(shouldPlayLaunchAnimation(gate), true);
    });

    it('never for an analysis the person started, a second one, a late one, or with the setting off', () => {
        assert.equal(shouldPlayLaunchAnimation({ ...gate, automatic: false }), false);
        assert.equal(shouldPlayLaunchAnimation({ ...gate, alreadyPlayed: true }), false);
        assert.equal(shouldPlayLaunchAnimation({ ...gate, sinceStartMs: LAUNCH_WINDOW_MS + 1 }), false);
        assert.equal(shouldPlayLaunchAnimation({ ...gate, enabled: false }), false);
    });
});

describe('launch animation: reading the analysis progress', () => {
    it('reads the backend counted lines', () => {
        assert.deepEqual(readAnalysisStep('242/399 (60%) - src/renderer/workbench.ts'), {
            text: 'Analysing file 242 of 399',
            counted: { current: 242, total: 399, percent: 60, file: 'workbench.ts' },
        });
        assert.equal(readAnalysisStep('3/4 (75.5%) - C:\\code\\a.py')?.counted?.file, 'a.py');
    });

    it('keeps other steps as they are, and no file when the backend named none', () => {
        assert.deepEqual(readAnalysisStep('Preparing deep XR analysis...'), { text: 'Preparing deep XR analysis...', counted: null });
        assert.equal(readAnalysisStep('1/2 (50%) - Processing file...')?.counted?.file, null);
        assert.equal(readAnalysisStep('0/0 (0%) - x.ts')?.counted, null);
        assert.equal(readAnalysisStep(''), null);
        assert.equal(readAnalysisStep(undefined), null);
    });

    it('stands the city on the real progress, with a slow ambient floor, and whole once finished', () => {
        const counted = { current: 50, total: 100, percent: 50, file: null };
        assert.equal(cityFraction(counted, 0, false), 0.5);
        assert.equal(cityFraction(null, 0, false), 0);
        assert.ok(cityFraction(null, MAX_DURATION_MS, false) <= 0.25 + 1e-9);
        assert.ok(ambientFraction(MAX_DURATION_MS / 2) > 0);
        assert.equal(cityFraction(null, 0, true), 1);
    });
});

describe('launch animation: the city of the folder', () => {
    const files = [
        'src/main/index.ts', 'src/main/window.ts', 'src/renderer/main.ts', 'src/renderer/a.ts', 'src/renderer/b.css', 'src/shared/api.ts',
        'README.md', 'package.json', 'src/renderer/logo.png',
    ];

    it('keeps the source files, and groups them under the folders they do not all share', () => {
        assert.equal(isSourceFile('src/a.ts'), true);
        assert.equal(isSourceFile('README.md'), false);
        assert.equal(isSourceFile('.gitignore'), false);
        assert.equal(sharedFolderDepth(['src/a/x.ts', 'src/b/y.ts']), 1);
        assert.equal(sharedFolderDepth(['a.ts', 'src/b.ts']), 0);
        const city = layoutCity(files);
        assert.equal(city.buildings.length, 6);
        assert.deepEqual(city.districts.map((d) => d.name), ['src/renderer', 'src/main', 'src/shared']);
    });

    it('is the same city every time, with its rise order a permutation', () => {
        assert.deepEqual(layoutCity(files), layoutCity(files));
        const orders = layoutCity(files).buildings.map((b) => b.order).sort((a, b) => a - b);
        assert.deepEqual(orders, [0, 1, 2, 3, 4, 5]);
        assert.equal(hashUnit('a'), hashUnit('a'));
        assert.ok(hashUnit('a') >= 0 && hashUnit('a') < 1);
    });

    it('never overlaps two buildings, and puts each inside its district', () => {
        const many = Array.from({ length: 300 }, (_, i) => `pkg${i % 7}/file${i}.ts`);
        const city = layoutCity(many);
        assert.equal(city.buildings.length, MAX_BUILDINGS);
        const cells = new Set(city.buildings.map((b) => `${b.x.toFixed(3)},${b.z.toFixed(3)}`));
        assert.equal(cells.size, city.buildings.length);
        for (const b of city.buildings) {
            const d = city.districts[b.district];
            assert.ok(d && Math.abs(b.x - d.x) + b.w / 2 <= d.w / 2 + 1e-9 && Math.abs(b.z - d.z) + b.d / 2 <= d.d / 2 + 1e-9);
        }
        assert.ok(city.arcs.length > 0);
        for (const arc of city.arcs) {
            assert.notEqual(city.buildings[arc.from]?.district, city.buildings[arc.to]?.district);
        }
    });

    it('stands in with anonymous buildings for a folder with no files', () => {
        assert.ok(layoutCity([]).buildings.length > 0);
    });

    it('samples a big folder evenly', () => {
        assert.deepEqual(sampleEvenly([1, 2, 3, 4, 5], 3), [1, 3, 5]);
        assert.deepEqual(sampleEvenly([1, 2], 3), [1, 2]);
    });

    it('raises the file the progress names first, then the next in order up to the target', () => {
        const city = layoutCity(files);
        const named = city.buildings.findIndex((b) => b.name === 'api.ts');
        const first = buildingsToRaise(city, new Set(), 1, 'api.ts');
        assert.deepEqual(first, [named]);
        const next = buildingsToRaise(city, new Set(first), 3, null);
        assert.equal(next.length, 2);
        assert.ok(!next.includes(named));
        assert.deepEqual(buildingsToRaise(city, new Set([0, 1, 2, 3, 4, 5]), 6, 'api.ts'), []);
    });
});

describe('launch animation: camera and projection', () => {
    it('projects the city centre where the viewport says, and a point behind the camera nowhere', () => {
        const camera = cameraAt(0, 8);
        const view = { cx: 400, cy: 300, f: 500 };
        const centre = project(0, 0, 0, camera, view);
        assert.ok(centre);
        assert.ok(Math.abs(centre.x - 400) < 1e-6 && Math.abs(centre.y - 300) < 1e-6);
        const behind = project(Math.sin(camera.yaw) * camera.distance * 3, 0, Math.cos(camera.yaw) * camera.distance * 3, camera, view);
        assert.equal(behind, null);
        // Up is up on the screen, and the horizon is above the centre.
        const above = project(0, 2, 0, camera, view);
        assert.ok(above && above.y < 300);
        assert.ok(horizonY(camera, view) < 300);
    });

    it('orbits slowly, and stands still with reduced motion', () => {
        assert.notEqual(cameraAt(0, 8).yaw, cameraAt(MAX_DURATION_MS, 8).yaw);
        assert.deepEqual(cameraAt(0, 8, true), cameraAt(MAX_DURATION_MS, 8, true));
    });

    it('fits the whole city inside the box it is given', () => {
        const city = layoutCity(Array.from({ length: 120 }, (_, i) => `d${i % 5}/f${i}.ts`));
        const camera = cameraAt(3000, city.radius);
        const box = { left: 100, top: 200, right: 900, bottom: 600 };
        const view = fitViewport(city, camera, box);
        const tallest = Math.max(...city.buildings.map((b) => b.h));
        for (const b of city.buildings) {
            for (const y of [0, tallest]) {
                const p = project(b.x, y, b.z, camera, view);
                assert.ok(p && p.x >= box.left - 1 && p.x <= box.right + 1 && p.y >= box.top - 1 && p.y <= box.bottom + 1);
            }
        }
    });
});

describe('launch animation: colours from the tokens', () => {
    it('reads the forms the tokens use', () => {
        assert.deepEqual(parseColor('#2fb0ff'), { r: 47, g: 176, b: 255 });
        assert.deepEqual(parseColor(' #fff '), { r: 255, g: 255, b: 255 });
        assert.deepEqual(parseColor('rgb(1 2 3)'), { r: 1, g: 2, b: 3 });
        assert.deepEqual(parseColor('rgba(1, 2, 3, 0.5)'), { r: 1, g: 2, b: 3 });
        assert.equal(parseColor('var(--x)'), null);
    });
});
