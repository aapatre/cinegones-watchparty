'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  getConfig: () => ipcRenderer.invoke('config:get'),
  openFileDialog: () => ipcRenderer.invoke('dialog:openFile'),
  mpvLoad: (target) => ipcRenderer.invoke('mpv:load', target),
  mpvSet: (name, value) => ipcRenderer.invoke('mpv:set', name, value),
  mpvSeek: (pos) => ipcRenderer.invoke('mpv:seek', pos),
  mpvQuality: (height) => ipcRenderer.invoke('mpv:quality', height),
  onMpv: (cb) => ipcRenderer.on('mpv', (_e, payload) => cb(payload)),
});
