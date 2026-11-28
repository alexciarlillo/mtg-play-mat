import type { CardView, PublicView } from '@shared/game';
import type { PeerInfo } from '@shared/net/protocol';
import type { TableEntry } from '@shared/net/remoteViews';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { ContextMenuProvider } from '../../../ui/ContextMenuProvider';
import { fieldBounds } from './layout';
import OpponentSide from './OpponentSide';
import { FLASH_MS } from './useValueFlash';

const peer: PeerInfo = {
  playerId: 'p2',
  name: 'Mira Castellan',
  appVersion: '0.0.0',
};

const card: CardView = {
  instanceId: 'p2:1',
  ref: {
    id: '409f9b88-f03e-40b6-9883-68c14c37c0de',
    name: 'Grizzly Bears',
    typeLine: 'Creature — Bear',
    faces: [{ name: 'Grizzly Bears', typeLine: 'Creature — Bear' }],
  },
  owner: 'p2',
  controller: 'p2',
  zone: 'battlefield',
  position: { x: 0, y: 0 },
  tapped: true,
  faceDown: false,
  faceIndex: 0,
  counters: {},
  isToken: false,
  attachedTo: null,
};

const view: PublicView = {
  seq: 1,
  playerId: 'p2',
  name: peer.name,
  life: 40,
  counters: {},
  mulligans: 0,
  keptHand: true,
  zones: { battlefield: [card], graveyard: [], exile: [], command: [] },
  handCount: 7,
  libraryCount: 53,
  commanderDamage: [],
  dummies: [],
};

const commander: CardView = {
  ...card,
  instanceId: 'p2:2',
  ref: {
    id: '9d5b2e2e-27f7-4f06-9b8a-2c3f2c5d1a11',
    name: 'Colossal Dreadmaw',
    typeLine: 'Creature \u2014 Dinosaur',
    faces: [
      { name: 'Colossal Dreadmaw', typeLine: 'Creature \u2014 Dinosaur' },
    ],
  },
  zone: 'command',
  position: null,
  tapped: false,
  isCommander: true,
};

const renderSide = (compact: boolean, own: PublicView = view) => {
  Object.assign(window, { api: { dispatch: vi.fn(() => Promise.resolve()) } });
  return render(
    <ContextMenuProvider>
      <OpponentSide peer={peer} view={own} seat={0} compact={compact} />
    </ContextMenuProvider>
  );
};

