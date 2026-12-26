const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { hideLocalPaths, localPathsOf, withoutLocalPaths } = require('../../out/core/common/localPaths.js');

/** #1232: an export says nothing of where the project is on the computer that made it. */

test('every way a file writes a path is replaced, and only whole paths', () => {
    const posix = [{ from: '/home/ana/work/shop', to: 'shop' }, { from: '/home/ana', to: '~' }];
    const clean = (text) => withoutLocalPaths(text, posix);
    assert.equal(clean('{"filePath":"/home/ana/work/shop/src/a.py","root":"/home/ana/work/shop"}'), '{"filePath":"shop/src/a.py","root":"shop"}');
    assert.equal(clean('"/home/ana/work/shop-old/a.py"'), '"~/work/shop-old/a.py"', 'a neighbour is another folder');
    assert.equal(clean('"file:///home/ana/work/shop/a.py"'), '"file://shop/a.py"');
    assert.equal(clean('"seen in\\n/home/ana/work/shop/a.py"'), '"seen in\\nshop/a.py"');
    assert.equal(clean('"docs/home/ana/work/shop"'), '"docs/home/ana/work/shop"', 'part of a longer path stays');
    assert.equal(withoutLocalPaths('"src/root/a.py /root/x"', [{ from: '/root', to: '~' }]), '"src/root/a.py ~/x"');

    const windows = [{ from: 'C:\\Users\\José María\\shop', to: 'shop' }, { from: 'C:\\Users\\José María', to: '~' }];
    for (const written of ['C:\\Users\\José María\\shop\\a.py', 'c:/Users/José María/shop/a.py', 'C:\\\\Users\\\\José María\\\\shop\\\\a.py', 'C:\\\\Users\\\\Jos\\u00e9 Mar\\u00eda\\\\shop\\\\a.py', 'file:///c%3A/Users/Jos%C3%A9%20Mar%C3%ADa/shop/a.py']) {
        const after = withoutLocalPaths(`"${written}"`, windows);
        assert.match(after, /^"(file:\/\/\/)?shop(\\\\|\\|\/)a\.py"$/, written);
    }
});

test('a quote in a folder name does not keep the path in the JSON of an export', () => {
    const replacements = [{ from: '/home/ana/the "new" shop', to: 'the "new" shop' }];
    const row = JSON.stringify({ filePath: '/home/ana/the "new" shop/a.py' });
    assert.deepEqual(JSON.parse(withoutLocalPaths(row, replacements)), { filePath: 'the "new" shop/a.py' });
});

test('the project, its repository and the home folder, the longest first', () => {
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-export-paths-')));
    try {
        const repository = path.join(base, 'shop');
        fs.mkdirSync(path.join(repository, '.git'), { recursive: true });
        fs.mkdirSync(path.join(repository, 'api'));
        // Windows adds each path without its drive letter: the last test of this file.
        const whole = (...target) => localPathsOf(...target).filter(({ anyCase }) => !anyCase);
        assert.deepEqual(whole(path.join(repository, 'api'), 'directory', base), [
            { from: path.join(repository, 'api'), to: 'shop/api' }, { from: repository, to: 'shop' }, { from: base, to: '~' },
        ]);
        assert.deepEqual(whole(path.join(repository, 'main.py'), 'file', base), [{ from: repository, to: 'shop' }, { from: base, to: '~' }]);
    } finally {
        fs.rmSync(base, { recursive: true, force: true });
    }
});

test('every dataset of the package changes the same way, so the scene still joins them', async () => {
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codexr-export-paths-')));
    try {
        const project = path.join(base, 'shop');
        const staging = path.join(base, 'staging');
        fs.mkdirSync(project);
        fs.mkdirSync(path.join(staging, 'git-revisions'), { recursive: true });
        const record = [{ filePath: path.join(project, 'src', 'a.py') }];
        fs.writeFileSync(path.join(staging, 'data.json'), JSON.stringify(record));
        fs.writeFileSync(path.join(staging, 'git-revisions', 'working-copy.json'), JSON.stringify(record, null, 2));
        fs.writeFileSync(path.join(staging, 'other.json'), '{"a":1}');
        assert.equal(await hideLocalPaths(staging, { targetPath: project, targetType: 'directory' }), 2);
        const [data, working] = ['data.json', path.join('git-revisions', 'working-copy.json')].map((file) => fs.readFileSync(path.join(staging, file), 'utf8'));
        assert.deepEqual(JSON.parse(data), [{ filePath: path.join('shop', 'src', 'a.py') }]);
        assert.deepEqual(JSON.parse(working), JSON.parse(data));
    } finally {
        fs.rmSync(base, { recursive: true, force: true });
    }
});

test('on Windows the paths of the datasets, which have no drive letter, are replaced too', () => {
    const replacements = localPathsOf('C:\\Users\\José María\\shop\\api', 'directory', 'C:\\Users\\José María', path.win32);
    const clean = (text) => withoutLocalPaths(text, replacements);
    // What normalize_path_for_babia and buildBabiaStyleFilePath write.
    assert.equal(clean('{"filePath":"/Users/José María/shop/api/src/a.py"}'), '{"filePath":"api/src/a.py"}');
    assert.equal(clean('{"filePath":"/users/josé maría/other/a.py"}'), '{"filePath":"~/other/a.py"}');
    assert.equal(clean('{"root":"C:\\\\Users\\\\José María\\\\shop\\\\api"}'), '{"root":"api"}');
    // A share loses one of its two slashes in the same step.
    const share = localPathsOf('\\\\server\\ana\\shop', 'directory', 'C:\\Users\\Ana', path.win32);
    assert.equal(withoutLocalPaths('"/server/ana/shop/a.py"', share), '"shop/a.py"');
    // A folder at the root of a drive says nothing about the person, and `/assets` is also an address of the page.
    assert.equal(withoutLocalPaths('src="/assets/a.js"', localPathsOf('D:\\assets', 'directory', 'C:\\Users\\Ana', path.win32)), 'src="/assets/a.js"');
});
