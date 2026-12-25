/** How far a download is. */
export interface DownloadProgress {
  /** The bytes that have arrived, after unpacking. */
  readonly loaded: number;
  /** How many there will be. `undefined` when nobody knows, as when the server compresses the file. */
  readonly total: number | undefined;
}
