import '../styles.css';

import type { OpponentState } from '@shared/net/remoteViews';
import { createRoot } from 'react-dom/client';

import { watchForErrors } from '../debug';
import { createViewStore } from '../modules/play-test/viewStore';
import Spectate from '../modules/spectate/Spectate';
import { CardPreviewProvider } from '../ui/CardPreview';
import { ContextMenuProvider } from '../ui/ContextMenuProvider';

watchForErrors('spectate');

const container = document.getElementById('spectate');

if (container) {
  const opponent = createViewStore<OpponentState>({
    subscribe: window.api.onOpponentView,
    fetch: window.api.getOpponentView,
  });
  createRoot(container).render(
    <ContextMenuProvider>
      <CardPreviewProvider>
        <Spectate opponent={opponent} />
      </CardPreviewProvider>
    </ContextMenuProvider>
  );
}
