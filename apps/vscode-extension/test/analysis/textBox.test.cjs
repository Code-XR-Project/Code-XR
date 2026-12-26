'use strict';

/** The box of the page to write in (common runtime, textBox): which keys send and which do not. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { installCommonRuntime } = require('../helpers/runtimeAssembly.cjs');

function element(tag) {
    return {
        tag, style: {}, children: [], listeners: {}, parentNode: null,
        setAttribute() {}, focus() {},
        addEventListener(type, handler) { this.listeners[type] = handler; },
        append(...nodes) { nodes.forEach((node) => this.appendChild(node)); },
        appendChild(node) { node.parentNode = this; this.children.push(node); },
        removeChild(node) { this.children = this.children.filter((child) => child !== node); },
    };
}

function open(options = {}) {
    const body = element('body');
    const sandbox = { console, document: { body, createElement: element, getElementById: (id) => body.children.find((node) => node.id === id) || null } };
    sandbox.window = sandbox;
    installCommonRuntime(sandbox);
    const sent = [];
    const box = sandbox.CodeXRCommonRuntime.openTextBox({ id: 'box', title: 'T', submit: 'Send', cancel: 'Cancel', value: 'hello', onSubmit: (text) => { sent.push(text); }, ...options });
    const all = (node) => [node, ...node.children.flatMap(all)];
    const part = (tag, text) => all(box).find((node) => node.tag === tag && (!text || node.textContent === text));
    const press = (target, key, extra = {}) => {
        let kept = true;
        box.listeners.keydown({ key, target, stopPropagation() {}, preventDefault() { kept = false; }, ...extra });
        return kept;
    };
    return { sent, part, press, isOpen: () => body.children.length === 1 };
}

test('Enter in the field sends what is written', () => {
    const { sent, part, press, isOpen } = open();
    press(part('input'), 'Enter');
    assert.deepEqual(sent, ['hello']);
    assert.equal(isOpen(), false);
});

test('Enter on Cancel is left to the button: nothing is sent', () => {
    const { sent, part, press } = open();
    assert.equal(press(part('button', 'Cancel'), 'Enter'), true, 'the browser turns it into a click');
    assert.deepEqual(sent, []);
});

test('Enter and Escape of an input method (Japanese, Chinese) neither send nor close', () => {
    const { sent, part, press, isOpen } = open();
    press(part('input'), 'Enter', { isComposing: true });
    press(part('input'), 'Enter', { keyCode: 229 });
    press(part('input'), 'Escape', { isComposing: true });
    assert.deepEqual(sent, []);
    assert.equal(isOpen(), true);
});

test('with several lines only Ctrl or Cmd and Enter send', () => {
    const { sent, part, press } = open({ lines: 3 });
    assert.equal(press(part('textarea'), 'Enter'), true, 'a new line');
    press(part('textarea'), 'Enter', { ctrlKey: true });
    assert.deepEqual(sent, ['hello']);
});
