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

## Coming next

**Agent mode**: let Claude work with files in a folder you choose and search the web,
showing every step, with a Stop button. It will also load skills (Superpowers, Ponytail,
the Roblox dev skill) and connect to add-ons on your PC such as Roblox Studio and Blender.

---

## For developers

Requires Node.js 20 or newer.

```
npm install
npm start      # run the app
npm test       # unit tests
```

Layout:

- `src/main/` runs in the background (Electron main process): `claude.js` talks
  to the Claude API, `store.js` saves settings, the key and chats,
  `models.js` holds the model list and prices.
- `src/preload.js` is the narrow bridge the window is allowed to use. The
  window never sees the API key.
- `src/renderer/` is the window itself (plain HTML, CSS and JavaScript).

### Building the installer

GitHub builds the Windows installer automatically on every push and pull request
(see `.github/workflows/build-windows.yml`). To download it: open the repository on
GitHub, go to **Actions → Build Windows installer**, click the latest green run, and
download **Kite-Setup** under *Artifacts* (it's a zip with the .exe inside).
Pushing a tag such as `v0.1.0` also attaches the .exe to a GitHub Release.

On a Windows computer you can build it yourself with `npm run dist`; the installer
lands in `dist/`.

For testing, `KITE_BASE_URL` points the app at a different API address and
`KITE_DATA_DIR` at a different data folder.
