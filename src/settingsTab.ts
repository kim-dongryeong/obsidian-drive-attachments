import {
  getTemplateProperties,
  getUploadTemplateProblem,
  resolveUploadFolderSegments,
  templateFollowsNote,
  UPLOAD_TEMPLATE_CUSTOM_START,
  UPLOAD_TEMPLATE_PRESETS,
} from "./uploadFolderTemplate";
import { App, debounce, DropdownComponent, FileSystemAdapter, Notice, PluginSettingTab, Setting, TextComponent } from "obsidian";
import { ConnectPhoneModal } from "./phoneModals";
import { PasteJsonCredentialsModal } from "./connectModal";
import { PanelFolderPickerModal } from "./drivePanelModals";
import { MY_DRIVE_ROOT, type DrivePanelLocation } from "./drivePanelLocation";
import {
  ASSET_NOTE_EXTRA_FRONTMATTER_EXAMPLE,
  DEFAULT_ASSET_NOTE_FOLDER_PATH,
  DEFAULT_ASSET_NOTE_NAME_TEMPLATE,
  DEFAULT_ASSET_NOTE_SUBFOLDER_NAME,
  ICON_THEME_OPTIONS,
  isAssetNoteLocation,
  isEmbedActionToolbarStyle,
  isIconTheme,
  isLinkFormat,
  isPanelDragOutMode,
  isPanelDropUploadMode,
  isPastedImageDestination,
  isPanelTheme,
  PANEL_THEME_OPTIONS,
} from "./settings";
import GoogleDriveAttachmentBridgePlugin from "./main";

// Hard cap on an automatic re-consent so a stalled token exchange can't lock the settings tab forever.
// connect()'s own 120s timeout only covers the browser/loopback step, not the later token/email calls.
const RECONNECT_TIMEOUT_MS = 150_000;

export class GoogleDriveAttachmentBridgeSettingTab extends PluginSettingTab {
  private readonly uploadFolderPathCache = new Map<string, string>();
  // Everything the basic list doesn't need is hidden behind the "Advanced options" expander.
  private showAdvanced = false;
  // While an automatic re-consent is running, holds a short action label; the whole tab renders a
  // single "working" status instead of the editable settings — including on a closed+reopened tab,
  // since a live connect() is still in flight and a second concurrent one must not be allowed to start.
  private connectBusy: string | null = null;
  // Picker API key collapsed state (Change D): once a key is saved, the row shows a "✅ Saved" summary
  // instead of the raw key. Set true via the [Change] button to reveal the password field again;
  // simplest-correct choice — it is NOT reset back to false on every display() (that would collapse the
  // field while the user is still typing into it), only when [Change]'s own flow is done. A fresh
  // Settings open after that still shows the ✅ state because this is instance state reset only by a
  // fresh SettingTab instance (i.e. the next time Settings is opened after being fully closed).
  private revealPickerKey = false;

  constructor(app: App, private readonly plugin: GoogleDriveAttachmentBridgePlugin) {
    super(app, plugin);
  }

  // Run the OAuth consent (initial connect, reconnect, account switch, or a scope change) for the user
  // with a paused "working" UI — no manual Disconnect → Connect dance. connect() reuses the stored
  // Client ID/secret, forces prompt=consent, and overwrites the tokens on success; on failure/timeout
  // it throws with the previous connection left intact. `busyLabel` is what the status row shows.
  private async connectWithStatus(busyLabel: string): Promise<void> {
    // Guard against a second concurrent consent — a rapid double-toggle, or reopening Settings while
    // the first connect() is still in flight.
    if (this.connectBusy) {
      return;
    }
    this.connectBusy = busyLabel;
    let timer: number | undefined;
    try {
      this.display();
      const connectPromise = this.plugin.auth.connect();
      // A late rejection (after our hard timeout already fired) must not surface as unhandled.
      void connectPromise.catch(() => undefined);
      const email = await Promise.race([
        connectPromise,
        new Promise<never>((_, reject) => {
          timer = window.setTimeout(() => reject(new Error("Timed out — please try again.")), RECONNECT_TIMEOUT_MS);
        }),
      ]);
      this.plugin.refreshDrivePanelAvailability();
      new Notice(`✅ Connected as ${email}.`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message === "Connect cancelled.") {
        new Notice("Connect cancelled — nothing changed.");
      } else {
        new Notice(`❌ ${busyLabel} didn't finish: ${message}. Nothing changed — try again.`, 8000);
        if (!this.plugin.auth.isConnected) {
          // Bad/invalid credentials on a first-ever connect: clear them so the tab falls back to the
          // Select-.json/Paste-JSON import state instead of re-showing a broken "Connect" button.
          this.plugin.settings.clientId = "";
          this.plugin.settings.clientSecret = "";
          this.plugin.settings.accountEmail = null;
          await this.plugin.saveSettings();
        }
      }
    } finally {
      if (timer !== undefined) {
        window.clearTimeout(timer);
      }
      this.connectBusy = null;
      this.display();
    }
  }

