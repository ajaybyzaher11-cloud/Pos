const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktopConfig', {
  getConfig: () => ipcRenderer.invoke('desktop:get-config'),
  saveConfig: (payload) => ipcRenderer.invoke('desktop:save-config', payload),
  closeSettings: () => ipcRenderer.invoke('desktop:close-settings'),
  openDataFolder: () => ipcRenderer.invoke('desktop:open-data-folder'),
});
