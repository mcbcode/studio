(() => {
  'use strict';

  const Core = window.StudioExtensionCore;
  if (!Core) throw new Error('Studio extension core did not load.');

  const INSTALLED_KEY = 'mcbcode-studio.extensions.v2.installed';
  const GRANTS_KEY = 'mcbcode-studio.extensions.v2.grants';
  const STORAGE_PREFIX = 'mcbcode-studio.extensions.v2.storage:';
  const MAX_RPC_CHARS = 1_250_000;
  const MAX_FILE_CHARS = 1_000_000;
  const MAX_STORAGE_CHARS = 64_000;
  const EVENT_NAMES = new Set([
    'editor.activeChanged', 'editor.changed', 'editor.closed', 'editor.wordClicked',
    'workspace.opened', 'workspace.closed', 'workspace.filesChanged',
    'ui.panelOpened', 'ui.panelClosed'
  ]);
  const LABELS = {
    'workspace.list': 'List workspace files',
    'workspace.read': 'Read workspace files',
    'workspace.write': 'Write existing files',
    'workspace.create': 'Create files and folders',
    'workspace.rename': 'Rename files and folders',
    'workspace.delete': 'Delete files and folders',
    'workspace.search': 'Search file contents',
    'workspaceEvents.receive': 'Receive workspace lifecycle events',
    'editor.read': 'Read the active editor and selection',
    'editor.modify': 'Change editor contents and selection',
    'editor.save': 'Save the active file',
    'editor.events': 'Receive editor lifecycle events',
    'editor.wordClick': 'Receive Ctrl/Cmd-clicked editor words',
    'ui.commands': 'Register command-palette commands',
    'ui.panels': 'Open extension panels',
    'ui.statusBar': 'Add status-bar items',
    'ui.contextMenus': 'Add editor and file context-menu items',
    'ui.keybindings': 'Register keyboard shortcuts',
    'ui.notifications': 'Show Studio notifications',
    'ui.externalLinks': 'Open external HTTPS links',
    'storage.read': 'Read this extension’s private settings',
    'storage.write': 'Write this extension’s private settings',
    'bedrock.read': 'Read Bedrock pack manifests',
    'bedrock.modify': 'Update Bedrock pack manifests'
  };

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = String(text);
    return node;
  }

  function parseStorage(key, fallback) {
    try {
      const value = JSON.parse(localStorage.getItem(key) || 'null');
      return value == null ? fallback : value;
    } catch (error) {
      console.warn('Extension storage could not be read:', error);
      return fallback;
    }
  }

  function writeStorage(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch (error) {
      console.warn('Extension storage could not be written:', error);
      throw new Error('Studio could not save extension data in this browser.');
    }
  }

  const ExtensionData = {
    getInstalledExtensions() {
      const rows = parseStorage(INSTALLED_KEY, []);
      if (!Array.isArray(rows)) return [];
      return rows.flatMap(row => {
        try {
          const pkg = Core.validatePackage({ manifest: row.manifest, files: row.files });
          const packageHash = Core.fingerprint(pkg);
          return [{
            manifest: pkg.manifest,
            files: pkg.files,
            packageHash,
            enabled: row.enabled === true && row.packageHash === packageHash,
            needsReview: row.packageHash !== packageHash,
            source: row.source === 'marketplace' ? 'marketplace' : 'imported',
            installedAt: typeof row.installedAt === 'string' ? row.installedAt : 'unknown'
          }];
        } catch (error) {
          console.warn('Ignoring an invalid installed extension:', error);
          return [];
        }
      });
    },
    getExtension(id) {
      return this.getInstalledExtensions().find(extension => extension.manifest.id === id) || null;
    },
    getEffectiveGrants(extension) {
      if (!extension || extension.needsReview) return [];
      const grants = parseStorage(GRANTS_KEY, {});
      const record = grants && grants[extension.manifest.id];
      if (!record || record.packageHash !== extension.packageHash || !Array.isArray(record.grants)) return [];
      const requested = new Set(Core.permissionEntries(extension.manifest.permissions).map(item => item.key));
      return [...new Set(record.grants.filter(grant => requested.has(grant)))];
    },
    install(pkg, grants, source = 'imported') {
      const normalized = Core.validatePackage(pkg);
      const packageHash = Core.fingerprint(normalized);
      const current = parseStorage(INSTALLED_KEY, []);
      const list = Array.isArray(current) ? current.filter(row => row?.manifest?.id !== normalized.manifest.id) : [];
      list.push({
        manifest: normalized.manifest,
        files: normalized.files,
        packageHash,
        enabled: true,
        source,
        installedAt: new Date().toISOString().slice(0, 10)
      });
      writeStorage(INSTALLED_KEY, list);
      const allGrants = parseStorage(GRANTS_KEY, {});
      allGrants[normalized.manifest.id] = {
        packageHash,
        grants: [...new Set(grants)].filter(grant => Core.permissionEntries(normalized.manifest.permissions).some(item => item.key === grant))
      };
      writeStorage(GRANTS_KEY, allGrants);
      return this.getExtension(normalized.manifest.id);
    },
    setEnabled(id, enabled) {
      const list = parseStorage(INSTALLED_KEY, []);
      if (!Array.isArray(list)) return;
      const row = list.find(item => item?.manifest?.id === id);
      if (row && row.packageHash === Core.fingerprint({ manifest: row.manifest, files: row.files })) {
        row.enabled = !!enabled;
        writeStorage(INSTALLED_KEY, list);
      }
    },
    setGrants(extension, grants) {
      const all = parseStorage(GRANTS_KEY, {});
      const requested = new Set(Core.permissionEntries(extension.manifest.permissions).map(item => item.key));
      all[extension.manifest.id] = {
        packageHash: extension.packageHash,
        grants: [...new Set(grants)].filter(grant => requested.has(grant))
      };
      writeStorage(GRANTS_KEY, all);
    },
    uninstall(id) {
      const list = parseStorage(INSTALLED_KEY, []);
      writeStorage(INSTALLED_KEY, Array.isArray(list) ? list.filter(row => row?.manifest?.id !== id) : []);
      const grants = parseStorage(GRANTS_KEY, {});
      delete grants[id];
      writeStorage(GRANTS_KEY, grants);
      localStorage.removeItem(`${STORAGE_PREFIX}${id}`);
    }
  };

  function permissionGranted(runtime, key) {
    return runtime.grants.has(key);
  }

  function requireGrant(runtime, key) {
    if (!permissionGranted(runtime, key)) throw new Error(`Permission denied: ${key}. Change this extension’s approved permissions to use this feature.`);
  }

  function currentProjectRef() {
    try { return typeof currentProject !== 'undefined' ? currentProject : null; }
    catch (_) { return null; }
  }

  function projectPath(file, files) {
    if (typeof file?.virtualPath === 'string' && file.virtualPath) return file.virtualPath;
    const segments = [String(file?.name || '')];
    let parent = file?.parent_id;
    const visited = new Set();
    while (parent != null && !visited.has(String(parent))) {
      visited.add(String(parent));
      const folder = files.find(candidate => String(candidate.id) === String(parent));
      if (!folder) break;
      segments.unshift(String(folder.name || ''));
      parent = folder.parent_id;
    }
    return segments.filter(Boolean).join('/');
  }

  function workspaceSnapshot() {
    const project = currentProjectRef();
    if (!project || !Array.isArray(project.files)) return null;
    return {
      name: String(project.name || 'workspace'),
      code: project.code == null ? null : String(project.code),
      local: project.localArchive === true,
      workspace: project.workspace || null,
      files: project.files
    };
  }

  function getWorkspaceNode(path) {
    if (!Core.safeRelativePath(path)) throw new Error('File paths must be relative paths inside the current workspace.');
    const project = workspaceSnapshot();
    if (!project) throw new Error('Open a project or imported pack first.');
    return project.files.find(file => file && projectPath(file, project.files) === path) || null;
  }

  function getWorkspaceFile(path) {
    const file = getWorkspaceNode(path);
    if (file && file.type !== 'file') throw new Error(`${path} is a folder, not a file.`);
    return file;
  }

  function editorTabIdForFile(file, project) {
    if (project.local && file.zipEntry) return `archive-${project.workspace?.id}-${file.id}`;
    if (file.save_id != null) return `cloud_${file.save_id}`;
    return null;
  }

  async function readWorkspaceFile(path) {
    const project = workspaceSnapshot();
    const file = getWorkspaceFile(path);
    if (!file) throw new Error(`No workspace file exists at ${path}.`);
    const tabId = editorTabIdForFile(file, project);
    const openEditor = tabId && window.studioGetEditor?.(tabId);
    if (openEditor) return openEditor.getValue();

    if (project.local && file.zip && file.zipPath) {
      const entry = file.zip.file(file.zipPath);
      if (!entry) throw new Error(`Could not read ${path} from the imported pack.`);
      const bytes = await entry.async('uint8array');
      if (bytes.byteLength > 5 * 1024 * 1024 || bytes.includes(0)) throw new Error(`${path} is binary or over the text-read limit.`);
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    }
    if (file.save_id != null && typeof window.loadCloudFile === 'function') {
      const result = await window.loadCloudFile(file.save_id, file.name);
      if (typeof result?.content !== 'string') throw new Error(`Could not read ${path} as text.`);
      return result.content;
    }
    throw new Error(`${path} is not an editable text file in the current workspace.`);
  }

  async function writeWorkspaceFile(path, content) {
    if (typeof content !== 'string' || content.length > MAX_FILE_CHARS) throw new Error('File content must be text under 1 MB.');
    const project = workspaceSnapshot();
    const file = getWorkspaceFile(path);
    if (!file) throw new Error(`No workspace file exists at ${path}.`);
    if (project.local && file.zip && file.zipPath) {
      const tabId = editorTabIdForFile(file, project);
      const openEditor = tabId && window.studioGetEditor?.(tabId);
      if (openEditor) {
        openEditor.setValue(content);
        await window.studioSaveTab?.(tabId);
      } else {
        const entry = file.zip.file(file.zipPath, content);
        file.zipEntry = entry;
        if (file.fileEntry) file.fileEntry.zipEntry = entry;
        if (project.workspace) project.workspace.hasChanges = true;
        await window.studioPersistLocalArchiveWorkspace?.(project.workspace);
        window.refreshStudioExportMenu?.();
        window.renderStudioExplorer?.();
      }
      window.studioExtensionEmit?.('workspace.filesChanged', { path, type: 'updated' });
      return { path, saved: true, local: true };
    }
    if (file.save_id != null && typeof window.studioExtensionWriteCloudFile === 'function') {
      const tabId = editorTabIdForFile(file, project);
      const openEditor = tabId && window.studioGetEditor?.(tabId);
      if (openEditor) openEditor.setValue(content);
      await window.studioExtensionWriteCloudFile(file, content, project.code);
      if (openEditor) window.studioMarkTabSaved?.(tabId);
      window.studioExtensionEmit?.('workspace.filesChanged', { path, type: 'updated' });
      return { path, saved: true, local: false };
    }
    throw new Error('This workspace does not support writing that file.');
  }

  function openToast(message) {
    let toast = document.getElementById('studio-extension-toast');
    if (!toast) {
      toast = el('div', 'studio-extension-toast');
      toast.id = 'studio-extension-toast';
      toast.setAttribute('role', 'status');
      toast.setAttribute('aria-live', 'polite');
      document.body.appendChild(toast);
    }
    toast.textContent = message;
    toast.dataset.show = 'true';
    clearTimeout(toast._hideTimer);
    toast._hideTimer = setTimeout(() => { toast.dataset.show = 'false'; }, 3800);
  }

  function createRuntimeDocument() {
    const bootstrap = `(function(){
      'use strict';
      let port = null;
      let requestNumber = 0;
      let extensionId = '';
      let moduleApi = null;
      let deactivate = null;
      const pending = new Map();
      const commandHandlers = new Map();
      const callbacks = new Map();
      const eventHandlers = new Map();
      const subscriptions = [];
      const text = value => String(value == null ? '' : value);
      function sendRequest(method, payload) {
        if (!port) return Promise.reject(new Error('Extension host is not connected.'));
        const id = ++requestNumber;
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => { pending.delete(id); reject(new Error('Studio extension request timed out.')); }, 15000);
          pending.set(id, { resolve, reject, timer });
          try { port.postMessage({ kind: 'request', id, method, payload: payload || {} }); }
          catch (error) { clearTimeout(timer); pending.delete(id); reject(error); }
        });
      }
      function disposable(dispose) {
        let active = true;
        return { dispose() { if (!active) return; active = false; dispose(); } };
      }
      function onEvent(name, callback) {
        if (typeof callback !== 'function') throw new TypeError('event handler must be a function');
        let handlers = eventHandlers.get(name);
        if (!handlers) { handlers = new Set(); eventHandlers.set(name, handlers); }
        handlers.add(callback);
        sendRequest('events.subscribe', { name }).catch(error => console.warn(error.message));
        const item = disposable(() => {
          handlers.delete(callback);
          if (!handlers.size) {
            eventHandlers.delete(name);
            sendRequest('events.unsubscribe', { name }).catch(() => {});
          }
        });
        subscriptions.push(item);
        return item;
      }
      function invokeCommand(commandId, args) {
        const handler = commandHandlers.get(commandId);
        if (!handler) return Promise.reject(new Error('That command is not registered in this extension.'));
        return Promise.resolve().then(() => handler(args || {}));
      }
      function handlePortMessage(message) {
        if (!message || typeof message !== 'object') return;
        if (message.kind === 'response') {
          const request = pending.get(message.id);
          if (!request) return;
          clearTimeout(request.timer);
          pending.delete(message.id);
          if (message.ok) request.resolve(message.result);
          else request.reject(new Error(message.error || 'Extension request failed.'));
          return;
        }
        if (message.kind === 'event') {
          const handlers = eventHandlers.get(message.event);
          if (handlers) handlers.forEach(callback => { try { callback(message.payload); } catch (error) { console.error('[studio extension event]', error); } });
          return;
        }
        if (message.kind === 'invoke') {
          const call = message.callbackId ? callbacks.get(message.callbackId) : null;
          const result = message.commandId ? invokeCommand(message.commandId, message.args) : (call ? Promise.resolve().then(() => call()) : Promise.resolve());
          Promise.resolve(result).then(value => {
            port.postMessage({ kind: 'invoke-result', callId: message.callId, ok: true, result: value == null ? null : value });
          }, error => {
            console.error('[studio extension command]', error);
            port.postMessage({ kind: 'invoke-result', callId: message.callId, ok: false, error: text(error && error.message || error).slice(0, 500) });
          });
          return;
        }
        if (message.kind === 'lifecycle' && message.event === 'deactivate') {
          Promise.resolve().then(() => typeof deactivate === 'function' ? deactivate() : undefined).finally(() => {
            subscriptions.slice().forEach(item => item.dispose());
          });
        }
      }
      function registerCommand(options) {
        if (!options || typeof options !== 'object' || typeof options.id !== 'string' || typeof options.run !== 'function') throw new TypeError('commands.register needs an id and run function');
        commandHandlers.set(options.id, options.run);
        sendRequest('commands.register', { id: options.id }).catch(error => {
          commandHandlers.delete(options.id);
          console.warn(error.message);
        });
        const item = disposable(() => {
          commandHandlers.delete(options.id);
          sendRequest('commands.unregister', { id: options.id }).catch(() => {});
        });
        subscriptions.push(item);
        return item;
      }
      function registerStatusBarItem(options) {
        if (!options || typeof options !== 'object' || typeof options.id !== 'string') throw new TypeError('statusBar.register needs an id');
        const callbackId = options.onClick && typeof options.onClick === 'function' ? 'status:' + options.id : '';
        if (callbackId) callbacks.set(callbackId, options.onClick);
        sendRequest('ui.statusBar.register', { id: options.id, text: text(options.text).slice(0, 80), callbackId }).catch(error => console.warn(error.message));
        const item = disposable(() => {
          callbacks.delete(callbackId);
          sendRequest('ui.statusBar.unregister', { id: options.id }).catch(() => {});
        });
        subscriptions.push(item);
        return item;
      }
      const studio = {
        version: '2.0',
        commands: {
          register: registerCommand,
          execute: (id, args) => sendRequest('commands.execute', { id, args: args || {} })
        },
        editor: {
          getActive: () => sendRequest('editor.getActive'),
          getText: () => sendRequest('editor.getText'),
          getSelection: () => sendRequest('editor.getSelection'),
          setText: value => sendRequest('editor.setText', { text: text(value) }),
          insertText: value => sendRequest('editor.insertText', { text: text(value) }),
          replaceSelection: value => sendRequest('editor.replaceSelection', { text: text(value) }),
          setSelection: (from, to) => sendRequest('editor.setSelection', { from, to }),
          saveActive: () => sendRequest('editor.saveActive')
        },
        workspace: {
          getProject: () => sendRequest('workspace.getProject'),
          listFiles: () => sendRequest('workspace.listFiles'),
          readFile: path => sendRequest('workspace.readFile', { path }),
          writeFile: (path, content) => sendRequest('workspace.writeFile', { path, content }),
          createFile: (path, content = '') => sendRequest('workspace.createFile', { path, content }),
          createFolder: path => sendRequest('workspace.createFolder', { path }),
          renameFile: (path, name) => sendRequest('workspace.renameFile', { path, name }),
          deleteFile: path => sendRequest('workspace.deleteFile', { path }),
          search: (query, options) => sendRequest('workspace.search', { query, options: options || {} })
        },
        ui: {
          registerPanel: options => {
            if (!options || typeof options.id !== 'string') throw new TypeError('ui.registerPanel needs a contributed panel id');
            sendRequest('ui.panel.register', { id: options.id }).catch(error => console.warn(error.message));
            return disposable(() => sendRequest('ui.panel.unregister', { id: options.id }).catch(() => {}));
          },
          openPanel: id => sendRequest('ui.panel.open', { id }),
          closePanel: () => sendRequest('ui.panel.close'),
          registerStatusBarItem,
          showInformationMessage: message => sendRequest('ui.notify', { message: text(message).slice(0, 500), level: 'info' }),
          showWarningMessage: message => sendRequest('ui.notify', { message: text(message).slice(0, 500), level: 'warning' }),
          openExternal: url => sendRequest('ui.openExternal', { url })
        },
        network: {
          fetch: async (url, options = {}) => {
            const response = await sendRequest('network.fetch', {
              url: text(url), method: text(options.method || 'GET').toUpperCase(),
              headers: options.headers || {}, body: options.body == null ? null : text(options.body)
            });
            return {
              ok: response.ok, status: response.status, statusText: response.statusText,
              headers: response.headers,
              text: async () => response.body,
              json: async () => JSON.parse(response.body)
            };
          }
        },
        storage: {
          get: (key, fallback) => sendRequest('storage.get', { key, fallback: fallback === undefined ? null : fallback }),
          set: (key, value) => sendRequest('storage.set', { key, value }),
          delete: key => sendRequest('storage.delete', { key }),
          keys: () => sendRequest('storage.keys')
        },
        events: { on: onEvent },
        bedrock: {
          getPackInfo: () => sendRequest('bedrock.getPackInfo'),
          writePackManifest: (path, manifest) => sendRequest('bedrock.writePackManifest', { path, manifest })
        }
      };
      function activate(init) {
        extensionId = init.id;
        port = init.port;
        port.onmessage = event => handlePortMessage(event.data);
        if (typeof port.start === 'function') port.start();
        const module = { exports: {} };
        const code = init.source + '\\n//# sourceURL=studio-extension-' + extensionId.replace(/[^a-z0-9._-]/gi, '_') + '.js';
        const factory = new Function('module', 'exports', 'studio', 'context', '\\'use strict\\';\\n' + code);
        const context = {
          extensionId,
          subscriptions,
          asAbsolutePath: path => text(path)
        };
        factory(module, module.exports, studio, context);
        moduleApi = module.exports;
        if (moduleApi && typeof moduleApi.deactivate === 'function') deactivate = () => moduleApi.deactivate();
        Promise.resolve().then(() => {
          if (moduleApi && typeof moduleApi.activate === 'function') return moduleApi.activate(context);
          if (typeof moduleApi === 'function') return moduleApi(context);
          return undefined;
        }).catch(error => {
          console.error('[studio extension activation]', error);
          sendRequest('runtime.error', { message: text(error && error.message || error).slice(0, 500) }).catch(() => {});
        });
      }
      window.addEventListener('message', function receive(event) {
        const data = event.data;
        if (event.source !== parent || !data || data.type !== 'studio-extension-init' || !event.ports || !event.ports[0]) return;
        window.removeEventListener('message', receive);
        activate({ id: data.id, source: data.source, port: event.ports[0] });
      });
      document.documentElement.style.cssText = 'height:100%;';
      document.body.style.cssText = 'min-height:100%;margin:0;box-sizing:border-box;background:#20242a;color:#e7eaf0;font:14px/1.45 system-ui,sans-serif;';
    })();`;
    return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none'"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><script>${bootstrap.replace(/<\//g, '<\\/')}<\/script></body></html>`;
  }

  const runtimeDocument = createRuntimeDocument();
  const panelOverlay = el('div');
  panelOverlay.id = 'ext-panel-overlay';
  panelOverlay.setAttribute('role', 'presentation');
  const panelBox = el('section');
  panelBox.id = 'ext-panel-box';
  panelBox.setAttribute('role', 'dialog');
  panelBox.setAttribute('aria-modal', 'true');
  panelBox.setAttribute('aria-labelledby', 'ext-panel-title');
  const panelHeader = el('header', 'ext-panel-header');
  const panelTitle = el('h2', '', 'Extension panel');
  panelTitle.id = 'ext-panel-title';
  const panelClose = el('button', '', 'Close');
  panelClose.type = 'button';
  panelClose.id = 'ext-panel-close';
  panelHeader.append(panelTitle, panelClose);
  const panelSlot = el('div');
  panelSlot.id = 'ext-panel-slot';
  panelBox.append(panelHeader, panelSlot);
  panelOverlay.appendChild(panelBox);
  document.body.appendChild(panelOverlay);

  function randomNonce() {
    const bytes = new Uint8Array(24);
    crypto.getRandomValues(bytes);
    return [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
  }

  function statusBar() {
    return document.getElementById('ext-status-bar');
  }

  function refreshStatusBar() {
    const bar = statusBar();
    bar.classList.toggle('show', bar.children.length > 0);
  }

  function removeRuntimeUi(runtime) {
    runtime.commandDisposers.forEach(dispose => { try { dispose(); } catch (_) {} });
    runtime.commandDisposers.clear();
    runtime.statusItems.forEach(item => item.remove());
    runtime.statusItems.clear();
    runtime.panels.clear();
    runtime.contextItems.clear();
    runtime.keybindings = [];
    refreshStatusBar();
    if (runtime.iframe?.isConnected) runtime.iframe.remove();
  }

  function response(runtime, id, result, error) {
    try {
      runtime.port?.postMessage(error
        ? { kind: 'response', id, ok: false, error: String(error.message || error).slice(0, 500) }
        : { kind: 'response', id, ok: true, result: result === undefined ? null : result });
    } catch (_) { /* The extension may have stopped during an async operation. */ }
  }

  function sendEvent(runtime, name, payload) {
    if (!runtime.subscriptions.has(name) || !runtime.port) return false;
    try {
      runtime.port.postMessage({ kind: 'event', event: name, payload });
      return true;
    } catch (error) {
      console.warn('Studio could not send an extension event:', error);
      return false;
    }
  }

  function commandMetadata(runtime, commandId) {
    return runtime.extension.manifest.contributes.commands.find(command => command.id === commandId) || null;
  }

  function runExtensionCommand(extensionId, commandId, args = {}) {
    const runtime = running.get(extensionId);
    if (!runtime || !runtime.commands.has(commandId) || runtime.stopped) return false;
    const callId = `invoke-${++runtime.invokeCounter}`;
    try { runtime.port.postMessage({ kind: 'invoke', callId, commandId, args }); }
    catch (_) { return false; }
    return true;
  }

  function registerPaletteCommand(runtime, commandId, metadata) {
    if (runtime.commandDisposers.has(commandId)) return;
    const register = window.studioRegisterCommand;
    if (typeof register !== 'function') return;
    const dispose = register({
      id: `extension:${runtime.extension.manifest.id}:${commandId}`,
      label: metadata.title,
      description: metadata.description || runtime.extension.manifest.name,
      aliases: runtime.extension.manifest.name,
      run: () => runExtensionCommand(runtime.extension.manifest.id, commandId)
    });
    runtime.commandDisposers.set(commandId, dispose);
  }

  function registerStatusItem(runtime, payload) {
    const id = String(payload.id || '');
    if (!/^[a-z0-9._-]{1,64}$/i.test(id)) throw new Error('Invalid status-bar item id.');
    const bar = statusBar();
    const key = `${runtime.extension.manifest.id}:${id}`;
    let button = runtime.statusItems.get(id);
    if (!button) {
      button = el('button', 'status-item');
      button.type = 'button';
      button.addEventListener('click', () => {
        if (button._callbackId) {
          try { runtime.port.postMessage({ kind: 'invoke', callbackId: button._callbackId, callId: `status-${Date.now()}` }); }
          catch (_) { /* Extension stopped. */ }
        }
      });
      runtime.statusItems.set(id, button);
      bar.appendChild(button);
    }
    button.textContent = String(payload.text || '').slice(0, 80);
    button._callbackId = payload.callbackId || '';
    button.dataset.owner = key;
    button.disabled = !payload.callbackId;
    button.setAttribute('aria-label', button.textContent || 'Extension status item');
    refreshStatusBar();
  }

  function contributionMenuItems(runtime, commandId) {
    if (!permissionGranted(runtime, 'ui.contextMenus')) return;
    runtime.extension.manifest.contributes.menus.filter(item => item.command === commandId).forEach(item => {
      runtime.contextItems.set(item.id, { id: item.id, title: item.title, commandId, location: item.location });
    });
  }

  function registerKeybindings(runtime, commandId) {
    if (!permissionGranted(runtime, 'ui.keybindings')) return;
    runtime.extension.manifest.contributes.keybindings.filter(item => item.command === commandId).forEach(item => {
      if (!runtime.keybindings.some(binding => binding.command === commandId && binding.key === item.key)) {
        runtime.keybindings.push({ command: commandId, key: item.key });
        window.studioRegisterExtensionShortcut?.(
          runtime.extension.manifest.id,
          commandId,
          runtime.extension.manifest.name,
          item.key,
          () => runExtensionCommand(runtime.extension.manifest.id, commandId)
        );
      }
    });
  }

  function parseKeybinding(key) {
    const parts = key.toLowerCase().split('+');
    const keyName = parts.pop();
    return {
      ctrl: parts.includes('ctrl'),
      meta: parts.includes('cmd'),
      alt: parts.includes('alt'),
      shift: parts.includes('shift'),
      key: keyName
    };
  }

  function matchesKeybinding(event, key) {
    const match = parseKeybinding(key);
    const actualKey = event.key.length === 1 ? event.key.toLowerCase() : event.key.toLowerCase();
    return actualKey === match.key && !!event.ctrlKey === match.ctrl && !!event.metaKey === match.meta &&
      !!event.altKey === match.alt && !!event.shiftKey === match.shift;
  }

  document.addEventListener('keydown', event => {
    if (window.studioShortcutManagerOwnsExtensions) return;
    if (event.defaultPrevented || event.repeat || panelOverlay.dataset.open === 'true') return;
    for (const runtime of running.values()) {
      for (const binding of runtime.keybindings) {
        if (matchesKeybinding(event, binding.key)) {
          event.preventDefault();
          event.stopPropagation();
          runExtensionCommand(runtime.extension.manifest.id, binding.command);
          return;
        }
      }
    }
  }, true);

  async function readNetworkResponse(responseObject) {
    if (!responseObject.body) return '';
    const reader = responseObject.body.getReader();
    const chunks = [];
    let size = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 1_000_000) {
        await reader.cancel();
        throw new Error('Network response exceeded the 1 MB limit.');
      }
      chunks.push(value);
    }
    const merged = new Uint8Array(size);
    let offset = 0;
    chunks.forEach(chunk => { merged.set(chunk, offset); offset += chunk.byteLength; });
    return new TextDecoder().decode(merged);
  }

  function eventPermission(name) {
    if (name === 'editor.wordClicked') return 'editor.wordClick';
    if (name.startsWith('editor.')) return 'editor.events';
    if (name.startsWith('workspace.')) return 'workspaceEvents.receive';
    if (name.startsWith('ui.')) return 'ui.panels';
    return null;
  }

  async function handleRequest(runtime, message) {
    const payload = message.payload && typeof message.payload === 'object' ? message.payload : {};
    const method = message.method;
    const textValue = value => typeof value === 'string' ? value : '';
    switch (method) {
      case 'commands.register': {
        requireGrant(runtime, 'ui.commands');
        const command = commandMetadata(runtime, textValue(payload.id));
        if (!command) throw new Error('Command id is not declared in manifest.contributes.commands.');
        runtime.commands.add(command.id);
        registerPaletteCommand(runtime, command.id, command);
        contributionMenuItems(runtime, command.id);
        registerKeybindings(runtime, command.id);
        refreshOpenDetails(runtime.extension.manifest.id);
        return { id: command.id };
      }
      case 'commands.unregister': {
        const id = textValue(payload.id);
        runtime.commands.delete(id);
        runtime.commandDisposers.get(id)?.();
        runtime.commandDisposers.delete(id);
        runtime.extension.manifest.contributes.menus.filter(item => item.command === id).forEach(item => runtime.contextItems.delete(item.id));
        runtime.keybindings.filter(item => item.command === id).forEach(() => {
          window.studioUnregisterExtensionShortcut?.(runtime.extension.manifest.id, id);
        });
        runtime.keybindings = runtime.keybindings.filter(item => item.command !== id);
        return true;
      }
      case 'commands.execute': {
        requireGrant(runtime, 'ui.commands');
        const id = textValue(payload.id);
        if (!runtime.commands.has(id)) throw new Error(`Command ${id} is not registered.`);
        const callId = `invoke-${++runtime.invokeCounter}`;
        runtime.pendingInvokes.set(callId, null);
        runtime.port.postMessage({ kind: 'invoke', callId, commandId: id, args: payload.args || {} });
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => { runtime.pendingInvokes.delete(callId); reject(new Error('Command did not finish within 15 seconds.')); }, 15000);
          runtime.pendingInvokes.set(callId, { resolve, reject, timer });
        });
      }
      case 'ui.statusBar.register':
        requireGrant(runtime, 'ui.statusBar');
        registerStatusItem(runtime, payload);
        return true;
      case 'ui.statusBar.unregister': {
        requireGrant(runtime, 'ui.statusBar');
        const id = textValue(payload.id);
        runtime.statusItems.get(id)?.remove();
        runtime.statusItems.delete(id);
        refreshStatusBar();
        return true;
      }
      case 'ui.panel.register': {
        requireGrant(runtime, 'ui.panels');
        const panel = runtime.extension.manifest.contributes.panels.find(item => item.id === textValue(payload.id));
        if (!panel) throw new Error('Panel id is not declared in manifest.contributes.panels.');
        runtime.panels.set(panel.id, panel);
        refreshOpenDetails(runtime.extension.manifest.id);
        return panel;
      }
      case 'ui.panel.unregister':
        requireGrant(runtime, 'ui.panels');
        runtime.panels.delete(textValue(payload.id));
        if (openPanelRuntime === runtime) closeExtensionPanel();
        refreshOpenDetails(runtime.extension.manifest.id);
        return true;
      case 'ui.panel.open': {
        requireGrant(runtime, 'ui.panels');
        const panel = runtime.panels.get(textValue(payload.id));
        if (!panel) throw new Error('Register this contributed panel before opening it.');
        openExtensionPanel(runtime, panel);
        return true;
      }
      case 'ui.panel.close':
        if (openPanelRuntime === runtime) closeExtensionPanel();
        return true;
      case 'ui.notify':
        requireGrant(runtime, 'ui.notifications');
        openToast(textValue(payload.message).slice(0, 500));
        return true;
      case 'ui.openExternal': {
        requireGrant(runtime, 'ui.externalLinks');
        let url;
        try { url = new URL(textValue(payload.url)); } catch { throw new Error('External links must be valid HTTPS URLs.'); }
        if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Only HTTPS links without embedded credentials can be opened.');
        window.open(url.href, '_blank', 'noopener,noreferrer');
        return true;
      }
      case 'editor.getActive':
      case 'editor.getText':
      case 'editor.getSelection': {
        requireGrant(runtime, 'editor.read');
        const tab = document.querySelector('#tab-bar .tab.active');
        const tabId = tab?.dataset.tab;
        const editor = tabId ? window.studioGetEditor?.(tabId) : null;
        if (!editor || !tab) return null;
        const value = editor.getValue();
        const selection = editor.getSelection();
        if (method === 'editor.getText') return value;
        if (method === 'editor.getSelection') return selection;
        return {
          tabId,
          fileName: tab.querySelector('.tab-label')?.textContent || 'untitled',
          language: editor.getOption('mode')?.name || String(editor.getOption('mode') || 'text'),
          text: value,
          selection,
          cursor: editor.getCursor()
        };
      }
      case 'editor.setText':
      case 'editor.insertText':
      case 'editor.replaceSelection':
      case 'editor.setSelection': {
        requireGrant(runtime, 'editor.modify');
        const tab = document.querySelector('#tab-bar .tab.active');
        const editor = tab ? window.studioGetEditor?.(tab.dataset.tab) : null;
        if (!editor) throw new Error('There is no active text editor.');
        if (method === 'editor.setText') editor.setValue(textValue(payload.text));
        else if (method === 'editor.insertText') editor.replaceSelection(textValue(payload.text), 'end');
        else if (method === 'editor.replaceSelection') editor.replaceSelection(textValue(payload.text));
        else {
          const from = normalizePosition(payload.from, editor.lineCount());
          const to = normalizePosition(payload.to, editor.lineCount());
          editor.setSelection(from, to);
        }
        return true;
      }
      case 'editor.saveActive': {
        requireGrant(runtime, 'editor.save');
        const tab = document.querySelector('#tab-bar .tab.active');
        if (!tab) throw new Error('There is no active tab to save.');
        await window.studioSaveTab?.(tab.dataset.tab);
        return true;
      }
      case 'workspace.getProject': {
        requireGrant(runtime, 'workspace.list');
        const project = workspaceSnapshot();
        return project ? { name: project.name, code: project.code, local: project.local, fileCount: project.files.length } : null;
      }
      case 'workspace.listFiles': {
        requireGrant(runtime, 'workspace.list');
        const project = workspaceSnapshot();
        if (!project) return [];
        return project.files.map(file => ({ id: String(file.id), name: String(file.name || ''), path: projectPath(file, project.files), type: file.type === 'folder' ? 'folder' : 'file' }));
      }
      case 'workspace.readFile':
        requireGrant(runtime, 'workspace.read');
        return readWorkspaceFile(textValue(payload.path));
      case 'workspace.writeFile':
        requireGrant(runtime, 'workspace.write');
        return writeWorkspaceFile(textValue(payload.path), textValue(payload.content));
      case 'workspace.createFile': {
        requireGrant(runtime, 'workspace.create');
        const project = workspaceSnapshot();
        if (!project?.local) throw new Error('File creation is currently supported in imported local packs only.');
        const path = textValue(payload.path);
        if (!Core.safeRelativePath(path) || path.endsWith('/')) throw new Error('Use a safe relative file path.');
        const content = textValue(payload.content);
        if (content.length > MAX_FILE_CHARS) throw new Error('File content must be under 1 MB.');
        if (project.files.some(file => projectPath(file, project.files) === path)) throw new Error(`A workspace item already exists at ${path}.`);
        const parts = path.split('/');
        const name = parts.pop();
        const parentPath = parts.join('/');
        const parent = parentPath ? project.files.find(file => file.type === 'folder' && projectPath(file, project.files) === parentPath) : null;
        if (parentPath && !parent) throw new Error(`Folder ${parentPath} does not exist.`);
        const file = await window.studioArchiveCreateItem?.(parent?.id ?? null, name, 'file');
        if (!file) throw new Error('Archive file creation is unavailable.');
        const entry = file.zip.file(file.zipPath, content);
        file.zipEntry = entry;
        if (file.fileEntry) file.fileEntry.zipEntry = entry;
        await window.studioPersistLocalArchiveWorkspace?.(project.workspace);
        window.studioExtensionEmit?.('workspace.filesChanged', { path, type: 'created' });
        return { path, id: String(file.id) };
      }
      case 'workspace.createFolder': {
        requireGrant(runtime, 'workspace.create');
        const project = workspaceSnapshot();
        if (!project?.local) throw new Error('Folder creation is currently supported in imported local packs only.');
        const path = textValue(payload.path);
        if (!Core.safeRelativePath(path) || path.endsWith('/')) throw new Error('Use a safe relative folder path.');
        if (project.files.some(file => projectPath(file, project.files) === path)) throw new Error(`A workspace item already exists at ${path}.`);
        const parts = path.split('/');
        const name = parts.pop();
        const parentPath = parts.join('/');
        const parent = parentPath ? project.files.find(file => file.type === 'folder' && projectPath(file, project.files) === parentPath) : null;
        if (parentPath && !parent) throw new Error(`Folder ${parentPath} does not exist.`);
        const folder = await window.studioArchiveCreateItem?.(parent?.id ?? null, name, 'folder');
        if (!folder) throw new Error('Archive folder creation is unavailable.');
        window.studioExtensionEmit?.('workspace.filesChanged', { path, type: 'created' });
        return { path, id: String(folder.id) };
      }
      case 'workspace.renameFile': {
        requireGrant(runtime, 'workspace.rename');
        const project = workspaceSnapshot();
        if (!project?.local) throw new Error('File rename is currently supported in imported local packs only.');
        const file = getWorkspaceNode(textValue(payload.path));
        const name = textValue(payload.name).trim();
        if (!file || !name || name.includes('/') || name.includes('\\')) throw new Error('Choose a valid new file name.');
        await window.studioArchiveRenameItem?.(file, name);
        window.studioExtensionEmit?.('workspace.filesChanged', { path: textValue(payload.path), type: 'renamed', name });
        return { name };
      }
      case 'workspace.deleteFile': {
        requireGrant(runtime, 'workspace.delete');
        const project = workspaceSnapshot();
        if (!project?.local) throw new Error('File deletion is currently supported in imported local packs only.');
        const file = getWorkspaceNode(textValue(payload.path));
        if (!file) throw new Error(`No workspace file exists at ${textValue(payload.path)}.`);
        const deleted = await window.studioArchiveDeleteItem?.(file);
        if (!deleted) return false;
        window.studioExtensionEmit?.('workspace.filesChanged', { path: textValue(payload.path), type: 'deleted' });
        return true;
      }
      case 'workspace.search':
        requireGrant(runtime, 'workspace.search');
        requireGrant(runtime, 'workspace.read');
        return searchWorkspace(textValue(payload.query), payload.options || {});
      case 'storage.get':
        requireGrant(runtime, 'storage.read');
        return getExtensionStorage(runtime, textValue(payload.key), payload.fallback);
      case 'storage.set':
        requireGrant(runtime, 'storage.write');
        setExtensionStorage(runtime, textValue(payload.key), payload.value);
        return true;
      case 'storage.delete':
        requireGrant(runtime, 'storage.write');
        deleteExtensionStorage(runtime, textValue(payload.key));
        return true;
      case 'storage.keys':
        requireGrant(runtime, 'storage.read');
        return Object.keys(getExtensionStorageObject(runtime));
      case 'network.fetch':
        return brokerFetch(runtime, payload);
      case 'events.subscribe': {
        const name = textValue(payload.name);
        if (!EVENT_NAMES.has(name)) throw new Error(`Unsupported event: ${name}.`);
        const key = eventPermission(name);
        if (key) requireGrant(runtime, key);
        runtime.subscriptions.add(name);
        return true;
      }
      case 'events.unsubscribe':
        runtime.subscriptions.delete(textValue(payload.name));
        return true;
      case 'bedrock.getPackInfo':
        requireGrant(runtime, 'bedrock.read');
        return getPackInfo();
      case 'bedrock.writePackManifest': {
        requireGrant(runtime, 'bedrock.modify');
        requireGrant(runtime, 'workspace.write');
        const path = textValue(payload.path);
        if (!/(^|\/)manifest\.json$/i.test(path) || !payload.manifest || typeof payload.manifest !== 'object') throw new Error('Pass an existing manifest.json path and a manifest object.');
        return writeWorkspaceFile(path, JSON.stringify(payload.manifest, null, 2));
      }
      case 'runtime.error':
        console.error(`${runtime.extension.manifest.name}: ${textValue(payload.message).slice(0, 500)}`);
        return true;
      default:
        throw new Error(`Unsupported Studio API method: ${String(method).slice(0, 80)}.`);
    }
  }

  function normalizePosition(position, lineCount) {
    if (!position || !Number.isInteger(position.line) || !Number.isInteger(position.ch)) throw new Error('Selection positions need integer line and ch values.');
    if (position.line < 0 || position.line >= lineCount || position.ch < 0 || position.ch > 1_000_000) throw new Error('Selection position is outside the active document.');
    return { line: position.line, ch: position.ch };
  }

  function getExtensionStorageObject(runtime) {
    const key = `${STORAGE_PREFIX}${runtime.extension.manifest.id}`;
    const value = parseStorage(key, {});
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  }

  function validateStorageKey(key) {
    if (!/^[a-z0-9._-]{1,80}$/i.test(key)) throw new Error('Storage keys must be 1–80 letters, numbers, dots, underscores, or hyphens.');
  }

  function getExtensionStorage(runtime, key, fallback) {
    validateStorageKey(key);
    const storage = getExtensionStorageObject(runtime);
    return Object.prototype.hasOwnProperty.call(storage, key) ? storage[key] : fallback;
  }

  function setExtensionStorage(runtime, key, value) {
    validateStorageKey(key);
    const storage = getExtensionStorageObject(runtime);
    const serialized = JSON.stringify(value);
    if (serialized === undefined) throw new Error('Extension storage accepts JSON values only.');
    storage[key] = JSON.parse(serialized);
    if (JSON.stringify(storage).length > MAX_STORAGE_CHARS) throw new Error('This extension’s storage limit is 64 KB.');
    writeStorage(`${STORAGE_PREFIX}${runtime.extension.manifest.id}`, storage);
  }

  function deleteExtensionStorage(runtime, key) {
    validateStorageKey(key);
    const storage = getExtensionStorageObject(runtime);
    delete storage[key];
    writeStorage(`${STORAGE_PREFIX}${runtime.extension.manifest.id}`, storage);
  }

  async function brokerFetch(runtime, payload) {
    const rawUrl = typeof payload.url === 'string' ? payload.url : '';
    let url;
    try { url = new URL(rawUrl); } catch { throw new Error('Network requests need a valid HTTPS URL.'); }
    if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Network requests are limited to HTTPS URLs without embedded credentials.');
    requireGrant(runtime, `network.origin:${url.origin}`);
    const method = String(payload.method || 'GET').toUpperCase();
    if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'].includes(method)) throw new Error(`Unsupported network method: ${method}.`);
    const headers = {};
    if (payload.headers && typeof payload.headers === 'object' && !Array.isArray(payload.headers)) {
      Object.entries(payload.headers).slice(0, 40).forEach(([name, value]) => {
        if (/^[a-z0-9!#$%&'*+.^_`|~-]+$/i.test(name) && typeof value === 'string' && value.length <= 4000) headers[name] = value;
      });
    }
    const body = payload.body == null ? undefined : String(payload.body);
    if (body && body.length > 256_000) throw new Error('Network request bodies are limited to 256 KB.');
    const responseObject = await fetch(url.href, {
      method,
      headers,
      body: ['GET', 'HEAD'].includes(method) ? undefined : body,
      mode: 'cors',
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      cache: 'no-store'
    });
    const responseBody = await readNetworkResponse(responseObject);
    return {
      ok: responseObject.ok,
      status: responseObject.status,
      statusText: responseObject.statusText.slice(0, 120),
      headers: [...responseObject.headers.entries()].slice(0, 40),
      body: responseBody
    };
  }

  async function searchWorkspace(query, options) {
    const needle = String(query || '');
    if (!needle || needle.length > 300) throw new Error('Search text must be 1–300 characters.');
    const project = workspaceSnapshot();
    if (!project) return [];
    const files = project.files.filter(file => file?.type === 'file').slice(0, 120);
    const results = [];
    const matchCase = options.matchCase === true;
    const sought = matchCase ? needle : needle.toLocaleLowerCase();
    for (const file of files) {
      if (results.length >= 300) break;
      const path = projectPath(file, project.files);
      let content;
      try { content = await readWorkspaceFile(path); } catch (_) { continue; }
      const lines = content.split('\n');
      for (let index = 0; index < lines.length && results.length < 300; index += 1) {
        const line = lines[index];
        const haystack = matchCase ? line : line.toLocaleLowerCase();
        const column = haystack.indexOf(sought);
        if (column >= 0) results.push({ path, line: index + 1, column: column + 1, preview: line.slice(0, 500) });
      }
    }
    return results;
  }

  async function getPackInfo() {
    const project = workspaceSnapshot();
    if (!project) return [];
    const files = project.files.filter(file => file?.type === 'file' && String(file.name).toLowerCase() === 'manifest.json').slice(0, 10);
    const results = [];
    for (const file of files) {
      const path = projectPath(file, project.files);
      try {
        const manifest = JSON.parse(await readWorkspaceFile(path));
        results.push({ path, manifest });
      } catch (_) { /* Ignore unreadable or malformed manifests. */ }
    }
    return results;
  }

  const running = new Map();
  let openPanelRuntime = null;
  let openPanelId = null;

  function openExtensionPanel(runtime, panel) {
    if (openPanelRuntime && openPanelRuntime !== runtime) closeExtensionPanel();
    if (!runtime.iframe.isConnected) panelSlot.appendChild(runtime.iframe);
    runtime.iframe.className = 'ext-runtime-iframe';
    runtime.iframe.style.display = 'block';
    panelTitle.textContent = `${runtime.extension.manifest.name} — ${panel.title}`;
    openPanelRuntime = runtime;
    openPanelId = panel.id;
    panelOverlay.dataset.open = 'true';
    panelOverlay.setAttribute('aria-hidden', 'false');
    runtime.subscriptions.add('ui.panelOpened');
    sendEvent(runtime, 'ui.panelOpened', { id: panel.id, title: panel.title });
    panelClose.focus();
  }

  function closeExtensionPanel() {
    const runtime = openPanelRuntime;
    const panelId = openPanelId;
    panelOverlay.dataset.open = 'false';
    panelOverlay.setAttribute('aria-hidden', 'true');
    if (runtime) {
      runtime.iframe.style.display = 'none';
      runtime.subscriptions.add('ui.panelClosed');
      sendEvent(runtime, 'ui.panelClosed', { id: panelId });
    }
    openPanelRuntime = null;
    openPanelId = null;
  }

  panelClose.addEventListener('click', closeExtensionPanel);
  panelOverlay.addEventListener('mousedown', event => { if (event.target === panelOverlay) closeExtensionPanel(); });
  document.addEventListener('keydown', event => { if (event.key === 'Escape' && openPanelRuntime) closeExtensionPanel(); });

  const ExtensionRuntime = {
    start(extension) {
      if (!extension || extension.needsReview || running.has(extension.manifest.id)) return;
      const manifest = extension.manifest;
      const source = extension.files[manifest.entry];
      if (typeof source !== 'string') return;
      const iframe = document.createElement('iframe');
      iframe.setAttribute('sandbox', 'allow-scripts');
      iframe.setAttribute('referrerpolicy', 'no-referrer');
      iframe.title = `${manifest.name} extension runtime`;
      iframe.className = 'ext-runtime-iframe';
      iframe.style.display = 'none';
      const runtime = {
        extension,
        iframe,
        port: null,
        grants: new Set(ExtensionData.getEffectiveGrants(extension)),
        commands: new Set(),
        commandDisposers: new Map(),
        statusItems: new Map(),
        panels: new Map(),
        contextItems: new Map(),
        keybindings: [],
        subscriptions: new Set(),
        pendingInvokes: new Map(),
        invokeCounter: 0,
        rateWindow: Date.now(),
        requestCount: 0,
        stopped: false
      };
      running.set(manifest.id, runtime);
      const nonce = randomNonce();
      iframe.addEventListener('load', () => {
        if (runtime.stopped || !iframe.contentWindow) return;
        const channel = new MessageChannel();
        runtime.port = channel.port1;
        runtime.port.onmessage = event => {
          const message = event.data;
          if (!message || typeof message !== 'object') return;
          if (message.kind === 'invoke-result') {
            const pending = runtime.pendingInvokes.get(message.callId);
            if (!pending) return;
            runtime.pendingInvokes.delete(message.callId);
            clearTimeout(pending.timer);
            if (message.ok) pending.resolve(message.result);
            else pending.reject(new Error(message.error || 'Extension command failed.'));
            return;
          }
          if (message.kind !== 'request' || !Number.isSafeInteger(message.id) || typeof message.method !== 'string') return;
          const serialized = (() => { try { return JSON.stringify(message.payload || {}).length; } catch { return Infinity; } })();
          if (serialized > MAX_RPC_CHARS) { response(runtime, message.id, null, new Error('Extension request exceeded the host message limit.')); return; }
          if (Date.now() - runtime.rateWindow > 1000) { runtime.rateWindow = Date.now(); runtime.requestCount = 0; }
          runtime.requestCount += 1;
          if (runtime.requestCount > 80) { response(runtime, message.id, null, new Error('Extension request rate limit exceeded.')); return; }
          Promise.resolve().then(() => handleRequest(runtime, message)).then(
            result => response(runtime, message.id, result),
            error => response(runtime, message.id, null, error)
          );
        };
        runtime.port.start?.();
        iframe.contentWindow.postMessage({
          type: 'studio-extension-init', nonce, id: manifest.id, source
        }, '*', [channel.port2]);
      }, { once: true });
      iframe.srcdoc = runtimeDocument;
      panelSlot.appendChild(iframe);
    },
    stop(id) {
      const runtime = running.get(id);
      if (!runtime) return;
      runtime.stopped = true;
      try { runtime.port?.postMessage({ kind: 'lifecycle', event: 'deactivate' }); } catch (_) {}
      runtime.pendingInvokes.forEach(pending => { clearTimeout(pending.timer); pending.reject(new Error('Extension stopped.')); });
      runtime.pendingInvokes.clear();
      window.studioUnregisterExtensionShortcut?.(id);
      if (openPanelRuntime === runtime) closeExtensionPanel();
      removeRuntimeUi(runtime);
      try { runtime.port?.close(); } catch (_) {}
      running.delete(id);
      refreshOpenDetails(id);
    },
    isRunning(id) { return running.has(id); },
    getCommands(id) { return [...(running.get(id)?.commands || [])].map(commandId => commandMetadata(running.get(id), commandId)).filter(Boolean); },
    getPanels(id) { return [...(running.get(id)?.panels.values() || [])]; },
    runCommand: runExtensionCommand,
    getContextItems(location) {
      const items = [];
      running.forEach(runtime => {
        runtime.contextItems.forEach(item => {
          if (item.location === location && runtime.commands.has(item.commandId)) {
            items.push({ extensionId: runtime.extension.manifest.id, commandId: item.commandId, title: item.title });
          }
        });
      });
      return items;
    },
    emit(name, payload) {
      if (!EVENT_NAMES.has(name)) return false;
      let delivered = false;
      running.forEach(runtime => { if (sendEvent(runtime, name, payload || {})) delivered = true; });
      return delivered;
    }
  };

  window.studioExtensionEmit = (name, payload) => ExtensionRuntime.emit(name, payload);
  window.studioGetExtensionContextItems = location => ExtensionRuntime.getContextItems(location);
  window.studioRunExtensionCommand = (extensionId, commandId, args) => ExtensionRuntime.runCommand(extensionId, commandId, args);
  window.openExtManager = tab => openExtManager(tab || 'installed');

  function renderPermissionList(container, manifest, selected = null, mode = 'display', effective = []) {
    container.replaceChildren();
    const entries = Core.permissionEntries(manifest.permissions);
    if (!entries.length) {
      container.appendChild(el('div', 'ext-empty', 'This extension requests no host capabilities.'));
      return;
    }
    const selectedSet = selected ? new Set(selected) : null;
    const grantedSet = new Set(effective);
    entries.forEach(entry => {
      const label = el('label', 'ext-permission-row');
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.dataset.grant = entry.key;
      input.checked = mode === 'review' ? selectedSet?.has(entry.key) === true : grantedSet.has(entry.key);
      if (mode !== 'review') input.disabled = true;
      const copy = el('span', 'ext-permission-copy');
      copy.append(el('strong', '', entry.label), el('small', '', entry.key));
      label.append(input, copy);
      container.appendChild(label);
    });
  }

  function selectedGrants(container) {
    return [...container.querySelectorAll('input[data-grant]:checked')].map(input => input.dataset.grant);
  }

  function makeButton(label, action, className = '') {
    const button = el('button', className, label);
    button.type = 'button';
    button.addEventListener('click', action);
    return button;
  }

  const extManagerOverlay = document.getElementById('ext-manager-overlay');
  const extList = document.getElementById('ext-list');
  let managerTab = 'installed';
  let pendingInstall = null;

  function openExtManager(tab = 'installed') {
    managerTab = tab === 'marketplace' ? 'marketplace' : 'installed';
    document.querySelectorAll('.ext-tab').forEach(item => item.classList.toggle('active', item.dataset.tab === managerTab));
    renderExtManagerList();
    extManagerOverlay.classList.add('show');
  }
  document.getElementById('ext-manager-close').addEventListener('click', () => extManagerOverlay.classList.remove('show'));
  document.querySelectorAll('.ext-tab').forEach(tab => tab.addEventListener('click', () => openExtManager(tab.dataset.tab)));

  function renderExtManagerList() {
    extList.replaceChildren();
    if (managerTab === 'marketplace') {
      extList.appendChild(el('div', 'ext-empty', 'No extension catalog is connected yet. Import a .studiomcbc package you trust to install an extension.'));
      return;
    }
    const installed = ExtensionData.getInstalledExtensions();
    if (!installed.length) {
      extList.appendChild(el('div', 'ext-empty', 'No extensions installed yet. Import a v2 .studiomcbc package to get started.'));
      return;
    }
    installed.forEach(extension => extList.appendChild(buildInstalledCard(extension)));
  }

  function buildInstalledCard(extension) {
    const manifest = extension.manifest;
    const card = el('article', `ext-card${extension.enabled ? '' : ' disabled'}`);
    const icon = el('div', 'ext-card-icon', (manifest.name || 'e').slice(0, 1).toLowerCase());
    icon.setAttribute('aria-hidden', 'true');
    const body = el('div', 'ext-card-body');
    const titleRow = el('div', 'ext-card-title-row');
    titleRow.append(el('strong', '', manifest.name), el('span', 'ext-card-id', manifest.id));
    const meta = el('div', 'ext-card-meta', `by ${manifest.author || 'unknown author'} · v${manifest.version} · ${extension.needsReview ? 'review required' : extension.enabled ? 'enabled' : 'disabled'}`);
    const description = el('div', 'ext-card-desc', manifest.description || 'No description provided.');
    const actions = el('div', 'ext-card-actions');
    actions.append(
      makeButton('Manage', () => openExtDetails(manifest.id)),
      makeButton(extension.enabled ? 'Disable' : 'Enable', () => toggleExtension(extension)),
      makeButton('Permissions', () => openExtPermissions(extension)),
      makeButton('Download', () => downloadExtension(extension)),
      makeButton('Uninstall', () => uninstallExtension(extension), 'ext-danger')
    );
    body.append(titleRow, meta, description, actions);
    card.append(icon, body);
    return card;
  }

  function toggleExtension(extension) {
    if (extension.enabled) {
      ExtensionData.setEnabled(extension.manifest.id, false);
      ExtensionRuntime.stop(extension.manifest.id);
    } else if (extension.needsReview) {
      openInstallReview({ manifest: extension.manifest, files: extension.files }, { source: 'imported', existing: true });
      return;
    } else {
      ExtensionData.setEnabled(extension.manifest.id, true);
      ExtensionRuntime.start(ExtensionData.getExtension(extension.manifest.id));
    }
    renderExtManagerList();
  }

  async function uninstallExtension(extension) {
    const id = extension.manifest.id;
    if (!(await window.studioPopup.confirm(`Uninstall “${extension.manifest.name}”?`))) return;
    ExtensionRuntime.stop(id);
    ExtensionData.uninstall(id);
    renderExtManagerList();
  }

  function downloadExtension(extension) {
    const pkg = { manifest: extension.manifest, files: extension.files };
    const blob = new Blob([JSON.stringify(pkg, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${extension.manifest.id}.studiomcbc`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  document.getElementById('ext-install-btn').addEventListener('click', event => {
    event.stopPropagation();
    document.getElementById('ext-install-menu').classList.toggle('show');
  });
  document.addEventListener('click', () => document.getElementById('ext-install-menu').classList.remove('show'));
  document.getElementById('ext-browse-btn').addEventListener('click', () => openExtManager('marketplace'));

  const importInput = document.getElementById('ext-import-input');
  document.getElementById('ext-import-btn').addEventListener('click', () => importInput.click());
  importInput.addEventListener('change', () => {
    const file = importInput.files?.[0];
    importInput.value = '';
    if (!file) return;
    if (file.size > Core.MAX_PACKAGE_CHARS * 4) {
      showImportError('The package is too large. The text package limit is 1.5 MB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const pkg = Core.validatePackage(JSON.parse(String(reader.result || '')));
        openInstallReview(pkg, { source: 'imported' });
      } catch (error) {
        showImportError(error.message || 'This is not a valid v2 .studiomcbc package.');
      }
    };
    reader.onerror = () => showImportError('Studio could not read that package file.');
    reader.readAsText(file);
  });

  function showImportError(message) {
    openExtManager('installed');
    const error = el('div', 'ext-import-error', message);
    extList.prepend(error);
  }

  function openInstallReview(pkg, meta) {
    pendingInstall = { pkg: Core.validatePackage(pkg), meta };
    renderExtDetailModal({ pkg: pendingInstall.pkg, meta, mode: 'install-review' });
    document.getElementById('ext-detail-overlay').classList.add('show');
  }

  function openExtDetails(id) {
    const extension = ExtensionData.getExtension(id);
    if (!extension) return;
    pendingInstall = null;
    renderExtDetailModal({ pkg: { manifest: extension.manifest, files: extension.files }, extension, mode: 'details' });
    document.getElementById('ext-detail-overlay').classList.add('show');
    renderDetailCommands(id);
  }

  function renderExtDetailModal({ pkg, meta = {}, extension = null, mode }) {
    const manifest = pkg.manifest;
    document.getElementById('ext-detail-name').dataset.extId = manifest.id;
    document.getElementById('ext-detail-name').textContent = manifest.name;
    document.getElementById('ext-detail-author').textContent = manifest.author || 'unknown author';
    document.getElementById('ext-detail-version').textContent = manifest.version;
    document.getElementById('ext-detail-description').textContent = manifest.description || 'No description provided.';
    const badge = document.getElementById('ext-detail-badge');
    badge.textContent = mode === 'install-review' ? 'unverified package' : extension?.source || 'imported';
    badge.className = 'ext-badge unverified';
    const warning = document.getElementById('ext-detail-warning');
    warning.textContent = mode === 'install-review'
      ? 'Installing runs the package code inside a separate sandbox. Approve only capabilities this extension needs.'
      : extension?.needsReview ? 'The installed package content changed. Review its requested capabilities before enabling it.' : '';
    warning.classList.toggle('show', mode === 'install-review' || !!extension?.needsReview);

    const permissionHeader = el('div', 'ext-section-label', mode === 'install-review' ? 'Requested capabilities · none approved by default' : 'Requested and approved capabilities');
    const permissions = document.getElementById('ext-detail-permissions');
    permissions.replaceChildren();
    renderPermissionList(permissions, manifest, [], mode === 'install-review' ? 'review' : 'display', extension ? ExtensionData.getEffectiveGrants(extension) : []);
    permissions.prepend(permissionHeader);

    const info = document.getElementById('ext-detail-info');
    info.replaceChildren();
    const details = [
      ['Studio API', 'v2'], ['Extension version', manifest.version],
      ['Manifest format', 'v2'], ['Extension ID', manifest.id],
      ['Source', mode === 'details' ? extension.source : 'Imported package']
    ];
    if (mode === 'details') details.push(['Installed', extension.installedAt]);
    details.forEach(([label, value]) => info.append(el('span', 'label', label), el('span', '', value)));

    const actions = document.getElementById('ext-detail-actions');
    actions.replaceChildren();
    if (mode === 'install-review') {
      const existing = ExtensionData.getExtension(manifest.id);
      if (existing) actions.appendChild(el('div', 'ext-update-note', 'This will replace the installed package. Previous grants will be discarded.'));
      actions.append(
        makeButton('Cancel', closeDetail),
        makeButton(existing ? 'Review & update' : 'Install & review', installPendingPackage, 'ext-primary')
      );
    } else {
      actions.append(
        makeButton(extension.enabled ? 'Disable' : 'Enable', () => toggleExtension(extension)),
        makeButton('Manage permissions', () => openExtPermissions(extension)),
        makeButton('Download package', () => downloadExtension(extension)),
        makeButton('Uninstall', () => uninstallExtension(extension), 'ext-danger')
      );
    }
    refreshOpenDetails(manifest.id);
  }

  function closeDetail() {
    pendingInstall = null;
    document.getElementById('ext-detail-overlay').classList.remove('show');
  }

  function installPendingPackage() {
    if (!pendingInstall) return;
    const { pkg, meta } = pendingInstall;
    const chosen = selectedGrants(document.getElementById('ext-detail-permissions'));
    ExtensionRuntime.stop(pkg.manifest.id);
    try {
      const extension = ExtensionData.install(pkg, chosen, meta.source || 'imported');
      pendingInstall = null;
      document.getElementById('ext-detail-overlay').classList.remove('show');
      if (extension?.enabled) ExtensionRuntime.start(extension);
      openExtManager('installed');
    } catch (error) {
      showImportError(error.message || 'Studio could not install this package.');
    }
  }

  function refreshOpenDetails(id) {
    if (document.getElementById('ext-detail-overlay')?.classList.contains('show') &&
      document.getElementById('ext-detail-name')?.dataset.extId === id) renderDetailCommands(id);
  }

  function renderDetailCommands(id) {
    if (document.getElementById('ext-detail-name')?.dataset.extId !== id) return;
    let section = document.getElementById('ext-detail-commands-section');
    if (!section) {
      section = el('div');
      section.id = 'ext-detail-commands-section';
      document.getElementById('ext-detail-permissions').insertAdjacentElement('afterend', section);
    }
    section.replaceChildren();
    const commands = ExtensionRuntime.getCommands(id);
    const panels = ExtensionRuntime.getPanels(id);
    if (!commands.length && !panels.length) return;
    if (commands.length) {
      section.appendChild(el('div', 'ext-section-label', 'Commands'));
      commands.forEach(command => {
        const row = el('div', 'ext-action-row');
        row.append(el('span', '', command.title), makeButton('Run', () => ExtensionRuntime.runCommand(id, command.id)));
        section.appendChild(row);
      });
    }
    if (panels.length) {
      section.appendChild(el('div', 'ext-section-label', 'Panels'));
      panels.forEach(panel => {
        const row = el('div', 'ext-action-row');
        row.append(el('span', '', panel.title), makeButton('Open', () => {
          const runtime = running.get(id);
          if (runtime) openExtensionPanel(runtime, panel);
        }));
        section.appendChild(row);
      });
    }
  }

  function openExtPermissions(extension) {
    const current = ExtensionData.getExtension(extension.manifest.id);
    if (!current) return;
    if (current.needsReview) {
      openInstallReview({ manifest: current.manifest, files: current.files }, { source: current.source, existing: true });
      return;
    }
    const title = document.getElementById('ext-perms-title');
    title.textContent = `${current.manifest.name} permissions`;
    title.dataset.extId = current.manifest.id;
    const list = document.getElementById('ext-perms-list');
    renderPermissionList(list, current.manifest, ExtensionData.getEffectiveGrants(current), 'review', []);
    list.querySelectorAll('input[data-grant]').forEach(input => {
      input.checked = ExtensionData.getEffectiveGrants(current).includes(input.dataset.grant);
    });
    document.getElementById('ext-perms-overlay').classList.add('show');
  }

  document.getElementById('ext-perms-save').addEventListener('click', () => {
    const id = document.getElementById('ext-perms-title').dataset.extId;
    const extension = ExtensionData.getExtension(id);
    if (!extension) return;
    const selected = selectedGrants(document.getElementById('ext-perms-list'));
    ExtensionData.setGrants(extension, selected);
    ExtensionRuntime.stop(id);
    const latest = ExtensionData.getExtension(id);
    if (latest?.enabled) ExtensionRuntime.start(latest);
    document.getElementById('ext-perms-overlay').classList.remove('show');
    renderExtManagerList();
  });

  document.getElementById('ext-perms-close').addEventListener('click', () => document.getElementById('ext-perms-overlay').classList.remove('show'));
  document.getElementById('ext-detail-close').addEventListener('click', closeDetail);

  // Extend existing command registrations with stable ids and duplicate labels.
  const startInstalled = () => ExtensionData.getInstalledExtensions().forEach(extension => {
    if (extension.enabled && !extension.needsReview) ExtensionRuntime.start(extension);
  });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startInstalled, { once: true });
  else startInstalled();

  // Public host hooks are intentionally narrow. Extensions can reach them only through the RPC broker.
  window.studioExtensions = Object.freeze({
    apiVersion: '2.0',
    openManager: openExtManager,
    emit: ExtensionRuntime.emit
  });
})();
