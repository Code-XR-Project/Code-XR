/**
 * #949 (M9): elements picked in the local preview, the shared core
 * (core/agent-prompts/pageElements.ts and pagePicker.ts). The Code-XR IDE
 * tests its chips, the agent's prompt block and the preview tab on top of these.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const elements = require('../../out/core/agent-prompts/pageElements.js');
const { installPagePicker, pagePickerScript } = require('../../out/core/agent-prompts/pagePicker.js');

test('a preview shows pages on this computer only, any port', () => {
    for (const url of ['http://localhost:5173/', 'http://127.0.0.1/', 'https://[::1]:8443/app?x=1', 'http://localhost:3000/a#b']) {
        assert.equal(elements.isLocalPreviewUrl(url), true, url);
    }
    for (const url of ['http://example.org:5173/', 'http://localhost.evil.test/', 'http://user:pw@localhost:3000/', 'http://10.0.0.2/', 'file:///etc/passwd', 'ftp://localhost/', 'javascript:alert(1)', 'nonsense']) {
        assert.equal(elements.isLocalPreviewUrl(url), false, url);
    }
});

test('the address bar completes a port or a host and refuses other hosts', () => {
    assert.deepEqual(elements.normalizePreviewAddress('5173'), { ok: true, url: 'http://localhost:5173/' });
    assert.deepEqual(elements.normalizePreviewAddress(':3000/admin'), { ok: true, url: 'http://localhost:3000/admin' });
    assert.deepEqual(elements.normalizePreviewAddress(' 127.0.0.1:8000/x?y=1 '), { ok: true, url: 'http://127.0.0.1:8000/x?y=1' });
    assert.deepEqual(elements.normalizePreviewAddress('https://[::1]:8443'), { ok: true, url: 'https://[::1]:8443/' });
    assert.deepEqual(elements.normalizePreviewAddress(''), { ok: false, problem: 'empty' });
    assert.deepEqual(elements.normalizePreviewAddress('example.org'), { ok: false, problem: 'not-local' });
    assert.deepEqual(elements.normalizePreviewAddress('file:///etc/passwd'), { ok: false, problem: 'not-local' });
    assert.deepEqual(elements.normalizePreviewAddress('http://[bad'), { ok: false, problem: 'invalid' });
});

test('dev-server addresses are found in terminal output, newest first, once per origin', () => {
    const output = [
        '\u001b[32m  VITE v6.0.0  ready in 300 ms\u001b[0m',
        '  \u279c  Local:   \u001b[36mhttp://localhost:5173/\u001b[0m',
        '  \u279c  Network: http://192.168.1.4:5173/',
        'Server listening on port 8080',
        'Serving HTTP on 0.0.0.0 port 8000 (http://0.0.0.0:8000/) ...',
        'again http://localhost:5173/',
    ].join('\n');
    assert.deepEqual(elements.detectDevServerUrls(output), ['http://localhost:5173/', 'http://localhost:8000/', 'http://localhost:8080/']);
    assert.deepEqual(elements.detectDevServerUrls('nothing here, see https://example.org:443/'), []);
});

const picked = {
    url: 'http://localhost:5173/settings',
    selector: '#app > form > button.primary:nth-of-type(2)',
    tag: 'BUTTON',
    text: '  Save\n changes ',
    attributes: ['class=primary', 'type=submit', 'not an attribute', 42],
    box: { x: 10.4, y: 20.6, width: 120, height: 32 },
    viewport: { width: 1280, height: 800 },
};

test('a picked element is checked and cleaned', () => {
    const input = elements.toPageElementInput(picked);
    assert.deepEqual(input, {
        url: 'http://localhost:5173/settings', selector: '#app > form > button.primary:nth-of-type(2)', tag: 'button', text: 'Save changes',
        attributes: ['class=primary', 'type=submit'], box: { x: 10, y: 21, width: 120, height: 32 }, viewport: { width: 1280, height: 800 },
    });
    assert.equal(elements.toPageElementInput(null), null);
    assert.equal(elements.toPageElementInput({ ...picked, url: 'http://example.org/' }), null);
    assert.equal(elements.toPageElementInput({ ...picked, tag: 'b r' }), null);
    assert.equal(elements.toPageElementInput({ ...picked, selector: '' }), null);
    assert.equal(elements.toPageElementInput({ ...picked, box: { x: 'a' } }), null);
    assert.equal(elements.toPageElementInput({ ...picked, text: 'a\0b' }), null);
    assert.equal(elements.toPageElementInput({ ...picked, text: 'x'.repeat(1000) }).text.length, elements.PAGE_ELEMENT_MAX_TEXT);
});

test('the label and the prompt name the element, its page, text, attributes and box', () => {
    const input = elements.toPageElementInput(picked);
    assert.equal(elements.pageElementLabel(input), 'Element: button.primary:nth-of-type(2)');
    assert.equal(elements.pageElementLabel({ tag: 'div', selector: '#hero' }), 'Element: div #hero');
    assert.equal(elements.pageElementPage(input.url), 'localhost:5173/settings');
    const prompt = elements.pageElementsPrompt([input], [true]);
    assert.match(prompt, /^Element the person picked in the running page of this project/);
    assert.match(prompt, /1\. `<button>` at `#app > form > button\.primary:nth-of-type\(2\)`\n {3}Page: http:\/\/localhost:5173\/settings\n {3}Text: "Save changes"\n {3}Attributes: class=primary; type=submit\n {3}Box: 120x32 px at \(10, 21\) in a 1280x800 viewport\n {3}Screenshot: attached/);
    const two = elements.pageElementsPrompt([input, { ...input, text: '' }]);
    assert.match(two, /^Elements the person picked .*\(2,/);
    assert.match(two, /2\. [^\n]+\n[^\n]+\n {3}Text: \(none\)/);
    assert.doesNotMatch(two, /Screenshot/);
    assert.equal(elements.pageElementsPrompt([]), '');
});

/** A small DOM: enough for the picker (tags, ids, classes, siblings, boxes, events). */
function fakeDom() {
    class Element {
        constructor(tag, attrs = {}, text = '') {
            this.tagName = tag.toUpperCase();
            this.attrs = { ...attrs };
            this.children = [];
            this.parentElement = null;
            this.ownText = text;
            this.style = { cssText: '', cursor: '' };
            this.rect = { left: 0, top: 0, width: 10, height: 10, bottom: 10 };
        }
        get id() { return this.attrs.id ?? ''; }
        get classList() { return (this.attrs.class ?? '').split(/\s+/).filter(Boolean); }
        get textContent() { return this.ownText + this.children.map((child) => child.textContent).join(''); }
        set textContent(value) { this.ownText = value; this.children = []; }
        get innerText() { return this.textContent; }
        getAttribute(name) { return name in this.attrs ? this.attrs[name] : null; }
        setAttribute(name, value) { this.attrs[name] = value; }
        getBoundingClientRect() { return this.rect; }
        append(...nodes) { for (const node of nodes) { node.parentElement = this; this.children.push(node); } }
        remove() { if (this.parentElement) { this.parentElement.children = this.parentElement.children.filter((child) => child !== this); this.parentElement = null; } }
        all() { return [this, ...this.children.flatMap((child) => child.all())]; }
    }
    const html = new Element('html');
    const body = new Element('body');
    html.append(body);
    const listeners = new Map();
    const document = {
        documentElement: html, body,
        createElement: (tag) => new Element(tag),
        querySelectorAll: (selector) => {
            const id = /^#(.+)$/.exec(selector)?.[1];
            return html.all().filter((node) => node.id === id);
        },
    };
    const win = {
        document, Element, innerWidth: 1280, innerHeight: 800, location: { href: 'http://localhost:5173/settings' },
        addEventListener: (type, listener) => listeners.set(type, [...(listeners.get(type) ?? []), listener]),
    };
    const fire = (type, target, extra = {}) => {
        const event = { type, target, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, stopImmediatePropagation() {}, ...extra };
        for (const listener of listeners.get(type) ?? []) { listener(event); }
        return event;
    };
    return { win, Element, body, fire };
}

