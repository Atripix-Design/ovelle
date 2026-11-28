import { app, BrowserWindow, ipcMain, safeStorage, shell } from 'electron'
import { workflowChannels } from '../contracts/workflow.js'
import { desktopHandoff } from './handoff.js'
import { createWorkflowService } from './workflow-service.js'
import { createSessionVault } from './session-vault.js'

/** Only the packaged renderer's current main frame may invoke native workflows. */
export function registerWorkflowHandlers(rendererURL:string,origin:string):()=>boolean {
  let pending=0
  const track=async <T>(operation:()=>Promise<T>):Promise<T>=>{pending++;try{return await operation()}finally{pending--}}
  const service=createWorkflowService({origin,handoff:desktopHandoff,openApproval:url=>shell.openExternal(url),vault:createSessionVault(app.getPath('userData'),safeStorage,process.platform)})
  const trusted=(event:Electron.IpcMainInvokeEvent)=>{
    const window=BrowserWindow.fromWebContents(event.sender)
    if(!window || event.senderFrame!==event.sender.mainFrame || event.senderFrame.url.split(/[?#]/)[0]!==rendererURL.split(/[?#]/)[0])throw new Error('Untrusted workflow request')
  }
  ipcMain.handle(workflowChannels.signIn,async event=>{trusted(event);await track(()=>service.signIn());return service.status()})
  ipcMain.handle(workflowChannels.signOut,async event=>{trusted(event);return track(()=>service.signOut())})
  ipcMain.handle(workflowChannels.status,event=>{trusted(event);return service.status()})
  ipcMain.handle(workflowChannels.request,(event,input:unknown)=>{trusted(event);return track(()=>service.request(input))})
  return ()=>pending>0
}
