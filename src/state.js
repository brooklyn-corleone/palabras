// Загрузка, сохранение, миграции и пополнение колоды из deck.seed.json.
// Состояние держим одним объектом в памяти, на диск пишем целиком через db.js.

import * as db from './db.js';

// Ключ состояния в хранилище. У каждого профиля свой (profiles.js), load его получает.
let stateKey = 'state';
const VERSION = 5;

// "es" — показываем испанское, вспоминаем русское (узнавание).
// "ru" — показываем русское, вспоминаем испанское (воспроизведение).
export const DIRS = ['es', 'ru'];

export let state = null;

// ---------------------------------------------------------------------------
// даты
// ---------------------------------------------------------------------------
// Считаем по местному времени, а не по UTC: иначе у пользователя восточнее Гринвича
// вечером наступает «завтра» и карточки приходят на повтор раньше срока.

function pad(n) {
  return String(n).padStart(2, '0');
}

function iso(d) {
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
}

export function today() {
  return iso(new Date());
}

export function addDays(n) {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return iso(d);
}

export function now() {
  return new Date().toISOString();
}

function uuid() {
  if (globalThis.crypto && globalThis.crypto.randomUUID) return globalThis.crypto.randomUUID();
  // Запасной вариант для старых движков и не-https контекстов.
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

// ---------------------------------------------------------------------------
// индекс слов
// ---------------------------------------------------------------------------

let index = new Map();

// Счётчик правок колоды. Нужен только как ключ кэша: srs.js держит множество
// нормализованных ответов, чтобы не пересобирать его на каждый неверный ответ,
// и обязан заметить, когда слово добавили, поправили или удалили.
// Живёт в памяти и не сохраняется: после перезагрузки кэш всё равно пустой.
let deckRev = 0;

export function deckRevision() {
  return deckRev;
}

export function bumpDeck() {
  deckRev++;
}

// Экспортируется для синхронизации: она подменяет слова целыми объектами из гиста.
export function reindex() {
  index = new Map(state.words.map((w) => [w.id, w]));
  bumpDeck();
}

export function wordById(id) {
  return index.get(id) || null;
}

// Живые слова — без удалённых. Tombstone остаётся в words навсегда,
// иначе слово воскреснет из deck.seed.json или с другого устройства.
export function activeWords() {
  return state.words.filter((w) => !w.deleted);
}

export function cardKey(wordId, dir) {
  return wordId + '|' + dir;
}

export function parseKey(key) {
  const i = key.lastIndexOf('|');
  return { wordId: key.slice(0, i), dir: key.slice(i + 1) };
}

// Карточка живая, если слово существует и не удалено.
export function isLiveKey(key) {
  const w = wordById(parseKey(key).wordId);
  return !!w && !w.deleted;
}

// ---------------------------------------------------------------------------
// создание и миграции
// ---------------------------------------------------------------------------

function freshState() {
  return {
    v: VERSION,
    deviceId: uuid(),
    words: [],
    cards: {},
    settings: { goal: 20, newPerDay: 20, autoSpeak: false },
    stats: { day: today(), done: 0 },
    log: {},
    peerLogs: {},
  };
}

// Переименование поля перевода и направления карточки: `<id>|from` → `<id>|to`.
// Прогресс не теряется, потому что переезжает вся запись карточки целиком.
function renameDir(s, from, to) {
  for (const w of s.words || []) {
    if (!w[to]) w[to] = w[from] || '';
    delete w[from];
  }
  const suffix = '|' + from;
  const renamed = {};
  for (const [key, card] of Object.entries(s.cards || {})) {
    renamed[key.endsWith(suffix) ? key.slice(0, -suffix.length) + '|' + to : key] = card;
  }
  s.cards = renamed;
}

// Стадий стало три вместо пяти (v5): «помню» — последняя, за ней архив. Коробки 4 и 5
// прижимаются к 4 — «направление пройдено» (DONE_BOX в srs.js; импортировать его
// отсюда нельзя, srs.js сам зависит от state.js). Слово, у которого пройдены обе
// стороны, сразу уходит в архив: по новым правилам оно уже выучено.
// updated двигаем, чтобы синхронизация увезла результат, а не вернула коробки 5.
// В «выучено за неделю» это не идёт: слова выучены не сегодня.
const DONE_BOX = 4;
const ARCHIVE_DAYS = 16;

function threeStages(s) {
  const stamp = now();
  const byWord = {};
  for (const [key, card] of Object.entries(s.cards || {})) {
    if (!card || typeof card !== 'object') continue;
    if (card.box > DONE_BOX) {
      card.box = DONE_BOX;
      card.updated = stamp;
    }
    const id = key.slice(0, key.lastIndexOf('|'));
    (byWord[id] = byWord[id] || []).push(card);
  }
  for (const cards of Object.values(byWord)) {
    if (cards.length < 2 || cards.some((c) => c.arch || c.box < DONE_BOX)) continue;
    for (const c of cards) {
      c.arch = true;
      c.due = addDays(ARCHIVE_DAYS);
      c.updated = stamp;
    }
  }
}

// Миграции только вперёд и только достраивающие: ничего не удаляем и не перетираем.
function migrate(raw) {
  const s = raw;

  // Язык перевода менялся: русский → украинский (v3) → снова русский (v4).
  // Обе миграции переименовывают одно и то же поле и одно направление карточки,
  // поэтому пишем их как одну пару взаимно обратных переходов.
  if (!s.v || s.v < 3) renameDir(s, 'ru', 'ua');
  if (s.v < 4) renameDir(s, 'ua', 'ru');
  if (s.v < 5) threeStages(s);
  s.v = VERSION;

  if (!s.deviceId) s.deviceId = uuid();
  if (!Array.isArray(s.words)) s.words = [];
  if (!s.cards || typeof s.cards !== 'object') s.cards = {};
  if (!s.settings) s.settings = {};
  if (typeof s.settings.goal !== 'number') s.settings.goal = 20;
  if (typeof s.settings.newPerDay !== 'number') s.settings.newPerDay = 20;
  if (typeof s.settings.autoSpeak !== 'boolean') s.settings.autoSpeak = false;
  if (!s.stats) s.stats = { day: today(), done: 0 };
  // Журнал по дням для точности и серии (см. srs.js). У старых состояний его нет —
  // серия начинается с нуля: восстановить прошлые дни не из чего.
  if (!s.log || typeof s.log !== 'object') s.log = {};
  // Журналы других устройств того же человека, приезжают синхронизацией (sync.js).
  // Свой журнал пишется только сюда, в log: иначе два устройства спорили бы за одну запись.
  if (!s.peerLogs || typeof s.peerLogs !== 'object') s.peerLogs = {};
  return s;
}

// Новый день — счётчик дневной цели обнуляется. Прогресс по карточкам не трогаем.
function rollDay() {
  if (state.stats.day !== today()) {
    state.stats.day = today();
    state.stats.done = 0;
  }
}

// ---------------------------------------------------------------------------
// загрузка и сохранение
// ---------------------------------------------------------------------------

export async function load(key = 'state') {
  stateKey = key;
  let raw = null;
  try {
    raw = await db.get(stateKey);
  } catch (e) {
    console.warn('не удалось прочитать состояние:', e);
  }
  const storedVersion = raw && typeof raw === 'object' ? raw.v : null;
  state = raw && typeof raw === 'object' ? migrate(raw) : freshState();
  reindex();
  rollDay();

  // Результат миграции сразу закрепляем на диске. Иначе она проигрывается заново при
  // каждом запуске, а любая частичная запись из другого места оставит данные между
  // двумя форматами — ровно так теряются переводы при переименовании поля.
  if (storedVersion !== state.v) save();
}

// Пишем по очереди: два быстрых ответа подряд не должны спорить за одну запись.
let writeChain = Promise.resolve();

// Подписка на сохранения — по ней синхронизация узнаёт, что пора отправлять.
// Отдельный слушатель, а не импорт sync.js отсюда: состояние не должно зависеть от сети.
const saveListeners = [];

export function onSave(fn) {
  saveListeners.push(fn);
}

export function save() {
  for (const fn of saveListeners) fn();
  writeChain = writeChain
    .then(() => db.set(stateKey, state))
    .catch((e) => console.warn('не удалось сохранить состояние:', e));
  return writeChain;
}

// ---------------------------------------------------------------------------
// слова
// ---------------------------------------------------------------------------

function makeCards(wordId) {
  for (const dir of DIRS) {
    const key = cardKey(wordId, dir);
    if (state.cards[key]) continue;
    state.cards[key] = { box: 1, due: today(), arch: false, updated: now() };
  }
}

// Счётчик в id нового слова. Без него id — это миллисекунды плюс случайное число
// до десяти тысяч, и два слова, заведённых в одну миллисекунду (пачкой, в тестах),
// изредка получали одинаковый id: второе слово молча теряло свои карточки.
// Уже выданные id не меняются — меняется только способ выдавать новые.
let idSeq = 0;

export function addWord({ es, ru, ex = '', mn = '', pos = '' }) {
  const word = {
    id:
      'u' +
      Date.now().toString(36) +
      (idSeq++).toString(36) +
      Math.floor(Math.random() * 1e4).toString(36),
    es,
    ru,
    ex,
    mn,
    pos,
    cat: '',
    created: now(),
    updated: now(),
    deleted: false,
    // Слово, заведённое руками, репозиторию не принадлежит и обновляться из него не должно.
    edited: true,
  };
  state.words.push(word);
  index.set(word.id, word);
  bumpDeck();
  makeCards(word.id);
  save();
  return word;
}

// Единственный законный способ поменять поля слова. Кроме самой правки помечает слово
// как отредактированное — после этого пополнение колоды его не трогает.
export function updateWord(id, patch) {
  const w = wordById(id);
  if (!w) return null;
  Object.assign(w, patch, { updated: now(), edited: true });
  bumpDeck();
  save();
  return w;
}

// Удаление — это tombstone, а не вычёркивание из массива.
export function deleteWord(id) {
  const w = wordById(id);
  if (!w) return;
  w.deleted = true;
  w.updated = now();
  bumpDeck();
  save();
}

// «Отменить» в тосте после удаления. Это не воскрешение из колоды, против которого
// стоят tombstone: пользователь передумал через секунду, и прогресс никуда не делся —
// карточки удалённого слова лежат на месте.
export function undeleteWord(id) {
  const w = wordById(id);
  if (!w) return;
  w.deleted = false;
  w.updated = now();
  bumpDeck();
  save();
}

// Пометка «есть проблема» — локальная памятка на потом, никуда не отправляется.
// В отличие от updateWord не трогает `edited`: слово всё равно должно чиниться
// пополнением колоды, а не замораживаться из-за жалобы на него.
export function flagWord(id, on) {
  const w = wordById(id);
  if (!w) return;
  w.flagged = !!on;
  w.updated = now();
  save();
}

// ---------------------------------------------------------------------------
// пополнение колоды из репозитория
// ---------------------------------------------------------------------------

// Слово считается нетронутым, пока пользователь его не редактировал.
//
// Флаг явный, а не «created !== updated»: обе метки берутся из Date и при быстром
// редактировании попадают в одну миллисекунду — правка тогда молча теряется
// при следующем пополнении колоды. Такую ошибку почти невозможно заметить.
function isPristine(w) {
  return !w.edited;
}

// Поля, которые приезжают из репозитория. Прогресс и метки сюда не входят.
const SEED_FIELDS = ['es', 'ru', 'ex', 'pos', 'cat'];

// Читаем deck.seed.json и добавляем те id, которых нет локально.
//
// Существующие слова обновляем только если пользователь их не трогал: тогда репозиторий
// остаётся источником правды и опечатка в переводе чинится одним пушем. Как только слово
// отредактировано в приложении, оно замораживается и пополнение его больше не касается.
// Удалённые (tombstone) не воскрешаем — их id тоже считается известным.
export async function mergeSeed() {
  let seed;
  try {
    const res = await fetch('deck.seed.json');
    if (!res.ok) throw new Error('HTTP ' + res.status);
    seed = await res.json();
  } catch (e) {
    console.warn('колода из репозитория недоступна, работаем с локальной:', e);
    return 0;
  }
  if (!seed || !Array.isArray(seed.words)) {
    console.warn('deck.seed.json не похож на колоду');
    return 0;
  }

  let added = 0;
  let refreshed = 0;

  for (const sw of seed.words) {
    if (!sw || !sw.id) continue;

    const existing = index.get(sw.id);
    if (existing) {
      if (existing.deleted || !isPristine(existing)) continue;
      let changed = false;
      for (const field of SEED_FIELDS) {
        const value = sw[field] || '';
        if (existing[field] !== value) {
          existing[field] = value;
          changed = true;
        }
      }
      // conj — булев признак спряжения (см. pickDistractors в srs.js), а не строка,
      // поэтому идёт отдельно от SEED_FIELDS и их общего `|| ''`.
      const conj = !!sw.conj;
      if (!!existing.conj !== conj) {
        existing.conj = conj;
        changed = true;
      }
      // `updated` не двигаем: слово должно остаться нетронутым и для следующего пополнения.
      if (changed) refreshed++;
      continue;
    }

    const stamp = now();
    const word = {
      id: sw.id,
      es: sw.es || '',
      ru: sw.ru || '',
      ex: sw.ex || '',
      mn: sw.mn || '',
      pos: sw.pos || '',
      cat: sw.cat || '',
      conj: !!sw.conj,
      created: stamp,
      updated: stamp,
      deleted: false,
    };
    state.words.push(word);
    index.set(word.id, word);
    makeCards(word.id);
    added++;
  }

  const cats = JSON.stringify(seed.categories || {});
  const catsChanged = JSON.stringify(state.categories || {}) !== cats;
  if (catsChanged) state.categories = seed.categories || {};

  // Списки к урокам приезжают целиком, как темы: это не данные пользователя,
  // а ссылки на слова колоды, и править их можно только пушем.
  const lists = JSON.stringify(seed.lists || []);
  const listsChanged = JSON.stringify(state.lists || []) !== lists;
  if (listsChanged) state.lists = seed.lists || [];

  // Пары (противоположности и похожие на вид) — так же: связь двух слов колоды,
  // а не поле слова. У каждого слова остаются своя карточка и свой прогресс.
  const pairs = JSON.stringify(seed.pairs || []);
  const pairsChanged = JSON.stringify(state.pairs || []) !== pairs;
  if (pairsChanged) state.pairs = seed.pairs || [];

  if (added || refreshed || catsChanged || listsChanged || pairsChanged) {
    state.seedVersion = seed.version;
    // Пополнение меняет тексты слов — кэш ответов в srs.js обязан это заметить.
    bumpDeck();
    save();
  }
  return added;
}

// Списки к урокам, свежие сверху. Связь со словами живёт в списке, а не в словах:
// в список преподавателя попадают и новые слова, и давно лежащие в колоде.
// Удалённые слова из списка выпадают; список, в котором не осталось слов, не показывается.
export function wordLists() {
  const live = new Set(state.words.filter((w) => !w.deleted).map((w) => w.id));
  return (state.lists || [])
    .map((l) => ({ ...l, words: (l.words || []).filter((id) => live.has(id)) }))
    .filter((l) => l.words.length)
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}

// Пары слова: [{ kind, word }], где kind — 'opposite' (abrir — cerrar)
// или 'similar' (puerta — puerto), word — второе слово пары. Удалённые выпадают.
// У слова может быть несколько пар: levantarse — и sentarse, и acostarse.
export function pairsOf(id) {
  const out = [];
  for (const p of state.pairs || []) {
    const i = (p.words || []).indexOf(id);
    if (i < 0) continue;
    const other = wordById(p.words[1 - i]);
    if (other && !other.deleted) out.push({ kind: p.kind, word: other });
  }
  return out;
}

// Темы колоды: код → название. Приезжают из deck.seed.json, поэтому переименовать
// тему можно одним пушем, не трогая слова.
export function categories() {
  const known = state.categories || {};
  const used = new Set();
  for (const w of state.words) if (!w.deleted && w.cat) used.add(w.cat);
  return [...used].map((code) => [code, known[code] || code]);
}
