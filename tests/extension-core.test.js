const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const Core = require('../js/extension-core.js');

function packageFixture() {
  return {
    manifest: {
      formatVersion: 2,
      id: 'test.sample-tools',
      name: 'Sample Tools',
      version: '1.0.0',
      description: 'A test package.',
      author: 'test',
      entry: 'main.js',
      permissions: {
        editor: ['read', 'modify'],
        ui: ['commands', 'panels'],
        network: ['https://api.example.com']
      },
      contributes: {
        commands: [{ id: 'test.sample-tools.wrap', title: 'Wrap selection' }],
        panels: [{ id: 'test.sample-tools.panel', title: 'Sample panel' }],
        menus: [{ id: 'test.sample-tools.wrap-editor', title: 'Wrap selection', command: 'test.sample-tools.wrap', location: 'editor' }],
        keybindings: [{ command: 'test.sample-tools.wrap', key: 'Ctrl+Alt+W' }]
      }
    },
    files: { 'main.js': 'module.exports.activate = () => {};' }
  };
}

test('accepts a well-formed v2 package and normalizes optional contributions', () => {
  const normalized = Core.validatePackage(packageFixture());
  assert.equal(normalized.manifest.formatVersion, 2);
  assert.equal(normalized.manifest.entry, 'main.js');
  assert.equal(normalized.manifest.contributes.commands[0].id, 'test.sample-tools.wrap');
  assert.deepEqual(Core.permissionEntries(normalized.manifest.permissions).map(item => item.key), [
    'editor.read', 'editor.modify', 'ui.commands', 'ui.panels', 'network.origin:https://api.example.com'
  ]);
});

test('rejects legacy manifests and packages without their declared entry', () => {
  const legacy = packageFixture();
  legacy.manifest.formatVersion = 1;
  assert.throws(() => Core.validatePackage(legacy), /formatVersion: 2/);

  const missingEntry = packageFixture();
  missingEntry.manifest.entry = 'src/main.js';
  assert.throws(() => Core.validatePackage(missingEntry), /is missing/);
});

test('rejects path traversal, unknown scopes, and non-https network grants', () => {
  const unsafePath = packageFixture();
  unsafePath.files['../host.js'] = 'bad';
  assert.throws(() => Core.validatePackage(unsafePath), /Unsafe extension file path/);

  const unknownScope = packageFixture();
  unknownScope.manifest.permissions.editor = ['read', 'write'];
  assert.throws(() => Core.validatePackage(unknownScope), /Unknown permission/);

  const badOrigin = packageFixture();
  badOrigin.manifest.permissions.network = ['https://example.com/path'];
  assert.throws(() => Core.validatePackage(badOrigin), /exact HTTPS origin/);
});

test('requires namespaced contributed commands and valid keybindings', () => {
  const unscoped = packageFixture();
  unscoped.manifest.contributes.commands[0].id = 'other.doThing';
  assert.throws(() => Core.validatePackage(unscoped), /must start with test.sample-tools/);

  const badKey = packageFixture();
  badKey.manifest.contributes.keybindings[0].key = 'Ctrl+Shift+Alt+Meta+W';
  assert.throws(() => Core.validatePackage(badKey), /Unsupported keybinding/);

  const reservedKey = packageFixture();
  reservedKey.manifest.contributes.keybindings[0].key = 'Ctrl+Shift+P';
  assert.throws(() => Core.validatePackage(reservedKey), /reserved by Studio or the browser/);

  const duplicateModifier = packageFixture();
  duplicateModifier.manifest.contributes.keybindings[0].key = 'Ctrl+Ctrl+Alt+W';
  assert.throws(() => Core.validatePackage(duplicateModifier), /Duplicate modifier/);

  const unmodifiedKey = packageFixture();
  unmodifiedKey.manifest.contributes.keybindings[0].key = 'W';
  assert.throws(() => Core.validatePackage(unmodifiedKey), /needs a Ctrl, Cmd, or Alt modifier/);

  const browserKey = packageFixture();
  browserKey.manifest.contributes.keybindings[0].key = 'Ctrl+O';
  assert.throws(() => Core.validatePackage(browserKey), /reserved by Studio or the browser/);
});

test('requires an explicit permissions object and fingerprints packages with SHA-256', () => {
  const missingPermissions = packageFixture();
  delete missingPermissions.manifest.permissions;
  assert.throws(() => Core.validatePackage(missingPermissions), /manifest.permissions must be an object/);

  const normalized = Core.validatePackage(packageFixture());
  const stable = JSON.stringify({
    manifest: normalized.manifest,
    files: Object.keys(normalized.files).sort().map(path => [path, normalized.files[path]])
  });
  const expected = `sha256-${createHash('sha256').update(stable).digest('hex')}`;
  assert.equal(Core.fingerprint(packageFixture()), expected);
});

test('fingerprint changes when package source changes', () => {
  const original = packageFixture();
  const changed = packageFixture();
  changed.files['main.js'] += '\n// changed';
  assert.notEqual(Core.fingerprint(original), Core.fingerprint(changed));
  assert.equal(Core.fingerprint(original), Core.fingerprint(packageFixture()));
});

test('supports the granular editor word-click permission', () => {
  const pkg = packageFixture();
  pkg.manifest.permissions = { editor: ['wordClick'] };
  const normalized = Core.validatePackage(pkg);
  assert.deepEqual(Core.permissionEntries(normalized.manifest.permissions).map(item => item.key), ['editor.wordClick']);
  assert.equal(Core.PERMISSION_SCOPES.editor.wordClick, 'Receive Ctrl/Cmd-clicked editor words');
});

test('ships a valid Bedrock Wiki search extension package with minimal grants', () => {
  const packagePath = `${__dirname}/../examples/extensions/bedrock-wiki-search.studiomcbc`;
  const pkg = JSON.parse(fs.readFileSync(packagePath, 'utf8'));
  const normalized = Core.validatePackage(pkg);
  assert.equal(normalized.manifest.id, 'mcbcode.bedrock-wiki-search');
  assert.equal(normalized.manifest.version, '1.1.0');
  assert.deepEqual(normalized.manifest.permissions.editor, ['wordClick']);
  assert.deepEqual(normalized.manifest.permissions.ui, ['externalLinks']);
  assert.deepEqual(normalized.manifest.permissions.network, ['https://n9zhayjqii-dsn.algolia.net']);
  assert.match(normalized.files['main.js'], /editor\.wordClicked/);
  assert.match(normalized.files['main.js'], /wiki-bedrock/);
  assert.match(normalized.files['main.js'], /url\.origin === 'https:\/\/wiki\.bedrock\.dev'/);
  assert.doesNotMatch(normalized.files['main.js'], /google\.com/);
});
