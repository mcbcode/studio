const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '..', 'js', 'keyboard-shortcuts.js'), 'utf8');

class FakeClassList {
  constructor(owner) { this.owner = owner; this.values = new Set(); }
  add(value) { this.values.add(value); }
  remove(value) { this.values.delete(value); }
  contains(value) { return this.values.has(value); }
  toggle(value, force) {
    const enabled = force === undefined ? !this.values.has(value) : !!force;
    if (enabled) this.values.add(value); else this.values.delete(value);
    return enabled;
  }
}

class FakeElement {
  constructor(tagName = 'div') {
    this.tagName = tagName.toUpperCase();
    this.children = [];
    this.dataset = {};
    this.className = '';
    this.classList = new FakeClassList(this);
    this.listeners = {};
    this.attributes = {};
    this.textContent = '';
    this.disabled = false;
    this.parentNode = null;
  }
  appendChild(child) { child.parentNode = this; this.children.push(child); return child; }
  append(...children) { children.forEach(child => this.appendChild(child)); }
  replaceChildren(...children) { this.children = []; this.append(...children); }
  addEventListener(type, callback) { this.listeners[type] = callback; }
  setAttribute(name, value) { this.attributes[name] = value; }
  closest(selector) {
    if (selector.includes('[data-shortcut-set]') && this.dataset.shortcutSet) return this;
    if (selector.includes('[data-shortcut-reset]') && this.dataset.shortcutReset) return this;
    if (selector.includes('[data-shortcut-cancel]') && this.dataset.shortcutCancel) return this;
    if (selector.includes('.CodeMirror') && this.className.split(/\s+/).includes('CodeMirror')) return this;
    return this.parentNode?.closest(selector) || null;
  }
  querySelector(selector) {
    const matches = node => selector.startsWith('.')
      ? node.className.split(/\s+/).includes(selector.slice(1))
      : false;
    for (const child of this.children) {
      if (matches(child)) return child;
      const nested = child.querySelector(selector);
      if (nested) return nested;
    }
    return null;
  }
}

function bootManager() {
  const list = new FakeElement('div');
  const overlay = new FakeElement('div');
  const close = new FakeElement('button');
  const elements = { 'shortcuts-list': list, 'shortcuts-overlay': overlay, 'shortcuts-close': close };
  const windowListeners = {};
  const documentListeners = {};
  const stored = new Map();
  const window = {
    CodeMirror: { keyMap: { sublime: { name: 'sublime', 'Ctrl-D': 'selectNextOccurrence' }, default: { name: 'default' } } },
    addEventListener(type, callback) { windowListeners[type] = callback; },
    studioAdjustFontSize: delta => { window.fontSizeDelta = delta; },
    studioSetFontSize: size => { window.fontSize = size; }
  };
  const document = {
    hidden: false,
    getElementById: id => elements[id] || null,
    createElement: tag => new FakeElement(tag),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener(type, callback) { documentListeners[type] = callback; }
  };
  const localStorage = {
    getItem(key) { return stored.has(key) ? stored.get(key) : null; },
    setItem(key, value) { stored.set(key, String(value)); }
  };
  vm.runInNewContext(source, {
    window,
    document,
    navigator: { platform: 'Win32', userAgent: 'test browser' },
    localStorage,
    console,
    setTimeout,
    clearTimeout
  }, { filename: 'keyboard-shortcuts.js' });
  return { window, document, list, overlay, windowListeners, stored };
}

function rowFor(list, id) {
  return list.children.find(row => row.dataset.shortcutId === id);
}

function click(list, target) {
  list.listeners.click({ target });
}

function keydown(boot, code, key, target = new FakeElement()) {
  const event = {
    code, key, target, cancelable: true, repeat: false, isComposing: false,
    defaultPrevented: false, immediateStopped: false,
    preventDefault() { this.defaultPrevented = true; },
    stopImmediatePropagation() { this.immediateStopped = true; },
    stopPropagation() {}
  };
  boot.windowListeners.keydown(event);
  return event;
}

