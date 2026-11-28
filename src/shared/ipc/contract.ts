import type { CardFacts } from '../cardQuery';
import type { DebugInput, DebugSnapshot } from '../debug';
import type { MatChoice } from '../mat';
import type {
  CardView,
  CommanderMove,
  LibraryActivity,
  PlayerAction,
  PrivateLogEntry,
  PrivateView,
  PublicView,
  RevealRequest,
  SeenEntry,
  ShownToYou,
  UndoState,
} from '../game';
import type { MoxfieldSyncStatus } from '../moxfield';
import type { NetCommand, NetReport, NetState } from '../net/lobby';
import type { RollRequest } from '../net/protocol';
import type { OpponentState } from '../net/remoteViews';
import type { RevealTarget } from '../net/revealTargets';
import type { Settings, SettingsPatch } from '../settings';
import type { CardDataStatus } from '../types/cardData';
import type {
  AppRoute,
  BoardMenuCommand,
  HandCommand,
  PlayTestStatus,
  SavedGameOffer,
} from '../types/playTest';
import type {
  CurrentSetListReturn,
  SearchCardsByNameOptions,
  SearchCardsByNameRet,
  TokenSearchResult,
} from '../types/cards';
import type {
  CardNameResult,
  DeckCardEdit,
  DeckDetail,
  DeckImportReport,
  DeckPatch,
  DeckSummary,
  NewDeck,
  PrintingSummary,
} from '../types/decks';

// Only the keys exist at runtime (preload and main iterate them); the
// generic parameters carry the argument, result, and payload types.
interface Spec<T> {
  readonly type?: T;
}

const request = <Args extends unknown[] = [], Result = void>(): Spec<
  (...args: Args) => Result
> => ({});

const event = <Payload>(): Spec<Payload> => ({});

