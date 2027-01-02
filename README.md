<img src="docs/media/icon.png" alt="" width="96" height="96">

# Drive Attachments

### Store your Obsidian attachments in Google Drive — keep your vault small and fast to sync.

Drop a file into a note and it uploads to **your own Google Drive**, leaving a clean, clickable link in its place — images, videos, and PDFs still preview right there in the note. Your vault stays light and quick to sync, and every file is one click away. Works on Mac, Windows and Linux, and shows your files on **iPhone and Android** too.

![A photo and a video are dropped into a note, upload to Google Drive, and show in the note](docs/media/hero.gif)

**[Try it on the website](https://kimdongryeong.kr/drive-attachments/)**, no install needed.

<p align="center"><b><a href="obsidian://show-plugin?id=drive-attachments">Install in Obsidian →</a></b> &nbsp;·&nbsp; or search <b>“Drive Attachments”</b> in Community plugins</p>

[![Release](https://img.shields.io/github/v/release/kim-dongryeong/obsidian-drive-attachments?label=version)](https://github.com/kim-dongryeong/obsidian-drive-attachments/releases)
[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue)](LICENSE)
![Mac, Windows and Linux](https://img.shields.io/badge/Mac%2C_Windows%2C_Linux-all_features-lightgrey)
![iPhone and Android: view files](https://img.shields.io/badge/iPhone_and_Android-view_files-lightgrey)

---

## Your vault is for notes — not for storing big files

Images, PDFs, videos, and design files quietly pile up until your vault is huge and slow to sync, and your backups balloon. Yet most of them you rarely open.

**Drive Attachments keeps those files in your Google Drive and keeps just a link in your note.** Your vault gets light and fast again — and nothing is lost. Every file is still there, one click away — and because each link points to the file’s permanent Drive ID (not its name or folder), it keeps working even after you rename or move the file in Drive.

---

## See it in action

Three ways to bring a Drive file into a note — **search** it, **drag** it in, or **paste** it.

| 🔍 Search &amp; insert | 🎬 Drag &amp; drop | 📋 Paste |
| :---: | :---: | :---: |
| ![Search Google Drive and insert a link](docs/media/search-insert.gif) | ![Drag and drop a file to upload it to Drive](docs/media/trio-drop.gif) | ![Paste a screenshot straight to Drive](docs/media/trio-paste.gif) |
| Find any file and drop in a link | Drop a file (even a video) — it uploads and previews | Paste a screenshot and send it to Drive |

---

## Do it all without leaving your note

![Searching, previewing a PDF, resizing, renaming, moving, copying and deleting a file](docs/media/do-it-all.gif)

- **Search** your Drive and put a result in the note.
- **Preview** photos, videos and sound, and scroll through PDFs, right in the note.
- **Resize** a preview by dragging its corner. The note remembers the size.
- **Rename** or **move** a file. The note still shows it.
- **Copy** a file to another folder.
- **Delete** a file. It goes to the trash in your Drive, so you can restore it.

This is the demo from the website. **[Try it yourself](https://kimdongryeong.kr/drive-attachments/#files)**.

---

## Your whole Drive, right in the sidebar

Not just uploads — a **full Google Drive file manager built into Obsidian.** Browse My Drive and shared drives, open folders, and see your files without ever leaving your notes.

![Browse Google Drive from the Obsidian sidebar](docs/media/panel-browse.gif)

**Search it like drive.google.com — inside Obsidian.** Narrow by folder, file type, owner, or date, and jump straight to where a file lives.

![Search and filter your Drive from the sidebar](docs/media/panel-search.gif)

**Organize and clean up, right there.** Rename, move, copy, color-code, star, download — and delete files or folders you no longer need.

![Rename, move, and delete files from the sidebar](docs/media/panel-organize.gif)

---

## More that makes it feel effortless

**🖼️ Your Drive files, right inside your notes.** Images, videos, and PDFs appear in the note itself — not just a link — while staying private in your Drive.

![Search Drive and drop in a live PDF preview](docs/media/search-modal.gif)

**♻️ Same file, new name? It can tell.** Every file has a fingerprint made from its contents, called a hash. When you drop a file that is already in your Drive, even under another name, the plugin offers to use that one instead of uploading it again.

**🗑️ Delete right from the note.** Done with a file? Remove it — from your note and your Drive — without leaving Obsidian.

![Delete a pasted image straight from the note](docs/media/delete-pasted-image.gif)

**🗒️ Turn a file into a real note.** Optionally give each file its own note — add your own tags, links, and notes so reference material becomes part of your vault, not a forgotten download.

![A file’s own note, with its Drive details filled in](docs/media/asset-note.png)

**🧹 Already have a heavy vault?** Run **Move files from the whole vault to Drive**. It lists the large files your notes use, biggest first, and you choose which ones go. Each file is uploaded and checked, your notes are updated, and only then does the copy in your vault go to the trash. Files used somewhere the plugin can't update, such as a canvas, stay where they are. Changed your mind? **Bring the last moved files back to the vault** undoes it. For a single note, there is **Move this note's files to Drive**.

**📱 On iPhone and Android too.** Pictures, videos, sound and PDFs from your Drive show in your notes on your phone. Install the plugin there as well. Then, in the plugin settings on your computer, click **Connect my phone** and point your phone's camera at the code. Adding files is still done on the computer.

---

## Your files stay yours

This plugin connects your Obsidian **straight to your own Google Drive** — there’s nothing in between.

- **Only you can see your files.** Uploads stay private in your Drive, exactly like any other file there. Nothing is ever made public or shared.
- **No one else is involved.** No account to create, no company server in the middle, no ads, and nothing about you is tracked.
- **Your sign-in stays on your own devices.** It is on your computer, and on your phone only if you connect it.

---

## Get started

1. **Install** — in Obsidian: **Settings → Community plugins → Browse**, search **Drive Attachments**, then Install and Enable.
2. **Connect your Google account** — a one-time setup so everything runs through *your* Google. Plan about **10–15 minutes**: you’ll create a free personal Google app by following the step-by-step guide below (it names the exact buttons to click). Once it’s done, you never touch it again.

> **Set it up on a computer.** Your phone can then show the files, once you connect it from the plugin settings on your computer.

<sub>Want beta builds early? You can also install via <a href="https://github.com/TfTHacker/obsidian42-brat">BRAT</a>.</sub>

---

<details>
<summary><b>⚙️ One-time setup — connect your Google Drive</b> (click to expand)</summary>
<a id="setup"></a>

<br>

**📸 Prefer screenshots? See the [illustrated setup guide](docs/setup-guide.md).**

You’ll create a free personal Google app — think of it as a private key that connects Obsidian straight to your Drive, so your files never pass through anyone else’s server. It’s a one-time setup, 6 short steps:

**1. Create a Google Cloud project**

In the [Google Cloud Console](https://console.cloud.google.com/).

**2. Enable the Google Drive API**

Search for it in your project and turn it on.

**3. Set up the OAuth consent screen**

Under **Google Auth Platform → Audience**. Pick **External** if you use an @gmail.com account, or **Internal** if you have a Google Workspace organization.

**4. Publish the app** *(External only)*

Still under **Audience**, click **Publish app** (one click, so Google doesn’t sign you out every 7 days). *(Internal? Skip this.)*

**5. Create an OAuth client & download JSON**

Make an **OAuth client ID** of type **Desktop app**, then click **Download JSON**. That one file is your key.

**6. Import the JSON in the plugin**

In the plugin’s settings, click **Select .json file** (or **Paste JSON**). The Google sign-in opens by itself — approve it, and you’re connected.

</details>

<details>
<summary><b>Use Google’s own file-picker popup (optional)</b></summary>

<br>

Everything works without it — search and the sidebar already cover browsing. If you also want Google’s Picker window, turn on the **Google Picker API** in your project, create an **API key** (**Credentials → Create credentials → API key**), and paste it into the plugin’s Picker setting.

</details>

<details>
<summary><b>Your data is safe</b></summary>

<br>

Your sign-in is saved inside your vault at `<vault>/.obsidian/plugins/drive-attachments/data.json`, and is only ever sent to Google. It’s yours alone; the only thing to remember is not to share that one file (or sync it anywhere public).

If you connect a phone, the code on your computer's screen hands the same sign-in to the phone, which keeps it outside your vault. Treat that code like a password. If you lose the phone, remove the plugin's access in your [Google account](https://myaccount.google.com/connections) and sign in again on your computer.

**If you sync your vault with git** (e.g. the Obsidian Git plugin), add these three lines to your vault's `.gitignore` so your sign-in and your Drive file index never land in the repository:

```gitignore
.obsidian/plugins/drive-attachments/data.json
.obsidian/plugins/drive-attachments/drive-index.json
.obsidian/plugins/drive-attachments/file-moves.json
```

`data.json` holds your OAuth client credentials (and, on systems without a keychain, your sign-in token), and `drive-index.json` is a local search index that lists your Drive's file names and folders. `file-moves.json` remembers which files you moved, so they can be brought back. They all belong on your machine, not in a git history. Other sync tools (Obsidian Sync, iCloud) are fine for your own private devices; just don't publish these files.

</details>

<details>
<summary><b>Common questions &amp; fixes</b></summary>

<br>

**“Google hasn’t verified this app.”** That’s expected — you made this app for yourself, so Google treats you as its developer. Click **Advanced → Go to &lt;your app&gt;** to continue.

**Search finds nothing / connection issues.** Make sure the **Google Drive API** is turned on for your project, then reconnect from the plugin settings.

**Choosing where uploads go.** In settings → Default upload folder, click **Choose folder** to browse your Drive, or paste the folder's link straight from drive.google.com. If you haven't chosen one, your first upload asks.

**Sorting uploads into folders.** In settings → Organize uploads, choose how files uploaded from a note are sorted inside your default upload folder. Note folders are counted from the top of your vault, not from your computer’s disk. For `ad.png` dropped into `Video Ads/E-Com/Summer.md`:

| Choice | Pattern | The file goes to |
|---|---|---|
| Same folders as the note | `{{folderpath}}` | `Video Ads/E-Com/` |
| The note's top folder | `{{rootfolder}}` | `Video Ads/` |
| By file type | `{{filetype}}` | `PNG/` |
| By the note's status property | `{{property:status}}` | `Studying/` when the note says `status: Studying` |
| Custom | any mix, e.g. `{{folderpath}}/{{filetype}}` | `Video Ads/E-Com/PNG/` |

Missing folders are created for you. `{{notename}}` and `{{property:any-name}}` work too. Files you add from the Drive panel still go to the folder open in the panel.

**Files follow their note.** Change `status` from `Studying` to `Annotated`, or move the note to another folder, and the files uploaded from that note move to the matching Drive folder a few seconds later. Links in your notes keep working. Only files uploaded with the current pattern move, from the computer that uploaded them, and a file you have moved yourself in Drive is left alone. Sorting by file type alone never moves anything. To keep files where they were first uploaded, turn off **Organize uploads → Advanced → Move files when the note changes**.

**A video or PDF doesn't open on my phone.** The phone loads files up to 50 MB inside the note. For larger ones, tap the file's name to open it in Google Drive.

**Giving the plugin less access.** Turn on **Only files used with this plugin** in settings and sign in again. Search and the Drive panel then show only files the plugin uploaded or that you picked with Google Picker; the plugin can’t see anything else in your Drive.

**Deleting files the plugin didn’t upload.** By default the plugin can only delete files it created. To let it delete anything in your Drive, grant full Drive access in the plugin settings (and on the Google consent screen) — enable this only if you’re comfortable with that.

Found a bug or have an idea? [Open an issue on GitHub](https://github.com/kim-dongryeong/obsidian-drive-attachments/issues).

</details>

## Credits

Inspired by and building on the ideas of [Google Drive Folder Link](https://github.com/andrewmarconi/GoogleDriveFolderLink) by Andrew Marconi.

## License

[AGPL-3.0](LICENSE) © Kim Dongryeong — free to use, change, and share; anything built from it stays open source, even when it’s offered as an online service.
