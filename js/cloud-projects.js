// ================= cloud file browser =================
  const cloudfileOverlay = document.getElementById('cloudfile-overlay');
  const cloudfileList = document.getElementById('cloudfile-list');
  const cloudfileTitle = document.getElementById('cloudfile-title');

  // navigation state: null = showing the project list.
  // otherwise { code, name, files (flat list from /project), stack: [parentId,...] }
  let cloudNav = null;

  // ---- session caches (cleared only when the page is refreshed/closed) ----
  // file contents are fetched ONLY when that exact file is opened (or searched),
  // then kept here so the worker/database is never asked for the same file twice.
  // stores promises so two requests for the same file at the same time share one fetch.
  const cloudFileCache = new Map();   // save_id -> Promise<{ content }>
  const projectTreeCache = new Map(); // project code -> files array (no contents, just the tree)
  let projectListCache = null;        // result of GET /projects

  function cloudContentToText(content, filename) {
    if (typeof content === 'string') return content;
    if (/\.json$/i.test(String(filename || '')) && content !== undefined) {
      try {
        const serialized = JSON.stringify(content, null, 2);
        if (typeof serialized === 'string') return serialized;
      }
      catch (_) { /* report the usual unreadable-content error below */ }
    }
    throw new Error('the server did not return readable text for this file.');
  }
  function loadCloudFile(saveId, filename) {
    const key = String(saveId);
    if (!cloudFileCache.has(key)) {
      const pending = api('/save?id=' + encodeURIComponent(key))
        .then(data => ({ content: cloudContentToText(data?.content, filename) }));
      pending.catch(() => cloudFileCache.delete(key)); // failed fetches arent cached, so retrying works
      cloudFileCache.set(key, pending);
    }
    return cloudFileCache.get(key);
  }
  async function loadCloudTextFile(file) {
    if (file.save_id != null) return loadCloudFile(file.save_id, file.name);
    if (file.content !== undefined) return { content: cloudContentToText(file.content, file.name) };

    const urlValue = file.download_url || file.asset_url || file.r2_url || file.file_url || file.url;
    if (!urlValue) throw new Error('no readable text content or download URL is available for this file.');
    const url = new URL(urlValue, location.origin);
    if (url.protocol !== 'https:') throw new Error('only secure file URLs can be opened as text.');
    const response = await fetch(url.href, { credentials: url.origin === location.origin ? 'include' : 'omit' });
    if (!response.ok) throw new Error(`file request failed (${response.status}).`);
    return { content: await response.text() };
  }
  function cloudFileTabId(file, projectCode) {
    if (file.save_id != null) return 'cloud_' + file.save_id;
    return `cloud_file_${String(projectCode ?? 'project')}_${String(file.id ?? nextDynamicId())}`;
  }
  // call after a save/rename so the cache matches what the server now has
  function updateCloudFileCache(saveId, content) {
    if (saveId == null) return;
    cloudFileCache.set(String(saveId), Promise.resolve({ content }));
  }
  async function studioExtensionWriteCloudFile(file, content, projectCode) {
    if (!file || file.save_id == null || typeof content !== 'string') throw new Error('This cloud file cannot be saved.');
    await api('/save', {
      method: 'POST',
      body: JSON.stringify({ save_id: file.save_id, content, filename: file.name })
    });
    updateCloudFileCache(file.save_id, content);
    return { saved: true, projectCode: projectCode || null };
  }
  window.loadCloudFile = loadCloudFile;
  window.updateCloudFileCache = updateCloudFileCache;
  window.studioExtensionWriteCloudFile = studioExtensionWriteCloudFile;

  async function openCloudBrowser() {
    if (!currentUser) {
      const goLogin = await window.studioPopup.confirm("You need to be logged in to open a file from your mcbCode account. Go log in now?");
      if (goLogin) window.location.href = 'https://mcbcode.com/account?redirectto=https://studio.mcbcode.com';
      return;
    }
    cloudNav = null;
    cloudfileOverlay.classList.add('show');
    renderProjectList();
  }
  document.getElementById('cloudfile-close').addEventListener('click', () => {
    cloudfileOverlay.classList.remove('show');
  });

  function cloudRow({ icon, name, idLabel, onClick }) {
    const row = document.createElement('div');
    row.className = 'cloudfile-row';
    row.innerHTML = `<img src="${icon}" alt=""><span class="cf-name"></span>${idLabel ? `<span class="cf-id"></span>` : ''}`;
    row.querySelector('.cf-name').textContent = name;
    if (idLabel) row.querySelector('.cf-id').textContent = idLabel;
    row.addEventListener('click', onClick);
    return row;
  }

  async function renderProjectList() {
    cloudfileTitle.textContent = 'Open mcbCode Project';
    cloudfileList.innerHTML = '<div class="cloudfile-loading">loading your projects...</div>';
    try {
      const data = projectListCache || (projectListCache = await api('/projects'));
      cloudfileList.innerHTML = '';

      if (!data.projects.length && !data.collab_projects.length) {
        cloudfileList.innerHTML = '<div class="cloudfile-empty">no projects yet — create one on mcbcode.com first.</div>';
        return;
      }

      if (data.projects.length) {
        const label = document.createElement('div');
        label.className = 'cloudfile-section-label';
        label.textContent = 'Your Projects';
        cloudfileList.appendChild(label);
        data.projects.forEach(p => {
          cloudfileList.appendChild(cloudRow({
            icon: 'https://mcbcode.com/img/icons/folder.png',
            name: p.name,
            idLabel: `(${p.share_code})`,
            onClick: () => openProject(p.share_code, p.name)
          }));
        });
      }

      if (data.collab_projects.length) {
        const label = document.createElement('div');
        label.className = 'cloudfile-section-label';
        label.textContent = 'Collaborating On';
        cloudfileList.appendChild(label);
        data.collab_projects.forEach(p => {
          cloudfileList.appendChild(cloudRow({
            icon: 'https://mcbcode.com/img/icons/folder.png',
            name: p.name,
            idLabel: `(${p.share_code})`,
            onClick: () => openProject(p.share_code, p.name)
          }));
        });
      }
    } catch (e) {
      cloudfileList.innerHTML = `<div class="cloudfile-error">${e.message}</div>`;
    }
  }

  async function openProject(code, name) {
    cloudfileList.innerHTML = '<div class="cloudfile-loading">loading project...</div>';
    try {
      // the tree (names + folders only, no file contents) is fetched once per project per page load
      if (!projectTreeCache.has(code)) {
        const data = await api('/project?code=' + encodeURIComponent(code));
        projectTreeCache.set(code, data.files);
      }
      const files = projectTreeCache.get(code);
      const sameProject = currentProject?.code != null && String(currentProject.code) === String(code);
      if (!sameProject && window.studioPrepareWorkspaceSwitch && !(await window.studioPrepareWorkspaceSwitch())) {
        await renderProjectList();
        return;
      }
      if (currentProject?.localArchive) {
        await window.studioPersistLocalArchiveWorkspace?.(currentProject.workspace);
      }
      activateCloudProject(code, name, files);
      cloudfileOverlay.classList.remove('show');
    } catch (e) {
      cloudfileList.innerHTML = `<div class="cloudfile-error">${e.message}</div>`;
    }
  }

  function activateCloudProject(code, name, files) {
    cloudNav = { code, name, files, stack: [null] };
    currentProject = { code, name, files };
    window.studioWorkspacePersistence?.setActive({ type: 'cloud', code: String(code), name: String(name || 'Cloud project') });
    window.studioExtensionEmit?.('workspace.opened', { name, code, local: false, fileCount: files.length });
    collapsedFolders.clear();
    window.studioSyncBedrockProfile?.();
    window.refreshStudioExportMenu?.();
    document.getElementById('sidebar-wrap')?.classList.remove('collapsed');
    renderSidebarTree();
    window.refreshStudioSearch?.();
  }

  window.studioRestoreCloudProject = async (code, name) => {
    const projectCode = String(code);
    if (!projectTreeCache.has(projectCode)) {
      const data = await api('/project?code=' + encodeURIComponent(projectCode));
      if (!Array.isArray(data?.files)) throw new Error('The cloud project did not return a readable file tree.');
      projectTreeCache.set(projectCode, data.files);
    }
    activateCloudProject(projectCode, name || 'Cloud project', projectTreeCache.get(projectCode));
  };

  function renderFolder() {
    const parentId = cloudNav.stack[cloudNav.stack.length - 1];
    cloudfileTitle.textContent = cloudNav.name;
    cloudfileList.innerHTML = '';

    // back row: goes up a folder, or back to the project list if already at project root
    const backRow = cloudRow({
      icon: 'https://mcbcode.com/img/icons/folderup.png',
      name: '.. back',
      onClick: () => {
        if (cloudNav.stack.length > 1) {
          cloudNav.stack.pop();
          renderFolder();
        } else {
          cloudNav = null;
          renderProjectList();
        }
      }
    });
    cloudfileList.appendChild(backRow);

    const children = cloudNav.files.filter(f => (f.parent_id ?? null) === parentId);
    if (!children.length) {
      const empty = document.createElement('div');
      empty.className = 'cloudfile-empty';
      empty.textContent = 'empty folder';
      cloudfileList.appendChild(empty);
      return;
    }

    // folders first, then files, alphabetical within each
    children.sort((a, b) => {
      if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    children.forEach(f => {
      if (f.type === 'folder') {
        cloudfileList.appendChild(cloudRow({
          icon: 'https://mcbcode.com/img/icons/folder.png',
          name: f.name,
          onClick: () => { cloudNav.stack.push(f.id); renderFolder(); }
        }));
      } else {
        cloudfileList.appendChild(cloudRow({
          icon: 'https://mcbcode.com/img/icons/file.png',
          name: f.name,
          idLabel: `(${f.id})`,
          onClick: () => openCloudFile(f)
        }));
      }
    });
  }

  async function openCloudFile(file) {
    if (mediaKindForFilename(file.name)) {
      const tabId = await openCloudMediaFile(file, cloudNav ? cloudNav.code : null);
      if (tabId) {
        cloudfileOverlay.classList.remove('show');
        renderSidebarTree();
        setActiveTreeFileByTabId(tabId);
      }
      return;
    }
    cloudfileList.innerHTML = '<div class="cloudfile-loading">opening file...</div>';
    try {
      const data = await loadCloudTextFile(file);
      const id = cloudFileTabId(file, cloudNav?.code);
      openTab(id, file.name, data.content, file.save_id ?? null, file.id ?? null, cloudNav ? cloudNav.code : null);
      cloudfileOverlay.classList.remove('show');
      renderSidebarTree();
      setActiveTreeFileByTabId(id);
    } catch (e) {
      cloudfileList.innerHTML = `<div class="cloudfile-error">${e.message}</div>`;
    }
  }

  // ================= sidebar: real project file tree =================
  // show the real project tree when available; otherwise list only actual open tabs.
  let currentProject = null; // { code, name, files } — set by openProject() above
  const collapsedFolders = new Set(); // folder ids the user has manually collapsed
  const localExplorerFiles = new Map();
  const LOCAL_EXPLORER_FILES_KEY = 'mcbcode-studio.local-explorer-files.v1';

  try {
    const savedFiles = JSON.parse(localStorage.getItem(LOCAL_EXPLORER_FILES_KEY) || '[]');
    if (Array.isArray(savedFiles)) savedFiles.forEach(file => {
      if (file && file.id && file.name && typeof file.content === 'string') {
        localExplorerFiles.set(String(file.id), { ...file, id: String(file.id) });
      }
    });
  } catch (error) {
    console.warn('Could not restore local Explorer files:', error);
  }

  function persistLocalExplorerFiles() {
    clearTimeout(localExplorerPersistTimer);
    localExplorerPersistTimer = null;
    try {
      const files = [...localExplorerFiles.values()]
        .filter(file => !file.mediaKind && typeof file.content === 'string')
        .map(({ id, name, content }) => ({ id, name, content }));
      localStorage.setItem(LOCAL_EXPLORER_FILES_KEY, JSON.stringify(files));
      return true;
    } catch (error) {
      console.warn('Local Explorer files could not be fully saved:', error);
      return false;
    }
  }

  let localExplorerPersistTimer = null;
  const localExplorerMediaQueues = new Map();
  function queueLocalExplorerMedia(id, operation) {
    const key = String(id);
    const next = (localExplorerMediaQueues.get(key) || Promise.resolve()).catch(() => {}).then(operation);
    localExplorerMediaQueues.set(key, next);
    return next.finally(() => {
      if (localExplorerMediaQueues.get(key) === next) localExplorerMediaQueues.delete(key);
    });
  }

  function persistLocalExplorerMedia(file) {
    if (!file?.mediaKind || !file.source || typeof Blob === 'undefined') return Promise.resolve(false);
    const blob = file.source instanceof Blob ? file.source : new Blob([file.source]);
    return queueLocalExplorerMedia(file.id, () => window.studioWorkspacePersistence.saveLocalExplorerFile({
      id: file.id,
      name: file.name,
      mediaKind: file.mediaKind,
      blob
    }));
  }

  function scheduleLocalExplorerFilesPersist() {
    clearTimeout(localExplorerPersistTimer);
    localExplorerPersistTimer = setTimeout(persistLocalExplorerFiles, 250);
  }
  window.addEventListener('beforeunload', persistLocalExplorerFiles);

  function registerLocalExplorerFile(file) {
    if (!file || !file.id || !file.name) return null;
    const id = String(file.id);
    const previous = localExplorerFiles.get(id) || {};
    const record = {
      ...previous,
      ...file,
      id,
      name: String(file.name),
      content: typeof file.content === 'string' ? file.content : previous.content || ''
    };
    localExplorerFiles.set(id, record);
    if (record.mediaKind) {
      persistLocalExplorerMedia(record).catch(error => console.warn('Could not persist the local media file:', error));
    } else {
      scheduleLocalExplorerFilesPersist();
    }
    renderSidebarTree();
    return record;
  }
  window.studioRegisterLocalExplorerFile = registerLocalExplorerFile;
  window.studioGetLocalExplorerFile = id => localExplorerFiles.get(String(id)) || null;
  window.studioPersistLocalExplorerFile = async id => {
    const file = localExplorerFiles.get(String(id));
    if (!file) throw new Error('the local file is no longer available.');
    if (file.mediaKind) {
      if (!file.source) throw new Error('the local media data is unavailable.');
      await persistLocalExplorerMedia(file);
      return true;
    }
    if (!persistLocalExplorerFiles()) throw new Error('the local file could not be saved in this browser.');
    return true;
  };
  window.studioRemoveLocalExplorerFile = async id => {
    const key = String(id);
    const file = localExplorerFiles.get(key);
    if (!file) return false;
    localExplorerFiles.delete(key);
    if (!persistLocalExplorerFiles()) {
      localExplorerFiles.set(key, file);
      throw new Error('the local file could not be removed from browser storage.');
    }
    try {
      if (file.mediaKind) {
        await queueLocalExplorerMedia(key, () => window.studioWorkspacePersistence.deleteLocalExplorerFile(key));
      }
    } catch (error) {
      localExplorerFiles.set(key, file);
      persistLocalExplorerFiles();
      throw error;
    }
    renderSidebarTree();
    return file;
  };
  window.studioUpdateLocalExplorerFile = (id, patch) => {
    const file = localExplorerFiles.get(String(id));
    if (!file) return false;
    const changes = patch || {};
    Object.assign(file, changes);
    scheduleLocalExplorerFilesPersist();
    if (Object.prototype.hasOwnProperty.call(changes, 'name')) renderSidebarTree();
    return true;
  };
  window.studioOpenLocalExplorerFile = id => {
    const file = localExplorerFiles.get(String(id));
    if (!file) return false;
    if (document.querySelector(`.tab[data-tab="${CSS.escape(file.id)}"]`)) {
      activateTab(file.id);
      return true;
    }
    if (file.mediaKind) {
      openMediaTab(file.id, file.name, file.mediaKind, file.source, 'local file');
      if (mediaViewers[file.id]) mediaViewers[file.id].localExplorerFileId = file.id;
    } else {
      openTab(file.id, file.name, file.content, null, null, null, null, file.id);
    }
    return true;
  };

  function renderLocalExplorerFiles(container) {
    if (!localExplorerFiles.size && !currentProject?.localArchive) return;
    const section = document.createElement('div');
    section.className = 'local-explorer-section';
    section.dataset.localExplorerSection = 'true';
    const heading = document.createElement('div');
    heading.className = 'explorer-section-title';
    heading.textContent = 'local files';
    section.appendChild(heading);
    if (!localExplorerFiles.size) {
      const hint = document.createElement('div');
      hint.className = 'local-explorer-drop-hint';
      hint.textContent = 'drop a pack file here to move it to local files';
      section.appendChild(hint);
    }
    [...localExplorerFiles.values()].sort((a, b) => a.name.localeCompare(b.name)).forEach(file => {
      const row = document.createElement('div');
      row.className = 'file-item local-explorer-file' +
        (document.querySelector('#tab-bar .tab.active')?.dataset.tab === file.id ? ' active' : '');
      row.dataset.file = file.id;
      row.dataset.label = file.name;
      row.dataset.localExplorerFile = file.id;
      row.draggable = true;
      row.textContent = file.name;
      row.tabIndex = 0;
      row.setAttribute('role', 'button');
      row.addEventListener('click', () => window.studioOpenLocalExplorerFile(file.id));
      row.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); row.click(); }
      });
      section.appendChild(row);
    });
    container.appendChild(section);
  }

  function explorerDragSource(row) {
    const localId = row?.dataset.localExplorerFile;
    if (localId && localExplorerFiles.has(String(localId))) return { kind: 'local', id: String(localId) };
    if (!currentProject?.localArchive) return null;
    const id = row?.dataset.fileId || row?.dataset.folderId;
    if (!id) return null;
    const node = currentProject.files.find(file => String(file.id) === String(id));
    if (node?.virtualRoot) return null;
    return node ? {
      kind: 'archive',
      id: String(node.id),
      type: node.type,
      workspaceId: String(currentProject.workspace.id)
    } : null;
  }

  function explorerDropTarget(target) {
    const folderRow = target?.closest?.('.tree-row[data-folder-id]');
    if (folderRow && currentProject?.localArchive) {
      return { kind: 'archive-folder', id: String(folderRow.dataset.folderId) };
    }
    if (target?.closest?.('[data-local-explorer-section]')) return { kind: 'local-files' };
    return null;
  }

  function canDropExplorerItem(source, target) {
    if (!source || !target) return false;
    if (source.kind === 'local') return target.kind === 'archive-folder' && !!currentProject?.localArchive;
    if (source.kind !== 'archive' || !currentProject?.localArchive ||
      source.workspaceId !== String(currentProject.workspace.id)) return false;
    if (target.kind === 'archive-folder') return source.id !== target.id;
    return target.kind === 'local-files' && source.type === 'file';
  }

  const sidebarContent = document.getElementById('sidebar-content');
  let activeExplorerDrag = null;
  let activeExplorerDropTarget = null;

  function clearExplorerDropTarget() {
    activeExplorerDropTarget?.classList.remove('drop-target');
    activeExplorerDropTarget = null;
  }

  sidebarContent?.addEventListener('dragstart', event => {
    const row = event.target.closest?.('.tree-row, .local-explorer-file');
    const source = explorerDragSource(row);
    if (!source) {
      event.preventDefault();
      return;
    }
    activeExplorerDrag = source;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('application/x-mcbcode-explorer-item', JSON.stringify(source));
    row.classList.add('dragging');
  });

  sidebarContent?.addEventListener('dragover', event => {
    if (!activeExplorerDrag) return;
    const target = explorerDropTarget(event.target);
    if (!canDropExplorerItem(activeExplorerDrag, target)) {
      clearExplorerDropTarget();
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    const targetElement = target.kind === 'archive-folder'
      ? event.target.closest('.tree-row[data-folder-id]')
      : event.target.closest('[data-local-explorer-section]');
    if (targetElement !== activeExplorerDropTarget) {
      clearExplorerDropTarget();
      activeExplorerDropTarget = targetElement;
      activeExplorerDropTarget?.classList.add('drop-target');
    }
  });

  sidebarContent?.addEventListener('drop', event => {
    if (!activeExplorerDrag) return;
    const source = activeExplorerDrag;
    const target = explorerDropTarget(event.target);
    if (!canDropExplorerItem(source, target)) return;
    event.preventDefault();
    event.stopPropagation();
    clearExplorerDropTarget();
    const operation = source.kind === 'local'
      ? window.studioMoveLocalExplorerFileIntoArchive?.(source.id, target.id, String(currentProject.workspace.id))
      : target.kind === 'archive-folder'
        ? window.studioArchiveMoveItem?.(source.id, target.id, source.workspaceId)
        : window.studioMoveArchiveFileToLocal?.(source.id, source.workspaceId);
    Promise.resolve(operation).catch(error => {
      window.studioPopup?.alert(`Couldn't move that item: ${error.message || 'the move was not completed.'}`);
    });
  });

  sidebarContent?.addEventListener('dragend', event => {
    event.target.closest?.('.tree-row, .local-explorer-file')?.classList.remove('dragging');
    activeExplorerDrag = null;
    clearExplorerDropTarget();
  });

  sidebarContent?.addEventListener('dragleave', event => {
    if (!sidebarContent.contains(event.relatedTarget)) clearExplorerDropTarget();
  });

  function refreshProjectMenu() {
    const action = document.getElementById('close-project-action');
    if (action) action.style.display = currentProject ? '' : 'none';
  }
  window.studioRefreshProjectMenu = refreshProjectMenu;

  async function closeCurrentProject() {
    if (!currentProject) return false;
    const project = currentProject;
    const hasDirtyTabs = Object.values(editors || {}).some(entry => entry?.dirty);
    const hasDirtyArchive = project.localArchive && project.workspace?.hasChanges;
    if ((hasDirtyTabs || hasDirtyArchive)
      && !(await window.studioPopup.confirm('Close this project and all open tabs? Unsaved changes will be discarded.'))) return false;
    if (typeof window.studioCloseAllTabs !== 'function'
      || !(await window.studioCloseAllTabs({ confirmDirty: false }))) return false;

    if (project.localArchive) window.studioDiscardLocalArchiveWorkspace?.(project.workspace);
    window.studioWorkspacePersistence?.clearActive({ deleteArchive: !!project.localArchive });
    currentProject = null;
    window.studioExtensionEmit?.('workspace.closed', { name: project.name || 'workspace', local: !!project.localArchive });
    cloudNav = null;
    collapsedFolders.clear();
    window.studioSyncBedrockProfile?.();
    window.refreshStudioExportMenu?.();
    window.refreshStudioSearch?.();
    window.updateStudioStatus?.();
    renderSidebarTree();
    return true;
  }
  window.studioCloseProject = closeCurrentProject;

  function renderSidebarTree() {
    const sidebarContent = document.getElementById('sidebar-content');
    const sidebarTitle = document.getElementById('sidebar-title');
    refreshProjectMenu();

    if (!currentProject) {
      sidebarTitle.textContent = 'Explorer';
      sidebarContent.replaceChildren();
      const tabs = [...document.querySelectorAll('#tab-bar .tab')];
      const localIds = new Set(localExplorerFiles.keys());
      if (!tabs.length && !localExplorerFiles.size) {
        const empty = document.createElement('div');
        empty.className = 'explorer-empty';
        empty.textContent = 'no files';
        sidebarContent.appendChild(empty);
      } else {
        tabs.filter(tab => !localIds.has(tab.dataset.tab)).forEach(tab => {
          const id = tab.dataset.tab;
          const label = tab.querySelector('.tab-label')?.textContent || 'untitled';
          const row = document.createElement('div');
          row.className = 'file-item' + (tab.classList.contains('active') ? ' active' : '');
          row.dataset.file = id;
          row.dataset.label = label;
          row.textContent = label;
          row.tabIndex = 0;
          row.setAttribute('role', 'button');
          row.addEventListener('click', () => activateTab(id));
          row.addEventListener('keydown', event => {
            if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); row.click(); }
          });
          sidebarContent.appendChild(row);
        });
      }
      renderLocalExplorerFiles(sidebarContent);
      window.studioRefreshSidebarTitle?.();
      window.updateStudioStatus?.();
      return;
    }

    sidebarTitle.textContent = currentProject.name;
    window.studioRefreshSidebarTitle?.();
    window.updateStudioStatus?.();
    sidebarContent.innerHTML = '';

    const treeRoot = document.createElement('div');
    sidebarContent.appendChild(treeRoot);
    buildTreeLevel(treeRoot, null, 0);
    renderLocalExplorerFiles(sidebarContent);
    if (!currentProject.files.some(file => file.type === 'file') && !localExplorerFiles.size) {
      const empty = document.createElement('div');
      empty.className = 'explorer-empty';
      empty.textContent = 'no files';
      sidebarContent.appendChild(empty);
    }
  }
  window.renderStudioExplorer = renderSidebarTree;
  window.addEventListener('DOMContentLoaded', renderSidebarTree, { once: true });
  window.addEventListener('DOMContentLoaded', async () => {
    try {
      await window.studioWorkspaceReady;
      const savedMedia = await window.studioWorkspacePersistence?.loadLocalExplorerFiles?.();
      (savedMedia || []).forEach(file => {
        if (!file?.id || !file.name || !file.mediaKind || !file.blob || localExplorerFiles.has(String(file.id))) return;
        localExplorerFiles.set(String(file.id), {
          id: String(file.id),
          name: String(file.name),
          mediaKind: String(file.mediaKind || ''),
          source: file.blob,
          content: ''
        });
      });
      renderSidebarTree();
    } catch (error) {
      console.warn('Could not restore standalone local media:', error);
    }
  }, { once: true });

  function buildTreeLevel(container, parentId, depth) {
    const children = currentProject.files
      .filter(f => (f.parent_id ?? null) === parentId)
      .sort((a, b) => {
        if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
        return a.name.localeCompare(b.name);
      });

    children.forEach(f => {
      const row = document.createElement('div');
      row.className = 'tree-row';
      row.style.paddingLeft = (depth * 14 + 4) + 'px';
      row.draggable = !!currentProject.localArchive && !f.virtualRoot;
      row.tabIndex = 0;
      row.setAttribute('role', 'button');
      row.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); row.click(); }
      });

      if (f.type === 'folder') {
        const isCollapsed = collapsedFolders.has(f.id);
        row.classList.toggle('collapsed', isCollapsed);
        row.dataset.folderId = f.id;
        row.innerHTML = '<span class="tree-chevron">▾</span><img src="https://mcbcode.com/img/icons/folder.png" alt=""><span></span>';
        row.querySelector('span:last-child').textContent = f.name;
        container.appendChild(row);

        const childWrap = document.createElement('div');
        childWrap.className = 'tree-children' + (isCollapsed ? ' hidden' : '');
        container.appendChild(childWrap);
        buildTreeLevel(childWrap, f.id, depth + 1);

        row.addEventListener('click', () => {
          const isNowCollapsed = !collapsedFolders.has(f.id);
          if (isNowCollapsed) collapsedFolders.add(f.id);
          else collapsedFolders.delete(f.id);
          row.classList.toggle('collapsed', isNowCollapsed);
          childWrap.classList.toggle('hidden', isNowCollapsed);
        });
      } else {
        row.dataset.fileId = f.id;
        row.innerHTML = '<span class="tree-chevron"></span><img src="https://mcbcode.com/img/icons/file.png" alt=""><span></span>';
        row.querySelector('span:last-child').textContent = f.name;
        row.addEventListener('click', () => openProjectTreeFile(f));
        container.appendChild(row);
      }
    });
  }

  async function openProjectTreeFile(file) {
    if (currentProject && currentProject.localArchive) {
      await openLocalArchiveFile(file);
      return;
    }
    if (mediaKindForFilename(file.name)) {
      const tabId = await openCloudMediaFile(file, currentProject ? currentProject.code : null);
      if (tabId) setActiveTreeFileByTabId(tabId);
      return;
    }
    const id = cloudFileTabId(file, currentProject?.code);
    if (editors[id]) { activateTab(id); setActiveTreeFileByTabId(id); return; } // already open, no request needed
    try {
      const data = await loadCloudTextFile(file);
      openTab(id, file.name, data.content, file.save_id ?? null, file.id ?? null, currentProject ? currentProject.code : null);
      setActiveTreeFileByTabId(id);
    } catch (e) {
      window.studioPopup.alert("Couldn't open that file: " + e.message);
    }
  }

  // highlights whichever tree row matches the tab that's currently open, so the
  // sidebar shows what you're actually looking at
  function setActiveTreeFileByTabId(tabId) {
    if (!currentProject) return;
    const activeEntry = editors[tabId];
    const saveId = tabId.startsWith('cloud_') ? tabId.slice('cloud_'.length) : null;
    const fileTabPrefix = `cloud_file_${String(currentProject.code ?? 'project')}_`;
    const projectFileId = tabId.startsWith(fileTabPrefix) ? tabId.slice(fileTabPrefix.length) : null;
    const mediaEntry = typeof mediaViewers !== 'undefined' ? mediaViewers[tabId] : null;
    const archiveFileId = (activeEntry && activeEntry.localArchiveFile ? String(activeEntry.localArchiveFile.fileId) : null)
      || (mediaEntry && mediaEntry.archiveFileId);
    const cloudMediaFileId = mediaEntry && mediaEntry.projectCode === currentProject.code ? mediaEntry.projectFileId : null;
    document.querySelectorAll('#sidebar-content .tree-row[data-file-id]').forEach(row => {
      const f = currentProject.files.find(x => String(x.id) === row.dataset.fileId);
      const isActive = f && (currentProject.localArchive
        ? String(f.id) === archiveFileId
        : (!!(saveId && f.save_id === saveId) || String(f.id) === cloudMediaFileId || (projectFileId != null && String(f.id) === projectFileId)));
      row.classList.toggle('active', !!isActive);
    });
  }

  renderSidebarTree();
