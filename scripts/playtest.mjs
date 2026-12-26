// End-to-end playtest against a built app served by `npm run preview -- --port 4317`.
// Usage: node scripts/playtest.mjs [baseUrl] [screenshotDir]
// Requires Playwright's chromium-core + a local Chromium/Chrome (CHROMIUM_PATH overrides).
import { chromium } from 'playwright-core';
import { mkdir } from 'node:fs/promises';

const base = process.argv[2] ?? 'http://127.0.0.1:4317';
const shotDir = process.argv[3] ?? '/tmp/opencode/playtest';
await mkdir(shotDir, { recursive: true });

const CHROMIUM = process.env.CHROMIUM_PATH ?? '/usr/bin/chromium';
const browser = await chromium.launch({ executablePath: CHROMIUM, headless: true, args: ['--no-sandbox'] });

let suite = '';
const summary = [];
let failed = 0;
function check(name, ok, detail = '') {
  const okk = !!ok;
  if (!okk) failed++;
  summary.push({ suite, name, ok: okk, detail: String(detail).slice(0, 400) });
  console.log(`${okk ? '  ✓' : '  ✗ FAIL'} ${name}${detail !== '' ? ` — ${String(detail).slice(0, 240)}` : ''}`);
}
function section(name) {
  suite = name;
  console.log(`\n== ${name} ==`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fmtInt = (n) =>
  String(Math.max(0, Math.floor(Number(n) || 0))).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
const shot = (page, name) => page.screenshot({ path: `${shotDir}/${name}.png` });

function bindConsole(page, errs) {
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') errs.push(`[${m.type()}] ${m.text()}`);
  });
  page.on('pageerror', (e) => errs.push(`[pageerror] ${e.message}`));
}

async function readState(page) {
  return page.evaluate(() => {
    const st = window.__virazh.state();
    const $ = (id) => document.getElementById(id);
    const has = (id, c) => $(id).classList.contains(c);
    return {
      screen: window.__virazh.screen(),
      px: st.playerX,
      steer: st.steer,
      paused: st.paused,
      phase: st.phase,
      hud: st.hud,
      traffic: st.traffic,
      coins: st.coins,
      dom: {
        score: $('hud-score').textContent,
        dist: $('hud-dist').textContent,
        speed: $('hud-speed').textContent,
        dot: $('steer-dot').style.transform,
        hintVisible: has('steer-hint', 'is-visible'),
        hintText: $('steer-hint').textContent,
        comboVisible: has('combo-chip', 'is-visible'),
        comboMult: $('combo-mult').textContent,
        nitroActive: has('btn-nitro', 'is-active'),
        nitroReady: has('btn-nitro', 'is-ready'),
        nitroTag: $('nitro-tag').textContent,
        nitroValue: $('nitro-value').textContent,
        zone: $('zone-pill').textContent,
        bannerVisible: has('zone-banner', 'is-visible'),
        bannerName: $('zone-banner-name').textContent,
        nitroHint: has('nitro-hint', 'is-visible'),
        pauseOpen: $('dlg-pause').open,
        finishOpen: $('dlg-finish').open,
        boardOpen: $('dlg-board').open,
        helpOpen: $('dlg-help').open,
        settingsOpen: $('dlg-settings').open,
        active: document.activeElement?.id || document.activeElement?.tagName,
        hullPips: [...document.querySelectorAll('#hud-hull .hull-pip')].map((el) => el.classList.contains('is-lost')),
      },
    };
  });
}

async function waitForScreen(page, want, maxMs) {
  const t0 = Date.now();
  while (Date.now() - t0 < maxMs) {
    if ((await page.evaluate(() => window.__virazh.screen())) === want) return true;
    await sleep(80);
  }
  return false;
}

/**
 * A tiny external autopilot: reads the read-only debug state and presses real arrow keys.
 * It picks the least dangerous lane, prefers coins, fires nitro when charged and tries one near miss.
 */
