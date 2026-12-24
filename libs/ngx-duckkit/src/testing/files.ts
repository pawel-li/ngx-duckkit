/** The content of a file. jsdom has no `Blob.arrayBuffer()`, nor `text()`. */
export function bytesOf(file: File): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(file);
  });
}

export async function textOf(file: File): Promise<string> {
  return new TextDecoder().decode(await bytesOf(file));
}