describe('OpponentSide', () => {
  it('shifts the field right by the turned card reserve', () => {
    renderSide(true);
    const { offsetX } = fieldBounds(view.zones.battlefield);
    expect(offsetX).toBeGreaterThan(0);
    expect(
      screen.getByTestId('opponent-battlefield').firstElementChild
    ).toHaveStyle({ transform: `translateX(${offsetX}px)` });
  });

  it('rings the permanent they are pointing at, and only that one', () => {
    const other = { ...card, instanceId: 'p2:9', position: { x: 200, y: 0 } };
    const own = {
      ...view,
      zones: { ...view.zones, battlefield: [card, other] },
    };
    const ui = (pointer: string | null) => (
      <ContextMenuProvider>
        <OpponentSide peer={peer} view={own} pointer={pointer} />
      </ContextMenuProvider>
    );
    const { rerender } = render(ui('p2:9'));
    const cards = screen.getAllByTestId('opponent-card');
    expect(cards.map((c) => c.dataset.pointed)).toEqual([undefined, 'true']);

    rerender(ui(null));
    expect(
      screen.queryAllByTestId('opponent-card').filter((c) => c.dataset.pointed)
    ).toEqual([]);
  });

  it('marks the seat that was handed the turn', () => {
    const ui = (upNow: boolean) => (
      <ContextMenuProvider>
        <OpponentSide peer={peer} view={view} upNow={upNow} />
      </ContextMenuProvider>
    );
    const { rerender } = render(ui(false));
    expect(screen.queryByTestId('opponent-turn-chip')).toBeNull();
    rerender(ui(true));
    expect(screen.getByTestId('opponent-turn-chip')).toHaveTextContent(
      'Their turn'
    );
    expect(screen.getByTestId('opponent-name')).toHaveTextContent(peer.name);
  });

  it('shows how many cards wait in the sideboard, and nothing else', () => {
    renderSide(false);
    expect(
      screen.queryByTestId('opponent-sideboard-count')
    ).not.toBeInTheDocument();
    cleanup();
    renderSide(false, { ...view, sideboardCount: 15 });
    expect(screen.getByTestId('opponent-sideboard-count')).toHaveTextContent(
      'Sideboard 15'
    );
  });

  it('pins a duel seat command zone below its scrolling column', () => {
    const withCommander: PublicView = {
      ...view,
      zones: { ...view.zones, command: [commander] },
    };
    const { unmount } = renderSide(false, withCommander);
    const pinned = screen.getByTestId('opponent-command').parentElement;
    expect(pinned?.className).toContain('shrink-0');
    const scroller = pinned?.previousElementSibling;
    expect(scroller?.className).toContain('overflow-y-auto');
    // Counts and life scroll; the command zone and its tax never do.
    expect(scroller).toContainElement(screen.getByTestId('opponent-library'));
    expect(scroller).toContainElement(screen.getByTestId('opponent-life'));

    // A pod keeps its counts and command zone in one scrolling column,
    // so no count can fall below a fold the seat cannot show.
    unmount();
    renderSide(true, withCommander);
    const inColumn = screen.getByTestId('opponent-command').parentElement;
    expect(inColumn).toContainElement(screen.getByTestId('opponent-library'));
  });

  it('flashes an opponent life total that just fell, then lets it fade', () => {
    vi.useFakeTimers();
    const { rerender } = renderSide(true);
    const life = () => screen.getByTestId('opponent-life');
    expect(life()).not.toHaveAttribute('data-flash');

    const hit = { ...view, life: view.life - 6 };
    const side = (own: PublicView) => (
      <ContextMenuProvider>
        <OpponentSide peer={peer} view={own} seat={0} compact />
      </ContextMenuProvider>
    );
    rerender(side(hit));
    expect(life()).toHaveAttribute('data-flash', 'down');
    expect(life().className).toContain('text-red-500');

    act(() => vi.advanceTimersByTime(FLASH_MS));
    expect(life()).not.toHaveAttribute('data-flash');
    // The way back is the slow one, so it reads as a fade.
    expect(life().className).toContain('duration-1000');

    rerender(side({ ...hit, life: hit.life + 3 }));
    expect(life()).toHaveAttribute('data-flash', 'up');
    vi.useRealTimers();
  });

  it('puts the seat log under the command zone, fed by that player alone', () => {
    const log: TableEntry[] = [
      {
        kind: 'action',
        id: 1,
        at: Date.now(),
        playerId: 'p2',
        playerName: peer.name,
        text: 'played Grizzly Bears',
      },
      {
        kind: 'action',
        id: 2,
        at: Date.now(),
        playerId: 'p3',
        playerName: 'Someone else',
        text: 'drew a card',
      },
    ];
    const onToggleLog = vi.fn();
    Object.assign(window, {
      api: { dispatch: vi.fn(() => Promise.resolve()) },
    });
    render(
      <ContextMenuProvider>
        <OpponentSide
          peer={peer}
          view={{ ...view, zones: { ...view.zones, command: [commander] } }}
          seat={0}
          log={log}
          logOpen
          onToggleLog={onToggleLog}
        />
      </ContextMenuProvider>
    );

    const entries = screen.getAllByTestId('seat-log-entry');
    expect(entries).toHaveLength(1);
    expect(entries[0]).toHaveTextContent('played Grizzly Bears');
    // Last in the panel, after the command zone it belongs under.
    const panel = screen.getByTestId('seat-log').parentElement;
    expect(panel?.lastElementChild).toBe(screen.getByTestId('seat-log'));
    expect(panel).toContainElement(screen.getByTestId('opponent-command'));

    fireEvent.click(screen.getByTestId('seat-log-toggle'));
    expect(onToggleLog).toHaveBeenCalled();
  });

  it("draws a peer's background under their cards, and folds it away", () => {
    const id = 'a'.repeat(64);
    const onToggleMat = vi.fn();
    Object.assign(window, {
      api: { dispatch: vi.fn(() => Promise.resolve()) },
    });
    const side = (matHidden: boolean) => (
      <ContextMenuProvider>
        <OpponentSide
          peer={peer}
          view={view}
          seat={0}
          matId={id}
          matHidden={matHidden}
          onToggleMat={onToggleMat}
        />
      </ContextMenuProvider>
    );
    const { rerender } = render(side(false));

    const drawn = screen.getByTestId('opponent-play-mat');
    expect(drawn).toHaveAttribute('data-mat', id);
    // Behind the cards, in the same field as them.
    const field = screen.getByTestId('opponent-battlefield');
    expect(field).toContainElement(drawn);
    expect(field.querySelector('[data-testid="opponent-play-mat"]')).toBe(
      field.querySelector('[data-testid]')
    );
    // The rest of the field gets the same art as a backdrop, outside the
    // scaled field so it fills the whole space.
    const backdrop = screen.getByTestId('opponent-play-mat-backdrop');
    expect(field).not.toContainElement(backdrop);
    expect(backdrop.firstElementChild).toHaveStyle({
      backgroundImage: `url("mat://${id}")`,
    });

    fireEvent.click(
      screen.getByRole('button', {
        name: `Hide ${peer.name}'s play area background`,
      })
    );
    expect(onToggleMat).toHaveBeenCalled();

    rerender(side(true));
    expect(screen.queryByTestId('opponent-play-mat')).toBeNull();
    expect(screen.queryByTestId('opponent-play-mat-backdrop')).toBeNull();
    expect(
      screen.getByRole('button', {
        name: `Show ${peer.name}'s play area background`,
      })
    ).toHaveAttribute('aria-pressed', 'true');
  });

  it('offers nothing to fold away for a player with no background', () => {
    renderSide(true);
    expect(screen.queryByTestId('opponent-mat-hide')).toBeNull();
    expect(screen.queryByTestId('opponent-play-mat')).toBeNull();
  });

  it('keeps the whole name in a pod', () => {
    renderSide(true);
    const name = screen.getByTestId('opponent-name');
    expect(name).toHaveTextContent('Mira Castellan');
    expect(name.className).not.toContain('truncate');
  });

  it('keeps a pod name clear of the hide button and the life total', () => {
    Object.assign(window, {
      api: { dispatch: vi.fn(() => Promise.resolve()) },
    });
    const { unmount } = render(
      <ContextMenuProvider>
        <OpponentSide
          peer={peer}
          view={view}
          compact
          onToggleHidden={vi.fn()}
        />
      </ContextMenuProvider>
    );
    // The name has the panel's width to itself, so a long surname wraps
    // on the space instead of breaking inside the word.
    const name = screen.getByTestId('opponent-name');
    const above = name.previousElementSibling as HTMLElement;
    expect(within(above).getByTestId('opponent-hide')).toBeInTheDocument();
    expect(within(above).getByTestId('opponent-life')).toBeInTheDocument();
    expect(name.parentElement?.className).toContain('flex-col');

    unmount();
    render(
      <ContextMenuProvider>
        <OpponentSide peer={peer} view={view} onToggleHidden={vi.fn()} />
      </ContextMenuProvider>
    );
    // A duel panel is wide enough to keep them on one line.
    const duel = screen.getByTestId('opponent-name')
      .parentElement as HTMLElement;
    expect(within(duel).getByTestId('opponent-life')).toBeInTheDocument();
    expect(within(duel).getByTestId('opponent-hide')).toBeInTheDocument();
  });

  it('drops the card-sized piles in a pod, keeping counts and browsing', () => {
    const { unmount } = renderSide(true);
    const graveyard = screen.getByTestId('opponent-graveyard');
    expect(graveyard.querySelector('.aspect-card')).toBeNull();
    expect(
      screen.getByRole('button', { name: "Browse opponent's graveyard" })
    ).toBeInTheDocument();
    expect(screen.getByTestId('opponent-library')).toHaveAttribute(
      'data-count',
      '53'
    );
    expect(screen.getByTestId('opponent-hand-count')).toHaveAttribute(
      'data-count',
      '7'
    );

    unmount();
    renderSide(false);
    expect(
      screen.getByTestId('opponent-graveyard').querySelector('.aspect-card')
    ).not.toBeNull();
  });

  it('names a top card played revealed in a pod, and shows it in a duel', () => {
    const showing = { ...view, topCard: card.ref! };
    const { unmount } = renderSide(true, showing);
    expect(screen.getByTestId('opponent-library-top-card')).toHaveTextContent(
      'Top: Grizzly Bears'
    );
    unmount();
    renderSide(false, showing);
    expect(
      within(screen.getByTestId('opponent-library-top-card')).getByTestId(
        'card'
      )
    ).toHaveAttribute('data-card-name', 'Grizzly Bears');
  });

  it('shows only the back without a revealed top card', () => {
    renderSide(false);
    expect(screen.queryByTestId('opponent-library-top-card')).toBeNull();
  });

  it('shows the command zone and its tax in a pod', () => {
    const commanderView: PublicView = {
      ...view,
      zones: { ...view.zones, command: [commander] },
    };
    renderSide(true, commanderView);
    const zone = screen.getByTestId('opponent-command');
    expect(zone).toHaveTextContent('Command zone');
    expect(within(zone).getByTestId('commander-tax')).toHaveTextContent(
      'Tax +0'
    );
  });

  it('leaves a pod seat unframed, with square corners', () => {
    const { unmount } = renderSide(true);
    const seat = screen.getByTestId('opponent-side').className;
    expect(seat).not.toContain('ring');
    expect(seat).not.toContain('rounded');
    expect(seat).toContain('overflow-hidden');
    unmount();
    renderSide(false);
    const duel = screen.getByTestId('opponent-side').className;
    expect(duel).not.toContain('ring');
    expect(duel).not.toContain('rounded');
  });
});
