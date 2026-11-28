import { isMatId, MAT_ID_LENGTH } from '../mat';
import {
  type CardRef,
  type CardView,
  type CommanderDamage,
  type ControlChange,
  type DummyOpponent,
  type LentCard,
  MAX_REVEALED_CARDS,
  parseAbilities,
  parseCardRef,
  parsePtOverride,
  type PermanentState,
  parseLibraryActivity,
  type Phase,
  phases,
  type PlayerId,
  type Position,
  type PublicView,
  type PublicZoneId,
  parseShowingSource,
  type RevealSource,
  type RevealView,
  type ShowingSource,
  type ShowingView,
  type ZoneId,
  zoneIds,
} from '../game';

// 2 added pods (roster, relayed messages) and host-rolled dice.
export const PROTOCOL_VERSION = 2;

// The host plus up to three guests.
export const MAX_SEATS = 4;

// Every seat a lobby has: the players, and spectators in the rest. The
// relay hands out up to this many.
export const MAX_TABLE_SEATS = 8;
export const HOST_SEAT = 1;

export const MAX_DIE_SIDES = 1000;

export const MAX_LOG_TEXT = 300;

// A play area background travels base64'd inside one message: a third
// bigger than the bytes, which the mat store caps at 180 KB.
export const MAX_MAT_DATA_CHARS = 250_000;

// A 60-card battlefield is about 20 KB; this leaves room for big boards
// and stays under the datachannel's own message limit.
export const MAX_MESSAGE_BYTES = 256 * 1024;

// Optional abilities a build announces in its hello; a peer is only ever
// asked to do what it says it can.
export const FEATURE_CONTROL = 'control';

// Cards shown to one player only, in their hand window.
export const FEATURE_REVEAL = 'reveal';

// Several dice at once, and the planar die. Older hosts refuse these
// rolls, and older guests drop their results.
export const FEATURE_DICE = 'dice';

// The permanent a player is pointing at on their own battlefield. Only
// sent to, and relayed to, players whose build announces it.
export const FEATURE_POINTER = 'pointer';

// A player ending their turn and naming who is up next. Like a pointer,
// only sent to, and relayed to, players whose build announces it.
export const FEATURE_TURN = 'turn';

// Spectators: guests who watch every board and play no game. A host
// announcing it seats them apart from the players.
export const FEATURE_SPECTATE = 'spectate';

export const localFeatures: readonly string[] = [
  FEATURE_CONTROL,
  FEATURE_REVEAL,
  FEATURE_DICE,
  FEATURE_POINTER,
  FEATURE_TURN,
  FEATURE_SPECTATE,
];

// Instance ids are short counters, but leave room for any scheme.
export const MAX_POINTER_ID = 64;

const MAX_FEATURES = 20;

export interface PeerInfo {
  playerId: PlayerId;
  name: string;
  appVersion: string;
  // Absent from builds older than any feature.
  features?: string[];
  // Here to watch, not to play; never set by older builds.
  spectator?: boolean;
}

export const hasFeature = (info: PeerInfo, feature: string) =>
  info.features?.includes(feature) ?? false;

// Cards one player shows another. Ids are the sender's own, so the
// receiver can tell which reveal an end belongs to.
export type RevealChange =
  | { op: 'show'; id: number; source: ShowingSource; cards: CardRef[] }
  | { op: 'end'; id: number };

export interface RosterEntry {
  playerId: PlayerId;
  name: string;
  seat: number;
  // Watching only. Only builds that announce FEATURE_SPECTATE are sent
  // spectators at all.
  spectator?: boolean;
}

export const MAX_DICE = 10;

export type RollRequest =
  | { type: 'die'; sides: number }
  | { type: 'coin' }
  | { type: 'dice'; count: number; sides: number }
  | { type: 'planar' };

// A planar die has one chaos face, one planeswalker face and four blanks.
export const planarFaces = [
  'chaos',
  'planeswalk',
  'blank',
  'blank',
  'blank',
  'blank',
] as const;

export type PlanarFace = (typeof planarFaces)[number];

export type RollResult =
  | { type: 'die'; sides: number; result: number }
  | { type: 'coin'; result: 'heads' | 'tails' }
  | { type: 'dice'; sides: number; results: number[] }
  | { type: 'planar'; result: PlanarFace };

// Rolls only a host announcing FEATURE_DICE can make.
export const needsDiceFeature = (roll: { type: string }) =>
  roll.type === 'dice' || roll.type === 'planar';

