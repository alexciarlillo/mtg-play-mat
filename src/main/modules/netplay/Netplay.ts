import { randomInt } from 'node:crypto';

import {
  type DebugSink,
  describeError,
  type ScopedLog,
  scopedLog,
} from '@shared/debug';
import {
  type ControlChange,
  type PlayerId,
  type PublicView,
  type ShowingView,
  startingLife,
} from '@shared/game';
import {
  CodeError,
  extractCode,
  parseJoinLink,
  parseLobbyLink,
  type SessionDescription,
  unpackDescription,
} from '@shared/net/codec';
import {
  guestSeats,
  idleNetState,
  type NetCommand,
  type NetConfig,
  type NetMode,
  type NetPhase,
  type NetReport,
  type NetState,
  parseNetReport,
  type SeatState,
  relaySeats,
} from '@shared/net/lobby';
import { normalizeLobbyCode } from '@shared/net/lobbyCode';
import {
  cleanLogText,
  encodeNetMessage,
  FEATURE_CONTROL,
  FEATURE_DICE,
  FEATURE_POINTER,
  FEATURE_REVEAL,
  FEATURE_SPECTATE,
  FEATURE_TURN,
  hasFeature,
  HOST_SEAT,
  localFeatures,
  MAX_MESSAGE_BYTES,
  MAX_SEATS,
  MAX_TABLE_SEATS,
  needsDiceFeature,
  type NetMessage,
  type NetPayload,
  type PeerInfo,
  parseNetMessage,
  parseRollRequest,
  planarFaces,
  PROTOCOL_VERSION,
  type RollRequest,
  type RevealChange,
  type RollResult,
  type RosterEntry,
  VersionError,
} from '@shared/net/protocol';
import { type RevealTarget, revealTargets } from '@shared/net/revealTargets';
import {
  type OpponentState,
  type RemotePeer,
  RemoteViews,
} from '@shared/net/remoteViews';
import type { DeckFormat } from '@shared/types/decks';

import type { RequestHandlers } from '../../ipc';
import {
  fakePeers,
  fakeRevealCards,
  MIRROR_SEAT,
  mirroredView,
} from './fakeOpponents';

// Where the peer connections actually live (a hidden renderer window).
export interface Transport {
  // Resolves false if the transport went away while starting.
  open(): Promise<boolean>;
  send(command: NetCommand): void;
  // Lets queued commands flush, then shuts the transport down; the next
  // open() starts a fresh one.
  retire(): void;
}

export interface NetplayDeps {
  // One per connection mode; a session uses whichever it started in.
  transports: Record<NetMode, Transport>;
  config: NetConfig;
  appVersion: string;
  profile(): { playerId: string; displayName: string };
  localView(): PublicView | null;
  // The local game's format, so fake opponents start on its life total.
  localFormat?(): DeckFormat;
  pushState(state: NetState): void;
  // Whether a relay server and key are configured.
  relayReady?(): boolean;
  pushOpponent(state: OpponentState): void;
  // The local player's play area background, ready to send: the id its
  // bytes hash to, and those bytes base64'd. Null for a bare table.
  localMat?(): Promise<{ id: string; data: string } | null>;
  // Keeps a peer's mat, and says whether it was worth keeping. The
  // bytes are only ever trusted once they hash to the id they came
  // under, which is the store's job.
  receiveMat?(id: string, data: string): Promise<boolean>;
  // The same pair for the back of the local player's cards.
  localBack?(): Promise<{ id: string; data: string } | null>;
  receiveBack?(id: string, data: string): Promise<boolean>;
  // A permanent changing hands, sent to this player by another.
  receiveControl?(
    from: PlayerId,
    fromName: string,
    change: ControlChange
  ): void;
  // Cards another player showed this one alone.
  receiveReveal?(from: PlayerId, fromName: string, change: RevealChange): void;
  // What this build announces it can do; tests stand in an older one.
  features?: readonly string[];
  // A player with a game open no longer has one here: they left, or
  // closed it. Whatever changed hands with them has to come home.
  peerGone?(playerId: PlayerId, name: string): void;
  // Every new session, and leaving: the table this player sat at is gone.
  tableReset?(): void;
  // Where the networked paths narrate themselves, for the debug log.
  log?: DebugSink;
  // How long the host waits for a channel after pasting a reply.
  connectTimeoutMs?: number;
  // An integer in [0, max).
  randomInt?(max: number): number;
}

type NetplayHandlers = Pick<
  RequestHandlers,
  | 'getNetState'
  | 'netHost'
  | 'netHostLobby'
  | 'netJoinLobby'
  | 'netInvite'
  | 'netAcceptReply'
  | 'netCloseSeat'
  | 'netJoin'
  | 'netLeave'
  | 'netResend'
  | 'netRoll'
  | 'endTurn'
  | 'netReport'
  | 'getOpponentView'
>;

// A guest link as the host keeps it.
interface Seat {
  seat: number;
  phase: SeatState['phase'];
  invite: string | null;
  open: boolean;
  // Bound by the first hello; every later message must be from them.
  playerId: PlayerId | null;
  // Their latest hello, public view and mat, verbatim, for players who
  // join later.
  hello: string | null;
  public: string | null;
  mat: string | null;
  back: string | null;
  // Their latest pointer, kept the same way; null while they point at
  // nothing.
  pointer: string | null;
  // Who said hello here, spectators included, who are no game's peers.
  info: PeerInfo | null;
  spectator: boolean;
  error: string | null;
  timer: ReturnType<typeof setTimeout> | null;
}

const TABLE_FULL =
  'The table already has four players. Join with Watch a game to ' +
  'follow along as a spectator.';

const NO_ROUTE =
  'Could not find a route between you. One of you is probably behind a ' +
  'restrictive network: try again on the same Wi-Fi, or over a VPN.';

const versionMismatch = (version: unknown) =>
  `Version mismatch: the other player's MTG Play Mat speaks protocol ` +
  `${JSON.stringify(version)}, this one speaks ${PROTOCOL_VERSION}. ` +
  'Both of you need the same version of the app.';

const describeCodeError = (err: unknown, fallback: string) =>
  err instanceof CodeError ? err.message : fallback;

// A kept message's sequence number; it parsed once already.
const seqOf = (raw: string): number => (JSON.parse(raw) as { seq: number }).seq;

const emptySeat = (seat: number): Seat => ({
  seat,
  phase: 'empty',
  invite: null,
  open: false,
  playerId: null,
  hello: null,
  public: null,
  mat: null,
  back: null,
  pointer: null,
  info: null,
  spectator: false,
  error: null,
  timer: null,
});

const roll = (
  request: RollRequest,
  random: (max: number) => number
): RollResult => {
  switch (request.type) {
    case 'die':
      return {
        type: 'die',
        sides: request.sides,
        result: random(request.sides) + 1,
      };
    case 'coin':
      return { type: 'coin', result: random(2) === 0 ? 'heads' : 'tails' };
    case 'dice':
      return {
        type: 'dice',
        sides: request.sides,
        results: Array.from(
          { length: request.count },
          () => random(request.sides) + 1
        ),
      };
    case 'planar':
      return {
        type: 'planar',
        result: planarFaces[random(planarFaces.length)],
      };
  }
};

