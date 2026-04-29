import fs from 'fs';
import path from 'path';
import { paths, runtimeTaskEventLogFile, runtimeTaskSnapshotFile } from './config';
import { nowText } from './lib/time';
import type { TaskEventRecord } from './contracts';
import type { RuntimeTask } from './types';
import { writeJsonFileAtomicSync, writeTextFileAtomicSync } from './lib/fsutil';

function ensureLocalStateDir() {
  fs.mkdirSync(paths.localStateDir, { recursive: true });
}

function snapshotPath() {
  return path.join(paths.localStateDir, runtimeTaskSnapshotFile);
}

function eventLogPath() {
  return path.join(paths.localStateDir, runtimeTaskEventLogFile);
}

export function loadRuntimeTaskSnapshot(): RuntimeTask[] {
  ensureLocalStateDir();
  const file = snapshotPath();
  if (!fs.existsSync(file)) return [];
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf-8'));
    return Array.isArray(raw) ? (raw as RuntimeTask[]) : [];
  } catch {
    return [];
  }
}

export function persistRuntimeTaskSnapshot(tasks: RuntimeTask[]) {
  ensureLocalStateDir();
  writeJsonFileAtomicSync(snapshotPath(), tasks);
}

export function appendRuntimeTaskEvent(task: RuntimeTask, type: TaskEventRecord['type'], message?: string) {
  ensureLocalStateDir();
  const event: TaskEventRecord = {
    taskId: task.id,
    at: nowText(),
    type,
    kind: task.kind,
    status: task.status,
    message,
  };
  const file = eventLogPath();
  const previous = fs.existsSync(file) ? fs.readFileSync(file, 'utf-8') : '';
  writeTextFileAtomicSync(file, `${previous}${JSON.stringify(event)}\n`);
}
