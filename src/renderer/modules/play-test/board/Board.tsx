import {
  type CardView,
  MAX_DUMMIES,
  type PrivateView,
  type PublicView,
} from '@shared/game';
import { FEATURE_DICE, MAX_DIE_SIDES } from '@shared/net/protocol';
import type { OpponentState } from '@shared/net/remoteViews';
import type { TokenSearchResult } from '@shared/types/cards';
import type { BoardMenuCommand } from '@shared/types/playTest';
import classNames from 'classnames';
import {
  type MouseEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';

import useSettings from '../../../hooks/useSettings';
import { CardBackProvider } from '../../../ui/CardBackProvider';
import { cardWidths } from '../../../ui/cardSizes';
import { useContextMenu } from '../../../ui/ContextMenuProvider';
import FloatingPanel from '../../../ui/FloatingPanel';
import { ConfirmDialog, NumberPrompt, RestartDialog } from '../common/Dialogs';
import LibraryPositionPrompt from '../common/LibraryPositionPrompt';
import ShortcutHelp from '../common/ShortcutHelp';
import {
  type LibraryDialog,
  useGameShortcuts,
} from '../common/useGameShortcuts';
import { useRevealTargets, useSeenList } from '../common/targetedReveal';
import { useUndoState } from '../common/useUndoState';
import { dispatch, redo, undo, useView, type ViewStore } from '../viewStore';
import AttachDialog from './AttachDialog';
import { useRelatedTokens } from '../common/relatedTokens';
import BattlefieldCard from './BattlefieldCard';
import type { CardStateDialog } from './battlefieldMenu';
import BulkMoveDialog from './BulkMoveDialog';
import CommanderPrompt from './CommanderPrompt';
import {
  commanderSources,
  damageRowsFor,
  hasCommanders,
  useCommanderPrompts,
  visibleCommanders,
} from './commanders';
import { CommanderDamageTaken, DummyOpponents } from './CommanderTracker';
import CommandZone from './CommandZone';
import SideboardCount from './SideboardCount';
import CounterDialog from './CounterDialog';
import HandTray from './HandTray';
import Library from './Library';
import { fieldBounds, FULL_PANEL_WIDTH, stackOrder } from './layout';
import LifeCounter from './LifeCounter';
import MarqueeBox from './MarqueeBox';
import OpponentsRow from './OpponentsRow';
import PlayMat, { MatBackdrop } from './PlayMat';
import {
  controlTargets,
  opponentCommanders,
  ownerLabel,
  ownerLabels,
  requestRoll,
  seatOrder,
} from './pod';
import PlayerCounters from './PlayerCounters';
import RevealPanel from './RevealPanel';
import RevealTopDialog from './RevealTopDialog';
import SavedGamePrompt from './SavedGamePrompt';
import ShowingBadge from './ShowingBadge';
import ScaledField from './ScaledField';
import { SelectionContext, SelectionStore } from './selection';
import TableLog from './TableLog';
import { AbilitiesDialog, PowerToughnessDialog } from './CardStateDialogs';
import { designationMenu } from './designations';
import TokenDialog from './TokenDialog';
import { EndTurnButton, TurnBanner } from './EndTurn';
import TurnPanel from './TurnPanel';
import { useMarquee } from './useMarquee';
import useSavedGame from './useSavedGame';
import ZoneBrowser from './ZoneBrowser';
import ZonePile from './ZonePile';

const noOpponent: ViewStore<OpponentState> = {
  subscribe: () => () => {},
  getSnapshot: () => null,
};

type Dialog =
  | 'help'
  | 'drawMany'
  | 'mill'
  | 'exileTop'
  | 'bulkMove'
  | 'libraryToGraveyard'
  | 'libraryToExile'
  | 'setLife'
  | 'restart'
  | 'graveyard'
  | 'exile'
  | 'token'
  | 'rollDie'
  | 'revealTop';

// Dialogs about one permanent, opened from its menu.
type CardDialog = {
  kind: 'counter' | 'exileCounter' | 'attach' | 'libraryPosition';
  card: CardView;
};

const dummyName = (view: PublicView) => {
  const names = new Set(view.dummies.map((d) => d.name));
  let n = 1;
  while (names.has(`Opponent ${n}`)) n += 1;
  return `Opponent ${n}`;
};

// Asked first, as it moves a whole library at once.
const LibraryToDialog = ({
  playerId,
  count,
  to,
  onClose,
}: {
  playerId: string;
  count: number;
  to: 'graveyard' | 'exile';
  onClose(): void;
}) => {
  const where = to === 'graveyard' ? 'into your graveyard' : 'into exile';
  const cards = count === 1 ? 'the only card' : `all ${count} cards`;
  return (
    <ConfirmDialog
      title={to === 'graveyard' ? 'Mill your library?' : 'Exile your library?'}
      message={`Puts ${cards} of your library ${where}, in order.`}
      confirmLabel={to === 'graveyard' ? 'Mill library' : 'Exile library'}
      onConfirm={() =>
        dispatch({ type: 'moveAll', playerId, from: 'library', to })
      }
      onClose={onClose}
    />
  );
};

interface Props {
  store: ViewStore<PublicView>;
  opponent?: ViewStore<OpponentState>;
  // Given in single-window mode, where the board also hosts the hand.
  hand?: ViewStore<PrivateView>;
}

// Only a window that holds the hand may show the library, so the hand
// window opens these, or the tray when docked.
const openLibraryDialog = (dialog: LibraryDialog) => {
  window.api.openHandDialog(dialog).catch((err: unknown) => {
    console.error('[play-test] failed to open a library dialog', err);
  });
};

const NONE: TokenSearchResult[] = [];

const Board = ({ store, opponent, hand }: Props) => {
  const view = useView(store);
  // One request for the whole field; each card's menu reads the cache.
  const tokensOf = useRelatedTokens(
    view?.zones.battlefield.flatMap((card) =>
      card.ref ? [card.ref.id] : []
    ) ?? []
  );
  const remote = useView(opponent ?? noOpponent);
  const menu = useContextMenu();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [cardDialog, setCardDialog] = useState<CardDialog | null>(null);
  const close = useCallback(() => setDialog(null), []);
  const closeCardDialog = useCallback(() => setCardDialog(null), []);
  const onAddCounter = useCallback(
    (card: CardView) => setCardDialog({ kind: 'counter', card }),
    []
  );
  const onZoneCounter = useCallback(
    (card: CardView, exile: boolean) =>
      setCardDialog({ kind: exile ? 'exileCounter' : 'counter', card }),
    []
  );
  const [stateDialog, setStateDialog] = useState<{
    kind: CardStateDialog;
    cards: CardView[];
  } | null>(null);
  const closeStateDialog = useCallback(() => setStateDialog(null), []);
  const onCardState = useCallback(
    (cards: CardView[], kind: CardStateDialog) =>
      setStateDialog({ kind, cards }),
    []
  );
  const onAttach = useCallback(
    (card: CardView) => setCardDialog({ kind: 'attach', card }),
    []
  );
  const onPutInLibrary = useCallback(
    (card: CardView) => setCardDialog({ kind: 'libraryPosition', card }),
    []
  );
  const toggleHelp = useCallback(
    () => setDialog((open) => (open === 'help' ? null : 'help')),
    []
  );

  const [selection] = useState(() => new SelectionStore());
  const marquee = useMarquee(selection);
  // Every view the store accepts, not just the ones React renders, so a
  // card that leaves and comes back in between is still dropped.
  useEffect(() => {
    const sync = () => {
      const current = store.getSnapshot();
      selection.sync(current ? current.zones.battlefield : []);
    };
    sync();
    return store.subscribe(sync);
  }, [store, selection]);

  // Instance ids repeat from game to game, and a game may start with
  // permanents already out.
  useEffect(
    () => window.api.onGameStarted(() => selection.clear()),
    [selection]
  );

  // Esc closes a dialog or menu first, and clears the selection after.
  // Whatever else took the key, such as a put-back pick, keeps it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (document.querySelector('[role="dialog"], [role="menu"]')) return;
      selection.clear();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selection]);

  const prompts = useCommanderPrompts();
  const savedGame = useSavedGame();
  const {
    settings,
    loaded: settingsLoaded,
    update: updateSettings,
  } = useSettings();
  const { turnTracking } = settings;
  const { canUndo, canRedo } = useUndoState();
  // A dialog open in the docked hand holds the game keys, as on the board.
  const [handBusy, setHandBusy] = useState(false);

  useGameShortcuts(view, {
    enabled:
      dialog === null &&
      cardDialog === null &&
      stateDialog === null &&
      prompts.length === 0 &&
      savedGame === null &&
      !handBusy,
    onHelp: toggleHelp,
    onRestart: () => setDialog('restart'),
    onLibraryDialog: openLibraryDialog,
    turnTracking,
  });

  const playerId = view?.playerId;
  const canAddDummy = view !== null && view.dummies.length < MAX_DUMMIES;
  const addDummy = () => {
    if (view && canAddDummy) {
      dispatch({
        type: 'addDummy',
        playerId: view.playerId,
        name: dummyName(view),
      });
    }
  };

  // Subscribed once; each command runs against the latest render.
  const onMenuCommand = useRef((_command: BoardMenuCommand) => {});
  useEffect(() => {
    onMenuCommand.current = (command) => {
      if (command === 'addDummy') addDummy();
      else setDialog(command);
    };
  });
  useEffect(
    () =>
      window.api.onBoardMenuCommand((command) => {
        onMenuCommand.current(command);
      }),
    []
  );

  const handleContextMenu = (e: MouseEvent) => {
    e.preventDefault();
    const inDialog = (e.target as Element).closest('[role="dialog"]');
    if (!playerId || inDialog) return;
    menu.open({
      specs: [
        { title: 'Create token…', action: () => setDialog('token') },
        {
          title: 'Draw a card',
          action: () => dispatch({ type: 'draw', playerId, count: 1 }),
        },
        { title: 'Draw N…', action: () => setDialog('drawMany') },
        { title: 'Mill N…', action: () => setDialog('mill') },
        {
          title: 'Move permanents…',
          action:
            (view?.zones.battlefield.length ?? 0) > 0
              ? () => setDialog('bulkMove')
              : null,
        },
        {
          title: 'Untap all',
          action: () => dispatch({ type: 'untapAll', playerId }),
        },
        {
          title: 'Shuffle library',
          action: () => dispatch({ type: 'shuffle', playerId }),
        },
        ...(canAddDummy
          ? [{ title: 'Add placeholder opponent', action: addDummy }]
          : []),
        { title: 'Undo', action: canUndo ? undo : null },
        { title: 'Redo', action: canRedo ? redo : null },
        { title: 'Restart game…', action: () => setDialog('restart') },
        { title: 'Keyboard shortcuts', action: () => setDialog('help') },
        ...designationMenu(playerId),
      ],
      x: e.pageX,
      y: e.pageY,
    });
  };

  const peers = remote ? seatOrder(remote.peers, remote.selfSeat) : [];
  const log = remote?.log ?? [];
  const giveTo = controlTargets(peers);
  const revealTargets = useRevealTargets();
  const seen = useSeenList();
  const owners = ownerLabels(peers, playerId);
  const names: Record<string, string> = {
    ...Object.fromEntries(peers.map(({ info }) => [info.playerId, info.name])),
    ...(view && { [view.playerId]: view.name }),
  };
  const ownerNameOf = (card: CardView) =>
    peers.find((peer) => peer.info.playerId === card.owner)?.info.name;
  // With an opponent the board splits in two and the own panel compacts.
  // Three or four players put every opponent in one row across the top.
  const duel = peers.length > 0;
  const commanderGame = view !== null && hasCommanders(view);
  const damageSources = opponentCommanders(peers);
  const damageRows =
    view !== null &&
    damageRowsFor(damageSources, view.commanderDamage).length > 0;
  // The command zone needs room too, so piles shrink to one row for it.
  const compactPiles = duel || commanderGame;
  // The field fits every card the way an opponent's does, so a window
  // narrow enough to squeeze it scales the cards down instead of sliding
  // them out over the player panel.
  const bounds = fieldBounds(view ? view.zones.battlefield : []);
  const pileSize = compactPiles ? 'xs' : 'sm';
  const backs = {
    ...Object.fromEntries(
      peers.map((peer) => [peer.info.playerId, peer.backId])
    ),
    ...(playerId && { [playerId]: settings.cardBack }),
  };

  return (
    <CardBackProvider backs={backs}>
      <div className="h-screen w-screen overflow-hidden bg-neutral-400 flex flex-col">
        {/* The docked hand sits below, so opponents and the field share
          what is left and the table panel stays above the tray. */}
        <div className="flex min-h-0 flex-1 flex-col">
          {duel && settingsLoaded && (
            <OpponentsRow
              peers={peers}
              height={settings.opponentRow}
              onHeightChange={(opponentRow) => {
                updateSettings({ opponentRow }).catch((err: unknown) =>
                  console.error('[play-test] could not save opponents row', err)
                );
              }}
              showTurn={turnTracking}
              upNow={turnTracking ? null : (remote?.turn?.to ?? null)}
              owners={owners}
              selfId={playerId}
              names={names}
              log={log}
              logOpen={settings.seatLog}
              onLogOpenChange={(seatLog) => {
                updateSettings({ seatLog }).catch((err: unknown) =>
                  console.error('[play-test] could not save seat log', err)
                );
              }}
            />
          )}
          <div
            className="flex flex-1 min-h-0"
            onContextMenu={handleContextMenu}
          >
            <div
              data-testid="battlefield-area"
              className={classNames(
                'relative flex-1 h-full px-8',
                duel ? 'py-3' : 'py-6'
              )}
              {...marquee.handlers}
            >
              {view && (
                <RevealPanel
                  reveal={view.revealed}
                  onHide={() =>
                    dispatch({ type: 'hideReveal', playerId: view.playerId })
                  }
                />
              )}
              <TurnBanner turn={remote?.turn} selfId={playerId} />
              {view && (
                <ShowingBadge
                  name={view.name}
                  showing={view.showing}
                  selfId={playerId}
                  names={names}
                />
              )}
              {/* Over the field, not in the player panel, which is full in
              a commander pod; it waits for settings so it doesn't jump. */}
              {settingsLoaded && (
                <FloatingPanel
                  title="Table"
                  testId="table-panel"
                  className="w-72"
                  placement={settings.tablePanel}
                  onPlacementChange={(tablePanel) => {
                    updateSettings({ tablePanel }).catch((err: unknown) =>
                      console.error('[play-test] could not save panel', err)
                    );
                  }}
                >
                  <TableLog
                    log={log}
                    seen={seen}
                    spectators={remote?.spectators}
                    onCustomDie={() => setDialog('rollDie')}
                    planarDie={
                      remote?.hostFeatures === undefined ||
                      (remote.hostFeatures?.includes(FEATURE_DICE) ?? false)
                    }
                  />
                </FloatingPanel>
              )}
              {/* Positions are relative to this box, in logical field units. */}
              <ScaledField
                testId="battlefield"
                fitWidth={bounds.width}
                offsetX={bounds.offsetX}
                backdrop={<MatBackdrop id={settings.matImage} />}
              >
                {(scale) => (
                  <>
                    {/* First, so every card is drawn over it. */}
                    <PlayMat id={settings.matImage} />
                    <SelectionContext value={selection}>
                      {view &&
                        stackOrder(view.zones.battlefield).map((card) => (
                          <BattlefieldCard
                            key={card.instanceId}
                            card={card}
                            scale={scale}
                            offsetX={bounds.offsetX}
                            onAddCounter={onAddCounter}
                            onCardState={onCardState}
                            onAttach={onAttach}
                            onPutInLibrary={onPutInLibrary}
                            giveTo={giveTo}
                            revealTargets={revealTargets}
                            ownerName={ownerNameOf(card)}
                            owner={ownerLabel(card, view.playerId, owners)}
                            tokens={card.ref ? tokensOf(card.ref.id) : NONE}
                          />
                        ))}
                    </SelectionContext>
                  </>
                )}
              </ScaledField>
              <MarqueeBox store={marquee.box} />
            </div>

            <aside
              style={{ width: FULL_PANEL_WIDTH }}
              className="h-full shrink-0 bg-slate-800 text-slate-100 flex flex-col"
            >
              <div
                className={classNames(
                  'scroll-visible min-h-0 flex-1 overflow-y-auto flex flex-col p-3',
                  duel ? 'gap-2' : 'gap-3'
                )}
              >
                {view && (
                  <>
                    <LifeCounter
                      playerId={view.playerId}
                      life={view.life}
                      compact={duel}
                      onSetLife={() => setDialog('setLife')}
                    />
                    <PlayerCounters
                      counters={view.counters}
                      playerId={view.playerId}
                    />
                    {turnTracking ? (
                      <TurnPanel view={view} compact={duel} />
                    ) : (
                      <EndTurnButton
                        yourTurn={remote?.turn?.to === view.playerId}
                      />
                    )}
                    {!view.keptHand && (
                      <div
                        data-testid="mulligan-status"
                        className="rounded bg-amber-200 px-2 py-1 text-center text-sm font-semibold text-slate-900"
                      >
                        Choosing opening hand · Mulligans {view.mulligans}
                      </div>
                    )}
                    <div
                      className={classNames(
                        'grid gap-x-2',
                        compactPiles
                          ? 'grid-cols-4 gap-y-1'
                          : 'grid-cols-2 gap-y-3'
                      )}
                    >
                      <Library
                        playerId={view.playerId}
                        count={view.libraryCount}
                        size={pileSize}
                        activity={view.libraryActivity}
                        topCard={view.topCard}
                        onDrawMany={() => setDialog('drawMany')}
                        onMill={() => setDialog('mill')}
                        onExileTop={() => setDialog('exileTop')}
                        onLibraryTo={(to) =>
                          setDialog(
                            to === 'graveyard'
                              ? 'libraryToGraveyard'
                              : 'libraryToExile'
                          )
                        }
                        onRevealTop={() => setDialog('revealTop')}
                        revealTargets={revealTargets}
                      />
                      <div
                        data-testid="hand-count"
                        data-drop-zone="hand"
                        data-count={view.handCount}
                        className="flex flex-col items-center gap-1"
                      >
                        <div
                          className={classNames(
                            'aspect-card rounded-lg border-2 border-dashed border-slate-500',
                            'flex items-center justify-center font-bold tabular-nums',
                            compactPiles ? 'text-2xl' : 'text-4xl',
                            cardWidths[pileSize]
                          )}
                        >
                          {view.handCount}
                        </div>
                        <div className="text-sm font-medium">Hand</div>
                      </div>
                      <ZonePile
                        zone="graveyard"
                        label="Graveyard"
                        cards={view.zones.graveyard}
                        size={pileSize}
                        onOpen={() => setDialog('graveyard')}
                        onCounter={onZoneCounter}
                      />
                      <ZonePile
                        zone="exile"
                        label="Exile"
                        cards={view.zones.exile}
                        size={pileSize}
                        onOpen={() => setDialog('exile')}
                        onCounter={onZoneCounter}
                      />
                      <SideboardCount
                        count={view.sideboardCount}
                        testId="sideboard-count"
                      />
                      {commanderGame && (
                        <CommandZone view={view} size={duel ? 'xs' : 'sm'} />
                      )}
                    </div>
                    <DummyOpponents
                      playerId={view.playerId}
                      dummies={view.dummies}
                      commanders={commanderSources(visibleCommanders(view))}
                    />
                  </>
                )}
              </div>
              {/* Pinned below the scrolling column: lethal commander damage
                has to stay in sight however little board a docked hand
                leaves. Half the panel at most, so the rest keeps room. */}
              {view && damageRows && (
                <div className="scroll-visible max-h-[50%] shrink-0 overflow-y-auto border-t border-slate-600 px-3 py-2">
                  <CommanderDamageTaken
                    playerId={view.playerId}
                    sources={damageSources}
                    taken={view.commanderDamage}
                  />
                </div>
              )}
            </aside>
          </div>
        </div>
        {hand && settingsLoaded && (
          <HandTray
            store={hand}
            placement={settings.handTray}
            onPlacementChange={(handTray) => {
              updateSettings({ handTray }).catch((err: unknown) =>
                console.error('[play-test] could not save hand tray', err)
              );
            }}
            onBusyChange={setHandBusy}
          />
        )}

        {view && dialog === 'graveyard' && (
          <ZoneBrowser
            title="Graveyard"
            zone="graveyard"
            cards={view.zones.graveyard}
            onClose={close}
            onCounter={onZoneCounter}
          />
        )}
        {view && dialog === 'exile' && (
          <ZoneBrowser
            title="Exile"
            zone="exile"
            cards={view.zones.exile}
            onClose={close}
            onCounter={onZoneCounter}
          />
        )}
        {view && dialog === 'drawMany' && (
          <NumberPrompt
            title="Draw cards"
            label="How many?"
            initial={1}
            min={1}
            max={Math.max(1, view.libraryCount)}
            onSubmit={(count) =>
              dispatch({ type: 'draw', playerId: view.playerId, count })
            }
            onClose={close}
          />
        )}
        {view && dialog === 'revealTop' && (
          <RevealTopDialog
            playerId={view.playerId}
            libraryCount={view.libraryCount}
            targets={revealTargets}
            onClose={close}
          />
        )}
        {view && dialog === 'mill' && (
          <NumberPrompt
            title="Mill cards"
            label="How many from the top?"
            initial={1}
            min={1}
            max={Math.max(1, view.libraryCount)}
            onSubmit={(count) =>
              dispatch({ type: 'mill', playerId: view.playerId, count })
            }
            onClose={close}
          />
        )}
        {view && dialog === 'exileTop' && (
          <NumberPrompt
            title="Exile cards"
            label="How many from the top?"
            initial={1}
            min={1}
            max={Math.max(1, view.libraryCount)}
            onSubmit={(count) =>
              dispatch({
                type: 'mill',
                playerId: view.playerId,
                count,
                to: 'exile',
              })
            }
            onClose={close}
          />
        )}
        {view &&
          (dialog === 'libraryToGraveyard' || dialog === 'libraryToExile') && (
            <LibraryToDialog
              playerId={view.playerId}
              count={view.libraryCount}
              to={dialog === 'libraryToGraveyard' ? 'graveyard' : 'exile'}
              onClose={close}
            />
          )}
        {view && dialog === 'bulkMove' && (
          <BulkMoveDialog
            playerId={view.playerId}
            battlefield={view.zones.battlefield}
            onClose={close}
          />
        )}
        {view && dialog === 'setLife' && (
          <NumberPrompt
            title="Set life"
            label="Life total"
            initial={view.life}
            min={-999}
            max={9999}
            onSubmit={(life) =>
              dispatch({ type: 'setLife', playerId: view.playerId, life })
            }
            onClose={close}
          />
        )}
        {dialog === 'restart' && <RestartDialog onClose={close} />}
        {dialog === 'help' && <ShortcutHelp onClose={close} />}
        {dialog === 'rollDie' && (
          <NumberPrompt
            title="Roll a die"
            label="Sides"
            initial={100}
            min={2}
            max={MAX_DIE_SIDES}
            onSubmit={(sides) => requestRoll({ type: 'die', sides })}
            onClose={close}
          />
        )}
        {prompts[0] && (
          <CommanderPrompt key={prompts[0].instanceId} prompt={prompts[0]} />
        )}
        {savedGame && <SavedGamePrompt offer={savedGame} />}
        {view && dialog === 'token' && (
          <TokenDialog
            playerId={view.playerId}
            docked={hand !== undefined}
            onClose={close}
          />
        )}
        {stateDialog?.kind === 'pt' && (
          <PowerToughnessDialog
            cards={stateDialog.cards}
            onClose={closeStateDialog}
          />
        )}
        {stateDialog?.kind === 'abilities' && (
          <AbilitiesDialog
            cards={stateDialog.cards}
            onClose={closeStateDialog}
          />
        )}
        {(cardDialog?.kind === 'counter' ||
          cardDialog?.kind === 'exileCounter') && (
          <CounterDialog
            card={cardDialog.card}
            exile={cardDialog.kind === 'exileCounter'}
            onClose={closeCardDialog}
          />
        )}
        {view && cardDialog?.kind === 'libraryPosition' && (
          <LibraryPositionPrompt
            card={cardDialog.card}
            libraryCount={view.libraryCount}
            onClose={closeCardDialog}
          />
        )}
        {view && cardDialog?.kind === 'attach' && (
          <AttachDialog
            card={cardDialog.card}
            battlefield={view.zones.battlefield}
            onClose={closeCardDialog}
          />
        )}
      </div>
    </CardBackProvider>
  );
};

export default Board;