const listNames = (names: string[]) => names.join(', ');

// Pictures a player shares with the pod, each sent the same way.
type Picture = 'mat' | 'back';

const pictureNames: Record<Picture, string> = {
  mat: 'play area background',
  back: 'card back',
};

// Fixed, so the same fake pod comes back every time it is asked for.
const FAKE_SEED = 20_260_921;

// The lobby and the wire protocol. Main is the hub: local view changes go
// out through the transport, and peer messages come back here, are
// checked, and only then reach the board. A pod is a star: guests link to
// the host only, and the host relays what each guest says to the others.
export default class Netplay {
  private state: NetState = idleNetState;

  private readonly remote: RemoteViews;

  private seats = new Map<number, Seat>();

  // Guest: the link to the host is open.
  private hostOpen = false;

  // Guest: the host is whoever says hello first on the link.
  private hostId: PlayerId | null = null;

  private seq = 0;

  private eventId = 0;

  // Who last left, shown before the status until someone new joins.
  private notice: string | null = null;

  private connectTimer: ReturnType<typeof setTimeout> | null = null;

  // Bumped on every new session, so late async work from an old one is
  // ignored.
  private session = 0;

  // Whether this session has told anyone about a background. A player
  // with a bare table says nothing at all; only one who had a mat needs
  // to announce that it is gone.
  private announced: Record<Picture, boolean> = { mat: false, back: false };

  // Which transport this session runs on; also what NetState reports.
  private mode: NetMode = 'p2p';

  // Synthetic opponents for testing pod layouts. Built once per count
  // because each one runs the game engine, and never while a session is
  // live, so they cannot reach the wire or a roster.
  private fakes: RemotePeer[] = [];

  // The starting life the fake seats were dealt, so a play test opened
  // in another format can re-deal them on its own.
  private fakeLife: number | null = null;

  // Added to the snapshot's seq so a change in the fake pod alone still
  // moves it forward for the board.
  private fakeRev = 0;

  // Players whose game was open at the last push, by name, so one that
  // goes away can still be named.
  private withGame = new Map<PlayerId, string>();

  // What the local pointer last told the pod.
  private pointer: string | null = null;

  // Joined to watch: says hello and goodbye, and shares nothing else.
  private spectating = false;

  private readonly log: ScopedLog;

  constructor(private readonly deps: NetplayDeps) {
    this.remote = new RemoteViews(() => this.deps.profile().playerId);
    this.log = scopedLog(deps.log, 'netplay');
  }

  readonly handlers: NetplayHandlers = {
    getNetState: () => this.snapshot(),
    netHost: () => this.host(),
    netHostLobby: () => this.hostLobby(),
    netJoinLobby: (code: unknown, watch?: unknown) =>
      this.joinLobby(code, watch),
    netInvite: (seat: unknown) => this.invite(seat),
    netAcceptReply: (seat: unknown, code: unknown) =>
      this.acceptReply(seat, code),
    netCloseSeat: (seat: unknown) => this.closeSeat(seat),
    netJoin: (code: unknown, watch?: unknown) => this.join(code, watch),
    netLeave: () => this.leave(),
    netResend: () => this.resend(),
    netRoll: (request: unknown) => this.roll(request),
    endTurn: () => this.endTurn(),
    netReport: (input: unknown) => {
      const report = parseNetReport(input);
      if (report) this.handleReport(report);
    },
    getOpponentView: () => this.opponentState(),
  };

  get netState(): NetState {
    return this.snapshot();
  }

  // Relay readiness follows settings, which change without a session
  // event, so it is recomputed whenever the state is handed out.
  private snapshot = (): NetState => {
    this.state = {
      ...this.state,
      relayReady: this.deps.relayReady?.() ?? false,
    };
    return this.state;
  };

  // Settings changed under us; re-push so the page sees it.
  settingsChanged = () => {
    this.update({});
  };

  private get transport(): Transport {
    return this.deps.transports[this.mode];
  }

  get opponentCount(): number {
    return this.remote.connectedPeers.length + this.fakes.length;
  }

  get fakeOpponents(): number {
    return this.fakes.length;
  }

  // Dev-only: populates the board with synthetic opponents. Refused
  // outright while a session is live, so a real pod never sees them.
  setFakeOpponents = (count: number): boolean => {
    if (this.state.role !== null || this.state.phase !== 'idle') return false;
    const life = this.localLife();
    const next = fakePeers(count, FAKE_SEED, life);
    if (next.length === 0 && this.fakes.length === 0) return true;
    this.fakeLife = life;
    this.fakes = next;
    this.fakeShowing = null;
    this.mirrorLocal(this.deps.localView());
    this.fakeRev += 1;
    this.pushOpponent();
    return true;
  };

  // The net window crashed: every link went with it.
  transportLost = () => {
    this.log.error('the connection window went away; every link with it');
    if (this.state.role === 'guest') {
      this.handleReport({ type: 'closed', seat: HOST_SEAT });
    } else if (this.state.role === 'host') {
      this.seats.forEach((seat) => {
        if (seat.phase !== 'empty') this.dropSeat(seat, 'lost the connection.');
      });
    }
  };

  // An invite from a mtgplaymat:// link waits in the lobby until the user
  // joins with it; it never connects on its own.
  receiveLink = (link: string): boolean => {
    const lobby = parseLobbyLink(link);
    if (lobby) {
      this.update({ pendingLobbyCode: lobby });
      return true;
    }
    const code = parseJoinLink(link);
    if (!code) return false;
    this.update({ pendingInvite: code });
    return true;
  };

  localViewChanged = (view: PublicView | null) => {
    // Receivers forget the pointer along with a closed game.
    if (!view) this.pointer = null;
    this.send({ kind: 'public', view });
    this.endFakeShowing();
    const redealt = this.redealFakes();
    if (this.mirrorLocal(view) || redealt) {
      this.fakeRev += 1;
      this.pushOpponent();
    }
  };

  private localLife = () =>
    startingLife(this.deps.localFormat?.() ?? 'constructed');

  // A play test opened in another format starts on another life total,
  // and the fake seats were dealt for the old one. Only the generated
  // seats are re-dealt: the mirror carries the local board as it is.
  private redealFakes = (): boolean => {
    const life = this.localLife();
    if (this.fakes.length === 0 || life === this.fakeLife) return false;
    this.fakeLife = life;
    const next = fakePeers(this.fakes.length, FAKE_SEED, life);
    this.fakes = this.fakes.map((peer, index) =>
      index === MIRROR_SEAT ? peer : (next[index] ?? peer)
    );
    return true;
  };

  // The mirror seat carries the local board so the player can see how
  // their own layout reads from across the table. Only the view is
  // copied: the seat keeps its own identity, and nothing is re-dealt.
  private mirrorLocal = (view: PublicView | null): boolean => {
    const seat = this.fakes[MIRROR_SEAT];
    if (!seat) return false;
    const mirrored = { ...seat, view: mirroredView(view) };
    this.fakes = this.fakes.map((peer, index) =>
      index === MIRROR_SEAT ? mirrored : peer
    );
    return true;
  };

