export const CLICK_SOUND_STORAGE_KEY = 'khatapos_click_sound_enabled';

export const INTERACTIVE_FEEDBACK_SELECTOR = [
  'button',
  'a[href]',
  'select',
  'summary',
  'input[type="checkbox"]',
  'input[type="radio"]',
  '[role="button"]',
  '[role="tab"]',
  '[role="menuitem"]',
  '[role="option"]',
  '[role="switch"]',
  'label.cursor-pointer',
  '[data-ripple="true"]',
].join(', ');

let cachedClickSoundEnabled: boolean | null = null;
let sharedAudioContext: AudioContext | null = null;
let lastClickSoundAt = 0;

export function readStoredClickSoundEnabled(): boolean {
  try {
    if (typeof localStorage === 'undefined') {
      cachedClickSoundEnabled = true;
      return true;
    }
    const raw = localStorage.getItem(CLICK_SOUND_STORAGE_KEY);
    if (raw === null) {
      cachedClickSoundEnabled = true;
      return true;
    }
    const normalized = raw.trim().toLowerCase();
    if (normalized === 'false' || normalized === '0' || normalized === 'off') {
      cachedClickSoundEnabled = false;
      return false;
    }
    if (normalized === 'true' || normalized === '1' || normalized === 'on') {
      cachedClickSoundEnabled = true;
      return true;
    }
    cachedClickSoundEnabled = true;
    return true;
  } catch {
    cachedClickSoundEnabled = true;
    return true;
  }
}

export function saveStoredClickSoundEnabled(enabled: boolean): boolean {
  const clean = Boolean(enabled);
  cachedClickSoundEnabled = clean;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(CLICK_SOUND_STORAGE_KEY, clean ? 'true' : 'false');
    }
  } catch {
    // Ignore storage quota/privacy mode errors safely
  }
  return clean;
}

export function isClickSoundEnabledSync(): boolean {
  if (cachedClickSoundEnabled === null) {
    return readStoredClickSoundEnabled();
  }
  return cachedClickSoundEnabled;
}

export function resetClickFeedbackCacheForTests(): void {
  cachedClickSoundEnabled = null;
  lastClickSoundAt = 0;
}

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const win = window as Window & {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  };
  const Ctor = win.AudioContext || win.webkitAudioContext;
  if (!Ctor) return null;
  if (!sharedAudioContext || sharedAudioContext.state === 'closed') {
    try {
      sharedAudioContext = new Ctor();
    } catch {
      return null;
    }
  }
  return sharedAudioContext;
}

export function playClickSound(force = false): void {
  if (!force && !isClickSoundEnabledSync()) return;

  const nowMs = Date.now();
  if (nowMs - lastClickSoundAt < 35) return;
  lastClickSoundAt = nowMs;

  const ctx = getAudioContext();
  if (!ctx) return;

  try {
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => undefined);
    }

    const startTime = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    // Soft, crisp offline micro-tap sound (~20ms)
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, startTime);
    osc.frequency.exponentialRampToValueAtTime(260, startTime + 0.018);

    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.linearRampToValueAtTime(0.065, startTime + 0.0018);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.022);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.onended = () => {
      try {
        osc.disconnect();
        gain.disconnect();
      } catch {
        // ignore disconnect errors
      }
    };

    osc.start(startTime);
    osc.stop(startTime + 0.025);
  } catch {
    // Gracefully ignore audio errors on restricted environments
  }
}

interface TargetLike {
  nodeType?: number;
  parentElement?: TargetLike | null;
  closest?: (selector: string) => Element | null;
  matches?: (selector: string) => boolean;
  hasAttribute?: (name: string) => boolean;
  getAttribute?: (name: string) => string | null;
  disabled?: boolean;
  getBoundingClientRect?: () => { width: number; height: number; left: number; top: number };
}

export function findInteractiveFeedbackTarget(
  eventTarget: EventTarget | TargetLike | null,
  viewport?: { width: number; height: number }
): Element | null {
  if (!eventTarget || typeof eventTarget !== 'object') return null;

  let current: TargetLike | null = eventTarget as TargetLike;
  if (current.nodeType === 3 && current.parentElement) {
    current = current.parentElement;
  }

  let matched: Element | null = null;
  if (typeof current.closest === 'function') {
    matched = current.closest(INTERACTIVE_FEEDBACK_SELECTOR);
  } else {
    while (current) {
      if (typeof current.matches === 'function' && current.matches(INTERACTIVE_FEEDBACK_SELECTOR)) {
        matched = current as unknown as Element;
        break;
      }
      current = current.parentElement || null;
    }
  }

  if (!matched) return null;

  const candidate = matched as unknown as TargetLike;

  // Explicit opt-out on target or ancestor
  if (typeof candidate.closest === 'function' && candidate.closest('[data-no-ripple="true"]')) {
    return null;
  }
  if (typeof candidate.getAttribute === 'function' && candidate.getAttribute('data-no-ripple') === 'true') {
    return null;
  }

  // Never feedback disabled interactive controls
  if (
    candidate.disabled === true ||
    (typeof candidate.hasAttribute === 'function' && candidate.hasAttribute('disabled')) ||
    (typeof candidate.getAttribute === 'function' && candidate.getAttribute('aria-disabled') === 'true')
  ) {
    return null;
  }

  // Never leak feedback onto invisible or full-screen overlay/backdrop/splash containers
  if (typeof candidate.getBoundingClientRect === 'function') {
    const rect = candidate.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;

    const vw =
      viewport?.width ?? (typeof window !== 'undefined' ? window.innerWidth : 0);
    const vh =
      viewport?.height ?? (typeof window !== 'undefined' ? window.innerHeight : 0);
    if (vw > 0 && vh > 0 && rect.width >= vw * 0.96 && rect.height >= vh * 0.96) {
      return null;
    }
  }

  return matched;
}

