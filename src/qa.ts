/** Returns the text of the last line starting with "QUESTION:", or null. */
export function extractQuestion(text: string): string | null {
  let question: string | null = null;
  for (const line of text.split('\n')) {
    const m = line.trim().match(/^QUESTION:\s*(.+)$/);
    if (m && m[1].trim() !== '<your question>') question = m[1].trim();
  }
  return question;
}