  // Open the paste-JSON modal; on a valid paste, store the credentials, sign out of any existing
  // connection (parse/store first — a bad paste must leave the current connection untouched), and
  // connect automatically.
  private openPasteJsonModal(): void {
    new PasteJsonCredentialsModal(this.app, async (raw) => {
      if (await this.plugin.applyCredentialsJson(raw)) {
        if (this.plugin.auth.isConnected) {
          await this.plugin.auth.disconnect();
        }
        await this.connectWithStatus("Connecting to Google Drive");
      }
    }).open();
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    // Paused state during an automatic re-consent: show only a status row (with Cancel) so no other
    // setting can be touched until the browser consent finishes, is cancelled, or times out.
    if (this.connectBusy) {
      new Setting(containerEl).setName("Google Drive connection").setHeading();
      const busy = new Setting(containerEl)
        .setName(`🔄 ${this.connectBusy}…`)
        .setDesc(
          "Approve the Google sign-in that opened in your browser. Opened in the wrong Chrome profile, " +
            "or changed your mind? Click Cancel and try again — no need to wait. (It also times out on " +
            "its own after 2 minutes.)",
        )
        .addButton((button) => {
          button
            .setButtonText("Cancel")
            .onClick(() => {
              this.plugin.auth.cancelConnect();
            });
        });
      busy.settingEl.addClass("gdab-setting-busy");
      return;
    }

    // Grey a whole setting out (visible opacity from the class, not setDisabled alone).
    const greyOut = (setting: Setting, disabled: boolean): void => {
      if (disabled) {
        setting.setDisabled(true);
        setting.settingEl.addClass("gdab-setting-disabled");
      }
    };

    // ===================================================================================
    // BASIC — always visible
    // ===================================================================================

    new Setting(containerEl).setName("Google Drive connection").setHeading();

    const hasCredentials = Boolean(this.plugin.settings.clientId && this.plugin.settings.clientSecret);

    if (this.plugin.auth.isConnected) {
      // Surface the safeStorage fallback: when the OS keychain was unavailable at connect time, the
      // refresh token sits unencrypted in data.json — say so where the user manages the connection.
      const plainTokenWarning =
        this.plugin.settings.refreshTokenStorage === "plain" && this.plugin.settings.refreshToken
          ? " ⚠️ Your system keychain is unavailable, so the sign-in token is stored unencrypted in this plugin's data.json — keep that file out of shared backups and git syncs."
          : "";
      new Setting(containerEl)
        .setName("Status")
        .setDesc(`✅ Connected as ${this.plugin.settings.accountEmail ?? "unknown"}.${plainTokenWarning}`)
        .addButton((button) => {
          button
            .setButtonText("Switch account")
            .onClick(async () => {
              await this.connectWithStatus("Switching Google account");
            });
        });
    } else if (hasCredentials) {
      // Credentials already stored (imported earlier, or kept after Disconnect). Reconnect with one
      // click — no re-selecting the JSON. Covers the wrong-profile/cancelled retry and account switch.
      new Setting(containerEl)
        .setName("Connect")
        .setDesc(
          "Your Google credentials are ready. Click Connect to sign in — the Google consent page opens " +
            "in your browser. Signing in with a different Google account switches the connected account.",
        )
        .addButton((button) => {
          button
            .setButtonText("Connect")
            .setCta()
            .onClick(async () => {
              await this.connectWithStatus("Connecting to Google Drive");
            });
        });
    } else {
      // First run, no credentials yet: import the JSON (file or paste), then connect automatically.
      new Setting(containerEl)
        .setName("Connect Google Drive")
        .setDesc(
          "One-step setup: select the OAuth client JSON you downloaded from Google Cloud (its “Download " +
            "JSON” button), or paste its contents. It's kept on your computer — nothing is uploaded — " +
            "and then the Google sign-in opens automatically.",
        )
        .addButton((button) => {
          button
            .setButtonText("Select .json file")
            .setCta()
            .onClick(async () => {
              if (await this.plugin.importCredentialsJson()) {
                await this.connectWithStatus("Connecting to Google Drive");
              }
            });
        })
        .addButton((button) => {
          button.setButtonText("Paste JSON").onClick(() => this.openPasteJsonModal());
        });
    }

    if (this.plugin.auth.isConnected) {
      new Setting(containerEl)
        .setName("Connect my phone")
        .setDesc("See the pictures, videos and PDFs of your notes in Obsidian on your phone or tablet too.")
        .addButton((button) => button.setButtonText("Connect my phone").onClick(() => {
          const connection = this.plugin.auth.exportConnection();
          if (connection) {
            new ConnectPhoneModal(this.app, connection).open();
          }
        }));
    }

    const fullDriveStatus = !this.plugin.settings.enableFullDriveAccess
      ? ""
      : this.plugin.auth.hasFullDriveScope
        ? "✅ Full Drive access is currently granted."
        : this.plugin.auth.isConnected
          ? "⚠ Enabled but not yet granted — toggle it off and on to retry the reconnect."
          : "⚠ Enabled — it applies next time you connect.";
    const fullDriveAccessSetting = new Setting(containerEl)
      .setName("Full Drive access (delete files it didn’t upload)")
      .setDesc(
        "Off by default — the plugin can only delete files it uploaded itself. Turn this on to also " +
          "delete files it didn’t upload; this gives the plugin read/write/delete over your entire " +
          "Drive. Changing this asks you to sign in to Google again so the new permission takes effect immediately.",
      )
      .addToggle((toggle) => {
        toggle
          .setValue(this.plugin.settings.enableFullDriveAccess)
          .onChange(async (value) => {
            this.plugin.settings.enableFullDriveAccess = value;
            if (value) {
              this.plugin.settings.limitToPluginFiles = false;
            }
            await this.plugin.saveSettings();
            if (this.plugin.auth.isConnected) {
              await this.connectWithStatus(value ? "Applying full Drive access" : "Reducing to standard access");
              // Sync the toggle to what Google actually granted — a cancelled/failed consent leaves the old
              // scope in place, so reflect reality (revert ON if not granted, revert OFF if still full).
              if (this.plugin.settings.enableFullDriveAccess !== this.plugin.auth.hasFullDriveScope) {
                this.plugin.settings.enableFullDriveAccess = this.plugin.auth.hasFullDriveScope;
                await this.plugin.saveSettings();
                this.display();
              }
            } else {
              this.display();
            }
          });
      });
    if (fullDriveStatus) {
      fullDriveAccessSetting.descEl.createDiv({ cls: "gdab-setting-status", text: fullDriveStatus });
    }

    new Setting(containerEl)
      .setName("Only files used with this plugin")
      .setDesc(
        "Off by default. Turn this on to give the plugin the least access: search and the Drive panel then show " +
          "only files it uploaded or that you picked with Google Picker, and it cannot see the rest of your Drive. " +
          "Changing this asks you to sign in to Google again.",
      )
      .addToggle((toggle) => {
        toggle.setValue(this.plugin.settings.limitToPluginFiles).onChange(async (value) => {
          const settings = this.plugin.settings;
          const previous = { limited: settings.limitToPluginFiles, full: settings.enableFullDriveAccess };
          settings.limitToPluginFiles = value;
          if (value) {
            settings.enableFullDriveAccess = false;
          }
          await this.plugin.saveSettings();
          if (this.plugin.auth.isConnected) {
            await this.connectWithStatus(value ? "Limiting Drive access" : "Granting read access for search");
            // A cancelled sign-in leaves the old permission in place, so show what is really granted.
            if (this.plugin.auth.isLimitedToPluginFiles !== value) {
              settings.limitToPluginFiles = previous.limited;
              settings.enableFullDriveAccess = previous.full;
              await this.plugin.saveSettings();
            }
          }
          this.display();
        });
      });

    // Read access was left unchecked on Google's consent screen, or this connection predates it.
    if (
      this.plugin.auth.isConnected &&
      !this.plugin.auth.hasDriveReadonlyScope &&
      !this.plugin.settings.limitToPluginFiles
    ) {
      new Setting(containerEl)
        .setName("Search your whole Drive")
        .setDesc(
          "Google hasn't granted this plugin read access, so search and the Drive panel show only files used with " +
            "the plugin. To cover your whole Drive, click “Grant access” and approve it. Nothing changes if you cancel.",
        )
        .addButton((button) => {
          button
            .setButtonText("Grant access")
            .setCta()
            .onClick(async () => {
              await this.connectWithStatus("Granting read access for search");
            });
        });
    }

    containerEl.createEl("div", {
      cls: "gdab-build-line",
      text: `Version ${this.plugin.manifest.version} · build ${__BUILD_ID__}`,
    });

    new Setting(containerEl).setName("Google Picker (optional)").setHeading();

    if (this.plugin.settings.pickerApiKey && !this.revealPickerKey) {
      new Setting(containerEl)
        .setName("Picker API key")
        .setDesc("✅ Saved — Google Picker is enabled.")
        .addButton((button) => {
          button
            .setButtonText("Change")
            .onClick(() => {
              this.revealPickerKey = true;
              this.redisplayPreservingScroll();
            });
        })
        .addButton((button) => {
          button
            .setButtonText("Remove")
            .onClick(async () => {
              this.plugin.settings.pickerApiKey = "";
              await this.plugin.saveSettings();
              this.redisplayPreservingScroll();
            });
        });
    } else {
      new Setting(containerEl)
        .setName("Picker API key")
        .setDesc(
          "Optional — only for Google's own file-picker popup. You can already browse and insert Drive " +
            "files from the search command and the Drive panel without it, so leave this blank to skip " +
            "the Picker. To enable it, paste a Google Cloud API key with the Picker API turned on.",
        )
        .addText((text) => {
          text.inputEl.type = "password";
          text
            .setPlaceholder("API key (optional)")
            .setValue(this.plugin.settings.pickerApiKey)
            .onChange(async (value) => {
              this.plugin.settings.pickerApiKey = value.trim();
              await this.plugin.saveSettings();
              // Collapse back to the ✅ summary once a key is entered — see revealPickerKey's comment
              // above for why this doesn't force an immediate re-render mid-keystroke.
              if (this.plugin.settings.pickerApiKey) {
                this.revealPickerKey = false;
              }
            });
        });
    }

    new Setting(containerEl).setName("Icons & appearance").setHeading();

    new Setting(containerEl)
      .setName("Custom icon pack folder")
      .setDesc(
        `Vault-relative folder with icon files (svg/png/webp/gif/ico) and optional map.json. Name a file after an extension (mp3.svg) to target that extension, or after a category (audio.svg) as the fallback. Left empty it uses ${this.app.vault.configDir}/icon pack — ` +
          "drop icons there and each overrides the selected theme for that file type; types you don't provide fall back to the theme.",
      )
      .addText((text) => {
        // The folder value applies in-memory per keystroke (cheap), but persisting + reloading the
        // pack + force-refreshing previews is debounced: a force-refresh re-runs the (uncached)
        // metadata fetch per preview block, so doing it on every character would spam the Drive API.
        const applyPackChange = debounce(async () => {
          await this.plugin.saveSettings();
          await this.plugin.reloadCustomIconPack();
        }, 600, true);
        text
          .setPlaceholder(`${this.app.vault.configDir}/icon pack`)
          .setValue(this.plugin.settings.customIconPackFolder)
          .onChange((value) => {
            this.plugin.settings.customIconPackFolder = value.trim();
            applyPackChange();
          });
      });

    new Setting(containerEl)
      .setName("Custom icon size")
      .setDesc("Pixel size of custom-pack file-type icons in search, the Drive panel, and preview cards.")
      .addSlider((slider) =>
        slider
          .setLimits(12, 48, 1)
          .setValue(this.plugin.settings.customIconSize)
          .setDynamicTooltip()
          .onChange(async (value) => {
            this.plugin.settings.customIconSize = value;
            await this.plugin.saveSettings();
            this.plugin.applyCustomIconSize();
          }),
      );

    new Setting(containerEl)
      .setName("Custom icon pack file")
      .setDesc("Share the pack as one icons.json (written into the folder; binary formats travel as data URIs), or rebuild the folder's icon files from an icons.json.")
      .addButton((button) =>
        button.setButtonText("Export → JSON").onClick(() => this.plugin.exportIconPackToJson()),
      )
      .addButton((button) =>
        button.setButtonText("Import from JSON").onClick(() => this.plugin.importIconPackFromJson()),
      );

    new Setting(containerEl)
      .setName("File icon theme")
      .setDesc(
        "Choose bundled file-type artwork across Drive search, the panel, and preview cards. " +
          "A configured custom icon pack still overrides the selected theme.",
      )
      .addDropdown((dropdown) => {
        for (const option of ICON_THEME_OPTIONS) {
          dropdown.addOption(option.value, option.label);
        }
        dropdown
          .setValue(this.plugin.settings.iconTheme)
          .onChange(async (value) => {
            this.plugin.settings.iconTheme = isIconTheme(value) ? value : "default";
            await this.plugin.saveSettings();
            this.plugin.refreshFileIconViews();
          });
      });

    new Setting(containerEl)
      .setName("Theme")
      .setDesc("Choose the visual skin for the Drive panel. You can also switch themes from the palette button in the panel toolbar.")
      .addDropdown((dropdown) => {
        for (const option of PANEL_THEME_OPTIONS) {
          dropdown.addOption(option.value, option.label);
        }
        dropdown
          .setValue(this.plugin.settings.panelTheme)
          .onChange(async (value) => {
            this.plugin.settings.panelTheme = isPanelTheme(value) ? value : "default";
            await this.plugin.saveSettings();
            this.plugin.refreshDrivePanelThemes();
          });
      });

    new Setting(containerEl).setName("Drive uploads").setHeading();

    new Setting(containerEl)
      .setName("Files dropped on a note")
      .setDesc("Where a file goes when you drag it from your computer onto a note.")
      .addDropdown((dropdown) => {
        dropdown
          .addOption("ask", "Ask each time (default)")
          .addOption("drive", "Upload to Drive")
          .addOption("vault", "Save to vault")
          .setValue(this.plugin.settings.droppedFileDestination)
          .onChange(async (value) => {
            this.plugin.settings.droppedFileDestination = isPastedImageDestination(value) ? value : "ask";
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName("Pasted images")
      .setDesc("Where an image goes when you paste it into a note, for example a screenshot.")
      .addDropdown((dropdown) => {
        dropdown
          .addOption("ask", "Ask each time (default)")
          .addOption("drive", "Upload to Drive")
          .addOption("vault", "Save to vault")
          .setValue(this.plugin.settings.pastedImageDestination)
          .onChange(async (value) => {
            this.plugin.settings.pastedImageDestination = isPastedImageDestination(value) ? value : "ask";
            await this.plugin.saveSettings();
          });
      });

    const uploadFolderSetting = new Setting(containerEl)
      .setName("Default upload folder")
      .setDesc(
        this.plugin.settings.defaultUploadFolderId
          ? ""
          : "No folder chosen yet.",
      )
      .addButton((button) => {
        button
          .setButtonText("Choose folder")
          .onClick(async () => {
            if (!this.plugin.auth.isConnected) {
              new Notice("Connect Google Drive first to browse folders.");
              return;
            }

            // Offer shared drives alongside My Drive (best-effort — a fetch failure just means the
            // picker starts from My Drive only, same as the panel before its roots load).
            const roots: DrivePanelLocation[] = [{ ...MY_DRIVE_ROOT }];
            try {
              const sharedDrives = await this.plugin.metadata.listSharedDriveRoots();
              roots.push(...sharedDrives.map((root) => ({ id: root.id, name: root.name })));
            } catch {
              // ignore — My Drive root alone still works
            }
            new PanelFolderPickerModal(this.app, {
              title: "Default upload folder",
              detail: "Uploads from your notes will land in this folder.",
              actionLabel: "Use this folder",
              metadata: this.plugin.metadata,
              roots,
              initialPath: [{ ...MY_DRIVE_ROOT }],
              createFolder: (name, parent) => this.plugin.upload.createFolder(name, parent),
              allowLinkEntry: true,
              onChoose: (folder) => {
                void (async () => {
                  this.uploadFolderPathCache.delete(this.plugin.settings.defaultUploadFolderId);
                  this.plugin.settings.defaultUploadFolderId = folder.id;
                  this.plugin.settings.defaultUploadFolderName = folder.name;
                  await this.plugin.saveSettings();
                  new Notice(`Default upload folder: ${folder.name}`);
                  this.redisplayPreservingScroll();
                })();
              },
            }).open();
          });
      });
    const repaintExample = this.renderOrganizeUploads(containerEl);
    this.appendUploadFolderPath(uploadFolderSetting.descEl, repaintExample);

    // ===================================================================================
    // ADVANCED — behind the expander
    // ===================================================================================

    // Visual break so "Advanced options" reads as its own group, not a trailing part of the section above.
    containerEl.createEl("hr", { cls: "gdab-settings-sep" });

    new Setting(containerEl)
      .setName("Advanced options")
      .setDesc(
        this.showAdvanced
          ? ""
          : "Insert format, Drive-link note options, search tuning, extra panel toggles, embed hover actions, and vault slimming.",
      )
      .addButton((button) => {
        button
          .setButtonText(this.showAdvanced ? "Hide" : "Show")
          .onClick(() => {
            this.showAdvanced = !this.showAdvanced;
            this.redisplayPreservingScroll();
          });
      });

    if (!this.showAdvanced) {
      return;
    }

    new Setting(containerEl).setName("Credentials").setHeading();

    new Setting(containerEl)
      .setName("Use different credentials")
      .setDesc(
        "Switch to a different Google Cloud project — import that project's OAuth client JSON. " +
          "Replacing credentials signs you out first, then reconnects with the new ones automatically.",
      )
      .addButton((button) => {
        button
          .setButtonText("Re-import .json file")
          .onClick(async () => {
            if (await this.plugin.importCredentialsJson()) {
              if (this.plugin.auth.isConnected) {
                await this.plugin.auth.disconnect();
              }
              await this.connectWithStatus("Connecting to Google Drive");
            }
          });
      })
      .addButton((button) => {
        button.setButtonText("Paste JSON").onClick(() => this.openPasteJsonModal());
      });

    new Setting(containerEl).setName("Link insertion").setHeading();

    new Setting(containerEl)
      .setName("Inserted format")
      .setDesc(
        "What the insert flows (Picker/search/upload commands and file drops onto a note) put into the " +
          "note. “Embed preview” (the default) inserts an inline preview block and creates no extra note. " +
          "“Inline Markdown link” inserts just a [text](url) link. “Drive-link note wikilink” creates a " +
          "dedicated note for the file — holding its metadata, preview, and action buttons — and inserts " +
          "a [[wikilink]] to it. The Drive-link note settings below apply whenever such a note is created, " +
          "regardless of this choice.",
      )
      .addDropdown((dropdown) => {
        dropdown
          .addOption("embed", "Embed preview (default)")
          .addOption("inline", "Inline Markdown link")
          .addOption("asset-note", "Drive-link note wikilink")
          .setValue(this.plugin.settings.linkFormat)
          .onChange(async (value) => {
            this.plugin.settings.linkFormat = isLinkFormat(value) ? value : "embed";
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl).setName("Drive-link notes").setHeading();

    new Setting(containerEl)
      .setName("Default location for new Drive-link note")
      .setDesc("Where newly created Drive-link notes are placed.")
      .addDropdown((dropdown) => {
        dropdown
          .addOption("vault-root", "Vault folder")
          .addOption("current-folder", "Same folder as current file")
          .addOption("subfolder", "In subfolder under current folder")
          .addOption("specified-folder", "In the folder specified below")
          .setValue(this.plugin.settings.assetNoteLocation)
          .onChange(async (value) => {
            this.plugin.settings.assetNoteLocation = isAssetNoteLocation(value) ? value : "vault-root";
            await this.plugin.saveSettings();
            // Reveal/hide the matching sub-setting below.
            this.redisplayPreservingScroll();
          });
      });

    if (this.plugin.settings.assetNoteLocation === "subfolder") {
      new Setting(containerEl)
        .setName("Subfolder name")
        .setDesc(
          "New Drive-link notes go in this subfolder under the current file's folder, created if missing. " +
            `Empty means "${DEFAULT_ASSET_NOTE_SUBFOLDER_NAME}".`,
        )
        .addText((text) => {
          text
            .setPlaceholder(DEFAULT_ASSET_NOTE_SUBFOLDER_NAME)
            .setValue(this.plugin.settings.assetNoteSubfolderName)
            .onChange(async (value) => {
              this.plugin.settings.assetNoteSubfolderName = value.trim();
              await this.plugin.saveSettings();
            });
        });
    }

    if (this.plugin.settings.assetNoteLocation === "specified-folder") {
      new Setting(containerEl)
        .setName("Drive-link note folder path")
        .setDesc(
          "Vault folder path where new Drive-link notes are placed, created if missing. " +
            `Empty means "${DEFAULT_ASSET_NOTE_FOLDER_PATH}".`,
        )
        .addText((text) => {
          text
            .setPlaceholder(DEFAULT_ASSET_NOTE_FOLDER_PATH)
            .setValue(this.plugin.settings.assetNoteFolderPath)
            .onChange(async (value) => {
              this.plugin.settings.assetNoteFolderPath = value.trim();
              await this.plugin.saveSettings();
            });
        });
    }

    new Setting(containerEl)
      .setName("Drive-link note name")
      .setDesc(
        "Filename template for Drive-link notes — {{name}} becomes the Drive file's name. Applied " +
          `when a note is created and when a Drive rename updates it. A template without {{name}} falls back to "${DEFAULT_ASSET_NOTE_NAME_TEMPLATE}".`,
      )
      .addText((text) => {
        text
          .setPlaceholder(DEFAULT_ASSET_NOTE_NAME_TEMPLATE)
          .setValue(this.plugin.settings.assetNoteNameTemplate)
          .onChange(async (value) => {
            this.plugin.settings.assetNoteNameTemplate = value.trim();
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName("Extra frontmatter for new Drive-link notes")
      .setDesc(createExtraFrontmatterDescription(""))
      .addTextArea((text) => {
        text
          .setValue(this.plugin.settings.assetNoteExtraFrontmatter)
          .onChange(async (value) => {
            this.plugin.settings.assetNoteExtraFrontmatter = value;
            await this.plugin.saveSettings();
          });
        text.inputEl.rows = 4;
        text.inputEl.addClass("gdab-extra-frontmatter-textarea");
      });

    new Setting(containerEl).setName("Search").setHeading();

    new Setting(containerEl)
      .setName("Enable path search")
      .setDesc("Match instant-index search queries against resolved Drive folder paths as well as file names.")
      .addToggle((toggle) => {
        toggle
          .setValue(this.plugin.settings.enablePathSearch)
          .onChange(async (value) => {
            this.plugin.settings.enablePathSearch = value;
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName("Show type icons")
      .setDesc("Prefix Drive search result type labels with a small best-effort icon for the file type.")
      .addToggle((toggle) => {
        toggle
          .setValue(this.plugin.settings.enableTypeIcons)
          .onChange(async (value) => {
            this.plugin.settings.enableTypeIcons = value;
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName("Index page limit")
      .setDesc(
        "How many pages (×1000 items, newest first) to index. If a known file isn't found — especially " +
          "an older one — its page cap was reached; raise this to index more (slower to build). " +
          "0 = unlimited (index the whole Drive; slowest on huge Drives, but always finishes). A small " +
          "Drive finishes early regardless. After changing, run “Refresh Drive index”.",
      )
      .addText((text) => {
        // 0 = unlimited; a real number clamps to [10, 2000]; anything else → the 150 default. Store the
        // canonical value so the field matches what's actually used (the index also clamps, but the
        // setting shouldn't display 20000 while really meaning 2000). Normalize the field on blur so
        // typing isn't interrupted mid-keystroke.
        const normalize = (raw: string): number => {
          const parsed = Number.parseInt(raw, 10);
          if (parsed === 0) {
            return 0;
          }
          return Number.isFinite(parsed) ? Math.max(10, Math.min(2000, parsed)) : 150;
        };
        text
          .setPlaceholder("150 (0 = unlimited)")
          .setValue(String(this.plugin.settings.indexPageLimit))
          .onChange(async (value) => {
            this.plugin.settings.indexPageLimit = normalize(value);
            await this.plugin.saveSettings();
          });
        text.inputEl.addEventListener("blur", () => {
          text.setValue(String(this.plugin.settings.indexPageLimit));
        });
      });

    new Setting(containerEl).setName("Panel extras").setHeading();

    new Setting(containerEl)
      .setName("Local file drops")
      .setDesc(
        "What to do when you drop local files or folders onto the Drive sidebar panel. Confirm shows the target folder first; Direct uploads immediately; Off disables panel drops.",
      )
      .addDropdown((dropdown) => {
        dropdown
          .addOption("confirm", "Confirm before uploading")
          .addOption("direct", "Upload immediately (default)")
          .addOption("off", "Off")
          .setValue(this.plugin.settings.panelDropUpload)
          .onChange(async (value) => {
            this.plugin.settings.panelDropUpload = isPanelDropUploadMode(value) ? value : "confirm";
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName("Drag-out format")
      .setDesc(
        "What dragging a Drive panel row (or selection) out onto a note inserts at the drop point. " +
          "“Embed preview” (the default) inserts a preview embed block — folders render as a folder " +
          "card; “Inline link” inserts a Markdown link; “Drive-link note” creates the asset note and " +
          "inserts a wikilink to it. Hold a modifier AT THE DROP to override per-drag — ⌘/Ctrl → Drive-link note · " +
          "⌥/Alt → embed preview · ⇧ Shift → inline link. (In-panel drag onto a folder still moves/copies.)",
      )
      .addDropdown((dropdown) => {
        dropdown
          .addOption("embed", "Embed preview (default)")
          .addOption("link", "Inline link")
          .addOption("note", "Drive-link note")
          .addOption("off", "Off")
          .setValue(this.plugin.settings.panelDragOut)
          .onChange(async (value) => {
            this.plugin.settings.panelDragOut = isPanelDragOutMode(value) ? value : "embed";
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName("Details bar")
      .setDesc(
        "Show a read-only details bar at the bottom of the Drive panel describing the selected " +
          "item — its type, size, modified date, and location (an aggregate when several are selected).",
      )
      .addToggle((toggle) => {
        toggle
          .setValue(this.plugin.settings.panelDetailBar)
          .onChange(async (value) => {
            this.plugin.settings.panelDetailBar = value;
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName("Type icon colors")
      .setDesc(
        "Color-code Drive panel row icons by file type (folders, images, videos, audio, PDFs, Docs, " +
          "Sheets…), matching the search results and drive.google.com. Turn off for a uniform muted " +
          "icon color. A folder’s own Drive color, custom icons, and thumbnails always take precedence. " +
          "Takes effect the next time the panel re-renders.",
      )
      .addToggle((toggle) => {
        toggle
          .setValue(this.plugin.settings.panelTypeIconAccents)
          .onChange(async (value) => {
            this.plugin.settings.panelTypeIconAccents = value;
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl).setName("Drive-link note blocks").setHeading();

    new Setting(containerEl)
      .setName("Record how each Drive-link note was created")
      .setDesc(
        "Stamp a write-once “drive_origin” property on each new Drive-link note: “uploaded” when the " +
          "file was uploaded from Obsidian (drop · paste · upload command · migrate), “linked” when " +
          "it was brought in from an existing Drive file (picker · search). A metadata refresh never changes it.",
      )
      .addToggle((toggle) => {
        toggle
          .setValue(this.plugin.settings.recordDriveOrigin)
          .onChange(async (value) => {
            this.plugin.settings.recordDriveOrigin = value;
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName("Add a preview block to new Drive-link notes")
      .setDesc(
        "When a new Drive-link note is created (or re-linked) for an image, add a “## Preview” " +
          "section with a preview block that embeds the image inline. Images only — other " +
          "file types are unaffected, and existing notes change only when re-linked.",
      )
      .addToggle((toggle) => {
        toggle
          .setValue(this.plugin.settings.addPreviewBlockToNewNotes)
          .onChange(async (value) => {
            this.plugin.settings.addPreviewBlockToNewNotes = value;
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName("Add an actions block to new Drive-link notes")
      .setDesc(
        "Add an “## Actions” block with buttons (Open in Drive · Open folder · Delete file) to new " +
          "Drive-link notes, and onto existing ones when re-linked. All file types.",
      )
      .addToggle((toggle) => {
        toggle
          .setValue(this.plugin.settings.addActionsBlockToNewNotes)
          .onChange(async (value) => {
            this.plugin.settings.addActionsBlockToNewNotes = value;
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName("Show embed backlinks in the actions block")
      .setDesc(
        "In a Drive-link note's actions block, list every other note that embeds the same Drive file — " +
          "the “backlinks” Obsidian can't build for embeds. Costs a vault scan on render; turn off on " +
          "very large vaults.",
      )
      .addToggle((toggle) => {
        toggle
          .setValue(this.plugin.settings.showEmbedBacklinks)
          .onChange(async (value) => {
            this.plugin.settings.showEmbedBacklinks = value;
            await this.plugin.saveSettings();
            this.plugin.refreshDrivePreviews();
          });
      });

    new Setting(containerEl)
      .setName("Embedded image/video → Drive-link note")
      .setDesc(
        "Ways an embedded Drive image or video lets you reach its Drive-link note (where the metadata " +
          "lives), keeping the media itself clean. Each is independent — combine them or turn all off. " +
          "The note is created on first use if it doesn't exist yet. Changes apply to open notes immediately.",
      )
      .setHeading();

    new Setting(containerEl)
      .setName("Hover action icons (corner)")
      .setDesc(
        "On hover, show an action toolbar over any embed (image, video, PDF): open the Drive-link " +
          "note, convert to a [[wikilink]], open in Drive, open the Drive folder, and delete from Drive.",
      )
      .addToggle((toggle) => {
        toggle
          .setValue(this.plugin.settings.imageEmbedNoteHoverIcon)
          .onChange(async (value) => {
            this.plugin.settings.imageEmbedNoteHoverIcon = value;
            await this.plugin.saveSettings();
            this.plugin.refreshDrivePreviews();
            // Re-render so the dependent "Toolbar layout" enables/disables — preserving scroll position.
            this.redisplayPreservingScroll();
          });
      });

    const toolbarLayoutSetting = new Setting(containerEl)
      .setName("Toolbar layout")
      .setDesc(
        "How the hover toolbar lays out the five actions. “All icons”: every action as its own icon. " +
          "“Delete + more menu”: a delete icon plus a “⋮” menu holding the other four. (A/B as you like.)",
      )
      .addDropdown((dropdown) => {
        dropdown
          .addOption("icons", "All icons")
          .addOption("menu", "Delete + more menu (⋮)")
          .setValue(this.plugin.settings.embedActionToolbarStyle)
          .setDisabled(!this.plugin.settings.imageEmbedNoteHoverIcon)
          .onChange(async (value) => {
            this.plugin.settings.embedActionToolbarStyle = isEmbedActionToolbarStyle(value) ? value : "icons";
            await this.plugin.saveSettings();
            this.plugin.refreshDrivePreviews();
          });
      });
    // Only meaningful when the hover toolbar is on — grey it out otherwise.
    greyOut(toolbarLayoutSetting, !this.plugin.settings.imageEmbedNoteHoverIcon);

    new Setting(containerEl)
      .setName("⌘/Ctrl + click the image")
      .setDesc("Hold ⌘ (Mac) / Ctrl (Windows) and click the image to open its Drive-link note.")
      .addToggle((toggle) => {
        toggle
          .setValue(this.plugin.settings.imageEmbedNoteModifierClick)
          .onChange(async (value) => {
            this.plugin.settings.imageEmbedNoteModifierClick = value;
            await this.plugin.saveSettings();
            this.plugin.refreshDrivePreviews();
          });
      });

    new Setting(containerEl)
      .setName("Hover caption (file name)")
      .setDesc("Show the file name as a small link below the image on hover; click it to open the Drive-link note.")
      .addToggle((toggle) => {
        toggle
          .setValue(this.plugin.settings.imageEmbedNoteHoverCaption)
          .onChange(async (value) => {
            this.plugin.settings.imageEmbedNoteHoverCaption = value;
            await this.plugin.saveSettings();
            this.plugin.refreshDrivePreviews();
          });
      });

    new Setting(containerEl).setName("Move files that are already in your vault").setHeading();

    new Setting(containerEl)
      .setName("Move files from the whole vault")
      .setDesc(
        "Shows how much space each file takes and lets you choose what to move. Your notes keep showing the files. " +
          "The command “Bring the last moved files back to the vault” undoes it.",
      )
      .addButton((button) => button.setButtonText("Choose files").onClick(() => this.plugin.openVaultMove()));

    new Setting(containerEl)
      .setName("Remove the copy in the vault afterwards")
      .setDesc(
        "For a single note, the command “Move this note's files to Drive” uploads the files of the open note and shows you the list " +
          "first. Turn this on to have the copies in your vault moved to the trash after Drive confirms each upload. " +
          "You can also choose it each time in the list.",
      )
      .addToggle((toggle) => {
        toggle
          .setValue(this.plugin.settings.deleteLocalAfterMigrate)
          .onChange(async (value) => {
            this.plugin.settings.deleteLocalAfterMigrate = value;
            await this.plugin.saveSettings();
          });
      });
  }

  // Best-effort: show the chosen upload folder's resolved Drive path (e.g. `My Drive/Work/link`)
  // under its description, so same-named folders are distinguishable. Resolved async so the tab
  // renders instantly; the line is only created once a full path resolves — an unreadable folder
  // or ancestor chain (drive.file 403, offline, deleted folder) simply shows nothing.
  // One block: the choice, its pattern, a worked example with this user's real paths, and the rarely
  // needed option folded away. Returns a repaint for when the upload folder's full path is known.
  private renderOrganizeUploads(containerEl: HTMLElement): () => void {
    const settings = this.plugin.settings;
    const presets: Array<[string, string]> = [
      ["", "Off — everything in one folder"],
      [UPLOAD_TEMPLATE_PRESETS.folderpath, "Same folders as the note"],
      [UPLOAD_TEMPLATE_PRESETS.rootfolder, "The note's top folder"],
      [UPLOAD_TEMPLATE_PRESETS.filetype, "By file type"],
      [UPLOAD_TEMPLATE_PRESETS.property, "By the note's status property"],
    ];
    const choiceOf = (template: string) => (presets.some(([preset]) => preset === template) ? template : "custom");

    const block = containerEl.createDiv({ cls: "gdab-organize-block" });
    let choice!: DropdownComponent;
    let pattern!: TextComponent;
    new Setting(block)
      .setName("Organize uploads")
      .setDesc("Sort files uploaded from a note into subfolders of your default upload folder. Missing folders are created for you.")
      .addDropdown((dropdown) => {
        choice = dropdown;
        presets.forEach(([template, label]) => {
          dropdown.addOption(template, label);
        });
        dropdown
          .addOption("custom", "Custom")
          .setValue(choiceOf(settings.uploadFolderTemplate))
          .onChange(async (value) => {
            settings.uploadFolderTemplate = value === "custom" ? UPLOAD_TEMPLATE_CUSTOM_START : value;
            pattern.setValue(settings.uploadFolderTemplate);
            details.toggle(settings.uploadFolderTemplate !== "");
            update();
            await this.plugin.saveSettings();
          });
      });

    const details = block.createDiv({ cls: "gdab-organize-uploads" });
    details.toggle(settings.uploadFolderTemplate !== "");
    new Setting(details)
      .setName("Folder pattern")
      .setDesc(
        "Filled in by your choice above; edit it to make your own. You can use {{folderpath}}, {{rootfolder}}, " +
          "{{notename}}, {{filetype}} and {{property:name}}, with / between folders.",
      )
      .addText((text) => {
        pattern = text;
        text.setValue(settings.uploadFolderTemplate).onChange(async (value) => {
          settings.uploadFolderTemplate = value.trim();
          choice.setValue(choiceOf(settings.uploadFolderTemplate));
          update();
          await this.plugin.saveSettings();
        });
      });

    const exampleEl = details.createDiv({ cls: "gdab-organize-example" });
    const advanced = details.createEl("details", { cls: "gdab-organize-advanced" });
    advanced.createEl("summary", { text: "Advanced" });
    const follow = new Setting(advanced)
      .setName("Move files when the note changes")
      .addToggle((toggle) => {
        toggle.setValue(settings.moveUploadsWithNote).onChange(async (value) => {
          settings.moveUploadsWithNote = value;
          await this.plugin.saveSettings();
        });
      });

    const update = () => {
      const template = settings.uploadFolderTemplate;
      const problem = getUploadTemplateProblem(template);
      const properties = getTemplateProperties(template);
      exampleEl.empty();
      advanced.toggle(!problem && templateFollowsNote(template));
      if (problem) {
        exampleEl.setText(`⚠️ ${problem} Until this is fixed, files go straight to the upload folder.`);
        return;
      }

      const adapter = this.app.vault.adapter;
      const vaultPath = adapter instanceof FileSystemAdapter ? adapter.getBasePath() : this.app.vault.getName();
      const uploadPath =
        this.uploadFolderPathCache.get(settings.defaultUploadFolderId) ||
        settings.defaultUploadFolderName ||
        "Your upload folder";
      const notePath = "Video Ads/E-Com/Golli Ads.md";
      const resolve = (path: string, value: string) =>
        resolveUploadFolderSegments(template, {
          notePath: path,
          fileName: "poster.png",
          frontmatter: Object.fromEntries(properties.map((name) => [name, value])),
        });
      // The bold part is what the pattern contributes; the rest is the fixed vault or upload folder.
      const addRow = (label: string, before: string, varying: string, after: string) => {
        const row = exampleEl.createDiv({ cls: "gdab-organize-example-row" });
        row.createDiv({ cls: "gdab-organize-example-label", text: label });
        const value = row.createDiv({ cls: "gdab-organize-example-path" });
        value.appendText(before);
        value.createEl("strong", { text: varying });
        value.appendText(varying ? after : after.replace(/^\//, ""));
      };
      exampleEl.createDiv({ cls: "gdab-organize-example-title", text: "Example: drop poster.png into this note" });
      addRow("Note on this computer", `${vaultPath}/`, "Video Ads/E-Com", "/Golli Ads.md");
      if (properties.length > 0) {
        addRow("Property in the note", "", properties.map((name) => `${name}: Studying`).join(", "), "");
      }
      addRow("File in Drive", `${uploadPath}/`, resolve(notePath, "Studying").join("/"), "/poster.png");

      let change = "rename the note to “Summer Ads”";
      let after = resolve("Video Ads/E-Com/Summer Ads.md", "Studying");
      if (properties.length > 0) {
        change = `change ${properties[0]} to “Annotated”`;
        after = resolveUploadFolderSegments(template, {
          notePath,
          fileName: "poster.png",
          frontmatter: Object.fromEntries(properties.map((name, index) => [name, index === 0 ? "Annotated" : "Studying"])),
        });
      } else if (/\{\{\s*(folderpath|rootfolder)\s*\}\}/i.test(template)) {
        change = "move the note to the folder “Archive/2026”";
        after = resolve("Archive/2026/Golli Ads.md", "Studying");
      }
      follow.setDesc(
        `Example: ${change}, and a few seconds later poster.png moves to ${[uploadPath, ...after].join("/")}/. ` +
          "Links keep working. Only files uploaded with the current pattern move, and a file you moved yourself " +
          "in Drive is left alone. Turn this off to keep files where they were first uploaded.",
      );
    };
    update();
    return update;
  }

  private appendUploadFolderPath(descEl: HTMLElement, onResolved: () => void): void {
    const folderId = this.plugin.settings.defaultUploadFolderId;
    if (!folderId || !this.plugin.auth.isConnected) {
      return;
    }

    const cachedPath = this.uploadFolderPathCache.get(folderId);
    if (cachedPath) {
      descEl.createDiv({ cls: "gdab-upload-folder-path", text: `✅ ${cachedPath}` });
      return;
    }

    void (async () => {
      try {
        const metadata = await this.plugin.metadata.getFileMetadata(folderId);
        const ancestorPath = await this.plugin.metadata.resolveDrivePath(metadata);
        // Without readable ancestors the "path" is just the folder name, which the description
        // already shows — omit rather than duplicate.
        if (!ancestorPath) {
          return;
        }
        // The tab may have re-rendered or the folder changed while resolving — drop stale results.
        if (!descEl.isConnected || this.plugin.settings.defaultUploadFolderId !== folderId) {
          return;
        }
        const folderPath = `${ancestorPath}/${metadata.name}`;
        this.uploadFolderPathCache.set(folderId, folderPath);
        descEl.createDiv({ cls: "gdab-upload-folder-path", text: `✅ ${folderPath}` });
        onResolved();
      } catch {
        // Best-effort only — leave the description as-is when the lookup fails.
      }
    })();
  }

  private redisplayPreservingScroll(): void {
    const scrollEl = findScrollContainer(this.containerEl);
    const scrollTop = scrollEl.scrollTop;
    this.display();
    window.requestAnimationFrame(() => {
      scrollEl.scrollTop = scrollTop;
    });
  }
}

function createExtraFrontmatterDescription(assetNoteOnlyHint: string): DocumentFragment {
  const fragment = createFragment();
  fragment.appendText(
    "YAML mapping added only when a new Drive-link note is created. Blank adds nothing. Lists are supported; " +
      `Drive-managed keys are ignored. Quote YAML values when needed.${assetNoteOnlyHint} Example:`,
  );
  fragment.createEl("pre", { text: ASSET_NOTE_EXTRA_FRONTMATTER_EXAMPLE });
  return fragment;
}

function findScrollContainer(start: HTMLElement): HTMLElement {
  let current: HTMLElement | null = start;
  while (current) {
    const overflowY = window.getComputedStyle(current).overflowY;
    if ((overflowY === "auto" || overflowY === "scroll") && current.scrollHeight > current.clientHeight) {
      return current;
    }
    current = current.parentElement;
  }
  return start.closest<HTMLElement>(".vertical-tab-content") ?? start;
}