// Shared randomness: only the host rolls, for whoever asked.
export interface TableEvent {
  id: number;
  by: PlayerId;
  byName: string;
  roll: RollResult;
}

interface Envelope {
  v: typeof PROTOCOL_VERSION;
  // Per sender and connection; receivers drop anything not newer.
  seq: number;
  from: PlayerId;
}

export type NetPayload =
  | ({ kind: 'hello' } & PeerInfo)
  // The sender's whole public view; null when they have no game open.
  | { kind: 'public'; view: PublicView | null }
  | { kind: 'bye' }
  // Host only: everyone in the pod, including the receiver.
  | { kind: 'roster'; players: RosterEntry[] }
  // To the host only; never relayed.
  | { kind: 'roll'; request: RollRequest }
  // Host only: the outcome of a roll, for everyone.
  | ({ kind: 'event' } & TableEvent)
  // One line of the sender's action log, built from public information.
  // Added within v2: older v2 builds drop it as an unknown kind.
  | { kind: 'log'; text: string }
  // The sender's play area background, named by the hash of the bytes
  // that follow, or null for the bare table. Added within v2 as well.
  | { kind: 'mat'; id: string | null; data: string | null }
  // The back of the sender's cards, sent just like a mat. Added within
  // v2 as well: older builds show their own back for everyone.
  | { kind: 'back'; id: string | null; data: string | null }
  // A permanent changing hands, for one player only: the host passes it
  // on to that seat alone. Added within v2, behind FEATURE_CONTROL.
  | { kind: 'control'; to: PlayerId; change: ControlChange }
  // Cards shown to one player only, routed exactly like control. Added
  // within v2, behind FEATURE_REVEAL.
  | { kind: 'reveal'; to: PlayerId; change: RevealChange }
  // The sender's permanent under their pointer, by their own instance id,
  // or null for none. Added within v2, behind FEATURE_POINTER.
  | { kind: 'pointer'; instanceId: string | null }
  // The sender ended their turn and passes it to the named player. The
  // log line goes as an ordinary log message. Behind FEATURE_TURN.
  | { kind: 'turn'; to: PlayerId }
  // Host only, to one guest just before it closes their link: why they
  // could not have a seat. Added within v2; older builds drop it.
  | { kind: 'refused'; reason: string };

export type NetMessage = Envelope & NetPayload;

export class ProtocolError extends Error {
  constructor(message: string) {
    super(`bad message: ${message}`);
    this.name = 'ProtocolError';
  }
}

type Fields = Record<string, unknown>;

// A peer on another protocol version; worth telling the user about.
export class VersionError extends ProtocolError {
  constructor(readonly version: unknown) {
    super(`unsupported version ${JSON.stringify(version)}`);
    this.name = 'VersionError';
  }
}

const fail = (message: string): never => {
  throw new ProtocolError(message);
};

const isObject = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const object = (value: unknown, what: string): Fields =>
  isObject(value) ? value : fail(`${what} must be an object`);

const text = (
  fields: Fields,
  key: string,
  { max = 200, allowEmpty = false } = {}
): string => {
  const value = fields[key];
  if (
    typeof value !== 'string' ||
    value.length > max ||
    (!allowEmpty && value.length === 0)
  ) {
    return fail(`${key} must be a string of at most ${max} chars`);
  }
  return value;
};

const int = (fields: Fields, key: string, min: number, max: number) => {
  const value = fields[key];
  if (!Number.isInteger(value) || (value as number) < min) {
    return fail(`${key} must be an integer in ${min}..${max}`);
  }
  if ((value as number) > max) return fail(`${key} is larger than ${max}`);
  return value as number;
};

const bool = (fields: Fields, key: string): boolean =>
  typeof fields[key] === 'boolean'
    ? (fields[key] as boolean)
    : fail(`${key} must be a boolean`);

const list = (value: unknown, key: string, max: number): unknown[] =>
  Array.isArray(value) && value.length <= max
    ? value
    : fail(`${key} must be an array of at most ${max} items`);

const MAX_ZONE_CARDS = 500;
const MAX_COUNT = 1000;
const MAX_LIFE = 1_000_000;
const MAX_COORD = 100_000;

const counters = (fields: Fields, key: string): Record<string, number> => {
  const value = object(fields[key], key);
  const entries = Object.entries(value);
  if (entries.length > 50) fail(`${key} has too many entries`);
  return Object.fromEntries(
    entries.map(([name]) => {
      if (name.length === 0 || name.length > 40) fail(`${key} name`);
      return [name, int(value, name, 0, MAX_LIFE)];
    })
  );
};