  // A line of the local player's action log: onto the local table log,
  // and to everyone in the pod.
  localLogEntry = (input: string) => {
    const text = cleanLogText(input);
    if (!text) return;
    const { playerId, displayName } = this.deps.profile();
    this.remote.addAction(playerId, displayName, text);
    this.pushOpponent();
    this.send({ kind: 'log', text });
  };

  // The permanent under the local player's pointer, for the boards of
  // whoever in the pod can show it. onField is only asked when someone
  // would be told, since it means building the public view.
  localPointer = (
    instanceId: string | null,
    onField: (instanceId: string) => boolean = () => true
  ) => {
    if (instanceId === this.pointer) return;
    const seats = this.featureSeats(FEATURE_POINTER);
    if (instanceId !== null && seats.length > 0 && !onField(instanceId)) {
      return;
    }
    this.pointer = instanceId;
    if (seats.length > 0) this.send({ kind: 'pointer', instanceId }, seats);
  };

  // The local player ended their turn: a log line for everyone, and the
  // next player round the table told it is their turn.
  endTurn = () => {
    if (this.spectating) return;
    const next = this.remote.nextPlayer();
    const name = next ? this.remote.peer(next)?.name : undefined;
    this.localLogEntry(
      name ? `ended their turn; ${name} is up` : 'ended their turn'
    );
    if (!next) return;
    const { playerId, displayName } = this.deps.profile();
    this.remote.passTurn(playerId, displayName, next);
    this.pushOpponent();
    const seats = this.featureSeats(FEATURE_TURN);
    if (seats.length > 0) this.send({ kind: 'turn', to: next }, seats);
  };

  // Lines from a game restored from disk, onto the local table log only:
  // the table heard them when they were first played.
  restoreLogEntries = (lines: readonly { text: string; at: number }[]) => {
    const { playerId, displayName } = this.deps.profile();
    const kept = lines.flatMap(({ text, at }) => {
      const line = cleanLogText(text);
      return line ? [{ text: line, at }] : [];
    });
    if (kept.length === 0) return;
    this.remote.addPastActions(playerId, displayName, kept);
    this.pushOpponent();
  };

  // Who may be handed a permanent: a player with a game open, on a build
  // that knows how to hold it.
  canTakeControl = (playerId: PlayerId): boolean => {
    // A spectator's own game, if any, stays theirs alone.
    if (this.spectating) return false;
    const peer = this.remote
      .snapshot()
      .peers.find((p) => p.info.playerId === playerId);
    return (
      peer !== undefined &&
      peer.view !== null &&
      hasFeature(peer.info, FEATURE_CONTROL)
    );
  };

  peerName = (playerId: PlayerId): string | null =>
    this.remote.peer(playerId)?.name ?? null;

  // Straight to the one player it is for; a guest's goes by the host,
  // which passes it on to that seat alone.
  sendControl = (to: PlayerId, change: ControlChange) => {
    if (!this.remote.peer(to)) return;
    this.log.info(`control ${change.op}`, { to });
    this.send({ kind: 'control', to, change }, this.seatsFor(to));
  };

  private seatsFor = (to: PlayerId): number[] | undefined =>
    this.state.role === 'host'
      ? this.boundSeats()
          .filter((s) => s.playerId === to)
          .map((s) => s.seat)
      : undefined;

  // Everyone else at the table, each marked with whether they can be
  // shown cards right now.
  revealTargets = (): RevealTarget[] => {
    if (this.spectating) return [];
    const host = this.hostInfo();
    const oldHost =
      host && !hasFeature(host, FEATURE_REVEAL) ? host.playerId : undefined;
    return revealTargets(this.opponentState().peers, oldHost);
  };

  // Routed exactly like control: never to anyone but the one player. A
  // fake seat has no wire, so it only notes what it was shown.
  sendReveal = (to: PlayerId, change: RevealChange) => {
    if (this.fakes.some((peer) => peer.info.playerId === to)) {
      this.log.info(`reveal ${change.op} to a fake seat`, {
        to,
        cards: change.op === 'show' ? change.cards.length : 0,
      });
      return;
    }
    if (!this.remote.peer(to)) return;
    // Counts only: which cards were shown never goes in the log.
    this.log.info(`reveal ${change.op}`, { to });
    this.send({ kind: 'reveal', to, change }, this.seatsFor(to));
  };

  private fakeRevealId = 0;

  // The fake seat showing the player cards, until the player next acts,
  // the way a real reveal ends at its revealer's next action.
  private fakeShowing: { playerId: PlayerId; id: number } | null = null;

  private setFakeShowing = (
    playerId: PlayerId,
    showing: ShowingView | null
  ) => {
    this.fakes = this.fakes.map((p) =>
      p.info.playerId === playerId && p.view
        ? { ...p, view: { ...p.view, showing } }
        : p
    );
    this.fakeRev += 1;
  };

  // Dev-only: a generated seat shows the local player a few cards, the
  // way a real peer's reveal arrives. Returns whether one could.
  fakeReveal = (count = 2): boolean => {
    const peer = this.fakes.find(
      (p, i) => i !== MIRROR_SEAT && p.view !== null
    );
    if (!peer) return false;
    this.endFakeShowing();
    this.fakeRevealId += 1;
    const cards = fakeRevealCards(count);
    const { playerId } = this.deps.profile();
    const from = peer.info.playerId;
    this.setFakeShowing(from, {
      to: playerId,
      source: 'hand',
      count: cards.length,
    });
    this.fakeShowing = { playerId: from, id: this.fakeRevealId };
    this.pushOpponent();
    this.deps.receiveReveal?.(from, peer.info.name, {
      op: 'show',
      id: this.fakeRevealId,
      source: 'hand',
      cards,
    });
    return true;
  };

  private endFakeShowing = () => {
    const was = this.fakeShowing;
    if (!was) return;
    this.fakeShowing = null;
    this.setFakeShowing(was.playerId, null);
    this.pushOpponent();
    const name = this.fakes.find((p) => p.info.playerId === was.playerId)?.info
      .name;
    if (name) {
      this.deps.receiveReveal?.(was.playerId, name, { op: 'end', id: was.id });
    }
  };

  host = async () => {
    this.log.info('hosting with invite codes');
    const session = this.reset(
      { role: 'host', status: 'Gathering routes…' },
      'p2p'
    );
    this.seats = new Map(guestSeats.map((seat) => [seat, emptySeat(seat)]));
    this.remote.setRoster(this.roster());
    this.update({ players: this.roster() });
    if (!(await this.transport.open()) || session !== this.session) {
      this.log.warn('gave up hosting: the transport went away');
      return;
    }
    this.startInvite(guestSeats[0]);
  };

  // Relay: open a lobby and wait. There is no invite to gather and no
  // reply to paste; seats fill themselves as people type the code.
  hostLobby = async () => {
    this.log.info('opening a relay lobby', { slots: MAX_TABLE_SEATS });
    const session = this.reset(
      { role: 'host', phase: 'creatingInvite', status: 'Opening a lobby…' },
      'relay'
    );
    this.seats = new Map(relaySeats.map((seat) => [seat, emptySeat(seat)]));
    this.remote.setRoster(this.roster());
    this.update({ players: this.roster() });
    if (!(await this.transport.open()) || session !== this.session) {
      this.log.warn('gave up hosting: the transport went away');
      return;
    }
    this.transport.send({ op: 'hostLobby', slots: MAX_TABLE_SEATS });
  };