async function drive(page, { maxMs, wantNitro = true, hunt = true, stopWhen = null }) {
  const obs = {
    ms: 0,
    maxCombo: 1,
    sawCombo: false,
    sawNitro: false,
    maxNitroSpeed: 0,
    maxZone: 0,
    sawBanner: false,
    sawNitroDenied: false,
    sawReady: false,
    hullMin: 3,
    crashes: 0,
    nearMissHuntTried: false,
    nearMissHuntHit: false,
    finished: false,
    surviveMs: 0,
  };
  const lanes = [-1 / 3, 0, 1 / 3];
  const keyName = (dir) => (dir === 'left' ? 'ArrowLeft' : 'ArrowRight');
  let held = null;
  let targetLane = 1;
  let huntState = 'idle'; // idle | aligning | done
  let huntTargetX = 0;
  let huntCar = null;
  let nitroUsed = false;
  let lastHull = 3;
  const t0 = Date.now();

  const setKey = async (want) => {
    if (want === held) return;
    if (held) await page.keyboard.up(keyName(held));
    held = want;
    if (held) await page.keyboard.down(keyName(held));
  };

  try {
    while (Date.now() - t0 < maxMs) {
      const s = await readState(page);
      if (s.screen !== 'playing') {
        obs.finished = true;
        break;
      }
      obs.ms = Date.now() - t0;
      obs.surviveMs = obs.ms;
      const h = s.hud;
      obs.hullMin = Math.min(obs.hullMin, h.hull);
      if (h.hull < lastHull) {
        obs.crashes += lastHull - h.hull;
        lastHull = h.hull;
        if (huntState === 'aligning') huntState = 'done';
      }
      obs.maxCombo = Math.max(obs.maxCombo, h.combo);
      if (h.combo > 1 || s.dom.comboVisible) obs.sawCombo = true;
      obs.maxZone = Math.max(obs.maxZone, h.zoneIndex);
      if (s.dom.bannerVisible) obs.sawBanner = true;
      if (s.dom.nitroHint) obs.sawNitroDenied = true;
      if (s.dom.nitroReady) obs.sawReady = true;
      if (h.nitroActive || s.dom.nitroActive) obs.sawNitro = true;
      if (h.nitroActive) obs.maxNitroSpeed = Math.max(obs.maxNitroSpeed, h.speedKmh);
      if (stopWhen && stopWhen(s, obs)) break;

      // Fire nitro once charged.
      if (wantNitro && !nitroUsed && !h.nitroActive && h.nitro >= 20) {
        nitroUsed = true;
        await page.keyboard.press('Space');
      }

      // One deliberate near miss attempt on a safely reachable car.
      if (hunt && huntState === 'idle' && !obs.nearMissHuntTried && h.hull === 3 && !h.nitroActive) {
        const candidates = s.traffic.filter((c) => c.dz > 2.3 && c.dz < 4.4);
        candidates.sort((a, b) => a.dz - b.dz);
        for (const c of candidates) {
          let tx;
          if (c.x > 0.2) tx = c.x - 0.27;
          else if (c.x < -0.2) tx = c.x + 0.27;
          else tx = s.px >= c.x ? c.x + 0.27 : c.x - 0.27;
          // Target gutter must be free of other traffic during the approach.
          const blocked = s.traffic.some(
            (o) => o !== c && o.dz > -0.8 && o.dz < 7 && Math.abs(o.x - tx) < 0.24,
          );
          if (!blocked && Math.abs(tx) <= 0.39) {
            huntState = 'aligning';
            huntCar = c;
            huntTargetX = tx;
            obs.nearMissHuntTried = true;
            break;
          }
        }
      }

      let targetX;
      if (huntState === 'aligning') {
        // Track the chosen car by its x; cars keep their lane.
        targetX = huntCar ? (huntCar.x > 0.2 ? huntCar.x - 0.27 : huntCar.x < -0.2 ? huntCar.x + 0.27 : huntTargetX) : huntTargetX;
        const still = s.traffic.find((c) => c.x === huntCar?.x && c.dz > -0.4);
        if (!still || h.combo > 1) {
          if (h.combo > 1) obs.nearMissHuntHit = true;
          huntState = 'done';
        }
      } else {
        // Lane choice: pick the lane whose nearest car ahead is farthest; keep the current lane on ties.
        let best = targetLane;
        let bestScore = -Infinity;
        for (let l = 0; l < 3; l++) {
          const lx = lanes[l];
          let gap = Infinity;
          for (const c of s.traffic) {
            if (Math.abs(c.x - lx) < 0.27 && c.dz > -0.35) gap = Math.min(gap, c.dz);
          }
          let sc = Math.min(gap, 14) + (l === targetLane ? 0.35 : 0);
          if (Math.abs(l - targetLane) === 2) sc -= 0.4;
          for (const c of s.coins) {
            if (Math.abs(c.x - lx) < 0.08 && c.dz > 0.4 && c.dz < 9 && gap > c.dz + 0.6) sc += 1.25;
          }
          if (sc > bestScore) {
            bestScore = sc;
            best = l;
          }
        }
        targetLane = best;
        targetX = lanes[targetLane];
      }

      let want = null;
      if (s.px < targetX - 0.035) want = 'right';
      else if (s.px > targetX + 0.035) want = 'left';
      await setKey(want);
      if (h.combo > 1 && obs.nearMissHuntTried) obs.nearMissHuntHit = true;
      await sleep(28);
    }
  } finally {
    try {
      await setKey(null);
    } catch {
      /* page might be closed */
    }
  }
  return obs;
}

