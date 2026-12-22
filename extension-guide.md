# mcbcode studio extensions — v2

This guide documents the extension format and host API implemented in this repository. It is written for extension authors and coding agents: use the manifest and method names exactly, request only the grants your code needs, and do not assume an API exists unless it is listed here.

The working examples are [`examples/extensions/selection-tool.studiomcbc`](examples/extensions/selection-tool.studiomcbc) and [`examples/extensions/bedrock-wiki-search.studiomcbc`](examples/extensions/bedrock-wiki-search.studiomcbc). The machine-readable manifest schema is [`extension-manifest-v2.schema.json`](extension-manifest-v2.schema.json).

## quick start

A `.studiomcbc` file is UTF-8 JSON with two top-level keys: `manifest` and `files`. It is not a zip archive. The runtime executes the JavaScript string at `manifest.entry`.

```json
{
  "manifest": {
    "formatVersion": 2,
    "id": "yourname.text-tools",
    "name": "Text Tools",
    "version": "1.0.0",
    "description": "A small editor helper.",
    "author": "Your Name",
    "entry": "main.js",
    "permissions": {
      "editor": ["read", "modify"],
      "ui": ["commands"]
    },
    "contributes": {
      "commands": [
        { "id": "yourname.text-tools.wrap", "title": "Wrap Selection" }
      ]
    }
  },
  "files": {
    "main.js": "module.exports.activate = ({ subscriptions }) => {\n  subscriptions.push(studio.commands.register({ id: 'yourname.text-tools.wrap', run: async () => {\n    const editor = await studio.editor.getActive();\n    if (!editor || !editor.selection) return;\n    await studio.editor.replaceSelection('[' + editor.selection + ']');\n  } }));\n};"
  }
}
```

For real projects, create the JSON with a serializer so newlines and quotes in the `files` strings are escaped correctly. A manifest may include extra files, but only the declared entry file is executed; JavaScript imports, `require()`, and host filesystem access are not provided.

### install and approval flow

In Studio, open **Extensions → Manage Extensions → Install Extension → Import .studiomcbc** and select the package. Every capability checkbox starts unchecked. Review the package source and approve only the exact capabilities it needs. Grants are saved separately from package data and are bound to that package version; replacing package contents clears grants and requires a fresh review. You can change or revoke grants later in **Permissions**. Disabled extensions do not run.

Imported extensions are unverified and stored in this browser. There is no connected public catalog or account sync in this implementation.

## package and manifest

The format is validated by `js/extension-core.js`; packages must use `formatVersion: 2`.

| field | meaning |
|---|---|
| `manifest.id` | unique, namespaced id, 3–64 characters; use letters, numbers, `.`, `_`, or `-` |
| `manifest.name` | display name, up to 80 characters |
| `manifest.version` | version label, up to 40 characters |
| `manifest.description` | optional description, up to 500 characters |
| `manifest.author` | optional author label, up to 80 characters |
| `manifest.entry` | safe relative path to the JavaScript entry file |
| `manifest.permissions` | requested granular capabilities; each starts unapproved |
| `manifest.contributes` | commands, panels, context-menu items, and keybindings declared by the package |
| `files` | map of safe relative paths to UTF-8 text; at most 128 files, 1 MB per source, 1.5 MB total |

All contributed command, panel, and menu ids must begin with the extension id and a dot, for example `yourname.text-tools.wrap`. A menu command and a keybinding command must also appear in `contributes.commands`. Keybindings use forms such as `Ctrl+Alt+W` or `Cmd+Shift+K`; each needs a `Ctrl`, `Cmd`, or `Alt` modifier. Shortcuts reserved by Studio or the browser are rejected. Package approvals are bound to a SHA-256 fingerprint of the normalized manifest and source files.

```json
"contributes": {
  "commands": [
    { "id": "yourname.text-tools.wrap", "title": "Wrap Selection", "description": "Wrap selected text." }
  ],
  "panels": [
    { "id": "yourname.text-tools.settings", "title": "Text Tools" }
  ],
  "menus": [
    { "id": "yourname.text-tools.wrap-editor", "title": "Wrap Selection", "command": "yourname.text-tools.wrap", "location": "editor" }
  ],
  "keybindings": [
    { "command": "yourname.text-tools.wrap", "key": "Ctrl+Alt+W" }
  ]
}
```

