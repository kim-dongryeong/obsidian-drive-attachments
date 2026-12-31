// Counted in 1024s and labeled KB, MB, GB, the way Google Drive shows sizes.
export function formatBytes(value: string): string {
  const size = Number(value);
  if (!Number.isFinite(size) || size < 0) {
    return value;
  }

  const units = ["B", "KB", "MB", "GB", "TB"];
  let unitIndex = 0;
  let current = size;
  while (current >= 1024 && unitIndex < units.length - 1) {
    current /= 1024;
    unitIndex += 1;
  }

  const digits = unitIndex === 0 ? 0 : 1;
  return `${current.toFixed(digits)} ${units[unitIndex]}`;
}
