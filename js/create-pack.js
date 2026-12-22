// Create a fresh Bedrock pack and open it as an editable local archive workspace.
(() => {
  const overlay = document.getElementById('create-pack-overlay');
  const form = document.getElementById('create-pack-form');
  const nameInput = document.getElementById('create-pack-name');
  const descriptionInput = document.getElementById('create-pack-description');
  const typeInput = document.getElementById('create-pack-type');
  const iconInput = document.getElementById('create-pack-icon');
  const skinInput = document.getElementById('create-pack-skin');
  const skinField = document.getElementById('create-pack-skin-field');
  const iconPreview = document.getElementById('create-pack-icon-preview');
  const message = document.getElementById('create-pack-message');
  const submitButton = document.getElementById('create-pack-submit');
  const closeButton = document.getElementById('create-pack-close');
  const cancelButton = document.getElementById('create-pack-cancel');
  if (!overlay || !form) return;

  const typeNotes = {
    script: 'Creates a behavior pack with a script entry point, @minecraft/server dependency, and starter folders.',
    addon: 'Creates linked behavior and resource packs inside one .mcaddon, with starter folders for both.',
    texture: 'Creates a resource pack with texture, model, animation, sound, and text folders.',
    skin: 'Creates a skin pack with the required metadata, localization files, and your uploaded skin texture.'
  };
  let previousFocus = null;
  let iconPreviewUrl = null;
  let isBuilding = false;

  function setMessage(text, state = '') {
    message.textContent = text;
    message.dataset.state = state;
  }

  function updateTypeFields() {
    const needsSkin = typeInput.value === 'skin';
    skinField.hidden = !needsSkin;
    skinInput.required = needsSkin;
    document.getElementById('create-pack-type-note').textContent = typeNotes[typeInput.value] || '';
  }

  function clearIconPreview() {
    if (iconPreviewUrl) URL.revokeObjectURL(iconPreviewUrl);
    iconPreviewUrl = null;
    iconPreview.replaceChildren(document.createTextNode('no icon'));
  }

  function updateIconPreview() {
    clearIconPreview();
    const file = iconInput.files && iconInput.files[0];
    if (!file) return;
    iconPreviewUrl = URL.createObjectURL(file);
    const image = document.createElement('img');
    image.src = iconPreviewUrl;
    image.alt = 'Selected pack icon preview';
    iconPreview.replaceChildren(image);
  }

  function openDialog() {
    if (isBuilding) return;
    previousFocus = document.activeElement;
    form.reset();
    typeInput.value = 'script';
    updateTypeFields();
    clearIconPreview();
    setMessage('');
    overlay.classList.add('show');
    overlay.setAttribute('aria-hidden', 'false');
    requestAnimationFrame(() => nameInput.focus());
  }

  function closeDialog() {
    if (isBuilding) return;
    overlay.classList.remove('show');
    overlay.setAttribute('aria-hidden', 'true');
    setMessage('');
    if (previousFocus && typeof previousFocus.focus === 'function') previousFocus.focus();
    previousFocus = null;
  }

  function safeFilename(name) {
    return String(name || 'new-pack')
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
      .replace(/[. ]+$/g, '')
      .trim() || 'new-pack';
  }

  function localizationKey(name) {
    const key = String(name || '')
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^A-Za-z0-9_]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 48);
    return key || 'New_Skin_Pack';
  }

  function createUuid() {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
    const bytes = new Uint8Array(16);
    globalThis.crypto.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = [...bytes].map(value => value.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }

  function jsonFile(zip, path, value) {
    zip.file(path, `${JSON.stringify(value, null, 2)}\n`);
  }

  function addFolderReadmes(zip, folders) {
    folders.forEach(([path, detail]) => {
      zip.file(`${path.replace(/\/$/, '')}/README.md`, `${detail}\n`);
    });
  }

  function engineVersion() {
    // Keep the starter aligned with the current stable server API definitions bundled by Studio.
    return [1, 26, 70];
  }

  function makePackManifest({ name, description, headerUuid, modules, dependencies = [], formatVersion = 2 }) {
    const header = { name, description, uuid: headerUuid, version: [1, 0, 0] };
    if (formatVersion === 2) header.min_engine_version = engineVersion();
    return { format_version: formatVersion, header, modules, ...(dependencies.length ? { dependencies } : {}) };
  }

  function makeBehaviorPack({ name, description, iconBytes, isScript, resourceUuid = null }) {
    const zip = new JSZip();
    const headerUuid = createUuid();
    const modules = [{
      description: 'Behavior Pack',
      type: 'data',
      uuid: createUuid(),
      version: [1, 0, 0]
    }];
    const dependencies = [];
    if (isScript) {
      modules.push({
        description: 'JavaScript entry point',
        type: 'script',
        language: 'javascript',
        entry: 'scripts/main.js',
        uuid: createUuid(),
        version: [1, 0, 0]
      });
      dependencies.push({ module_name: '@minecraft/server', version: '2.12.0' });
    }
    if (resourceUuid) dependencies.push({ uuid: resourceUuid, version: [1, 0, 0] });

    jsonFile(zip, 'manifest.json', makePackManifest({
      name,
      description,
      headerUuid,
      modules,
      dependencies
    }));
    zip.file('README.md', `${name}\n\n${description}\n\nThis behavior pack was created in mcbCode Studio. Edit the files here, then export the pack from File > Export.\n`);
    if (iconBytes) zip.file('pack_icon.png', iconBytes);
    addFolderReadmes(zip, [
      ['functions', 'Add .mcfunction files here. Call them from a world or another function.'],
      ['entities', 'Add entity definition JSON files here.'],
      ['items', 'Add item definition JSON files here.'],
      ['loot_tables', 'Add loot table JSON files here.'],
      ['recipes', 'Add recipe JSON files here.'],
      ['structures', 'Add structure files here.'],
      ['texts', 'Add language files here, such as en_US.lang.']
    ]);
    if (isScript) {
      zip.file('scripts/main.js', `import { world } from "@minecraft/server";\n\n// Add event subscriptions and gameplay logic for ${name} here.\nvoid world;\n`);
      zip.file('scripts/README.md', 'This is the script module entry point declared in manifest.json. Add JavaScript files here and import them from main.js.\n');
    }
    return { zip, uuid: headerUuid };
  }

  function makeResourcePack({ name, description, iconBytes }) {
    const zip = new JSZip();
    const headerUuid = createUuid();
    jsonFile(zip, 'manifest.json', makePackManifest({
      name,
      description,
      headerUuid,
      modules: [{
        description: 'Resource Pack',
        type: 'resources',
        uuid: createUuid(),
        version: [1, 0, 0]
      }]
    }));
    zip.file('README.md', `${name}\n\n${description}\n\nThis resource pack was created in mcbCode Studio. Edit the files here, then export the pack from File > Export.\n`);
    if (iconBytes) zip.file('pack_icon.png', iconBytes);
    addFolderReadmes(zip, [
      ['textures/blocks', 'Add block textures here.'],
      ['textures/items', 'Add item textures here.'],
      ['textures/entity', 'Add entity textures here.'],
      ['textures/ui', 'Add user-interface textures here.'],
      ['models/entity', 'Add client entity model geometry here.'],
      ['animations', 'Add animation JSON files here.'],
      ['render_controllers', 'Add render controller JSON files here.'],
      ['sounds', 'Add sound assets and definitions here.'],
      ['particles', 'Add particle effect JSON files here.'],
      ['materials', 'Add material definitions here.'],
      ['texts', 'Add language files here, such as en_US.lang.']
    ]);
    return { zip, uuid: headerUuid };
  }

  function makeSkinPack({ name, description, iconBytes, skinBytes }) {
    const zip = new JSZip();
    const packKey = localizationKey(name);
    const skinKey = 'DefaultSkin';
    jsonFile(zip, 'manifest.json', makePackManifest({
      name,
      description,
      headerUuid: createUuid(),
      formatVersion: 1,
      modules: [{
        type: 'skin_pack',
        uuid: createUuid(),
        version: [1, 0, 0]
      }]
    }));
    jsonFile(zip, 'skins.json', {
      serialize_name: packKey,
      localization_name: packKey,
      skins: [{
        localization_name: skinKey,
        geometry: 'geometry.humanoid.custom',
        texture: 'skin.png',
        type: 'free'
      }]
    });
    zip.file('texts/en_US.lang', `skinpack.${packKey}=${name}\nskin.${packKey}.${skinKey}=Default Skin\n`);
    jsonFile(zip, 'texts/languages.json', ['en_US']);
    zip.file('skin.png', skinBytes);
    zip.file('README.md', `${name}\n\n${description}\n\nReplace skin.png with a 64×64 or 64×32 skin texture. The current entry uses the standard Steve model; update geometry in skins.json for an Alex model.\n`);
    if (iconBytes) zip.file('pack_icon.png', iconBytes);
    return zip;
  }

  async function readPng(file, label) {
    if (!file) return null;
    if (file.size > 10 * 1024 * 1024) throw new Error(`${label} must be smaller than 10 MB.`);
    const signature = new Uint8Array(await file.slice(0, 8).arrayBuffer());
    const pngSignature = [137, 80, 78, 71, 13, 10, 26, 10];
    if (!pngSignature.every((value, index) => signature[index] === value)) {
      throw new Error(`${label} must be a valid PNG file.`);
    }
    return new Uint8Array(await file.arrayBuffer());
  }

  async function validateSkinTexture(file) {
    const image = new Image();
    const objectUrl = URL.createObjectURL(file);
    try {
      await new Promise((resolve, reject) => {
        image.onload = resolve;
        image.onerror = () => reject(new Error('Skin texture must be a readable PNG image.'));
        image.src = objectUrl;
      });
      if (!((image.naturalWidth === 64 && image.naturalHeight === 64) ||
          (image.naturalWidth === 64 && image.naturalHeight === 32))) {
        throw new Error('Skin texture must be 64×64 or 64×32 pixels.');
      }
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  }

  async function buildPackFile({ name, description, type, iconBytes, skinBytes }) {
    if (typeof JSZip === 'undefined') throw new Error('The ZIP library did not load. Reload Studio and try again.');
    const filenameStem = safeFilename(name);
    let bytes;
    let extension;

    if (type === 'addon') {
      const resource = makeResourcePack({ name: `${name} Resources`, description, iconBytes });
      const behavior = makeBehaviorPack({ name: `${name} Behaviors`, description, iconBytes, isScript: false, resourceUuid: resource.uuid });
      const [behaviorBytes, resourceBytes] = await Promise.all([
        behavior.zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }),
        resource.zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' })
      ]);
      const addon = new JSZip();
      addon.file(`${filenameStem} Behavior.mcpack`, behaviorBytes);
      addon.file(`${filenameStem} Resources.mcpack`, resourceBytes);
      bytes = await addon.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
      extension = 'mcaddon';
    } else {
      const zip = type === 'script'
        ? makeBehaviorPack({ name, description, iconBytes, isScript: true }).zip
        : type === 'texture'
          ? makeResourcePack({ name, description, iconBytes }).zip
          : makeSkinPack({ name, description, iconBytes, skinBytes });
      bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
      extension = 'mcpack';
    }

    return new File([bytes], `${filenameStem}.${extension}`, { type: 'application/zip' });
  }

  async function openPackInEditor(file, extension) {
    const workspace = await loadArchiveWorkspace(file, extension);
    archiveWorkspaces.add(workspace);
    latestArchiveWorkspace = workspace;
    currentProject = {
      name: file.name.replace(/\.(mcpack|mcaddon)$/i, ''),
      files: workspace.files,
      localArchive: true,
      workspace
    };
    collapsedFolders.clear();
    window.studioSyncBedrockProfile?.();
    window.refreshStudioExportMenu?.();
    renderSidebarTree();
    document.getElementById('sidebar-wrap')?.classList.remove('collapsed');
    overlay.classList.remove('show');
    overlay.setAttribute('aria-hidden', 'true');

    const firstManifest = workspace.files.find(fileEntry => fileEntry.type === 'file' && fileEntry.name.toLowerCase() === 'manifest.json');
    if (firstManifest) await openLocalArchiveFile(firstManifest);
    else throw new Error('The generated pack is missing its manifest.');
    setMessage('');
    if (previousFocus && typeof previousFocus.focus === 'function') previousFocus.focus();
    previousFocus = null;
  }

  async function handleSubmit(event) {
    event.preventDefault();
    if (isBuilding) return;
    if ([...archiveWorkspaces].some(workspace => workspace.hasChanges)) {
      setMessage('Export your edited pack before creating another pack.', 'error');
      return;
    }
    if (!form.reportValidity()) return;

    const name = nameInput.value.trim();
    const description = descriptionInput.value.trim();
    const type = typeInput.value;
    const iconFile = iconInput.files && iconInput.files[0];
    const skinFile = skinInput.files && skinInput.files[0];
    if (!name || !description) {
      setMessage('Enter a pack name and description.', 'error');
      return;
    }
    if (type === 'skin' && !skinFile) {
      setMessage('Choose a skin texture PNG to create a usable skin pack.', 'error');
      return;
    }

    isBuilding = true;
    submitButton.disabled = true;
    cancelButton.disabled = true;
    closeButton.disabled = true;
    setMessage('Building the pack…');
    try {
      const [iconBytes, skinBytes] = await Promise.all([
        readPng(iconFile, 'Pack icon'),
        type === 'skin' ? readPng(skinFile, 'Skin texture') : Promise.resolve(null)
      ]);
      if (type === 'skin') await validateSkinTexture(skinFile);
      const packFile = await buildPackFile({ name, description, type, iconBytes, skinBytes });
      setMessage('Opening your new pack in the editor…');
      await openPackInEditor(packFile, type === 'addon' ? 'mcaddon' : 'mcpack');
    } catch (error) {
      console.error('Pack creation failed:', error);
      setMessage(error.message || 'Could not create the pack. Try again.', 'error');
    } finally {
      isBuilding = false;
      submitButton.disabled = false;
      cancelButton.disabled = false;
      closeButton.disabled = false;
    }
  }

  window.openStudioCreatePack = openDialog;
  typeInput.addEventListener('change', updateTypeFields);
  iconInput.addEventListener('change', updateIconPreview);
  form.addEventListener('submit', handleSubmit);
  closeButton.addEventListener('click', closeDialog);
  cancelButton.addEventListener('click', closeDialog);
  overlay.addEventListener('mousedown', event => {
    if (isBuilding) {
      event.stopImmediatePropagation();
      return;
    }
    if (event.target === overlay) closeDialog();
  });
  overlay.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeDialog();
      return;
    }
    if (event.key !== 'Tab') return;
    const focusable = [...overlay.querySelectorAll('input:not([disabled]), textarea:not([disabled]), select:not([disabled]), button:not([disabled])')]
      .filter(element => !element.closest('[hidden]'));
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  });
  clearIconPreview();
  updateTypeFields();
})();
