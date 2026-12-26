import '@fontsource-variable/unbounded/index.css';
import '@fontsource-variable/manrope/index.css';
import './style.css';

import { AudioEngine } from './game/audio';
import { NITRO_MIN_START, START_HULL, UNITS_TO_KMH, ZONE_NAMES, ZONE_STARTS_M, zoneIndexAt } from './game/config';
import { Game, type GameFeedback } from './game/engine';
import { formatInt, formatMeters, formatScore, formatTime, truncateGraphemes } from './game/format';
import {
  addRecord,
  loadLocalRecords,
  loadSettings,
  makeRecord,
  persistRecords,
  saveSettings,
  syncCloudRecords,
  type AddedRecord,
  type ScoreRecord,
} from './game/storage';
import {
  getTelegramName,
  initTelegram,
  openTelegramShare,
  requestFullscreenSafe,
  setRaceClosingConfirmation,
  setTelegramBackButton,
  setVerticalSwipesDisabled,
  vibrate,
} from './game/telegram';
import type { HudState, RunResult, ScreenName, Settings } from './game/types';

function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Не найден элемент #${id}`);
  return el as T;
}

// ------------------------------------------------------------------ elements

const app = byId<HTMLDivElement>('app');
const canvas = byId<HTMLCanvasElement>('game-canvas');

// menu
const btnStart = byId<HTMLButtonElement>('btn-start');
const btnBoard = byId<HTMLButtonElement>('btn-board');
const btnHelp = byId<HTMLButtonElement>('btn-help');
const btnSettings = byId<HTMLButtonElement>('btn-settings');
const btnSound = byId<HTMLButtonElement>('btn-sound');
const menuBestScore = byId<HTMLElement>('menu-best-score');
const menuBestDist = byId<HTMLElement>('menu-best-dist');
const menuBestZone = byId<HTMLElement>('menu-best-zone');

// hud
const hudEl = byId<HTMLElement>('hud');
const btnPause = byId<HTMLButtonElement>('btn-pause');
const hudScore = byId<HTMLElement>('hud-score');
const hudSpeed = byId<HTMLElement>('hud-speed');
const hudDist = byId<HTMLElement>('hud-dist');
const hudHull = byId<HTMLElement>('hud-hull');
const hullPips = Array.from(hudHull.querySelectorAll<SVGElement>('.hull-pip'));
const zonePill = byId<HTMLElement>('zone-pill');
const comboChip = byId<HTMLElement>('combo-chip');
const comboMult = byId<HTMLElement>('combo-mult');
const comboBarFill = byId<HTMLElement>('combo-bar-fill');
const zoneBanner = byId<HTMLElement>('zone-banner');
const zoneBannerName = byId<HTMLElement>('zone-banner-name');
const zoneBannerDist = byId<HTMLElement>('zone-banner-dist');
const steerHint = byId<HTMLElement>('steer-hint');
const steerDot = byId<HTMLElement>('steer-dot');
const btnNitro = byId<HTMLButtonElement>('btn-nitro');
const nitroValue = byId<HTMLElement>('nitro-value');
const nitroTag = byId<HTMLElement>('nitro-tag');
const nitroHint = byId<HTMLElement>('nitro-hint');

// dialogs
const dlgPause = byId<HTMLDialogElement>('dlg-pause');
const dlgFinish = byId<HTMLDialogElement>('dlg-finish');
const dlgBoard = byId<HTMLDialogElement>('dlg-board');
const dlgHelp = byId<HTMLDialogElement>('dlg-help');
const dlgSettings = byId<HTMLDialogElement>('dlg-settings');
const pauseScore = byId<HTMLElement>('pause-score');
const pauseDist = byId<HTMLElement>('pause-dist');
const pauseCombo = byId<HTMLElement>('pause-combo');
const btnResume = byId<HTMLButtonElement>('btn-resume');
const btnRestart = byId<HTMLButtonElement>('btn-restart');
const btnPauseMenu = byId<HTMLButtonElement>('btn-pause-menu');

