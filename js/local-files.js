// Local files and Bedrock pack archives.
// Pack archives are opened entirely in the browser and remain local to this session.
const localFileInput = document.getElementById('local-file-input');
const packFileInput = document.getElementById('pack-file-input');
let latestArchiveWorkspace = null;
let archiveWorkspaceCounter = 0;
const archiveWorkspaces = new Set();
const archivePersistTimers = new WeakMap();

function scheduleLocalArchiveWorkspacePersist(workspace, delay = 300) {
  if (!workspace || !window.studioWorkspacePersistence) return;
  clearTimeout(archivePersistTimers.get(workspace));
  const timer = setTimeout(() => {
    archivePersistTimers.delete(workspace);
    persistLocalArchiveWorkspace(workspace).catch(error => {
      console.warn('Could not save the local Explorer workspace:', error);
    });
  }, delay);
  archivePersistTimers.set(workspace, timer);
}

async function persistLocalArchiveWorkspace(workspace) {
  if (!workspace || !window.studioWorkspacePersistence) return false;
  clearTimeout(archivePersistTimers.get(workspace));
  archivePersistTimers.delete(workspace);
  if (currentProject?.workspace !== workspace || !currentProject.localArchive) return false;

  workspace.persistenceQueue = (workspace.persistenceQueue || Promise.resolve()).catch(() => {}).then(async () => {
    if (currentProject?.workspace !== workspace || !currentProject.localArchive) return false;

    // Open editor buffers may be newer than the zip entries, so fold them in first.
    Object.values(editors || {}).forEach(editor => {
      const local = editor?.localArchiveFile;
      if (!local || local.workspace !== workspace || !local.zip || !local.zipPath) return;
      const entry = local.zip.file(local.zipPath, editor.cm.getValue());
      if (local.treeFile) local.treeFile.zipEntry = entry;
    });

    // In .mcaddon workspaces each pack is a nested zip inside the outer container.
    for (const nestedPack of workspace.nestedPacks || []) {
      const bytes = await nestedPack.zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
      workspace.outerZip.file(nestedPack.path, bytes);
    }
    const blob = await workspace.outerZip.generateAsync({
      type: 'blob',
      mimeType: 'application/zip',
      compression: 'DEFLATE'
    });
    if (currentProject?.workspace !== workspace || !currentProject.localArchive) return false;
    await window.studioWorkspacePersistence.saveLocalArchive({
      filename: workspace.filename,
      extension: workspace.extension,
      name: currentProject.name,
      blob
    });
    if (currentProject?.workspace !== workspace || !currentProject.localArchive) return true;
    window.studioWorkspacePersistence.setActive({
      type: 'localArchive',
      filename: workspace.filename,
      extension: workspace.extension,
      name: currentProject.name
    });
    return true;
  });
  return workspace.persistenceQueue;
}

window.studioPersistLocalArchiveWorkspace = persistLocalArchiveWorkspace;
window.studioScheduleLocalArchiveWorkspacePersist = scheduleLocalArchiveWorkspacePersist;

async function persistInitialLocalArchiveWorkspace(workspace) {
  try {
    return await persistLocalArchiveWorkspace(workspace);
  } catch (error) {
    console.warn('Could not save the local Explorer workspace:', error);
    window.studioPopup.alert(`The pack is open, but Studio couldn't save it in this browser: ${error.message || 'local storage is unavailable.'}`);
    return false;
  }
}

window.studioResolveLocalArchiveFile = path => {
  const workspace = currentProject?.localArchive ? currentProject.workspace : null;
  const file = workspace?.files.find(entry => entry.type === 'file' && entry.virtualPath === String(path || ''));
  return file ? {
    workspace,
    fileId: file.id,
    treeFile: file,
    zip: file.zip,
    zipPath: file.zipPath
  } : null;
};

async function activateLocalArchiveWorkspace(workspace, name) {
  if (currentProject?.localArchive) {
    await window.studioPersistLocalArchiveWorkspace?.(currentProject.workspace);
  }
  if (window.studioPrepareWorkspaceSwitch && !(await window.studioPrepareWorkspaceSwitch())) return false;
  archiveWorkspaces.add(workspace);
  latestArchiveWorkspace = workspace;
  currentProject = {
    name: name || workspace.filename.replace(/\.(mcpack|mcaddon)$/i, ''),
    files: workspace.files,
    localArchive: true,
    workspace
  };
  collapsedFolders.clear();
  window.studioExtensionEmit?.('workspace.opened', {
    name: currentProject.name,
    local: true,
    fileCount: workspace.files.length
  });
  window.studioSyncBedrockProfile?.();
  window.refreshStudioExportMenu?.();
  renderSidebarTree();
  return true;
}

window.studioRestoreLocalArchiveWorkspace = async archive => {
  if (typeof JSZip === 'undefined') throw new Error('The archive reader did not load.');
  const file = new File([archive.blob], archive.filename || 'workspace.mcpack', { type: 'application/zip' });
  const workspace = await loadArchiveWorkspace(file, archive.extension || file.name.split('.').pop().toLowerCase());
  await activateLocalArchiveWorkspace(workspace, archive.name);
};

window.studioDiscardLocalArchiveWorkspace = workspace => {
  if (!workspace) return;
  archiveWorkspaces.delete(workspace);
  if (latestArchiveWorkspace === workspace) latestArchiveWorkspace = null;
};

// Open one standalone text file, as before.
document.getElementById('btn-open-local').addEventListener('click', () => {
  localFileInput.click();
});