function resolveRipplePalette(target: Element): { waveColor: string; pressColor: string } {
  if (typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') {
    return {
      waveColor: 'rgba(15, 23, 42, 0.12)',
      pressColor: 'rgba(15, 23, 42, 0.055)',
    };
  }

  const style = window.getComputedStyle(target);
  const bg = style.backgroundColor || '';
  const bgImage = style.backgroundImage || '';
  const hasGradientBg = Boolean(bgImage && bgImage !== 'none');
  const match = bg.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i);

  let themeWave = '';
  let themePress = '';
  if (typeof document !== 'undefined') {
    const rootStyle = window.getComputedStyle(document.documentElement);
    themeWave = rootStyle.getPropertyValue('--khata-ripple-accent').trim();
    themePress = rootStyle.getPropertyValue('--khata-press-accent').trim();
  }

  if (hasGradientBg && bgImage.includes('linear-gradient')) {
    return {
      waveColor: 'rgba(255, 255, 255, 0.28)',
      pressColor: 'rgba(255, 255, 255, 0.09)',
    };
  }

  if (match) {
    const r = Number(match[1]);
    const g = Number(match[2]);
    const b = Number(match[3]);
    const a = match[4] !== undefined ? Number(match[4]) : 1;

    if (a > 0.15) {
      const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      if (luminance < 160) {
        return {
          waveColor: 'rgba(255, 255, 255, 0.28)',
          pressColor: 'rgba(255, 255, 255, 0.09)',
        };
      }
      return {
        waveColor: themeWave || 'rgba(15, 23, 42, 0.12)',
        pressColor: themePress || 'rgba(15, 23, 42, 0.055)',
      };
    }
  }

  const isDark =
    typeof document !== 'undefined' && document.documentElement.classList.contains('dark');
  if (isDark) {
    return {
      waveColor: themeWave || 'rgba(255, 255, 255, 0.16)',
      pressColor: themePress || 'rgba(255, 255, 255, 0.06)',
    };
  }
  return {
    waveColor: themeWave || 'rgba(15, 23, 42, 0.10)',
    pressColor: themePress || 'rgba(15, 23, 42, 0.045)',
  };
}

function spawnRippleOverlay(
  target: Element,
  clientX: number | null,
  clientY: number | null,
  holdPress: boolean
): HTMLSpanElement | null {
  if (typeof document === 'undefined' || !document.body) return null;

  const rect = target.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;

  const computed = window.getComputedStyle(target);
  const { waveColor, pressColor } = resolveRipplePalette(target);

  const host = document.createElement('span');
  host.className = 'khata-ripple-host';
  host.setAttribute('aria-hidden', 'true');
  if (holdPress) {
    host.setAttribute('data-pressing', 'true');
  }
  host.style.left = `${rect.left}px`;
  host.style.top = `${rect.top}px`;
  host.style.width = `${rect.width}px`;
  host.style.height = `${rect.height}px`;
  host.style.borderTopLeftRadius = computed.borderTopLeftRadius || computed.borderRadius || '0px';
  host.style.borderTopRightRadius = computed.borderTopRightRadius || computed.borderRadius || '0px';
  host.style.borderBottomRightRadius = computed.borderBottomRightRadius || computed.borderRadius || '0px';
  host.style.borderBottomLeftRadius = computed.borderBottomLeftRadius || computed.borderRadius || '0px';
  host.style.setProperty('--khata-press-color', pressColor);

  const relX =
    clientX !== null && Number.isFinite(clientX)
      ? Math.min(Math.max(clientX - rect.left, 0), rect.width)
      : rect.width / 2;
  const relY =
    clientY !== null && Number.isFinite(clientY)
      ? Math.min(Math.max(clientY - rect.top, 0), rect.height)
      : rect.height / 2;

  const maxRadius = Math.hypot(
    Math.max(relX, rect.width - relX),
    Math.max(relY, rect.height - relY)
  );
  const diameter = Math.max(24, maxRadius * 2.1);

  const wave = document.createElement('span');
  wave.className = 'khata-ripple-wave';
  wave.style.width = `${diameter}px`;
  wave.style.height = `${diameter}px`;
  wave.style.left = `${relX - diameter / 2}px`;
  wave.style.top = `${relY - diameter / 2}px`;
  wave.style.backgroundColor = waveColor;

  host.appendChild(wave);
  document.body.appendChild(host);

  return host;
}