// Renderer -> main, via invoke/handle.
export const requests = {
  listDecks: request<[], DeckSummary[]>(),
  // Parses and resolves a pasted list without saving anything.
  previewDeckImport: request<[deckList: string], DeckImportReport>(),
  // Resolves to the new deck's id.
  createDeck: request<[deck: NewDeck], number>(),
  getDeck: request<[id: number], DeckDetail | null>(),
  updateDeck: request<[id: number, patch: DeckPatch], DeckDetail | null>(),
  editDeckCards: request<[id: number, edit: DeckCardEdit], DeckDetail | null>(),
  deleteDeck: request<[id: number], DeckSummary[]>(),
  // A local, editable deck with the same cards; resolves to its id.
  copyDeck: request<[id: number], number>(),
  // Syncs a Moxfield user's public decks (a username or profile link).
  // Resolves at once; progress and the result arrive as moxfieldSync.
  getMoxfieldSync: request<[], MoxfieldSyncStatus>(),
  syncMoxfield: request<[user: string], MoxfieldSyncStatus>(),
  cancelMoxfieldSync: request<[]>(),
  // Opens a synced deck's Moxfield page in the browser.
  openMoxfieldDeck: request<[id: number]>(),
  searchCardNames: request<[query: string], CardNameResult[]>(),
  // Every printing of the same card as the given printing.
  listPrintings: request<[printingId: string], PrintingSummary[]>(),
  searchCards: request<
    [options: SearchCardsByNameOptions],
    SearchCardsByNameRet[]
  >(),
  listSets: request<[], CurrentSetListReturn[]>(),
  startPlayTest: request<[deckId: number]>(),
  // A new game with the same deck and a fresh seed.
  restartPlayTest: request<[]>(),
  // Lets the app window start, show, and end a game on its own.
  getPlayTestStatus: request<[], PlayTestStatus>(),
  startSamplePlayTest: request<[]>(),
  closePlayTest: request<[]>(),
  // Main validates the action and pushes fresh views to both windows.
  dispatch: request<[action: PlayerAction]>(),
  // Board and hand fetch their view on load, so a reload restores it.
  getBoardView: request<[], PublicView | null>(),
  getHandView: request<[], PrivateView | null>(),
  // Commanders waiting for their owner to choose whether they return to
  // the command zone; answering yes is a moveCard dispatch.
  getCommanderPrompts: request<[], CommanderMove[]>(),
  dismissCommanderPrompt: request<[instanceId: string]>(),
  // Takes back or re-applies the local player's latest action.
  undo: request<[]>(),
  redo: request<[]>(),
  getUndoState: request<[], UndoState>(),
  // The library, top first. Only the private hand window may ask.
  getLibrary: request<[], CardView[]>(),
  // Tells the table what the player is doing in their library (never
  // which cards); null when the dialog closes. Board or hand only.
  setLibraryActivity: request<[activity: LibraryActivity | null]>(),
  // Opens a private dialog in whichever window shows the hand (the board
  // itself when the hand is docked). Board or hand only.
  openHandDialog: request<[command: HandCommand]>(),
  // The player's own look at the top of their library whenever the hand
  // shows: never game state or public, and off again in each new game.
  getLookAtTop: request<[], boolean>(),
  setLookAtTop: request<[on: boolean]>(),
  // Shows cards to one other player only; main reads the cards itself.
  // A search passes the action that moves its picks, which runs after.
  // The table hears who and how many, never which. Board or hand only.
  revealTo: request<[request: RevealRequest, then?: PlayerAction]>(),
  stopShowing: request<[]>(),
  // Who cards could be shown to; also pushed as revealTargets.
  getRevealTargets: request<[], RevealTarget[]>(),
  // Cards others showed this player, and the lines only they see. Only
  // the window that shows the hand may ask.
  getShownToYou: request<[], ShownToYou[]>(),
  dismissShown: request<[key: string | null]>(),
  getPrivateLog: request<[], PrivateLogEntry[]>(),
  // Other players' cards seen this game: those shown to the whole table,
  // which the board may have, and those shown to this player alone,
  // which only the window that shows the hand may ask for.
  getSeenList: request<[], SeenEntry[]>(),
  getSeenByYou: request<[], SeenEntry[]>(),
  // A saved game for the deck just opened; also pushed as savedGame.
  // Restoring replaces the local game; dismissing keeps the new one.
  // Board or hand only.
  getSavedGame: request<[], SavedGameOffer | null>(),
  restoreSavedGame: request<[]>(),
  dismissSavedGame: request<[]>(),
  // Every printing in the open main deck and commanders, so the board can
  // offer the deck's tokens. Board or hand only.
  getDeckPrintingIds: request<[], string[]>(),
  getCardDataStatus: request<[], CardDataStatus>(),
  // Starts a check-and-download; progress arrives as cardDataStatus.
  updateCardData: request<[], CardDataStatus>(),
  // Lobby actions; results and errors arrive as netState.
  getNetState: request<[], NetState>(),
  netHost: request<[]>(),
  // Relay: open a lobby, or take a seat in one by its code.
  netHostLobby: request<[]>(),
  // watch joins as a spectator, who sees every board and plays no game.
  netJoinLobby: request<[code: string, watch?: boolean]>(),
  // Host: a new invite for an empty guest seat.
  netInvite: request<[seat: number]>(),
  netAcceptReply: request<[seat: number, code: string]>(),
  // Host: removes the player (or pending invite) from a seat.
  netCloseSeat: request<[seat: number]>(),
  netJoin: request<[code: string, watch?: boolean]>(),
  netLeave: request<[]>(),
  netResend: request<[]>(),
  // The host rolls; the result shows up in the table log.
  netRoll: request<[request: RollRequest]>(),
  // Logs the end of the player's turn and tells whoever is up next.
  // Board only.
  endTurn: request<[]>(),
  // Only the hidden net window may call this.
  netReport: request<[report: NetReport]>(),
  getOpponentView: request<[], OpponentState>(),
  // The board's own permanent under the pointer, or null; the pod's
  // boards ring it. Board only.
  setPointer: request<[instanceId: string | null]>(),
  // Hands one of the player's permanents to another player in the pod,
  // or gives a borrowed one back to its owner.
  giveControl: request<[instanceId: string, to: string]>(),
  returnControl: request<[instanceId: string]>(),
  // Search data (rules text, colours, mana value) by printing id. Ids the
  // card database doesn't know are left out.
  getCardFacts: request<[ids: string[]], Record<string, CardFacts>>(),
  // Token printings by name, for creating tokens in a play test.
  searchTokens: request<[query: string], TokenSearchResult[]>(),
  // The tokens, emblems and designations each printing makes. Printings
  // that make none, or that the card database doesn't know, are left out.
  relatedTokens: request<
    [ids: string[]],
    Record<string, TokenSearchResult[]>
  >(),
  // App preferences. Main drops invalid keys and values from a patch, and
  // every window hears about the change as settingsChanged.
  // A shareable trace of the networked paths, plus any exception the
  // app hit. Every window may add a line; main keeps the buffer.
  getDebugLog: request<[], DebugSnapshot>(),
  clearDebugLog: request<[], DebugSnapshot>(),
  logDebug: request<[entry: DebugInput]>(),
  // The play area background: pick a file, or go back to bare table.
  // The chosen mat is remembered as a setting, so every window hears.
  chooseMatImage: request<[], MatChoice>(),
  clearMatImage: request<[]>(),
  // The same for the back of the player's cards, and a gallery to find
  // one in, opened in the browser.
  chooseCardBack: request<[], MatChoice>(),
  clearCardBack: request<[]>(),
  openCardBackGallery: request<[]>(),
  getSettings: request<[], Settings>(),
  updateSettings: request<[patch: SettingsPatch], Settings>(),
};

