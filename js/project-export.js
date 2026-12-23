// Bedrock pack and project exports for cloud projects and imported local archives.
(() => {
  const exportMenu = document.getElementById('file-export-menu');
  const exportSubmenu = document.getElementById('file-export-submenu');
  const importedPackAction = document.getElementById('export-pack-action');
  if (!exportMenu || !exportSubmenu) return;

  let refreshInProgress = null;
  let refreshingProject = null;
  let lastRefreshKey = '';

  function cleanPath(path) {
    return typeof safeArchivePath === 'function'
      ? safeArchivePath(path)
      : String(path || '').replace(/\\/g, '/').split('/').filter(part => part && part !== '.' && part !== '..').join('/');
  }

  function safeDownloadName(name, fallback = 'bedrock-pack') {
    return String(name || fallback).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim() || fallback;
  }

  function uniquePackFilename(name, usedNames) {
    const base = safeDownloadName(name);
    let candidate = `${base}.mcpack`;
    let suffix = 2;
    while (usedNames.has(candidate.toLowerCase())) candidate = `${base} (${suffix++}).mcpack`;
    usedNames.add(candidate.toLowerCase());
    return candidate;
  }

  function projectPath(file, project) {
    if (project.localArchive && file.virtualPath) return cleanPath(file.virtualPath);
    const nodes = new Map(project.files.map(node => [String(node.id), node]));
    const parts = [file.name];
    let parentId = file.parent_id ?? null;
    const visited = new Set();
    while (parentId != null && !visited.has(String(parentId))) {
      visited.add(String(parentId));
      const parent = nodes.get(String(parentId));
      if (!parent) break;
      parts.push(parent.name);
      parentId = parent.parent_id ?? null;
    }
    return cleanPath(parts.reverse().join('/'));
  }

  function listProjectFiles(project) {
    return (project.files || [])
      .filter(file => file.type === 'file')
      .map(file => ({ file, path: projectPath(file, project) }))
      .filter(entry => entry.path);
  }

  function openEditorForFile(project, file) {
    for (const [tabId, entry] of Object.entries(editors || {})) {
      if (!entry || !entry.cm) continue;
      const sameProject = project.localArchive
        ? entry.localArchiveFile?.workspace === project.workspace
        : (!entry.projectCode || entry.projectCode === project.code);
      if (!sameProject) continue;
      if ((entry.localArchiveFile && String(entry.localArchiveFile.fileId) === String(file.id))
        || (entry.fileId != null && String(entry.fileId) === String(file.id))
        || (entry.saveId != null && file.save_id != null && String(entry.saveId) === String(file.save_id))) {
        return { tabId, entry };
      }
    }
    return null;
  }

  async function readProjectFile(project, file) {
    const open = openEditorForFile(project, file);
    if (open) return new TextEncoder().encode(open.entry.cm.getValue());

    if (project.localArchive && file.zipEntry) return file.zipEntry.async('uint8array');

    const assetUrl = file.download_url || file.asset_url || file.r2_url || file.file_url || file.url;
    const isMedia = typeof mediaKindForFilename === 'function' && mediaKindForFilename(file.name);
    if (assetUrl && (isMedia || file.save_id == null)) {
      const url = new URL(assetUrl, 'https://auth.mcbcode.com');
      if (url.protocol !== 'https:') throw new Error('Only secure asset URLs can be exported.');
      const response = await fetch(url.href, { credentials: url.origin === location.origin ? 'include' : 'omit' });
      if (!response.ok) throw new Error(`asset request failed (${response.status})`);
      return new Uint8Array(await response.arrayBuffer());
    }

    if (file.save_id != null && typeof loadCloudFile === 'function') {
      const saved = await loadCloudFile(file.save_id, file.name);
      return new TextEncoder().encode(saved.content || '');
    }

    throw new Error(`no downloadable content is available for ${file.name}`);
  }

  async function readManifest(project, entry) {
    try {
      const bytes = await readProjectFile(project, entry.file);
      return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    } catch (error) {
      console.warn(`Could not read ${entry.path} for pack export:`, error);
      return null;
    }
  }

  function classifyPack(manifest, rootPath) {
    const types = (Array.isArray(manifest?.modules) ? manifest.modules : [])
      .map(module => String(module?.type || '').toLowerCase());
    const hasResources = types.includes('resources');
    const hasBehavior = types.some(type => ['data', 'script', 'javascript', 'client_data'].includes(type));
    if (hasResources && !hasBehavior) return 'resources';
    if (hasBehavior && !hasResources) return 'behaviors';
    if (hasResources && hasBehavior) return 'mixed';
    if (/(^|\b)(resource|resources|rp)(\b|$)/i.test(rootPath)) return 'resources';
    if (/(^|\b)(behavior|behaviors|bp)(\b|$)/i.test(rootPath)) return 'behaviors';
    return 'other';
  }

  async function discoverPacks(project, entries) {
    const manifests = entries.filter(entry => entry.file.name.toLowerCase() === 'manifest.json');
    const packs = [];
    for (const entry of manifests) {
      const manifest = await readManifest(project, entry);
      if (!manifest || typeof manifest !== 'object') continue;
      const rootPath = entry.path.includes('/') ? entry.path.slice(0, entry.path.lastIndexOf('/')) : '';
      packs.push({
        rootPath,
        manifestPath: entry.path,
        manifest,
        kind: classifyPack(manifest, rootPath),
        name: String(manifest.header?.name || rootPath.split('/').filter(Boolean).pop() || 'bedrock-pack')
      });
    }
    return packs;
  }

  function filesForPack(pack, packs, entries) {
    const prefix = pack.rootPath ? `${pack.rootPath}/` : '';
    const nestedRoots = packs
      .filter(candidate => candidate !== pack && candidate.rootPath !== pack.rootPath
        && (pack.rootPath ? candidate.rootPath.startsWith(prefix) : !!candidate.rootPath))
      .map(candidate => `${candidate.rootPath}/`);
    return entries.filter(entry => {
      if (pack.rootPath && !entry.path.startsWith(prefix)) return false;
      if (nestedRoots.some(nested => entry.path.startsWith(nested))) return false;
      return true;
    }).map(entry => ({ ...entry, relativePath: pack.rootPath ? entry.path.slice(prefix.length) : entry.path }));
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = safeDownloadName(filename);
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function zipFiles(project, entries) {
    if (typeof JSZip === 'undefined') throw new Error('The ZIP library did not load. Reload the studio and try again.');
    const zip = new JSZip();
    for (const entry of entries) {
      const path = cleanPath(entry.relativePath || entry.path);
      if (!path) continue;
      zip.file(path, await readProjectFile(project, entry.file));
    }
    return zip.generateAsync({ type: 'blob', mimeType: 'application/zip', compression: 'DEFLATE' });
  }

  async function makePackBlob(project, pack, packs, entries) {
    const packFiles = filesForPack(pack, packs, entries);
    if (!packFiles.some(entry => entry.path === pack.manifestPath)) {
      throw new Error(`the manifest for ${pack.name} is outside the pack folder`);
    }
    return zipFiles(project, packFiles);
  }

  function menuRow(label, action, onClick) {
    const row = document.createElement('div');
    row.textContent = label;
    row.tabIndex = 0;
    row.setAttribute('role', 'menuitem');
    row.dataset.exportAction = action;
    if (onClick) row.addEventListener('click', onClick);
    return row;
  }

  function setPlaceholder(label) {
    exportSubmenu.replaceChildren();
    const row = document.createElement('div');
    row.className = 'export-menu-note';
    row.textContent = label;
    row.setAttribute('role', 'presentation');
    exportSubmenu.appendChild(row);
  }

  function projectKey(project) {
    if (!project) return '';
    return project.localArchive
      ? `archive:${project.workspace?.id || project.name}`
      : `cloud:${project.code}:${project.files?.length || 0}`;
  }

  async function refreshExportMenu(force = false) {
    const project = typeof currentProject === 'undefined' ? null : currentProject;
    const key = projectKey(project);
    if (!force && key && key === lastRefreshKey) return;
    if (refreshInProgress && refreshingProject === project) return refreshInProgress;

    if (!project) {
      lastRefreshKey = '';
      setPlaceholder('Open a project or imported pack to export.');
      if (importedPackAction) importedPackAction.style.display = 'none';
      return;
    }

    const operation = (async () => {
      setPlaceholder('Checking project packs…');
      const entries = listProjectFiles(project);
      const packs = await discoverPacks(project, entries);
      if (typeof currentProject === 'undefined' || currentProject !== project) return;
      exportSubmenu.replaceChildren();
      if (importedPackAction) {
        importedPackAction.textContent = 'Export imported archive';
        importedPackAction.style.display = project.localArchive ? '' : 'none';
        if (project.localArchive) exportSubmenu.appendChild(importedPackAction);
      }

      const behaviors = packs.filter(pack => pack.kind === 'behaviors' || pack.kind === 'mixed');
      const resources = packs.filter(pack => pack.kind === 'resources' || pack.kind === 'mixed');
      const recognized = new Set([...behaviors, ...resources]);
      const others = packs.filter(pack => !recognized.has(pack));

      const addPackDownload = (pack, allPacks, allEntries, label) => {
        const row = menuRow(label, 'pack');
        row.addEventListener('click', async () => {
          row.textContent = 'Building pack…';
          row.style.pointerEvents = 'none';
          try {
            const blob = await makePackBlob(project, pack, allPacks, allEntries);
            downloadBlob(blob, `${safeDownloadName(pack.name)}.mcpack`);
          } catch (error) {
            console.error('Pack export failed:', error);
            window.studioPopup.alert(`Couldn't export ${pack.name}: ${error.message || 'unknown error.'}`);
          } finally {
            row.textContent = label;
            row.style.pointerEvents = '';
          }
        });
        exportSubmenu.appendChild(row);
      };

      const addCategoryExports = (category, label) => {
        if (category.length === 1) {
          addPackDownload(category[0], packs, entries, `Download ${label} (.mcpack)`);
          return;
        }
        if (!category.length) return;
        const rowLabel = `Download ${label} (${category.length} packs as .zip)`;
        const row = menuRow(rowLabel, 'pack-group');
        row.addEventListener('click', async () => {
          row.textContent = 'Building pack archive…';
          row.style.pointerEvents = 'none';
          try {
            const zip = new JSZip();
            const usedNames = new Set();
            for (const pack of category) {
              const blob = await makePackBlob(project, pack, packs, entries);
              zip.file(uniquePackFilename(pack.name, usedNames), blob);
            }
            const blob = await zip.generateAsync({ type: 'blob', mimeType: 'application/zip', compression: 'DEFLATE' });
            downloadBlob(blob, `${safeDownloadName(project.name, 'project')}-${label}.zip`);
          } catch (error) {
            console.error('Pack export failed:', error);
            window.studioPopup.alert(`Couldn't export ${label}: ${error.message || 'unknown error.'}`);
          } finally {
            row.textContent = rowLabel;
            row.style.pointerEvents = '';
          }
        });
        exportSubmenu.appendChild(row);
      };

      addCategoryExports(behaviors, 'behaviors');
      addCategoryExports(resources, 'resources');
      others.forEach(pack => addPackDownload(pack, packs, entries, `Download ${pack.name} (.mcpack)`));

      if (behaviors.length && resources.length) {
        const addonRow = menuRow('Export .mcaddon', 'addon');
        addonRow.addEventListener('click', async () => {
          addonRow.textContent = 'Building .mcaddon…';
          addonRow.style.pointerEvents = 'none';
          try {
            const addon = new JSZip();
            const usedNames = new Set();
            for (const pack of new Set([...behaviors, ...resources])) {
              const packBlob = await makePackBlob(project, pack, packs, entries);
              addon.file(uniquePackFilename(pack.name, usedNames), packBlob);
            }
            const blob = await addon.generateAsync({ type: 'blob', mimeType: 'application/zip', compression: 'DEFLATE' });
            downloadBlob(blob, `${safeDownloadName(project.name, 'addon')}.mcaddon`);
          } catch (error) {
            console.error('Addon export failed:', error);
            window.studioPopup.alert(`Couldn't export the .mcaddon: ${error.message || 'unknown error.'}`);
          } finally {
            addonRow.textContent = 'Export .mcaddon';
            addonRow.style.pointerEvents = '';
          }
        });
        exportSubmenu.appendChild(addonRow);
      }

      if (!project.localArchive) {
        const projectRow = menuRow('Download project (.zip)', 'project');
        projectRow.addEventListener('click', async () => {
          projectRow.textContent = 'Building project ZIP…';
          projectRow.style.pointerEvents = 'none';
          try {
            const blob = await zipFiles(project, entries.map(entry => ({ ...entry, relativePath: entry.path })));
            downloadBlob(blob, `${safeDownloadName(project.name, 'project')}.zip`);
          } catch (error) {
            console.error('Project export failed:', error);
            window.studioPopup.alert(`Couldn't export the project: ${error.message || 'unknown error.'}`);
          } finally {
            projectRow.textContent = 'Download project (.zip)';
            projectRow.style.pointerEvents = '';
          }
        });
        exportSubmenu.appendChild(projectRow);
      }

      if (!exportSubmenu.children.length) setPlaceholder('No project files are available to export.');
      lastRefreshKey = key;
    })().catch(error => {
      console.error('Could not prepare the export menu:', error);
      if (typeof currentProject !== 'undefined' && currentProject === project) {
        setPlaceholder('Could not read project manifests. Try opening the menu again.');
        lastRefreshKey = '';
      }
    });
    refreshingProject = project;
    refreshInProgress = operation.finally(() => {
      if (refreshingProject === project) {
        refreshInProgress = null;
        refreshingProject = null;
      }
    });
    return refreshInProgress;
  }

  exportMenu.addEventListener('mouseenter', () => { refreshExportMenu(true); });
  exportMenu.addEventListener('focusin', event => {
    if (event.target === exportMenu) refreshExportMenu(true);
  });
  exportMenu.addEventListener('keydown', event => {
    if (event.target === exportMenu && (event.key === 'Enter' || event.key === ' ' || event.key === 'ArrowRight')) {
      event.preventDefault();
      refreshExportMenu(true);
    }
  });
  exportMenu.addEventListener('keydown', event => {
    if (event.target.matches('[data-export-action]') && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      event.target.click();
    }
  });
  window.refreshStudioExportMenu = () => refreshExportMenu(true);
  refreshExportMenu(true);
})();
