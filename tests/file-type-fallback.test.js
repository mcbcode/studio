const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

function extractFunction(source, name, args) {
  const escapedArgs = args.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = source.match(new RegExp(`function ${name}\\(${escapedArgs}\\) \\{[\\s\\S]*?\\n  \\}`));
  assert.ok(match, `${name} should exist`);
  return match[0];
}

test('unrecognized filenames use CodeMirror plain-text mode', () => {
  const editor = read('js/editor.js');
  const resolveMode = vm.runInNewContext(`(${extractFunction(editor, 'modeDetailsForFilename', 'name')})`, {
    CodeMirror: { findModeByFileName: () => null }
  });

  for (const filename of ['translations.lang', 'notes.md', 'unknown.extension']) {
    assert.equal(resolveMode(filename).spec, 'text/plain', filename);
  }
});

test('JSON filenames get JavaScript JSON mode and remain lintable', () => {
  const editor = read('js/editor.js');
  const resolveMode = vm.runInNewContext(`(${extractFunction(editor, 'modeDetailsForFilename', 'name')})`, {
    CodeMirror: { findModeByFileName: () => null }
  });
  const details = resolveMode('manifest.json');
  assert.equal(details.mode, 'javascript');
  assert.equal(details.spec.name, 'javascript');
  assert.equal(details.spec.json, true);

  const lintable = vm.runInNewContext(`(${extractFunction(editor, 'lintableFilename', 'name')})`);
  assert.equal(lintable('manifest.json'), true);
});

test('cloud JSON object and primitive payloads are serialized as editable text', () => {
  const cloud = read('js/cloud-projects.js');
  const normalize = vm.runInNewContext(`(${extractFunction(cloud, 'cloudContentToText', 'content, filename')})`);

  assert.equal(normalize({ format_version: 2, name: 'test' }, 'manifest.json'), '{\n  "format_version": 2,\n  "name": "test"\n}');
  assert.equal(normalize(null, 'settings.json'), 'null');
  assert.equal(normalize('{"name":"test"}', 'manifest.json'), '{"name":"test"}');
  assert.throws(() => normalize({ name: 'test' }, 'notes.txt'), /readable text/);
  assert.match(cloud, /loadCloudFile\(file\.save_id, file\.name\)/);
});

test('local file picker accepts multiple files and registers text and media in the explorer', () => {
  const html = read('index.html');
  const localInput = html.match(/<input\b[^>]*\bid="local-file-input"[^>]*>/);
  assert.ok(localInput, 'local file input should exist');
  assert.match(localInput[0], /\bmultiple\b/);
  assert.doesNotMatch(localInput[0], /\baccept=/, 'local file input should not filter by extension');

  const localFiles = read('js/local-files.js');
  assert.match(localFiles, /const files = \[\.\.\.localFileInput\.files\]/);
  assert.match(localFiles, /decodeTextBytes\(bytes, file\.name\)[\s\S]*?openTab\(id, file\.name, content, null, null, null, null, id\)/);
  assert.match(localFiles, /studioRegisterLocalExplorerFile\?\.\(\{ id, name: file\.name, mediaKind, source: file \}\)/);
});

test('local explorer rows reopen the exact registered tab and persist sidebar-only text files', () => {
  const cloud = read('js/cloud-projects.js');
  const editor = read('js/editor.js');
  assert.match(cloud, /LOCAL_EXPLORER_FILES_KEY/);
  assert.match(cloud, /window\.studioOpenLocalExplorerFile = id =>/);
  assert.match(cloud, /openTab\(file\.id, file\.name, file\.content, null, null, null, null, file\.id\)/);
  assert.match(cloud, /row\.dataset\.localExplorerFile = file\.id/);
  assert.match(editor, /localExplorerFileId: entry\.localExplorerFileId \|\| null/);
  assert.match(editor, /studioUpdateLocalExplorerFile\?\.\(editors\[id\]\.localExplorerFileId, \{ content: cm\.getValue\(\) \}\)/);
});

test('restoring open tabs excludes files from a different workspace', () => {
  const editor = read('js/editor.js');
  assert.match(editor, /if \(!activeWorkspace\?\.localArchive \|\| !localArchiveFile \|\| localArchiveFile\.workspace !== activeWorkspace\.workspace\) return/);
  assert.match(editor, /if \(!matchesProject\) return/);
  assert.match(editor, /window\.studioPrepareWorkspaceSwitch = async/);
});

test('cloud text fallback requires an available content source and only fetches HTTPS URLs', () => {
  const cloud = read('js/cloud-projects.js');
  assert.match(cloud, /if \(file\.save_id != null\) return loadCloudFile\(file\.save_id, file\.name\)/);
  assert.match(cloud, /if \(file\.content !== undefined\) return \{ content: cloudContentToText\(file\.content, file\.name\) \}/);
  assert.match(cloud, /if \(!urlValue\) throw new Error/);
  assert.match(cloud, /if \(url\.protocol !== 'https:'\) throw new Error/);
  assert.match(cloud, /return \{ content: await response\.text\(\) \}/);
});

test('imported packs fall back to a non-media file when no recognized text file exists', () => {
  const localFiles = read('js/local-files.js');
  assert.match(localFiles, /workspace\.files\.find\(entry => entry\.type === 'file' && !mediaKindForFilename\(entry\.name\)\)/);
});