const finishBadge = byId<HTMLElement>('finish-badge');
const finishScore = byId<HTMLElement>('finish-score');
const finishRank = byId<HTMLElement>('finish-rank');
const finishDist = byId<HTMLElement>('finish-dist');
const finishOvertakes = byId<HTMLElement>('finish-overtakes');
const finishNear = byId<HTMLElement>('finish-near');
const finishCombo = byId<HTMLElement>('finish-combo');
const finishMeta = byId<HTMLElement>('finish-meta');
const finishShareNote = byId<HTMLElement>('finish-share-note');
const btnAgain = byId<HTMLButtonElement>('btn-again');
const btnFinishBoard = byId<HTMLButtonElement>('btn-finish-board');
const btnShare = byId<HTMLButtonElement>('btn-share');
const btnFinishMenu = byId<HTMLButtonElement>('btn-finish-menu');

const boardList = byId<HTMLOListElement>('board-list');
const boardEmpty = byId<HTMLElement>('board-empty');
const boardNote = byId<HTMLElement>('board-note');
const btnBoardStart = byId<HTMLButtonElement>('btn-board-start');

const setSound = byId<HTMLInputElement>('set-sound');
const setVibration = byId<HTMLInputElement>('set-vibration');
const setShake = byId<HTMLInputElement>('set-shake');
const toast = byId<HTMLElement>('toast');

const menuDialogs = [dlgBoard, dlgHelp, dlgSettings];
const allDialogs = [dlgPause, dlgFinish, ...menuDialogs];

// --------------------------------------------------------------------- state

const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
const coarseQuery = window.matchMedia('(pointer: coarse)');

let screen: ScreenName = 'menu';
let settings: Settings = loadSettings();
let records: ScoreRecord[] = loadLocalRecords();
let lastResult: RunResult | null = null;
let lastAdded: AddedRecord | null = null;
let lastHud: HudState = {
  score: 0,
  speedKmh: 0,
  distanceM: 0,
  hull: START_HULL,
  nitro: 0,
  nitroActive: false,
  combo: 1,
  comboTimer: 0,
  zoneIndex: 0,
  dying: false,
};

let zoneBannerTimer = 0;
let nitroHintTimer = 0;
let steerHintTimer = 0;
let toastTimer = 0;
let shareNoteTimer = 0;
let scoreAnimId = 0;
let lastSteerOffset = 0;
let resizeQueued = false;

const hudCache = {
  score: -1,
  speed: -1,
  dist: -1,
  hull: -1,
  nitroPct: -1,
  nitroActive: false,
  combo: -1,
  zone: -1,
  timer: -1,
};

function prefersReducedMotion(): boolean {
  return motionQuery.matches;
}

// ----------------------------------------------------------- audio + engine

const audio = new AudioEngine();
audio.setMuted(!settings.sound);

const game = new Game(canvas, settings, {
  onFinish: handleFinish,
  onFeedback: handleFeedback,
  onFrame: handleFrame,
});

// ------------------------------------------------------------------- dialogs

function openDialog(d: HTMLDialogElement, focusEl?: HTMLElement): void {
  if (d.open) return;
  if (typeof d.showModal === 'function') d.showModal();
  else d.setAttribute('open', '');
  focusEl?.focus({ preventScroll: true });
  syncBackButton();
}

function closeDialog(d: HTMLDialogElement): void {
  if (!d.open) return;
  if (typeof d.close === 'function') d.close();
  else {
    d.removeAttribute('open');
    d.dispatchEvent(new Event('close'));
  }
  syncBackButton();
}

function closeAllDialogs(): void {
  for (const d of allDialogs) closeDialog(d);
}

function handleBack(): void {
  for (const d of menuDialogs) {
    if (d.open) {
      closeDialog(d);
      return;
    }
  }
  if (screen === 'playing') pauseGame();
  else if (screen === 'paused') resumeGame();
  else if (screen === 'finish') goToMenu();
}

function syncBackButton(): void {
  const modalOpen = menuDialogs.some((d) => d.open);
  setTelegramBackButton(screen !== 'menu' || modalOpen, handleBack);
}

