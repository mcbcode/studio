// ================= mini menus + editor actions =================
// 1) small vscode-style right click menus for the explorer (files + folders),
//    the open-files list, and the editor itself.
// 2) extra editor features: go to line, word wrap, duplicate / move line,
//    toggle comment, trim whitespace, format json, zoom, close all tabs.
// this file must load BEFORE context-menu.js so it can intercept the right click first.
(() => {
  const style = document.createElement('style');
  style.textContent = `
    #studio-mini-menu {
      position: fixed;
      z-index: 2147483100;
      display: none;
      min-width: 196px;
      max-width: min(280px, calc(100vw - 12px));
      max-height: calc(100vh - 12px);
      overflow: auto;
      overscroll-behavior: contain;
      padding: 4px 0;
      background: var(--bg-4, #252526);
      border: 1px solid var(--border-strong, rgba(255,255,255,.18));
      box-shadow: 0 4px 12px rgba(0,0,0,.45);
      font: 13px/1.35 var(--font-mono, Consolas, monospace);
      color: var(--text-1, #ddd);
      scrollbar-width: thin;
      scrollbar-color: rgba(180, 188, 198, .3) transparent;
    }
    #studio-mini-menu::-webkit-scrollbar { width: 6px; height: 6px; }
    #studio-mini-menu::-webkit-scrollbar-track { background: transparent; }
    #studio-mini-menu::-webkit-scrollbar-thumb { border: 2px solid transparent; border-radius: 6px; background: rgba(180, 188, 198, .28); background-clip: padding-box; }
    #studio-mini-menu::-webkit-scrollbar-thumb:hover { background-color: rgba(205, 212, 221, .48); }
    #studio-mini-menu[data-open="true"] { display: block; }
    #studio-mini-menu button {
      display: flex;
      width: 100%;
      justify-content: space-between;
      gap: 24px;
      min-height: 28px;
      padding: 5px 12px;
      background: none;
      border: 0;
      color: inherit;
      font: inherit;
      text-align: left;
      cursor: pointer;
    }
    #studio-mini-menu button:hover:not(:disabled),
    #studio-mini-menu button:focus-visible { background: var(--bg-6, #37373d); color: var(--accent, #78a9ff); outline: 0; }
    #studio-mini-menu button:disabled { opacity: .4; cursor: default; }
    #studio-mini-menu .mini-key { opacity: .55; }
    #studio-mini-menu .mini-sep { height: 1px; margin: 4px 0; background: var(--border, rgba(255,255,255,.12)); }
  `;
  document.head.appendChild(style);

  const menu = document.createElement('div');
  menu.id = 'studio-mini-menu';
  menu.setAttribute('role', 'menu');
  document.body.appendChild(menu);
  let returnFocus = null;

  // ---------- helpers ----------
  const isMac = /mac/i.test(navigator.platform || '');
  const mod = isMac ? 'Cmd' : 'Ctrl';

  function activeTabId() {
    return document.querySelector('#tab-bar .tab.active')?.dataset.tab || null;
  }
  function activeCm() {
    const id = activeTabId();
    return id ? window.studioGetEditor?.(id) || null : null;
  }
  function activeFileName() {
    return document.querySelector('#tab-bar .tab.active .tab-label')?.textContent || '';
  }
  function copyText(text) {
    try { navigator.clipboard.writeText(text); } catch (e) { console.warn('copy failed', e); }
  }

  function hide(restore = false) {
    menu.dataset.open = 'false';
    menu.replaceChildren();
    if (restore && returnFocus?.isConnected) returnFocus.focus();
  }

  function show(event, items) {
    returnFocus = event.target.closest?.('#sidebar-content .tree-row, #sidebar-content .file-item') || null;
    menu.replaceChildren();
    items.forEach(item => {
      if (item === 'sep') {
        const sep = document.createElement('div');
        sep.className = 'mini-sep';
        menu.appendChild(sep);
        return;
      }
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.setAttribute('role', 'menuitem');
      btn.disabled = !!item.disabled;
      if (item.title) btn.title = item.title;
      const label = document.createElement('span');
      label.textContent = item.label;
      btn.appendChild(label);
      if (item.key) {
        const key = document.createElement('span');
        key.className = 'mini-key';
        key.textContent = item.key;
        btn.appendChild(key);
      }
      btn.addEventListener('click', () => {
        hide(true);
        try { Promise.resolve(item.run()).catch(err => { console.error(err); window.studioPopup.alert(err.message || 'that action failed.'); }); }
        catch (err) { console.error(err); window.studioPopup.alert(err.message || 'that action failed.'); }
      });
      menu.appendChild(btn);
    });
    menu.dataset.open = 'true';
    const rect = menu.getBoundingClientRect();
    const x = Math.max(6, Math.min(event.clientX, window.innerWidth - rect.width - 6));
    const y = Math.max(6, Math.min(event.clientY, window.innerHeight - rect.height - 6));
    menu.style.left = x + 'px';
    menu.style.top = y + 'px';
    menu.querySelector('button:not(:disabled)')?.focus();
  }

  // ---------- explorer helpers ----------
  function pathOf(file) {
    const parts = [file.name];
    let parent = file.parent_id ?? null;
    while (parent !== null && currentProject) {
      const p = currentProject.files.find(x => x.id === parent);
      if (!p) break;
      parts.unshift(p.name);
      parent = p.parent_id ?? null;
    }
    return parts.join('/');
  }

  async function createArchiveItem(parentId, type) {
    if (!currentProject?.localArchive) return;
    const label = type === 'file' ? 'new file name:' : 'new folder name:';
    const name = await window.studioPopup.prompt(label, type === 'file' ? 'untitled.txt' : 'new-folder');
    if (name == null) return;
    const item = await window.studioArchiveCreateItem(parentId, name, type);
    if (type === 'file') await openLocalArchiveFile(item);
  }

  async function deleteTreeItem(file) {
    if (!currentProject?.localArchive) return;
    await window.studioArchiveDeleteItem(file);
  }

  async function renameTreeItem(file) {
    if (!currentProject) return;
    const name = (await window.studioPopup.prompt('rename to:', file.name) || '').trim();
    if (!name || name === file.name) return;
    if (/[\\/]/.test(name)) { window.studioPopup.alert('names cant contain slashes'); return; }
    const oldName = file.name;

    // local archive projects live only in the browser; move the real zip entry too
    if (currentProject.localArchive) {
      try {
        await window.studioArchiveRenameItem(file, name);
      } catch (err) {
        window.studioPopup.alert("Couldn't rename that: " + err.message);
      }
      return;
    }

    try {
      let content;
      const tabId = file.save_id ? 'cloud_' + file.save_id : null;
      if (file.type === 'file') {
        if (!file.save_id) { window.studioPopup.alert('this kind of file cant be renamed from here yet'); return; }
        const entry = tabId ? editors[tabId] : null;
        content = entry ? entry.cm.getValue() : (await loadCloudFile(file.save_id, file.name)).content;
      }
      await api('/project/file', {
        method: 'POST',
        body: JSON.stringify({
          project_code: currentProject.code,
          file_id: file.id,
          name,
          type: file.type,
          content
        })
      });
      file.name = name;
      if (file.type === 'file' && file.save_id) updateCloudFileCache(file.save_id, content);
      // keep an open tab for this file in sync
      if (tabId) {
        const label = document.querySelector(`#tab-bar .tab[data-tab="${CSS.escape(tabId)}"] .tab-label`);
        if (label) label.textContent = name;
        if (editors[tabId]) applyFilenameToEditor(tabId, editors[tabId].cm, name);
      }
      renderSidebarTree();
    } catch (err) {
      file.name = oldName;
      window.studioPopup.alert("Couldn't rename that: " + err.message);
    }
  }

  function renameActiveTab() {
    const label = document.querySelector('#tab-bar .tab.active .tab-label');
    if (label) label.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
  }

  // ---------- editor actions ----------
  const actions = {
    async goToLine() {
      const cm = activeCm();
      if (!cm) return;
      const total = cm.lineCount();
      const answer = await window.studioPopup.prompt(`go to line (1 - ${total}):`, String(cm.getCursor().line + 1));
      const n = parseInt(answer, 10);
      if (!Number.isFinite(n)) return;
      const line = Math.max(1, Math.min(total, n)) - 1;
      cm.setCursor({ line, ch: 0 });
      cm.scrollIntoView({ line, ch: 0 }, 120);
      cm.focus();
    },
    toggleWrap() {
      const cm = activeCm();
      if (!cm) return;
      cm.setOption('lineWrapping', !cm.getOption('lineWrapping'));
      cm.focus();
    },
    duplicateLine() {
      const cm = activeCm();
      if (!cm) return;
      const from = cm.getCursor('from');
      const to = cm.getCursor('to');
      const last = to.ch === 0 && to.line > from.line ? to.line - 1 : to.line;
      const lines = [];
      for (let i = from.line; i <= last; i++) lines.push(cm.getLine(i));
      cm.replaceRange('\n' + lines.join('\n'), { line: last, ch: cm.getLine(last).length });
    },
    moveLineUp() { const cm = activeCm(); if (cm && CodeMirror.commands.swapLineUp) cm.execCommand('swapLineUp'); },
    moveLineDown() { const cm = activeCm(); if (cm && CodeMirror.commands.swapLineDown) cm.execCommand('swapLineDown'); },
    toggleComment() {
      const cm = activeCm();
      if (!cm) return;
      const name = activeFileName().toLowerCase();
      const prefix = name.endsWith('.mcfunction') ? '#' : (name.endsWith('.lang') ? '##' : '//');
      const from = cm.getCursor('from');
      const to = cm.getCursor('to');
      const last = to.ch === 0 && to.line > from.line ? to.line - 1 : to.line;
      const rows = [];
      for (let i = from.line; i <= last; i++) rows.push(i);
      const filled = rows.filter(i => cm.getLine(i).trim() !== '');
      const allCommented = filled.length > 0 && filled.every(i => cm.getLine(i).trimStart().startsWith(prefix));
      cm.operation(() => {
        filled.forEach(i => {
          const text = cm.getLine(i);
          const indent = text.length - text.trimStart().length;
          if (allCommented) {
            const rest = text.slice(indent + prefix.length);
            cm.replaceRange(rest.startsWith(' ') ? rest.slice(1) : rest, { line: i, ch: indent }, { line: i, ch: text.length });
          } else {
            cm.replaceRange(prefix + ' ', { line: i, ch: indent });
          }
        });
      });
    },
    trimWhitespace() {
      const cm = activeCm();
      if (!cm) return;
      const cursor = cm.getCursor();
      const before = cm.getValue();
      const after = before.replace(/[ \t]+$/gm, '');
      if (after !== before) { cm.setValue(after); cm.setCursor(cursor); }
    },
    formatJson() {
      const cm = activeCm();
      if (!cm) return;
      try {
        cm.setValue(JSON.stringify(JSON.parse(cm.getValue()), null, 2) + '\n');
      } catch (err) {
        // bedrock json often has // comments, which JSON.parse cant read
        window.studioPopup.alert("Couldn't format: " + err.message + "\n(files with // comments cant be auto formatted)");
      }
    },
    zoom(delta) {
      if (delta === 0) window.studioSetFontSize?.(14);
      else window.studioAdjustFontSize?.(delta);
    },
    closeAllTabs() {
      return window.studioCloseAllTabs?.();
    }
  };

  window.studioRunMiniMenuShortcut = function (action, event) {
    if (action === 'rename-item') {
      const treeRow = event?.target?.closest?.('#sidebar-content .tree-row');
      const openFileRow = event?.target?.closest?.('#open-files-list .file-item');
      if (treeRow && currentProject && treeRow.id !== 'sidebar-back-row') {
        const fileId = treeRow.dataset.fileId || treeRow.dataset.folderId;
        const file = currentProject.files.find(item => String(item.id) === String(fileId));
        if (file) return renameTreeItem(file);
      }
      if (openFileRow) {
        window.activateTab?.(openFileRow.dataset.file);
        setTimeout(renameActiveTab, 0);
        return true;
      }
      renameActiveTab();
      return true;
    }
    if (action === 'delete-item') {
      const treeRow = event?.target?.closest?.('#sidebar-content .tree-row');
      const openFileRow = event?.target?.closest?.('#open-files-list .file-item');
      if (treeRow && currentProject?.localArchive) {
        const fileId = treeRow.dataset.fileId || treeRow.dataset.folderId;
        const file = currentProject.files.find(item => String(item.id) === String(fileId));
        if (file) return deleteTreeItem(file);
      }
      if (openFileRow) {
        window.studioFindByData?.('.tab', 'tab', openFileRow.dataset.file)?.querySelector('.close-btn')?.click();
        return true;
      }
      return false;
    }
    if (typeof actions[action] === 'function') return actions[action]();
    return false;
  };

  // ---------- command palette entries ----------
  function registerCommands() {
    const reg = window.studioRegisterCommand;
    if (typeof reg !== 'function') return;
    reg({ label: 'Go to Line', description: window.studioGetShortcutLabel?.('go-to-line') || `${mod}+G`, aliases: 'goto jump line', run: actions.goToLine });
    reg({ label: 'Toggle Word Wrap', description: window.studioGetShortcutLabel?.('toggle-word-wrap') || 'Alt+Z', aliases: 'wrap', run: actions.toggleWrap });
    reg({ label: 'Duplicate Line', description: window.studioGetShortcutLabel?.('duplicate-line') || 'Shift+Alt+Down', aliases: 'copy line', run: actions.duplicateLine });
    reg({ label: 'Move Line Up', description: window.studioGetShortcutLabel?.('move-line-up') || 'Alt+Up', run: actions.moveLineUp });
    reg({ label: 'Move Line Down', description: window.studioGetShortcutLabel?.('move-line-down') || 'Alt+Down', run: actions.moveLineDown });
    reg({ label: 'Toggle Line Comment', description: window.studioGetShortcutLabel?.('toggle-comment') || `${mod}+/`, aliases: 'comment uncomment', run: actions.toggleComment });
    reg({ label: 'Trim Trailing Whitespace', description: 'Clean up line endings', aliases: 'whitespace', run: actions.trimWhitespace });
    reg({ label: 'Format Document (JSON)', description: 'Pretty print the active .json file', aliases: 'prettify indent', run: actions.formatJson });
    reg({ label: 'Zoom In Editor', description: window.studioGetShortcutLabel?.('font-size-increase') || 'Ctrl++', aliases: 'font bigger', run: () => actions.zoom(1) });
    reg({ label: 'Zoom Out Editor', description: window.studioGetShortcutLabel?.('font-size-decrease') || 'Ctrl+-', aliases: 'font smaller', run: () => actions.zoom(-1) });
    reg({ label: 'Reset Editor Zoom', description: window.studioGetShortcutLabel?.('font-size-reset') || 'Ctrl+0', run: () => actions.zoom(0) });
    reg({ label: 'Rename Active Tab / File', description: 'F2', aliases: 'rename file', run: renameActiveTab });
  }
  registerCommands();

  // ---------- keyboard shortcuts ----------
  document.addEventListener('keydown', event => {
    if (window.studioShortcutManagerOwnsBuiltins) return;
    const inEditor = !!event.target.closest?.('.CodeMirror');
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName) && !inEditor;
    if (typing || event.target.isContentEditable) return;
    const ctrl = isMac ? event.metaKey : event.ctrlKey;
    const treeRow = event.target.closest?.('#sidebar-content .tree-row');
    const openFileRow = event.target.closest?.('#sidebar-content .file-item');
    let handled = true;

    if (event.key === 'F2' && treeRow && currentProject && treeRow.id !== 'sidebar-back-row') {
      const fileId = treeRow.dataset.fileId || treeRow.dataset.folderId;
      const file = currentProject.files.find(item => String(item.id) === String(fileId));
      if (file) renameTreeItem(file); else handled = false;
    } else if (event.key === 'Delete' && treeRow && currentProject?.localArchive) {
      const fileId = treeRow.dataset.fileId || treeRow.dataset.folderId;
      const file = currentProject.files.find(item => String(item.id) === String(fileId));
      if (file) deleteTreeItem(file); else handled = false;
    } else if (event.key === 'F2' && openFileRow) {
      if (openFileRow.dataset.localExplorerFile && !window.studioFindByData?.('.tab', 'tab', openFileRow.dataset.file)) {
        window.studioOpenLocalExplorerFile?.(openFileRow.dataset.localExplorerFile);
      } else {
        window.activateTab?.(openFileRow.dataset.file);
      }
      setTimeout(renameActiveTab, 0);
    } else if (event.key === 'Delete' && openFileRow) {
      const tab = window.studioFindByData?.('.tab', 'tab', openFileRow.dataset.file);
      if (tab) tab.querySelector('.close-btn')?.click();
      else handled = false;
    } else if (event.key === 'F2') renameActiveTab();
    else if (!inEditor) handled = false;
    else if (ctrl && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'g') actions.goToLine();
    else if (event.altKey && !ctrl && !event.shiftKey && event.key.toLowerCase() === 'z') actions.toggleWrap();
    else if (event.altKey && !ctrl && !event.shiftKey && event.key === 'ArrowUp') actions.moveLineUp();
    else if (event.altKey && !ctrl && !event.shiftKey && event.key === 'ArrowDown') actions.moveLineDown();
    else if (event.altKey && !ctrl && event.shiftKey && event.key === 'ArrowDown') actions.duplicateLine();
    else if (ctrl && !event.altKey && event.key === '/') actions.toggleComment();
    else if (ctrl && !event.altKey && (event.key === '=' || event.key === '+')) actions.zoom(1);
    else if (ctrl && !event.altKey && event.key === '-') actions.zoom(-1);
    else if (ctrl && !event.altKey && event.key === '0') actions.zoom(0);
    else handled = false;

    if (handled) { event.preventDefault(); event.stopPropagation(); }
  }, true);

  // ---------- right click routing ----------
  document.addEventListener('contextmenu', event => {
    if (menu.contains(event.target)) { event.preventDefault(); return; }
    const target = event.target;
    let items = null;

    const treeRow = target.closest?.('#sidebar-content .tree-row');
    const openFileRow = target.closest?.('#sidebar-content .file-item');
    const cmEl = target.closest?.('.CodeMirror');

    if (treeRow && currentProject && treeRow.id !== 'sidebar-back-row') {
      const fileId = treeRow.dataset.fileId || treeRow.dataset.folderId;
      const file = currentProject.files.find(x => String(x.id) === String(fileId));
      const localArchive = !!currentProject.localArchive;
      if (file && file.type === 'folder') {
        items = [
          { label: 'new file', disabled: !localArchive, title: localArchive ? '' : 'cloud file creation is not available in this editor yet', run: () => createArchiveItem(file.id, 'file') },
          { label: 'new folder', disabled: !localArchive, title: localArchive ? '' : 'cloud folder creation is not available in this editor yet', run: () => createArchiveItem(file.id, 'folder') },
          'sep',
          { label: collapsedFolders.has(file.id) ? 'expand' : 'collapse', run: () => treeRow.click() },
          'sep',
          { label: 'rename', key: 'F2', run: () => renameTreeItem(file) },
          { label: 'delete', key: 'Delete', disabled: !localArchive || !!file.virtualRoot, title: localArchive ? '' : 'cloud deletion is not available in this editor yet', run: () => deleteTreeItem(file) },
          'sep',
          { label: 'copy name', run: () => copyText(file.name) },
          { label: 'copy path', run: () => copyText(pathOf(file)) }
        ];
      } else if (file) {
        items = [
          { label: 'open', run: () => treeRow.click() },
          'sep',
          { label: 'rename', key: 'F2', run: () => renameTreeItem(file) },
          { label: 'delete', key: 'Delete', disabled: !localArchive, title: localArchive ? '' : 'cloud deletion is not available in this editor yet', run: () => deleteTreeItem(file) },
          'sep',
          { label: 'copy name', run: () => copyText(file.name) },
          { label: 'copy path', run: () => copyText(pathOf(file)) }
        ];
      }
    } else if (target.closest?.('#sidebar-content') && currentProject && !openFileRow) {
      const localArchive = !!currentProject.localArchive;
      items = [
        { label: 'new file', disabled: !localArchive, title: localArchive ? '' : 'cloud file creation is not available in this editor yet', run: () => createArchiveItem(null, 'file') },
        { label: 'new folder', disabled: !localArchive, title: localArchive ? '' : 'cloud folder creation is not available in this editor yet', run: () => createArchiveItem(null, 'folder') },
        'sep',
        { label: 'copy project name', run: () => copyText(currentProject.name) }
      ];
    } else if (openFileRow) {
      const id = openFileRow.dataset.file;
      const localId = openFileRow.dataset.localExplorerFile;
      const tabIsOpen = !!window.studioFindByData?.('.tab', 'tab', id);
      items = [{ label: 'open', run: () => localId ? window.studioOpenLocalExplorerFile?.(localId) : window.activateTab?.(id) }];
      if (!localId || tabIsOpen) {
        items.push(
          { label: 'rename', key: 'F2', run: () => { localId ? window.studioOpenLocalExplorerFile?.(localId) : window.activateTab?.(id); setTimeout(renameActiveTab, 0); } },
          { label: 'close tab', key: `${mod}+W`, run: () => window.studioFindByData?.('.tab', 'tab', id)?.querySelector('.close-btn')?.click() }
        );
      }
      items.push('sep', { label: 'copy name', run: () => copyText(openFileRow.dataset.label || openFileRow.textContent) });
    } else if (cmEl) {
      const cm = cmEl.CodeMirror;
      if (cm) {
        const hasSel = cm.somethingSelected();
        const isJson = activeFileName().toLowerCase().endsWith('.json');
        items = [
          { label: 'undo', key: `${mod}+Z`, run: () => cm.undo() },
          { label: 'redo', key: `${mod}+Y`, run: () => cm.redo() },
          'sep',
          { label: 'cut', key: `${mod}+X`, disabled: !hasSel, run: () => { copyText(cm.getSelection()); cm.replaceSelection(''); } },
          { label: 'copy', key: `${mod}+C`, run: () => copyText(hasSel ? cm.getSelection() : cm.getLine(cm.getCursor().line) + '\n') },
          { label: 'paste', key: `${mod}+V`, run: async () => { try { cm.replaceSelection(await navigator.clipboard.readText()); } catch (e) { window.studioPopup.alert('allow clipboard access in your browser to paste from this menu'); } cm.focus(); } },
          { label: 'select all', key: `${mod}+A`, run: () => { cm.execCommand('selectAll'); cm.focus(); } },
          'sep',
          { label: 'go to line', key: `${mod}+G`, run: actions.goToLine },
          { label: 'toggle comment', key: `${mod}+/`, run: actions.toggleComment },
          { label: 'duplicate line', key: 'Shift+Alt+Down', run: actions.duplicateLine },
          { label: 'format json', disabled: !isJson, run: actions.formatJson }
        ];
      }
    }

    if (!items) { hide(); return; } // fall through to the normal studio menu
    event.preventDefault();
    event.stopImmediatePropagation();
    show(event, items);
  }, true);

  // ---------- dismiss ----------
  document.addEventListener('pointerdown', event => { if (!menu.contains(event.target)) hide(); }, true);
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && menu.dataset.open === 'true') {
      event.preventDefault();
      event.stopPropagation();
      hide(true);
      return;
    }
    if (menu.dataset.open !== 'true' || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const items = [...menu.querySelectorAll('button:not(:disabled)')];
    if (!items.length) return;
    event.preventDefault();
    const current = items.indexOf(document.activeElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
      : (current + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items[next].focus();
  }, true);
  window.addEventListener('blur', hide);
  window.addEventListener('resize', hide);
  document.addEventListener('scroll', hide, true);
})();
