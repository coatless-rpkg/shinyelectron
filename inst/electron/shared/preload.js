// Secure IPC bridge for the shell's own pages
const { contextBridge, ipcRenderer } = require('electron');

// Only the shell's own pages, which load from disk, get the bridge.
if (location.protocol === 'file:') {
  contextBridge.exposeInMainWorld('lifecycle', {
    onStatus: (callback) => {
      ipcRenderer.on('lifecycle-status', (_event, data) => callback(data));
    },
    retry: () => ipcRenderer.send('lifecycle-action', { type: 'retry' }),
    quit: () => ipcRenderer.send('lifecycle-action', { type: 'quit' }),
    install: (data) => ipcRenderer.send('lifecycle-action', { type: 'install', ...data }),
    skipInstall: () => ipcRenderer.send('lifecycle-action', { type: 'skip_install' }),
    selectRuntime: (data) => ipcRenderer.send('lifecycle-action', { type: 'select_runtime', ...data }),
    selectApp: (appId) => ipcRenderer.send('lifecycle-action', { type: 'select_app', appId }),
    backToLauncher: () => ipcRenderer.send('lifecycle-action', { type: 'back_to_launcher' })
  });

  // Readings only come in; nothing goes back, and the callback gets the view,
  // not the IPC event.
  contextBridge.exposeInMainWorld('usage', {
    onReading: (callback) => {
      ipcRenderer.on('usage-reading', (_event, view) => callback(view));
    }
  });
}
