// Narrowing helpers for JSON read from other programs. Every field is checked where it is read, so a changed or
// missing field becomes `undefined` in one place instead of a crash deep inside a view.

export type JsonRecord = Readonly<Record<string, unknown>>;

export function isRecord(v: unknown): v is JsonRecord {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function rec(o: JsonRecord | undefined, key: string): JsonRecord | undefined {
  const v = o?.[key];
  return isRecord(v) ? v : undefined;
}

export function arr(o: JsonRecord | undefined, key: string): readonly unknown[] {
  const v = o?.[key];
  return Array.isArray(v) ? v : [];
}

export function records(o: JsonRecord | undefined, key: string): JsonRecord[] {
  return arr(o, key).filter(isRecord);
}

export function str(o: JsonRecord | undefined, key: string): string | undefined {
  const v = o?.[key];
  return typeof v === "string" && v !== "" ? v : undefined;
}

export function num(o: JsonRecord | undefined, key: string): number | undefined {
  const v = o?.[key];
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return undefined;
}

export function bool(o: JsonRecord | undefined, key: string): boolean | undefined {
  const v = o?.[key];
  return typeof v === "boolean" ? v : undefined;
}

export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}
