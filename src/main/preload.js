'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  getConfig: () => ipcRenderer.invoke('config:get'),
  // sidebar size / collapsed state: we tell the main process (which places mpv's window); it answers with the real width
  layoutSet: (state) => ipcRenderer.send('layout:set', state),
  onLayout: (cb) => ipcRenderer.on('layout', (_e, payload) => cb(payload)),
  openFileDialog: () => ipcRenderer.invoke('dialog:openFile'),
  mpvLoad: (target) => ipcRenderer.invoke('mpv:load', target),
  mpvSet: (name, value) => ipcRenderer.invoke('mpv:set', name, value),
  mpvSeek: (pos) => ipcRenderer.invoke('mpv:seek', pos),
  mpvQuality: (height) => ipcRenderer.invoke('mpv:quality', height),
  onMpv: (cb) => ipcRenderer.on('mpv', (_e, payload) => cb(payload)),
  // helper programs (mpv, yt-dlp, Deno)
  toolsStatus: () => ipcRenderer.invoke('tools:status'),
  toolsPlan: (ids) => ipcRenderer.invoke('tools:plan', ids),
  toolsInstall: (ids) => ipcRenderer.invoke('tools:install', ids),
  toolsCancel: () => ipcRenderer.invoke('tools:cancel'),
  toolsUpdateYtdlp: () => ipcRenderer.invoke('tools:update-ytdlp'),
  onTools: (cb) => ipcRenderer.on('tools', (_e, payload) => cb(payload)),
});
