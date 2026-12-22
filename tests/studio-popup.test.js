const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const jsDir = path.join(root, 'js');
const appScripts = fs.readdirSync(jsDir)
  .filter(name => name.endsWith('.js') && name !== 'studio-popup.js')
  .map(name => path.join(jsDir, name));

function readPopupModule() {
  return fs.readFileSync(path.join(jsDir, 'studio-popup.js'), 'utf8');
}

test('app-owned JavaScript does not call native browser popups', () => {
  const nativePopupCall = /(^|[^.$\w])(?:window\.)?(?:alert|confirm|prompt)\s*\(/m;
  const offenders = appScripts.filter(file => nativePopupCall.test(fs.readFileSync(file, 'utf8')));
  assert.deepEqual(offenders, []);
});

test('confirmation dialogs focus yes so Enter accepts', () => {
  const source = readPopupModule();
  assert.match(source, /primaryButton\.textContent = isConfirm \? 'yes'/);
  assert.match(source, /primaryButton\.focus/);
  assert.match(source, /if \(isPrompt\) \{\s*input\.focus/);
  assert.match(source, /event\.preventDefault\(\);[\s\S]*?close\(active\.type === 'confirm' \? true/);
});
