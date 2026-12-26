/**
 * Encodes UTF-8 text into a standalone `ArrayBuffer`, safe to flush to `HttpTestingController` for
 * `fromHttp()` requests in jsdom (where `TextEncoder.encode().buffer` can be rejected).
 */
export function textBytes(text: string): ArrayBuffer {
  const encoded = new TextEncoder().encode(text);
  const buffer = new ArrayBuffer(encoded.length);
  new Uint8Array(buffer).set(encoded);
  return buffer;
}

/**
 * Serializes a value as JSON inside a standalone `ArrayBuffer`, ready to pass to `req.flush()` in
 * `HttpTestingController` tests for `fromHttp()`.
 */
export function jsonBytes(value: unknown): ArrayBuffer {
  return textBytes(JSON.stringify(value));
}
