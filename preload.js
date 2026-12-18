// Exposes a small, safe API to the renderer.
const { contextBridge, ipcRenderer } = require('electron');

const on = (channel) => (cb) => {
  const fn = (_e, ...args) => cb(...args);
  ipcRenderer.on(channel, fn);
  return () => ipcRenderer.removeListener(channel, fn);
};

contextBridge.exposeInMainWorld('studio', {
  info: () => ipcRenderer.invoke('app:info'),
  listSources: () => ipcRenderer.invoke('sources:list'),

  loadStore: () => ipcRenderer.invoke('store:load'),
  saveStore: (data) => ipcRenderer.invoke('store:save', data),
  getSecret: () => ipcRenderer.invoke('secret:get'),
  setSecret: (v) => ipcRenderer.invoke('secret:set', v),

  pickFolder: () => ipcRenderer.invoke('dialog:folder'),
  pickImage: () => ipcRenderer.invoke('dialog:image'),
  showInFolder: (p) => ipcRenderer.invoke('shell:show', p),
  openPath: (p) => ipcRenderer.invoke('shell:open', p),

  rec: {
    start: (opts) => ipcRenderer.invoke('rec:start', opts),
    chunk: (id, buf) => ipcRenderer.invoke('rec:chunk', id, buf),
    finish: (id, opts) => ipcRenderer.invoke('rec:finish', id, opts),
    abort: (id) => ipcRenderer.invoke('rec:abort', id),
    onProgress: on('rec:progress'),
  },
  stream: {
    start: (cfg) => ipcRenderer.invoke('stream:start', cfg),
    chunk: (buf) => ipcRenderer.invoke('stream:chunk', buf),
    stop: () => ipcRenderer.invoke('stream:stop'),
    onStatus: on('stream:status'),
  },
  overlay: {
    toggle: (displayId) => ipcRenderer.invoke('overlay:toggle', displayId),
    passthrough: (on) => ipcRenderer.invoke('overlay:passthrough', on),
    close: () => ipcRenderer.invoke('overlay:close'),
    onState: on('overlay:state'),
  },
  perms: {
    status: () => ipcRenderer.invoke('perm:status'),
    openScreenSettings: () => ipcRenderer.invoke('perm:openScreenSettings'),
  },
  onHotkey: on('hotkey'),
});
