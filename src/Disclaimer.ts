/**
 * Disclaimer gate: the player must tick the box and click "I agree" before the
 * game (or the map select) loads. Acceptance is remembered in this browser;
 * bump VERSION when the wording changes so everyone is asked again.
 */
const VERSION = '1';
const STORAGE_KEY = 'manualshift.disclaimerAccepted';

function $(id: string) {
  return document.getElementById(id)!;
}

function accepted(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === VERSION;
  } catch {
    return false; // storage blocked: ask every time
  }
}

function remember() {
  try {
    localStorage.setItem(STORAGE_KEY, VERSION);
  } catch {
    /* storage blocked: nothing to remember */
  }
}

export function disclaimerOpen(): boolean {
  return !$('disclaimer').classList.contains('hidden');
}

function open(reviewOnly: boolean): Promise<void> {
  const modal = $('disclaimer');
  const check = $('disclaimer-check') as HTMLInputElement;
  const agree = $('disclaimer-agree') as HTMLButtonElement;
  const leave = $('disclaimer-leave') as HTMLButtonElement;

  check.checked = reviewOnly;
  agree.disabled = !reviewOnly;
  agree.textContent = reviewOnly ? 'Close' : 'I agree';
  leave.classList.toggle('hidden', reviewOnly);
  modal.classList.remove('hidden');
  modal.scrollTop = 0;

  return new Promise((resolve) => {
    check.onchange = () => {
      agree.disabled = !check.checked;
    };
    agree.onclick = () => {
      if (!check.checked) return;
      remember();
      modal.classList.add('hidden');
      resolve();
    };
    leave.onclick = () => {
      if (history.length > 1) history.back();
      else location.href = 'about:blank';
    };
  });
}

/** Resolves once the player has agreed (immediately if they already did in this browser). */
export function requireDisclaimer(): Promise<void> {
  wireLinks();
  return accepted() ? Promise.resolve() : open(false);
}

let wired = false;
/** "Disclaimer" links let the player read it again at any time. */
function wireLinks() {
  if (wired) return;
  wired = true;
  document.querySelectorAll<HTMLAnchorElement>('.show-disclaimer').forEach((a) =>
    a.addEventListener('click', (e) => {
      e.preventDefault();
      void open(true);
    }),
  );
}