function keyup(boot, code, key, target = new FakeElement()) {
  const event = {
    code, key, target, cancelable: true, defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true; },
    stopImmediatePropagation() {}, stopPropagation() {}
  };
  boot.windowListeners.keyup(event);
  return event;
}

function wheel(boot, deltaY, target = new FakeElement(), modifiers = {}) {
  const event = {
    deltaY, target, cancelable: true, defaultPrevented: false, immediateStopped: false,
    ctrlKey: !!modifiers.ctrlKey, metaKey: !!modifiers.metaKey,
    altKey: !!modifiers.altKey, shiftKey: !!modifiers.shiftKey,
    preventDefault() { this.defaultPrevented = true; },
    stopImmediatePropagation() { this.immediateStopped = true; },
    stopPropagation() {}
  };
  boot.windowListeners.wheel(event);
  return event;
}

function legacyWheel(boot, type, values, target = new FakeElement()) {
  const event = {
    ...values, target, cancelable: true, defaultPrevented: false, immediateStopped: false,
    ctrlKey: !!values.ctrlKey, metaKey: !!values.metaKey,
    altKey: !!values.altKey, shiftKey: !!values.shiftKey,
    preventDefault() { this.defaultPrevented = true; },
    stopImmediatePropagation() { this.immediateStopped = true; },
    stopPropagation() {}
  };
  boot.windowListeners[type](event);
  return event;
}

test('shortcut capture records the physical left/right modifier and reset removes only that override', () => {
  const boot = bootManager();
  const list = boot.list;
  const captureButton = rowFor(list, 'font-size-reset').querySelector('.shortcut-bind');

  click(list, captureButton);
  const modifierEvent = keydown(boot, 'ControlRight', 'Control');
  const shortcutEvent = keydown(boot, 'KeyQ', 'q');
  assert.equal(modifierEvent.defaultPrevented, true);
  assert.equal(shortcutEvent.immediateStopped, true);

  let overrides = JSON.parse(boot.stored.get('mcbcode-studio.keyboard-shortcuts.v1'));
  assert.deepEqual(JSON.parse(JSON.stringify(overrides['font-size-reset'])), {
    code: 'KeyQ', modifiers: ['ControlRight']
  });

  click(list, rowFor(list, 'font-size-increase').querySelector('.shortcut-bind'));
  keydown(boot, 'ControlLeft', 'Control');
  keydown(boot, 'KeyQ', 'q');
  overrides = JSON.parse(boot.stored.get('mcbcode-studio.keyboard-shortcuts.v1'));
  assert.deepEqual(JSON.parse(JSON.stringify(overrides['font-size-increase'])), {
    code: 'KeyQ', modifiers: ['ControlLeft']
  });

  const resetButton = rowFor(list, 'font-size-reset').children[1].children[1];
  click(list, resetButton);
  overrides = JSON.parse(boot.stored.get('mcbcode-studio.keyboard-shortcuts.v1'));
  assert.equal(Object.hasOwn(overrides, 'font-size-reset'), false);
  assert.equal(Object.hasOwn(overrides, 'font-size-increase'), true);
});

test('font-size defaults handle ctrl-plus and ctrl-minus in the editor', () => {
  const boot = bootManager();
  const editor = new FakeElement('div');
  editor.className = 'CodeMirror';
  editor.CodeMirror = {};

  keydown(boot, 'ControlLeft', 'Control', editor);
  keydown(boot, 'ShiftLeft', 'Shift', editor);
  const plus = keydown(boot, 'Equal', '+', editor);
  assert.equal(plus.defaultPrevented, true);
  assert.equal(boot.window.fontSizeDelta, 1);

  keyup(boot, 'ShiftLeft', 'Shift', editor);
  keyup(boot, 'ControlLeft', 'Control', editor);
  keydown(boot, 'ControlLeft', 'Control', editor);
  const minus = keydown(boot, 'Minus', '-', editor);
  assert.equal(minus.defaultPrevented, true);
  assert.equal(boot.window.fontSizeDelta, -1);
});

