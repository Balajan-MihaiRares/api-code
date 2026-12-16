# Setting up Kite (one page)

Kite is a chat app for Claude that runs on your own Windows computer. It
uses an API key, so you pay only for what you use out of the key's credit.
Your chats stay on your computer.

## 1. Install it

1. Get the file **Kite-Setup-0.3.0.exe** (Mihai can send it to you).
2. Double-click it.
3. Windows may show a blue box that says **"Windows protected your PC"**.
   This appears because Kite is a small private app that Microsoft doesn't
   know. Click **More info**, then **Run anyway**.
4. Kite installs by itself in a few seconds and opens. You'll also find a
   **Kite** icon on your desktop and in the Start menu.

You only do this once. After that, Kite downloads new versions by itself.
When one is ready, a box in the bottom left says **Restart to update**
(it also updates the next time you close Kite).

## 2. Add your API key

1. Open the **Claude Console** at **platform.claude.com** and sign in with the
   account that has the credit.
2. Go to **API Keys** and click **Create Key**. Give it a name, such as
   "Kite – your name", so each person has their own key and you can see who
   used what.
3. Copy the key. It starts with `sk-ant-` and is shown only once.
4. In Kite, the Settings window opens by itself the first time, on **Keys**.
   Give the key a name, type how many dollars of credit it has (for example
   100), paste the key and click **Save key**. Kite checks it first.

**Got your key from another website** (one that sells Claude access, so the
key doesn't start with `sk-ant-`)? Click **Key from a website other than
Anthropic?** and paste the address that website gives for the **Anthropic
format** (for Claude Code), for example `https://api.venusapi.dev`. Don't use
the "OpenAI-compatible" address. Kite then offers the models that website has.
Web search isn't available with these keys.

Keep the key private: anyone who has it can spend the credit.

You can save more than one key (for example a new one when the credit runs
out) and switch with **Use this key**. Your chats, projects and memory stay
the same whichever key you use.

## 3. The spend counter

The bar in the bottom left shows roughly how much of the key in use you
have spent. It only counts your own copy, so now and then check **Billing**
in the Claude Console and type the real amount into **Settings → Keys →
Spent so far**.

## 4. Start chatting

- Type in the box and press **Enter** to send. **Shift+Enter** starts a new line.
- The button next to the box picks the model:
  - **Opus 5.5**: smart, for most things.
  - **Sonnet 5.5**: half the price, still very good.
  - **Haiku 5.5**: very cheap, for quick questions.
  - **Fable 5.2**: the most capable, and twice the price of Opus.
- **Quick / Balanced / Deep** sets how long Claude thinks. Quick costs the least.
- The **+** button adds photos, PDFs or text files. You can also drag them in.
- Each answer shows what it cost.

## 5. Bring your chats over from Claude (optional)

1. On claude.ai, open **Settings → Privacy** and click **Export data**.
2. Claude emails you a link. Download the .zip file.
3. In Kite, open **Settings → Import & updates**, click **Import from Claude…**
   and choose the .zip.

Your chats, projects (with their instructions and files) and Claude's memory
come in, and you can carry on any chat. Pictures aren't in the export, only text.

## 6. Memory and your details

- **Settings → General → What should Claude know about you?** Write a few
  lines about yourself and how you like answers. Every new chat uses it.
- **Settings → Memory** shows what Claude remembers about you and your work.
  Claude adds to it by itself as you chat (you can turn that off), and you
  can edit it. Each project also has its own memory.

## 7. Projects, folders and agent mode (optional)

- Click **+** next to **Projects** to make a project. Give it a name, choose a
  folder (for example your Roblox game's folder), and write a few lines about it.
- Click **+** next to the project to start a thread, and make sure **✦ Agent**
  is on. Now Claude can look at and change files in that folder, and search the web.
- In any chat with **✦ Agent** on, the folder button next to it picks the
  folder Claude works in. **Settings → General** sets a folder for all new chats.
- In project settings, **Add files…** gives every chat in the project your
  notes or documents to read.
- Claude asks before changing files or running anything. Click **Allow** or **Deny**.
- In **Settings → Add-ons**, click **Import from the Claude app** to use the
  same add-ons (like Blender or Roblox Studio) you set up in the Claude app.
- In **Settings → Skills**, paste a GitHub link of a skill and click **Add**.

Agent tasks cost more than chats, often $0.50 to a few dollars each.

**Tips for saving credit:** start a new chat (Ctrl+N) when you change topic,
because long chats cost more per message. Use Haiku or Sonnet for simple things.

## If something goes wrong

- **"The API key was not accepted"**: the key was copied incompletely or was
  deleted. Make a new one in the Console and paste it again.
- **"out of credit"**: add credit in the Console under Billing.
- **"Could not reach Claude"**: check your internet connection.

**Moving to another computer:** **Settings → Import & updates → Back up my
chats…** saves everything except your keys in one file. On the new computer,
install Kite and import that file the same way.

To uninstall Kite, go to Windows **Settings → Apps**, find Kite, and click
Uninstall. Your chats stay saved in `%APPDATA%\Kite` in case you reinstall.
To remove them too, delete that folder.