  // Relay: take a seat in someone else's lobby.
  joinLobby = async (input: unknown, watch?: unknown) => {
    const code = normalizeLobbyCode(input);
    if (!code) {
      this.log.warn('refused a lobby code that is not six characters');
      this.update({
        error: 'That is not a lobby code. They are six characters long.',
      });
      return;
    }
    this.log.info('joining a relay lobby', { code });
    const session = this.reset(
      {
        role: 'guest',
        phase: 'connecting',
        status: 'Joining the lobby…',
        lobbyCode: code,
        pendingLobbyCode: null,
        spectating: watch === true,
      },
      'relay'
    );
    this.spectating = watch === true;
    if (!(await this.transport.open()) || session !== this.session) {
      this.log.warn('gave up joining: the transport went away');
      return;
    }
    this.transport.send({ op: 'joinLobby', code });
  };

  // Host: a fresh invite for an empty seat, e.g. for a third player or
  // for someone rejoining.
  invite = async (input: unknown) => {
    const seat = this.hostSeat(input);
    if (!seat || seat.phase !== 'empty') return;
    const session = this.session;
    this.log.info('making an invite', { seat: seat.seat });
    this.updateSeat(seat, { phase: 'creatingInvite', error: null });
    // Starts a new net window if the old one went away.
    if (!(await this.transport.open()) || session !== this.session) {
      return;
    }
    this.startInvite(seat.seat);
  };

  acceptReply = async (seatInput: unknown, input: unknown) => {
    const seat = this.hostSeat(seatInput);
    if (!seat || seat.phase !== 'awaitingReply') return;
    const session = this.session;
    const code = typeof input === 'string' ? extractCode(input) : '';
    const desc = await this.check(code, 'answer', seat);
    if (!desc || session !== this.session || seat.phase !== 'awaitingReply') {
      return;
    }

    this.log.info('taking a reply', { seat: seat.seat });
    this.updateSeat(seat, { phase: 'connecting', error: null });
    this.transport.send({ op: 'acceptReply', seat: seat.seat, code });
    this.clearSeatTimer(seat);
    seat.timer = setTimeout(() => {
      if (session === this.session && seat.phase === 'connecting') {
        this.log.error('no route found in time', { seat: seat.seat });
        this.updateSeat(seat, { phase: 'awaitingReply', error: NO_ROUTE });
      }
    }, this.deps.connectTimeoutMs ?? 30_000);
  };

  // Host: drops whoever is in the seat (or the pending invite).
  closeSeat = (input: unknown) => {
    const seat = this.hostSeat(input);
    if (!seat || seat.phase === 'empty') return;
    this.dropSeat(seat, null);
  };

  join = async (input: unknown, watch?: unknown) => {
    const code = typeof input === 'string' ? extractCode(input) : '';
    const desc = await this.check(code, 'offer');
    if (!desc) return;
    this.log.info('joining with an invite code');

    const session = this.reset(
      {
        role: 'guest',
        phase: 'creatingReply',
        status: 'Gathering routes…',
        pendingInvite: null,
        spectating: watch === true,
      },
      'p2p'
    );
    this.spectating = watch === true;
    if (!(await this.transport.open()) || session !== this.session) {
      this.log.warn('gave up joining: the transport went away');
      return;
    }
    this.transport.send({ op: 'join', code, config: this.deps.config });
  };

  leave = () => {
    this.log.info('leaving the pod');
    this.send({ kind: 'bye' });
    this.reset({});
  };

  resend = () => {
    this.log.info('resending state');
    this.send({ kind: 'hello', ...this.helloInfo() });
    this.send({ kind: 'public', view: this.deps.localView() });
    this.sendPictures();
    // The roster carries the host's name too.
    if (this.state.role === 'host') this.sendRoster();
  };

  // The player picked another background (or none): the pod sees it
  // without waiting for anyone to reconnect.
  matChanged = () => {
    void this.sendPicture('mat');
  };

  backChanged = () => {
    void this.sendPicture('back');
  };

  private sendPictures = (to?: number[]) => {
    void this.sendPicture('mat', to);
    void this.sendPicture('back', to);
  };

  // The local mat or back, to everyone or to one seat that has just
  // opened. Reading it is async, so a session that ended meanwhile
  // drops it.
  private sendPicture = async (kind: Picture, to?: number[]) => {
    const local = kind === 'mat' ? this.deps.localMat : this.deps.localBack;
    if (!local) return;
    const session = this.session;
    let picture: { id: string; data: string } | null;
    try {
      picture = await local();
    } catch (err) {
      this.log.warn(`could not read the ${pictureNames[kind]}`, {
        why: describeError(err),
      });
      return;
    }
    if (session !== this.session) return;
    if (!picture && !this.announced[kind]) return;
    this.announced[kind] = picture !== null;
    this.send(
      { kind, id: picture?.id ?? null, data: picture?.data ?? null },
      to
    );
  };

  // Dice and coins are rolled by the host, so nobody rolls their own.
  // Outside a pod the roll is simply local.
  roll = (input: unknown) => {
    // Dice are the players'; a spectator's roll would go nowhere.
    if (this.spectating) return;
    let request: RollRequest;
    try {
      request = parseRollRequest(input);
    } catch {
      return;
    }
    if (this.state.role === 'guest') {
      if (!this.hostOpen) return;
      if (!needsDiceFeature(request) || this.hostHas(FEATURE_DICE)) {
        this.send({ kind: 'roll', request });
        return;
      }
      // An older host still rolls plain dice one at a time.
      if (request.type === 'dice') {
        for (let i = 0; i < request.count; i += 1) {
          this.send({
            kind: 'roll',
            request: { type: 'die', sides: request.sides },
          });
        }
        return;
      }
      this.log.warn('the host cannot make that roll', { type: request.type });
      const { playerId, displayName } = this.deps.profile();
      this.remote.addAction(
        playerId,
        displayName,
        "couldn't roll the planar die: the host's version of the app can't"
      );
      this.pushOpponent();
      return;
    }
    const { playerId, displayName } = this.deps.profile();
    this.rollFor(playerId, displayName, request);
  };

  // Every report a transport makes, so a failed join reads as the
  // sequence it was rather than one error at the end of it.
  private logReport = (report: NetReport) => {
    const where = { seat: report.seat, mode: this.mode, role: this.state.role };
    switch (report.type) {
      case 'message':
        // Logged once it parses, by kind; see receiveFrom*.
        return;
      case 'connection':
        this.log.debug(`link is ${report.state}`, where);
        return;
      case 'error':
      case 'lobbyFailed':
        this.log.error(report.type, { ...where, why: report.message });
        return;
      case 'invite':
      case 'reply':
        this.log.info(`${report.type} ready`, where);
        return;
      case 'lobby':
        this.log.info('lobby is open', { ...where, code: report.code });
        return;
      default:
        this.log.info(`link ${report.type}`, where);
    }
  };