for (const d of allDialogs) {
  let downOnBackdrop = false;
  d.addEventListener('pointerdown', (e) => {
    downOnBackdrop = e.target === d;
  });
  d.addEventListener('click', (e) => {
    const target = e.target as Element;
    if (target.closest('[data-close]')) {
      closeDialog(d);
      return;
    }
    if (e.target === d && downOnBackdrop) {
      if (d === dlgPause) resumeGame();
      else if (d !== dlgFinish) closeDialog(d);
    }
    downOnBackdrop = false;
  });
  d.addEventListener('close', () => syncBackButton());
}

dlgPause.addEventListener('cancel', (e) => {
  e.preventDefault();
  resumeGame();
});

dlgFinish.addEventListener('cancel', (e) => {
  e.preventDefault();
  goToMenu();
});

// ------------------------------------------------------------ settings + menu

function applySettings(persist = true): void {
  audio.setMuted(!settings.sound);
  game.setSettings(settings);
  if (persist) saveSettings(settings);
  btnSound.classList.toggle('is-muted', !settings.sound);
  btnSound.setAttribute('aria-pressed', String(settings.sound));
  btnSound.setAttribute('aria-label', settings.sound ? 'Выключить звук' : 'Включить звук');
  setSound.checked = settings.sound;
  setVibration.checked = settings.vibration;
  setShake.checked = settings.shake;
}

function showToast(text: string): void {
  toast.textContent = text;
  toast.classList.add('is-visible');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toast.classList.remove('is-visible'), 1900);
}

function refreshMenu(): void {
  const best = records[0];
  if (!best) {
    menuBestScore.textContent = '—';
    menuBestDist.textContent = 'Пока нет заездов';
    menuBestZone.hidden = true;
    return;
  }
  menuBestScore.textContent = formatScore(best.score);
  menuBestDist.textContent = `${formatMeters(best.distance)} · комбо ×${best.maxCombo}`;
  const zone = zoneIndexAt(best.distance);
  menuBestZone.textContent = ZONE_NAMES[zone] ?? '';
  menuBestZone.dataset.zone = String(zone);
  menuBestZone.hidden = false;
}

function renderBoard(): void {
  const empty = records.length === 0;
  boardList.replaceChildren();
  boardList.hidden = empty;
  boardEmpty.hidden = !empty;
  boardNote.hidden = empty;
  if (empty) return;

  records.forEach((rec, index) => {
    const li = document.createElement('li');
    li.className = 'board-row';

    const rank = document.createElement('span');
    rank.className = 'board-rank';
    rank.textContent = String(index + 1).padStart(2, '0');

    const who = document.createElement('div');
    who.className = 'board-who';
    const name = document.createElement('span');
    name.className = 'board-name';
    name.textContent = truncateGraphemes(rec.name, 18);
    const meta = document.createElement('span');
    meta.className = 'board-meta';
    meta.textContent = `${formatMeters(rec.distance)} · комбо ×${rec.maxCombo}`;
    who.append(name, meta);

    const score = document.createElement('span');
    score.className = 'board-score';
    score.textContent = formatScore(rec.score);

    li.append(rank, who, score);
    boardList.append(li);
  });
}

// ------------------------------------------------------------------ hud sync

function renderHull(hull: number): void {
  hullPips.forEach((pip, i) => pip.classList.toggle('is-lost', i >= hull));
  hudHull.setAttribute('aria-label', `Корпус: ${hull} из ${START_HULL}`);
}

function renderCombo(combo: number, grew: boolean): void {
  if (combo > 1) {
    comboMult.textContent = `×${combo}`;
    comboChip.classList.add('is-visible');
    if (grew && !prefersReducedMotion()) {
      comboChip.animate(
        [{ transform: 'scale(1)' }, { transform: 'scale(1.16) rotate(-3deg)' }, { transform: 'scale(1)' }],
        { duration: 320, easing: 'cubic-bezier(0.34, 1.56, 0.64, 1)' },
      );
    }
  } else {
    comboChip.classList.remove('is-visible');
  }
}

