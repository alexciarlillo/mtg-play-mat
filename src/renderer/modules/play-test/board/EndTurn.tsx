import type { TurnPass } from '@shared/net/remoteViews';
import { useEffect, useState } from 'react';

// How long the "your turn" banner stays up before it fades on its own.
const TURN_BANNER_MS = 6000;

const endTurn = () => {
  window.api.endTurn().catch((err: unknown) => {
    console.error('[play-test] could not end the turn', err);
  });
};

// The plain way to pass the turn, for a board without the turn panel.
export const EndTurnButton = ({ yourTurn }: { yourTurn: boolean }) => (
  <div className="flex items-center gap-2 rounded-lg bg-slate-900 px-2 py-1.5">
    {yourTurn && (
      <span
        data-testid="your-turn-chip"
        className="rounded bg-emerald-400 px-1.5 text-[11px] font-bold uppercase text-slate-900"
      >
        Your turn
      </span>
    )}
    <button
      type="button"
      data-testid="end-turn"
      title="Tell the table your turn is over"
      className="ml-auto rounded bg-emerald-700 px-3 py-1 text-sm font-semibold text-white hover:bg-emerald-600"
      onClick={endTurn}
    >
      End turn
    </button>
  </div>
);

// Says so when another player hands this one the turn. A pass already
// made when the board opened is old news, so only later ones show.
export const TurnBanner = ({
  turn,
  selfId,
}: {
  turn: TurnPass | null | undefined;
  selfId: string | undefined;
}) => {
  // Undefined until the board has its first look at the table.
  const [seenAtStart, setSeenAtStart] = useState<number | null>(null);
  if (seenAtStart === null && turn !== undefined) {
    setSeenAtStart(turn?.id ?? 0);
  }
  const [dismissed, setDismissed] = useState(0);
  const shown =
    turn &&
    seenAtStart !== null &&
    turn.to === selfId &&
    turn.by !== selfId &&
    turn.id > seenAtStart &&
    turn.id > dismissed
      ? turn
      : null;

  // Keyed on the pass, not the object: every push brings a new one.
  const shownId = shown?.id ?? null;
  useEffect(() => {
    if (shownId === null) return;
    const timer = setTimeout(() => setDismissed(shownId), TURN_BANNER_MS);
    return () => clearTimeout(timer);
  }, [shownId]);

  if (!shown) return null;
  return (
    <button
      type="button"
      data-testid="turn-banner"
      title="Dismiss"
      className="absolute left-1/2 top-4 z-40 -translate-x-1/2 rounded-xl bg-emerald-500 px-6 py-3 text-center text-slate-950 shadow-2xl ring-4 ring-emerald-200"
      onClick={() => setDismissed(shown.id)}
    >
      <div className="text-2xl font-black uppercase tracking-wide">
        Your turn
      </div>
      <div className="text-sm font-medium">{shown.byName} ended their turn</div>
    </button>
  );
};