localFileInput.addEventListener('change', async () => {
  const files = [...localFileInput.files];
  if (!files.length) return;
  const errors = [];
  let opened = 0;
  try {
    for (const file of files) {
      const id = nextDynamicId();
      const mediaKind = mediaKindForFilename(file.name);
      if (mediaKind) {
        window.studioRegisterLocalExplorerFile?.({ id, name: file.name, mediaKind, source: file });
        openMediaTab(id, file.name, mediaKind, file, 'local file');
        if (mediaViewers[id]) mediaViewers[id].localExplorerFileId = id;
        opened++;
        continue;
      }
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const content = decodeTextBytes(bytes, file.name);
        openTab(id, file.name, content, null, null, null, null, id);
        opened++;
      } catch (error) {
        errors.push(`${file.name}: ${error.message}`);
      }
    }
    if (opened) document.getElementById('openfile-overlay').classList.remove('show');
    if (errors.length) window.studioPopup.alert(`Couldn't open ${errors.length} file${errors.length === 1 ? '' : 's'}:\n${errors.join('\n')}`);
  } finally {
    localFileInput.value = '';
  }
});

// Pick a .mcpack or .mcaddon archive for a temporary, browser-only workspace.
document.getElementById('btn-open-pack').addEventListener('click', () => {
  packFileInput.value = '';
  packFileInput.click();
});

packFileInput.addEventListener('change', async () => {
  const file = packFileInput.files[0];
  if (!file) return;
  if (typeof JSZip === 'undefined') {
    window.studioPopup.alert('The archive reader did not load. Check your connection and reload the studio.');
    return;
  }
  const extension = file.name.split('.').pop().toLowerCase();
  if (!['mcpack', 'mcaddon'].includes(extension)) {
    window.studioPopup.alert('Choose a .mcpack or .mcaddon file.');
    return;
  }
  if (file.size > 200 * 1024 * 1024) {
    window.studioPopup.alert('This archive is over 200 MB. Try a smaller pack to avoid running out of browser memory.');
    return;
  }
  if ([...archiveWorkspaces].some(workspace => workspace.hasChanges)) {
    window.studioPopup.alert('Export your edited pack before opening another archive.');
    return;
  }

  const button = document.getElementById('btn-open-pack');
  const originalLabel = button.textContent;
  button.disabled = true;
  button.textContent = 'Opening pack...';
  try {
    const workspace = await loadArchiveWorkspace(file, extension);
    const projectName = file.name.replace(/\.(mcpack|mcaddon)$/i, '');
    if (!(await activateLocalArchiveWorkspace(workspace, projectName))) return;
    await persistInitialLocalArchiveWorkspace(workspace);
    document.getElementById('openfile-overlay').classList.remove('show');

    const manifest = workspace.files.find(entry => entry.type === 'file' && entry.name.toLowerCase() === 'manifest.json');
    const firstTextFile = workspace.files.find(entry => entry.type === 'file' && isTextPackFile(entry.name))
      || workspace.files.find(entry => entry.type === 'file' && !mediaKindForFilename(entry.name));
    const firstFile = manifest || firstTextFile;
    if (firstFile) await openLocalArchiveFile(firstFile);
  } catch (error) {
    console.error('Pack import failed:', error);
    window.studioPopup.alert(`Couldn't open that pack: ${error.message || 'the archive may be damaged or unsupported.'}`);
  } finally {
    button.disabled = false;
    button.textContent = originalLabel;
    packFileInput.value = '';
  }
});

function safeArchivePath(path) {
  return String(path || '')
    .replace(/\\/g, '/')
    .split('/')
    .filter(segment => segment && segment !== '.' && segment !== '..')
    .join('/');
}

async function loadArchiveWorkspace(file, extension) {
  const outerZip = await JSZip.loadAsync(file);
  const workspace = {
    id: ++archiveWorkspaceCounter,
    filename: file.name,
    extension,
    outerZip,
    nestedPacks: [],
    fileEntries: [],
    files: [],
    nodeCounter: 0,
    hasChanges: false
  };

  if (extension === 'mcpack') {
    addZipFiles(workspace, outerZip, '');
  } else {
    const nestedPackEntries = Object.values(outerZip.files)
      .filter(entry => !entry.dir && entry.name.toLowerCase().endsWith('.mcpack'));

    for (const nestedEntry of nestedPackEntries) {
      const nestedBytes = await nestedEntry.async('uint8array');
      const nestedZip = await JSZip.loadAsync(nestedBytes);
      workspace.nestedPacks.push({ path: nestedEntry.name, zip: nestedZip });
      addZipFiles(workspace, nestedZip, `${safeArchivePath(nestedEntry.name)}/`);
    }

    // Also expose any ordinary files stored directly in the .mcaddon container.
    addZipFiles(workspace, outerZip, '', entry => !entry.name.toLowerCase().endsWith('.mcpack'));
  }

  workspace.files = buildArchiveTree(workspace.fileEntries, workspace.id);
  if (!workspace.files.some(entry => entry.type === 'file')) {
    throw new Error('No files were found in the archive.');
  }
  return workspace;
}

function addZipFiles(workspace, zip, virtualPrefix, includeEntry = () => true) {
  const cleanPrefix = safeArchivePath(virtualPrefix);
  Object.values(zip.files).forEach(entry => {
    if (!includeEntry(entry)) return;
    const cleanEntryPath = safeArchivePath(entry.name);
    if (!cleanEntryPath) return;
    const virtualPath = safeArchivePath(`${cleanPrefix ? `${cleanPrefix}/` : ''}${cleanEntryPath}`);
    if (!virtualPath) return;
    workspace.fileEntries.push({
      virtualPath,
      virtualPrefix: cleanPrefix,
      zip,
      zipPath: entry.name,
      zipEntry: entry,
      isDirectory: !!entry.dir
    });
  });
}