function renderNitro(pct: number, active: boolean): void {
  const ready = !active && pct >= NITRO_MIN_START;
  btnNitro.classList.toggle('is-active', active);
  btnNitro.classList.toggle('is-ready', ready);
  btnNitro.style.setProperty('--charge', String(pct));
  nitroValue.textContent = active ? '×2' : `${pct}%`;
  nitroTag.textContent = active ? 'ЖАРА' : 'НИТРО';
  btnNitro.setAttribute(
    'aria-label',
    active
      ? 'Нитро активно. Выключить ускорение'
      : ready
        ? `Нитро готово: ${pct}%. Включить ускорение`
        : `Нитро: заряд ${pct}%, нужно ${NITRO_MIN_START}%`,
  );
}

function resetRunUi(): void {
  Object.assign(hudCache, {
    score: -1,
    speed: -1,
    dist: -1,
    hull: -1,
    nitroPct: -1,
    nitroActive: false,
    combo: -1,
    zone: -1,
    timer: -1,
  });
  lastSteerOffset = 0;
  steerDot.style.transform = 'translateX(0px)';
  comboBarFill.style.transform = 'scaleX(0)';
  comboChip.classList.remove('is-visible');
  zoneBanner.classList.remove('is-visible');
  window.clearTimeout(zoneBannerTimer);
  window.clearTimeout(nitroHintTimer);
  nitroHint.classList.remove('is-visible');
  renderHull(START_HULL);
  renderNitro(0, false);
  zonePill.textContent = ZONE_NAMES[0] ?? '';
  zonePill.dataset.zone = '0';
  hudScore.textContent = '0';
  hudSpeed.textContent = '0';
  hudDist.textContent = '0 м';
  lastHud = {
    score: 0,
    speedKmh: 0,
    distanceM: 0,
    hull: START_HULL,
    nitro: 0,
    nitroActive: false,
    combo: 1,
    comboTimer: 0,
    zoneIndex: 0,
    dying: false,
  };
}

function handleFrame(hud: HudState): void {
  if (screen !== 'playing') return;
  lastHud = hud;

  if (hud.score !== hudCache.score) {
    hudCache.score = hud.score;
    hudScore.textContent = formatScore(hud.score);
  }
  if (hud.speedKmh !== hudCache.speed) {
    hudCache.speed = hud.speedKmh;
    hudSpeed.textContent = String(hud.speedKmh);
  }
  if (hud.distanceM !== hudCache.dist) {
    hudCache.dist = hud.distanceM;
    hudDist.textContent = formatMeters(hud.distanceM);
  }
  if (hud.hull !== hudCache.hull) {
    hudCache.hull = hud.hull;
    renderHull(hud.hull);
  }
  if (hud.combo !== hudCache.combo) {
    const grew = hudCache.combo !== -1 && hud.combo > hudCache.combo;
    hudCache.combo = hud.combo;
    renderCombo(hud.combo, grew);
  }
  const timer = hud.combo > 1 ? Math.round(hud.comboTimer * 100) / 100 : 0;
  if (timer !== hudCache.timer) {
    hudCache.timer = timer;
    comboBarFill.style.transform = `scaleX(${timer})`;
  }
  const pct = Math.round(hud.nitro);
  if (pct !== hudCache.nitroPct || hud.nitroActive !== hudCache.nitroActive) {
    hudCache.nitroPct = pct;
    hudCache.nitroActive = hud.nitroActive;
    renderNitro(pct, hud.nitroActive);
  }
  if (hud.zoneIndex !== hudCache.zone) {
    hudCache.zone = hud.zoneIndex;
    zonePill.textContent = ZONE_NAMES[hud.zoneIndex] ?? '';
    zonePill.dataset.zone = String(hud.zoneIndex);
  }

  const offset = Math.round(game.steer * 44 * 10) / 10;
  if (offset !== lastSteerOffset) {
    lastSteerOffset = offset;
    steerDot.style.transform = `translateX(${offset}px)`;
  }

  audio.updateEngine(hud.speedKmh / UNITS_TO_KMH, hud.nitroActive, hud.nitro, game.isSlow);
}

// ---------------------------------------------------------------- feedback

function hideSteerHint(): void {
  if (!steerHint.classList.contains('is-visible')) return;
  window.clearTimeout(steerHintTimer);
  steerHint.classList.remove('is-visible');
}

