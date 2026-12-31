// A preview is a fenced code block, and Markdown only reads one that starts and ends on its own line.
// Given the text around the insert position, returns what to insert and where the cursor belongs
// afterwards: on the line below a block, right behind anything else.
export function fitBlock(before: string, after: string, markdown: string): { text: string; cursor: number } {
  if (!markdown.startsWith("```")) {
    return { text: markdown, cursor: markdown.length };
  }
  const lead = before === "" || before.endsWith("\n") ? "" : "\n";
  const tail = after.startsWith("\n") ? "" : "\n";
  const text = lead + markdown + tail;
  return { text, cursor: tail ? text.length : text.length + 1 };
}
