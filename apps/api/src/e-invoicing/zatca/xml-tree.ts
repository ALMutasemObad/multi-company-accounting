/**
 * ADR-150: a minimal XML element tree that serializes straight to Canonical XML 1.1
 * (no comments) form, as ZATCA hashes it.
 *
 * The invoice is generated, never parsed, so the serializer controls the form: namespace
 * declarations only on the root, sorted (default first, then by prefix); attributes sorted;
 * no insignificant whitespace; empty elements written as start/end pairs; C14N escaping.
 * Removing elements (UBLExtensions, Signature, the QR reference) before hashing therefore
 * leaves exactly the canonical form of the remaining document.
 */

export type XmlNode = XmlElement | string;
export type XmlElement = {
  name: string;
  attributes?: Record<string, string>;
  children?: XmlNode[];
};

export const element = (name: string, children: XmlNode[] | string = [], attributes?: Record<string, string>): XmlElement => ({
  name,
  ...(attributes ? { attributes } : {}),
  children: typeof children === "string" ? [children] : children,
});

const escapeText = (value: string) => value
  .replace(/&/gu, "&amp;")
  .replace(/</gu, "&lt;")
  .replace(/>/gu, "&gt;")
  .replace(/\r/gu, "&#xD;");

const escapeAttribute = (value: string) => value
  .replace(/&/gu, "&amp;")
  .replace(/</gu, "&lt;")
  .replace(/"/gu, "&quot;")
  .replace(/\t/gu, "&#x9;")
  .replace(/\n/gu, "&#xA;")
  .replace(/\r/gu, "&#xD;");

// XML 1.0 forbids most C0 controls; refuse them instead of producing an invalid document.
// eslint-disable-next-line no-control-regex
const INVALID_XML_CHARACTERS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/u;

export class XmlSerializationError extends Error {
  constructor(public readonly reason: "INVALID_CHARACTER" | "INVALID_NAME") {
    super(reason);
  }
}

const NAME = /^[A-Za-z_][A-Za-z0-9_.-]*(?::[A-Za-z_][A-Za-z0-9_.-]*)?$/u;

const attributeOrder = (left: string, right: string) => {
  const rank = (name: string) => (name === "xmlns" ? 0 : name.startsWith("xmlns:") ? 1 : 2);
  const byRank = rank(left) - rank(right);
  if (byRank !== 0) return byRank;
  return left < right ? -1 : left > right ? 1 : 0;
};

/** Serializes in canonical form. `skip` drops matching elements (with their subtrees). */
export function serializeCanonical(node: XmlNode, skip: (element: XmlElement, path: readonly string[]) => boolean = () => false, path: readonly string[] = []): string {
  if (typeof node === "string") {
    if (INVALID_XML_CHARACTERS.test(node)) throw new XmlSerializationError("INVALID_CHARACTER");
    return escapeText(node.replace(/\r\n?/gu, "\n"));
  }
  if (!NAME.test(node.name)) throw new XmlSerializationError("INVALID_NAME");
  const here = [...path, node.name];
  const attributes = Object.entries(node.attributes ?? {})
    .sort(([left], [right]) => attributeOrder(left, right))
    .map(([name, value]) => {
      if (!NAME.test(name)) throw new XmlSerializationError("INVALID_NAME");
      if (INVALID_XML_CHARACTERS.test(value)) throw new XmlSerializationError("INVALID_CHARACTER");
      return ` ${name}="${escapeAttribute(value)}"`;
    })
    .join("");
  const children = (node.children ?? [])
    .filter((child) => typeof child === "string" || !skip(child, here))
    .map((child) => serializeCanonical(child, skip, here))
    .join("");
  return `<${node.name}${attributes}>${children}</${node.name}>`;
}

export const XML_DECLARATION = '<?xml version="1.0" encoding="UTF-8"?>';
