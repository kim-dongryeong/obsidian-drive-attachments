import { App, ButtonComponent, Modal } from "obsidian";

export class ConfirmModal extends Modal {
  constructor(app: App, private readonly options: { title: string; text: string; action: string; onConfirm: () => void }) {
    super(app);
  }

  onOpen(): void {
    this.titleEl.setText(this.options.title);
    this.contentEl.createEl("p", { cls: "gdab-move-files-explain", text: this.options.text });
    const buttons = this.contentEl.createDiv({ cls: "gdab-migrate-preview-buttons" });
    new ButtonComponent(buttons).setButtonText("Cancel").onClick(() => this.close());
    new ButtonComponent(buttons).setButtonText(this.options.action).setCta().onClick(() => {
      this.close();
      this.options.onConfirm();
    });
  }
}