const position = (value: unknown): Position | null => {
  if (value === null) return null;
  const fields = object(value, 'position');
  const coord = (key: 'x' | 'y') => {
    const n = fields[key];
    if (typeof n !== 'number' || !Number.isFinite(n)) {
      return fail(`position.${key} must be a finite number`);
    }
    return Math.max(-MAX_COORD, Math.min(MAX_COORD, n));
  };
  return { x: coord('x'), y: coord('y') };
};

// Optional so views from builds without attachments still parse.
const attachedTo = (fields: Fields, zone: PublicZoneId): string | null => {
  const value = fields.attachedTo;
  if (value === undefined || value === null) return null;
  const host = text(fields, 'attachedTo');
  return zone === 'battlefield' ? host : null;
};

// Hand-set permanent state, added within v2: older builds rebuild cards
// from the fields they know, so they simply never see it.
const cardState = (fields: Fields) => ({
  ...(fields.doesntUntap !== undefined &&
    bool(fields, 'doesntUntap') && { doesntUntap: true as const }),
  ...(fields.ptOverride !== undefined && {
    ptOverride: parsePtOverride(fields.ptOverride, fail),
  }),
  ...(fields.abilities !== undefined && {
    abilities: parseAbilities(fields.abilities, 'abilities', fail),
  }),
});

const cardView = (value: unknown, zone: PublicZoneId): CardView => {
  const fields = object(value, 'card');
  if (fields.zone !== zone) fail(`card in ${zone} claims another zone`);
  const faceDown = bool(fields, 'faceDown');
  return {
    instanceId: text(fields, 'instanceId'),
    // A face-down card's identity is never shown, whatever the peer sent.
    ref:
      faceDown || fields.ref === null ? null : parseCardRef(fields.ref, fail),
    owner: text(fields, 'owner'),
    controller: text(fields, 'controller'),
    zone,
    position: zone === 'battlefield' ? position(fields.position) : null,
    tapped: bool(fields, 'tapped'),
    faceDown,
    faceIndex: faceDown ? 0 : int(fields, 'faceIndex', 0, 3),
    counters: counters(fields, 'counters'),
    isToken: bool(fields, 'isToken'),
    attachedTo: attachedTo(fields, zone),
    ...(fields.isCommander !== undefined &&
      bool(fields, 'isCommander') && {
        isCommander: true,
        commanderCasts: int(fields, 'commanderCasts', 0, MAX_COUNT),
      }),
    ...(zone === 'battlefield' && cardState(fields)),
  };
};

const MAX_DAMAGE_SOURCES = 50;
const MAX_DUMMIES = 8;

// Views from builds without commander support simply have none.
const optionalList = (value: unknown, key: string, max: number) =>
  value === undefined ? [] : list(value, key, max);

const commanderDamage = (value: unknown): CommanderDamage[] =>
  optionalList(value, 'commanderDamage', MAX_DAMAGE_SOURCES).map((item) => {
    const fields = object(item, 'commanderDamage');
    return {
      source: text(fields, 'source'),
      name: text(fields, 'name'),
      damage: int(fields, 'damage', 0, MAX_LIFE),
    };
  });

const dummy = (value: unknown): DummyOpponent => {
  const fields = object(value, 'dummy');
  return {
    id: text(fields, 'id', { max: 64 }),
    name: text(fields, 'name', { max: 64 }),
    life: int(fields, 'life', -MAX_LIFE, MAX_LIFE),
    commanderDamage: commanderDamage(fields.commanderDamage),
  };
};

const MAX_TURN = 100_000;
const revealSources: readonly RevealSource[] = ['hand', 'libraryTop', 'card'];

// Turn and phase are optional, for views from builds without them.
const turnFields = (fields: Fields): { turn?: number; phase?: Phase } => ({
  ...(fields.turn !== undefined && { turn: int(fields, 'turn', 0, MAX_TURN) }),
  ...(fields.phase !== undefined && {
    phase: (phases as readonly unknown[]).includes(fields.phase)
      ? (fields.phase as Phase)
      : fail('phase is unknown'),
  }),
});

const revealed = (value: unknown): RevealView | null => {
  if (value === null) return null;
  const fields = object(value, 'revealed');
  if (!(revealSources as readonly unknown[]).includes(fields.source)) {
    fail('revealed.source is unknown');
  }
  return {
    source: fields.source as RevealSource,
    cards: list(fields.cards, 'revealed.cards', MAX_REVEALED_CARDS).map((ref) =>
      parseCardRef(ref, fail)
    ),
    ...(fields.faceDown === true && { faceDown: true }),
    ...(fields.search === true && { search: true }),
  };
};