function buildArchiveTree(fileEntries, workspaceId) {
  const nodes = [];
  const folders = new Map();
  let folderCounter = 0;
  let fileCounter = 0;

  fileEntries.forEach(entry => {
    const path = safeArchivePath(entry.virtualPath);
    const segments = path.split('/');
    const prefixSegments = safeArchivePath(entry.virtualPrefix).split('/').filter(Boolean);
    const physicalSegments = safeArchivePath(String(entry.zipPath || '').replace(/\/$/, '')).split('/').filter(Boolean);
    const folderDepth = entry.isDirectory ? segments.length : segments.length - 1;
    let parentId = null;
    for (let depth = 1; depth <= folderDepth; depth++) {
      const folderPath = segments.slice(0, depth).join('/');
      let folder = folders.get(folderPath);
      if (!folder) {
        const physicalDepth = Math.max(0, depth - prefixSegments.length);
        const physicalPath = physicalSegments.slice(0, physicalDepth).join('/');
        folder = {
          id: `archive-${workspaceId}-folder-${++folderCounter}`,
          name: segments[depth - 1],
          type: 'folder',
          parent_id: parentId,
          virtualPath: folderPath,
          virtualPrefix: entry.virtualPrefix || '',
          zip: entry.zip,
          zipPath: physicalPath,
          zipEntry: entry.isDirectory && depth === folderDepth ? entry.zipEntry : null,
          virtualRoot: !!entry.virtualPrefix && depth === prefixSegments.length
        };
        folders.set(folderPath, folder);
        nodes.push(folder);
      }
      parentId = folder.id;
    }

    if (entry.isDirectory) return;

    const id = `archive-${workspaceId}-file-${++fileCounter}`;
    entry.nodeId = id;
    const node = {
      id,
      name: segments[segments.length - 1],
      type: 'file',
      parent_id: parentId,
      virtualPath: path,
      virtualPrefix: entry.virtualPrefix || '',
      zip: entry.zip,
      zipPath: entry.zipPath,
      zipEntry: entry.zipEntry,
      fileEntry: entry
    };
    entry.treeFile = node;
    nodes.push(node);
  });
  return nodes;
}

function decodeTextBytes(bytes, filename) {
  if (bytes.byteLength > 5 * 1024 * 1024) throw new Error(`${filename} is over 5 MB and is not opened in the text editor.`);
  if (bytes.includes(0)) throw new Error(`${filename} contains binary data.`);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new Error(`${filename} is not valid UTF-8 text.`);
  }
}