function scheduleHostRemoval(host: HTMLSpanElement, delayMs = 390): void {
  window.setTimeout(() => {
    host.removeAttribute('data-pressing');
    host.classList.add('khata-ripple-host-leaving');
    window.setTimeout(() => {
      if (host.parentNode) {
        host.parentNode.removeChild(host);
      }
    }, 160);
  }, delayMs);
}

interface ActivePointerRipple {
  pointerId: number;
  startX: number;
  startY: number;
  host: HTMLSpanElement;
  cancelledByMove: boolean;
}

export function initUniversalClickFeedback(): () => void {
  if (typeof document === 'undefined') {
    return () => undefined;
  }

  readStoredClickSoundEnabled();

  let activePointer: ActivePointerRipple | null = null;
  let lastPointerInteractionAt = 0;
  const handledClickEvents = new WeakSet<Event>();

  const releaseActivePress = (immediateFade = false) => {
    if (!activePointer) return;
    const { host } = activePointer;
    host.removeAttribute('data-pressing');
    if (immediateFade) {
      host.classList.add('khata-ripple-host-leaving');
    }
    activePointer = null;
  };

  const handlePointerDown = (event: PointerEvent) => {
    if (event.button !== undefined && event.button !== 0 && event.pointerType === 'mouse') {
      return;
    }
    const target = findInteractiveFeedbackTarget(event.target);
    if (!target) return;

    lastPointerInteractionAt = Date.now();
    releaseActivePress(false);

    const host = spawnRippleOverlay(target, event.clientX, event.clientY, true);
    if (!host) return;

    activePointer = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      host,
      cancelledByMove: false,
    };

    // Safety fallback cleanup in case pointerup/pointercancel never fires
    scheduleHostRemoval(host, 600);
  };

  const handlePointerMove = (event: PointerEvent) => {
    if (!activePointer || event.pointerId !== activePointer.pointerId) return;
    const dist = Math.hypot(
      event.clientX - activePointer.startX,
      event.clientY - activePointer.startY
    );
    if (dist > 10) {
      activePointer.cancelledByMove = true;
      releaseActivePress(true);
    }
  };

  const handlePointerUpOrCancel = (event: PointerEvent) => {
    if (!activePointer || event.pointerId !== activePointer.pointerId) return;
    const { host, cancelledByMove } = activePointer;
    host.removeAttribute('data-pressing');
    if (cancelledByMove) {
      host.classList.add('khata-ripple-host-leaving');
    }
    activePointer = null;
    scheduleHostRemoval(host, 240);
  };

  const handleClick = (event: MouseEvent) => {
    if (handledClickEvents.has(event)) return;
    handledClickEvents.add(event);

    const target = findInteractiveFeedbackTarget(event.target);
    if (!target) return;

    // Keyboard activation (Enter/Space) or programmatic click without prior pointerdown
    const isKeyboardOrDirectClick =
      event.detail === 0 || Date.now() - lastPointerInteractionAt > 350;
    if (isKeyboardOrDirectClick) {
      const hasCoords = event.clientX > 0 || event.clientY > 0;
      const host = spawnRippleOverlay(
        target,
        hasCoords ? event.clientX : null,
        hasCoords ? event.clientY : null,
        false
      );
      if (host) {
        scheduleHostRemoval(host, 340);
      }
    }

    const skipGlobalSound =
      typeof target.closest === 'function' &&
      Boolean(target.closest('[data-skip-global-click-sound="true"]'));
    if (!skipGlobalSound) {
      playClickSound();
    }
  };

  document.addEventListener('pointerdown', handlePointerDown, { capture: true, passive: true });
  document.addEventListener('pointermove', handlePointerMove, { capture: true, passive: true });
  document.addEventListener('pointerup', handlePointerUpOrCancel, { capture: true, passive: true });
  document.addEventListener('pointercancel', handlePointerUpOrCancel, { capture: true, passive: true });
  document.addEventListener('click', handleClick, { capture: true, passive: true });

  return () => {
    releaseActivePress(true);
    document.removeEventListener('pointerdown', handlePointerDown, { capture: true });
    document.removeEventListener('pointermove', handlePointerMove, { capture: true });
    document.removeEventListener('pointerup', handlePointerUpOrCancel, { capture: true });
    document.removeEventListener('pointercancel', handlePointerUpOrCancel, { capture: true });
    document.removeEventListener('click', handleClick, { capture: true });
  };
}