const MAX_REVEAL_ID = Number.MAX_SAFE_INTEGER;

const showing = (value: unknown): ShowingView | null => {
  if (value === null) return null;
  const fields = object(value, 'showing');
  return {
    to: text(fields, 'to'),
    source: parseShowingSource(fields.source, fail),
    count: int(fields, 'count', 1, MAX_REVEALED_CARDS),
  };
};

const revealChange = (value: unknown): RevealChange => {
  const fields = object(value, 'change');
  switch (fields.op) {
    case 'show':
      return {
        op: 'show',
        id: int(fields, 'id', 1, MAX_REVEAL_ID),
        source: parseShowingSource(fields.source, fail),
        cards: list(fields.cards, 'change.cards', MAX_REVEALED_CARDS).map(
          (ref) => parseCardRef(ref, fail)
        ),
      };
    case 'end':
      return { op: 'end', id: int(fields, 'id', 1, MAX_REVEAL_ID) };
    default:
      return fail('unknown reveal change');
  }
};

const permanentState = (fields: Fields): PermanentState => {
  const faceDown = bool(fields, 'faceDown');
  return {
    tapped: bool(fields, 'tapped'),
    faceDown,
    faceIndex: int(fields, 'faceIndex', 0, 3),
    counters: counters(fields, 'counters'),
    ...(fields.commanderCasts !== undefined && {
      commanderCasts: int(fields, 'commanderCasts', 0, MAX_COUNT),
    }),
    ...cardState(fields),
  };
};

// A lent card's id is one of its owner's, so it can never collide with
// the receiver's own cards.
const lentCard = (value: unknown, owner: PlayerId): LentCard => {
  const fields = object(value, 'card');
  const instanceId = text(fields, 'instanceId');
  if (!instanceId.startsWith(`${owner}:`)) fail('card is not the sender’s');
  return {
    ...permanentState(fields),
    instanceId,
    ref: parseCardRef(fields.ref, fail),
    isToken: bool(fields, 'isToken'),
    ...(fields.isCommander !== undefined &&
      bool(fields, 'isCommander') && { isCommander: true }),
  };
};

const controlChange = (value: unknown, from: PlayerId): ControlChange => {
  const fields = object(value, 'change');
  switch (fields.op) {
    case 'give':
      return { op: 'give', card: lentCard(fields.card, from) };
    case 'return': {
      if (!(zoneIds as readonly unknown[]).includes(fields.to)) {
        fail('change.to is not a zone');
      }
      return {
        op: 'return',
        instanceId: text(fields, 'instanceId'),
        to: fields.to as ZoneId,
        ...(fields.index !== undefined && {
          index: int(fields, 'index', 0, MAX_ZONE_CARDS),
        }),
        ...(fields.shuffle !== undefined && {
          shuffle: bool(fields, 'shuffle'),
        }),
        state: permanentState(object(fields.state, 'state')),
      };
    }
    case 'recall':
      return { op: 'recall' };
    default:
      return fail('unknown control change');
  }
};

// A saved game replays the control changes it logged, so it checks them
// the way a peer's message is checked.
export const parseControlChange = (
  value: unknown,
  from: PlayerId
): ControlChange => controlChange(value, from);

const features = (value: unknown): string[] | undefined => {
  if (value === undefined) return undefined;
  return list(value, 'features', MAX_FEATURES)
    .filter((item): item is string => typeof item === 'string')
    .filter((item) => item.length > 0 && item.length <= 40);
};

const publicZones: PublicZoneId[] = [
  'battlefield',
  'graveyard',
  'exile',
  'command',
];

