import rules from "./redaction.json";

// Keep the same captures and replacement as the Rust serialization boundary.
const secret = new RegExp(rules.join("|"), "gi");

export function redact(text: string): string {
  return text.replace(secret, "$1$2••••");
}
