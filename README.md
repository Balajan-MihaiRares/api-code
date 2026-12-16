# Kite

Kite is a small, private desktop chat app for using your own Claude API key.
It looks and works much like the Claude app: your chats in a sidebar on the
left, the conversation in the middle, and a model picker next to the message box.

Each person installs their own copy. Chats, settings and the key stay on that
computer and are never shared.

## Install

Download **Kite-Setup-x.y.z.exe** (see "Building the installer" below), double-click it, and follow
[the one-page setup guide](docs/SETUP-GUIDE.md). No programming or command line needed.

## What it does

- **Chat with Claude** with answers that appear as they are written, with
  formatting, tables and code blocks (with a Copy button).
- **Switch models** from the picker by the message box: Opus 5.5 (default),
  Sonnet 5.5, Haiku 5.5 or Fable 5.2. Each answer shows which model wrote it
  and what it cost.
- **Choose how hard it thinks**: Quick, Balanced or Deep. Quick is cheapest.
  You can open "Thought process" above an answer to see a summary of its thinking.
- **Add photos, PDFs and text files** with the + button, by pasting, or by
  dragging them onto the window.
- **Chat list**: chats get a title automatically. Use the ⋯ menu to star,
  rename or delete a chat, and the search box to find one.
- **Light and dark themes**, or follow the Windows setting.
- **Spend counter** in the bottom left: an estimate of how much of the credit
  has been used. Click it to correct the number from the Claude Console's
  billing page (useful when two people share one key, since each copy only
  counts its own use).
- **Stop button**: while Claude is answering, the send button becomes a stop button.

### Projects, threads and agent mode

- **Projects** (in the sidebar) group threads that share **instructions**, a
  **folder** on your computer and a **memory** Claude keeps notes in. Open a
  project's ⋯ menu to change them.
- **Threads** are chats inside a project. Click **+** next to a project to start one.
- **Project chat** keeps the overview of a project. Ask it for bigger work and it
  starts threads that work on their own; it can check on them for you.
- **Agent mode** (the ✦ Agent button by the message box) lets Claude *do*
  things: read and change files in the project folder, run commands, search the
  web, use skills and add-ons. Every step is shown and can be opened to see
  details. The send button becomes **Stop**. Before Claude changes a file, runs
  a command or uses an add-on, it asks you (you can change this in
  Settings → Agent). Each task pauses at a spending limit ($2 by default).
- **Skills** (Settings → Skills) are expert instructions, the same format as
  Claude Code skills. Add them from a GitHub link (for example
  `https://github.com/obra/superpowers` or `https://github.com/DietrichGebert/ponytail`),
  a .zip file (a skill downloaded from claude.ai), a folder, or copy them from
  Claude Code on this computer. Type `/name` in agent mode to use one, or mark one
  **Always on** (that's how Ponytail is meant to run).
- **Add-ons** (Settings → Add-ons) are MCP servers on your computer, such as
  Roblox Studio or Blender. **Import from the Claude app** copies the ones you
  already set up there. Blender still needs its add-on running inside Blender,
  and Roblox Studio needs to be open, just like with the Claude app.

### Memory, keys, import and updates

- **Memory** (Settings → Memory): notes about you and your work that every chat
  and project can read. Claude adds to it by itself (you can turn that off) and
  you can edit it. It's stored on this computer, so it stays when you switch keys.
- **About you** (Settings → General): a few lines every new chat starts with.
- **Several API keys** (Settings → Keys): save more than one, switch with
  **Use this key**. Each key keeps its own credit and spend.
- **Working folder for any chat**: with ✦ Agent on, the folder button next to it
  picks the folder Claude works in. Settings → General sets one for new chats.
- **Project files**: text files every chat in a project reads (project settings).
- **Import from Claude** (Settings → Import & updates): import the .zip from
  claude.ai → Settings → Privacy → Export data. Chats, projects (instructions
  and files) and Claude's memory come in. Importing twice doesn't make copies.
- **Backup**: one .zip with all chats, projects and memory (never the keys), to
  move to another computer. Restore it with the same Import button.
- **Automatic updates**: Kite checks GitHub releases when it starts and every
  4 hours, downloads a new version in the background, and installs it when you
  click **Restart to update** or the next time Kite closes.
- **Text size** and **Enter to send** (Settings → General).

Keyboard shortcuts: **Enter** sends, **Shift+Enter** adds a new line,
**Ctrl+N** starts a new chat, **Ctrl+B** hides the sidebar, **Ctrl+,** opens Settings.

## Your API key

The first time Kite opens, it asks for the API key. Kite checks the key with
Claude, then saves it encrypted with Windows' own protection for your Windows
account. The key is never written into the app's code or sent anywhere
except to Claude. To change or remove it, open Settings (bottom left).

Where things are stored on Windows: `%APPDATA%\Kite` (settings, the encrypted
key, and one file per chat in the `conversations` folder).

## Costs

Prices used by the spend counter (US dollars per million tokens, input / output):

| Model | Input | Output |
|---|---|---|
| Opus 5.5 | $4 | $20 |
| Sonnet 5.5 | $2 | $10 |
| Haiku 5.5 | $0.10 | $0.50 |
| Fable 5.2 | $8 | $40 |

Kite caches each conversation so later messages in the same chat re-read the
earlier part at a much lower price. Long chats with attached PDFs or photos
still cost more per message than short ones, so start a new chat when you
change topic.

---

## For developers

Requires Node.js 20 or newer.

```
npm install
npm start      # run the app
npm test       # unit tests
```

Layout:

- `src/main/` runs in the background (Electron main process): `agent.js` is the
  task loop (chat and agent mode), `claude.js` builds API requests, `tools.js`
  holds the file and command tools (confined to the project folder), `skills.js`
  installs and loads skills, `mcp.js` runs add-ons, `store.js` saves settings,
  keys, memory, chats and projects, `importer.js` reads Claude exports and Kite
  backups, `updater.js` handles automatic updates, `models.js` holds the model
  list and prices.
- `src/preload.js` is the narrow bridge the window is allowed to use. The
  window never sees the API key.
- `src/renderer/` is the window itself (plain HTML, CSS and JavaScript).

### Building the installer

GitHub builds the Windows installer automatically on every push and pull request
(see `.github/workflows/build-windows.yml`). To download it: open the repository on
GitHub, go to **Actions → Build Windows installer**, click the latest green run, and
download **Kite-Setup** under *Artifacts* (it's a zip with the .exe inside).
### Releasing a new version

When a change with a new `version` in `package.json` is merged into `main`, the
same workflow publishes it as a GitHub release (tag `v<version>`, with the
installer and `latest.yml`). Every installed copy of Kite then finds it and
updates itself. Merging without changing the version publishes nothing.

Installed copies can only read releases they have access to: if the repository
is private, each person adds a GitHub token with read access in
Settings → Import & updates.

On a Windows computer you can build it yourself with `npm run dist`; the installer
lands in `dist/`.

For testing, `KITE_BASE_URL` points the app at a different API address and
`KITE_DATA_DIR` at a different data folder.
