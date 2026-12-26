/**
 * Makes outside text safe for one terminal line: a newline, a control code or a bidi override in a log message
 * or a network reply shows as an escape instead of starting a new line or changing the terminal.
 */
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;

export function terminalSafe(text: string): string {
  return text.replace(UNSAFE, (ch) => {
    if (ch === "\n") return "\\n";
    if (ch === "\r") return "\\r";
    if (ch === "\t") return "\\t";
    return "\\u" + ch.charCodeAt(0).toString(16).padStart(4, "0");
  });
}