// Rebuilds a peer's view from known fields only, so nothing unexpected
// reaches the board.
export const parsePublicView = (value: unknown): PublicView => {
  const fields = object(value, 'view');
  const zones = object(fields.zones, 'zones');
  return {
    seq: int(fields, 'seq', 0, Number.MAX_SAFE_INTEGER),
    playerId: text(fields, 'playerId'),
    name: text(fields, 'name', { max: 64 }),
    life: int(fields, 'life', -MAX_LIFE, MAX_LIFE),
    counters: counters(fields, 'counters'),
    mulligans: int(fields, 'mulligans', 0, MAX_COUNT),
    keptHand: bool(fields, 'keptHand'),
    zones: Object.fromEntries(
      publicZones.map((zone) => [
        zone,
        list(zones[zone], zone, MAX_ZONE_CARDS).map((card) =>
          cardView(card, zone)
        ),
      ])
    ) as Record<PublicZoneId, CardView[]>,
    handCount: int(fields, 'handCount', 0, MAX_COUNT),
    libraryCount: int(fields, 'libraryCount', 0, MAX_COUNT),
    // Added within v2: a count only, never the sideboard's cards.
    ...(fields.sideboardCount !== undefined && {
      sideboardCount: int(fields, 'sideboardCount', 0, MAX_COUNT),
    }),
    commanderDamage: commanderDamage(fields.commanderDamage),
    dummies: optionalList(fields.dummies, 'dummies', MAX_DUMMIES).map(dummy),
    ...turnFields(fields),
    ...(fields.revealed !== undefined && {
      revealed: revealed(fields.revealed),
    }),
    // Added within v2, like the rest of these: older builds rebuild a
    // view from the fields they know, so they simply never see it.
    ...(fields.topCard !== undefined && {
      topCard:
        fields.topCard === null ? null : parseCardRef(fields.topCard, fail),
    }),
    // Added within v2; older builds rebuild views without it.
    ...(fields.libraryActivity !== undefined && {
      libraryActivity: parseLibraryActivity(fields.libraryActivity, fail),
    }),
    // Added within v2 as well; an unknown source reads as 'other'.
    ...(fields.showing !== undefined && { showing: showing(fields.showing) }),
  };
};

const roster = (value: unknown): RosterEntry[] => {
  const players = list(value, 'players', MAX_TABLE_SEATS).map((item) => {
    const fields = object(item, 'player');
    return {
      playerId: text(fields, 'playerId'),
      name: text(fields, 'name', { max: 64 }),
      seat: int(fields, 'seat', HOST_SEAT, MAX_TABLE_SEATS),
      ...(fields.spectator === true && { spectator: true }),
    };
  });
  if (players.filter((p) => !p.spectator).length > MAX_SEATS) {
    fail(`roster has more than ${MAX_SEATS} players`);
  }
  const unique = (key: 'playerId' | 'seat') =>
    new Set(players.map((p) => p[key])).size === players.length;
  if (!unique('playerId') || !unique('seat')) fail('roster has duplicates');
  return players;
};

const dieSides = (fields: Fields) => int(fields, 'sides', 2, MAX_DIE_SIDES);

export const parseRollRequest = (value: unknown): RollRequest => {
  const fields = object(value, 'request');
  switch (fields.type) {
    case 'die':
      return { type: 'die', sides: dieSides(fields) };
    case 'coin':
      return { type: 'coin' };
    case 'dice':
      return {
        type: 'dice',
        count: int(fields, 'count', 2, MAX_DICE),
        sides: dieSides(fields),
      };
    case 'planar':
      return { type: 'planar' };
    default:
      return fail('unknown roll');
  }
};

const rollResult = (value: unknown): RollResult => {
  const fields = object(value, 'roll');
  switch (fields.type) {
    case 'die': {
      const sides = dieSides(fields);
      return { type: 'die', sides, result: int(fields, 'result', 1, sides) };
    }
    case 'coin':
      if (fields.result !== 'heads' && fields.result !== 'tails') {
        return fail('a coin lands heads or tails');
      }
      return { type: 'coin', result: fields.result };
    case 'dice': {
      const sides = dieSides(fields);
      const results = list(fields.results, 'results', MAX_DICE).map((n) =>
        Number.isInteger(n) && (n as number) >= 1 && (n as number) <= sides
          ? (n as number)
          : fail(`results must be integers in 1..${sides}`)
      );
      if (results.length < 2) fail('dice need at least two results');
      return { type: 'dice', sides, results };
    }
    case 'planar':
      return (planarFaces as readonly unknown[]).includes(fields.result)
        ? { type: 'planar', result: fields.result as PlanarFace }
        : fail('a planar die lands chaos, planeswalk or blank');
    default:
      return fail('unknown roll');
  }
};

// Log lines are shown as plain text on every board; keep them one short
// line whatever the sender put in.
export const cleanLogText = (value: string): string => {
  const line = value.replace(/\p{Cc}+/gu, ' ').trim();
  return line.length > MAX_LOG_TEXT
    ? `${line.slice(0, MAX_LOG_TEXT - 1)}…`
    : line;
};