function denyNitro(): void {
  nitroHint.textContent = `нужно ${NITRO_MIN_START}%`;
  nitroHint.classList.add('is-visible');
  window.clearTimeout(nitroHintTimer);
  nitroHintTimer = window.setTimeout(() => nitroHint.classList.remove('is-visible'), 1500);
  if (!prefersReducedMotion()) {
    btnNitro.animate(
      [
        { transform: 'translateX(0)' },
        { transform: 'translateX(-5px)' },
        { transform: 'translateX(5px)' },
        { transform: 'translateX(-3px)' },
        { transform: 'translateX(0)' },
      ],
      { duration: 300, easing: 'ease-out' },
    );
  }
}

function showZoneBanner(zone: number): void {
  const idx = Math.max(0, Math.min(ZONE_NAMES.length - 1, zone));
  zoneBanner.dataset.zone = String(idx);
  zoneBannerName.textContent = ZONE_NAMES[idx] ?? '';
  zoneBannerDist.textContent = `с ${formatInt(ZONE_STARTS_M[idx] ?? 0)} м · поток плотнее`;
  zonePill.textContent = ZONE_NAMES[idx] ?? '';
  zonePill.dataset.zone = String(idx);
  zoneBanner.classList.remove('is-visible');
  void zoneBanner.offsetWidth;
  zoneBanner.classList.add('is-visible');
  window.clearTimeout(zoneBannerTimer);
  zoneBannerTimer = window.setTimeout(() => zoneBanner.classList.remove('is-visible'), 2700);
}

function handleFeedback(fb: GameFeedback): void {
  switch (fb.type) {
    case 'coin':
      audio.coin(lastHud.combo - 1);
      break;
    case 'nearMiss':
      audio.nearMiss(fb.combo % 2 === 0 ? 0.3 : -0.3);
      vibrate('light', settings.vibration);
      break;
    case 'crash':
      audio.crash();
      vibrate(fb.fatal ? 'error' : 'heavy', settings.vibration);
      if (!prefersReducedMotion()) {
        hudHull.animate(
          [
            { transform: 'translateX(0)' },
            { transform: 'translateX(-4px)' },
            { transform: 'translateX(4px)' },
            { transform: 'translateX(-2px)' },
            { transform: 'translateX(0)' },
          ],
          { duration: 340, easing: 'linear' },
        );
      }
      break;
    case 'nitroStart':
      audio.nitroOn();
      vibrate('medium', settings.vibration);
      break;
    case 'nitroEnd':
      audio.nitroOff();
      break;
    case 'nitroDeny':
      audio.deny();
      vibrate('warning', settings.vibration);
      denyNitro();
      break;
    case 'zone':
      audio.zone();
      showZoneBanner(fb.zone);
      break;
  }
}

// ------------------------------------------------------- run state machine

function startRun(): void {
  closeAllDialogs();
  endSteer();
  audio.unlock();
  resetRunUi();
  lastResult = null;
  lastAdded = null;

  screen = 'playing';
  app.dataset.screen = 'playing';
  game.startRun();
  audio.setRunActive(true);
  audio.setPaused(false);

  requestFullscreenSafe();
  setRaceClosingConfirmation(true);
  setVerticalSwipesDisabled(true);
  syncBackButton();
  vibrate('select', settings.vibration);
  hudEl.focus({ preventScroll: true });

  window.clearTimeout(steerHintTimer);
  // On narrow phones the pill must stay clear of the nitro button on the right.
  const narrow = window.innerWidth < 384;
  steerHint.textContent = coarseQuery.matches
    ? narrow
      ? 'Веди пальцем'
      : 'Веди пальцем по трассе'
    : narrow
      ? '← → · Пробел'
      : '← → — руль · Пробел — нитро';
  steerHint.classList.add('is-visible');
  steerHintTimer = window.setTimeout(() => steerHint.classList.remove('is-visible'), 4600);
}

function pauseGame(): void {
  if (screen !== 'playing') return;
  endSteer();
  hideSteerHint();
  screen = 'paused';
  app.dataset.screen = 'paused';
  game.setPaused(true);
  audio.setPaused(true);

  const hud = game.getHud();
  lastHud = hud;
  pauseScore.textContent = formatScore(hud.score);
  pauseDist.textContent = formatMeters(hud.distanceM);
  pauseCombo.textContent = `×${hud.combo}`;
  openDialog(dlgPause, btnResume);
}