function validateArchiveItemName(rawName) {
  const name = String(rawName || '').trim();
  if (!name || name === '.' || name === '..' || /[\\/:*?"<>|\u0000-\u001f]/.test(name)) {
    throw new Error('choose a non-empty name without path separators or invalid filename characters.');
  }
  return name;
}

function nextArchiveNodeId(workspace, type) {
  workspace.nodeCounter = (workspace.nodeCounter || 0) + 1;
  return `archive-${workspace.id}-created-${type}-${workspace.nodeCounter}`;
}

function archivePhysicalPath(zipPath) {
  return safeArchivePath(String(zipPath || '').replace(/\/$/, ''));
}

function archiveEntryMatchesNode(entry, node) {
  if (entry.zip !== node.zip || safeArchivePath(entry.virtualPrefix) !== safeArchivePath(node.virtualPrefix)) return false;
  const entryPath = archivePhysicalPath(entry.zipPath);
  const nodePath = archivePhysicalPath(node.zipPath);
  if (node.type === 'file') return String(entry.nodeId) === String(node.id);
  return entryPath === nodePath || (nodePath && entryPath.startsWith(`${nodePath}/`));
}

function archiveNodeDescendants(files, node) {
  const ids = new Set([String(node.id)]);
  let changed = true;
  while (changed) {
    changed = false;
    files.forEach(file => {
      if (!ids.has(String(file.id)) && ids.has(String(file.parent_id))) {
        ids.add(String(file.id));
        changed = true;
      }
    });
  }
  return files.filter(file => ids.has(String(file.id)));
}

function archiveHasSibling(files, parentId, name, exceptId) {
  const parentKey = parentId == null ? '' : String(parentId);
  return files.some(file => String(file.id) !== String(exceptId) &&
    String(file.parent_id ?? '') === parentKey && file.name.toLocaleLowerCase() === name.toLocaleLowerCase());
}

async function createArchiveTreeItem(parentId, rawName, type, initialContent = '') {
  const project = currentProject;
  const workspace = project && project.localArchive ? project.workspace : null;
  if (!workspace) throw new Error('open an imported pack before creating files or folders.');
  if (!['file', 'folder'].includes(type)) throw new Error('unsupported item type.');

  const name = validateArchiveItemName(rawName);
  const parent = parentId == null ? null : workspace.files.find(file => String(file.id) === String(parentId));
  if (parentId != null && (!parent || parent.type !== 'folder')) throw new Error('the destination folder no longer exists.');
  if (archiveHasSibling(workspace.files, parent ? parent.id : null, name, null)) throw new Error('an item with that name already exists here.');

  const zip = parent ? parent.zip : workspace.outerZip;
  const zipParentPath = parent ? archivePhysicalPath(parent.zipPath) : '';
  const zipPath = safeArchivePath(`${zipParentPath ? `${zipParentPath}/` : ''}${name}`);
  const parentVirtualPath = parent ? parent.virtualPath : '';
  const virtualPath = safeArchivePath(`${parentVirtualPath ? `${parentVirtualPath}/` : ''}${name}`);
  const virtualPrefix = parent ? (parent.virtualPrefix || '') : '';
  let zipEntry;
  let fileEntry;

  if (type === 'folder') {
    zip.folder(zipPath);
    const directoryPath = `${zipPath}/`;
    zipEntry = zip.files[directoryPath] || null;
    fileEntry = { virtualPath, virtualPrefix, zip, zipPath: directoryPath, zipEntry, isDirectory: true };
  } else {
    const isBinary = initialContent instanceof Uint8Array || initialContent instanceof ArrayBuffer;
    zipEntry = zip.file(zipPath, initialContent, { binary: isBinary });
    fileEntry = { virtualPath, virtualPrefix, zip, zipPath, zipEntry, isDirectory: false };
  }

  const node = {
    id: nextArchiveNodeId(workspace, type),
    name,
    type,
    parent_id: parent ? parent.id : null,
    virtualPath,
    virtualPrefix,
    zip,
    zipPath: archivePhysicalPath(fileEntry.zipPath),
    zipEntry,
    fileEntry
  };
  fileEntry.nodeId = node.id;
  fileEntry.treeFile = node;
  workspace.fileEntries.push(fileEntry);
  workspace.files.push(node);
  project.files = workspace.files;
  workspace.hasChanges = true;
  window.refreshStudioExportMenu?.();
  window.renderStudioExplorer?.();
  await persistLocalArchiveWorkspace(workspace);
  return node;
}

async function renameArchiveTreeItem(node, rawName) {
  const project = currentProject;
  const workspace = project && project.localArchive ? project.workspace : null;
  if (!workspace || !node || !workspace.files.includes(node)) throw new Error('the archive item is no longer available.');
  if (node.type === 'folder' && node.virtualRoot) throw new Error('the pack container name cannot be changed here.');

  const name = validateArchiveItemName(rawName);
  if (name === node.name) return node;
  if (archiveHasSibling(workspace.files, node.parent_id, name, node.id)) throw new Error('an item with that name already exists here.');

  const parent = node.parent_id == null ? null : workspace.files.find(file => String(file.id) === String(node.parent_id));
  const oldVirtualPath = node.virtualPath;
  const oldPhysicalPath = archivePhysicalPath(node.zipPath);
  const newVirtualPath = safeArchivePath(`${parent?.virtualPath ? `${parent.virtualPath}/` : ''}${name}`);
  const parentPhysicalPath = parent ? archivePhysicalPath(parent.zipPath) : '';
  const newPhysicalPath = safeArchivePath(`${parentPhysicalPath ? `${parentPhysicalPath}/` : ''}${name}`);
  if (node.type === 'folder' && !oldPhysicalPath) throw new Error('this virtual pack root cannot be renamed.');

  const affectedNodes = node.type === 'folder'
    ? workspace.files.filter(file => file.virtualPath === oldVirtualPath || file.virtualPath.startsWith(`${oldVirtualPath}/`))
    : [node];
  const affectedIds = new Set(affectedNodes.map(file => String(file.id)));
  const entries = workspace.fileEntries.filter(entry => archiveEntryMatchesNode(entry, node));
  if (!entries.length) throw new Error('the archive entry could not be found.');

  // Keep open text buffers as the source of truth before moving their archive entries.
  Object.entries(editors).forEach(([tabId, editor]) => {
    const local = editor.localArchiveFile;
    if (!local || local.workspace !== workspace || !affectedIds.has(String(local.fileId))) return;
    const updatedEntry = local.zip.file(local.zipPath, editor.cm.getValue());
    if (local.treeFile) local.treeFile.zipEntry = updatedEntry;
    markDirty(tabId, false);
  });

  const moved = [];
  try {
    for (const entry of entries) {
      const oldPath = entry.zipPath;
      const oldCleanPath = archivePhysicalPath(oldPath);
      const relativePath = node.type === 'folder' && oldCleanPath !== oldPhysicalPath
        ? oldCleanPath.slice(oldPhysicalPath.length + 1)
        : '';
      const destinationPath = node.type === 'folder'
        ? safeArchivePath(`${newPhysicalPath}${relativePath ? `/${relativePath}` : ''}`)
        : newPhysicalPath;
      let destinationZipPath;
      if (entry.isDirectory) {
        entry.zip.folder(destinationPath);
        destinationZipPath = `${destinationPath}/`;
      } else {
        const source = entry.zip.file(oldPath);
        if (!source) throw new Error(`could not read ${oldPath} from the archive.`);
        const bytes = await source.async('uint8array');
        entry.zip.file(destinationPath, bytes, { binary: true });
        destinationZipPath = destinationPath;
      }
      moved.push({ entry, oldPath, destinationZipPath });
    }
  } catch (error) {
    moved.forEach(move => move.entry.zip.remove(move.destinationZipPath));
    throw error;
  }

  moved.slice().sort((a, b) => b.oldPath.length - a.oldPath.length)
    .forEach(move => move.entry.zip.remove(move.oldPath));

  moved.forEach(move => {
    const entry = move.entry;
    entry.zipPath = move.destinationZipPath;
    entry.virtualPath = safeArchivePath(`${entry.virtualPrefix ? `${entry.virtualPrefix}/` : ''}${archivePhysicalPath(entry.zipPath)}`);
    entry.zipEntry = entry.isDirectory ? (entry.zip.files[entry.zipPath] || null) : entry.zip.file(entry.zipPath);
  });

  affectedNodes.forEach(file => {
    const suffix = file.virtualPath === oldVirtualPath ? '' : file.virtualPath.slice(oldVirtualPath.length);
    file.virtualPath = `${newVirtualPath}${suffix}`;
    if (file.id === node.id) file.name = name;
    if (node.type === 'folder') {
      const physical = archivePhysicalPath(file.zipPath);
      const physicalSuffix = physical === oldPhysicalPath ? '' : physical.slice(oldPhysicalPath.length);
      file.zipPath = safeArchivePath(`${newPhysicalPath}${physicalSuffix}`);
    } else if (file.id === node.id) {
      file.zipPath = newPhysicalPath;
    }
    const entry = workspace.fileEntries.find(candidate => String(candidate.nodeId) === String(file.id));
    if (entry) {
      file.fileEntry = entry;
      file.zipEntry = entry.zipEntry;
      entry.treeFile = file;
    }
  });

  Object.entries(editors).forEach(([tabId, editor]) => {
    const local = editor.localArchiveFile;
    if (!local || local.workspace !== workspace || !affectedIds.has(String(local.fileId))) return;
    const file = workspace.files.find(candidate => String(candidate.id) === String(local.fileId));
    if (!file) return;
    local.zipPath = file.fileEntry?.zipPath || file.zipPath;
    local.treeFile = file;
    const tab = window.studioFindByData?.('.tab', 'tab', tabId);
    const label = tab?.querySelector('.tab-label');
    if (label) label.textContent = file.name;
    applyFilenameToEditor(tabId, editor.cm, file.name);
  });

  Object.entries(mediaViewers).forEach(([tabId, viewer]) => {
    if (!affectedIds.has(String(viewer.archiveFileId))) return;
    const file = workspace.files.find(candidate => String(candidate.id) === String(viewer.archiveFileId));
    const tab = window.studioFindByData?.('.tab', 'tab', tabId);
    const label = tab?.querySelector('.tab-label');
    if (file && label) label.textContent = file.name;
  });

  workspace.hasChanges = true;
  window.refreshStudioExportMenu?.();
  window.renderStudioExplorer?.();
  window.studioPersistOpenTabs?.();
  await persistLocalArchiveWorkspace(workspace);
  return node;
}

function getArchiveMovePlan(workspace, node, destinationParentId) {
  if (!workspace || !node || !workspace.files.includes(node)) throw new Error('the archive item is no longer available.');
  if (node.virtualRoot) throw new Error('the pack container itself cannot be moved.');
  const parent = destinationParentId == null
    ? null
    : workspace.files.find(file => String(file.id) === String(destinationParentId));
  if (destinationParentId != null && (!parent || parent.type !== 'folder')) {
    throw new Error('the destination folder no longer exists.');
  }
  if (String(node.parent_id ?? '') === String(parent?.id ?? '')) return { noOp: true, node, parent };

  const affectedNodes = node.type === 'folder' ? archiveNodeDescendants(workspace.files, node) : [node];
  const affectedIds = new Set(affectedNodes.map(file => String(file.id)));
  if (parent && affectedIds.has(String(parent.id))) throw new Error('a folder cannot be moved into itself or one of its descendants.');
  if (archiveHasSibling(workspace.files, parent?.id ?? null, node.name, node.id)) {
    throw new Error('an item with that name already exists in the destination folder.');
  }

  const destinationZip = parent ? parent.zip : workspace.outerZip;
  const destinationPrefix = parent?.virtualPrefix || '';
  if (node.zip !== destinationZip || safeArchivePath(node.virtualPrefix) !== safeArchivePath(destinationPrefix)) {
    throw new Error('items can only be moved within the same pack container.');
  }
  const oldVirtualPath = node.virtualPath;
  const oldPhysicalPath = archivePhysicalPath(node.zipPath);
  const newVirtualPath = safeArchivePath(`${parent?.virtualPath ? `${parent.virtualPath}/` : ''}${node.name}`);
  const parentPhysicalPath = parent ? archivePhysicalPath(parent.zipPath) : '';
  const newPhysicalPath = safeArchivePath(`${parentPhysicalPath ? `${parentPhysicalPath}/` : ''}${node.name}`);
  if (!oldPhysicalPath) throw new Error('the pack container itself cannot be moved.');
  return {
    node,
    parent,
    affectedNodes,
    affectedIds,
    oldVirtualPath,
    oldPhysicalPath,
    newVirtualPath,
    newPhysicalPath
  };
}

async function moveArchiveTreeItem(nodeId, destinationParentId, expectedWorkspaceId) {
  const project = currentProject;
  const workspace = project?.localArchive ? project.workspace : null;
  if (!workspace || (expectedWorkspaceId != null && String(workspace.id) !== String(expectedWorkspaceId))) {
    throw new Error('the open pack changed before the move completed.');
  }
  const node = workspace.files.find(file => String(file.id) === String(nodeId));
  const plan = getArchiveMovePlan(workspace, node, destinationParentId);
  if (plan.noOp) return node;

  const { parent, affectedNodes, affectedIds, oldVirtualPath, oldPhysicalPath, newVirtualPath, newPhysicalPath } = plan;
  const entries = workspace.fileEntries.filter(entry => archiveEntryMatchesNode(entry, node));
  if (!entries.length) throw new Error('the archive entry could not be found.');

  Object.values(editors || {}).forEach(editor => {
    const local = editor?.localArchiveFile;
    if (!local || local.workspace !== workspace || !affectedIds.has(String(local.fileId))) return;
    const entry = local.zip.file(local.zipPath, editor.cm.getValue());
    if (local.treeFile) local.treeFile.zipEntry = entry;
  });

  const moved = [];
  try {
    for (const entry of entries) {
      const oldPath = entry.zipPath;
      const oldCleanPath = archivePhysicalPath(oldPath);
      const relativePath = node.type === 'folder' && oldCleanPath !== oldPhysicalPath
        ? oldCleanPath.slice(oldPhysicalPath.length + 1)
        : '';
      const destinationPath = node.type === 'folder'
        ? safeArchivePath(`${newPhysicalPath}${relativePath ? `/${relativePath}` : ''}`)
        : newPhysicalPath;
      let destinationZipPath;
      if (entry.isDirectory) {
        entry.zip.folder(destinationPath);
        destinationZipPath = `${destinationPath}/`;
      } else {
        const source = entry.zip.file(oldPath);
        if (!source) throw new Error(`could not read ${oldPath} from the archive.`);
        const bytes = await source.async('uint8array');
        entry.zip.file(destinationPath, bytes, { binary: true });
        destinationZipPath = destinationPath;
      }
      moved.push({ entry, oldPath, destinationZipPath });
    }
  } catch (error) {
    moved.forEach(move => move.entry.zip.remove(move.destinationZipPath));
    throw error;
  }

  if (currentProject?.workspace !== workspace) {
    moved.forEach(move => move.entry.zip.remove(move.destinationZipPath));
    throw new Error('the open pack changed before the move completed.');
  }

  moved.slice().sort((a, b) => b.oldPath.length - a.oldPath.length)
    .forEach(move => move.entry.zip.remove(move.oldPath));
  moved.forEach(move => {
    const entry = move.entry;
    entry.zipPath = move.destinationZipPath;
    entry.virtualPath = safeArchivePath(`${entry.virtualPrefix ? `${entry.virtualPrefix}/` : ''}${archivePhysicalPath(entry.zipPath)}`);
    entry.zipEntry = entry.isDirectory ? (entry.zip.files[entry.zipPath] || null) : entry.zip.file(entry.zipPath);
  });

  affectedNodes.forEach(file => {
    const suffix = file.virtualPath === oldVirtualPath ? '' : file.virtualPath.slice(oldVirtualPath.length);
    const physical = archivePhysicalPath(file.zipPath);
    const physicalSuffix = physical === oldPhysicalPath ? '' : physical.slice(oldPhysicalPath.length);
    file.virtualPath = `${newVirtualPath}${suffix}`;
    file.zipPath = safeArchivePath(`${newPhysicalPath}${physicalSuffix}`);
    if (String(file.id) === String(node.id)) file.parent_id = parent?.id ?? null;
    const entry = workspace.fileEntries.find(candidate => String(candidate.nodeId) === String(file.id));
    if (entry) {
      file.fileEntry = entry;
      file.zipEntry = entry.zipEntry;
      entry.treeFile = file;
    }
  });

  Object.entries(editors).forEach(([tabId, editor]) => {
    const local = editor.localArchiveFile;
    if (!local || local.workspace !== workspace || !affectedIds.has(String(local.fileId))) return;
    const file = workspace.files.find(candidate => String(candidate.id) === String(local.fileId));
    if (!file) return;
    local.zipPath = file.fileEntry?.zipPath || file.zipPath;
    local.treeFile = file;
    const label = window.studioFindByData?.('.tab', 'tab', tabId)?.querySelector('.tab-label');
    if (label) label.textContent = file.name;
    applyFilenameToEditor(tabId, editor.cm, file.name);
  });

  workspace.hasChanges = true;
  project.files = workspace.files;
  window.refreshStudioExportMenu?.();
  window.renderStudioExplorer?.();
  window.studioPersistOpenTabs?.();
  await persistLocalArchiveWorkspace(workspace);
  return node;
}

async function deleteArchiveTreeItem(node) {
  const project = currentProject;
  const workspace = project && project.localArchive ? project.workspace : null;
  if (!workspace || !node || !workspace.files.includes(node)) throw new Error('the archive item is no longer available.');
  if (node.type === 'folder' && node.virtualRoot) throw new Error('the pack container itself cannot be deleted from inside the archive.');

  const affectedNodes = archiveNodeDescendants(workspace.files, node);
  const affectedIds = new Set(affectedNodes.map(file => String(file.id)));
  const dirtyTabs = Object.entries(editors).filter(([, editor]) =>
    editor.localArchiveFile?.workspace === workspace &&
    affectedIds.has(String(editor.localArchiveFile.fileId)) && editor.dirty).length;
  const detail = node.type === 'folder' ? ' and everything inside it' : '';
  const unsaved = dirtyTabs ? ` ${dirtyTabs} open file${dirtyTabs === 1 ? ' has' : 's have'} unsaved edits that will be discarded.` : '';
  if (!(await window.studioPopup.confirm(`Delete "${node.name}"${detail}?${unsaved}`))) return false;

  Object.entries(editors).forEach(([tabId, editor]) => {
    if (editor.localArchiveFile?.workspace !== workspace || !affectedIds.has(String(editor.localArchiveFile.fileId))) return;
    editor.dirty = false;
    window.studioFindByData?.('.tab', 'tab', tabId)?.querySelector('.close-btn')?.click();
  });
  Object.entries(mediaViewers).forEach(([tabId, viewer]) => {
    if (affectedIds.has(String(viewer.archiveFileId))) {
      window.studioFindByData?.('.tab', 'tab', tabId)?.querySelector('.close-btn')?.click();
    }
  });

  const removedEntries = workspace.fileEntries.filter(entry => archiveEntryMatchesNode(entry, node));
  removedEntries.slice().sort((a, b) => String(b.zipPath).length - String(a.zipPath).length)
    .forEach(entry => entry.zip.remove(entry.zipPath));
  const removedEntrySet = new Set(removedEntries);
  workspace.fileEntries = workspace.fileEntries.filter(entry => !removedEntrySet.has(entry));
  workspace.files = workspace.files.filter(file => !affectedIds.has(String(file.id)));
  project.files = workspace.files;
  workspace.hasChanges = true;
  window.refreshStudioExportMenu?.();
  window.renderStudioExplorer?.();
  await persistLocalArchiveWorkspace(workspace);
  return true;
}

window.studioArchiveCreateItem = createArchiveTreeItem;
window.studioArchiveRenameItem = renameArchiveTreeItem;
window.studioArchiveMoveItem = moveArchiveTreeItem;
window.studioArchiveDeleteItem = deleteArchiveTreeItem;

function isTextPackFile(filename) {
  return /\.(json|js|ts|mcfunction|txt|md|lang|mcmeta|xml|molang|material|properties|csv|ya?ml|geo|animation|anim|shader|fsh|vsh|h|c|cpp)$/i.test(filename);
}

function closeTransferredLocalFileTabs(id) {
  Object.entries(editors || {}).forEach(([tabId, editor]) => {
    if (String(editor.localExplorerFileId) !== String(id)) return;
    editor.dirty = false;
    window.studioFindByData?.('.tab', 'tab', tabId)?.querySelector('.close-btn')?.click();
  });
  Object.entries(mediaViewers || {}).forEach(([tabId, viewer]) => {
    if (String(viewer.localExplorerFileId) === String(id)) {
      window.studioFindByData?.('.tab', 'tab', tabId)?.querySelector('.close-btn')?.click();
    }
  });
}

function closeTransferredArchiveFileTabs(workspace, id) {
  Object.entries(editors || {}).forEach(([tabId, editor]) => {
    if (editor.localArchiveFile?.workspace !== workspace || String(editor.localArchiveFile.fileId) !== String(id)) return;
    editor.dirty = false;
    window.studioFindByData?.('.tab', 'tab', tabId)?.querySelector('.close-btn')?.click();
  });
  Object.entries(mediaViewers || {}).forEach(([tabId, viewer]) => {
    if (String(viewer.archiveFileId) === String(id) && viewer.archiveWorkspace === workspace) {
      window.studioFindByData?.('.tab', 'tab', tabId)?.querySelector('.close-btn')?.click();
    }
  });
}

async function moveLocalExplorerFileIntoArchive(localFileId, destinationFolderId, expectedWorkspaceId) {
  const project = currentProject;
  const workspace = project?.localArchive ? project.workspace : null;
  if (!workspace) throw new Error('open an imported pack before moving a local file into it.');
  if (expectedWorkspaceId != null && String(workspace.id) !== String(expectedWorkspaceId)) {
    throw new Error('the open pack changed before the move completed.');
  }
  const source = window.studioGetLocalExplorerFile?.(localFileId);
  if (!source) throw new Error('the local file is no longer available.');

  let content;
  if (source.mediaKind) {
    if (!source.source || typeof source.source.arrayBuffer !== 'function') throw new Error('the local media data is unavailable.');
    content = new Uint8Array(await source.source.arrayBuffer());
  } else {
    const openEditor = Object.values(editors || {}).find(editor => String(editor.localExplorerFileId) === String(localFileId));
    content = openEditor ? openEditor.cm.getValue() : source.content;
    if (typeof content !== 'string') throw new Error('the local file content is unavailable.');
  }

  if (currentProject?.workspace !== workspace) throw new Error('the open pack changed before the move completed.');
  const node = await createArchiveTreeItem(destinationFolderId, source.name, 'file', content);
  if (currentProject?.workspace !== workspace) throw new Error('the open pack changed before the move completed.');
  await openLocalArchiveFile(node);
  if (currentProject?.workspace !== workspace) throw new Error('the open pack changed before the move completed.');
  closeTransferredLocalFileTabs(localFileId);
  await window.studioRemoveLocalExplorerFile?.(localFileId);
  window.renderStudioExplorer?.();
  return node;
}

async function moveArchiveFileToLocal(nodeId, expectedWorkspaceId) {
  const project = currentProject;
  const workspace = project?.localArchive ? project.workspace : null;
  if (!workspace || (expectedWorkspaceId != null && String(workspace.id) !== String(expectedWorkspaceId))) {
    throw new Error('the open pack changed before the move completed.');
  }
  const node = workspace.files.find(file => String(file.id) === String(nodeId));
  if (!node || node.type !== 'file') throw new Error('only pack files can be moved to local files.');
  if (!workspace.files.some(file => file.type === 'file' && String(file.id) !== String(node.id))) {
    throw new Error('keep at least one file in the pack before moving a file out of it.');
  }
  const mediaKind = mediaKindForFilename(node.name);
  const openEditor = Object.values(editors || {}).find(editor =>
    editor.localArchiveFile?.workspace === workspace && String(editor.localArchiveFile.fileId) === String(node.id));
  let record;
  if (mediaKind) {
    const bytes = await node.zipEntry.async('uint8array');
    record = {
      id: nextDynamicId(),
      name: node.name,
      mediaKind,
      source: new Blob([bytes], { type: 'application/octet-stream' })
    };
  } else {
    const content = openEditor ? openEditor.cm.getValue() : decodeTextBytes(await node.zipEntry.async('uint8array'), node.name);
    record = { id: nextDynamicId(), name: node.name, content };
  }

  if (currentProject?.workspace !== workspace) throw new Error('the open pack changed before the move completed.');

  const localFile = window.studioRegisterLocalExplorerFile?.(record);
  if (!localFile) throw new Error('the standalone local file could not be created.');
  try {
    await window.studioPersistLocalExplorerFile?.(localFile.id);
  } catch (error) {
    try { await window.studioRemoveLocalExplorerFile?.(localFile.id); } catch {}
    throw error;
  }
  if (currentProject?.workspace !== workspace) throw new Error('the open pack changed before the move completed.');

  window.studioOpenLocalExplorerFile?.(localFile.id);
  const removedEntries = workspace.fileEntries.filter(entry => archiveEntryMatchesNode(entry, node));
  if (!removedEntries.length) {
    await window.studioRemoveLocalExplorerFile?.(localFile.id);
    throw new Error('the archive entry could not be found.');
  }
  closeTransferredArchiveFileTabs(workspace, node.id);
  removedEntries.slice().sort((a, b) => String(b.zipPath).length - String(a.zipPath).length)
    .forEach(entry => entry.zip.remove(entry.zipPath));
  const removedSet = new Set(removedEntries);
  workspace.fileEntries = workspace.fileEntries.filter(entry => !removedSet.has(entry));
  workspace.files = workspace.files.filter(file => String(file.id) !== String(node.id));
  project.files = workspace.files;
  workspace.hasChanges = true;
  window.refreshStudioExportMenu?.();
  window.renderStudioExplorer?.();
  window.studioPersistOpenTabs?.();
  await persistLocalArchiveWorkspace(workspace);
  return localFile;
}

window.studioMoveLocalExplorerFileIntoArchive = moveLocalExplorerFileIntoArchive;
window.studioMoveArchiveFileToLocal = moveArchiveFileToLocal;

async function openLocalArchiveFile(file) {
  if (file.type !== 'file' || !file.zipEntry) return;
  const mediaKind = mediaKindForFilename(file.name);

  try {
    const bytes = await file.zipEntry.async('uint8array');
    if (mediaKind) {
      const workspace = currentProject && currentProject.localArchive
        ? currentProject.workspace
        : latestArchiveWorkspace;
      if (!workspace) return;
      const id = `archive-${workspace.id}-${file.id}`;
      openMediaTab(id, file.name, mediaKind, bytes, 'imported pack asset');
      if (mediaViewers[id]) {
        mediaViewers[id].archiveFileId = String(file.id);
        mediaViewers[id].archiveWorkspace = workspace;
      }
      setActiveTreeFileByTabId(id);
      return;
    }
    const content = decodeTextBytes(bytes, file.name);
    const workspace = currentProject && currentProject.localArchive
      ? currentProject.workspace
      : latestArchiveWorkspace;
    if (!workspace) return;

    const existingTab = Object.entries(editors).find(([, entry]) =>
      entry.localArchiveFile?.workspace === workspace &&
      entry.localArchiveFile.treeFile?.virtualPath === file.virtualPath);
    if (existingTab) {
      activateTab(existingTab[0]);
      setActiveTreeFileByTabId(existingTab[0]);
      return;
    }

    const id = `archive-${workspace.id}-${file.id}`;
    openTab(id, file.name, content, null, null, null, {
      workspace,
      fileId: file.id,
      treeFile: file,
      zip: file.zip,
      zipPath: file.zipPath
    });
    setActiveTreeFileByTabId(id);
  } catch (error) {
    window.studioPopup.alert(`Couldn't open ${file.name} as UTF-8 text.`);
  }
}

function activeArchiveWorkspace() {
  const activeTab = document.querySelector('.tab.active');
  const activeEntry = activeTab ? editors[activeTab.dataset.tab] : null;
  return (activeEntry && activeEntry.localArchiveFile && activeEntry.localArchiveFile.workspace)
    || latestArchiveWorkspace;
}

async function exportImportedPack() {
  const workspace = activeArchiveWorkspace();
  if (!workspace) {
    window.studioPopup.alert('Open a .mcpack or .mcaddon first.');
    return;
  }

  const exportButton = document.getElementById('export-pack-action');
  const originalLabel = exportButton.textContent;
  exportButton.textContent = 'Building pack...';
  exportButton.style.pointerEvents = 'none';
  try {
    // Save the latest editor contents back into their in-memory archive entries.
    Object.entries(editors).forEach(([tabId, entry]) => {
      const localFile = entry.localArchiveFile;
      if (!localFile || localFile.workspace !== workspace) return;
      localFile.zip.file(localFile.zipPath, entry.cm.getValue());
      if (localFile.treeFile) localFile.treeFile.zipEntry = localFile.zip.file(localFile.zipPath);
      markDirty(tabId, false);
    });

    for (const nestedPack of workspace.nestedPacks) {
      const nestedBytes = await nestedPack.zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
      workspace.outerZip.file(nestedPack.path, nestedBytes);
    }

    const blob = await workspace.outerZip.generateAsync({
      type: 'blob',
      mimeType: 'application/zip',
      compression: 'DEFLATE'
    });
    const downloadUrl = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = downloadUrl;
    anchor.download = workspace.filename.replace(/[\\/:*?"<>|]/g, '_');
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000);
    workspace.hasChanges = false;
  } catch (error) {
    console.error('Pack export failed:', error);
    window.studioPopup.alert(`Couldn't build the pack: ${error.message || 'unknown error.'}`);
  } finally {
    exportButton.textContent = originalLabel;
    exportButton.style.pointerEvents = '';
  }
}

document.getElementById('export-pack-action').addEventListener('click', exportImportedPack);
