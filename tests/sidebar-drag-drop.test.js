const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

function extractFunction(source, name) {
  const start = source.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, `${name} should exist`);
  const open = source.indexOf('{', start);
  let depth = 0;
  for (let index = open; index < source.length; index++) {
    if (source[index] === '{') depth++;
    if (source[index] === '}') {
      depth--;
      if (depth === 0) return source.slice(start, index + 1);
    }
  }
  assert.fail(`${name} should have a closing brace`);
}

function makeMovePlan() {
  const source = read('js/local-files.js');
  const names = ['safeArchivePath', 'archivePhysicalPath', 'archiveNodeDescendants', 'archiveHasSibling', 'getArchiveMovePlan'];
  const declarations = names.map(name => extractFunction(source, name)).join('\n');
  return vm.runInNewContext(`${declarations}\ngetArchiveMovePlan`, {});
}

function makeTree() {
  const zip = {};
  const rootFolder = { id: 'root', name: 'root', type: 'folder', parent_id: null, virtualPath: 'root', virtualPrefix: '', zipPath: '', zip, virtualRoot: false };
  const source = { id: 'source', name: 'source', type: 'folder', parent_id: 'root', virtualPath: 'root/source', virtualPrefix: '', zipPath: 'root/source', zip };
  const child = { id: 'child', name: 'child', type: 'folder', parent_id: 'source', virtualPath: 'root/source/child', virtualPrefix: '', zipPath: 'root/source/child', zip };
  const leaf = { id: 'leaf', name: 'file.json', type: 'file', parent_id: 'child', virtualPath: 'root/source/child/file.json', virtualPrefix: '', zipPath: 'root/source/child/file.json', zip };
  const destination = { id: 'destination', name: 'destination', type: 'folder', parent_id: 'root', virtualPath: 'root/destination', virtualPrefix: '', zipPath: 'root/destination', zip };
  return { zip, rootFolder, source, child, leaf, destination, files: [rootFolder, source, child, leaf, destination] };
}

test('sidebar wires archive folders and standalone files as drag/drop targets', () => {
  const cloud = read('js/cloud-projects.js');
  const localFiles = read('js/local-files.js');
  assert.match(cloud, /row\.draggable = true/);
  assert.match(cloud, /row\.draggable = !!currentProject\.localArchive/);
  assert.match(cloud, /function explorerDropTarget\(/);
  assert.match(cloud, /window\.studioMoveLocalExplorerFileIntoArchive/);
  assert.match(cloud, /window\.studioMoveArchiveFileToLocal/);
  assert.match(localFiles, /window\.studioArchiveMoveItem = moveArchiveTreeItem/);
});

test('archive moves reparent a subtree and compute matching virtual and zip paths', () => {
  const planMove = makeMovePlan();
  const tree = makeTree();
  const workspace = { files: tree.files, outerZip: tree.zip };
  const plan = planMove(workspace, tree.source, tree.destination.id);
  assert.equal(plan.newVirtualPath, 'root/destination/source');
  assert.equal(plan.newPhysicalPath, 'root/destination/source');
  assert.deepEqual(Array.from(plan.affectedNodes, node => node.id), ['source', 'child', 'leaf']);
  assert.equal(plan.affectedIds.has('leaf'), true);
});

test('archive move validation rejects self/descendant targets, collisions, and other zip containers', () => {
  const planMove = makeMovePlan();
  const tree = makeTree();
  const workspace = { files: tree.files, outerZip: tree.zip };
  assert.throws(() => planMove(workspace, tree.source, tree.child.id), /itself or one of its descendants/);

  const collision = { id: 'collision', name: 'source', type: 'file', parent_id: 'destination', virtualPath: 'root/destination/source', virtualPrefix: '', zipPath: 'root/destination/source', zip: tree.zip };
  workspace.files.push(collision);
  assert.throws(() => planMove(workspace, tree.source, tree.destination.id), /already exists/);

  workspace.files.pop();
  const otherZip = {};
  const otherPack = { id: 'other', name: 'other', type: 'folder', parent_id: 'root', virtualPath: 'root/other', virtualPrefix: '', zipPath: 'root/other', zip: otherZip };
  workspace.files.push(otherPack);
  assert.throws(() => planMove(workspace, tree.source, otherPack.id), /same pack container/);
});

test('same-parent drops are no-ops and dirty-free copies are not mistaken for moves', () => {
  const planMove = makeMovePlan();
  const tree = makeTree();
  const workspace = { files: tree.files, outerZip: tree.zip };
  assert.equal(planMove(workspace, tree.child, tree.source.id).noOp, true);

  const localFiles = read('js/local-files.js');
  const localToPack = localFiles.indexOf('async function moveLocalExplorerFileIntoArchive');
  const removeLocal = localFiles.indexOf('await window.studioRemoveLocalExplorerFile?.(localFileId)', localToPack);
  const createArchive = localFiles.indexOf('const node = await createArchiveTreeItem', localToPack);
  assert.ok(createArchive < removeLocal, 'the pack destination must be created before the local source is removed');
});

test('standalone media has durable IndexedDB storage before its archive source can be removed', () => {
  const persistence = read('js/workspace-persistence.js');
  const localFiles = read('js/local-files.js');
  assert.match(persistence, /const DATABASE_VERSION = 2/);
  assert.match(persistence, /saveLocalExplorerFile/);
  assert.match(persistence, /loadLocalExplorerFiles/);
  assert.match(persistence, /deleteLocalExplorerFile/);
  const transferStart = localFiles.indexOf('async function moveArchiveFileToLocal');
  const persistDestination = localFiles.indexOf('await window.studioPersistLocalExplorerFile', transferStart);
  const removeArchiveSource = localFiles.indexOf('entry.zip.remove(entry.zipPath)', persistDestination);
  assert.ok(persistDestination !== -1 && removeArchiveSource > persistDestination);
});
