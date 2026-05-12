import stripAnsi from "strip-ansi";

export function clean(text: string): string {
  return stripAnsi(text);
}

export function extractFencedJson(buf: string, fence: string): unknown[] {
  const re = new RegExp("```" + fence + "\\s*([\\s\\S]*?)```", "g");
  const out: unknown[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(buf)) !== null) {
    const body = m[1].trim();
    try {
      out.push(JSON.parse(body));
    } catch {
      // ignore malformed; spike will count these
    }
  }
  return out;
}
