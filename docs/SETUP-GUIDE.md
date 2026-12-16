# Setting up Kite (one page)

Kite is a chat app for Claude that runs on your own Windows computer. It
uses an API key, so you pay only for what you use out of the key's credit.
Your chats stay on your computer.

## 1. Install it

1. Get the file **Kite-Setup-0.2.0.exe** (Mihai can send it to you).
2. Double-click it.
3. Windows may show a blue box that says **"Windows protected your PC"**.
   This appears because Kite is a small private app that Microsoft doesn't
   know. Click **More info**, then **Run anyway**.
4. Kite installs by itself in a few seconds and opens. You'll also find a
   **Kite** icon on your desktop and in the Start menu.

## 2. Add your API key

1. Open the **Claude Console** at **platform.claude.com** and sign in with the
   account that has the credit.
2. Go to **API Keys** and click **Create Key**. Give it a name, such as
   "Kite – your name", so each person has their own key and you can see who
   used what.
3. Copy the key. It starts with `sk-ant-` and is shown only once.
4. In Kite, the Settings window opens by itself the first time. Paste the
   key and click **Save key**. Kite checks it and says "Saved" when it works.

Keep the key private: anyone who has it can spend the credit.

## 3. Set the spend counter

In the same Settings window, under **Spending**, type how many dollars of
credit the account has (for example 100). The bar in the bottom left of
Kite shows roughly how much you have used. It only counts your own copy,
so now and then check **Billing** in the Claude Console and type the real
amount into **Spent so far**.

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

## 5. Projects and agent mode (optional)

- Click **+** next to **Projects** to make a project. Give it a name, choose a
  folder (for example your Roblox game's folder), and write a few lines about it.
- Click **+** next to the project to start a thread, and make sure **✦ Agent**
  is on. Now Claude can look at and change files in that folder, and search the web.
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

To uninstall Kite, go to Windows **Settings → Apps**, find Kite, and click
Uninstall. Your chats stay saved in `%APPDATA%\Kite` in case you reinstall.
To remove them too, delete that folder.