// ===========================================================================
// SUITE 1: mobile browser (no Telegram), real controls + full run to finish
// ===========================================================================
{
  section('mobile 390×844: boot, controls, pause, nitro, run, finish, records');
  const errs = [];
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 1,
    hasTouch: true,
    isMobile: true,
    permissions: ['clipboard-read', 'clipboard-write'],
  });
  const page = await ctx.newPage();
  bindConsole(page, errs);
  await page.goto(base, { waitUntil: 'networkidle' });
  await page.waitForTimeout(500);

  const boot = await page.evaluate(async () => {
    await document.fonts.ready;
    const c = document.getElementById('game-canvas');
    return {
      screen: document.getElementById('app').dataset.screen,
      fonts: [document.fonts.check('800 24px "Unbounded Variable"'), document.fonts.check('600 14px "Manrope Variable"')],
      canvas: [c.width, c.height],
      overflow: document.documentElement.scrollWidth - window.innerWidth,
      hasShare: typeof navigator.share,
      hasVibrate: typeof navigator.vibrate,
    };
  });
  check('boot: menu shown, canvas & fonts ready', boot.screen === 'menu' && boot.fonts.every(Boolean) && boot.canvas[0] === 390 && boot.canvas[1] === 844, JSON.stringify(boot));
  check('boot: no horizontal overflow', boot.overflow <= 0, `overflow=${boot.overflow}`);
  check('boot: no console errors/warnings', errs.length === 0, errs.join(' | '));

  // Empty board -> CTA starts a run.
  await page.click('#btn-board');
  await page.waitForFunction(() => document.getElementById('dlg-board').open);
  const empty = await page.evaluate(() => ({
    emptyShown: !document.getElementById('board-empty').hidden,
    listShown: !document.getElementById('board-list').hidden,
    cta: document.getElementById('btn-board-start').textContent.trim(),
    rows: document.querySelectorAll('#board-list li').length,
  }));
  check('board: empty state with CTA', empty.emptyShown && !empty.listShown && empty.rows === 0 && empty.cta.length > 0, JSON.stringify(empty));
  await shot(page, 'a01-board-empty');

  await page.click('#btn-board-start');
  await page.waitForTimeout(250);
  let s = await readState(page);
  check('start from board: playing, board closed, hud focused', s.screen === 'playing' && !s.dom.boardOpen && s.dom.active === 'hud', `${s.screen} active=${s.dom.active}`);

  await page.waitForTimeout(550);
  s = await readState(page);
  const h = s.hud;
  check(
    'hud: DOM mirrors live game state',
    h.score > 0 && s.dom.score === fmtInt(h.score) && s.dom.speed === String(h.speedKmh) && h.speedKmh > 100 && s.dom.dist.endsWith('м') && s.dom.zone === 'ЗОЛОТОЙ ЧАС' && s.dom.nitroTag === 'НИТРО',
    `score=${h.score}/${s.dom.score} speed=${h.speedKmh}/${s.dom.speed} dist=${s.dom.dist}`,
  );
  check('hud: steer hint visible on start', s.dom.hintVisible && s.dom.hintText.includes('пальц'), s.dom.hintText);

  // ---- keyboard steering
  await page.keyboard.down('ArrowLeft');
  await page.waitForTimeout(340);
  const left = await readState(page);
  check('steer: ArrowLeft turns left & moves dot', left.steer < -0.5 && left.px < -0.02 && left.dom.dot !== 'translateX(0px)' && !left.dom.hintVisible, `steer=${left.steer.toFixed(2)} px=${left.px.toFixed(3)} dot=${left.dom.dot}`);
  await page.keyboard.up('ArrowLeft');
  await page.waitForTimeout(330);
  const centered = await readState(page);
  check('steer: releasing recenters', Math.abs(centered.steer) < 0.2, `steer=${centered.steer.toFixed(2)}`);
  await page.keyboard.down('KeyD');
  await page.waitForTimeout(420);
  const rightD = await readState(page);
  check('steer: D turns right', rightD.steer > 0.5 && rightD.px > centered.px + 0.05, `steer=${rightD.steer.toFixed(2)} px=${centered.px.toFixed(3)}→${rightD.px.toFixed(3)}`);
  await page.keyboard.up('KeyD');

  // ---- pause via keyboard P, frozen state, resume via Escape
  await page.keyboard.press('KeyP');
  await page.waitForFunction(() => document.getElementById('dlg-pause').open);
  const p1 = await readState(page);
  await page.waitForTimeout(450);
  const p2 = await readState(page);
  check('pause: P opens pause dialog and freezes the run', p1.screen === 'paused' && p1.paused && p1.dom.pauseOpen && p2.hud.distanceM === p1.hud.distanceM && p2.hud.score === p1.hud.score, `dist=${p1.hud.distanceM}→${p2.hud.distanceM}`);
  check('pause: stats shown, resume focused', p1.dom.active === 'btn-resume' && (await page.textContent('#pause-score')) === fmtInt(p1.hud.score) && (await page.textContent('#pause-combo')) === `×${p1.hud.combo}`, `active=${p1.dom.active}`);
  await shot(page, 'a02-pause');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(350);
  const resumed = await readState(page);
  check('pause: Escape resumes and run advances again', resumed.screen === 'playing' && !resumed.paused && !resumed.dom.pauseOpen && resumed.hud.distanceM > p2.hud.distanceM, `dist=${p2.hud.distanceM}→${resumed.hud.distanceM}`);

  // ---- pause via button, restart -> fresh run
  await page.click('#btn-pause');
  await page.waitForFunction(() => document.getElementById('dlg-pause').open);
  await page.waitForTimeout(120);
  await page.click('#btn-restart');
  await page.waitForTimeout(220);
  const fresh = await readState(page);
  check('restart from pause: new run begins immediately', fresh.screen === 'playing' && !fresh.dom.pauseOpen && !fresh.paused && fresh.hud.distanceM < 40 && fresh.hud.hull === 3, `dist=${fresh.hud.distanceM} hull=${fresh.hud.hull}`);

  // ---- pointer drag steering
  await page.mouse.move(195, 360);
  await page.mouse.down();
  await page.mouse.move(252, 360, { steps: 6 });
  await page.waitForTimeout(280);
  const dragR = await readState(page);
  check('pointer: drag right steers right', dragR.steer > 0.4, `steer=${dragR.steer.toFixed(2)}`);
  await page.mouse.move(112, 360, { steps: 8 });
  await page.waitForTimeout(280);
  const dragL = await readState(page);
  check('pointer: drag left steers left', dragL.steer < -0.6, `steer=${dragL.steer.toFixed(2)}`);
  await page.mouse.up();
  await page.waitForTimeout(300);
  const dragEnd = await readState(page);
  check('pointer: release recenters', Math.abs(dragEnd.steer) < 0.2 && dragEnd.px < 0.1, `steer=${dragEnd.steer.toFixed(2)} px=${dragEnd.px.toFixed(3)}`);

  // ---- nitro deny when charge is below 20
  if (dragEnd.hud.nitro < 20) {
    await page.keyboard.press('Space');
    await page.waitForTimeout(100);
    const deny = await readState(page);
    check('nitro: Space below 20% is denied with hint, not activated', deny.dom.nitroHint && !deny.hud.nitroActive && !deny.dom.nitroActive, `charge=${deny.hud.nitro} hint=${deny.dom.nitroHint}`);
  } else {
    check('nitro: deny path (skipped, charge already enough)', true, `charge=${dragEnd.hud.nitro}`);
  }

  // ---- autopilot: avoid traffic, collect charge, fire nitro, chase combo & zones
  await page.keyboard.press('KeyP');
  await page.waitForFunction(() => document.getElementById('dlg-pause').open);
  await page.click('#btn-restart'); // deterministic fresh run (hull 3, 0%)
  await page.waitForTimeout(200);
  const obs = await drive(page, {
    maxMs: 75000,
    stopWhen: (st, o) => o.maxCombo >= 2 && o.sawNitro && o.maxNitroSpeed > 250 && st.hud.zoneIndex >= 2,
  });
  s = await readState(page);
  console.log('    autopilot:', JSON.stringify(obs), 'now:', s.screen, JSON.stringify({ score: s.hud.score, dist: s.hud.distanceM, hull: s.hud.hull, nitro: Math.round(s.hud.nitro), zone: s.hud.zoneIndex, combo: s.hud.combo }));
  check('autopilot: survived long enough to progress (or reached finish)', obs.surviveMs > 12000 || obs.finished, `survived=${obs.surviveMs}ms finished=${obs.finished}`);
  check('zones: reached dusk/night', obs.maxZone >= 1, `maxZone=${obs.maxZone}`);
  check('nitro: charged, activated, speed rose above 250 km/h', obs.sawNitro && obs.maxNitroSpeed > 250, `sawNitro=${obs.sawNitro} maxNitroSpeed=${obs.maxNitroSpeed}`);
  check('combo: near miss raised combo and HUD chip', obs.maxCombo >= 2 && obs.sawCombo, `maxCombo=${obs.maxCombo} sawChip=${obs.sawCombo}`);
  if (!obs.finished) await shot(page, 'a03-run-progress');

  // ---- let the run end (idle into traffic) if still alive
  if ((await page.evaluate(() => window.__virazh.screen())) === 'playing') {
    const ended = await waitForScreen(page, 'finish', 90000);
    check('finish: idle run eventually ends', ended, ended ? '' : 'not finished in 90s');
  }
  const fin = await readState(page);
  await sleep(950);
  const fin2 = await page.evaluate(() => {
    const added = window.__virazh.lastAdded();
    const rec = added?.rank >= 0 ? added.records[added.rank] : null;
    return {
      added,
      rec,
      stored: JSON.parse(localStorage.getItem('virazh:v1:scores') || '[]'),
      scoreText: document.getElementById('finish-score').textContent,
      rankText: document.getElementById('finish-rank').textContent,
      distText: document.getElementById('finish-dist').textContent,
      overtakes: document.getElementById('finish-overtakes').textContent,
      near: document.getElementById('finish-near').textContent,
      combo: document.getElementById('finish-combo').textContent,
      meta: document.getElementById('finish-meta').textContent,
      badgeHidden: document.getElementById('finish-badge').hidden,
      active: document.activeElement?.id,
      finishOpen: document.getElementById('dlg-finish').open,
      screen: window.__virazh.screen(),
    };
  });
  await shot(page, 'a04-finish');
  check('finish: dialog opened over frozen scene, focus on «Ещё заезд»', fin.screen === 'finish' && fin2.finishOpen && fin2.active === 'btn-again', `screen=${fin.screen} active=${fin2.active}`);
  check('finish: record stored locally', !!fin2.rec && fin2.stored.length === fin2.added.records.length && fin2.stored[0].score === fin2.rec.score, JSON.stringify(fin2.rec));
  check('finish: score counts up to the stored score', fin2.scoreText === fmtInt(fin2.rec?.score ?? -1), `dom=${fin2.scoreText} rec=${fin2.rec?.score}`);
  check('finish: rank, badge & stats populated', fin2.rankText.includes(`${fin2.added.rank + 1}-е место`) && fin2.badgeHidden === !fin2.added.isNewBest && fin2.distText === `${fmtInt(fin2.rec?.distance ?? 0)} м` && fin2.combo === `×${fin2.rec?.maxCombo}` && fin2.meta.includes('Время') && fin2.meta.includes('монеты'), `${fin2.rankText} | ${fin2.distText} | ${fin2.combo} | ${fin2.meta}`);

  // ---- share fallback (clipboard when navigator.share + Telegram are absent)
  await page.click('#btn-share');
  await page.waitForTimeout(350);
  const share = await page.evaluate(async () => {
    let clip = '';
    try {
      clip = await navigator.clipboard.readText();
    } catch (e) {
      clip = `ERR:${e.name}`;
    }
    return { note: document.getElementById('finish-share-note').textContent, clip, hasShare: typeof navigator.share };
  });
  check('share: copies result text on fallback and confirms inline', share.note.includes('скопирован') && share.clip.includes(fmtInt(fin2.rec?.score ?? 0)) && share.clip.includes('ВИРАЖ'), JSON.stringify(share));
  await shot(page, 'a05-finish-after-share');

  // ---- leaderboard from finish (stacked dialog), close returns focus
  await page.click('#btn-finish-board');
  await page.waitForFunction(() => document.getElementById('dlg-board').open);
  await page.waitForTimeout(150);
  const boardFromFinish = await page.evaluate(() => ({
    rows: document.querySelectorAll('#board-list li').length,
    first: document.querySelector('#board-list li')?.textContent,
    finishStillOpen: document.getElementById('dlg-finish').open,
    boardOpen: document.getElementById('dlg-board').open,
  }));
  await shot(page, 'a06-board-from-finish');
  check('board: opened above finish dialog and lists the new record', boardFromFinish.rows === fin2.added.records.length && boardFromFinish.finishStillOpen && boardFromFinish.boardOpen && boardFromFinish.first.includes(fmtInt(fin2.rec?.score ?? 0)), JSON.stringify(boardFromFinish).slice(0, 220));
  await page.click('#dlg-board [data-close]');
  await page.waitForTimeout(200);
  const afterBoardClose = await page.evaluate(() => ({ boardOpen: document.getElementById('dlg-board').open, finishOpen: document.getElementById('dlg-finish').open, active: document.activeElement?.id }));
  check('board: closing returns to finish dialog', !afterBoardClose.boardOpen && afterBoardClose.finishOpen && afterBoardClose.active === 'btn-finish-board', JSON.stringify(afterBoardClose));

  // ---- "Ещё заезд" -> new run, then pause -> menu
  await page.click('#btn-again');
  await page.waitForTimeout(350);
  const again = await readState(page);
  check('again: starts a fresh run from finish dialog', again.screen === 'playing' && !again.dom.finishOpen && again.hud.score < (fin2.rec?.score ?? 0) && again.hud.hull === 3, `score=${again.hud.score} hull=${again.hud.hull}`);
  await page.click('#btn-pause');
  await page.waitForFunction(() => document.getElementById('dlg-pause').open);
  await page.click('#btn-pause-menu');
  await page.waitForTimeout(350);
  const menu = await page.evaluate(() => ({
    screen: document.getElementById('app').dataset.screen,
    best: document.getElementById('menu-best-score').textContent,
    bestDist: document.getElementById('menu-best-dist').textContent,
    bestZone: document.getElementById('menu-best-zone').textContent,
    zoneHidden: document.getElementById('menu-best-zone').hidden,
    active: document.activeElement?.id,
  }));
  check('menu: best result shown after finishing', menu.screen === 'menu' && menu.best === fmtInt(fin2.rec?.score ?? 0) && menu.bestDist.includes('комбо') && !menu.zoneHidden && menu.active === 'btn-start', JSON.stringify(menu));

  // ---- persistence across reload
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(400);
  const reloaded = await page.evaluate(() => ({
    best: document.getElementById('menu-best-score').textContent,
    stored: JSON.parse(localStorage.getItem('virazh:v1:scores') || '[]').length,
  }));
  check('persistence: records survive reload and render on menu', reloaded.best === fmtInt(fin2.rec?.score ?? 0) && reloaded.stored === fin2.added.records.length, JSON.stringify(reloaded));
  await page.click('#btn-board');
  await page.waitForFunction(() => document.getElementById('dlg-board').open);
  const rowsAfterReload = await page.evaluate(() => [...document.querySelectorAll('#board-list li')].map((li) => li.textContent));
  check('persistence: board rows restored after reload', rowsAfterReload.length === fin2.added.records.length && rowsAfterReload.some((t) => t.includes(fmtInt(fin2.rec?.score ?? 0))), JSON.stringify(rowsAfterReload).slice(0, 200));
  await shot(page, 'a07-board-filled');
  await page.keyboard.press('Escape');

  // ---- settings: sound toggle persisted, wired to button
  await page.click('#btn-settings');
  await page.waitForFunction(() => document.getElementById('dlg-settings').open);
  await page.click('#set-sound');
  await page.waitForTimeout(120);
  const setOff = await page.evaluate(() => ({
    stored: JSON.parse(localStorage.getItem('virazh:v1:settings') || '{}'),
    checked: document.getElementById('set-sound').checked,
  }));
  check('settings: sound toggle saves immediately', setOff.stored.sound === false && setOff.checked === false, JSON.stringify(setOff));
  await shot(page, 'a08-settings');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  const mutedUi = await page.evaluate(() => ({
    muted: document.getElementById('btn-sound').classList.contains('is-muted'),
    pressed: document.getElementById('btn-sound').getAttribute('aria-pressed'),
    label: document.getElementById('btn-sound').getAttribute('aria-label'),
  }));
  check('settings: sound button reflects muted state', mutedUi.muted && mutedUi.pressed === 'false' && mutedUi.label.includes('Включить'), JSON.stringify(mutedUi));
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(300);
  const mutedAfterReload = await page.evaluate(() => document.getElementById('btn-sound').classList.contains('is-muted'));
  check('settings: mute survives reload', mutedAfterReload === true);
  await page.click('#btn-sound');
  await page.waitForTimeout(150);
  const unmuted = await page.evaluate(() => ({
    muted: document.getElementById('btn-sound').classList.contains('is-muted'),
    stored: JSON.parse(localStorage.getItem('virazh:v1:settings') || '{}').sound,
    toast: document.getElementById('toast').textContent,
  }));
  check('settings: top-right sound button unmutes and confirms', !unmuted.muted && unmuted.stored === true && unmuted.toast.includes('Звук'), JSON.stringify(unmuted));

  // ---- help dialog via button, closes on Escape, button returns focus
  await page.click('#btn-help');
  await page.waitForFunction(() => document.getElementById('dlg-help').open);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  const helpClosed = await page.evaluate(() => ({ open: document.getElementById('dlg-help').open, active: document.activeElement?.id }));
  check('help: Escape closes and focus returns to trigger', !helpClosed.open && helpClosed.active === 'btn-help', JSON.stringify(helpClosed));

  check('mobile suite: zero console errors/warnings', errs.length === 0, errs.join(' | '));
  await ctx.close();
}

