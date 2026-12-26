#!/usr/bin/env node
// Бот «ВИРАЖ»: отвечает на /start, /play и /help кнопкой запуска Mini App.
// Токен: VIRAZH_BOT_TOKEN или ~/.config/virazh-bot/token.
// Адрес приложения: VIRAZH_WEBAPP_URL или https://lokiloop.github.io/virazh/.
// Запуск: node bot/virazh-bot.mjs
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const token =
  process.env.VIRAZH_BOT_TOKEN?.trim() ||
  readFileSync(join(homedir(), '.config/virazh-bot/token'), 'utf8').trim();
const appUrl = (process.env.VIRAZH_WEBAPP_URL || 'https://lokiloop.github.io/virazh/').replace(/\/?$/, '/');

async function api(method, payload = {}) {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15_000),
  });
  const data = await res.json().catch(() => ({}));
  if (!data.ok) throw new Error(`${method}: ${data.description || res.status}`);
  return data.result;
}

const playKeyboard = () => ({
  inline_keyboard: [[{ text: '🏁 Играть', web_app: { url: appUrl } }]],
});

const TEXTS = {
  '/start': '«ВИРАЖ» — аркадная гонка на закате. Три корпуса, поток машин, комбо за проезд вплотную и нитро, которое удваивает очки за дистанцию. Жми «Играть».',
  '/play': 'Заезд ждёт. Жми «Играть» — руль пальцем по трассе или ← →, нитро кнопкой справа или Пробелом.',
  '/help': 'Руление — палец по трассе или ← →, нитро — кнопка справа или Пробел, пауза — P или Esc. Удар отнимает корпус из трёх, проезд вплотную поднимает комбо до ×5.',
};

function replyFor(text) {
  const cmd = text.trim().split(/[\s@]/)[0].toLowerCase();
  const body = TEXTS[cmd];
  return body ? { text: body, reply_markup: playKeyboard(), link_preview_options: { is_disabled: true } } : null;
}

async function setup() {
  const me = await api('getMe');
  await api('setChatMenuButton', { menu_button: { type: 'web_app', text: 'Играть', web_app: { url: appUrl } } });
  await api('setMyCommands', {
    commands: [
      { command: 'start', description: 'Открыть «ВИРАЖ»' },
      { command: 'play', description: 'Начать заезд' },
      { command: 'help', description: 'Как играть' },
    ],
  });
  return me;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let me;
for (;;) {
  try {
    me = await setup();
    break;
  } catch (e) {
    console.error(new Date().toISOString(), `${e.message}${e.cause ? ` (${e.cause.code || e.cause.message})` : ''}`);
    await sleep(3000);
  }
}
console.log(`@${me.username}: приложение ${appUrl}, слушаю команды`);

let offset = 0;

const errText = (e) => `${e.message}${e.cause ? ` (${e.cause.code || e.cause.message})` : ''}`;

for (;;) {
  try {
    // Short polling: прокси и мобильные сети спокойнее переживают короткие запросы.
    const updates = await api('getUpdates', { offset, timeout: 0, allowed_updates: ['message'] });
    if (updates.length === 0) await sleep(2500);
    for (const u of updates) {
      offset = Math.max(offset, u.update_id + 1);
      const msg = u.message;
      if (!msg?.chat || msg.chat.type !== 'private' || typeof msg.text !== 'string') continue;
      const reply = replyFor(msg.text);
      if (!reply) continue;
      await api('sendMessage', { chat_id: msg.chat.id, ...reply }).catch((e) => console.error(errText(e)));
    }
  } catch (e) {
    console.error(new Date().toISOString(), errText(e));
    await sleep(3000);
  }
}