  handleReport = (report: NetReport) => {
    this.logReport(report);
    if (report.type === 'lobby') {
      this.update({ lobbyCode: report.code });
      if (this.state.role === 'host') this.refreshHost();
      return;
    }
    if (report.type === 'lobbyFailed') {
      this.lobbyFailed(report.message);
      return;
    }
    if (this.state.role === 'host') {
      this.handleHostReport(report);
    } else if (this.state.role === 'guest' && report.seat === HOST_SEAT) {
      this.handleGuestReport(report);
    }
  };

  private handleHostReport = (report: NetReport) => {
    const seat = this.seats.get(report.seat);
    if (!seat) return;
    switch (report.type) {
      case 'invite':
        if (seat.phase === 'creatingInvite') {
          this.updateSeat(seat, {
            phase: 'awaitingReply',
            invite: report.code,
          });
        }
        return;
      case 'open':
        seat.open = true;
        this.clearSeatTimer(seat);
        this.updateSeat(seat, { phase: 'connected', error: null });
        this.send({ kind: 'hello', ...this.helloInfo() }, [seat.seat]);
        this.send({ kind: 'public', view: this.deps.localView() }, [seat.seat]);
        this.sendPictures([seat.seat]);
        return;
      case 'message':
        if (seat.open) this.receiveFromSeat(seat, report.data);
        return;
      case 'connection':
        if (report.state === 'failed') {
          if (seat.open) this.dropSeat(seat, 'lost the connection.');
          else if (seat.phase === 'connecting') {
            this.clearSeatTimer(seat);
            this.updateSeat(seat, { phase: 'awaitingReply', error: NO_ROUTE });
          }
        }
        return;
      case 'closed':
        if (seat.open) this.dropSeat(seat, 'left the game.');
        return;
      case 'error':
        if (seat.phase === 'connecting') {
          this.clearSeatTimer(seat);
          this.updateSeat(seat, {
            phase: 'awaitingReply',
            error: report.message,
          });
        } else if (seat.phase === 'creatingInvite') {
          this.updateSeat(seat, { phase: 'empty', error: report.message });
        } else {
          this.updateSeat(seat, { error: report.message });
        }
        return;
      default:
        return;
    }
  };

  private handleGuestReport = (report: NetReport) => {
    switch (report.type) {
      case 'reply':
        this.update({
          reply: report.code,
          phase: 'awaitingHost',
          status: 'Send this reply back to the host, then wait to connect.',
        });
        return;
      case 'open':
        this.hostOpen = true;
        this.update({
          phase: 'connected',
          status: 'Connected. Waiting for the host to say hello…',
          error: null,
        });
        this.resend();
        return;
      case 'message':
        if (this.hostOpen) this.receiveFromHost(report.data);
        return;
      case 'connection':
        if (report.state === 'failed') {
          this.end('The connection failed.', NO_ROUTE);
        } else if (report.state === 'disconnected' && this.hostOpen) {
          this.update({ status: 'Connection interrupted, reconnecting…' });
        } else if (report.state === 'connected' && this.hostOpen) {
          this.update({ status: this.connectedStatus() });
        }
        return;
      case 'closed':
        this.end('Lost the connection to the host. The pod has ended.');
        return;
      case 'error':
        if (this.state.phase === 'creatingReply') {
          this.update({ phase: 'ended', status: '', error: report.message });
        } else {
          this.update({ error: report.message });
        }
        return;
      default:
        return;
    }
  };

  private parse = (raw: string, onVersion: (err: VersionError) => void) => {
    try {
      return parseNetMessage(raw);
    } catch (err) {
      if (err instanceof VersionError) {
        this.log.error('the other player speaks another protocol', {
          theirs: String(err.version),
          ours: PROTOCOL_VERSION,
        });
        onVersion(err);
      } else {
        this.log.warn('dropped an unreadable message', {
          why: describeError(err),
        });
      }
      return null;
    }
  };

  // Host side. A guest speaks only for the player bound to its link, so
  // nobody can pass themselves off as someone else in the pod.
  private receiveFromSeat = (seat: Seat, raw: string) => {
    const message = this.parse(raw, (err) =>
      this.rejectSeat(seat, versionMismatch(err.version))
    );
    if (!message) return;
    // Kinds and sizes only: what a player holds never goes in the log.
    this.log.debug(`in ${message.kind}`, {
      seat: seat.seat,
      bytes: raw.length,
    });

    if (!seat.playerId) {
      if (message.kind !== 'hello') return;
      const taken =
        message.from === this.deps.profile().playerId ||
        [...this.seats.values()].some((s) => s.playerId === message.from);
      if (taken) {
        this.log.error('two players share one id', { seat: seat.seat });
        this.rejectSeat(seat, 'That player is already in the pod.');
        return;
      }
      if (!message.spectator && this.playerCount() >= MAX_SEATS) {
        this.log.warn('turned away a player: the table is full', {
          seat: seat.seat,
        });
        this.rejectSeat(seat, TABLE_FULL);
        return;
      }
      seat.playerId = message.from;
      seat.spectator = message.spectator === true;
    } else if (message.from !== seat.playerId) {
      this.log.warn('dropped a message sent as another player', {
        seat: seat.seat,
      });
      return;
    }

    if (seat.spectator) {
      this.receiveFromSpectator(seat, message, raw);
      return;
    }

    switch (message.kind) {
      case 'hello': {
        const first = seat.hello === null;
        if (first) {
          this.notice = null;
          this.log.info('a player said hello', {
            seat: seat.seat,
            name: message.name,
            version: message.appVersion,
          });
        }
        this.remote.receive(message);
        seat.hello = raw;
        seat.info = this.remote.peer(message.from);
        this.updateSeat(seat, { player: seat.info });
        this.sendRoster();
        // A newcomer learns about everyone already here.
        if (first) this.sendBacklog(seat, message);
        this.relay(raw, seat);
        this.pushOpponent();
        return;
      }
      case 'public':
        if (!this.remote.receive(message)) return;
        seat.public = raw;
        this.relay(raw, seat);
        this.pushOpponent();
        return;
      case 'mat':
      case 'back':
        // Kept verbatim like a hello, so a player who joins later gets
        // it without anyone having to send it again.
        seat[message.kind] = message.id === null ? null : raw;
        this.relay(raw, seat);
        void this.applyPicture(
          message.kind,
          message.from,
          message.id,
          message.data
        );
        return;
      case 'log':
        if (!this.remote.receive(message)) return;
        this.relay(raw, seat);
        this.pushOpponent();
        return;
      case 'pointer':
      case 'turn': {
        if (!this.remote.receive(message)) return;
        if (message.kind === 'pointer') {
          seat.pointer = message.instanceId === null ? null : raw;
        }
        const feature =
          message.kind === 'turn' ? FEATURE_TURN : FEATURE_POINTER;
        const seats = this.featureSeats(feature).filter((s) => s !== seat.seat);
        if (seats.length > 0) this.sendRaw(raw, seats);
        this.pushOpponent();
        return;
      }
      case 'bye':
        this.relay(raw, seat);
        this.dropSeat(seat, 'left the game.');
        return;
      case 'roll': {
        const name = this.remote.peer(message.from)?.name ?? 'Someone';
        this.rollFor(message.from, name, message.request);
        return;
      }
      case 'control':
      case 'reveal': {
        if (message.to === this.deps.profile().playerId) {
          this.deliverTargeted(message);
          return;
        }
        // Passed on to that one seat alone, never to the rest.
        const target = this.otherSeats(seat).find(
          (s) => s.playerId === message.to && !s.spectator
        );
        if (target) this.sendRaw(raw, [target.seat]);
        return;
      }
      default:
        // Rosters and results come from the host alone.
        return;
    }
  };

