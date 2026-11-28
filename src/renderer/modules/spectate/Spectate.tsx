import type { OpponentState } from '@shared/net/remoteViews';
import { useState } from 'react';

import useSettings from '../../hooks/useSettings';
import { CardBackProvider } from '../../ui/CardBackProvider';
import FloatingPanel from '../../ui/FloatingPanel';
import OpponentSide from '../play-test/board/OpponentSide';
import { ownerLabels } from '../play-test/board/pod';
import TableLog from '../play-test/board/TableLog';
import { useView, type ViewStore } from '../play-test/viewStore';

const leave = () => {
  window.api.netLeave().catch((err: unknown) => {
    console.error('[spectate] could not leave the pod', err);
  });
};

const toggled = (list: string[], id: string) =>
  list.includes(id) ? list.filter((each) => each !== id) : [...list, id];

// Every player's side of the table at once, for someone who only
// watches. It is built from the same public views a player's board
// shows of its opponents, so nothing here is more than they see.
const Spectate = ({ opponent }: { opponent: ViewStore<OpponentState> }) => {
  const remote = useView(opponent);
  const { settings, loaded, update } = useSettings();
  const [hidden, setHidden] = useState<string[]>([]);
  const [matsOff, setMatsOff] = useState<string[]>([]);

  const peers = remote?.peers ?? [];
  const names = Object.fromEntries(
    peers.map(({ info }) => [info.playerId, info.name])
  );
  const owners = ownerLabels(peers, undefined);
  const backs = Object.fromEntries(
    peers.map((peer) => [peer.info.playerId, peer.backId])
  );
  // Two players face each other, one above the other; a pod sits in a
  // two by two grid.
  const columns = peers.length > 2 ? 2 : 1;
  const rows = Math.max(1, Math.ceil(peers.length / columns));
  const compact = peers.length > 2;
  const save = (patch: Parameters<typeof update>[0]) => {
    update(patch).catch((err: unknown) =>
      console.error('[spectate] could not save a setting', err)
    );
  };

  return (
    <CardBackProvider backs={backs}>
      <div className="flex h-screen w-screen flex-col overflow-hidden bg-slate-900">
        <header className="flex items-center gap-3 px-3 py-1.5 text-slate-100">
          <span
            data-testid="spectating-badge"
            className="rounded bg-sky-400 px-2 py-0.5 text-xs font-bold uppercase tracking-wide text-slate-950"
          >
            Watching
          </span>
          <span className="truncate text-sm text-slate-300">
            {peers.length > 0
              ? peers.map(({ info }) => info.name).join(' · ')
              : 'Waiting for the players…'}
          </span>
          <button
            type="button"
            className="ml-auto shrink-0 rounded bg-slate-700 px-3 py-1 text-sm font-semibold hover:bg-slate-600"
            onClick={leave}
          >
            Stop watching
          </button>
        </header>
        <div className="relative min-h-0 flex-1">
          {peers.length === 0 ? (
            <p className="p-6 text-slate-400">
              Nobody is playing yet. Boards show up here as players open their
              games.
            </p>
          ) : (
            <div
              data-testid="spectator-seats"
              className="grid h-full gap-3 p-1"
              style={{
                gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
                gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))`,
              }}
            >
              {peers.map((peer) => {
                const id = peer.info.playerId;
                return (
                  <div key={id} className="flex min-h-0 min-w-0">
                    <OpponentSide
                      peer={peer.info}
                      view={peer.view}
                      seat={peer.seat}
                      compact={compact}
                      showTurn={settings.turnTracking}
                      owners={owners}
                      names={names}
                      hidden={hidden.includes(id)}
                      pointer={peer.pointer ?? null}
                      upNow={remote?.turn?.to === id}
                      log={remote?.log ?? []}
                      logOpen={settings.seatLog}
                      matId={peer.matId}
                      matHidden={matsOff.includes(id)}
                      onToggleHidden={() =>
                        setHidden((list) => toggled(list, id))
                      }
                      onToggleLog={() => save({ seatLog: !settings.seatLog })}
                      onToggleMat={() =>
                        setMatsOff((list) => toggled(list, id))
                      }
                    />
                  </div>
                );
              })}
            </div>
          )}
          {loaded && (
            <FloatingPanel
              title="Table"
              testId="table-panel"
              className="w-72"
              placement={settings.tablePanel}
              onPlacementChange={(tablePanel) => save({ tablePanel })}
            >
              <TableLog
                log={remote?.log ?? []}
                spectators={remote?.spectators}
              />
            </FloatingPanel>
          )}
        </div>
      </div>
    </CardBackProvider>
  );
};

export default Spectate;