// ===========================================================================
// SUITE 2: desktop mouse + keyboard (1280×800)
// ===========================================================================
{
  section('desktop 1280×800: mouse, keyboard, backdrop, focus');
  const errs = [];
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  bindConsole(page, errs);
  await page.goto(base, { waitUntil: 'networkidle' });
  await page.waitForTimeout(400);
  await page.keyboard.press('Tab');
  const firstTab = await page.evaluate(() => document.activeElement?.id);
  check('a11y: Tab from page start reaches a menu control', !!firstTab && firstTab !== 'BODY', `firstTab=${firstTab}`);
  await page.click('#btn-start');
  await page.waitForTimeout(450);
  let s = await readState(page);
  check('desktop: keyboard hint shown for fine pointer', s.dom.hintVisible && s.dom.hintText.includes('Пробел') && s.dom.hintText.includes('руль'), s.dom.hintText);
  await shot(page, 'b01-desktop-play');
  await page.keyboard.press('Space');
  await page.waitForTimeout(100);
  s = await readState(page);
  check('desktop: Space nitro denied at low charge', s.dom.nitroHint && !s.hud.nitroActive, `charge=${s.hud.nitro}`);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.getElementById('dlg-pause').open);
  s = await readState(page);
  check('desktop: Escape pauses, pause dialog open', s.screen === 'paused' && s.dom.pauseOpen && s.dom.active === 'btn-resume', `active=${s.dom.active}`);
  // Backdrop click resumes (click far from the centered sheet).
  await page.mouse.click(60, 80);
  await page.waitForTimeout(300);
  s = await readState(page);
  check('desktop: backdrop click resumes the run', s.screen === 'playing' && !s.paused && !s.dom.pauseOpen);
  // Mouse drag steering on canvas.
  await page.mouse.move(640, 420);
  await page.mouse.down();
  await page.mouse.move(720, 420, { steps: 6 });
  await page.waitForTimeout(250);
  s = await readState(page);
  check('desktop: mouse drag steers right', s.steer > 0.4, `steer=${s.steer.toFixed(2)}`);
  await page.mouse.up();
  await page.waitForTimeout(200);
  // Pause dialog button flow: Pause -> Resume.
  await page.click('#btn-pause');
  await page.waitForFunction(() => document.getElementById('dlg-pause').open);
  await page.click('#btn-resume');
  await page.waitForTimeout(250);
  s = await readState(page);
  check('desktop: pause button + resume button flow', s.screen === 'playing' && !s.dom.pauseOpen && s.dom.active === 'hud', `active=${s.dom.active}`);
  check('desktop suite: zero console errors/warnings', errs.length === 0, errs.join(' | '));
  await ctx.close();
}

