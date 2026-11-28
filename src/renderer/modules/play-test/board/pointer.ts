// The board's own permanent under the pointer, told to main for the pod.
// Crossing from one card to the next leaves and enters in one breath, so
// the change is sent a moment later, as one message instead of two.
export const POINTER_DELAY_MS = 60;

let current: string | null = null;
let sent: string | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;

const flush = () => {
  timer = null;
  if (current === sent) return;
  const attempt = current;
  const before = sent;
  sent = attempt;
  window.api.setPointer(attempt).catch((err: unknown) => {
    // Not delivered, so the same card may be tried again.
    if (sent === attempt) sent = before;
    console.error('[play-test] could not share the pointer', err);
  });
};

const schedule = () => {
  timer ??= setTimeout(flush, POINTER_DELAY_MS);
};

export const pointAt = (instanceId: string) => {
  current = instanceId;
  schedule();
};

// Only clears the card it was on; a later enter may already have moved it.
export const pointAway = (instanceId: string) => {
  if (current !== instanceId) return;
  current = null;
  schedule();
};

// For tests: forget what was sent.
export const resetPointer = () => {
  if (timer) clearTimeout(timer);
  timer = null;
  current = null;
  sent = null;
};
