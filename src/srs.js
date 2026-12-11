// Движок повторений: коробки Лейтнера, архив, веса режимов, сборка очереди.
// Логика перенесена из reference/palabras.html, про DOM здесь ничего не знают.

import {
  state,
  today,
  addDays,
  now,
  save,
  wordById,
  parseKey,
  isLiveKey,
  deckRevision,
  pairsOf,
} from './state.js';

// Имена стадий вместо номеров коробок, как у WaniKani: «коробка 3» ничего не говорит
// тому, кто не читал про Лейтнера, а «помню» — говорит. Номер остаётся в подписи шкалы.
//
// Стадий три, и «помню» — последняя: верный ответ на ней отправляет слово в архив.
// Раньше были ещё «уверенно» и «твёрдо», и до архива нужно было четыре верных ответа
// в каждую сторону с паузами 2, 4 и 8 дней — минимум две недели на слово. Архив
// наполнялся так медленно, что «выучено» почти не росло.
export const STAGES = ['учу', 'знакомо', 'помню'];

// Коробка «направление пройдено»: верный ответ из «помню». Это не стадия — слово
// уходит в архив, как только пройдены обе его карточки (см. grade). Отдельная коробка
// нужна, пока одна сторона уже пройдена, а вторая ещё учится: её карточка ждёт здесь
// и изредка проверяется. Записи из старых версий с коробками 5 сюда же и прижимаются.
export const DONE_BOX = STAGES.length + 1;

export const INTERVALS = [1, 2, 4, 8]; // дни для коробок 1..DONE_BOX
export const BOX_LABEL = ['1 день', '2 дня', '4 дня', '8 дней'];
// Как часто проверяется слово из архива.
export const ARCHIVE_DAYS = 16;

export function stageLabel(card) {
  if (!card) return '';
  if (card.arch) return 'архив';
  if (isNewCard(card)) return 'новое';
  return STAGES[card.box - 1] || 'выучено';
}

// Стадия слова для подписей: пройденная коробка показывается последней стадией,
// пока слово не ушло в архив.
export function wordStage(id) {
  return STAGES[Math.min(wordBox(id), STAGES.length) - 1];
}

// Потолок коробки для каждого режима. Узнать слово среди двух-трёх вариантов много легче,
// чем вспомнить его с нуля, поэтому одинаково засчитывать режимы нельзя — иначе слова
// «выучиваются» фальшиво.
//
// letters даёт буквы в подсказку, поэтому останавливается на «помню».
// Пройти «помню» в направлении RU→ES (DONE_BOX) — только чистым вводом по памяти.
//
// У flip потолок тоже DONE_BOX, и это не поблажка. flip обслуживает ровно одно направление —
// ES→RU (MODE_DIR), где кроме него есть только choice с выбором из трёх. Пока потолок
// flip был 3, es-карточка не могла подняться выше третьей коробки ничем вообще:
// половина колоды возвращалась каждые четыре дня вечно, а коробка слова (минимум двух
// направлений) никогда не показывала больше тройки. Оценка у flip своя, зато честная —
// как во всех SRS, где пользователь сам говорит «помнил», — а RU→ES от этого не страдает:
// туда flip не попадает ни при каких настройках.
//
// listen (диктант) — 3, как у choice: записать услышанное — проверка слуха и написания,
// а не того, что слово значит. Пройти «помню» es-карточке по-прежнему даёт только flip.
export const MAX_BOX = { type: 4, letters: 3, flip: 4, choice: 3, listen: 3, match: 0 };

// ---------------------------------------------------------------------------
// выбор режима
// ---------------------------------------------------------------------------

function pickOne(list) {
  return list[Math.floor(Math.random() * list.length)];
}

// dir "ru" — показываем русское, вспоминаем испанское (воспроизведение).
// dir "es" — показываем испанское, вспоминаем русское (узнавание).
//
// Чем выше коробка, тем меньше подсказок: сначала выбор из вариантов, потом сборка
// из букв, потом чистый ввод. Обратно režим не «понижается» — за этим следит MAX_BOX.
// Какое направление карточки требует режим, если его выбрали руками.
// null — режим работает в обе стороны. type и letters всегда RU→ES (воспроизведение),
// flip всегда ES→RU (узнавание), иначе задание теряет смысл.
// listen — ES: стимул испанский (звучит слово), значит и карточка «узнавание».
export const MODE_DIR = { type: 'ru', letters: 'ru', flip: 'es', choice: null, listen: 'es', match: null };

export const MODE_LABEL = {
  choice: 'Квиз',
  type: 'Ввод',
  letters: 'Из букв',
  listen: 'Диктант',
  flip: 'Карточки',
  match: 'Пары',
};

// Режимы, которые сами задают карточку. `match` работает пачками, а не карточками,
// поэтому в выборе режима для очереди не участвует.
function cardModes(modes) {
  if (!modes || !modes.size) return [];
  return [...modes].filter((m) => m !== 'match' && MAX_BOX[m] !== undefined);
}

// Направления, которые нужны выбранным режимам. null — годятся любые.
// Если выбраны и «ввод» (RU→ES), и «карточки» (ES→RU), в занятие идут оба направления.
export function allowedDirs(modes) {
  const chosen = cardModes(modes);
  if (!chosen.length) return null;
  const dirs = new Set();
  for (const m of chosen) {
    if (!MODE_DIR[m]) return null; // choice работает в обе стороны — ограничивать нечем
    dirs.add(MODE_DIR[m]);
  }
  return dirs;
}

// opts.listen — есть ли испанский голос. Движок о синтезе речи не знает, а без голоса
// диктант невозможен: тогда его нет ни среди выбранных руками, ни в лестнице.
export function pickMode(key, modes, opts = {}) {
  const { dir } = parseKey(key);

  // Режимы, выбранные руками, важнее лестницы коробок: пользователь знает, что хочет
  // потренировать. Веса MAX_BOX при этом остаются в силе, так что схитрить не выйдет.
  const chosen = cardModes(modes).filter(
    (m) => (!MODE_DIR[m] || MODE_DIR[m] === dir) && (m !== 'listen' || opts.listen),
  );
  if (chosen.length) return pickOne(chosen);

  const card = state.cards[key];
  const box = card ? card.box : 1;

  if (card && card.arch) return dir === 'ru' ? 'type' : 'flip';

  // Лестница симметрична в обе стороны: сначала вариант подсказан, дальше подсказок нет.
  // На «помню» — только режимы, способные её пройти: choice с потолком 3 там бы
  // ничего не сдвинул, и карточка застряла бы там же, откуда только что вышла.
  // Диктант — третьим вариантом там, где es-карточке ещё подсказывают: на слух и в
  // написании слово закрепляется, пока его учат.
  if (dir === 'es') {
    if (box <= 2) return pickOne(opts.listen ? ['flip', 'choice', 'listen'] : ['flip', 'choice']);
    return 'flip';
  }

  if (box === 1) return pickOne(['choice', 'letters']);
  if (box === 2) return pickOne(['letters', 'type']);
  return 'type';
}

