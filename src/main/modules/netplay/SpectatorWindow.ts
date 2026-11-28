import type { NetState } from '@shared/net/lobby';
import { app, type BrowserWindow } from 'electron';

import { createWindow, showWindow } from '../../windows';

// Whether the lobby state calls for the spectator window.
export const wantsSpectatorWindow = (state: NetState): boolean =>
  state.spectating && state.role === 'guest' && state.phase === 'connected';

// The spectator's view of every board. It opens once a spectator is
// seated and closes when they stop watching; closing it by hand is how a
// spectator leaves.
export default class SpectatorWindow {
  private window: BrowserWindow | null = null;

  // Quitting closes every window; that is not the spectator leaving.
  private quitting = false;

  constructor(private readonly onClosedByUser: () => void) {
    app.on('before-quit', () => {
      this.quitting = true;
    });
  }

  get current(): BrowserWindow | null {
    return this.window && !this.window.isDestroyed() ? this.window : null;
  }

  sync = (state: NetState) => {
    if (wantsSpectatorWindow(state)) this.open();
    else this.close();
  };

  private open = () => {
    if (this.current) return;
    const window = createWindow({
      html: 'spectate.html',
      width: 1560,
      height: 960,
    });
    this.window = window;
    window.once('ready-to-show', () => showWindow(window, true));
    // Only a window still current was closed by the spectator; close()
    // lets go of it first.
    window.on('closed', () => {
      if (this.window !== window) return;
      this.window = null;
      if (!this.quitting) this.onClosedByUser();
    });
  };

  private close = () => {
    const window = this.current;
    this.window = null;
    window?.close();
  };
}
