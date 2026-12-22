(function attachStudioExtensionCore(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.StudioExtensionCore = api;
})(typeof globalThis === 'object' ? globalThis : this, function createStudioExtensionCore() {
  'use strict';

  const MAX_PACKAGE_CHARS = 1_500_000;
  const MAX_SOURCE_CHARS = 1_000_000;
  const MAX_FILES = 128;
  const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{2,63}$/i;
  const COMMAND_PATTERN = /^[a-z0-9][a-z0-9._-]{2,95}$/i;
  const KEY_PATTERN = /^(?:(?:ctrl|cmd|alt|shift)\+){0,3}[a-z0-9/]+$/i;
  const SHA256_K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];
  const PERMISSION_SCOPES = Object.freeze({
    workspace: Object.freeze({
      list: 'List workspace files',
      read: 'Read workspace files',
      write: 'Write existing files',
      create: 'Create files and folders',
      rename: 'Rename files and folders',
      delete: 'Delete files and folders',
      search: 'Search file contents'
    }),
    editor: Object.freeze({
      read: 'Read the active editor and selection',
      modify: 'Change editor contents and selection',
      save: 'Save the active file',
      events: 'Receive editor lifecycle events',
      wordClick: 'Receive Ctrl/Cmd-clicked editor words'
    }),
    ui: Object.freeze({
      commands: 'Register command-palette commands',
      panels: 'Open extension panels',
      statusBar: 'Add status-bar items',
      contextMenus: 'Add editor and file context-menu items',
      keybindings: 'Register keyboard shortcuts',
      notifications: 'Show Studio notifications',
      externalLinks: 'Open external HTTPS links'
    }),
    storage: Object.freeze({
      read: 'Read this extension’s private settings',
      write: 'Write this extension’s private settings'
    }),
    bedrock: Object.freeze({
      read: 'Read Bedrock pack manifests',
      modify: 'Update Bedrock pack manifests'
    }),
    workspaceEvents: Object.freeze({
      receive: 'Receive workspace lifecycle events'
    })
  });

  function isPlainObject(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
  }

  function boundedString(value, field, max, required = false) {
    if (typeof value !== 'string') throw new Error(`${field} must be a string.`);
    const result = value.trim();
    if (required && !result) throw new Error(`${field} is required.`);
    if (result.length > max) throw new Error(`${field} must be ${max} characters or fewer.`);
    return result;
  }

  function safeRelativePath(value) {
    if (typeof value !== 'string' || !value || value.length > 180) return false;
    if (value.includes('\\') || value.startsWith('/') || /^[a-z]:/i.test(value)) return false;
    const parts = value.split('/');
    return parts.every(part => part && part !== '.' && part !== '..' && !/[\u0000-\u001f]/.test(part));
  }

  function normalizePermissions(input) {
    if (input == null) input = {};
    if (!isPlainObject(input)) throw new Error('manifest.permissions must be an object.');
    const result = Object.create(null);

    Object.keys(input).forEach(category => {
      if (category === 'network') {
        if (!Array.isArray(input.network)) throw new Error('permissions.network must be an array of HTTPS origins.');
        const origins = [...new Set(input.network.map((value, index) => {
          const origin = boundedString(value, `permissions.network[${index}]`, 240, true);
          let parsed;
          try { parsed = new URL(origin); }
          catch { throw new Error(`permissions.network[${index}] must be a valid HTTPS origin.`); }
          if (parsed.protocol !== 'https:' || parsed.origin !== origin || parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) {
            throw new Error(`permissions.network[${index}] must be an exact HTTPS origin, such as https://api.example.com.`);
          }
          return origin;
        }))];
        result.network = origins;
        return;
      }
      const scopes = PERMISSION_SCOPES[category];
      if (!scopes) throw new Error(`Unknown permission category: ${category}.`);
      if (!Array.isArray(input[category])) throw new Error(`permissions.${category} must be an array.`);
      const values = [...new Set(input[category].map(value => boundedString(value, `permissions.${category} item`, 40, true)))];
      values.forEach(value => {
        if (!Object.prototype.hasOwnProperty.call(scopes, value)) throw new Error(`Unknown permission: ${category}.${value}.`);
      });
      result[category] = values;
    });

    return result;
  }

  function permissionEntries(permissions) {
    const entries = [];
    Object.keys(PERMISSION_SCOPES).forEach(category => {
      const scopes = permissions?.[category];
      if (!Array.isArray(scopes)) return;
      scopes.forEach(scope => {
        const label = PERMISSION_SCOPES[category][scope];
        if (label) entries.push({ key: `${category}.${scope}`, category, scope, label });
      });
    });
    (permissions?.network || []).forEach(origin => {
      entries.push({ key: `network.origin:${origin}`, category: 'network', scope: origin, label: `Network requests to ${origin}` });
    });
    return entries;
  }

  function normalizeKeybinding(value) {
    const parts = value.toLowerCase().split('+');
    const key = parts.pop();
    const modifiers = parts.slice().sort();
    if (new Set(modifiers).size !== modifiers.length) throw new Error(`Duplicate modifier in keybinding: ${value}.`);
    return [...modifiers, key].join('+');
  }

  const RESERVED_KEYBINDINGS = new Set([
    'ctrl+s', 'cmd+s', 'ctrl+p', 'cmd+p', 'ctrl+shift+p', 'cmd+shift+p',
    'ctrl+f', 'cmd+f', 'ctrl+h', 'cmd+h', 'alt+cmd+f', 'ctrl+w', 'cmd+w',
    'ctrl+o', 'cmd+o', 'ctrl+t', 'cmd+t', 'ctrl+n', 'cmd+n', 'ctrl+l', 'cmd+l',
    'ctrl+j', 'cmd+j', 'ctrl+shift+j', 'ctrl+shift+i', 'ctrl+shift+n', 'ctrl+shift+w',
    'ctrl+tab', 'ctrl+shift+tab', 'ctrl+c', 'cmd+c', 'ctrl+x', 'cmd+x',
    'ctrl+v', 'cmd+v', 'ctrl+a', 'cmd+a', 'ctrl+z', 'cmd+z', 'ctrl+y',
    'ctrl+d', 'cmd+d', 'ctrl+shift+d', 'cmd+shift+d', 'ctrl+shift+l', 'cmd+shift+l',
    'ctrl+/', 'cmd+/', 'cmd+q', 'ctrl+r', 'cmd+r'
  ]);

  function normalizeContributions(input, extensionId) {
    if (input == null) input = {};
    if (!isPlainObject(input)) throw new Error('manifest.contributes must be an object.');
    const contributions = { commands: [], panels: [], menus: [], keybindings: [] };
    const seen = new Set();

    if (input.commands != null) {
      if (!Array.isArray(input.commands) || input.commands.length > 100) throw new Error('contributes.commands must be an array of at most 100 commands.');
      contributions.commands = input.commands.map((item, index) => {
        if (!isPlainObject(item)) throw new Error(`contributes.commands[${index}] must be an object.`);
        const id = boundedString(item.id, `contributes.commands[${index}].id`, 96, true);
        const title = boundedString(item.title, `contributes.commands[${index}].title`, 80, true);
        const description = boundedString(item.description || '', `contributes.commands[${index}].description`, 240);
        if (!COMMAND_PATTERN.test(id) || !id.toLowerCase().startsWith(`${extensionId.toLowerCase()}.`)) throw new Error(`Command id ${id} must start with ${extensionId}.`);
        if (seen.has(id)) throw new Error(`Duplicate contribution id: ${id}.`);
        seen.add(id);
        return { id, title, description };
      });
    }

    if (input.panels != null) {
      if (!Array.isArray(input.panels) || input.panels.length > 32) throw new Error('contributes.panels must be an array of at most 32 panels.');
      contributions.panels = input.panels.map((item, index) => {
        if (!isPlainObject(item)) throw new Error(`contributes.panels[${index}] must be an object.`);
        const id = boundedString(item.id, `contributes.panels[${index}].id`, 96, true);
        const title = boundedString(item.title, `contributes.panels[${index}].title`, 80, true);
        if (!COMMAND_PATTERN.test(id) || !id.toLowerCase().startsWith(`${extensionId.toLowerCase()}.`)) throw new Error(`Panel id ${id} must start with ${extensionId}.`);
        if (seen.has(id)) throw new Error(`Duplicate contribution id: ${id}.`);
        seen.add(id);
        return { id, title };
      });
    }

    const commandIds = new Set(contributions.commands.map(item => item.id));
    if (input.menus != null) {
      const allowedLocations = new Set(['editor', 'tab', 'explorer', 'page']);
      if (!Array.isArray(input.menus) || input.menus.length > 100) throw new Error('contributes.menus must be an array of at most 100 menu items.');
      contributions.menus = input.menus.map((item, index) => {
        if (!isPlainObject(item)) throw new Error(`contributes.menus[${index}] must be an object.`);
        const id = boundedString(item.id, `contributes.menus[${index}].id`, 96, true);
        const title = boundedString(item.title, `contributes.menus[${index}].title`, 80, true);
        const command = boundedString(item.command, `contributes.menus[${index}].command`, 96, true);
        const location = boundedString(item.location, `contributes.menus[${index}].location`, 24, true);
        if (!ID_PATTERN.test(id) || !id.toLowerCase().startsWith(`${extensionId.toLowerCase()}.`)) throw new Error(`Menu id ${id} must start with ${extensionId}.`);
        if (!allowedLocations.has(location)) throw new Error(`Unsupported menu location: ${location}.`);
        if (!commandIds.has(command)) throw new Error(`Menu command ${command} must be listed in contributes.commands.`);
        return { id, title, command, location };
      });
    }

    if (input.keybindings != null) {
      if (!Array.isArray(input.keybindings) || input.keybindings.length > 100) throw new Error('contributes.keybindings must be an array of at most 100 keybindings.');
      contributions.keybindings = input.keybindings.map((item, index) => {
        if (!isPlainObject(item)) throw new Error(`contributes.keybindings[${index}] must be an object.`);
        const command = boundedString(item.command, `contributes.keybindings[${index}].command`, 96, true);
        const key = boundedString(item.key, `contributes.keybindings[${index}].key`, 48, true);
        if (!commandIds.has(command)) throw new Error(`Keybinding command ${command} must be listed in contributes.commands.`);
        if (!KEY_PATTERN.test(key)) throw new Error(`Unsupported keybinding: ${key}.`);
        const normalizedKey = normalizeKeybinding(key);
        if (!normalizedKey.split('+').some(part => ['ctrl', 'cmd', 'alt'].includes(part))) throw new Error(`Keybinding ${key} needs a Ctrl, Cmd, or Alt modifier.`);
        if (RESERVED_KEYBINDINGS.has(normalizedKey)) throw new Error(`Keybinding ${key} is reserved by Studio or the browser.`);
        return { command, key };
      });
    }

    return contributions;
  }

  function validatePackage(raw) {
    if (!isPlainObject(raw) || !isPlainObject(raw.manifest) || !isPlainObject(raw.files)) {
      throw new Error('A v2 extension package must contain manifest and files objects.');
    }
    if (raw.manifest.formatVersion !== 2) throw new Error('Unsupported extension manifest. Expected formatVersion: 2.');
    const manifest = raw.manifest;
    if (!Object.prototype.hasOwnProperty.call(manifest, 'permissions')) throw new Error('manifest.permissions must be an object, even when the extension requests no capabilities.');
    const id = boundedString(manifest.id, 'manifest.id', 64, true);
    if (!ID_PATTERN.test(id)) throw new Error('manifest.id must use letters, numbers, dots, underscores, or hyphens.');
    const entry = boundedString(manifest.entry, 'manifest.entry', 180, true);
    if (!safeRelativePath(entry)) throw new Error('manifest.entry must be a safe relative file path.');

    const files = Object.create(null);
    const fileNames = Object.keys(raw.files);
    if (!fileNames.length || fileNames.length > MAX_FILES) throw new Error(`files must contain between 1 and ${MAX_FILES} source files.`);
    let totalChars = 0;
    fileNames.forEach(name => {
      if (!safeRelativePath(name)) throw new Error(`Unsafe extension file path: ${name}.`);
      const content = raw.files[name];
      if (typeof content !== 'string') throw new Error(`Extension file ${name} must contain text.`);
      if (content.length > MAX_SOURCE_CHARS) throw new Error(`Extension file ${name} exceeds the 1 MB source limit.`);
      totalChars += name.length + content.length;
      files[name] = content;
    });
    if (!Object.prototype.hasOwnProperty.call(files, entry)) throw new Error(`Entry file ${entry} is missing from files.`);
    if (totalChars > MAX_PACKAGE_CHARS) throw new Error('Extension package exceeds the 1.5 MB text limit.');

    const normalizedManifest = {
      formatVersion: 2,
      id,
      name: boundedString(manifest.name, 'manifest.name', 80, true),
      version: boundedString(manifest.version, 'manifest.version', 40, true),
      description: boundedString(manifest.description || '', 'manifest.description', 500),
      author: boundedString(manifest.author || '', 'manifest.author', 80),
      entry,
      permissions: normalizePermissions(manifest.permissions),
      contributes: normalizeContributions(manifest.contributes, id)
    };

    return { manifest: normalizedManifest, files };
  }

  function sha256Hex(value) {
    const input = new TextEncoder().encode(value);
    const paddedLength = Math.ceil((input.length + 9) / 64) * 64;
    const bytes = new Uint8Array(paddedLength);
    bytes.set(input);
    bytes[input.length] = 0x80;
    const bitLength = input.length * 8;
    const view = new DataView(bytes.buffer);
    view.setUint32(paddedLength - 8, Math.floor(bitLength / 0x100000000));
    view.setUint32(paddedLength - 4, bitLength >>> 0);

    const hash = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    const words = new Uint32Array(64);
    const rotateRight = (word, bits) => (word >>> bits) | (word << (32 - bits));
    for (let offset = 0; offset < paddedLength; offset += 64) {
      for (let index = 0; index < 16; index += 1) words[index] = view.getUint32(offset + index * 4);
      for (let index = 16; index < 64; index += 1) {
        const x = words[index - 15];
        const y = words[index - 2];
        const sigma0 = rotateRight(x, 7) ^ rotateRight(x, 18) ^ (x >>> 3);
        const sigma1 = rotateRight(y, 17) ^ rotateRight(y, 19) ^ (y >>> 10);
        words[index] = (words[index - 16] + sigma0 + words[index - 7] + sigma1) >>> 0;
      }
      let [a, b, c, d, e, f, g, h] = hash;
      for (let index = 0; index < 64; index += 1) {
        const sum1 = rotateRight(e, 6) ^ rotateRight(e, 11) ^ rotateRight(e, 25);
        const choose = (e & f) ^ (~e & g);
        const temp1 = (h + sum1 + choose + SHA256_K[index] + words[index]) >>> 0;
        const sum0 = rotateRight(a, 2) ^ rotateRight(a, 13) ^ rotateRight(a, 22);
        const majority = (a & b) ^ (a & c) ^ (b & c);
        const temp2 = (sum0 + majority) >>> 0;
        h = g; g = f; f = e; e = (d + temp1) >>> 0;
        d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
      }
      hash[0] = (hash[0] + a) >>> 0; hash[1] = (hash[1] + b) >>> 0;
      hash[2] = (hash[2] + c) >>> 0; hash[3] = (hash[3] + d) >>> 0;
      hash[4] = (hash[4] + e) >>> 0; hash[5] = (hash[5] + f) >>> 0;
      hash[6] = (hash[6] + g) >>> 0; hash[7] = (hash[7] + h) >>> 0;
    }
    return hash.map(word => word.toString(16).padStart(8, '0')).join('');
  }

  function fingerprint(pkg) {
    const normalized = validatePackage(pkg);
    const stable = JSON.stringify({
      manifest: normalized.manifest,
      files: Object.keys(normalized.files).sort().map(path => [path, normalized.files[path]])
    });
    return `sha256-${sha256Hex(stable)}`;
  }

  return Object.freeze({
    MAX_PACKAGE_CHARS,
    MAX_SOURCE_CHARS,
    PERMISSION_SCOPES,
    fingerprint,
    permissionEntries,
    safeRelativePath,
    validatePackage
  });
});