function resumeGame(): void {
  if (screen !== 'paused') return;
  closeDialog(dlgPause);
  game.setPaused(false);
  audio.setPaused(false);
  screen = 'playing';
  app.dataset.screen = 'playing';
  hudEl.focus({ preventScroll: true });
  syncBackButton();
}

function goToMenu(): void {
  closeAllDialogs();
  endSteer();
  window.clearTimeout(steerHintTimer);
  steerHint.classList.remove('is-visible');
  audio.setRunActive(false);
  audio.setPaused(false);

  screen = 'menu';
  app.dataset.screen = 'menu';
  game.toMenu();
  setRaceClosingConfirmation(false);
  setVerticalSwipesDisabled(false);
  refreshMenu();
  syncBackButton();
  btnStart.focus({ preventScroll: true });
}

function animateScore(el: HTMLElement, to: number): void {
  cancelAnimationFrame(scoreAnimId);
  if (prefersReducedMotion() || to <= 0) {
    el.textContent = formatScore(to);
    return;
  }
  const duration = 820;
  const started = performance.now();
  const tick = (now: number) => {
    const t = Math.min(1, (now - started) / duration);
    const eased = 1 - Math.pow(1 - t, 3);
    el.textContent = formatScore(Math.round(to * eased));
    if (t < 1) scoreAnimId = requestAnimationFrame(tick);
  };
  scoreAnimId = requestAnimationFrame(tick);
}

function handleFinish(result: RunResult): void {
  endSteer();
  hideSteerHint();
  window.clearTimeout(zoneBannerTimer);
  zoneBanner.classList.remove('is-visible');
  audio.setRunActive(false);
  setRaceClosingConfirmation(false);

  lastResult = result;
  const added = addRecord(records, makeRecord(getTelegramName(), result.score, result.distanceM, result.maxCombo));
  lastAdded = added;
  if (added.rank >= 0) {
    records = added.records;
    persistRecords(records);
  }

  finishBadge.hidden = !added.isNewBest;
  finishScore.textContent = '0';
  finishRank.textContent =
    added.rank >= 0 ? `${added.rank + 1}-е место в рекордах` : 'В топ-10 не попал — попробуй ещё раз';
  finishDist.textContent = formatMeters(result.distanceM);
  finishOvertakes.textContent = formatInt(result.overtakes);
  finishNear.textContent = formatInt(result.nearMisses);
  finishCombo.textContent = `×${result.maxCombo}`;
  finishMeta.textContent = `Время ${formatTime(result.durationSec)} · монеты ${formatInt(result.coins)} · ${ZONE_NAMES[result.zoneIndex] ?? ''}`;
  finishShareNote.textContent = '';
  finishShareNote.classList.remove('is-visible');

  screen = 'finish';
  app.dataset.screen = 'finish';
  openDialog(dlgFinish, btnAgain);
  animateScore(finishScore, result.score);
  audio.finish(added.isNewBest);
  vibrate(added.isNewBest ? 'success' : 'warning', settings.vibration);
  refreshMenu();
  renderBoard();
  syncBackButton();
}

function noteShare(text: string): void {
  finishShareNote.textContent = text;
  finishShareNote.classList.add('is-visible');
  window.clearTimeout(shareNoteTimer);
  shareNoteTimer = window.setTimeout(() => finishShareNote.classList.remove('is-visible'), 3400);
}

async function shareResult(): Promise<void> {
  if (!lastResult) return;
  const result = lastResult;
  const text = `Проехал ${formatInt(result.distanceM)} м в «ВИРАЖ» и набрал ${formatInt(result.score)} очков. Слабо побить?`;
  const url = location.href.split('#')[0] ?? location.href;

  if (typeof navigator.share === 'function') {
    try {
      await navigator.share({ text, url });
      return;
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
    }
  }
  const tgShare = `https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(text)}`;
  if (openTelegramShare(tgShare)) return;
  try {
    await navigator.clipboard.writeText(`${text} ${url}`);
    noteShare('Результат скопирован в буфер обмена');
  } catch {
    noteShare('Не удалось открыть «Поделиться»');
  }
}

