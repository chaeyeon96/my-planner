// 구글 드라이브: 할 일 동기화(앱 전용 숨김 공간) + 백업(내 드라이브의 my-planner 폴더)
import { authFetch, hasToken } from './google.js';
import { prefs, savePrefs } from './store.js';
import * as todo from './todo.js';
import * as routine from './routine.js';
import * as cats from './cats.js';
import { ymd } from './util.js';

const DRIVE = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const SYNC_FILE = 'todos.json';
const FOLDER = 'my-planner';
const FOLDER_MIME = 'application/vnd.google-apps.folder';

async function j(r) {
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body.error?.message || `HTTP ${r.status}`);
  return body;
}
const q = (params) => new URLSearchParams(params).toString();

async function findFile(query, spaces = 'drive') {
  const r = await authFetch(`${DRIVE}/files?${q({ q: query, spaces, fields: 'files(id,name,webViewLink)', pageSize: '10' })}`);
  return (await j(r)).files?.[0] || null;
}

// multipart 업로드 (새 파일) 또는 내용 바꾸기 (기존 파일)
async function upload({ id, name, parents, data }) {
  const json = JSON.stringify(data);
  if (id) {
    const r = await authFetch(`${UPLOAD}/files/${id}?uploadType=media&fields=id,webViewLink`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: json,
    });
    return j(r);
  }
  const boundary = 'b' + Math.random().toString(36).slice(2);
  const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name, parents, mimeType: 'application/json' })}\r\n--${boundary}\r\nContent-Type: application/json\r\n\r\n${json}\r\n--${boundary}--`;
  const r = await authFetch(`${UPLOAD}/files?uploadType=multipart&fields=id,webViewLink`, {
    method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }, body,
  });
  return j(r);
}

// ---------- 할 일 동기화 ----------
let syncing = null, again = false, timer = null;
export const status = { last: 0, error: '' };
const listeners = new Set();
export const onSynced = fn => listeners.add(fn);

async function syncOnce() {
  let fileId = prefs.syncFileId;
  let remote = null;
  if (fileId) {
    const r = await authFetch(`${DRIVE}/files/${fileId}?alt=media`);
    if (r.status === 404) fileId = null;
    else remote = await j(r);
  }
  if (!fileId) {
    const f = await findFile(`name = '${SYNC_FILE}'`, 'appDataFolder');
    if (f) { fileId = f.id; remote = await j(await authFetch(`${DRIVE}/files/${fileId}?alt=media`)); }
  }
  const changedTodo = todo.merge(remote);
  const changedRoutine = routine.merge(remote?.routines);
  const changedCats = cats.merge(remote?.cats);
  const changedLocal = changedTodo || changedRoutine || changedCats;
  const mine = { ...todo.snapshot(), routines: routine.snapshot(), cats: cats.snapshot() };
  if (!fileId) {
    const f = await upload({ name: SYNC_FILE, parents: ['appDataFolder'], data: mine });
    fileId = f.id;
  } else if (JSON.stringify(mine) !== JSON.stringify({ v: 1, items: remote?.items, deleted: remote?.deleted, routines: remote?.routines, cats: remote?.cats })) {
    await upload({ id: fileId, data: mine });
  }
  if (prefs.syncFileId !== fileId) { prefs.syncFileId = fileId; savePrefs(); }
  status.last = Date.now(); status.error = '';
  if (changedLocal) listeners.forEach(fn => fn());
}

// 여러 번 불려도 한 번에 하나씩, 도는 중에 또 불리면 끝나고 한 번 더
export function syncTodos() {
  if (!hasToken() || !navigator.onLine) return Promise.resolve();
  if (syncing) { again = true; return syncing; }
  syncing = (async () => {
    try {
      do { again = false; await syncOnce(); } while (again);
      await autoBackup().catch(() => {});
    } catch (e) {
      status.error = e.message;
      if (e.message === 'AUTH') listeners.forEach(fn => fn('auth'));
    } finally { syncing = null; }
  })();
  return syncing;
}

// 할 일이 바뀌면 잠깐 기다렸다가 올림
const later = () => { clearTimeout(timer); timer = setTimeout(syncTodos, 1500); };
todo.onChange(later);
routine.onChange(later);
cats.onChange(later);
window.addEventListener('online', () => syncTodos());
setInterval(() => { if (!document.hidden) syncTodos(); }, 60e3);

// ---------- 백업 ----------
async function backupFolder() {
  if (prefs.backupFolderId) {
    const r = await authFetch(`${DRIVE}/files/${prefs.backupFolderId}?fields=id,trashed,webViewLink`);
    if (r.ok) { const f = await r.json(); if (!f.trashed) return f; }
  }
  let f = await findFile(`name = '${FOLDER}' and mimeType = '${FOLDER_MIME}' and trashed = false and 'root' in parents`);
  if (!f) {
    const r = await authFetch(`${DRIVE}/files?fields=id,webViewLink`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: FOLDER, mimeType: FOLDER_MIME, parents: ['root'] }),
    });
    f = await j(r);
  }
  prefs.backupFolderId = f.id; prefs.backupFolderLink = f.webViewLink; savePrefs();
  return f;
}

// data: 백업할 내용. 같은 날 백업은 한 파일에 덮어씀
export async function backupToDrive(data) {
  const folder = await backupFolder();
  const name = `planner-backup-${ymd(new Date())}.json`;
  const existing = await findFile(`name = '${name}' and '${folder.id}' in parents and trashed = false`);
  await upload({ id: existing?.id, name, parents: [folder.id], data });
  prefs.lastBackup = Date.now(); savePrefs();
  return { folderLink: folder.webViewLink || `https://drive.google.com/drive/folders/${folder.id}`, name };
}

// 하루 한 번 자동 백업 (설정에서 끌 수 있음)
let getBackupData = null;
export const setBackupSource = fn => (getBackupData = fn);
async function autoBackup() {
  if (prefs.autoBackup === false || !getBackupData) return;
  if (prefs.lastBackup && ymd(new Date(prefs.lastBackup)) === ymd(new Date())) return;
  await backupToDrive(getBackupData());
}
