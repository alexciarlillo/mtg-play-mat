import type { PlayerId, PublicView } from '../game';
import {
  namespaceView,
  type NetMessage,
  type PeerInfo,
  type RosterEntry,
  type TableEvent,
} from './protocol';

export interface RemotePeer {
  info: PeerInfo;
  // From the roster; null until the host has placed them.
  seat: number | null;
  view: PublicView | null;
  // Their play area background, once its bytes are on this machine.
  matId: string | null;
  // The back of their cards, the same way; null for the standard back.
  backId?: string | null;
  // The permanent they are pointing at, by its namespaced instance id.
  pointer?: string | null;
}

// What the board shows of the other players. seq increases with every
// change so a window can order a fetched snapshot against pushed ones.
export type TableEntry =
  | {
      kind: 'action';
      // Unique within this table's history, for keys.
      id: number;
      // When this machine learned of it; peers' clocks aren't trusted.
      at: number;
      playerId: PlayerId;
      playerName: string;
      text: string;
    }
  | { kind: 'roll'; id: number; at: number; event: TableEvent };

// The latest turn handed on in the pod: who ended theirs, and who is up.
export interface TurnPass {
  // Increases with every pass, so a board can tell a new one apart.
  id: number;
  by: PlayerId;
  byName: string;
  to: PlayerId;
}

export interface OpponentState {
  seq: number;
  selfSeat: number | null;
  // In seat order.
  peers: RemotePeer[];
  // Every player's actions and every roll, in the order they arrived
  // here; newest last.
  log: TableEntry[];
  // Set for a guest: what the host's build can do, which decides the
  // rolls on offer; null until the host has said hello.
  hostFeatures?: string[] | null;
  // Null until someone in this pod ends a turn.
  turn?: TurnPass | null;
  // The names of everyone watching rather than playing.
  spectators?: string[];
}

interface Peer {
  info: PeerInfo;
  lastSeq: number;
  view: PublicView | null;
  matId: string | null;
  backId: string | null;
  pointer: string | null;
}

export const MAX_LOG = 500;

// Larger than any seat number, so seats count round from the local one.
const MAX_ROUND = 16;

const bySeat = (a: RemotePeer, b: RemotePeer) =>
  (a.seat ?? Infinity) - (b.seat ?? Infinity) ||
  a.info.name.localeCompare(b.info.name);

// The latest public view of every other player, keyed by player id. They
// are only ever shown next to the local game, never merged into it.
export class RemoteViews {
  private peers = new Map<PlayerId, Peer>();

  private seats = new Map<PlayerId, number>();

  private log: TableEntry[] = [];

  private entryId = 0;

  private rev = 0;

  private turn: TurnPass | null = null;

  private spectators: string[] = [];

  private turnId = 0;

  constructor(
    private readonly selfId: () => PlayerId,
    private readonly now: () => number = Date.now
  ) {}

  // Returns whether the opponent state changed. Each sender is checked on
  // its own: a relayed message is judged exactly like a direct one.
  receive = (message: NetMessage): boolean => {
    if (message.from === this.selfId()) return false;
    if (message.kind === 'hello') {
      // A spectator has no side of the table; the roster names them.
      if (message.spectator) return false;
      const { playerId, name, appVersion, features } = message;
      // A repeated hello (a resend) keeps what is already on the board.
      const known = this.peers.get(playerId);
      this.peers.set(playerId, {
        info: { playerId, name, appVersion, ...(features && { features }) },
        lastSeq: message.seq,
        view: known?.view ?? null,
        matId: known?.matId ?? null,
        backId: known?.backId ?? null,
        pointer: known?.pointer ?? null,
      });
      return this.changed();
    }
    if (
      message.kind !== 'public' &&
      message.kind !== 'bye' &&
      message.kind !== 'log' &&
      message.kind !== 'pointer' &&
      message.kind !== 'turn'
    ) {
      return false;
    }

    const peer = this.peers.get(message.from);
    if (!peer || message.seq <= peer.lastSeq) return false;
    peer.lastSeq = message.seq;

    if (message.kind === 'bye') {
      this.peers.delete(message.from);
      this.forgetTurnOf([message.from]);
      return this.changed();
    }
    if (message.kind === 'log') {
      this.addAction(peer.info.playerId, peer.info.name, message.text);
      return true;
    }
    if (message.kind === 'turn') {
      // Only ever to someone at this table.
      const to = message.to;
      if (to !== this.selfId() && !this.peers.has(to)) return false;
      this.passTurn(peer.info.playerId, peer.info.name, to);
      return true;
    }
    if (message.kind === 'pointer') {
      const pointer =
        message.instanceId && `${message.from}/${message.instanceId}`;
      // Taken even when unchanged, so the host still relays it to
      // players who may have missed the first one.
      peer.pointer = pointer;
      return this.changed();
    }
    peer.view = message.view && namespaceView(message.view, message.from);
    // A player with no game open points at nothing.
    if (!peer.view) peer.pointer = null;
    return this.changed();
  };