// ---------------------------------------------------------------------------
// дистракторы для режима choice
// ---------------------------------------------------------------------------

// Вариант, который не отличить от правильного, делает выбор бессмысленным, а слишком
// далёкий — тривиальным. Поэтому берём по приоритету: та же часть речи → близкая длина
// → что угодно. Слово с тем же переводом не берём никогда.
//
// Спряжение (ser/estar/tener, поле conj) отдельно от обычных слов: вариант вроде
// «hablar» рядом с «tienen» не проверяет знание языка, а угадывается по виду — глагол
// в инфинитиве и личная форма даже близко не похожи. Спряжения путаем только между
// собой, обычные слова — только между собой; на «что угодно» скатываемся лишь если
// кандидатов своего вида не хватило.
//
// Самый первый ярус — пара «похожие» (см. pairs в deck.seed.json): puerta получает «порт».
export function pickDistractors(word, dir, n = 2) {
  const answerOf = (w) => (dir === 'es' ? w.ru : w.es);
  const correct = answerOf(word);

  const usable = state.words.filter(
    (w) => !w.deleted && w.id !== word.id && w.es && w.ru && answerOf(w) !== correct,
  );
  const sameKind = (w) => !!w.conj === !!word.conj;
  // Похожее на вид слово (puerta — puerto) — первым вариантом, если оно есть:
  // именно их и путают, а случайное «кровать» рядом с «дверью» ничего не проверяет.
  const similar = new Set(pairsOf(word.id).filter((p) => p.kind === 'similar').map((p) => p.word.id));

  const tiers = [
    shuffle(usable.filter((w) => similar.has(w.id))),
    shuffle(usable.filter((w) => sameKind(w) && w.pos && w.pos === word.pos)),
    shuffle(usable.filter((w) => sameKind(w) && Math.abs(answerOf(w).length - correct.length) <= 3)),
    shuffle(usable.filter(sameKind)),
    shuffle(usable.slice()),
  ];

  const out = [];
  const taken = new Set();
  for (const tier of tiers) {
    for (const w of tier) {
      if (out.length >= n) break;
      if (taken.has(w.id) || out.some((o) => answerOf(o) === answerOf(w))) continue;
      taken.add(w.id);
      out.push(w);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// разминка match
// ---------------------------------------------------------------------------

export const MATCH_PAIRS = 6;

// Сколько выученных слов максимум подмешивать в одно занятие.
export const MAX_ARCHIVE_MIX = 3;

// Пачка из шести пар в начале сессии — только если карточек к повторению вообще хватает.
// Разминка не должна становиться единственным содержанием дня.
//
// Только из уже знакомых слов: соединять пары из слов, которых ни разу не видел, —
// гадание, а не разминка. Новое слово сначала показывается экраном знакомства.
export function pickMatchWords() {
  const ids = [];
  const seen = new Set();
  for (const key of queue) {
    const w = wordOf(key);
    if (!w || seen.has(w.id) || !w.es || !w.ru || isNewWord(w.id)) continue;
    seen.add(w.id);
    ids.push(w);
    if (ids.length >= MATCH_PAIRS) break;
  }
  return ids.length >= MATCH_PAIRS ? shuffle(ids) : null;
}

// Разминка «Противоположности»: та же сетка, что у «Пар», но обе колонки испанские —
// слева abrir, справа cerrar. Проверяет связку, которую показало знакомство.
// Только пары, где оба слова уже знакомы (не новые), и каждое слово в пачке один раз:
// levantarse стоит и в паре с sentarse, и в паре с acostarse, и вместе они дали бы
// два верных ответа на одну кнопку. Сначала пары, задевающие слова этого занятия.
// Возвращает элементы в форме слов «Пар» ({ id, es, ru }, где ru — второе испанское
// слово), чтобы режим match рисовал их без переделки; null, если пар меньше трёх.
export const OPPOSITE_PAIRS = 5;
const OPPOSITE_MIN = 3;

export function pickOpposites() {
  const inQueue = new Set(queue.map((key) => parseKey(key).wordId));
  const live = (id) => {
    const w = wordById(id);
    return w && !w.deleted && w.es && !isNewWord(id) ? w : null;
  };
  const candidates = shuffle(
    (state.pairs || []).filter((p) => p.kind === 'opposite' && p.words.every(live)),
  ).sort((a, b) => Number(b.words.some((id) => inQueue.has(id))) - Number(a.words.some((id) => inQueue.has(id))));

  const used = new Set();
  const out = [];
  for (const p of candidates) {
    if (out.length >= OPPOSITE_PAIRS) break;
    if (p.words.some((id) => used.has(id))) continue;
    p.words.forEach((id) => used.add(id));
    // Какое слово слева — случайно: иначе «положительное» всегда было бы слева,
    // и вторую колонку можно было бы угадывать по виду.
    const [a, b] = Math.random() < 0.5 ? p.words : [p.words[1], p.words[0]];
    out.push({ id: p.id, es: wordById(a).es, ru: wordById(b).es });
  }
  return out.length >= OPPOSITE_MIN ? out : null;
}

// ---------------------------------------------------------------------------
// очередь сессии
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// трудные слова и новые слова за день
// ---------------------------------------------------------------------------

// Слово становится трудным после четырёх промахов. Промах засчитывается не чаще раза
// в день на карточку: неверная карточка возвращается в очередь и может провалиться
// ещё дважды за то же занятие, а трудность — это «не держится от дня ко дню».
// В Anki такие карточки называются leech, порог по умолчанию — восемь; у нас коробок
// пять, а не десятки ступеней, поэтому порог ниже.
export const LEECH = 4;

function noteLapse(c) {
  const t = today();
  if (c.lapseDay === t) return;
  c.lapseDay = t;
  c.lapses = (c.lapses || 0) + 1;
}

// Трудное — пока не выучено: слово, дошедшее до архива, справилось с трудностью само.
export function isHard(id) {
  const es = state.cards[id + '|es'];
  const ru = state.cards[id + '|ru'];
  if (!es && !ru) return false;
  if ((es && es.arch) || (ru && ru.arch)) return false;
  return Math.max((es && es.lapses) || 0, (ru && ru.lapses) || 0) >= LEECH;
}

export function hardWordIds() {
  const ids = new Set();
  for (const key of Object.keys(state.cards)) {
    if (!isLiveKey(key)) continue;
    const id = parseKey(key).wordId;
    if (!ids.has(id) && isHard(id)) ids.add(id);
  }
  return ids;
}

// Новых слов в день — отдельно от размера занятия, как в Anki и Lingvist. Без этого
// свежая колода в двести сорок слов отдаёт новые занятие за занятием, пока не кончится,
// а через день все они разом возвращаются на повторение. 0 — без лимита.
export const NEW_PER_DAY = [10, 20, 40, 0];

export function newPerDay() {
  const n = state.settings && state.settings.newPerDay;
  return typeof n === 'number' ? n : 20;
}

// Карточка новая, если её ещё ни разу не спрашивали. У карточек, заведённых до появления
// поля seen, его нет: тех, что выше первой коробки, явно спрашивали, а лежащие в первой
// считаем новыми — для слова, которое так и не поднялось, это почти правда.
function isNewCard(c) {
  return !c.seen && !c.arch && c.box === 1;
}

function wordCards(id) {
  return ['|es', '|ru'].map((s) => state.cards[id + s]).filter(Boolean);
}

export function isNewWord(id) {
  const cards = wordCards(id);
  return cards.length > 0 && cards.every(isNewCard);
}

// Сколько слов впервые встретилось сегодня: хотя бы одна карточка спрошена сегодня,
// и ни одна — раньше.
function introducedToday() {
  const t = today();
  const ids = new Set();
  for (const key of Object.keys(state.cards)) {
    if (!isLiveKey(key)) continue;
    const id = parseKey(key).wordId;
    if (ids.has(id)) continue;
    const cards = wordCards(id);
    // «Уже знаю» — не новое слово, взятое в работу, а знакомое, и дневной лимит
    // оно не тратит: иначе десять знакомых слов съели бы половину дня.
    if (cards.some((c) => c.known === t)) continue;
    if (cards.some((c) => c.seen === t) && cards.every((c) => c.seen === t || isNewCard(c))) {
      ids.add(id);
    }
  }
  return ids.size;
}

export function newLeftToday() {
  const limit = newPerDay();
  if (!limit) return Infinity;
  return Math.max(0, limit - introducedToday());
}

// Сколько ждёт сегодня, без оглядки на настройки занятия: повторение отдельно,
// новые — отдельно и уже с учётом дневного лимита.
export function todayCounts() {
  const t = today();
  const review = new Set();
  const fresh = new Set();
  for (const key of Object.keys(state.cards)) {
    if (!isLiveKey(key)) continue;
    const c = state.cards[key];
    if (c.arch || c.due > t) continue;
    const id = parseKey(key).wordId;
    if (isNewWord(id)) fresh.add(id);
    else review.add(id);
  }
  return { review: review.size, fresh: Math.min(fresh.size, newLeftToday()) };
}

// Оставить в очереди не больше `left` новых слов. Порядок ключей уже случайный,
// поэтому берём первые встретившиеся.
function limitNew(keys, left) {
  if (left === Infinity) return keys;
  const allowed = new Set();
  return keys.filter((key) => {
    const id = parseKey(key).wordId;
    if (!isNewWord(id)) return true;
    if (allowed.has(id)) return true;
    if (allowed.size >= left) return false;
    allowed.add(id);
    return true;
  });
}

let queue = [];

function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Слова одной темы — не подряд. При знакомстве смысловые группы мешают: «рука, нога,
// голова» подряд путаются друг с другом сильнее, чем вперемешку с другими темами
// (Tinkham 1993, Waring 1997). Перемешивание и так почти всегда разводит темы,
// но на колоде, где треть слов — глаголы, соседи из одной темы выпадают часто.
// Жадно: если карточка той же темы, что предыдущая, меняем её с ближайшей другой.
// Когда другой темы нет (занятие по одной теме), оставляем как есть.
export function spreadCats(keys) {
  const catOf = (key) => {
    const w = wordById(parseKey(key).wordId);
    return (w && w.cat) || '';
  };
  const out = keys.slice();
  for (let i = 1; i < out.length; i++) {
    const prev = catOf(out[i - 1]);
    if (!prev || catOf(out[i]) !== prev) continue;
    for (let j = i + 1; j < out.length; j++) {
      if (catOf(out[j]) !== prev) {
        [out[i], out[j]] = [out[j], out[i]];
        break;
      }
    }
  }
  return out;
}

function archivedKeys() {
  return Object.keys(state.cards).filter((k) => state.cards[k].arch && isLiveKey(k));
}

// Настройки текущего занятия. Пустые — обычный режим «что созрело к повторению».
//   source: 'due' | 'random' | 'picked' | 'hard' | 'list'
//   cats:   Set с кодами тем (пустой — все темы)
//   size:   сколько слов взять (0 — сколько есть)
//   modes:  Set с режимами (пустой — авто, по лестнице коробок)
//   picked: Set с id слов для source: 'picked'
//   list:   массив id слов для source: 'list' — список к уроку
let session = {};

export function setSession(options) {
  session = options || {};
}

export function getSession() {
  return session;
}

// Ограничиваем занятие по словам, а не по карточкам: «20 слов» для человека — это
// двадцать слов, даже если у каждого два направления.
function limitByWords(keys, size) {
  if (!size || size <= 0) return keys;
  const allowed = new Set();
  for (const key of keys) {
    if (allowed.size >= size) break;
    allowed.add(parseKey(key).wordId);
  }
  return keys.filter((key) => allowed.has(parseKey(key).wordId));
}

// Ставит карточки второго слова пары сразу за карточками первого. Порядок пар —
// по первому появлению в уже перемешанной очереди. Слово из двух пар (levantarse)
// тянет за собой обе.
function pairsTogether(keys) {
  const partners = new Map();
  for (const p of state.pairs || []) {
    const [a, b] = p.words;
    if (!partners.has(a)) partners.set(a, []);
    if (!partners.has(b)) partners.set(b, []);
    partners.get(a).push(b);
    partners.get(b).push(a);
  }
  const byWord = new Map();
  for (const key of keys) {
    const id = parseKey(key).wordId;
    if (!byWord.has(id)) byWord.set(id, []);
    byWord.get(id).push(key);
  }
  const out = [];
  const placed = new Set();
  const place = (id) => {
    if (placed.has(id) || !byWord.has(id)) return;
    placed.add(id);
    out.push(...byWord.get(id));
    for (const other of partners.get(id) || []) place(other);
  };
  for (const key of keys) place(parseKey(key).wordId);
  return out;
}

export function buildQueue(options) {
  if (options) session = options;
  const source = session.source || 'due';
  const dirs = allowedDirs(session.modes);
  const cats = session.cats && session.cats.size ? session.cats : null;
  const t = today();

  let out = Object.keys(state.cards).filter(isLiveKey);

  if (source === 'picked') {
    // Слово, отмеченное галочкой вручную, идёт в занятие любым — архивное в том числе.
    // Просил именно его, прятать нечего.
    const picked = session.picked;
    out = out.filter((key) => picked && picked.has(parseKey(key).wordId));
  } else if (source === 'list') {
    // Список к уроку — все его слова независимо от срока, но без выученных:
    // архивные в цель не идут (counted: false), и занятие из них цель не набирало бы.
    // Выученное слово из списка всегда можно отметить руками и прогнать «Выбранными».
    const list = new Set(session.list || []);
    out = out.filter((key) => list.has(parseKey(key).wordId) && !state.cards[key].arch);
  } else if (source === 'pairs') {
    // Слова из пар (противоположности и похожие), без выученных — как список к уроку.
    const inPairs = new Set((state.pairs || []).flatMap((p) => p.words));
    out = out.filter((key) => inPairs.has(parseKey(key).wordId) && !state.cards[key].arch);
  } else if (source === 'hard') {
    // Трудные — независимо от срока: их и выбирают, чтобы прогнать вне очереди.
    const hard = hardWordIds();
    out = out.filter((key) => hard.has(parseKey(key).wordId));
  } else {
    // Архив — отдельное состояние «выучено, проверяем изредка», и сам по себе в занятие
    // он не идёт: подмешивается ниже и дозированно. Раньше у «случайных» этого фильтра
    // не было, и архивные приходили как обычные — но в цель они не идут
    // (counted: false), так что цель на таком занятии не набиралась.
    out = out.filter((key) => !state.cards[key].arch);
    if (source !== 'random') out = out.filter((key) => state.cards[key].due <= t);
  }
  if (dirs) out = out.filter((key) => dirs.has(parseKey(key).dir));
  // Темы выбираются независимо от источника: «случайные 20 из семьи и дома» — обычный запрос.
  if (cats) {
    out = out.filter((key) => {
      const w = wordById(parseKey(key).wordId);
      return w && cats.has(w.cat);
    });
  }

  shuffle(out);
  // В списке к уроку слов обычно больше, чем в одном занятии, и занятий по нему будет
  // несколько. Сначала берём то, что дольше не спрашивалось: отвеченное сегодня уезжает
  // по сроку вперёд, и следующее занятие достаёт остальные, а не тот же случайный десяток.
  if (source === 'list') {
    // due — строка «ГГГГ-ММ-ДД», сравнивается как строка. Сортировка устойчивая,
    // так что при равных сроках остаётся порядок после перемешивания.
    out.sort((a, b) => (state.cards[a].due < state.cards[b].due ? -1 : state.cards[a].due > state.cards[b].due ? 1 : 0));
  }
  // Дневной лимит новых — только для обычного повторения. Случайные, выбранные
  // и трудные заказаны руками, и урезать заказ было бы самоуправством.
  if (source === 'due') out = limitNew(out, newLeftToday());
  // Пары идут подряд: abrir — и сразу cerrar. spreadCats их не разводит — у пары
  // почти всегда одна тема, и разведение ровно это и разрушило бы.
  queue = source === 'pairs' ? limitByWords(pairsTogether(out), session.size) : spreadCats(limitByWords(out, session.size));

  // Выученные подмешиваем только в обычное занятие: если слова выбраны руками
  // или заказано «двадцать случайных», подмешивать к ним чужое было бы самоуправством.
  //
  // Делается это после лимита, а не до: иначе на занятии «10 слов» подмешанное выученное
  // конкурировало бы за те же десять мест и почти всегда выбрасывалось. «Десять слов» —
  // это десять новых плюс пара повторений сверху, а не десять на всех.
  //
  // Доля — примерно одна на десять, но не больше MAX_ARCHIVE_MIX за занятие. Без потолка
  // на колоде в пятьсот слов половина занятия превратилась бы в повторение выученного.
  if (source === 'due') {
    const arch = shuffle(archivedKeys()).filter((key) => {
      const { wordId, dir } = parseKey(key);
      if (dirs && !dirs.has(dir)) return false;
      if (!cats) return true;
      const w = wordById(wordId);
      return w && cats.has(w.cat);
    });
    const share = Math.min(Math.round(queue.length / 10), MAX_ARCHIVE_MIX);
    const take = queue.length ? Math.min(arch.length, Math.max(1, share)) : 0;
    for (let i = 0; i < take; i++) {
      queue.splice(Math.floor(Math.random() * (queue.length + 1)), 0, arch[i]);
    }
  }

  return queue.length;
}

// Слова уже собранной очереди — нужны режиму «Пары», который работает пачками,
// а не карточками. Очередь здесь не пересобираем: вызывающий делает это сам, и раньше
// из-за второй пересборки пачки «Пар» оказывались из другой очереди, чем само занятие.
export function sessionWords() {
  const seen = new Set();
  const words = [];
  for (const key of queue) {
    const w = wordOf(key);
    if (!w || seen.has(w.id) || !w.es || !w.ru) continue;
    seen.add(w.id);
    words.push(w);
  }
  return words;
}

export function nextKey() {
  // Пересобираем очередь только для обычного занятия без лимита: там кончившиеся
  // карточки действительно означают «на сегодня всё». Занятие из выбранных или
  // случайных слов конечно по замыслу — иначе оно никогда не закончится.
  //
  // Лимит по словам сюда же: без этой проверки он не работал вовсе. Очередь набиралась
  // на двадцать слов, вычерпывалась, тут же собиралась заново на следующие двадцать —
  // и так пока не кончится вся колода. На свежих двухстах сорока словах это
  // четыреста восемьдесят карточек в одном занятии, которое не кончается.
  const endless = (session.source || 'due') === 'due' && !session.size;
  if (!queue.length && endless) buildQueue();
  return queue.shift() || null;
}

// Сколько слов ещё ждут повторения сегодня — без оглядки на настройки занятия.
// Нужно экрану в конце: «занятие закончено» и «на сегодня всё» — разные вещи,
// и обещать второе, когда созрело ещё две сотни карточек, нельзя.
// Новые сверх дневного лимита сегодня не придут, поэтому и ждущими не считаются.
export function dueWordCount() {
  const { review, fresh } = todayCounts();
  return review + fresh;
}

export function requeue(key) {
  queue.push(key);
}

export function queueLength() {
  return queue.length;
}

// «Повторить ещё раз» на экране итога: прогоняем заново ровно те слова, что были
// в занятии, не трогая сроки.
//
// Ровно те: раньше сюда попадала вся колода целиком — несозревшие карточки и архив
// в том числе, — и кнопка «повторить» запускала пятьсот карточек вместо двадцати.
// По сроку не фильтруем намеренно: у пройденного срок уже сдвинут в будущее,
// а смысл кнопки как раз в том, чтобы пройти пройденное ещё раз.
export function buildExtraQueue(wordIds) {
  const ids = wordIds instanceof Set ? wordIds : new Set(wordIds || []);
  queue = shuffle(
    Object.keys(state.cards).filter((key) => isLiveKey(key) && ids.has(parseKey(key).wordId)),
  );
  return queue.length;
}

// ---------------------------------------------------------------------------
// проверка ответа
// ---------------------------------------------------------------------------

// Сводим ответ к сравнимому виду: нижний регистр, без диакритики, без артикля,
// без знаков препинания. Пользователь учит слово, а не раскладку клавиатуры.
//
// Артикль снимаем последним, уже после чистки и trim. В прототипе он снимался первым,
// и любой пробел или «¿» в начале строки ломал правило: ответ « la llave» приводился
// к «la llave», сравнивался с «llave» и считался ошибкой.
// Три уровня строгости сравнения, от мягкого к точному:
//   loose  — без всей диакритики, ñ тоже становится n;
//   norm   — без ударений, но ñ остаётся буквой;
//   strict — всё как написано, кроме регистра, знаков препинания и артикля.
//
// ñ в испанском — отдельная буква алфавита, а не «n с украшением»: año и ano — разные
// слова, и второе лучше не говорить вслух. Раньше norm снимал тильду вместе с ударениями
// (NFD раскладывает ñ на n + U+0303), и ñ в классе [^a-zñ] был мёртвым кодом.
function loose(s) {
  return (s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(el|la|los|las|un|una)\s+/, '');
}

export function norm(s) {
  return (s || '')
    .toLowerCase()
    .normalize('NFD')
    // Собираем ñ обратно до того, как снимем ударения, — иначе тильда уйдёт с ними.
    .replace(/n\u0303/g, 'ñ')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zñ\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(el|la|los|las|un|una)\s+/, '');
}

const LETTER = /[a-záéíóúüñ]/;

function strict(s) {
  return (s || '')
    .toLowerCase()
    .normalize('NFC')
    .replace(/[^a-záéíóúüñ\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(el|la|los|las|un|una)\s+/, '');
}

// Расстояние Левенштейна. Нужно только чтобы отличить опечатку от незнания,
// поэтому хватает двух строк матрицы.
export function lev(a, b) {
  const m = a.length;
  const n = b.length;
  let prev = [];
  let cur = [];
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    cur[0] = i;
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur.slice();
  }
  return prev[n];
}

// Нормализованные ответы всех живых слов колоды. Нужны, чтобы отличить опечатку
// от соседней формы: «está» вместо «estás» — это не промах пальцем, а другое слово.
//
// Кэшируем по счётчику правок колоды: множество пересобиралось на каждый неверный
// ответ, а это norm() на каждое слово колоды — на трёхстах словах заметно, и чем
// больше колода, тем хуже. deckRevision() меняется при любой правке текста слова.
let answersCache = null;
let answersRev = -1;

function allAnswers() {
  const rev = deckRevision();
  if (answersCache && answersRev === rev) return answersCache;
  const set = new Set();
  for (const w of state.words) if (!w.deleted) set.add(norm(w.es));
  answersCache = set;
  answersRev = rev;
  return set;
}

// "ok" | "accent" | "almost" | "no". Опечатка в один символ засчитывается как верный ответ:
// наказывать за промах пальцем — значит учить печатать, а не язык.
//
// Но снисхождение выключается там, где оно вредит: на коротких словах (soy, es, son
// отличаются одной-двумя буквами) и когда набранное совпадает с другим словом колоды.
// Иначе спряжения «выучиваются» на автомате, а таблица глагола этого не прощает.
const MIN_TYPO_LEN = 5;

// Пары, где диакритика меняет слово: «si» — «если», «sí» — «да». Здесь пропущенный
// знак — не небрежность, а другой ответ, и засчитывать его нельзя.
const ACCENT_PAIRS = new Set([
  'si', 'sí', 'el', 'él', 'tu', 'tú', 'mi', 'mí', 'se', 'sé',
  'te', 'té', 'de', 'dé', 'mas', 'más', 'ano', 'año',
]);

// Ответы колоды в точном написании — чтобы «esta» на месте «está» не засчитывалось
// как пропущенное ударение, если «esta» само есть в колоде.
let strictCache = null;
let strictRev = -1;

function allAnswersStrict() {
  const rev = deckRevision();
  if (strictCache && strictRev === rev) return strictCache;
  const set = new Set();
  for (const w of state.words) if (!w.deleted) set.add(strict(w.es));
  strictCache = set;
  strictRev = rev;
  return set;
}

// Ответ, совпавший со второй половиной пары слова: написал puerto вместо puerta,
// выбрал «закрывать» к abrir. field — какое поле сравниваем: 'es' для набранного
// по-испански, 'ru' для выбранного перевода. Возвращает { kind, word } или null.
// Вердикт это не меняет — промах остаётся промахом, — но разбор называет, с чем спутал.
export function pairMixup(word, value, field) {
  // norm знает только латиницу и кириллицу выбросил бы целиком: русский вариант
  // Квиза приходит из той же колоды, его хватает сравнить как есть.
  const same = field === 'es' ? norm : (s) => (s || '').trim().toLowerCase();
  const v = same(value);
  if (!v) return null;
  return pairsOf(word.id).find((p) => same(p.word[field]) === v) || null;
}

// "accent" — всё верно, кроме диакритики (ударение, ñ, ü). Засчитывается, как у Lingvist
// и Duolingo: наказывать за ударение на телефонной клавиатуре — значит учить печатать.
// Но молча прощать тоже нельзя: раньше такой ответ получал просто «Верно», и выучить
// ударения было невозможно. Поэтому отдельный вердикт — режим показывает, где знак.
export function judge(input, target) {
  const s = strict(input);
  const t = strict(target);
  if (!s) return 'no';
  if (s === t) return 'ok';
  if (loose(input) === loose(target)) {
    if (ACCENT_PAIRS.has(s) && ACCENT_PAIRS.has(t)) return 'no';
    if (allAnswersStrict().has(s)) return 'no';
    return 'accent';
  }
  const a = norm(input);
  const b = norm(target);
  if (b.length >= MIN_TYPO_LEN && lev(a, b) <= 1 && !allAnswers().has(a)) return 'almost';
  return 'no';
}

// Позиции букв в target (после NFC), где ответ разошёлся с ним диакритикой. Нужны только
// для вердикта "accent": тогда буквы двух строк идут один к одному, и достаточно пройти
// их параллельно, пропуская артикль, пробелы и ¿?. Набранный артикль strict уже срезал.
export function accentMarks(input, target) {
  const typed = [...strict(input).replace(/\s+/g, '')];
  const chars = [...(target || '').normalize('NFC').toLowerCase()];
  const article = chars.join('').match(/^\s*(el|la|los|las|un|una)\s+/);
  const marks = new Set();
  let k = 0;
  for (let i = article ? [...article[0]].length : 0; i < chars.length; i++) {
    if (!LETTER.test(chars[i])) continue;
    if (typed[k] !== chars[i]) marks.add(i);
    k++;
  }
  return marks;
}

// Посимвольное сравнение набранного с правильным — для «почти» и близких промахов.
// Возвращает индексы в input.normalize('NFC') (лишние или неверные буквы) и в
// target.normalize('NFC') (пропущенные), либо null, если ответ на правильный не похож:
// в «perro» вместо «gato» подсветка каждой буквы ничего не объясняет.
// Сравниваем по общей подпоследовательности: одна вставленная буква не должна
// окрашивать весь хвост слова, как при сравнении позиция в позицию.
export function diffMarks(input, target) {
  const a = [...(input || '').normalize('NFC').toLowerCase()];
  const b = [...(target || '').normalize('NFC').toLowerCase()];
  const na = norm(input);
  const nb = norm(target);
  if (!na || lev(na, nb) > Math.max(2, Math.ceil(nb.length / 3))) return null;

  // Артикль необязателен, так что «la» в одном из ответов — не ошибка.
  const skip = (chars) => {
    const m = chars.join('').match(/^\s*(el|la|los|las|un|una)\s+/);
    return m ? [...m[0]].length : 0;
  };
  const sa = skip(a);
  const sb = skip(b);
  const x = a.slice(sa);
  const y = b.slice(sb);

  // Таблица длин LCS, затем обратный проход: что не попало в общую часть — расхождение.
  const L = Array.from({ length: x.length + 1 }, () => new Array(y.length + 1).fill(0));
  for (let i = x.length - 1; i >= 0; i--) {
    for (let j = y.length - 1; j >= 0; j--) {
      L[i][j] = x[i] === y[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    }
  }
  const typed = new Set();
  const missing = new Set();
  let i = 0;
  let j = 0;
  while (i < x.length || j < y.length) {
    if (i < x.length && j < y.length && x[i] === y[j]) {
      i++;
      j++;
    } else if (j >= y.length || (i < x.length && L[i + 1][j] >= L[i][j + 1])) {
      if (LETTER.test(x[i])) typed.add(sa + i);
      i++;
    } else {
      if (LETTER.test(y[j])) missing.add(sb + j);
      j++;
    }
  }
  return { typed, missing };
}

// ---------------------------------------------------------------------------
// оценка карточки
// ---------------------------------------------------------------------------

// Архив — состояние поверх коробок: слово выучено, но изредка проверяется.
// Само переключение — без save и пересборки очереди, чтобы пачка обошлась одним разом.
function setArchived(id, on) {
  for (const suffix of ['|es', '|ru']) {
    const c = state.cards[id + suffix];
    if (!c) continue;
    if (on === false) {
      c.arch = false;
      c.box = 2;
      c.due = today();
    } else {
      c.arch = true;
      c.box = DONE_BOX;
      c.due = addDays(ARCHIVE_DAYS);
    }
    c.updated = now();
  }
}

// Очередь после этого не пересобирается, а только теряет карточки слова. Раньше здесь
// стоял buildQueue(), и «в архив» посреди занятия перетасовывало его заново: при лимите
// «десять слов» оставшиеся девять менялись на другие случайные.
export function archiveWord(id, on) {
  setArchived(id, on);
  save();
  return on !== false ? dropWord(id) : [];
}

// Пачкой: на экране конца занятия отмечают сразу по десятку слов, и делать
// столько же записей в базу незачем.
export function archiveWords(ids, on) {
  for (const id of ids) setArchived(id, on);
  save();
  if (on !== false) for (const id of ids) dropWord(id);
}

// Убрать карточки слова из текущей очереди. Возвращает убранные — для «Отменить».
export function dropWord(id) {
  const gone = queue.filter((key) => parseKey(key).wordId === id);
  if (gone.length) queue = queue.filter((key) => parseKey(key).wordId !== id);
  return gone;
}

// Снимок обеих карточек слова до действия и возврат к нему — это и есть «Отменить»
// у тоста. Копируем записи целиком: коробка, срок, архив, счётчик промахов.
export function snapshotWord(id) {
  const snap = {};
  for (const suffix of ['|es', '|ru']) {
    const c = state.cards[id + suffix];
    if (c) snap[suffix] = { ...c };
  }
  return snap;
}

export function restoreWord(id, snap) {
  for (const [suffix, card] of Object.entries(snap)) {
    state.cards[id + suffix] = { ...card, updated: now() };
  }
  save();
}

// Вернуть карточки в начало очереди: отменённое действие должно вернуть ту карточку,
// с которой ушли, а не отправить её в конец занятия.
export function unshiftKeys(keys) {
  const fresh = keys.filter((key) => !queue.includes(key));
  queue.unshift(...fresh);
}

// Поднять карточку, уже стоящую в очереди, в её начало. Нужно паре слов: abrir
// знакомится — и следом знакомится cerrar, а не через пятнадцать карточек.
// Только из очереди: чужое слово в занятие не добавляем, лимит «сколько слов» цел.
export function pullForward(key) {
  const i = queue.indexOf(key);
  if (i <= 0) return i === 0;
  queue.splice(i, 1);
  queue.unshift(key);
  return true;
}

// «Уже знаю» на экране знакомства с новым словом: обе карточки сразу в «помню»,
// как в Memrise и Drops. Не в архив — знакомое на вид слово ещё надо проверить
// вспоминанием: через четыре дня оно придёт обычной карточкой, и верный ответ
// в обе стороны отправит его в архив.
export const KNOWN_BOX = 3;

export function markKnown(id) {
  const t = today();
  for (const c of wordCards(id)) {
    c.box = KNOWN_BOX;
    c.due = addDays(INTERVALS[KNOWN_BOX - 1]);
    c.seen = c.seen || t;
    c.known = t;
    c.updated = now();
  }
  save();
  return dropWord(id);
}

// Потолок для ответа с опечаткой: см. opts.cap в grade.
// Опечатка засчитывается, но «помню» не проходит: в архив — только точным написанием.
export const ALMOST_CAP = STAGES.length;

// Возвращает { box, arch, counted } — что показать в шкале и считать ли в дневную цель.
// opts.cap — потолок для одного ответа ниже потолка режима: «почти — опечатка» засчитывается,
// но пройти «помню» можно только точным написанием.
export function grade(key, mode, correct, opts = {}) {
  const c = state.cards[key];
  if (!c) return null;

  // Первая встреча с карточкой — для дневного лимита новых слов (см. newLeftToday).
  if (!c.seen) c.seen = today();
  // Промах пальцем в «Парах» трудным слово не делает. И в точность не идёт: в «Парах»
  // пишутся только промахи, верные пары не оцениваются вовсе.
  if (mode !== 'match') {
    if (!correct) noteLapse(c);
    logAnswer(correct);
  }

  if (c.arch) {
    if (correct) {
      c.due = addDays(ARCHIVE_DAYS); // помнит — остаётся в архиве
    } else {
      c.arch = false; // забыл — возвращается в оборот
      c.box = 2;
      c.due = today();
      requeue(key);
    }
    c.updated = now();
    save();
    // Архивные повторения в дневную цель не идут: цель про новое, а не про поддержание.
    return { box: c.box, arch: c.arch, counted: false, correct };
  }

  // Коробки 5 остались в записях старых версий и могут приехать синхронизацией
  // с устройства, которое ещё не обновилось.
  if (c.box > DONE_BOX) c.box = DONE_BOX;
  const modeCap = MAX_BOX[mode] === undefined ? DONE_BOX : MAX_BOX[mode];
  const cap = Math.min(modeCap, opts.cap || DONE_BOX);
  if (correct) {
    // Выше потолка режима карточка не поднимается, но и не опускается —
    // за верный ответ наказывать не за что.
    c.box = Math.max(c.box, Math.min(c.box + 1, cap));
  } else if (mode === 'match') {
    c.box = Math.max(1, c.box - 1); // в match много промахов пальцем, полный сброс несправедлив
  } else {
    c.box = 1;
  }
  c.due = correct ? addDays(INTERVALS[c.box - 1]) : today();
  c.updated = now();
  if (!correct) requeue(key); // вернуть в конец сессии
  // В цель идут только верные ответы. Неверная карточка возвращается в очередь и будет
  // отвечена ещё раз — считая обе попытки, цель набиралась бы вдвое быстрее промахов,
  // а число на экране перестало бы значить «столько карточек я вспомнил».
  //
  // Разминка не идёт в цель вообще: она про то, чтобы войти в ритм, а не про повторение.
  const counted = mode !== 'match' && correct;
  if (counted) state.stats.done++;

  // Слово, прошедшее «помню» в обоих направлениях, уходит в архив само.
  // Без этого архив наполнялся только руками, и весь механизм вокруг него — подмешивание
  // выученного, MAX_ARCHIVE_MIX, «изредка проверяется» — просто не запускался: пятая
  // коробка была конечной остановкой с интервалом шестнадцать дней навсегда.
  //
  // Случайно сюда не попасть: «помню» в RU→ES проходится только чистым вводом по памяти. Забыл потом — архив сам вернёт слово в оборот
  // (см. ветку c.arch в начале функции).
  //
  // Разминку сюда не пускаем: match коробки не двигает и решать судьбу слова не должен.
  if (counted && wordBox(parseKey(key).wordId) === DONE_BOX) {
    setArchived(parseKey(key).wordId, true);
    // Выучено на занятии — в журнал дня: отсюда «+N за неделю» у шкалы колоды.
    // Архив руками («Уже знаю», «В архив») сюда не идёт: это не выучено, а уже знал.
    const e = dayLog(today());
    e.a = (e.a || 0) + 1;
    save();
    return { box: DONE_BOX, arch: true, counted, correct };
  }

  save();
  return { box: c.box, arch: false, counted, correct };
}

// ---------------------------------------------------------------------------
// сводка для шкалы коробок
// ---------------------------------------------------------------------------

export function boxCounts() {
  const boxes = new Array(DONE_BOX).fill(0);
  let arch = 0;
  for (const key of Object.keys(state.cards)) {
    if (!isLiveKey(key)) continue;
    const c = state.cards[key];
    if (c.arch) arch++;
    else boxes[Math.min(c.box, DONE_BOX) - 1]++;
  }
  return { boxes, arch };
}

// Коробка слова целиком — минимум из двух его карточек: слово выучено настолько,
// насколько выучено его слабое направление.
export function wordBox(id) {
  const es = state.cards[id + '|es'];
  const ru = state.cards[id + '|ru'];
  const boxes = [es, ru].filter(Boolean).map((c) => Math.min(c.box, DONE_BOX));
  return boxes.length ? Math.min(...boxes) : 1;
}

export function isArchived(id) {
  const c = state.cards[id + '|es'];
  return !!(c && c.arch);
}

export function wordOf(key) {
  return wordById(parseKey(key).wordId);
}

// ---------------------------------------------------------------------------
// журнал по дням: точность, серия дней, прогноз
// ---------------------------------------------------------------------------

// state.log — { 'YYYY-MM-DD': { r, w, a, clear } }: верных, неверных, выученных и «разобрал всё».
// Хранится ровно столько, сколько нужно серии и счёту за неделю. Девяносто дней — с запасом:
// серия дальше пары месяцев считается по тем же записям и рвётся только на пропуске.
const LOG_DAYS = 90;

function dayLog(t) {
  if (!state.log || typeof state.log !== 'object') state.log = {};
  if (!state.log[t]) {
    state.log[t] = { r: 0, w: 0 };
    const old = addDays(-LOG_DAYS);
    for (const d of Object.keys(state.log)) if (d < old) delete state.log[d];
  }
  return state.log[t];
}

function logAnswer(correct) {
  const e = dayLog(today());
  if (correct) e.r++;
  else e.w++;
}

// День засчитан и тогда, когда повторять больше нечего: при трёх созревших словах
// десяти верных ответов не набрать, и серия рвалась бы у того, кто сделал всё.
export function noteDayClear() {
  dayLog(today()).clear = true;
  save();
}

// Журнал всех устройств человека: свой плюс приехавшие синхронизацией (peerLogs).
// Ответы с разных устройств — разные ответы, поэтому складываем. Иначе серия рвалась бы
// в день, когда занимался на планшете, а смотришь на телефоне.
function fullLog() {
  const peers = Object.values(state.peerLogs || {});
  if (!peers.length) return state.log || {};
  const out = {};
  for (const log of [state.log || {}, ...peers]) {
    for (const [d, e] of Object.entries(log)) {
      if (!e) continue;
      const o = out[d] || (out[d] = { r: 0, w: 0 });
      o.r += e.r || 0;
      o.w += e.w || 0;
      if (e.a) o.a = (o.a || 0) + e.a;
      if (e.clear) o.clear = true;
    }
  }
  return out;
}

// Сколько слов ушло в архив с занятий за последние `days` дней, включая сегодня.
// Точность за неделю («87 %») отсюда убрана: без пояснения непонятно, много это или мало,
// а «+5 выучено» понятно сразу и растёт только от занятий.
export function learnedWeek(days = 7) {
  const from = addDays(-(days - 1));
  let n = 0;
  for (const [d, e] of Object.entries(fullLog())) if (d >= from) n += e.a || 0;
  return n;
}

// Серия дней. День засчитан после STREAK_MIN верных ответов — это самый короткий урок
// из настроек — или когда разобрано всё, что созрело.
export const STREAK_MIN = 10;

// Сдвиг даты 'YYYY-MM-DD' на n дней по местному времени, как и today().
export function shiftIso(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  const date = new Date(y, m - 1, d + n);
  return (
    date.getFullYear() +
    '-' +
    String(date.getMonth() + 1).padStart(2, '0') +
    '-' +
    String(date.getDate()).padStart(2, '0')
  );
}

function dayActive(log, d) {
  const e = log[d];
  return !!e && ((e.r || 0) >= STREAK_MIN || !!e.clear);
}

// Один пропуск в семь дней серию не рвёт — заморозка, как у Duolingo, но без покупки
// и без кнопки: она срабатывает сама. Пропущенный день в счёт не идёт, только держит серию.
// Сегодняшний день, пока не засчитан, тоже не рвёт: день ещё не кончился.
//
// Чистая функция от журнала — ничего не хранит, поэтому её нельзя «сломать»
// перестановкой часов или импортом колоды: серия всегда пересчитывается из записей.
export function streakFrom(log, t) {
  const todayDone = dayActive(log, t);
  let d = todayDone ? t : shiftIso(t, -1);
  let days = 0;
  const frozenDays = []; // прикрытые заморозкой дни, от новых к старым
  let pending = null; // пропуск, который станет заморозкой, если за ним найдётся засчитанный день
  let lastFreeze = null; // для правила «одна на семь дней» при обходе назад
  for (let i = 0; i < LOG_DAYS + 7; i++) {
    if (dayActive(log, d)) {
      if (pending) frozenDays.push(pending);
      pending = null;
      days++;
    } else {
      const gap = lastFreeze ? daysBetween(d, lastFreeze) : Infinity;
      if (gap < 7) break;
      // Пропуск после начала истории — не заморозка, а её край.
      if (!Object.keys(log).some((k) => k < d && dayActive(log, k))) break;
      lastFreeze = d;
      pending = d;
    }
    d = shiftIso(d, -1);
  }
  // Пропуск, за которым обход оборвался, ничего не держит — заморозкой он не был.
  return { days, todayDone, frozen: frozenDays[0] || null, frozenDays };
}

function daysBetween(a, b) {
  const [y1, m1, d1] = a.split('-').map(Number);
  const [y2, m2, d2] = b.split('-').map(Number);
  return Math.round((new Date(y2, m2 - 1, d2) - new Date(y1, m1 - 1, d1)) / 86400000);
}

export function streak() {
  return streakFrom(fullLog(), today());
}

// Последние семь дней, сегодня — справа: полоска под серией.
// done — засчитан, frozen — пропуск прощён, missed — пропущен, today — сегодня, пока
// не засчитан (r — сколько верных уже есть). Не календарная неделя: в понедельник
// она была бы пустой рядом с «5 дней подряд», а серия — это как раз вчера и раньше.
export function weekFrom(log, t) {
  const st = streakFrom(log, t);
  const out = [];
  for (let i = 6; i >= 0; i--) {
    const iso = shiftIso(t, -i);
    const [y, m, d] = iso.split('-').map(Number);
    let kind = 'missed';
    if (dayActive(log, iso)) kind = 'done';
    else if (iso === t) kind = 'today';
    else if (st.frozenDays.includes(iso)) kind = 'frozen';
    out.push({ iso, kind, dow: (new Date(y, m - 1, d).getDay() + 6) % 7, r: (log[iso] && log[iso].r) || 0 });
  }
  return out;
}

export function week() {
  return weekFrom(fullLog(), today());
}

export function todayLog() {
  const e = fullLog()[today()];
  return { r: (e && e.r) || 0, w: (e && e.w) || 0 };
}
