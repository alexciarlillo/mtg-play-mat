import type { PublicView } from '@shared/game';
import type { OpponentState, RemotePeer } from '@shared/net/remoteViews';
import { defaultSettings } from '@shared/settings';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { ContextMenuProvider } from '../../ui/ContextMenuProvider';
import type { ViewStore } from '../play-test/viewStore';
import Spectate from './Spectate';

const viewOf = (playerId: string, name: string): PublicView => ({
  seq: 1,
  playerId,
  name,
  life: 20,
  counters: {},
  mulligans: 0,
  keptHand: true,
  zones: { battlefield: [], graveyard: [], exile: [], command: [] },
  handCount: 7,
  libraryCount: 53,
  commanderDamage: [],
  dummies: [],
});

const peerOf = (playerId: string, name: string, seat: number): RemotePeer => ({
  info: { playerId, name, appVersion: '1' },
  seat,
  view: viewOf(playerId, name),
  matId: null,
});

const stateOf = (peers: RemotePeer[]): OpponentState => ({
  seq: 1,
  selfSeat: 5,
  peers,
  log: [],
  turn: null,
  spectators: ['Carol'],
});

const storeOf = (state: OpponentState): ViewStore<OpponentState> => ({
  subscribe: () => () => {},
  getSnapshot: () => state,
});

const renderSpectate = (state: OpponentState) => {
  const netLeave = vi.fn(() => Promise.resolve());
  Object.assign(window, {
    api: {
      netLeave,
      getSettings: () => Promise.resolve(defaultSettings),
      onSettingsChanged: () => () => {},
      updateSettings: vi.fn(() => Promise.resolve(defaultSettings)),
    },
  });
  render(
    <ContextMenuProvider>
      <Spectate opponent={storeOf(state)} />
    </ContextMenuProvider>
  );
  return { netLeave };
};

describe('Spectate', () => {
  it('shows every player’s side of the table, read-only', async () => {
    renderSpectate(
      stateOf([peerOf('alice', 'Alice', 1), peerOf('bob', 'Bob', 2)])
    );
    await act(async () => {});
    const seats = screen.getAllByTestId('opponent-side');
    expect(seats.map((seat) => seat.dataset.playerName)).toEqual([
      'Alice',
      'Bob',
    ]);
    // Two players face each other, one above the other.
    expect(screen.getByTestId('spectator-seats').style.gridTemplateRows).toBe(
      'repeat(2, minmax(0, 1fr))'
    );
    const table = within(screen.getByTestId('table-log'));
    expect(table.getByTestId('table-spectators')).toHaveTextContent('Carol');
    expect(table.queryByRole('button', { name: 'Roll a d20' })).toBeNull();
  });

  it('puts a pod in a two by two grid', async () => {
    renderSpectate(
      stateOf([
        peerOf('alice', 'Alice', 1),
        peerOf('bob', 'Bob', 2),
        peerOf('dave', 'Dave', 3),
      ])
    );
    await act(async () => {});
    const grid = screen.getByTestId('spectator-seats');
    expect(grid.style.gridTemplateColumns).toBe('repeat(2, minmax(0, 1fr))');
    expect(grid.style.gridTemplateRows).toBe('repeat(2, minmax(0, 1fr))');
  });

  it('waits for players, and leaves on request', async () => {
    const { netLeave } = renderSpectate(stateOf([]));
    await act(async () => {});
    expect(screen.getByText(/Nobody is playing yet/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Stop watching' }));
    expect(netLeave).toHaveBeenCalled();
  });
});