// -------------------------------------------------------------------- input

function primaryNitro(): void {
  if (screen !== 'playing') return;
  audio.unlock();
  game.toggleNitro();
}

let steerPointerId: number | null = null;
let steerAnchorX = 0;

function steerRange(): number {
  return Math.max(52, Math.min(112, window.innerWidth * 0.24));
}

function releaseSteerPointer(e: PointerEvent): void {
  if (e.pointerId !== steerPointerId) return;
  steerPointerId = null;
  game.setPointerSteer(null);
}

function endSteer(): void {
  steerPointerId = null;
  game.setPointerSteer(null);
}

canvas.addEventListener('pointerdown', (e) => {
  if (screen !== 'playing' || steerPointerId !== null) return;
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  steerPointerId = e.pointerId;
  steerAnchorX = e.clientX;
  try {
    canvas.setPointerCapture(e.pointerId);
  } catch {
    /* pointer capture may be unavailable */
  }
  e.preventDefault();
  hideSteerHint();
});

canvas.addEventListener('pointermove', (e) => {
  if (e.pointerId !== steerPointerId) return;
  const range = steerRange();
  let dx = e.clientX - steerAnchorX;
  if (dx > range) {
    steerAnchorX = e.clientX - range;
    dx = range;
  } else if (dx < -range) {
    steerAnchorX = e.clientX + range;
    dx = -range;
  }
  game.setPointerSteer(dx / range);
  e.preventDefault();
});

canvas.addEventListener('pointerup', releaseSteerPointer);
canvas.addEventListener('pointercancel', releaseSteerPointer);
canvas.addEventListener('lostpointercapture', releaseSteerPointer);
canvas.addEventListener('contextmenu', (e) => e.preventDefault());

btnNitro.addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  e.preventDefault();
  primaryNitro();
});

btnNitro.addEventListener('click', (e) => {
  // Keyboard activation (Enter) arrives as a click with detail 0; pointer taps are handled above.
  if (e.detail === 0) primaryNitro();
});

function isLeftCode(code: string): boolean {
  return code === 'ArrowLeft' || code === 'KeyA';
}

function isRightCode(code: string): boolean {
  return code === 'ArrowRight' || code === 'KeyD';
}

window.addEventListener('keydown', (e) => {
  if (screen !== 'playing' || allDialogs.some((d) => d.open)) return;

  if (isLeftCode(e.code)) {
    if (e.code === 'ArrowLeft') e.preventDefault();
    if (!e.repeat) {
      game.setKey('left', true);
      hideSteerHint();
    }
    return;
  }
  if (isRightCode(e.code)) {
    if (e.code === 'ArrowRight') e.preventDefault();
    if (!e.repeat) {
      game.setKey('right', true);
      hideSteerHint();
    }
    return;
  }
  if (e.code === 'Space' || e.code === 'ShiftLeft' || e.code === 'ShiftRight' || e.code === 'KeyN') {
    e.preventDefault();
    if (!e.repeat) primaryNitro();
    return;
  }
  if (e.code === 'KeyP' || e.code === 'Escape') {
    e.preventDefault();
    if (!e.repeat) pauseGame();
  }
});

window.addEventListener('keyup', (e) => {
  if (isLeftCode(e.code)) game.setKey('left', false);
  else if (isRightCode(e.code)) game.setKey('right', false);
});

// Losing window focus never delivers keyup: drop held steering so the car cannot lock.
window.addEventListener('blur', () => {
  game.clearInput();
  steerPointerId = null;
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) game.clearInput();
});

// ------------------------------------------------------------------ wiring

app.addEventListener('click', (e) => {
  const target = e.target as Element | null;
  if (target?.closest('.btn, .icon-btn')) {
    audio.unlock();
    audio.click();
  }
});

btnStart.addEventListener('click', startRun);
btnAgain.addEventListener('click', startRun);
btnRestart.addEventListener('click', startRun);
btnBoardStart.addEventListener('click', startRun);
btnFinishMenu.addEventListener('click', goToMenu);
btnPauseMenu.addEventListener('click', goToMenu);
btnResume.addEventListener('click', resumeGame);
btnPause.addEventListener('click', pauseGame);

