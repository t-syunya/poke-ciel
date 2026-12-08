import { TEMPORARY_BYTES } from "./temporary-limits.ts";

// Fixed 16-bit LZW codes over UTF-8 bytes. The dictionary stops growing at
// 65536 entries; both sides retain it for the rest of this independent cache.
function compress(text: string): string {
  const dictionary = new Map<string, number>();
  for (let i = 0; i < 256; i++) dictionary.set(String.fromCharCode(i), i);
  let phrase = "";
  const output: string[] = [];
  const emit = (phrase: string) => {
    const code = dictionary.get(phrase);
    if (code === undefined) throw new TypeError("Invalid compression phrase");
    output.push(String.fromCharCode(code >> 8, code & 255));
  };
  for (const byte of new TextEncoder().encode(text)) {
    const char = String.fromCharCode(byte);
    if (dictionary.has(phrase + char)) phrase += char;
    else {
      emit(phrase);
      if (dictionary.size < 65536)
        dictionary.set(phrase + char, dictionary.size);
      phrase = char;
    }
  }
  if (phrase) emit(phrase);
  return `lzw1:${btoa(output.join(""))}`;
}

function decompress(text: string): string {
  const binary = atob(text.slice(5));
  if (!binary.length || binary.length % 2)
    throw new TypeError("Invalid inference codes");
  const dictionary = Array.from({ length: 256 }, (_, i) =>
    String.fromCharCode(i),
  );
  const output: string[] = [];
  let previous = "";
  let length = 0;
  for (let i = 0; i < binary.length; i += 2) {
    const code = (binary.charCodeAt(i) << 8) | binary.charCodeAt(i + 1);
    const phrase =
      dictionary[code] ??
      (code === dictionary.length && previous
        ? previous + previous[0]
        : undefined);
    if (phrase === undefined) throw new TypeError("Invalid inference code");
    length += phrase.length;
    if (length > 16_777_216)
      throw new TypeError("Expanded inference too large");
    output.push(phrase);
    if (previous && dictionary.length < 65536)
      dictionary.push(previous + phrase[0]);
    previous = phrase;
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const phrase of output) {
    for (let i = 0; i < phrase.length; i++)
      bytes[offset++] = phrase.charCodeAt(i);
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

/** Lossless dictionary of JSON subtrees. References only point backwards. */
export function packInference(value: unknown): string {
  const nodes: unknown[] = [];
  const seen = new Map<string, number>();
  const add = (value: unknown): number => {
    const node = Array.isArray(value)
      ? [0, ...value.map(add)]
      : value !== null && typeof value === "object"
        ? [1, ...Object.entries(value).flatMap(([k, v]) => [add(k), add(v)])]
        : value;
    const key = JSON.stringify(node);
    const previous = seen.get(key);
    if (previous !== undefined) return previous;
    const index = nodes.length;
    nodes.push(node);
    seen.set(key, index);
    return index;
  };
  const root = add(value);
  return compress(
    JSON.stringify({ format: "inference-dictionary-v1", nodes, root }),
  );
}

// Bound allocations before JSON.parse creates containers. Skip string contents
// (including escaped quotes); JSON.parse remains responsible for syntax checks.
// Maximum generated results (4096 candidates) need about 205000 references.
const MAX_STRUCTURE = 524_288;
const MAX_NODES = 32_768;
const MAX_REFERENCES = 262_144;

function checkStructure(text: string): void {
  let depth = 0;
  let tokens = 0;
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (inString) {
      if (char === "\\") i++;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    if (char === "[" || char === "{") {
      if (++depth > 64) throw new TypeError("Inference structure too deep");
    } else if (char === "]" || char === "}") depth--;
    else if (char !== "," && char !== ":" && char !== '"') continue;
    if (++tokens > MAX_STRUCTURE)
      throw new TypeError("Inference structure too large");
  }
}

export function unpackInference(value: string): unknown {
  if (value.length > TEMPORARY_BYTES)
    throw new TypeError("Inference cache too large");
  const text = value.startsWith("lzw1:") ? decompress(value) : value;
  checkStructure(text);
  const packed = JSON.parse(text);
  if (
    packed === null ||
    packed.format !== "inference-dictionary-v1" ||
    !Array.isArray(packed.nodes)
  )
    throw new TypeError("Invalid inference cache");
  if (packed.nodes.length > MAX_NODES)
    throw new TypeError("Too many inference nodes");
  // Check the total before allocating decoded containers.
  let references = 0;
  for (const node of packed.nodes) {
    if (Array.isArray(node)) references += Math.max(0, node.length - 1);
    if (references > MAX_REFERENCES)
      throw new TypeError("Too many inference references");
  }
  const nodes: unknown[] = [];
  const sizes: number[] = [];
  for (const node of packed.nodes) {
    let size = 1;
    const ref = (i: unknown) => {
      if (
        !Number.isSafeInteger(i) ||
        (i as number) < 0 ||
        (i as number) >= nodes.length
      )
        throw new TypeError("Invalid inference reference");
      size += sizes[i as number] ?? 0;
      if (size > 16_777_216)
        throw new TypeError("Expanded inference too large");
      return nodes[i as number];
    };
    let decoded: unknown;
    if (Array.isArray(node)) {
      if (node[0] === 0) {
        const items: unknown[] = [];
        for (let i = 1; i < node.length; i++) items.push(ref(node[i]));
        decoded = items;
      } else if (node[0] === 1 && node.length % 2 === 1) {
        const entries: [string, unknown][] = [];
        for (let i = 1; i < node.length; i += 2) {
          const key = ref(node[i]);
          if (typeof key !== "string")
            throw new TypeError("Invalid inference key");
          entries.push([key, ref(node[i + 1])]);
        }
        decoded = Object.fromEntries(entries);
      } else throw new TypeError("Invalid inference node");
    } else {
      if (node !== null && typeof node === "object")
        throw new TypeError("Invalid inference node");
      decoded = node;
      size = JSON.stringify(node).length;
    }
    nodes.push(decoded);
    sizes.push(size);
  }
  if (!Number.isSafeInteger(packed.root) || packed.root !== nodes.length - 1)
    throw new TypeError("Invalid inference root");
  return nodes[packed.root];
}