Supported menu locations are `editor`, `tab`, `explorer`, and `page`.

## permission model

Permissions are independent grant ids, not broad all-or-nothing categories. The extension can request only capabilities it uses. Network access is granted per exact HTTPS origin. A denied call rejects with a permission error; it does not silently gain access.

| manifest request | grant id | allows |
|---|---|---|
| `workspace: ["list"]` | `workspace.list` | list project name and file paths |
| `workspace: ["read"]` | `workspace.read` | read text files in the active project |
| `workspace: ["write"]` | `workspace.write` | edit existing files; cloud files are saved to the active account project |
| `workspace: ["create"]` | `workspace.create` | create files and folders in imported local archives |
| `workspace: ["rename"]` | `workspace.rename` | rename files or folders in imported local archives |
| `workspace: ["delete"]` | `workspace.delete` | delete files or folders in imported local archives; Studio asks for confirmation |
| `workspace: ["search"]` | `workspace.search` | search workspace text; `workspace.read` is also required |
| `workspaceEvents: ["receive"]` | `workspaceEvents.receive` | receive workspace open, close, and file-change events |
| `editor: ["read"]` | `editor.read` | read active tab metadata, text, cursor, and selection |
| `editor: ["modify"]` | `editor.modify` | change active editor text or selection; does not itself save |
| `editor: ["save"]` | `editor.save` | save the active file using Studio’s existing save behavior |
| `editor: ["events"]` | `editor.events` | receive editor active/change/close events (event data does not include file contents) |
| `editor: ["wordClick"]` | `editor.wordClick` | receive `editor.wordClicked` when the user Ctrl/Cmd-clicks a word in editor text; payload does not include document contents |
| `ui: ["commands"]` | `ui.commands` | register and run declared command-palette commands |
| `ui: ["panels"]` | `ui.panels` | register and open declared extension panels; also required for panel lifecycle events |
| `ui: ["statusBar"]` | `ui.statusBar` | add or update status-bar items |
| `ui: ["contextMenus"]` | `ui.contextMenus` | add declared editor, tab, explorer, or page context-menu items |
| `ui: ["keybindings"]` | `ui.keybindings` | activate declared shortcuts for registered commands |
| `ui: ["notifications"]` | `ui.notifications` | show Studio information or warning messages |
| `ui: ["externalLinks"]` | `ui.externalLinks` | open HTTPS links after the user approves this capability; no per-link prompt |
| `storage: ["read"]` | `storage.read` | read this extension’s private browser storage |
| `storage: ["write"]` | `storage.write` | write this extension’s private browser storage |
| `bedrock: ["read"]` | `bedrock.read` | read valid `manifest.json` files from the current workspace |
| `bedrock: ["modify"]` | `bedrock.modify` | update a current workspace manifest; also requires `workspace.write` |
| `network: ["https://api.example.com"]` | `network.origin:https://api.example.com` | request that exact origin through Studio’s network broker |

Create, rename, and delete operations currently work only in imported local `.mcpack` or `.mcaddon` workspaces. Cloud project files can be listed, read, and saved when their corresponding grants are approved, but cloud create/rename/delete APIs are not exposed. Text reads reject binary data and files over 5 MB. Extension writes are limited to 1 MB per file.

Network requests require the server to allow CORS. Only HTTPS is accepted, redirects and credentials are disabled, request bodies are limited to 256 KB, responses to 1 MB, and the extension may call only origins it declared and the user approved. Storage is isolated per extension and limited to 64 KB total. Storage keys may contain letters, digits, `.`, `_`, and `-`.

## runtime and API reference

Studio runs each installed extension in its own `<iframe sandbox="allow-scripts">` without `allow-same-origin`, backed by a restrictive content-security policy. The extension cannot access the Studio document, cookies, or Studio `localStorage`, and direct `fetch()` is blocked. Calls use an owner-bound `MessageChannel` RPC broker; the host checks the caller’s grants on every operation. Use the `studio` object, not `window.parent` or undocumented host globals.