btnBoard.addEventListener('click', () => {
  renderBoard();
  openDialog(dlgBoard);
});
btnFinishBoard.addEventListener('click', () => {
  renderBoard();
  openDialog(dlgBoard);
});
btnHelp.addEventListener('click', () => openDialog(dlgHelp));
btnSettings.addEventListener('click', () => openDialog(dlgSettings));
btnShare.addEventListener('click', () => {
  void shareResult();
});

btnSound.addEventListener('click', () => {
  settings = { ...settings, sound: !settings.sound };
  applySettings();
  if (settings.sound) {
    audio.unlock();
    audio.click();
  }
  vibrate('select', settings.vibration);
  showToast(settings.sound ? 'Звук включён' : 'Звук выключен');
});

setSound.addEventListener('change', () => {
  settings = { ...settings, sound: setSound.checked };
  applySettings();
  if (settings.sound) {
    audio.unlock();
    audio.click();
  }
});

setVibration.addEventListener('change', () => {
  settings = { ...settings, vibration: setVibration.checked };
  applySettings();
  if (settings.vibration) vibrate('select', true);
});

setShake.addEventListener('change', () => {
  settings = { ...settings, shake: setShake.checked };
  applySettings();
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden && screen === 'playing') pauseGame();
});

// ------------------------------------------------------------------- resize

function resizeNow(): void {
  resizeQueued = false;
  const w = Math.max(1, Math.round(app.clientWidth));
  const h = Math.max(1, Math.round(app.clientHeight));
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  game.resize(w, h, dpr);
}

function scheduleResize(): void {
  if (resizeQueued) return;
  resizeQueued = true;
  requestAnimationFrame(resizeNow);
}

new ResizeObserver(scheduleResize).observe(app);
window.addEventListener('resize', scheduleResize);
window.addEventListener('orientationchange', scheduleResize);
window.visualViewport?.addEventListener('resize', scheduleResize);

function applyFxScale(): void {
  const reduced = prefersReducedMotion();
  game.setFxScale(reduced ? 0.55 : 1);
  game.setReducedMotion(reduced);
}
motionQuery.addEventListener?.('change', applyFxScale);
motionQuery.addEventListener?.('change', applyFxScale);

// --------------------------------------------------------------------- boot

applySettings(false);
refreshMenu();
renderBoard();
resizeNow();
applyFxScale();
game.start();

initTelegram({
  onViewportChanged: scheduleResize,
  onDeactivated: () => {
    if (screen === 'playing') pauseGame();
  },
  onActivated: scheduleResize,
});

syncBackButton();
refreshMenu();

void syncCloudRecords(records)
  .then((merged) => {
    const changed =
      merged.length !== records.length ||
      merged.some((rec, i) => {
        const cur = records[i];
        return !cur || rec.date !== cur.date || rec.score !== cur.score || rec.name !== cur.name;
      });
    if (!changed) return;
    records = merged;
    persistRecords(records);
    refreshMenu();
    renderBoard();
  })
  .catch(() => undefined);

// Expose a tiny read-only debug surface for automated playtests; harmless in production.
declare global {
  interface Window {
    __virazh?: {
      screen: () => ScreenName;
      hud: () => HudState;
      lastAdded: () => AddedRecord | null;
      state: () => {
        playerX: number;
        playerZ: number;
        steer: number;
        phase: string;
        paused: boolean;
        traffic: Array<{ x: number; dz: number; speed: number }>;
        coins: Array<{ x: number; dz: number }>;
        hud: HudState;
      };
    };
  }
}
window.__virazh = {
  screen: () => screen,
  hud: () => game.getHud(),
  lastAdded: () => lastAdded,
  state: () => {
    const hud = game.getHud();
    return {
      playerX: game.playerX,
      playerZ: game.playerZ,
      steer: game.steer,
      phase: game.getPhase,
      paused: game.isPaused,
      traffic: game.traffic.map((c) => ({ x: c.x, dz: c.z - game.playerZ, speed: c.speed })),
      coins: game.coins.filter((c) => c.z > game.playerZ - 0.3).slice(0, 15).map((c) => ({ x: c.x, dz: c.z - game.playerZ })),
      hud,
    };
  },
};
