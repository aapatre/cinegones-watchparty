'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  getConfig: () => ipcRenderer.invoke('config:get'),
  serverInfo: () => ipcRenderer.invoke('server:info'),
  serverSave: (url, key) => ipcRenderer.invoke('server:save', url, key),
  serverClear: () => ipcRenderer.invoke('server:clear'),
  // sidebar size / collapsed state: we tell the main process (which places mpv's window); it answers with the real width
  layoutSet: (state) => ipcRenderer.send('layout:set', state),
  onLayout: (cb) => ipcRenderer.on('layout', (_e, payload) => cb(payload)),
  checkUpdate: () => ipcRenderer.invoke('update:check'),
  openUpdatePage: () => ipcRenderer.invoke('update:open'),
  openAboutLink: (name) => ipcRenderer.invoke('about:open', name),
  appVersion: () => ipcRenderer.invoke('app:version'),
  copyText: (text) => ipcRenderer.send('clipboard:write', text),
  openFileDialog: () => ipcRenderer.invoke('dialog:openFile'),
  mpvLoad: (target) => ipcRenderer.invoke('mpv:load', target),
  mpvNotice: (role) => ipcRenderer.send('mpv:notice', role),
  mpvSet: (name, value) => ipcRenderer.invoke('mpv:set', name, value),
  mpvSeek: (pos) => ipcRenderer.invoke('mpv:seek', pos),
  mpvQuality: (height) => ipcRenderer.invoke('mpv:quality', height),
  onMpv: (cb) => ipcRenderer.on('mpv', (_e, payload) => cb(payload)),
  subPick: () => ipcRenderer.invoke('sub:pick'),
  subAdd: (payload) => ipcRenderer.invoke('sub:add', payload),
  // streaming a file from the host: the host side reads its own picked file, the guest side feeds mpv
  streamRead: (start, length) => ipcRenderer.invoke('stream:read', start, length),
  streamUnshare: () => ipcRenderer.send('stream:unshare'),
  streamPlay: (info) => ipcRenderer.invoke('stream:play', info),
  streamStop: () => ipcRenderer.invoke('stream:stop'),
  streamChunk: (id, data) => ipcRenderer.send('stream:chunk', id, data),
  streamDone: (id) => ipcRenderer.send('stream:done', id),
  streamFail: (id, message) => ipcRenderer.send('stream:fail', id, message),
  onStreamGet: (cb) => ipcRenderer.on('stream:get', (_e, req) => cb(req)),
  onStreamCancel: (cb) => ipcRenderer.on('stream:cancel', (_e, id) => cb(id)),
  // helper programs (mpv, yt-dlp, Deno)
  toolsStatus: () => ipcRenderer.invoke('tools:status'),
  toolsPlan: (ids) => ipcRenderer.invoke('tools:plan', ids),
  toolsInstall: (ids) => ipcRenderer.invoke('tools:install', ids),
  toolsCancel: () => ipcRenderer.invoke('tools:cancel'),
  toolsUpdateYtdlp: () => ipcRenderer.invoke('tools:update-ytdlp'),
  onTools: (cb) => ipcRenderer.on('tools', (_e, payload) => cb(payload)),
});