The iframe has its own DOM, which is available for extension-owned panel UI. It does not share Studio’s DOM. Since this is a browser sandbox rather than an OS process sandbox, install code only from sources you trust; malicious synchronous code can still consume browser CPU. The API also cannot stop an extension from doing harmful things inside its own isolated frame.

### lifecycle pattern

```js
module.exports.activate = async ({ extensionId, subscriptions }) => {
  const disposable = studio.commands.register({
    id: 'yourname.text-tools.wrap',
    run: async () => {
      const editor = await studio.editor.getActive();
      if (!editor || !editor.selection) return;
      await studio.editor.replaceSelection(`[${editor.selection}]`);
    }
  });
  subscriptions.push(disposable);
};

module.exports.deactivate = async () => {
  // close extension-owned timers or other resources here
};
```

`studio.commands.register()` requires the command id to exist in `manifest.contributes.commands`. Registration is available only with `ui.commands`. The method returns a disposable; also add it to `context.subscriptions` so Studio can clean it up. An extension may export `module.exports.deactivate` for best-effort cleanup.

### `studio.editor` — grants: `editor.read`, `editor.modify`, `editor.save`

- `await studio.editor.getActive()` returns `null` without an active text tab, or `{ tabId, fileName, language, text, selection, cursor }`.
- `await studio.editor.getText()` returns active editor text or `null`.
- `await studio.editor.getSelection()` returns selected text or `null`.
- `await studio.editor.setText(text)` replaces the complete active document.
- `await studio.editor.insertText(text)` inserts at the current selection/cursor.
- `await studio.editor.replaceSelection(text)` replaces the current selection.
- `await studio.editor.setSelection(from, to)` sets CodeMirror `{ line, ch }` positions; lines and columns are zero-based.
- `await studio.editor.saveActive()` saves the active tab. Writing and saving are separate grants.

### `studio.workspace` — corresponding `workspace.*` grants

- `await studio.workspace.getProject()` returns `{ name, code, local, fileCount }` or `null`; requires `workspace.list`.
- `await studio.workspace.listFiles()` returns `[{ id, name, path, type }]`; requires `workspace.list`.
- `await studio.workspace.readFile(path)` reads a UTF-8 text file; requires `workspace.read`.
- `await studio.workspace.writeFile(path, content)` writes an existing file; requires `workspace.write`.
- `await studio.workspace.createFile(path, content = "")` and `await studio.workspace.createFolder(path)` create items in local archives; require `workspace.create`.
- `await studio.workspace.renameFile(path, newName)` renames a file or folder in local archives; requires `workspace.rename`.
- `await studio.workspace.deleteFile(path)` deletes a file or folder in local archives; requires `workspace.delete` and asks for confirmation.
- `await studio.workspace.search(query, { matchCase })` returns `[{ path, line, column, preview }]`; requires both `workspace.search` and `workspace.read`.

Paths are relative to the active workspace and may not contain `..`, absolute prefixes, or backslashes. For create/rename, pass the target file name/path; parent folders must already exist.

### `studio.commands` — grant: `ui.commands`

- `studio.commands.register({ id, run })` registers a declared command. `run(args)` may be async.
- `await studio.commands.execute(id, args = {})` runs a command already registered by this extension.

Commands are also listed in the Studio command palette. Declared menu entries and keybindings become active only when their separate `ui.contextMenus` or `ui.keybindings` grants are approved.

### `studio.ui`

- `studio.ui.registerPanel({ id })` — grant `ui.panels`; `id` must match a `contributes.panels` entry. Returns a disposable. Build the panel UI in the extension iframe’s `document.body`; `studio.ui.openPanel(id)` displays that extension-owned document in Studio’s panel overlay. Multiple panel ids currently share that one iframe document.
- `await studio.ui.openPanel(id)` and `await studio.ui.closePanel()` — grant `ui.panels`.
- `studio.ui.registerStatusBarItem({ id, text, onClick })` — grant `ui.statusBar`; safe text only. Re-registering an id updates its label. `onClick` is optional.
- `await studio.ui.showInformationMessage(message)` and `await studio.ui.showWarningMessage(message)` — grant `ui.notifications`; text only.
- `await studio.ui.openExternal(url)` — grant `ui.externalLinks`; HTTPS only. The user approves this capability in the extension permission review, so individual opens do not prompt again.