test('the picker outlines the element under the pointer, picks it on click and disarms', () => {
    const { win, Element, body, fire } = fakeDom();
    const app = new Element('div', { id: 'app' });
    const form = new Element('form', { class: 'settings css-1a2b3c4' });
    const first = new Element('button', { class: 'ghost' }, 'Cancel');
    const save = new Element('button', { class: 'primary', type: 'submit' }, '  Save changes ');
    save.rect = { left: 10, top: 20, width: 120, height: 32, bottom: 52 };
    body.append(app);
    app.append(form);
    form.append(first, save);
    const sent = [];
    const picker = installPagePicker(win, (message) => sent.push(message));
    assert.equal(fire('click', save).defaultPrevented, false, 'disarmed, the page keeps its clicks');
    picker.arm();
    assert.equal(picker.isArmed(), true);
    assert.equal(win.document.documentElement.style.cursor, 'crosshair');
    fire('mousemove', save);
    const outline = body.children.find((child) => child.attrs['data-codexr-picker'] === 'outline');
    assert.match(outline.style.cssText, /left:10px;top:20px;width:120px;height:32px/);
    assert.equal(fire('mousedown', save).defaultPrevented, true);
    assert.equal(fire('click', save).defaultPrevented, true);
    assert.equal(picker.isArmed(), false);
    assert.equal(body.children.some((child) => child.attrs['data-codexr-picker']), false, 'the outline left the page');
    assert.equal(sent.length, 1);
    const element = elements.toPageElementInput(sent[0].element);
    assert.equal(sent[0].type, 'pick');
    assert.equal(element.selector, '#app > form.settings > button.primary:nth-of-type(2)', 'anchored on the id, the hashed class left out');
    assert.equal(element.text, 'Save changes');
    assert.deepEqual(element.attributes, ['class=primary', 'type=submit']);
    assert.deepEqual(element.box, { x: 10, y: 20, width: 120, height: 32 });

    picker.arm();
    fire('keydown', save, { key: 'Escape' });
    assert.deepEqual(sent[1], { type: 'cancel' });
    assert.equal(picker.isArmed(), false);
});

test('the picker script installs itself once, in the top frame, and delivers through the host function', () => {
    const { win, body, fire, Element } = fakeDom();
    const link = new Element('a', { href: '/docs' }, 'Docs');
    body.append(link);
    win.top = win;
    win.window = win;
    const sent = [];
    win.deliver = (message) => sent.push(message);
    const script = pagePickerScript('(message) => window.deliver(message)');
    vm.runInNewContext(script, win);
    vm.runInNewContext(script, win);
    win.__codexrPagePicker.arm();
    fire('click', link);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].element.selector, 'body > a');
    assert.throws(() => pagePickerScript('x', 'bad name'));
});
