import type { CardView } from '@shared/game';
import {
  createContext,
  type ReactNode,
  type RefObject,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import CardArt from './CardArt';
import CardBadges from './CardBadges';
import type { HoverKey, HoverKeyHandler } from './hoverKeys';

// Read when a key is pressed, so it always holds the card's latest view.
export type HoverKeysRef = RefObject<HoverKeyHandler | undefined>;

interface Preview {
  // reveal lets the owner preview their own face-down card.
  show(
    card: CardView,
    clientX: number,
    reveal?: boolean,
    options?: ShowOptions
  ): void;
  hide(instanceId: string): void;
  // A newer view of the card the source is showing, so counters added
  // while it is hovered show on the preview too.
  refresh(
    source: PreviewSource,
    card: CardView,
    reveal: boolean,
    owner: string | null
  ): void;
  // Tracks the hovered card even when it shows no preview (face down).
  hover(keys: HoverKeysRef): void;
  unhover(keys: HoverKeysRef): void;
  // Hands a key to the hovered card; false when no card took it.
  pressHoverKey(key: HoverKey): boolean;
}

const noop: Preview = {
  show: () => {},
  hide: () => {},
  refresh: () => {},
  hover: () => {},
  unhover: () => {},
  pressHoverKey: () => false,
};

const PreviewContext = createContext<Preview>(noop);

// The badges are drawn as on a large card and scaled up to the preview,
// so they keep their place on the art without covering too much of it.
const BADGE_CARD_WIDTH = 208;

// Until the preview has been measured (or where nothing is laid out).
const estimatedScale = () =>
  (Math.min(600, window.innerHeight - 16) * (63 / 88)) / BADGE_CARD_WIDTH;

const PreviewBadges = ({
  card,
  owner,
}: {
  card: CardView;
  owner: string | null;
}) => {
  const box = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(estimatedScale);
  useLayoutEffect(() => {
    const node = box.current;
    if (!node) return;
    const measure = () => {
      const width = node.clientWidth;
      setScale(width > 0 ? width / BADGE_CARD_WIDTH : estimatedScale());
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={box} className="absolute inset-0">
      <div
        data-testid="card-preview-badges"
        className="absolute left-0 top-0 aspect-card origin-top-left"
        style={{ width: BADGE_CARD_WIDTH, transform: `scale(${scale})` }}
      >
        {card.isCommander && (
          <span
            data-testid="commander-badge"
            className="absolute left-1 top-1 rounded-full bg-slate-900/80 px-1 text-xs leading-5 text-amber-300"
          >
            ♛
          </span>
        )}
        <CardBadges card={card} owner={owner} />
      </div>
    </div>
  );
};

// Who asked for the preview: a card refreshes it only while it is the
// one shown, since cards in different panels can share an instance id.
export type PreviewSource = object;

interface ShowOptions {
  source?: PreviewSource;
  // The owner badge, for a permanent someone else controls.
  owner?: string | null;
}

interface Shown {
  card: CardView;
  // Which half of the window the pointer is in, so the preview can sit on
  // the other half instead of under the cursor.
  pointerLeft: boolean;
  owner: string | null;
  source?: PreviewSource;
}

// The same rule show applies: no art to show, or a face it may not show.
const hiddenFrom = (card: CardView, reveal: boolean) =>
  !card.ref || (card.faceDown && !reveal);

// A large preview of the hovered card. Each window has its own provider,
// so a preview only ever shows cards that window already renders.
export const CardPreviewProvider = ({
  children,
  reserveRight = 0,
}: {
  children: ReactNode;
  // Width of a right-hand panel the preview must not cover.
  reserveRight?: number;
}) => {
  const [shown, setShown] = useState<Shown | null>(null);
  const [pressed, setPressed] = useState(false);
  // Keys don't re-render anything, so the hovered card isn't state.
  const hovered = useRef<HoverKeysRef | null>(null);

  useEffect(() => {
    const down = () => setPressed(true);
    const up = () => setPressed(false);
    window.addEventListener('mousedown', down);
    window.addEventListener('mouseup', up);
    window.addEventListener('blur', up);
    return () => {
      window.removeEventListener('mousedown', down);
      window.removeEventListener('mouseup', up);
      window.removeEventListener('blur', up);
    };
  }, []);

  const preview = useMemo<Preview>(
    () => ({
      show: (card, clientX, reveal = false, options = {}) => {
        if (hiddenFrom(card, reveal)) return;
        const free = window.innerWidth - reserveRight;
        setShown({
          card,
          pointerLeft: clientX < free / 2,
          owner: options.owner ?? null,
          source: options.source,
        });
      },
      hide: (instanceId) =>
        setShown((current) =>
          current?.card.instanceId === instanceId ? null : current
        ),
      refresh: (source, card, reveal, owner) =>
        setShown((current) => {
          if (!current || current.source !== source) return current;
          if (hiddenFrom(card, reveal)) return null;
          if (current.card === card && current.owner === owner) return current;
          return { ...current, card, owner };
        }),
      hover: (keys) => {
        hovered.current = keys;
      },
      unhover: (keys) => {
        if (hovered.current === keys) hovered.current = null;
      },
      pressHoverKey: (key) => {
        const handler = hovered.current?.current;
        if (!handler) return false;
        return handler(key) !== false;
      },
    }),
    [reserveRight]
  );

  const card = shown?.card;
  const side = shown?.pointerLeft ? { right: reserveRight + 8 } : { left: 8 };

  return (
    <PreviewContext.Provider value={preview}>
      {children}
      {card?.ref && !pressed && (
        <div
          data-testid="card-preview"
          className="fixed top-2 z-45 aspect-card h-[min(600px,calc(100vh-1rem))] pointer-events-none drop-shadow-2xl"
          style={side}
        >
          <CardArt cardRef={card.ref} faceIndex={card.faceIndex} />
          {(card.zone === 'battlefield' || card.zone === 'exile') && (
            <PreviewBadges card={card} owner={shown?.owner ?? null} />
          )}
        </div>
      )}
    </PreviewContext.Provider>
  );
};

export const useCardPreview = () => useContext(PreviewContext);

// Hover keys for whatever element takes the returned mouse handlers. An
// element without a handler never takes the hover from one that has one,
// such as a card inside a wrapper that also covers its badges.
export const useHoverKeys = (handler: HoverKeyHandler | undefined) => {
  const preview = useCardPreview();
  const keys = useRef(handler);
  useEffect(() => {
    keys.current = handler;
  });
  // An element removed while hovered never gets mouseleave.
  useEffect(() => () => preview.unhover(keys), [preview]);
  return {
    onMouseEnter: () => {
      if (keys.current) preview.hover(keys);
    },
    onMouseLeave: () => preview.unhover(keys),
  };
};
