import type { CardView } from '@shared/game';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import Card from './Card';
import { CardPreviewProvider } from './CardPreview';
import { ContextMenuProvider } from './ContextMenuProvider';

const bears: CardView = {
  instanceId: 'p1:3',
  ref: {
    id: '409f9b88-f03e-40b6-9883-68c14c37c0de',
    name: 'Grizzly Bears',
    typeLine: 'Creature — Bear',
    power: '2',
    toughness: '2',
    faces: [{ name: 'Grizzly Bears', typeLine: 'Creature — Bear' }],
  },
  owner: 'p1',
  controller: 'p1',
  zone: 'battlefield',
  position: { x: 0, y: 0 },
  tapped: false,
  faceDown: false,
  faceIndex: 0,
  counters: {},
  isToken: false,
  attachedTo: null,
};

const ui = (card: CardView) => (
  <ContextMenuProvider>
    <CardPreviewProvider>
      <Card card={card} />
    </CardPreviewProvider>
  </ContextMenuProvider>
);

const preview = () => screen.getByTestId('card-preview');

describe('CardPreview', () => {
  it('shows counters and the modified P/T on a permanent', () => {
    render(
      ui({
        ...bears,
        counters: { '+1/+1': 2, stun: 1 },
        abilities: ['flying'],
      })
    );
    fireEvent.mouseEnter(screen.getByTestId('card'));

    const shown = within(preview());
    expect(shown.getByTestId('pt-badge')).toHaveTextContent('4/4');
    expect(shown.getByTestId('pt-counter-delta')).toHaveTextContent('+2/+2');
    const chips = shown.getAllByTestId('counter-chip');
    expect(chips.map((chip) => chip.dataset.counter)).toContain('stun');
    expect(shown.getByTestId('ability-badge')).toHaveTextContent('Flying');
  });

  it('scales the badges up to the size of the preview', () => {
    render(ui({ ...bears, counters: { '+1/+1': 1 } }));
    fireEvent.mouseEnter(screen.getByTestId('card'));

    const badges = within(preview()).getByTestId('card-preview-badges');
    const scale = Number(/scale\((.+)\)/.exec(badges.style.transform)?.[1]);
    expect(scale).toBeGreaterThan(1);
  });

  it('leaves badges off a card outside the battlefield and exile', () => {
    render(ui({ ...bears, zone: 'hand', position: null }));
    fireEvent.mouseEnter(screen.getByTestId('card'));

    expect(preview()).toBeInTheDocument();
    expect(screen.queryByTestId('card-preview-badges')).toBeNull();
  });

  it('follows counters added while the card is hovered', () => {
    const { rerender } = render(ui(bears));
    fireEvent.mouseEnter(screen.getByTestId('card'));
    expect(within(preview()).queryByTestId('pt-badge')).toBeNull();

    rerender(ui({ ...bears, counters: { '+1/+1': 1 } }));

    expect(within(preview()).getByTestId('pt-badge')).toHaveTextContent('3/3');
  });

  it('hides the preview when the hovered card turns face down', () => {
    const { rerender } = render(ui(bears));
    fireEvent.mouseEnter(screen.getByTestId('card'));
    expect(preview()).toBeInTheDocument();

    rerender(ui({ ...bears, faceDown: true }));

    expect(screen.queryByTestId('card-preview')).toBeNull();
  });

  it('shows the owner of a borrowed permanent', () => {
    render(
      <ContextMenuProvider>
        <CardPreviewProvider>
          <Card card={bears} owner="Alice's" />
        </CardPreviewProvider>
      </ContextMenuProvider>
    );
    fireEvent.mouseEnter(screen.getByTestId('card'));

    expect(within(preview()).getByTestId('owner-badge')).toHaveTextContent(
      "Alice's"
    );
  });

  it('keeps the hovered card when another panel reuses its id', () => {
    const other: CardView = {
      ...bears,
      ref: { ...bears.ref!, name: 'Island', id: 'island' },
    };
    const both = (counters: CardView['counters']) => (
      <ContextMenuProvider>
        <CardPreviewProvider>
          <Card card={{ ...bears, counters }} />
          <Card card={{ ...other, counters }} />
        </CardPreviewProvider>
      </ContextMenuProvider>
    );
    const { rerender } = render(both({}));
    fireEvent.mouseEnter(screen.getAllByTestId('card')[0]);

    rerender(both({ '+1/+1': 1 }));

    expect(within(preview()).getByAltText('Grizzly Bears')).toBeInTheDocument();
    expect(within(preview()).getByTestId('pt-badge')).toHaveTextContent('3/3');
  });
});