// ===========================================================================
// SUITE 3: prefers-reduced-motion
// ===========================================================================
{
  section('reduced motion: instant count-up, shake off by default, no errors');
  const errs = [];
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  bindConsole(page, errs);
  await page.goto(base, { waitUntil: 'networkidle' });
  await page.waitForTimeout(350);
  const rm = await page.evaluate(() => ({
    matches: matchMedia('(prefers-reduced-motion: reduce)').matches,
    sheetAnim: getComputedStyle(document.querySelector('#dlg-finish .sheet')).animationDuration,
  }));
  check('reduced-motion: media query active and CSS animations collapsed', rm.matches && parseFloat(rm.sheetAnim) < 0.01, JSON.stringify(rm));
  await page.click('#btn-settings');
  await page.waitForFunction(() => document.getElementById('dlg-settings').open);
  const defaults = await page.evaluate(() => ({
    shake: document.getElementById('set-shake').checked,
    sound: document.getElementById('set-sound').checked,
    vibration: document.getElementById('set-vibration').checked,
  }));
  check('reduced-motion: screen shake defaults to off', defaults.shake === false && defaults.sound === true && defaults.vibration === true, JSON.stringify(defaults));
  await page.keyboard.press('Escape');
  await page.click('#btn-start');
  await sleep(300);
  const ended = await waitForScreen(page, 'finish', 90000);
  let immediate = null;
  if (ended) {
    immediate = await page.evaluate(() => {
      const added = window.__virazh.lastAdded();
      const rec = added?.rank >= 0 ? added.records[added.rank] : null;
      return { dom: document.getElementById('finish-score').textContent, rec: rec?.score ?? -1 };
    });
  }
  check('reduced-motion: finish score appears at full value without count-up', !!immediate && immediate.dom === fmtInt(immediate.rec) && immediate.rec > 0, JSON.stringify(immediate));
  check('reduced-motion suite: zero console errors/warnings', errs.length === 0, errs.join(' | '));
  await ctx.close();
}