  // A spectator only ever says hello and goodbye. Nothing they send is
  // passed on, so to the players they are a name in the roster.
  private receiveFromSpectator = (
    seat: Seat,
    message: NetMessage,
    raw: string
  ) => {
    if (message.kind === 'bye') {
      this.dropSeat(seat, 'stopped watching.');
      return;
    }
    if (message.kind !== 'hello') return;
    const first = seat.hello === null;
    const { playerId, name, appVersion, features } = message;
    seat.hello = raw;
    seat.info = {
      playerId,
      name,
      appVersion,
      ...(features && { features }),
      spectator: true,
    };
    if (first) {
      this.log.info('a spectator said hello', {
        seat: seat.seat,
        name,
        version: appVersion,
      });
    }
    this.updateSeat(seat, { player: seat.info });
    this.sendRoster();
    if (first) this.sendBacklog(seat, message);
    this.pushOpponent();
  };

  // Everything a newcomer needs about the players already here, in the
  // order each was sent, so none of it looks stale on arrival.
  private sendBacklog = (seat: Seat, hello: PeerInfo) => {
    const pointers = hasFeature(hello, FEATURE_POINTER);
    const late = !hasFeature(hello, FEATURE_SPECTATE);
    this.otherSeats(seat)
      .filter((s) => !s.spectator && (!late || s.seat <= MAX_SEATS))
      .forEach((s) => {
        const raws = [s.hello, s.public, s.mat, s.back];
        if (pointers) raws.push(s.pointer);
        raws
          .filter((data): data is string => data !== null)
          .sort((a, b) => seqOf(a) - seqOf(b))
          .forEach((data) => this.sendRaw(data, [seat.seat]));
      });
    if (pointers && this.pointer) {
      this.send({ kind: 'pointer', instanceId: this.pointer }, [seat.seat]);
    }
  };

  private knowsSpectators = (seat: Seat) => {
    const info = this.seatInfo(seat);
    return info !== null && hasFeature(info, FEATURE_SPECTATE);
  };

  // The host and every guest seated to play.
  private playerCount = () =>
    1 + this.boundSeats().filter((s) => !s.spectator).length;

  private seatInfo = (seat: Seat): PeerInfo | null =>
    seat.info ?? (seat.playerId ? this.remote.peer(seat.playerId) : null);

  private receiveFromHost = (raw: string) => {
    const message = this.parse(raw, (err) =>
      this.end('Could not join the pod.', versionMismatch(err.version))
    );
    if (!message) return;
    this.log.debug(`in ${message.kind}`, { bytes: raw.length });
    if (message.from === this.deps.profile().playerId) return;
    if (!this.hostId && message.kind === 'hello') this.hostId = message.from;
    const fromHost = message.from === this.hostId;

    switch (message.kind) {
      case 'roster': {
        if (!fromHost) return;
        const dropped = this.remote.setRoster(message.players);
        if (dropped.length > 0) {
          this.notice = `${listNames(dropped.map((p) => p.name))} left the game.`;
        }
        this.pushOpponent();
        this.update({
          players: message.players,
          status: this.connectedStatus(),
        });
        return;
      }
      case 'refused':
        if (!fromHost) return;
        this.end('The host turned you away.', message.reason);
        return;
      case 'event':
        if (!fromHost) return;
        this.remote.addEvent({
          id: message.id,
          by: message.by,
          byName: message.byName,
          roll: message.roll,
        });
        this.pushOpponent();
        return;
      case 'log':
      case 'pointer':
      case 'turn':
        if (this.remote.receive(message)) this.pushOpponent();
        return;
      case 'mat':
      case 'back':
        void this.applyPicture(
          message.kind,
          message.from,
          message.id,
          message.data
        );
        return;
      case 'control':
      case 'reveal':
        if (message.to === this.deps.profile().playerId) {
          this.deliverTargeted(message);
        }
        return;
      case 'hello':
      case 'public':
      case 'bye': {
        const name = this.remote.peer(message.from)?.name;
        const hadPointers = this.hostHas(FEATURE_POINTER);
        if (!this.remote.receive(message)) return;
        if (
          message.kind === 'hello' &&
          fromHost &&
          this.spectating &&
          !this.hostHas(FEATURE_SPECTATE)
        ) {
          this.stopWatching();
          return;
        }
        this.pushOpponent();
        if (message.kind === 'hello') {
          if (!name) this.notice = null;
          // A pointer from before the host could take one.
          if (fromHost && !hadPointers && this.pointer) {
            const seats = this.featureSeats(FEATURE_POINTER);
            const instanceId = this.pointer;
            if (seats.length > 0) {
              this.send({ kind: 'pointer', instanceId }, seats);
            }
          }
          this.update({ status: this.connectedStatus() });
        } else if (message.kind === 'bye' && fromHost) {
          this.end(
            `The host (${name ?? 'host'}) left the game. The pod has ended.`
          );
        } else if (message.kind === 'bye') {
          this.notice = `${name ?? 'A player'} left the game.`;
          this.update({ status: this.connectedStatus() });
        }
        return;
      }
      default:
        return;
    }
  };

  private deliverTargeted = (
    message: Extract<NetMessage, { kind: 'control' | 'reveal' }>
  ) => {
    const { from } = message;
    const name = this.remote.peer(from)?.name;
    if (!name) return;
    this.log.info(`${message.kind} ${message.change.op} arrived`, { from });
    if (message.kind === 'control') {
      this.deps.receiveControl?.(from, name, message.change);
    } else {
      this.deps.receiveReveal?.(from, name, message.change);
    }
  };

  // A peer's mat or back: the bytes are written before the board is
  // told about them, so it never points at a picture not there yet.
  private applyPicture = async (
    kind: Picture,
    from: PlayerId,
    id: string | null,
    data: string | null
  ) => {
    const session = this.session;
    const keep = kind === 'mat' ? this.deps.receiveMat : this.deps.receiveBack;
    if (id !== null) {
      if (!keep || data === null) return;
      let kept: boolean;
      try {
        kept = await keep(id, data);
      } catch (err) {
        this.log.warn(`could not keep a ${pictureNames[kind]}`, {
          why: describeError(err),
        });
        return;
      }
      if (!kept) {
        this.log.warn(`refused a ${pictureNames[kind]}`, { from });
        return;
      }
    }
    if (session !== this.session) return;
    this.log.info(
      id ? `a player changed their ${kind}` : `a player cleared their ${kind}`,
      { from }
    );
    const changed =
      kind === 'mat'
        ? this.remote.setMat(from, id)
        : this.remote.setBack(from, id);
    if (changed) this.pushOpponent();
  };