const byteLength = (raw: string) => new TextEncoder().encode(raw).length;

export const parseNetMessage = (raw: unknown): NetMessage => {
  if (typeof raw !== 'string') return fail('not text');
  if (raw.length > MAX_MESSAGE_BYTES || byteLength(raw) > MAX_MESSAGE_BYTES) {
    return fail(`larger than ${MAX_MESSAGE_BYTES} bytes`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return fail('not JSON');
  }
  const fields = object(parsed, 'message');
  if (fields.v !== PROTOCOL_VERSION) throw new VersionError(fields.v);
  const envelope: Envelope = {
    v: PROTOCOL_VERSION,
    seq: int(fields, 'seq', 1, Number.MAX_SAFE_INTEGER),
    from: text(fields, 'from'),
  };

  switch (fields.kind) {
    case 'hello': {
      const playerId = text(fields, 'playerId');
      if (playerId !== envelope.from) fail('hello is for another player');
      const announced = features(fields.features);
      return {
        ...envelope,
        kind: 'hello',
        playerId,
        name: text(fields, 'name', { max: 64 }),
        appVersion: text(fields, 'appVersion', { max: 64 }),
        ...(announced && { features: announced }),
        ...(fields.spectator === true && { spectator: true }),
      };
    }
    case 'public': {
      const view = fields.view === null ? null : parsePublicView(fields.view);
      if (view && view.playerId !== envelope.from) {
        fail('public view is for another player');
      }
      return { ...envelope, kind: 'public', view };
    }
    case 'bye':
      return { ...envelope, kind: 'bye' };
    case 'roster':
      return { ...envelope, kind: 'roster', players: roster(fields.players) };
    case 'roll':
      return {
        ...envelope,
        kind: 'roll',
        request: parseRollRequest(fields.request),
      };
    case 'event':
      return {
        ...envelope,
        kind: 'event',
        id: int(fields, 'id', 1, Number.MAX_SAFE_INTEGER),
        by: text(fields, 'by'),
        byName: text(fields, 'byName', { max: 64 }),
        roll: rollResult(fields.roll),
      };
    case 'mat':
    case 'back': {
      const kind = fields.kind;
      if (fields.id === null) {
        return { ...envelope, kind, id: null, data: null };
      }
      const id = text(fields, 'id', { max: MAT_ID_LENGTH });
      if (!isMatId(id)) fail(`${kind} id is not a mat id`);
      return {
        ...envelope,
        kind,
        id,
        // Checked against the id by the mat store, which is the only
        // thing that makes it safe to keep.
        data: text(fields, 'data', { max: MAX_MAT_DATA_CHARS }),
      };
    }
    case 'control':
      return {
        ...envelope,
        kind: 'control',
        to: text(fields, 'to'),
        change: controlChange(fields.change, envelope.from),
      };
    case 'reveal':
      return {
        ...envelope,
        kind: 'reveal',
        to: text(fields, 'to'),
        change: revealChange(fields.change),
      };
    case 'pointer':
      return {
        ...envelope,
        kind: 'pointer',
        instanceId:
          fields.instanceId === null
            ? null
            : text(fields, 'instanceId', { max: MAX_POINTER_ID }),
      };
    case 'turn':
      return { ...envelope, kind: 'turn', to: text(fields, 'to') };
    case 'refused':
      return {
        ...envelope,
        kind: 'refused',
        reason: cleanLogText(text(fields, 'reason', { max: MAX_LOG_TEXT })),
      };
    case 'log': {
      const line = cleanLogText(text(fields, 'text', { max: MAX_LOG_TEXT }));
      if (line.length === 0) fail('log text is empty');
      return { ...envelope, kind: 'log', text: line };
    }
    default:
      return fail(`unknown kind ${JSON.stringify(fields.kind)}`);
  }
};

export const encodeNetMessage = (message: NetMessage): string =>
  JSON.stringify(message);

// Remote instance ids get the peer's prefix so they can never collide with
// local ones, in React keys or anywhere else.
export const namespaceView = (
  view: PublicView,
  peerId: PlayerId
): PublicView => ({
  ...view,
  zones: Object.fromEntries(
    Object.entries(view.zones).map(([zone, cards]) => [
      zone,
      cards.map((card) => ({
        ...card,
        instanceId: `${peerId}/${card.instanceId}`,
        attachedTo: card.attachedTo && `${peerId}/${card.attachedTo}`,
      })),
    ])
  ) as Record<PublicZoneId, CardView[]>,
});
