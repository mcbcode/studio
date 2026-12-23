// Central, device-local shortcut settings for Studio and CodeMirror.
(() => {
  const STORAGE_KEY = 'mcbcode-studio.keyboard-shortcuts.v1';
  const MODIFIER_CODES = new Set([
    'ControlLeft', 'ControlRight', 'MetaLeft', 'MetaRight',
    'AltLeft', 'AltRight', 'ShiftLeft', 'ShiftRight'
  ]);
  const MODIFIER_ORDER = ['ControlLeft', 'ControlRight', 'MetaLeft', 'MetaRight', 'AltLeft', 'AltRight', 'ShiftLeft', 'ShiftRight'];
  const isMac = /mac/i.test(`${navigator.platform || ''} ${navigator.userAgent || ''}`);
  const primaryModifier = isMac ? 'MetaLeft' : 'ControlLeft';
  const definitions = [];
  const byId = new Map();
  const extensionDefinitions = new Map();
  const keymapHandlers = new Map();
  const pressedModifiers = new Set();
  let captureId = null;
  let captureMessage = '';
  let codeMirrorKeyMap = null;
  let wheelSequenceSuppressed = false;
  let wheelSequenceTimer = null;

  function extendWheelSequenceSuppression() {
    wheelSequenceSuppressed = true;
    clearTimeout(wheelSequenceTimer);
    wheelSequenceTimer = setTimeout(() => {
      wheelSequenceSuppressed = false;
      wheelSequenceTimer = null;
    }, 250);
  }

  function normalizeBinding(value) {
    if (!value || typeof value !== 'object') return null;
    const type = value.type === 'wheel' ? 'wheel' : 'key';
    if (type === 'wheel' && !['up', 'down'].includes(value.direction)) return null;
    if (type === 'key' && (typeof value.code !== 'string' || !value.code)) return null;
    const modifiers = [...new Set(Array.isArray(value.modifiers) ? value.modifiers.filter(code => MODIFIER_CODES.has(code)) : [])]
      .sort((a, b) => MODIFIER_ORDER.indexOf(a) - MODIFIER_ORDER.indexOf(b));
    return type === 'wheel' ? { type, direction: value.direction, modifiers } : { code: value.code, modifiers };
  }

  function key(code, ...modifiers) {
    return normalizeBinding({ code, modifiers });
  }

  function readOverrides() {
    try {
      const value = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
      if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
      return Object.fromEntries(Object.entries(value).map(([id, binding]) => [id, normalizeBinding(binding)]).filter(([, binding]) => binding));
    } catch (_) { return {}; }
  }

  const overrides = readOverrides();

  function signature(binding) {
    const input = binding.type === 'wheel' ? `wheel:${binding.direction}` : `key:${binding.code}`;
    return `${input}|${(binding.modifiers || []).join(',')}`;
  }

  function currentBinding(definition) {
    return overrides[definition.id] || definition.defaultBinding;
  }

  function saveOverrides() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(overrides)); }
    catch (error) { console.warn('Could not save Studio keyboard shortcuts:', error); }
  }

  function codeForKeyName(name) {
    const special = {
      ' ': 'Space', Space: 'Space', Spacebar: 'Space', Esc: 'Escape', Escape: 'Escape',
      Up: 'ArrowUp', Down: 'ArrowDown', Left: 'ArrowLeft', Right: 'ArrowRight',
      Del: 'Delete', Delete: 'Delete', Ins: 'Insert', Insert: 'Insert',
      PageUp: 'PageUp', PageDown: 'PageDown', Home: 'Home', End: 'End',
      Backspace: 'Backspace', Enter: 'Enter', Tab: 'Tab', CapsLock: 'CapsLock',
      Equal: 'Equal', Minus: 'Minus', Comma: 'Comma', Period: 'Period',
      Slash: 'Slash', Backslash: 'Backslash', Semicolon: 'Semicolon', Quote: 'Quote',
      BracketLeft: 'BracketLeft', BracketRight: 'BracketRight', Backquote: 'Backquote',
      Plus: 'Equal', Add: 'NumpadAdd', Subtract: 'NumpadSubtract'
    };
    if (special[name]) return special[name];
    if (/^[a-z]$/i.test(name)) return `Key${name.toUpperCase()}`;
    if (/^[0-9]$/.test(name)) return `Digit${name}`;
    const punctuation = { '=': 'Equal', '-': 'Minus', '+': 'Equal', '_': 'Minus', ',': 'Comma', '.': 'Period', '/': 'Slash', '?': 'Slash', ';': 'Semicolon', ':': 'Semicolon', "'": 'Quote', '"': 'Quote', '[': 'BracketLeft', '{': 'BracketLeft', ']': 'BracketRight', '}': 'BracketRight', '\\': 'Backslash', '|': 'Backslash', '`': 'Backquote', '~': 'Backquote' };
    if (punctuation[name]) return punctuation[name];
    if (/^F([1-9]|1[0-2])$/i.test(name)) return name.toUpperCase();
    if (/^Numpad/.test(name)) return name;
    return null;
  }

  function bindingFromCodeMirrorKey(keyName) {
    if (typeof keyName !== 'string' || keyName.includes(' ')) return null;
    const parts = keyName.split('-');
    const modifiers = [];
    const modifierNames = { Ctrl: 'ControlLeft', Control: 'ControlLeft', Cmd: 'MetaLeft', Meta: 'MetaLeft', Alt: 'AltLeft', Option: 'AltLeft', Shift: 'ShiftLeft' };
    while (parts.length > 1 && modifierNames[parts[0]]) modifiers.push(modifierNames[parts.shift()]);
    const mainName = parts.join('-');
    if (!mainName) return null;
    const code = codeForKeyName(mainName);
    if (!code) return null;
    if (mainName === '+' || mainName === '_' || mainName === '?' || mainName === ':' || mainName === '"' || mainName === '{' || mainName === '}' || mainName === '|') modifiers.push('ShiftLeft');
    return normalizeBinding({ code, modifiers });
  }

  function bindingFromExtensionKey(value) {
    if (typeof value !== 'string') return null;
    const parts = value.split('+').map(part => part.trim()).filter(Boolean);
    if (!parts.length) return null;
    const modifierNames = { ctrl: 'ControlLeft', control: 'ControlLeft', cmd: 'MetaLeft', meta: 'MetaLeft', alt: 'AltLeft', option: 'AltLeft', shift: 'ShiftLeft' };
    const modifiers = [];
    while (parts.length > 1 && modifierNames[parts[0].toLowerCase()]) modifiers.push(modifierNames[parts.shift().toLowerCase()]);
    const code = codeForKeyName(parts.join('+'));
    return code ? normalizeBinding({ code, modifiers }) : null;
  }

  const definitionsBase = [
    { id: 'quick-open', label: 'Quick Open', group: 'studio', defaultBinding: key('KeyP', primaryModifier), action: 'quick-open', scope: 'global' },
    { id: 'command-palette', label: 'Command Palette', group: 'studio', defaultBinding: key('KeyP', primaryModifier, 'ShiftLeft'), action: 'command-palette', scope: 'global' },
    { id: 'save-file', label: 'Save active file', group: 'studio', defaultBinding: key('KeyS', primaryModifier), action: 'save-file', scope: 'editor' },
    { id: 'find', label: 'Find', group: 'studio', defaultBinding: key('KeyF', primaryModifier), action: 'find', scope: 'editor' },
    { id: 'find-replace', label: 'Find and replace', group: 'studio', defaultBinding: isMac ? key('KeyF', 'MetaLeft', 'AltLeft') : key('KeyH', 'ControlLeft'), action: 'find-replace', scope: 'editor' },
    { id: 'next-tab', label: 'Next tab', group: 'studio', defaultBinding: key('Tab', 'ControlLeft'), action: 'next-tab', scope: 'global' },
    { id: 'previous-tab', label: 'Previous tab', group: 'studio', defaultBinding: key('Tab', 'ControlLeft', 'ShiftLeft'), action: 'previous-tab', scope: 'global' },
    { id: 'close-tab', label: 'Close active tab', group: 'studio', defaultBinding: key('KeyW', primaryModifier), action: 'close-tab', scope: 'contextual', when: event => !!event.target.closest?.('.CodeMirror, #tab-bar .tab, #open-files-list .file-item') },
    { id: 'rename-item', label: 'Rename focused item', group: 'studio', defaultBinding: key('F2'), action: 'rename-item', scope: 'contextual', when: event => !!event.target.closest?.('.CodeMirror, #sidebar-content .tree-row, #open-files-list .file-item, #tab-bar .tab') },
    { id: 'delete-item', label: 'Delete focused item or close focused tab', group: 'studio', defaultBinding: key('Delete'), action: 'delete-item', scope: 'contextual', when: event => !!event.target.closest?.('#sidebar-content .tree-row, #open-files-list .file-item') },
    { id: 'go-to-line', label: 'Go to line', group: 'editor', defaultBinding: key('KeyG', primaryModifier), action: 'goToLine', scope: 'editor' },
    { id: 'toggle-word-wrap', label: 'Toggle word wrap', group: 'editor', defaultBinding: key('KeyZ', 'AltLeft'), action: 'toggleWrap', scope: 'editor' },
    { id: 'move-line-up', label: 'Move line up', group: 'editor', defaultBinding: key('ArrowUp', 'AltLeft'), action: 'moveLineUp', scope: 'editor' },
    { id: 'move-line-down', label: 'Move line down', group: 'editor', defaultBinding: key('ArrowDown', 'AltLeft'), action: 'moveLineDown', scope: 'editor' },
    { id: 'duplicate-line', label: 'Duplicate line', group: 'editor', defaultBinding: key('ArrowDown', 'AltLeft', 'ShiftLeft'), action: 'duplicateLine', scope: 'editor' },
    { id: 'toggle-comment', label: 'Toggle line comment', group: 'editor', defaultBinding: key('Slash', primaryModifier), action: 'toggleComment', scope: 'editor' },
    { id: 'font-size-increase', label: 'Increase font size', group: 'editor', defaultBinding: key('Equal', 'ControlLeft', 'ShiftLeft'), action: 'font-size-increase', scope: 'editor' },
    { id: 'font-size-decrease', label: 'Decrease font size', group: 'editor', defaultBinding: key('Minus', 'ControlLeft'), action: 'font-size-decrease', scope: 'editor' },
    { id: 'font-size-wheel-increase', label: 'Increase font size with mouse wheel', group: 'editor', defaultBinding: normalizeBinding({ type: 'wheel', direction: 'up', modifiers: ['AltLeft'] }), action: 'font-size-increase', scope: 'editor' },
    { id: 'font-size-wheel-decrease', label: 'Decrease font size with mouse wheel', group: 'editor', defaultBinding: normalizeBinding({ type: 'wheel', direction: 'down', modifiers: ['AltLeft'] }), action: 'font-size-decrease', scope: 'editor' },
    { id: 'font-size-reset', label: 'Reset font size', group: 'editor', defaultBinding: key('Digit0', 'ControlLeft'), action: 'font-size-reset', scope: 'editor' },
    { id: 'bedrock-complete', label: 'Bedrock code completion', group: 'editor', defaultBinding: key('Space', primaryModifier), action: 'bedrock-complete', scope: 'editor' },
    { id: 'bedrock-signature', label: 'Bedrock signature help', group: 'editor', defaultBinding: key('Space', primaryModifier, 'ShiftLeft'), action: 'bedrock-signature', scope: 'editor' }
  ];

  function humanize(value) {
    return String(value || 'editor command')
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .replace(/[-_]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  function addDefinition(definition) {
    if (!definition || byId.has(definition.id)) return;
    definitions.push(definition);
    byId.set(definition.id, definition);
  }

  definitionsBase.forEach(addDefinition);

  function collectKeymap(mapName, seen = new Set(), result = new Map()) {
    if (!window.CodeMirror?.keyMap) return result;
    const map = typeof mapName === 'string' ? window.CodeMirror.keyMap[mapName] : mapName;
    if (!map || typeof map !== 'object' || seen.has(map)) return result;
    seen.add(map);
    Object.keys(map).forEach(name => {
      if (['name', 'fallthrough', 'nofallthrough', 'disableInput', 'attach', 'detach'].includes(name)) return;
      if (!result.has(name) && (typeof map[name] === 'string' || typeof map[name] === 'function')) result.set(name, map[name]);
    });
    const next = Array.isArray(map.fallthrough) ? map.fallthrough : map.fallthrough ? [map.fallthrough] : [];
    next.forEach(name => collectKeymap(name, seen, result));
    return result;
  }

  const originalEditorKeymap = collectKeymap('sublime');
  for (const [cmKey, handler] of originalEditorKeymap) {
    const defaultBinding = bindingFromCodeMirrorKey(cmKey);
    if (!defaultBinding) continue;
    const existing = definitions.find(definition => signature(definition.defaultBinding) === signature(defaultBinding));
    if (existing) {
      if (!existing.cmHandler) existing.cmHandler = handler;
      continue;
    }
    const command = typeof handler === 'string' ? humanize(handler) : humanize(handler.name || cmKey);
    const definition = {
      id: `codemirror:${cmKey}`,
      label: `CodeMirror: ${command}`,
      group: 'editor',
      defaultBinding,
      cmKey,
      cmHandler: handler,
      scope: 'editor',
      action: 'codemirror'
    };
    addDefinition(definition);
  }

  // Prevent CodeMirror from silently continuing to use the default key when the user remaps it.
  if (window.CodeMirror?.keyMap) {
    codeMirrorKeyMap = Object.create(null);
    codeMirrorKeyMap.name = 'studio-shortcut-managed';
    codeMirrorKeyMap.fallthrough = 'default';
    for (const cmKey of originalEditorKeymap.keys()) codeMirrorKeyMap[cmKey] = () => {};
  }
  window.studioEditorManagedKeyMap = codeMirrorKeyMap || 'sublime';

  function allDefinitions() {
    return [...definitions, ...extensionDefinitions.values()];
  }

  function displayCode(code, binding) {
    if (code.startsWith('Key')) return code.slice(3).toLowerCase();
    if (code.startsWith('Digit')) return code.slice(5);
    if (/^F(?:[1-9]|1[0-2])$/.test(code)) return code.toLowerCase();
    const names = {
      ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right',
      Escape: 'esc', Space: 'space', Enter: 'enter', Tab: 'tab', Backspace: 'backspace', Delete: 'delete',
      Home: 'home', End: 'end', PageUp: 'page up', PageDown: 'page down', Insert: 'insert',
      Equal: binding.modifiers.includes('ShiftLeft') || binding.modifiers.includes('ShiftRight') ? '+' : '=',
      Minus: binding.modifiers.includes('ShiftLeft') || binding.modifiers.includes('ShiftRight') ? '_' : '-',
      Slash: binding.modifiers.includes('ShiftLeft') || binding.modifiers.includes('ShiftRight') ? '?' : '/',
      Comma: ',', Period: '.', Semicolon: ';', Quote: "'", BracketLeft: '[', BracketRight: ']', Backslash: '\\', Backquote: '`',
      NumpadAdd: 'numpad +', NumpadSubtract: 'numpad -', NumpadEnter: 'numpad enter'
    };
    return names[code] || code.toLowerCase();
  }

  function displayBinding(binding) {
    if (!binding) return 'unassigned';
    const labels = {
      ControlLeft: 'left ctrl', ControlRight: 'right ctrl', MetaLeft: 'left cmd', MetaRight: 'right cmd',
      AltLeft: 'left alt', AltRight: 'right alt', ShiftLeft: 'left shift', ShiftRight: 'right shift'
    };
    const parts = binding.modifiers.map(code => labels[code] || code.toLowerCase());
    parts.push(binding.type === 'wheel' ? `scroll ${binding.direction}` : displayCode(binding.code, binding));
    return parts.join(' + ');
  }

  function findConflict(id, binding) {
    const wanted = signature(binding);
    return allDefinitions().find(definition => definition.id !== id && signature(currentBinding(definition)) === wanted) || null;
  }

  const list = document.getElementById('shortcuts-list');
  const hint = document.getElementById('shortcut-capture-note');

  function render() {
    if (!list) return;
    list.replaceChildren();
    let lastGroup = '';
    allDefinitions().forEach(definition => {
      if (definition.group !== lastGroup) {
        lastGroup = definition.group;
        const heading = document.createElement('div');
        heading.className = 'shortcut-section-title';
        heading.textContent = definition.group === 'studio' ? 'studio actions' : definition.group === 'extension' ? 'extension actions' : 'editor actions';
        list.appendChild(heading);
      }
      const row = document.createElement('div');
      row.className = 'shortcut-row';
      row.dataset.shortcutId = definition.id;
      const label = document.createElement('span');
      label.className = 'shortcut-label';
      label.textContent = definition.label;
      const controls = document.createElement('div');
      controls.className = 'shortcut-controls';
      const bindingButton = document.createElement('button');
      bindingButton.type = 'button';
      bindingButton.className = 'shortcut-bind';
      bindingButton.dataset.shortcutSet = definition.id;
      bindingButton.textContent = captureId === definition.id ? 'press a shortcut…' : displayBinding(currentBinding(definition));
      bindingButton.setAttribute('aria-label', `change shortcut for ${definition.label}`);
      if (captureId === definition.id) bindingButton.classList.add('capturing');
      const actionButton = document.createElement('button');
      actionButton.type = 'button';
      actionButton.className = captureId === definition.id ? 'shortcut-cancel' : 'shortcut-reset';
      if (captureId === definition.id) {
        actionButton.textContent = 'cancel';
        actionButton.dataset.shortcutCancel = definition.id;
      } else {
        actionButton.textContent = 'reset';
        actionButton.dataset.shortcutReset = definition.id;
        actionButton.disabled = !overrides[definition.id];
      }
      controls.append(bindingButton, actionButton);
      row.append(label, controls);
      list.appendChild(row);
    });
    if (hint) {
      hint.textContent = captureId
        ? captureMessage || 'press the desired keys or scroll the wheel; click cancel to stop.'
        : 'shortcuts are saved in this browser. some browser or operating-system shortcuts cannot be intercepted by a webpage.';
    }
  }

  function beginCapture(id) {
    captureId = id;
    captureMessage = '';
    pressedModifiers.clear();
    render();
  }

  function cancelCapture() {
    captureId = null;
    captureMessage = '';
    pressedModifiers.clear();
    render();
  }

  function setBinding(id, binding) {
    const normalized = normalizeBinding(binding);
    if (!normalized) return;
    const conflict = findConflict(id, normalized);
    if (conflict) {
      captureMessage = `already assigned to ${conflict.label}; try another combination.`;
      render();
      return;
    }
    overrides[id] = normalized;
    saveOverrides();
    cancelCapture();
  }

  function resetBinding(id) {
    delete overrides[id];
    saveOverrides();
    render();
  }

  list?.addEventListener('click', event => {
    const setButton = event.target.closest?.('[data-shortcut-set]');
    const resetButton = event.target.closest?.('[data-shortcut-reset]');
    const cancelButton = event.target.closest?.('[data-shortcut-cancel]');
    if (setButton) beginCapture(setButton.dataset.shortcutSet);
    else if (resetButton) resetBinding(resetButton.dataset.shortcutReset);
    else if (cancelButton) cancelCapture();
  });

  const overlay = document.getElementById('shortcuts-overlay');
  document.getElementById('shortcuts-close')?.addEventListener('click', () => {
    cancelCapture();
    overlay?.classList.remove('show');
  });
  overlay?.addEventListener('click', event => {
    if (event.target === overlay && !captureId) overlay.classList.remove('show');
  });
  window.studioOpenKeyboardShortcuts = () => {
    overlay?.classList.add('show');
    render();
  };

  function stopEvent(event) {
    if (event.cancelable) event.preventDefault();
    event.stopImmediatePropagation();
    event.stopPropagation();
  }

  function bindingFromEvent(event) {
    const modifiers = [...pressedModifiers].sort((a, b) => MODIFIER_ORDER.indexOf(a) - MODIFIER_ORDER.indexOf(b));
    const code = event.code && event.code !== 'Unidentified' ? event.code : codeForKeyName(event.key);
    return code ? normalizeBinding({ code, modifiers }) : null;
  }

  function bindingFromWheel(event) {
    const deltaY = typeof event.deltaY === 'number' && event.deltaY !== 0 ? event.deltaY
      : typeof event.wheelDeltaY === 'number' && event.wheelDeltaY !== 0 ? -event.wheelDeltaY
        : typeof event.wheelDelta === 'number' && event.wheelDelta !== 0 ? -event.wheelDelta
          : typeof event.detail === 'number' && event.detail !== 0 ? event.detail : 0;
    const direction = deltaY < 0 ? 'up' : deltaY > 0 ? 'down' : null;
    if (!direction) return null;
    const modifierFlags = { Control: !!event.ctrlKey, Meta: !!event.metaKey, Alt: !!event.altKey, Shift: !!event.shiftKey };
    const modifiers = [...pressedModifiers].filter(code => {
      const family = code.replace(/(?:Left|Right)$/, '');
      return modifierFlags[family];
    });
    Object.entries(modifierFlags).forEach(([family, active]) => {
      if (active && !modifiers.some(code => code.startsWith(family))) modifiers.push(`${family}Left`);
    });
    return normalizeBinding({ type: 'wheel', direction, modifiers });
  }

  function editorForEvent(event) {
    const wrapper = event.target?.closest?.('.CodeMirror');
    if (wrapper?.CodeMirror) return wrapper.CodeMirror;
    const activeId = document.querySelector('#tab-bar .tab.active')?.dataset.tab;
    return activeId ? window.studioGetEditor?.(activeId) || null : null;
  }

  function runCodeMirrorShortcut(definition, event) {
    const cm = editorForEvent(event);
    if (!cm) return;
    const handler = definition.cmHandler || keymapHandlers.get(definition.cmKey);
    if (typeof handler === 'string') cm.execCommand(handler);
    else if (typeof handler === 'function') handler(cm, event);
  }

  function runAction(definition, event) {
    if (typeof definition.run === 'function') {
      return definition.run(event);
    }
    if (definition.action === 'codemirror') {
      runCodeMirrorShortcut(definition, event);
      return;
    }
    if (definition.action === 'quick-open') { window.studioOpenQuickOpen?.(); return; }
    if (definition.action === 'command-palette') { window.studioOpenCommandPalette?.(); return; }
    if (definition.action === 'save-file') {
      const id = document.querySelector('#tab-bar .tab.active')?.dataset.tab;
      if (id) window.studioSaveTab?.(id);
      return;
    }
    if (definition.action === 'find') { window.studioOpenActiveFind?.(); return; }
    if (definition.action === 'find-replace') { window.studioOpenActiveFind?.(undefined, true); return; }
    if (definition.action === 'next-tab' || definition.action === 'previous-tab') {
      const tabs = [...document.querySelectorAll('#tab-bar .tab')];
      if (tabs.length < 2) return;
      const current = tabs.findIndex(tab => tab.classList.contains('active'));
      const direction = definition.action === 'next-tab' ? 1 : -1;
      window.activateTab?.(tabs[(current + direction + tabs.length) % tabs.length].dataset.tab);
      return;
    }
    if (definition.action === 'close-tab') {
      const targetTab = event.target.closest?.('#tab-bar .tab, #open-files-list .file-item');
      const id = targetTab?.dataset.tab || targetTab?.dataset.file || document.querySelector('#tab-bar .tab.active')?.dataset.tab;
      if (id) window.studioFindByData?.('.tab', 'tab', id)?.querySelector('.close-btn')?.click();
      return;
    }
    if (definition.action === 'font-size-increase') { window.studioAdjustFontSize?.(1); return; }
    if (definition.action === 'font-size-decrease') { window.studioAdjustFontSize?.(-1); return; }
    if (definition.action === 'font-size-reset') { window.studioSetFontSize?.(14); return; }
    if (definition.action === 'bedrock-complete' || definition.action === 'bedrock-signature') {
      const cm = editorForEvent(event);
      if (!cm) return;
      if (window.studioRunBedrockShortcut?.(definition.action, cm)) return;
      window.studioRunBedrockIntelligenceShortcut?.(definition.action, cm);
      return;
    }
    window.studioRunMiniMenuShortcut?.(definition.action, event);
  }

  function canRun(definition, event) {
    if (definition.scope === 'editor' && !event.target?.closest?.('.CodeMirror')) return false;
    if (typeof definition.when === 'function' && !definition.when(event)) return false;
    return true;
  }

  window.addEventListener('keydown', event => {
    if (MODIFIER_CODES.has(event.code)) pressedModifiers.add(event.code);

    if (captureId) {
      stopEvent(event);
      if (event.repeat || event.isComposing || MODIFIER_CODES.has(event.code)) {
        if (MODIFIER_CODES.has(event.code)) {
          captureMessage = `${displayBinding({ code: 'Space', modifiers: [...pressedModifiers] }).replace(' + space', '')} …`;
          render();
        }
        return;
      }
      const binding = bindingFromEvent(event);
      if (binding) setBinding(captureId, binding);
      return;
    }

    if (overlay?.classList.contains('show') || event.repeat || event.isComposing) return;
    const actual = bindingFromEvent(event);
    if (!actual) return;
    const definition = allDefinitions().find(item => signature(currentBinding(item)) === signature(actual));
    if (!definition || !canRun(definition, event)) return;
    stopEvent(event);
    try {
      const result = runAction(definition, event);
      if (result && typeof result.then === 'function') result.catch(error => console.warn('Shortcut action failed:', error));
    } catch (error) {
      console.warn('Shortcut action failed:', error);
    }
  }, true);

  const handleWheelEvent = event => {
    if (wheelSequenceSuppressed) {
      stopEvent(event);
      extendWheelSequenceSuppression();
      return;
    }
    if (captureId) {
      stopEvent(event);
      const binding = bindingFromWheel(event);
      if (binding) {
        setBinding(captureId, binding);
        extendWheelSequenceSuppression();
      }
      return;
    }
    if (overlay?.classList.contains('show')) return;
    const actual = bindingFromWheel(event);
    if (!actual) return;
    const definition = allDefinitions().find(item => signature(currentBinding(item)) === signature(actual));
    if (!definition || !canRun(definition, event)) return;
    stopEvent(event);
    try {
      const result = runAction(definition, event);
      if (result && typeof result.then === 'function') result.catch(error => console.warn('Shortcut action failed:', error));
    } catch (error) {
      console.warn('Shortcut action failed:', error);
    }
  };
  ['wheel', 'mousewheel', 'DOMMouseScroll'].forEach(type => {
    window.addEventListener(type, handleWheelEvent, { capture: true, passive: false });
  });

  window.addEventListener('keyup', event => {
    if (captureId) stopEvent(event);
    if (MODIFIER_CODES.has(event.code)) pressedModifiers.delete(event.code);
  }, true);
  window.addEventListener('blur', () => pressedModifiers.clear());
  document.addEventListener('visibilitychange', () => { if (document.hidden) pressedModifiers.clear(); });

  window.studioRegisterExtensionShortcut = function (extensionId, commandId, extensionName, keybinding, run) {
    const id = `extension:${encodeURIComponent(extensionId)}:${encodeURIComponent(commandId)}:${encodeURIComponent(keybinding)}`;
    const defaultBinding = bindingFromExtensionKey(keybinding);
    if (!defaultBinding || typeof run !== 'function') return false;
    extensionDefinitions.set(id, {
      id,
      label: `${extensionName || extensionId}: ${commandId}`,
      group: 'extension',
      defaultBinding,
      action: 'extension',
      scope: 'global',
      run
    });
    render();
    return true;
  };
  window.studioUnregisterExtensionShortcut = function (extensionId, commandId) {
    const prefix = `extension:${encodeURIComponent(extensionId)}:`;
    if (commandId) {
      const commandPrefix = `${prefix}${encodeURIComponent(commandId)}:`;
      [...extensionDefinitions.keys()].filter(id => id.startsWith(commandPrefix)).forEach(id => extensionDefinitions.delete(id));
    }
    else [...extensionDefinitions.keys()].filter(id => id.startsWith(prefix)).forEach(id => extensionDefinitions.delete(id));
    render();
  };
  window.studioShortcutManagerOwnsExtensions = true;

  // All CodeMirror default shortcuts are routed through this registry so their original keys can be remapped.
  for (const [cmKey, handler] of originalEditorKeymap) keymapHandlers.set(cmKey, handler);
  render();
})();
