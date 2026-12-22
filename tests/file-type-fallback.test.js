const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

test('unrecognized filenames use CodeMirror plain-text mode', () => {
  const editor = read('js/editor.js');
  const match = editor.match(/function modeDetailsForFilename\(name\) \{[\s\S]*?\n  \}/);
  assert.ok(match, 'filename mode resolver should exist');
  const resolveMode = vm.runInNewContext(`(${match[0]})`, {
    CodeMirror: { findModeByFileName: () => null }
  });

  for (const filename of ['translations.lang', 'notes.md', 'unknown.extension']) {
    assert.equal(resolveMode(filename).spec, 'text/plain', filename);
  }
});

test('local file picker accepts unfamiliar extensions and opens non-media files as text', () => {
  const html = read('index.html');
  const localInput = html.match(/<input\b[^>]*\bid="local-file-input"[^>]*>/);
  assert.ok(localInput, 'local file input should exist');
  assert.doesNotMatch(localInput[0], /\baccept=/, 'local file input should not filter by extension');

  const localFiles = read('js/local-files.js');
  assert.match(localFiles, /const content = decodeTextBytes\(bytes, file\.name\);[\s\S]*?openTab\(id, file\.name, content\)/);
});

test('cloud text fallback requires an available content source and only fetches HTTPS URLs', () => {
  const cloud = read('js/cloud-projects.js');
  assert.match(cloud, /if \(file\.save_id != null\) return loadCloudFile\(file\.save_id\)/);
  assert.match(cloud, /if \(typeof file\.content === 'string'\) return \{ content: file\.content \}/);
  assert.match(cloud, /if \(!urlValue\) throw new Error/);
  assert.match(cloud, /if \(url\.protocol !== 'https:'\) throw new Error/);
  assert.match(cloud, /return \{ content: await response\.text\(\) \}/);
});

test('imported packs fall back to a non-media file when no recognized text file exists', () => {
  const localFiles = read('js/local-files.js');
  assert.match(localFiles, /workspace\.files\.find\(entry => entry\.type === 'file' && !mediaKindForFilename\(entry\.name\)\)/);
});