  private rollFor = (by: PlayerId, byName: string, request: RollRequest) => {
    this.eventId += 1;
    const event = {
      id: this.eventId,
      by,
      byName,
      roll: roll(request, this.deps.randomInt ?? randomInt),
    };
    this.remote.addEvent(event);
    this.pushOpponent();
    if (this.state.role !== 'host') return;
    // Older guests would drop a result they can't read anyway.
    const seats = needsDiceFeature(event.roll)
      ? this.boundSeats()
          .filter((s) => {
            const info = s.playerId && this.remote.peer(s.playerId);
            return info && hasFeature(info, FEATURE_DICE);
          })
          .map((s) => s.seat)
      : undefined;
    this.send({ kind: 'event', ...event }, seats);
  };

  // A guest's host, once it has said hello; null otherwise.
  private hostInfo = (): PeerInfo | null =>
    this.state.role === 'guest' && this.hostId
      ? this.remote.peer(this.hostId)
      : null;

  private hostHas = (feature: string) => {
    const host = this.hostInfo();
    return host !== null && hasFeature(host, feature);
  };

  // Seats that have said hello; they are the pod.
  private boundSeats = () =>
    [...this.seats.values()].filter((s) => s.open && s.playerId);

  private otherSeats = (seat: Seat) =>
    this.boundSeats().filter((s) => s !== seat);

  private roster = (): RosterEntry[] => {
    const { playerId, displayName } = this.deps.profile();
    return [
      { playerId, name: displayName, seat: HOST_SEAT },
      ...this.boundSeats().map((s) => ({
        playerId: s.playerId as PlayerId,
        name: this.seatInfo(s)?.name ?? 'Player',
        seat: s.seat,
        ...(s.spectator && { spectator: true }),
      })),
    ];
  };

  // Builds that don't know spectators get the players alone, in the
  // seats they can read.
  private sendRoster = () => {
    const players = this.roster();
    this.remote.setRoster(players);
    this.state = { ...this.state, players };
    const playing = players.filter((p) => !p.spectator && p.seat <= MAX_SEATS);
    const seats = this.boundSeats();
    const full = seats.filter(this.knowsSpectators).map((s) => s.seat);
    const plain = seats
      .filter((s) => !this.knowsSpectators(s))
      .map((s) => s.seat);
    if (full.length > 0) this.send({ kind: 'roster', players }, full);
    if (plain.length > 0) {
      this.send({ kind: 'roster', players: playing }, plain);
    }
    this.refreshHost();
  };

  // Passes a guest's message on unchanged, so every receiver can check
  // who sent it and in what order.
  private relay = (raw: string, origin: Seat) => {
    // Older builds can't seat a player past the fourth seat, so they are
    // never told of one, here or in the roster.
    const seats = this.otherSeats(origin)
      .filter((s) => origin.seat <= MAX_SEATS || this.knowsSpectators(s))
      .map((s) => s.seat);
    if (seats.length > 0) this.sendRaw(raw, seats);
  };

  // Host: someone left or dropped; the others hear it through the roster.
  private dropSeat = (seat: Seat, reason: string | null) => {
    const name = this.seatInfo(seat)?.name;
    this.log.info('seat dropped', {
      seat: seat.seat,
      name,
      why: reason ?? 'closed here',
    });
    this.transport.send({ op: 'close', seat: seat.seat });
    this.clearSeatTimer(seat);
    const wasBound = seat.playerId !== null;
    if (seat.playerId) this.remote.remove(seat.playerId);
    this.seats.set(seat.seat, emptySeat(seat.seat));
    if (reason && name) this.notice = `${name} ${reason}`;
    if (wasBound) this.sendRoster();
    this.pushOpponent();
    this.refreshHost();
  };

  // The guest hears why before the link closes; older builds drop the
  // refusal and only see the link go.
  private rejectSeat = (seat: Seat, error: string) => {
    if (seat.open) this.send({ kind: 'refused', reason: error }, [seat.seat]);
    this.dropSeat(seat, null);
    this.updateSeat(this.seats.get(seat.seat) as Seat, { error });
  };

  private startInvite = (seatNumber: number) => {
    const seat = emptySeat(seatNumber);
    seat.phase = 'creatingInvite';
    this.seats.set(seatNumber, seat);
    this.refreshHost();
    this.transport.send({
      op: 'host',
      seat: seatNumber,
      config: this.deps.config,
    });
  };

  private hostSeat = (input: unknown): Seat | null =>
    this.state.role === 'host' && typeof input === 'number'
      ? (this.seats.get(input) ?? null)
      : null;

  private send = (payload: NetPayload, to?: number[]) => {
    // A spectator has no side of the table to share.
    if (this.spectating && payload.kind !== 'hello' && payload.kind !== 'bye') {
      return;
    }
    const seats = to ?? this.linkSeats();
    if (seats.length === 0) return;
    const { playerId } = this.deps.profile();
    this.seq += 1;
    const message = {
      v: PROTOCOL_VERSION,
      seq: this.seq,
      from: playerId,
      ...payload,
    } as NetMessage;
    const data = encodeNetMessage(message);
    if (data.length > MAX_MESSAGE_BYTES) {
      this.log.error('a message was too large to send', {
        kind: payload.kind,
        bytes: data.length,
        limit: MAX_MESSAGE_BYTES,
      });
      return;
    }
    this.log.debug(`out ${payload.kind}`, {
      to: seats.join('/'),
      bytes:
        data.length > 1024 ? `${Math.round(data.length / 1024)}k` : data.length,
    });
    this.sendRaw(data, seats);
  };

  private sendRaw = (data: string, seats: number[]) => {
    this.transport.send({ op: 'send', seats, data });
  };

  // Where a message behind a feature goes: only links whose player's
  // build announces it, so older builds never see a kind they can't read.
  private featureSeats = (feature: string): number[] => {
    if (this.state.role === 'guest') {
      return this.hostOpen && this.hostHas(feature) ? [HOST_SEAT] : [];
    }
    return this.boundSeats()
      .filter((s) => {
        const info = this.seatInfo(s);
        return info !== null && hasFeature(info, feature);
      })
      .map((s) => s.seat);
  };

  // Where this player's own messages go: every open guest link, or the
  // host.
  private linkSeats = (): number[] => {
    if (this.state.role === 'host') {
      return [...this.seats.values()].filter((s) => s.open).map((s) => s.seat);
    }
    return this.state.role === 'guest' && this.hostOpen ? [HOST_SEAT] : [];
  };

  private helloInfo = () => {
    const { playerId, displayName } = this.deps.profile();
    return {
      playerId,
      name: displayName,
      appVersion: this.deps.appVersion,
      features: [...(this.deps.features ?? localFeatures)],
      ...(this.spectating && { spectator: true }),
    };
  };

  // The host's build would seat a spectator as a player with no game,
  // so leave before anyone sees that.
  private stopWatching = () => {
    this.log.warn('the host cannot seat spectators; leaving');
    this.send({ kind: 'bye' });
    this.end(
      'Could not watch the game.',
      'The host needs a newer version of MTG Play Mat to have spectators.'
    );
    this.transport.send({ op: 'leave' });
  };

  private connectedStatus = () => {
    const names = this.remote.connectedPeers.map((p: PeerInfo) => p.name);
    const status =
      names.length === 0
        ? 'Connected.'
        : this.spectating
          ? `Watching ${listNames(names)}.`
          : `Connected to ${listNames(names)}.`;
    return this.notice ? `${this.notice} ${status}` : status;
  };