### `studio.storage` — grants: `storage.read`, `storage.write`

- `await studio.storage.get(key, fallback = null)`
- `await studio.storage.set(key, jsonValue)`
- `await studio.storage.delete(key)`
- `await studio.storage.keys()`

Values must be JSON-serializable. Storage belongs to one extension id and is not shared with other extensions or Studio.

### `studio.network` — grant: `network.origin:<exact-origin>`

```js
const response = await studio.network.fetch('https://api.example.com/items', {
  method: 'GET',
  headers: { Accept: 'application/json' }
});
if (response.ok) {
  const items = await response.json();
}
```

Options are `method`, `headers`, and text `body`. The response provides `ok`, `status`, `statusText`, `headers` (pairs), `text()`, and `json()`. Studio mediates this request; the iframe’s native `fetch` remains unavailable.

### `studio.events` — grants: `editor.events`, `editor.wordClick`, `workspaceEvents.receive`, or `ui.panels`

```js
const listener = studio.events.on('editor.activeChanged', event => {
  console.log(event.fileName);
});
subscriptions.push(listener);
```

Supported event names: `editor.activeChanged`, `editor.changed`, `editor.closed`, `editor.wordClicked`, `workspace.opened`, `workspace.closed`, `workspace.filesChanged`, `ui.panelOpened`, and `ui.panelClosed`. Editor lifecycle event payloads contain tab/file metadata and text length, not document contents. `editor.wordClicked` is a separate capability: it fires only for Ctrl/Cmd-clicks on a word and supplies `{ word, tabId, fileName, position, range }`, with zero-based CodeMirror positions. It does not require `editor.events` or expose surrounding source text. Studio preserves the editor’s normal click behavior unless an approved, running extension has subscribed to this event.

### `studio.bedrock`

- `await studio.bedrock.getPackInfo()` — grant `bedrock.read`; returns parsed manifests found in the current workspace.
- `await studio.bedrock.writePackManifest(path, manifestObject)` — requires both `bedrock.modify` and `workspace.write`; the path must identify an existing `manifest.json` file.

## example: selection wrapper

The full package at [`examples/extensions/selection-tool.studiomcbc`](examples/extensions/selection-tool.studiomcbc) demonstrates a command, editor selection access, a contributed keybinding, a context-menu item, a panel, a status-bar button, private storage, an editor event, and notifications. It requests matching grants in its manifest. Import it locally to inspect the permission review and test the extension.

The package at [`examples/extensions/bedrock-wiki-search.studiomcbc`](examples/extensions/bedrock-wiki-search.studiomcbc) demonstrates `editor.wordClick`, `studio.network.fetch`, and `ui.externalLinks`. The Bedrock Wiki does not expose a shareable search-results URL, so this example queries its public Algolia search index and opens the best matching article on `https://wiki.bedrock.dev`. It requests access only to the exact Algolia HTTPS origin; the index uses the same public search-only key as the Wiki’s own search UI.

## author checklist

- Keep `manifest.id` stable and namespaced; prefix every contribution id with it.
- Declare every command, panel, menu, and shortcut before registering it.
- Request only required permissions, and explain surprising permissions in the description.
- Never inject package text into Studio’s DOM. Extension UI belongs in the extension iframe.
- Use `textContent` for text and the documented RPC API for Studio operations.
- Handle rejected permission, network, file, and user-cancellation operations.
- Test with a clean profile, deny at least one requested grant, then revoke a grant while the extension is installed.
- Re-import the exact example package after changing it; package changes require review and reset earlier grants.

For maintainers, run `node --test tests/extension-core.test.js` to validate package and manifest behavior.
