import { describe, expect, it } from "vitest";
import { LOCALE_CHUNK_LIMIT_BYTES, uncompressedUtf8Bytes } from "./vite.config";

describe("locale chunk size gate", () => {
  it("measures emitted chunks as UTF-8 bytes rather than JavaScript code units", () => {
    const source = "العربية हिन्दी";

    expect(uncompressedUtf8Bytes(source)).toBe(Buffer.byteLength(source, "utf8"));
    expect(uncompressedUtf8Bytes(source)).toBeGreaterThan(source.length);
    expect(LOCALE_CHUNK_LIMIT_BYTES).toBe(640 * 1024);
    expect(uncompressedUtf8Bytes("a".repeat(LOCALE_CHUNK_LIMIT_BYTES + 1))).toBeGreaterThan(LOCALE_CHUNK_LIMIT_BYTES);
  });
});
