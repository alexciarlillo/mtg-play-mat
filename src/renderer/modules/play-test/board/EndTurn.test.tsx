import type { TurnPass } from '@shared/net/remoteViews';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { EndTurnButton, TurnBanner } from './EndTurn';

const pass = (id: number, to = 'bob', by = 'alice'): TurnPass => ({
  id,
  by,
  byName: by === 'alice' ? 'Alice' : 'Bob',
  to,
});

afterEach(() => {
  vi.useRealTimers();
});

describe('EndTurnButton', () => {
  it('asks main to end the turn', () => {
    const endTurn = vi.fn(() => Promise.resolve());
    Object.assign(window, { api: { endTurn } });
    render(<EndTurnButton yourTurn={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'End turn' }));
    expect(endTurn).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('your-turn-chip')).toBeNull();
  });

  it('says when it is this player’s turn', () => {
    render(<EndTurnButton yourTurn />);
    expect(screen.getByTestId('your-turn-chip')).toHaveTextContent('Your turn');
  });
});

describe('TurnBanner', () => {
  it('announces a new pass to this player, then fades', () => {
    vi.useFakeTimers();
    const { rerender } = render(<TurnBanner turn={null} selfId="bob" />);
    expect(screen.queryByTestId('turn-banner')).toBeNull();

    rerender(<TurnBanner turn={pass(1)} selfId="bob" />);
    expect(screen.getByTestId('turn-banner')).toHaveTextContent(
      'Alice ended their turn'
    );

    // Other news from the table brings a new object for the same pass.
    act(() => vi.advanceTimersByTime(4000));
    rerender(<TurnBanner turn={{ ...pass(1) }} selfId="bob" />);
    act(() => vi.advanceTimersByTime(2000));
    expect(screen.queryByTestId('turn-banner')).toBeNull();
  });

  it('goes away on a click and comes back for the next pass', () => {
    const { rerender } = render(<TurnBanner turn={null} selfId="bob" />);
    rerender(<TurnBanner turn={pass(1)} selfId="bob" />);
    fireEvent.click(screen.getByTestId('turn-banner'));
    expect(screen.queryByTestId('turn-banner')).toBeNull();

    rerender(<TurnBanner turn={pass(2)} selfId="bob" />);
    expect(screen.getByTestId('turn-banner')).toBeInTheDocument();
  });

  it('stays quiet for a pass to someone else or one already made', () => {
    // The table is not known yet, then turns out to hold an old pass.
    const { rerender } = render(<TurnBanner turn={undefined} selfId="bob" />);
    rerender(<TurnBanner turn={pass(3)} selfId="bob" />);
    expect(screen.queryByTestId('turn-banner')).toBeNull();
    rerender(<TurnBanner turn={pass(4, 'carol')} selfId="bob" />);
    expect(screen.queryByTestId('turn-banner')).toBeNull();
  });
});
