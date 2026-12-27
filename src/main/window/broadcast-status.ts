import { BrowserWindow } from 'electron';
import type { IpcEventChannelMap } from '../../shared/types/ipc';

export function broadcastRendererEvent<K extends keyof IpcEventChannelMap>(
    channel: K,
    payload: IpcEventChannelMap[K]
): void {
    BrowserWindow.getAllWindows().forEach((windowRef) => {
        if (!windowRef || windowRef.isDestroyed()) return;
        windowRef.webContents.send(channel, payload);
    });
}

export function createStatusBroadcaster<K extends keyof IpcEventChannelMap>(
    channel: K
): (payload: IpcEventChannelMap[K]) => void {
    return (payload: IpcEventChannelMap[K]) => {
        broadcastRendererEvent(channel, payload);
    };
}