  private check = async (
    code: string,
    expected: SessionDescription['type'],
    seat?: Seat
  ): Promise<SessionDescription | null> => {
    try {
      const desc = await unpackDescription(code);
      if (desc.type !== expected) {
        throw new CodeError(
          expected === 'answer'
            ? 'That is an invite, not a reply. Paste the reply your ' +
                'opponent sent back.'
            : 'That is a reply, not an invite. To join, paste the invite ' +
                'the host sent you.'
        );
      }
      return desc;
    } catch (err) {
      const error = describeCodeError(err, 'That code is not valid.');
      if (seat) this.updateSeat(seat, { error });
      else this.update({ error });
      return null;
    }
  };

  // The lobby itself failed, rather than one link inside it. For a host
  // that is the whole session; for a guest it is the same as losing the
  // host.
  private lobbyFailed = (text: string) => {
    this.log.error('the lobby failed', { why: text, role: this.state.role });
    if (this.state.role === 'guest') {
      if (this.hostOpen) this.end('The lobby ended.', text);
      else this.update({ phase: 'ended', status: '', error: text });
      return;
    }
    if (this.state.role !== 'host') return;
    this.update({ error: text });
    if (this.state.lobbyCode === null) {
      this.update({ phase: 'ended', status: '' });
    }
  };

  // Guest: the pod is over for us.
  private end = (status: string, error: string | null = null) => {
    // The first reason wins: a goodbye is followed by the channel closing.
    if (this.state.phase === 'idle' || this.state.phase === 'ended') return;
    this.log.info('the pod ended', { why: error ?? status });
    this.hostOpen = false;
    this.clearConnectTimer();
    if (this.remote.clear()) this.pushOpponent();
    this.spectating = false;
    this.update({
      phase: 'ended',
      status,
      error,
      players: [],
      spectating: false,
    });
  };

  // Every new session (and leaving) starts from a fresh transport. A
  // session may have started on either one, and the next may want the
  // other, so both are stood down.
  private reset = (next: Partial<NetState>, mode?: NetMode): number => {
    Object.values(this.deps.transports).forEach((transport) => {
      transport.send({ op: 'leave' });
      transport.retire();
    });
    if (mode) this.mode = mode;
    this.session += 1;
    this.deps.tableReset?.();
    this.hostOpen = false;
    this.hostId = null;
    this.seq = 0;
    this.eventId = 0;
    this.announced = { mat: false, back: false };
    this.pointer = null;
    this.spectating = false;
    this.notice = null;
    this.clearConnectTimer();
    this.seats.forEach((seat) => this.clearSeatTimer(seat));
    this.seats = new Map();
    const hadFakes = this.clearFakes();
    if (this.remote.clear() || hadFakes) this.pushOpponent();
    this.state = {
      ...idleNetState,
      pendingInvite: this.state.pendingInvite,
      pendingLobbyCode: this.state.pendingLobbyCode,
      mode: next.role ? this.mode : null,
      ...next,
    };
    this.deps.pushState(this.snapshot());
    return this.session;
  };

  private clearConnectTimer = () => {
    if (this.connectTimer) clearTimeout(this.connectTimer);
    this.connectTimer = null;
  };

  private clearSeatTimer = (seat: Seat) => {
    if (seat.timer) clearTimeout(seat.timer);
    seat.timer = null;
  };

  private updateSeat = (seat: Seat, next: Partial<SeatState>) => {
    Object.assign(seat, next);
    this.refreshHost();
  };

  // The host's lobby phase and status follow from its seats.
  private refreshHost = () => {
    if (this.state.role !== 'host') return;
    const seats = [...this.seats.values()].sort((a, b) => a.seat - b.seat);
    const has = (phase: SeatState['phase']) =>
      seats.some((s) => s.phase === phase);
    // In a relay pod the seats have no invite of their own: they are
    // empty until someone types the code, so the lobby itself is the
    // phase.
    const relay = this.mode === 'relay';
    let phase: NetPhase = relay
      ? this.state.lobbyCode
        ? 'awaitingReply'
        : 'creatingInvite'
      : 'creatingInvite';
    if (has('connected')) phase = 'connected';
    else if (has('connecting')) phase = 'connecting';
    else if (!relay && has('awaitingReply')) phase = 'awaitingReply';

    let status = this.notice ? `${this.notice} ` : '';
    if (phase === 'connected') status = this.connectedStatus();
    else if (phase === 'connecting') status += 'Connecting…';
    else if (relay) {
      status += this.state.lobbyCode
        ? 'Share the code. Players join whenever they are ready.'
        : 'Opening a lobby…';
    } else if (phase === 'awaitingReply') {
      status += 'Send an invite to each player, then paste their reply.';
    } else if (has('creatingInvite')) status += 'Gathering routes…';
    else status += 'Invite players to a seat.';

    this.update({
      phase,
      status,
      seats: seats.map((s) => ({
        seat: s.seat,
        phase: s.phase,
        invite: s.invite,
        player: s.playerId ? this.seatInfo(s) : null,
        error: s.error,
      })),
    });
  };

  private update = (next: Partial<NetState>) => {
    this.state = { ...this.state, ...next };
    this.deps.pushState(this.snapshot());
  };

  private clearFakes = (): boolean => {
    if (this.fakes.length === 0) return false;
    this.fakes = [];
    this.fakeShowing = null;
    this.fakeRev += 1;
    return true;
  };

  // The only way opponent state leaves here, so everything the board is
  // shown agrees; the roster and the wire read their own sources.
  private opponentState = (): OpponentState => {
    const snapshot = this.remote.snapshot();
    // The offset outlives the fakes themselves: both halves only grow, so
    // the board never sees seq go backwards and drop an update.
    const seq = snapshot.seq + this.fakeRev;
    const base = { ...snapshot, seq, ...this.hostFeatures() };
    if (this.fakes.length === 0) return base;
    return {
      ...base,
      // Fakes sit in guest seats, so the local player holds the host's.
      selfSeat: snapshot.selfSeat ?? HOST_SEAT,
      peers: [...snapshot.peers, ...this.fakes],
    };
  };

  // A guest's host's features, or null while the host hasn't said hello;
  // left out for a host or a solo game, which roll for themselves.
  private hostFeatures = (): Pick<OpponentState, 'hostFeatures'> => {
    if (this.state.role !== 'guest') return {};
    const host = this.hostInfo();
    return { hostFeatures: host ? (host.features ?? []) : null };
  };

  private pushOpponent = () => {
    this.noticeGoneGames();
    this.deps.pushOpponent(this.opponentState());
  };

  // Every change to the pod comes through a push, so comparing here
  // catches each way a game can go: a goodbye, a drop, a closed board.
  private noticeGoneGames = () => {
    const now = new Map(
      this.remote
        .snapshot()
        .peers.filter((peer) => peer.view !== null)
        .map((peer) => [peer.info.playerId, peer.info.name])
    );
    const gone = [...this.withGame].filter(([id]) => !now.has(id));
    this.withGame = now;
    gone.forEach(([id, name]) => this.deps.peerGone?.(id, name));
  };
}
