import { App, ButtonComponent, Modal, Notice, PluginSettingTab, Setting } from "obsidian";
import qrcode from "qrcode-generator";
import { decodeConnection, encodeConnection, PhoneConnection } from "./phoneConnection";
import type GoogleDriveAttachmentBridgePlugin from "./main";

// On the computer: hands the connection to a phone.
export class ConnectPhoneModal extends Modal {
  constructor(app: App, private readonly connection: PhoneConnection) {
    super(app);
  }

  onOpen(): void {
    this.modalEl.addClass("gdab-phone-modal");
    this.titleEl.setText("See your Drive files on your phone");
    const steps = this.contentEl.createEl("ol", { cls: "gdab-phone-steps" });
    steps.createEl("li", { text: "On your phone, open this vault in Obsidian and turn on the Drive Attachments plugin." });
    steps.createEl("li", { text: "Show the code here and point your phone's camera at it." });
    steps.createEl("li", { text: "Tap the link that appears, then tap Connect." });

    const link = encodeConnection(this.connection);
    const code = this.contentEl.createDiv({ cls: "gdab-phone-code" });
    const buttons = this.contentEl.createDiv({ cls: "gdab-migrate-preview-buttons" });
    this.contentEl.createEl("p", {
      cls: "gdab-dedup-explain",
      text: `The code opens the Drive of ${this.connection.email}. Treat it like a password: don't take a screenshot of it or show it to anyone.`,
    });
    new ButtonComponent(buttons).setButtonText("Copy as a link instead").onClick(async () => {
      await navigator.clipboard.writeText(link);
      new Notice("Copied. On your phone, paste it in Settings → Drive Attachments.");
    });
    const show = new ButtonComponent(buttons).setButtonText("Show code").setCta().onClick(() => {
      show.buttonEl.remove();
      drawCode(code, link);
    });
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

function drawCode(parent: HTMLElement, text: string): void {
  const qr = qrcode(0, "L");
  qr.addData(text);
  qr.make();
  const count = qr.getModuleCount();
  const quiet = 4;
  const scale = 6;
  const canvas = parent.createEl("canvas", { attr: { role: "img", "aria-label": "Code for your phone's camera" } });
  canvas.width = canvas.height = (count + quiet * 2) * scale;
  const context = canvas.getContext("2d");
  if (!context) {
    return;
  }
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = "#000";
  for (let row = 0; row < count; row += 1) {
    for (let column = 0; column < count; column += 1) {
      if (qr.isDark(row, column)) {
        context.fillRect((column + quiet) * scale, (row + quiet) * scale, scale, scale);
      }
    }
  }
}

// On the phone: any web page can open the link, so nothing is stored before the person agrees.
export class AcceptConnectionModal extends Modal {
  constructor(app: App, private readonly plugin: GoogleDriveAttachmentBridgePlugin, private readonly connection: PhoneConnection) {
    super(app);
  }

  onOpen(): void {
    this.titleEl.setText("Connect to Google Drive?");
    this.contentEl.createEl("p", {
      cls: "gdab-move-files-explain",
      text: `Your notes will show the files in the Drive of ${this.connection.email}. Only continue if you just showed the code on your own computer.`,
    });
    const buttons = this.contentEl.createDiv({ cls: "gdab-migrate-preview-buttons" });
    new ButtonComponent(buttons).setButtonText("Cancel").onClick(() => this.close());
    const connect = new ButtonComponent(buttons).setButtonText("Connect").setCta().onClick(async () => {
      connect.setDisabled(true).setButtonText("Connecting…");
      try {
        await this.plugin.connectPhone(this.connection);
        new Notice(`Connected. Your notes now show the files in the Drive of ${this.connection.email}.`);
        this.close();
      } catch (error) {
        connect.setDisabled(false).setButtonText("Try again");
        new Notice(`Could not connect: ${error instanceof Error ? error.message : String(error)}`, 8000);
      }
    });
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

export class PhoneSettingTab extends PluginSettingTab {
  constructor(app: App, private readonly plugin: GoogleDriveAttachmentBridgePlugin) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    if (this.plugin.auth.isConnected) {
      new Setting(containerEl)
        .setName(`Connected as ${this.plugin.settings.accountEmail ?? "unknown"}`)
        .setDesc("Your notes show pictures, videos and PDFs from Drive. To upload or move files, use Obsidian on your computer.")
        .addButton((button) => button.setButtonText("Disconnect").onClick(() => {
          this.plugin.disconnectPhone();
          this.display();
        }));
      return;
    }
    let pasted = "";
    new Setting(containerEl)
      .setName("Connect this phone")
      .setDesc(
        "On your computer, open Settings → Drive Attachments and choose “Connect my phone”. Then point this phone's " +
          "camera at the code. You can also copy the link there and paste it here.",
      )
      .addText((text) => text.setPlaceholder("Paste the link").onChange((value) => {
        pasted = value;
      }))
      .addButton((button) => button.setButtonText("Connect").setCta().onClick(() => {
        const connection = decodeConnection(pasted);
        if (connection) {
          new AcceptConnectionModal(this.app, this.plugin, connection).open();
        } else {
          new Notice("That is not the link from your computer. Copy it again and paste all of it.");
        }
      }));
  }
}