// ===========================================================================
// SUITE 4: Telegram Mini App mock (version 8.0, haptics, cloud, BackButton)
// ===========================================================================
{
  section('Telegram WebApp mock 8.0: lifecycle, BackButton, CloudStorage, share, haptics');
  const errs = [];
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, hasTouch: true, isMobile: true });
  const page = await ctx.newPage();
  bindConsole(page, errs);
  const cloudSeed = {
    virazh_scores_v1: JSON.stringify([
      { name: 'Облачный', score: 7777, distance: 1400, maxCombo: 4, date: '2026-12-20T10:00:00.000Z' },
    ]),
  };
  await page.addInitScript((seed) => {
    const calls = {
      ready: 0, expand: 0, headerColor: null, backgroundColor: null,
      backShows: 0, backHides: 0, closingOn: 0, closingOff: 0, swipesOff: 0, swipesOn: 0,
      haptics: [], fullscreenRequests: 0, links: [], cloudGets: [], cloudSets: [],
    };
    const store = Object.assign({}, seed);
    const listeners = {};
    const backHandlers = new Set();
    const emit = (name) => {
      for (const cb of [...(listeners[name] || [])]) {
        try {
          cb();
        } catch {
          /* ignore */
        }
      }
    };
    const parseVer = (v) => String(v).split('.').map((n) => parseInt(n, 10) || 0);
    const ge = (a, b) => {
      const x = parseVer(a);
      const y = parseVer(b);
      for (let i = 0; i < 3; i++) {
        if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
      }
      return true;
    };
    const webApp = {
      version: '8.0',
      platform: 'android',
      colorScheme: 'dark',
      initData: 'query_id=mock',
      initDataUnsafe: { user: { id: 42, first_name: 'Аня', username: 'anya' } },
      isVersionAtLeast(ver) {
        return ge('8.0', ver);
      },
      ready() {
        calls.ready++;
      },
      expand() {
        calls.expand++;
      },
      setHeaderColor(c) {
        calls.headerColor = c;
      },
      setBackgroundColor(c) {
        calls.backgroundColor = c;
      },
      onEvent(name, cb) {
        (listeners[name] = listeners[name] || []).push(cb);
      },
      offEvent(name, cb) {
        const arr = listeners[name] || [];
        const i = arr.indexOf(cb);
        if (i >= 0) arr.splice(i, 1);
      },
      safeAreaInset: { top: 12, bottom: 10, left: 4, right: 6 },
      contentSafeAreaInset: { top: 30, bottom: 8, left: 2, right: 3 },
      isFullscreen: false,
      isClosingConfirmationEnabled: false,
      requestFullscreen() {
        calls.fullscreenRequests++;
        webApp.isFullscreen = true;
        emit('fullscreenChanged');
      },
      enableClosingConfirmation() {
        calls.closingOn++;
        webApp.isClosingConfirmationEnabled = true;
      },
      disableClosingConfirmation() {
        calls.closingOff++;
        webApp.isClosingConfirmationEnabled = false;
      },
      disableVerticalSwipes() {
        calls.swipesOff++;
      },
      enableVerticalSwipes() {
        calls.swipesOn++;
      },
      BackButton: {
        isVisible: false,
        show() {
          this.isVisible = true;
          calls.backShows++;
        },
        hide() {
          this.isVisible = false;
          calls.backHides++;
        },
        onClick(cb) {
          backHandlers.add(cb);
        },
        offClick(cb) {
          backHandlers.delete(cb);
        },
      },
      HapticFeedback: {
        impactOccurred(style) {
          calls.haptics.push(`impact:${style}`);
        },
        notificationOccurred(type) {
          calls.haptics.push(`notify:${type}`);
        },
        selectionChanged() {
          calls.haptics.push('select');
        },
      },
      CloudStorage: {
        getItem(key, cb) {
          calls.cloudGets.push(key);
          setTimeout(() => cb(null, Object.prototype.hasOwnProperty.call(store, key) ? store[key] : null), 5);
        },
        setItem(key, value, cb) {
          calls.cloudSets.push([key, value]);
          store[key] = value;
          setTimeout(() => cb && cb(null, true), 5);
        },
      },
      openTelegramLink(url) {
        calls.links.push(url);
      },
    };
    const tg = {};
    Object.defineProperty(tg, 'WebApp', {
      configurable: true,
      get() {
        return webApp;
      },
      set() {
        /* keep the mock instead of the SDK stub */
      },
    });
    Object.defineProperty(window, 'Telegram', { configurable: true, writable: true, value: tg });
    window.__tg = {
      calls,
      clickBack() {
        const fns = [...backHandlers];
        for (const f of fns) f();
        return fns.length;
      },
      emit,
      store: () => JSON.parse(JSON.stringify(store)),
      state: () => ({
        closing: !!webApp.isClosingConfirmationEnabled,
        isFullscreen: webApp.isFullscreen,
        backVisible: webApp.BackButton.isVisible,
        backHandlers: backHandlers.size,
      }),
    };
  }, cloudSeed);

  await page.goto(base, { waitUntil: 'networkidle' });
  await page.waitForTimeout(400);
  const tg = () => page.evaluate(() => ({ calls: window.__tg.calls, state: window.__tg.state(), store: window.__tg.store() }));
  let t = await tg();
  const insets = await page.evaluate(() => {
    const cs = getComputedStyle(document.documentElement);
    return {
      sat: cs.getPropertyValue('--tg-safe-area-inset-top').trim(),
      cat: cs.getPropertyValue('--tg-content-safe-area-inset-top').trim(),
      sab: cs.getPropertyValue('--tg-safe-area-inset-bottom').trim(),
      menuPadTop: getComputedStyle(document.getElementById('menu-screen')).paddingTop,
    };
  });
  check('tg init: ready/expand + header/background colours', t.calls.ready === 1 && t.calls.expand === 1 && t.calls.headerColor === '#14212B' && t.calls.backgroundColor === '#14212B', JSON.stringify({ ready: t.calls.ready, expand: t.calls.expand, h: t.calls.headerColor, b: t.calls.backgroundColor }));
  check('tg insets: safe-area + content-safe-area vars applied to CSS', insets.sat === '12px' && insets.cat === '30px' && insets.sab === '10px' && parseFloat(insets.menuPadTop) >= 30, JSON.stringify(insets));
  check('tg menu: no BackButton, confirmations off', t.state.backVisible === false && t.state.closing === false && t.calls.closingOn === 0, JSON.stringify(t.state));

  // Cloud sync merged into leaderboard.
  const cloudUi = await page.evaluate(() => ({
    best: document.getElementById('menu-best-score').textContent,
    bestZone: document.getElementById('menu-best-zone').textContent,
    local: JSON.parse(localStorage.getItem('virazh:v1:scores') || '[]').length,
  }));
  check('tg cloud: cloud record merged into menu best', cloudUi.best === '7 777' && cloudUi.local >= 1 && cloudUi.bestZone === 'СУМЕРКИ', JSON.stringify(cloudUi));
  await page.click('#btn-board');
  await page.waitForFunction(() => document.getElementById('dlg-board').open);
  const cloudRows = await page.evaluate(() => [...document.querySelectorAll('#board-list li')].map((li) => li.textContent));
  check('tg cloud: board lists synced record', cloudRows.some((r) => r.includes('Облачный') && r.includes('7 777')), JSON.stringify(cloudRows).slice(0, 200));
  t = await tg();
  check('tg back button: visible while menu dialog open, hidden after close', t.state.backVisible === true, JSON.stringify(t.state));
  // Simulate the native BackButton while board is open.
  await page.evaluate(() => window.__tg.clickBack());
  await page.waitForTimeout(150);
  let afterBack = await page.evaluate(() => ({ boardOpen: document.getElementById('dlg-board').open, tg: window.__tg.state() }));
  check('tg back button: closes menu dialog first', afterBack.boardOpen === false && afterBack.tg.backVisible === false && afterBack.tg.backHandlers <= 1, JSON.stringify(afterBack));

  // Start run -> fullscreen + closing confirmation + vertical swipes + BackButton + haptic.
  await page.click('#btn-start');
  await page.waitForTimeout(350);
  t = await tg();
  check('tg run: fullscreen requested, closing confirmation + swipes off during run', t.calls.fullscreenRequests === 1 && t.state.isFullscreen && t.state.closing && t.calls.closingOn >= 1 && t.calls.swipesOff >= 1 && t.state.backVisible && t.state.backHandlers >= 1, JSON.stringify({ full: t.calls.fullscreenRequests, closing: t.calls.closingOn, swipes: t.calls.swipesOff, visible: t.state.backVisible, handlers: t.state.backHandlers }));
  check('tg haptics: selection feedback on start', t.calls.haptics.includes('select'), JSON.stringify(t.calls.haptics));

  // Native BackButton while playing -> pause.
  await page.evaluate(() => window.__tg.clickBack());
  await page.waitForTimeout(200);
  let st = await readState(page);
  check('tg back button: while playing opens pause', st.screen === 'paused' && st.dom.pauseOpen && st.dom.active === 'btn-resume', `screen=${st.screen}`);
  // BackButton while paused -> resume.
  await page.evaluate(() => window.__tg.clickBack());
  await page.waitForTimeout(200);
  st = await readState(page);
  check('tg back button: while paused resumes', st.screen === 'playing' && !st.dom.pauseOpen, `screen=${st.screen}`);
  // Deactivated event pauses too.
  await page.evaluate(() => window.__tg.emit('deactivated'));
  await page.waitForTimeout(200);
  st = await readState(page);
  check('tg lifecycle: deactivated pauses an active run', st.screen === 'paused' && st.dom.pauseOpen, `screen=${st.screen}`);
  await page.click('#btn-pause-menu');
  await page.waitForTimeout(300);
  t = await tg();
  check('tg menu return: confirmations off, swipes restored, BackButton hidden', !t.state.closing && t.calls.closingOff >= 1 && t.calls.swipesOn >= 1 && !t.state.backVisible, JSON.stringify({ closing: t.state.closing, off: t.calls.closingOff, on: t.calls.swipesOn, vis: t.state.backVisible }));

  // Run to finish (idle) -> name from Telegram, new best badge, share via Telegram link, BackButton -> menu.
  await page.click('#btn-start');
  await page.waitForTimeout(300);
  t = await tg();
  check('tg run 2: fullscreen not requested twice', t.calls.fullscreenRequests === 1, `requests=${t.calls.fullscreenRequests}`);
  const ended = await waitForScreen(page, 'finish', 90000);
  check('tg run: idle run reaches finish', ended);
  await page.waitForTimeout(400);
  const finTg = await page.evaluate(() => {
    const added = window.__virazh.lastAdded();
    const rec = added?.rank >= 0 ? added.records[added.rank] : null;
    return { added, rec, badgeHidden: document.getElementById('finish-badge').hidden, score: document.getElementById('finish-score').textContent, rankText: document.getElementById('finish-rank').textContent };
  });
  t = await tg();
  check('tg finish: record under Telegram first_name, new best vs cloud record handled', finTg.rec?.name === 'Аня' && finTg.rec.score > 0 && finTg.badgeHidden === !finTg.added.isNewBest && finTg.added.isNewBest === (finTg.rec.score > 7777), JSON.stringify({ name: finTg.rec?.name, score: finTg.rec?.score, rank: finTg.added.rank, isNewBest: finTg.added.isNewBest }));
  check('tg finish: closing confirmation off, BackButton visible', !t.state.closing && t.state.backVisible, JSON.stringify(t.state));
  await sleep(700);
  const scoreLater = await page.textContent('#finish-score');
  check('tg finish: count-up settles on record score', scoreLater === fmtInt(finTg.rec?.score ?? 0), `${scoreLater} vs ${fmtInt(finTg.rec?.score ?? 0)}`);
  t = await tg();
  check('tg finish: winning haptic fired', t.calls.haptics.some((x) => x.startsWith('notify:')), JSON.stringify(t.calls.haptics.slice(-6)));

  // Share via Telegram WebApp.openTelegramLink.
  await page.click('#btn-share');
  await page.waitForTimeout(250);
  t = await tg();
  const shareUrl = t.calls.links.find((u) => u.startsWith('https://t.me/share/url?'));
  check('tg share: opens t.me/share/url with result text', !!shareUrl && decodeURIComponent(shareUrl).includes('ВИРАЖ') && decodeURIComponent(shareUrl).includes(fmtInt(finTg.rec?.score ?? 0)), shareUrl ?? 'no link');
  await page.screenshot({ path: `${shotDir}/c01-tg-finish.png` });

  // Board stacked from finish, BackButton closes board, second BackButton exits to menu.
  await page.click('#btn-finish-board');
  await page.waitForFunction(() => document.getElementById('dlg-board').open);
  const boardTg = await page.evaluate(() => ({ rows: document.querySelectorAll('#board-list li').length, first: document.querySelector('#board-list li')?.textContent }));
  check('tg board: local + cloud records merged without duplicates', boardTg.rows === finTg.added.records.length && boardTg.rows >= 1, JSON.stringify(boardTg).slice(0, 200));
  await page.evaluate(() => window.__tg.clickBack());
  await page.waitForTimeout(150);
  afterBack = await page.evaluate(() => ({ boardOpen: document.getElementById('dlg-board').open, finishOpen: document.getElementById('dlg-finish').open, active: document.activeElement?.id }));
  check('tg back button: closes stacked board, finish stays open', !afterBack.boardOpen && afterBack.finishOpen && afterBack.active === 'btn-finish-board', JSON.stringify(afterBack));
  await page.evaluate(() => window.__tg.clickBack());
  await page.waitForTimeout(300);
  st = await readState(page);
  t = await tg();
  check('tg back button: finish -> menu, closing off & BackButton hidden', st.screen === 'menu' && !t.state.closing && !t.state.backVisible && t.calls.closingOff >= 2, JSON.stringify({ screen: st.screen, ...t.state }));
  check('tg cloud: winning record written to CloudStorage', t.calls.cloudSets.some(([k, v]) => k === 'virazh_scores_v1' && v.includes('Аня')), `sets=${t.calls.cloudSets.length}`);
  // Help dialog -> BackButton closes it.
  await page.click('#btn-help');
  await page.waitForFunction(() => document.getElementById('dlg-help').open);
  t = await tg();
  check('tg back button: appears for any menu modal', t.state.backVisible === true);
  await page.evaluate(() => window.__tg.clickBack());
  await page.waitForTimeout(180);
  afterBack = await page.evaluate(() => ({ helpOpen: document.getElementById('dlg-help').open, tg: window.__tg.state() }));
  check('tg back button: closes help and hides again', !afterBack.helpOpen && !afterBack.tg.backVisible, JSON.stringify(afterBack));
  check('telegram suite: zero console errors/warnings', errs.length === 0, errs.join(' | '));
  await ctx.close();
}

await browser.close();
const passed = summary.length - failed;
console.log(`\n${failed === 0 ? 'ALL PASS' : 'FAILURES'}: ${passed}/${summary.length} checks passed`);
if (failed) {
  console.log('Failed checks:');
  for (const r of summary.filter((x) => !x.ok)) console.log(` - [${r.suite}] ${r.name}: ${r.detail}`);
}
process.exitCode = failed ? 1 : 0;