  // Seats come from the host's roster; anyone missing from it has left.
  // Returns the players that were dropped.
  setRoster = (roster: RosterEntry[]): PeerInfo[] => {
    const listed = new Set(roster.map((entry) => entry.playerId));
    const dropped = [...this.peers.values()]
      .filter((peer) => !listed.has(peer.info.playerId))
      .map((peer) => peer.info);
    dropped.forEach((info) => this.peers.delete(info.playerId));
    this.forgetTurnOf(dropped.map((info) => info.playerId));
    this.seats = new Map(roster.map((entry) => [entry.playerId, entry.seat]));
    this.spectators = roster
      .filter((entry) => entry.spectator)
      .map((entry) => entry.name);
    this.changed();
    return dropped;
  };

  // A peer's play area background, once main has its bytes on disk.
  // Mats arrive on an ordered link and are checked against their own
  // hash, so they need no sequence of their own.
  setMat = (playerId: PlayerId, matId: string | null): boolean =>
    this.setPicture(playerId, 'matId', matId);

  // Their card back, arriving and checked exactly like a mat.
  setBack = (playerId: PlayerId, backId: string | null): boolean =>
    this.setPicture(playerId, 'backId', backId);

  private setPicture = (
    playerId: PlayerId,
    key: 'matId' | 'backId',
    id: string | null
  ): boolean => {
    const peer = this.peers.get(playerId);
    if (!peer || peer[key] === id) return false;
    peer[key] = id;
    return this.changed();
  };

  remove = (playerId: PlayerId): boolean => {
    if (!this.peers.delete(playerId)) return false;
    this.forgetTurnOf([playerId]);
    return this.changed();
  };

  // Nobody holds a turn handed to a player who has left.
  private forgetTurnOf = (gone: PlayerId[]) => {
    if (this.turn && gone.includes(this.turn.to)) this.turn = null;
  };

  // A turn handed on, by a peer or by the local player.
  passTurn = (by: PlayerId, byName: string, to: PlayerId) => {
    this.turnId += 1;
    this.turn = { id: this.turnId, by, byName, to };
    this.changed();
  };

  addEvent = (event: TableEvent) => {
    this.append({ kind: 'roll', id: this.nextId(), at: this.now(), event });
  };

  // A line of the local player's log, or one a peer sent.
  addAction = (playerId: PlayerId, playerName: string, text: string) => {
    this.append({
      kind: 'action',
      id: this.nextId(),
      at: this.now(),
      playerId,
      playerName,
      text,
    });
  };

  // Lines from a game played earlier, put where their times fall, so the
  // log still reads in the order things happened.
  addPastActions = (
    playerId: PlayerId,
    playerName: string,
    lines: readonly { text: string; at: number }[]
  ) => {
    if (lines.length === 0) return;
    const past: TableEntry[] = lines.map(({ text, at }) => ({
      kind: 'action',
      id: this.nextId(),
      at,
      playerId,
      playerName,
      text,
    }));
    // Stable, so entries with the same time keep their order.
    this.log = [...this.log, ...past]
      .map((entry, i) => ({ entry, i }))
      .sort((a, b) => a.entry.at - b.entry.at || a.i - b.i)
      .map(({ entry }) => entry)
      .slice(-MAX_LOG);
    this.changed();
  };

  // The log is the table's history, so it outlasts the players: leaving
  // or starting a new session keeps it.
  clear = (): boolean => {
    if (this.peers.size === 0 && this.seats.size === 0) return false;
    this.peers.clear();
    this.seats.clear();
    this.spectators = [];
    this.turn = null;
    return this.changed();
  };

  peer = (playerId: PlayerId): PeerInfo | null =>
    this.peers.get(playerId)?.info ?? null;

  // Who is up after the local player: the next seat round the table
  // with a game open. Null with nobody else playing.
  nextPlayer = (): PlayerId | null => {
    const self = this.seats.get(this.selfId());
    const playing = this.snapshot().peers.filter(
      (peer) => peer.view !== null && peer.seat !== null
    );
    if (self === undefined || playing.length === 0) return null;
    const after = (seat: number) => (seat - self + MAX_ROUND) % MAX_ROUND;
    const next = playing.reduce((best, peer) =>
      after(peer.seat as number) < after(best.seat as number) ? peer : best
    );
    return next.info.playerId;
  };

  get connectedPeers(): PeerInfo[] {
    return this.snapshot().peers.map((peer) => peer.info);
  }

  snapshot = (): OpponentState => ({
    seq: this.rev,
    selfSeat: this.seats.get(this.selfId()) ?? null,
    peers: [...this.peers.values()]
      .map((peer) => ({
        info: peer.info,
        seat: this.seats.get(peer.info.playerId) ?? null,
        view: peer.view,
        matId: peer.matId,
        backId: peer.backId,
        pointer: peer.pointer,
      }))
      .sort(bySeat),
    log: this.log,
    turn: this.turn,
    spectators: this.spectators,
  });

  private nextId = () => {
    this.entryId += 1;
    return this.entryId;
  };

  private append = (entry: TableEntry) => {
    this.log = [...this.log, entry].slice(-MAX_LOG);
    this.changed();
  };

  private changed = () => {
    this.rev += 1;
    return true;
  };
}