test('alt plus mouse wheel changes editor font size and wheel gestures can be recorded without scrolling the dialog', async () => {
  const boot = bootManager();
  const editor = new FakeElement('div');
  editor.className = 'CodeMirror';
  editor.CodeMirror = {};

  keydown(boot, 'AltLeft', 'Alt', editor);
  const up = wheel(boot, -100, editor, { altKey: true });
  assert.equal(up.defaultPrevented, true);
  assert.equal(boot.window.fontSizeDelta, 1);
  keyup(boot, 'AltLeft', 'Alt', editor);

  keydown(boot, 'AltLeft', 'Alt', editor);
  const down = wheel(boot, 100, editor, { altKey: true });
  assert.equal(down.defaultPrevented, true);
  assert.equal(boot.window.fontSizeDelta, -1);
  keyup(boot, 'AltLeft', 'Alt', editor);

  click(boot.list, rowFor(boot.list, 'font-size-wheel-increase').querySelector('.shortcut-bind'));
  keydown(boot, 'AltRight', 'Alt');
  const captured = wheel(boot, 100, editor, { altKey: true });
  assert.equal(captured.immediateStopped, true);
  const trailing = wheel(boot, 100, editor, { altKey: true });
  assert.equal(trailing.defaultPrevented, true);
  const overrides = JSON.parse(boot.stored.get('mcbcode-studio.keyboard-shortcuts.v1'));
  assert.deepEqual(JSON.parse(JSON.stringify(overrides['font-size-wheel-increase'])), {
    type: 'wheel', direction: 'down', modifiers: ['AltRight']
  });

  await new Promise(resolve => setTimeout(resolve, 270));
  keyup(boot, 'AltRight', 'Alt', editor);
  keydown(boot, 'AltRight', 'Alt', editor);
  const remapped = wheel(boot, 100, editor, { altKey: true });
  assert.equal(remapped.defaultPrevented, true);
  assert.equal(boot.window.fontSizeDelta, 1);
});

test('legacy mouse-wheel event formats can be recorded and prevented', () => {
  for (const [type, values, direction] of [
    ['mousewheel', { wheelDelta: -120, altKey: true, ctrlKey: true }, 'down'],
    ['mousewheel', { wheelDeltaY: 120, altKey: true, ctrlKey: true }, 'up'],
    ['DOMMouseScroll', { detail: 3, altKey: true, ctrlKey: true }, 'down']
  ]) {
    const boot = bootManager();
    click(boot.list, rowFor(boot.list, 'font-size-wheel-increase').querySelector('.shortcut-bind'));
    const captured = legacyWheel(boot, type, values);
    assert.equal(captured.defaultPrevented, true);
    assert.equal(captured.immediateStopped, true);
    const overrides = JSON.parse(boot.stored.get('mcbcode-studio.keyboard-shortcuts.v1'));
    assert.deepEqual(JSON.parse(JSON.stringify(overrides['font-size-wheel-increase'])), {
      type: 'wheel', direction, modifiers: ['ControlLeft', 'AltLeft']
    });
  }
});

test('extension shortcuts are editable and dispatch their registered command', () => {
  const boot = bootManager();
  let invoked = 0;
  assert.equal(boot.window.studioRegisterExtensionShortcut('test.ext', 'test.ext.run', 'test', 'Ctrl+F9', () => { invoked++; }), true);
  const extRow = boot.list.children.find(row => row.dataset.shortcutId?.startsWith('extension:test.ext:'));
  assert.ok(extRow);
  assert.ok(extRow.querySelector('.shortcut-bind'));

  keydown(boot, 'ControlLeft', 'Control');
  const trigger = keydown(boot, 'F9', 'F9');
  assert.equal(trigger.defaultPrevented, true);
  assert.equal(invoked, 1);

  boot.window.studioUnregisterExtensionShortcut('test.ext', 'test.ext.run');
  assert.equal(rowFor(boot.list, extRow.dataset.shortcutId), undefined);
});
