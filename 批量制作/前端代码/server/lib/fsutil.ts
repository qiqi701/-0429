import fs from 'fs';
import path from 'path';

export function fileExists(filepath: string): boolean {
  return fs.existsSync(filepath);
}

export function cloneSeed<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function base64UrlEncode(value: string): string {
  return Buffer.from(value, 'utf-8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

export function base64UrlDecode(value: string): string {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(value.length / 4) * 4, '=');
  return Buffer.from(padded, 'base64').toString('utf-8');
}

export function safeRelative(root: string, target: string): string {
  const resolved = path.resolve(target);
  const relative = path.relative(root, resolved);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('Path is outside of allowed workspace');
  }
  return resolved;
}

export function isWithinDir(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

export function walkFiles(root: string, allowedExts?: Set<string>): string[] {
  const files: string[] = [];
  if (!fs.existsSync(root)) return files;

  const visit = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        visit(full);
      } else if (!allowedExts || allowedExts.has(path.extname(entry.name).toLowerCase())) {
        files.push(full);
      }
    }
  };

  visit(root);
  return files;
}

export function writeTextFileAtomicSync(filepath: string, content: string) {
  const dir = path.dirname(filepath);
  fs.mkdirSync(dir, { recursive: true });
  const tempPath = path.join(
    dir,
    `.${path.basename(filepath)}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}.tmp`,
  );
  try {
    fs.writeFileSync(tempPath, content, 'utf-8');
    fs.renameSync(tempPath, filepath);
  } catch (error) {
    try {
      if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
    } catch {
      /* ignore cleanup errors */
    }
    throw error;
  }
}

export function writeJsonFileAtomicSync(filepath: string, value: unknown) {
  writeTextFileAtomicSync(filepath, JSON.stringify(value, null, 2));
}