// Main -> renderer pushes. The preload exposes each as on<Name>(listener).
export const events = {
  boardView: event<PublicView>(),
  handView: event<PrivateView>(),
  cardDataStatus: event<CardDataStatus>(),
  moxfieldSync: event<MoxfieldSyncStatus>(),
  netState: event<NetState>(),
  netCommand: event<NetCommand>(),
  opponentView: event<OpponentState>(),
  commanderPrompts: event<CommanderMove[]>(),
  undoState: event<UndoState>(),
  // A new game replaced the old one; its library dialogs are stale.
  gameStarted: event<null>(),
  settingsChanged: event<Settings>(),
  playTestStatus: event<PlayTestStatus>(),
  // From the Game menu, to the board window.
  boardMenuCommand: event<BoardMenuCommand>(),
  // To the window that shows the hand.
  handCommand: event<HandCommand>(),
  // To the board and hand, whenever "always look at the top" changes.
  lookAtTop: event<boolean>(),
  revealTargets: event<RevealTarget[]>(),
  // Only to the window that shows the hand, never a shared board.
  shownToYou: event<ShownToYou[]>(),
  privateLog: event<PrivateLogEntry[]>(),
  // To the board only.
  seenList: event<SeenEntry[]>(),
  savedGame: event<SavedGameOffer | null>(),
  // Only to the window that shows the hand, never a shared board.
  seenByYou: event<SeenEntry[]>(),
  // To the app window.
  navigate: event<AppRoute>(),
  debugLog: event<DebugSnapshot>(),
};

type SpecType<S> = S extends Spec<infer T> ? T : never;
type RequestFn<C extends RequestChannel> = SpecType<(typeof requests)[C]>;

export type RequestChannel = keyof typeof requests;
export type RequestArgs<C extends RequestChannel> = Parameters<RequestFn<C>>;
export type RequestResult<C extends RequestChannel> = ReturnType<RequestFn<C>>;

export type EventChannel = keyof typeof events;
export type EventPayload<C extends EventChannel> = SpecType<(typeof events)[C]>;

export type EventListenerName<C extends EventChannel> = `on${Capitalize<C>}`;

export const eventListenerName = <C extends EventChannel>(
  channel: C
): EventListenerName<C> =>
  `on${channel.charAt(0).toUpperCase()}${channel.slice(1)}` as EventListenerName<C>;

export const requestChannels = Object.keys(requests) as RequestChannel[];
export const eventChannels = Object.keys(events) as EventChannel[];

// The whole surface the preload exposes as window.api.
export type Api = {
  [C in RequestChannel]: (...args: RequestArgs<C>) => Promise<RequestResult<C>>;
} & {
  [C in EventChannel as EventListenerName<C>]: (
    listener: (payload: EventPayload<C>) => void
  ) => () => void;
};
