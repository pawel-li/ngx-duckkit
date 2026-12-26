/** Why a dropzone did not take a file. */
export type RejectionReason = 'type' | 'size' | 'count';

export interface RejectedFile {
  readonly file: File;
  readonly reason: RejectionReason;
}

export interface FileRules {
  /** As for `<input type="file">`: extensions and MIME types, separated by commas. */
  readonly accept: string;
  /** The largest size, in bytes. */
  readonly maxSize: number;
  readonly multiple: boolean;
}

/** Sorts files into those that follow the rules and those that do not. */
export function checkFiles(
  files: readonly File[],
  { accept, maxSize, multiple }: FileRules,
): { accepted: File[]; rejected: RejectedFile[] } {
  const accepted: File[] = [];
  const rejected: RejectedFile[] = [];
  for (const file of files) {
    const reason = !isAccepted(file, accept)
      ? 'type'
      : file.size > maxSize
        ? 'size'
        : !multiple && accepted.length > 0
          ? 'count'
          : undefined;
    if (reason) rejected.push({ file, reason });
    else accepted.push(file);
  }
  return { accepted, rejected };
}

/** What the browser checks in its file picker, but not for a drop. */
function isAccepted(file: File, accept: string): boolean {
  const types = accept
    .split(',')
    .map((type) => type.trim().toLowerCase())
    .filter(Boolean);
  const name = file.name.toLowerCase();
  const mime = file.type.toLowerCase();
  return (
    types.length === 0 ||
    types.includes('*/*') ||
    types.includes('*') ||
    types.some((type) => {
      if (type.startsWith('.'))
        return name.length > type.length && name.endsWith(type);
      if (type.endsWith('/*')) return mime.startsWith(type.slice(0, -1));
      return mime === type;
    })
  );
}
