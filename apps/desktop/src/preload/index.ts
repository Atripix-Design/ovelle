import { contextBridge, ipcRenderer } from 'electron';
import { downloadChannels } from '../contracts/downloads.js';
import { demoAuthQuery, demoChannels, workflowChannels } from '../contracts/workflow.js';
import { macFullScreenChanged } from '../contracts/window-chrome.js';

if (new URLSearchParams(location.search).get(demoAuthQuery) === '1') {
  contextBridge.exposeInMainWorld('ovelleDemoAuth', {
    authorize: (username: string) => ipcRenderer.invoke(demoChannels.authorize, username),
    cancel: () => ipcRenderer.invoke(demoChannels.cancel),
  });
} else {
  if (process.platform === 'darwin') {
    let fullScreen = false;
    const listeners = new Set<(active: boolean) => void>();
    ipcRenderer.on(macFullScreenChanged, (_event, active: boolean) => {
      fullScreen = active;
      for (const listener of listeners) listener(active);
    });
    contextBridge.exposeInMainWorld('ovelleWindowChrome', {
      onFullScreenChange: (listener: (active: boolean) => void) => {
        listeners.add(listener);
        listener(fullScreen);
        return () => { listeners.delete(listener); };
      },
    });
  }
  contextBridge.exposeInMainWorld('ovelleDownloads', {
    loadReleases: () => ipcRenderer.invoke(downloadChannels.releases),
    emailLink: (email: string) => ipcRenderer.invoke(downloadChannels.email, email),
  });
  contextBridge.exposeInMainWorld('ovelleWorkflow', {
    signIn: (intent?: 'create') => ipcRenderer.invoke(workflowChannels.signIn, intent),
    enterGuest: () => ipcRenderer.invoke(workflowChannels.enterGuest),
    signOut: () => ipcRenderer.invoke(workflowChannels.signOut),
    status: () => ipcRenderer.invoke(workflowChannels.status),
    request: (input: unknown) => ipcRenderer.invoke(workflowChannels.request, input),
  });
  contextBridge.exposeInMainWorld('ovelleDemo', {
    start: (details: unknown, playback: boolean) => ipcRenderer.invoke(demoChannels.start, details, playback),
    stop: () => ipcRenderer.invoke(demoChannels.stop),
    request: (input: unknown) => ipcRenderer.invoke(demoChannels.request, input),
  });
}
