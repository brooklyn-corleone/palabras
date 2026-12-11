// Проверка логики повторений вне браузера. Двадцать с лишним сценариев: коробки,
// веса режимов, архив, сборка занятия, пополнение колоды.
//
// В обычном виде не запускается: node не съест ES-модули из src/ без package.json
// с {"type": "module"}, а CLAUDE.md запрещает всё, что похоже на шаг к npm.
// Поэтому запуск — во временной папке:
//
//   sh tests/run.sh
//
// Скрипт делает ровно это: копирует src, колоду и тесты во временную папку,
// кладёт туда package.json и зовёт node --test оттуда.

import test from 'node:test';
import assert from 'node:assert/strict';

import { state, load, today, addDays, addWord, updateWord, deleteWord, mergeSeed } from '../src/state.js';
import * as srs from '../src/srs.js';

// В node нет ни IndexedDB, ни localStorage. db.js это переживает и уходит в память,
// но честно печатает об этом два стека — на каждый прогон. Глушим ровно на время
// загрузки, чтобы не топить в них список тестов.
const realWarn = console.warn;
console.warn = () => {};
await load();
console.warn = realWarn;

function resetDeck() {
  state.words.length = 0;
  for (const k of Object.keys(state.cards)) delete state.cards[k];
  state.stats.done = 0;
}

let seq = 0;
function makeWord(es = 'la llave', ru = 'ключ') {
  seq++;
  return addWord({ es, ru, ex: 'ejemplo ' + seq });
}

// ---------------------------------------------------------------------------

test('norm снимает артикль, ударения и пунктуацию, но ñ оставляет буквой', () => {
  assert.equal(srs.norm('El Teléfono!'), 'telefono');
  assert.equal(srs.norm('  la  Llave  '), 'llave');
  assert.equal(srs.norm('el niño'), 'niño');
  // ñ в разложенном виде (n + U+0303) — так её иногда отдаёт клавиатура или вставка.
  assert.equal(srs.norm('el nin\u0303o'), 'niño');
  assert.equal(srs.norm('¿Cuántos años?'), 'cuantos años');
});

test('judge: точное совпадение, опечатка, промах', () => {
  assert.equal(srs.judge('la llave', 'la llave'), 'ok');
  assert.equal(srs.judge('llave', 'la llave'), 'ok'); // артикль не обязателен
  assert.equal(srs.judge('teléfono', 'el teléfono'), 'ok');
  assert.equal(srs.judge('telefono', 'el teléfono'), 'accent'); // засчитано, но с пометкой
  assert.equal(srs.judge('llavve', 'la llave'), 'almost'); // одна лишняя буква
  assert.equal(srs.judge('puerta', 'la llave'), 'no');
  assert.equal(srs.judge('', 'la llave'), 'no');
});

test('judge: пропущенная диакритика — отдельный вердикт, кроме пар, где она меняет слово', () => {
  resetDeck();
  assert.equal(srs.judge('manana', 'mañana'), 'accent', 'ñ без тильды — та же небрежность, что ударение');
  assert.equal(srs.judge('hablais', 'habláis'), 'accent');
  assert.equal(srs.judge('que', '¿qué?'), 'accent', 'знаки ¿? не требуются');
  assert.equal(srs.judge('pinguino', 'el pingüino'), 'accent');

  // Здесь знак — это другое слово, а не небрежность.
  assert.equal(srs.judge('ano', 'el año'), 'no');
  assert.equal(srs.judge('si', 'sí'), 'no');
  assert.equal(srs.judge('el', 'él'), 'no');
  assert.equal(srs.judge('tu', 'tú'), 'no');

  // Лишнее ударение там, где его нет, — тоже расхождение диакритикой.
  assert.equal(srs.judge('cása', 'la casa'), 'accent');
});

test('judge: ответ без ударения, совпавший с другим словом колоды, — промах', () => {
  resetDeck();
  makeWord('esta', 'эта');
  makeWord('está', 'он/она находится — estar');
  assert.equal(srs.judge('esta', 'está'), 'no');
  assert.equal(srs.judge('está', 'está'), 'ok');
});

test('accentMarks показывает буквы, где разошлась диакритика', () => {
  // Индексы — в строке ответа как есть, с артиклем и знаками.
  assert.deepEqual([...srs.accentMarks('telefono', 'el teléfono')], [6]);
  assert.deepEqual([...srs.accentMarks('el telefono', 'el teléfono')], [6]);
  assert.deepEqual([...srs.accentMarks('manana', 'mañana')], [2]);
  assert.deepEqual([...srs.accentMarks('que', '¿qué?')], [3]);
  assert.deepEqual([...srs.accentMarks('hablais', 'habláis')], [4]);
  // Одно ударение из двух поставлено — подсвечивается только пропущенное.
  assert.deepEqual([...srs.accentMarks('cuantos años', '¿Cuántos años?')], [3]);
  assert.deepEqual([...srs.accentMarks('teléfono', 'el teléfono')], []);
});

test('diffMarks: лишние буквы в ответе и пропущенные в правильном', () => {
  // «casa» → «cassa»: лишняя s, остальное совпало, хвост не окрашен.
  const extra = srs.diffMarks('cassa', 'la casa');
  assert.equal(extra.typed.size, 1);
  assert.deepEqual([...extra.missing], []);
  // «ventna» → «la ventana»: пропущена a, индекс в правильном ответе с артиклем.
  const miss = srs.diffMarks('ventna', 'la ventana');
  assert.deepEqual([...miss.typed], []);
  assert.deepEqual([...miss.missing], [7]);
  // Артикль, который пользователь дописал или опустил, ошибкой не считается.
  assert.deepEqual([...srs.diffMarks('el perro', 'perro').typed], []);
  // Совсем другое слово — подсвечивать нечего.
  assert.equal(srs.diffMarks('gato', 'perro'), null);
  assert.equal(srs.diffMarks('', 'perro'), null);
});

test('опечатка засчитывается, но «помню» не проходит', () => {
  resetDeck();
  const w = makeWord();
  const key = w.id + '|ru';
  for (const expected of [2, 3, 3]) {
    assert.equal(srs.grade(key, 'type', true, { cap: srs.ALMOST_CAP }).box, expected);
  }
  // Пройденную сторону опечатка не роняет: за верный ответ наказывать не за что.
  assert.equal(srs.grade(key, 'type', true).box, srs.DONE_BOX);
  assert.equal(srs.grade(key, 'type', true, { cap: srs.ALMOST_CAP }).box, srs.DONE_BOX);
});

test('стадий три, «помню» — последняя', () => {
  assert.deepEqual(srs.STAGES, ['учу', 'знакомо', 'помню']);
  assert.equal(srs.DONE_BOX, 4);
  assert.equal(srs.INTERVALS.length, srs.DONE_BOX);
  assert.equal(srs.BOX_LABEL.length, srs.DONE_BOX);
});

test('type проводит карточку через «помню» и там останавливается', () => {
  resetDeck();
  const w = makeWord();
  const key = w.id + '|ru';

  for (const expected of [2, 3, 4, 4]) {
    const res = srs.grade(key, 'type', true);
    assert.equal(res.box, expected);
  }
  // Срок следующего повтора считается по интервалу коробки, а не по календарю сессии.
  assert.equal(state.cards[key].due, addDays(8));
});

test('flip проводит es-карточку через «помню» и там останавливается', () => {
  resetDeck();
  const w = makeWord();
  const key = w.id + '|es';

  for (const expected of [2, 3, 4, 4]) {
    assert.equal(srs.grade(key, 'flip', true).box, expected);
  }
});

test('коробка 5 из старой версии прижимается к пройденной', () => {
  resetDeck();
  const w = makeWord();
  state.cards[w.id + '|es'].box = 5;
  state.cards[w.id + '|ru'].box = 2;
  assert.equal(srs.wordBox(w.id), 2);
  state.cards[w.id + '|ru'].box = 5;
  assert.equal(srs.wordBox(w.id), srs.DONE_BOX);
  assert.equal(srs.wordStage(w.id), 'помню', 'до архива слово показывается последней стадией');
});

// Это была дыра в конструкции, а не настройка: у flip потолок стоял на 3, а type
// и letters привязаны к RU→ES (MODE_DIR), поэтому es-карточку не мог поднять выше
// третьей коробки вообще ни один режим. Половина колоды возвращалась каждые четыре дня
// вечно, а wordBox (минимум двух направлений) никогда не показывал больше тройки.
test('обе стороны можно пройти до архива хоть каким-то режимом', () => {
  const reachable = (dir) => {
    const modes = Object.keys(srs.MODE_DIR).filter(
      (m) => m !== 'match' && (!srs.MODE_DIR[m] || srs.MODE_DIR[m] === dir),
    );
    return Math.max(...modes.map((m) => srs.MAX_BOX[m]));
  };
  assert.equal(reachable('ru'), srs.DONE_BOX);
  assert.equal(reachable('es'), srs.DONE_BOX, 'иначе es-карточка упирается в потолок навсегда');
});

test('три верных ответа в каждую сторону — и слово в архиве', () => {
  resetDeck();
  const w = makeWord();
  for (let i = 0; i < 3; i++) {
    srs.grade(w.id + '|ru', 'type', true);
    srs.grade(w.id + '|es', 'flip', true);
  }
  assert.equal(srs.isArchived(w.id), true);
});

test('ошибка сбрасывает в коробку 1 и возвращает карточку в сессию', () => {
  resetDeck();
  const w = makeWord();
  const key = w.id + '|ru';
  srs.grade(key, 'type', true);
  srs.grade(key, 'type', true);
  assert.equal(state.cards[key].box, 3);

  const before = srs.queueLength();
  const res = srs.grade(key, 'type', false);
  assert.equal(res.box, 1);
  assert.equal(state.cards[key].due, today());
  assert.equal(srs.queueLength(), before + 1);
});

test('match не двигает вверх и штрафует мягко', () => {
  resetDeck();
  const w = makeWord();
  const key = w.id + '|ru';
  state.cards[key].box = 3;

  assert.equal(srs.grade(key, 'match', true).box, 3); // вверх не двигает
  assert.equal(srs.grade(key, 'match', false).box, 2); // минус одна, а не в единицу
  srs.grade(key, 'match', false);
  assert.equal(srs.grade(key, 'match', false).box, 1); // ниже первой не падает
});

test('архив: угадал — остался, забыл — вернулся во вторую коробку', () => {
  resetDeck();
  const w = makeWord();
  srs.archiveWord(w.id, true);
  const key = w.id + '|es';
  assert.equal(state.cards[key].arch, true);

  let res = srs.grade(key, 'flip', true);
  assert.equal(res.arch, true);
  assert.equal(res.counted, false, 'архивные не идут в дневную цель');

  res = srs.grade(key, 'flip', false);
  assert.equal(res.arch, false);
  assert.equal(res.box, 2);
  assert.equal(state.cards[key].due, today());
});

test('в дневную цель идут только верные ответы', () => {
  resetDeck();
  const w = makeWord();
  const key = w.id + '|ru';

  const before = state.stats.done;
  assert.equal(srs.grade(key, 'type', false).counted, false, 'промах цель не двигает');
  assert.equal(state.stats.done, before);

  assert.equal(srs.grade(key, 'type', true).counted, true);
  assert.equal(state.stats.done, before + 1);

  // Разминка не идёт в цель даже когда пара соединена верно.
  assert.equal(srs.grade(key, 'match', true).counted, false);
  assert.equal(state.stats.done, before + 1);
});

test('archiveWords убирает пачку и возвращает пачку', () => {
  resetDeck();
  const a = makeWord('uno', 'один');
  const b = makeWord('dos', 'два');
  const c = makeWord('tres', 'три');

  srs.archiveWords([a.id, b.id], true);
  assert.equal(srs.isArchived(a.id), true);
  assert.equal(srs.isArchived(b.id), true);
  assert.equal(srs.isArchived(c.id), false, 'неотмеченное слово не трогаем');
  // Оба направления слова уходят вместе: архив — состояние слова, не одной карточки.
  for (const key of [a.id + '|es', a.id + '|ru']) {
    assert.equal(state.cards[key].box, srs.DONE_BOX);
    assert.equal(state.cards[key].due, addDays(srs.ARCHIVE_DAYS));
  }

  srs.archiveWords([a.id, b.id], false);
  assert.equal(srs.isArchived(a.id), false);
  assert.equal(state.cards[b.id + '|ru'].box, 2, 'из архива возвращаемся во вторую коробку');
  assert.equal(state.cards[b.id + '|ru'].due, today());
});

test('дневная цель считает только неархивные ответы', () => {
  resetDeck();
  const a = makeWord('uno', 'один');
  const b = makeWord('dos', 'два');
  srs.archiveWord(b.id, true);

  const before = state.stats.done;
  srs.grade(a.id + '|ru', 'type', true);
  srs.grade(b.id + '|es', 'flip', true);
  assert.equal(state.stats.done, before + 1);
});

test('очередь берёт только созревшие карточки и подмешивает архив', () => {
  resetDeck();
  const due = makeWord('hoy', 'сегодня');
  const later = makeWord('mañana', 'завтра');
  const archived = makeWord('viejo', 'старый');

  state.cards[later.id + '|es'].due = addDays(5);
  state.cards[later.id + '|ru'].due = addDays(5);
  srs.archiveWord(archived.id, true);

  srs.buildQueue();
  const keys = [];
  for (let key = srs.nextKey(); key; key = srs.nextKey()) {
    keys.push(key);
    if (keys.length > 20) break;
  }

  assert.ok(keys.includes(due.id + '|es'));
  assert.ok(keys.includes(due.id + '|ru'));
  assert.ok(!keys.includes(later.id + '|es'), 'несозревшая карточка не должна попасть в очередь');
  assert.ok(
    keys.some((k) => k.startsWith(archived.id)),
    'хотя бы одна архивная подмешивается',
  );
});

// --- автоархив ---------------------------------------------------------------

test('слово уходит в архив само, когда обе стороны прошли «помню»', () => {
  resetDeck();
  const w = makeWord();
  for (let i = 0; i < 4; i++) srs.grade(w.id + '|ru', 'type', true);
  // Пройдено только одно направление — рано.
  assert.equal(srs.isArchived(w.id), false);
  assert.equal(srs.wordStage(w.id), 'учу', 'стадия слова — по слабой стороне');

  // Ловим именно тот ответ, который довёл слово до архива: следующие уже идут
  // по архивной ветке и в цель не считаются.
  let res = null;
  while (!srs.isArchived(w.id)) res = srs.grade(w.id + '|es', 'flip', true);

  assert.equal(srs.isArchived(w.id), true, 'обе стороны пройдены — слово выучено');
  assert.equal(res.arch, true);
  assert.equal(res.box, srs.DONE_BOX);
  assert.equal(res.counted, true, 'ответ, который довёл до архива, всё равно идёт в цель');
  assert.equal(state.cards[w.id + '|ru'].arch, true, 'архив накрывает оба направления');
});

test('разминка не отправляет слово в архив', () => {
  resetDeck();
  const w = makeWord();
  for (const key of [w.id + '|ru', w.id + '|es']) state.cards[key].box = 5;
  srs.grade(w.id + '|es', 'match', true);
  assert.equal(srs.isArchived(w.id), false, 'match коробки не двигает и судьбу слова не решает');
});

// --- источники очереди ---------------------------------------------------------

test('случайное занятие не тащит архивные карточки', () => {
  resetDeck();
  const a = makeWord('uno', 'один');
  const b = makeWord('dos', 'два');
  srs.archiveWord(b.id, true);

  srs.buildQueue({ source: 'random', size: 0, modes: new Set(), picked: null });
  const keys = drain();
  assert.ok(keys.some((k) => k.startsWith(a.id)));
  assert.ok(
    !keys.some((k) => k.startsWith(b.id)),
    'архивные дают counted:false — цель на таком занятии не набралась бы',
  );
  srs.setSession({});
});

test('занятие из выбранных слов берёт и архивное, если его отметили', () => {
  resetDeck();
  const w = makeWord('archivado', 'в архиве');
  srs.archiveWord(w.id, true);
  srs.buildQueue({ source: 'picked', size: 0, modes: new Set(), picked: new Set([w.id]) });
  assert.ok(drain().length > 0, 'просил именно его — прятать нечего');
  srs.setSession({});
});

test('«повторить ещё раз» берёт только слова занятия, а не всю колоду', () => {
  resetDeck();
  const a = makeWord('uno', 'один');
  const b = makeWord('dos', 'два');
  const c = makeWord('tres', 'три');
  state.cards[c.id + '|es'].due = addDays(9); // несозревшее — но повторить его всё равно можно

  const n = srs.buildExtraQueue([a.id, c.id]);
  assert.equal(n, 4, 'два слова по два направления');
  // Читаем ровно столько, сколько собралось: на пустой очереди source:'due'
  // пересобирается сам и дотянул бы сюда обычное занятие.
  const ids = new Set(drain(n).map((k) => k.slice(0, k.lastIndexOf('|'))));
  assert.deepEqual([...ids].sort(), [a.id, c.id].sort());
  assert.equal(ids.has(b.id), false);

  assert.equal(srs.buildExtraQueue([]), 0, 'повторять нечего — очередь пустая');
});

// --- кэш проверки ответа ---------------------------------------------------------

test('кэш ответов замечает правку колоды', () => {
  resetDeck();
  makeWord('la llave', 'ключ');
  // Опечатка в одну букву прощается...
  assert.equal(srs.judge('llavve', 'la llave'), 'almost');

  // ...но не тогда, когда получившееся — другое слово колоды.
  const other = makeWord('llaves', 'ключи');
  assert.equal(srs.judge('llaves', 'la llave'), 'no', 'кэш обязан увидеть новое слово');

  updateWord(other.id, { es: 'cerradura' });
  assert.equal(srs.judge('llaves', 'la llave'), 'almost', 'и правку тоже');

  deleteWord(other.id);
  assert.equal(srs.judge('llavve', 'la llave'), 'almost');
});

test('занятие с лимитом заканчивается, а без лимита продолжается', () => {
  resetDeck();
  for (let i = 0; i < 8; i++) makeWord('palabra' + i, 'слово' + i);

  // С лимитом: очередь кончилась — занятие кончилось. Без этого nextKey собирал её
  // заново на следующие N слов, и лимит не значил ничего: на свежей колоде занятие
  // продолжалось, пока не кончатся все созревшие карточки.
  srs.buildQueue({ source: 'due', size: 3, modes: new Set(), cats: new Set() });
  const limited = drain(40);
  assert.equal(limited.length, 6, 'три слова по два направления — и всё');
  assert.equal(srs.nextKey(), null, 'очередь не должна пересобираться сама');

  // Без лимита — наоборот: пересобирается, пока есть что повторять.
  srs.buildQueue({ source: 'due', size: 0, modes: new Set(), cats: new Set() });
  drain(16);
  assert.ok(srs.nextKey() !== null, 'безлимитное занятие идёт, пока карточки созревшие');
  srs.setSession({});
});

test('dueWordCount считает слова, а не карточки, и не берёт архив', () => {
  resetDeck();
  const a = makeWord('uno', 'один');
  const b = makeWord('dos', 'два');
  const c = makeWord('tres', 'три');
  assert.equal(srs.dueWordCount(), 3, 'у каждого слова две карточки, но слово одно');

  srs.archiveWord(c.id, true);
  assert.equal(srs.dueWordCount(), 2, 'архив ждать повторения не считается');

  state.cards[b.id + '|es'].due = addDays(5);
  state.cards[b.id + '|ru'].due = addDays(5);
  assert.equal(srs.dueWordCount(), 1, 'несозревшее не считается');
  assert.ok(a);
});

test('удалённое слово исчезает из очереди и не воскресает из колоды', async () => {
  resetDeck();
  const seed = {
    version: 42,
    words: [{ id: 'seed-test-1', es: 'la prueba', ru: 'проверка', pos: 'n', ex: 'Una prueba.' }],
  };
  globalThis.fetch = async () => ({ ok: true, json: async () => seed });

  assert.equal(await mergeSeed(), 1, 'новое слово из колоды добавляется');
  assert.equal(await mergeSeed(), 0, 'повторный запуск ничего не дублирует');

  // Нетронутое слово обновляется из репозитория: опечатка в переводе чинится пушем.
  seed.words[0].ru = 'испытание';
  await mergeSeed();
  assert.equal(state.words.find((x) => x.id === 'seed-test-1').ru, 'испытание');

  // Как только пользователь правит слово сам, оно замерзает и пополнение его не трогает.
  updateWord('seed-test-1', { ru: 'мой перевод' });
  seed.words[0].ru = 'другое из репозитория';
  assert.equal(await mergeSeed(), 0);
  assert.equal(state.words.find((x) => x.id === 'seed-test-1').ru, 'мой перевод');

  // Удаление — tombstone, а не вычёркивание: иначе слово вернётся при следующем старте.
  deleteWord('seed-test-1');
  assert.equal(await mergeSeed(), 0, 'удалённое слово не воскресает');
  assert.equal(state.words.find((x) => x.id === 'seed-test-1').deleted, true);

  srs.buildQueue();
  const keys = [];
  for (let key = srs.nextKey(); key; key = srs.nextKey()) {
    keys.push(key);
    if (keys.length > 20) break;
  }
  assert.ok(!keys.some((k) => k.startsWith('seed-test-1')), 'удалённое не попадает в очередь');
});

test('диктант: только с голосом, только es-карточки и не выше третьей коробки', () => {
  resetDeck();
  const w = makeWord('la playa', 'пляж');
  const es = w.id + '|es';
  const ru = w.id + '|ru';
  const listen = new Set(['listen']);

  // Выбран руками, голос есть — es-карточка идёт диктантом, ru-карточку он не обслуживает.
  assert.equal(srs.pickMode(es, listen, { listen: true }), 'listen');
  assert.notEqual(srs.pickMode(ru, listen, { listen: true }), 'listen');
  assert.deepEqual([...srs.allowedDirs(listen)], ['es']);

  // Без голоса диктанта нет нигде: ни выбранного руками, ни в лестнице.
  for (let i = 0; i < 30; i++) {
    assert.notEqual(srs.pickMode(es, listen, { listen: false }), 'listen');
    assert.notEqual(srs.pickMode(es), 'listen');
  }

  // С голосом он появляется в лестнице es-карточки, пока ей подсказывают (коробки 1–3).
  const seen = new Set();
  for (let i = 0; i < 200; i++) seen.add(srs.pickMode(es, null, { listen: true }));
  assert.ok(seen.has('listen'));
  state.cards[es].box = 4;
  assert.equal(srs.pickMode(es, null, { listen: true }), 'flip');

  // Потолок 3: верный диктант в третьей коробке не поднимает дальше.
  state.cards[es].box = 3;
  srs.grade(es, 'listen', true);
  assert.equal(state.cards[es].box, 3);
});

test('pickMode: чем выше коробка, тем меньше подсказок', () => {
  resetDeck();
  const w = makeWord('la casa', 'дім');
  const es = w.id + '|es';
  const ua = w.id + '|ru';

  // Узнавание — всегда переворот или выбор из вариантов, а на «помню» — только переворот:
  // у выбора потолок 3, и пройти её он не может.
  for (let i = 0; i < 30; i++) {
    assert.ok(['flip', 'choice'].includes(srs.pickMode(es)));
  }
  state.cards[es].box = 3;
  for (let i = 0; i < 30; i++) assert.equal(srs.pickMode(es), 'flip');
  state.cards[es].box = 1;

  const seen = new Set();
  for (const [box, allowed] of [
    [1, ['choice', 'letters']],
    [2, ['letters', 'type']],
    [3, ['type']],
    [4, ['type']],
  ]) {
    state.cards[ua].box = box;
    for (let i = 0; i < 30; i++) {
      const mode = srs.pickMode(ua);
      assert.ok(allowed.includes(mode), 'коробка ' + box + ' не должна давать ' + mode);
      seen.add(mode);
    }
  }
  assert.ok(seen.has('letters') && seen.has('type') && seen.has('choice'), 'все режимы встречаются');

  // Главное следствие весов: пройти «помню» нельзя ничем, кроме чистого ввода.
  assert.equal(srs.MAX_BOX.type, srs.DONE_BOX);
  assert.equal(srs.MAX_BOX.letters, 3);
  assert.equal(srs.MAX_BOX.choice, 3);
});

test('дистракторы не повторяют правильный ответ', () => {
  resetDeck();
  const target = makeWord('la casa', 'дім');
  makeWord('el piso', 'квартира');
  makeWord('la mesa', 'стіл');
  makeWord('la silla', 'стілець');

  const d = srs.pickDistractors(target, 'ru', 2);
  assert.equal(d.length, 2);
  assert.ok(!d.some((w) => w.id === target.id));
  assert.equal(new Set(d.map((w) => w.es)).size, 2, 'варианты не дублируются');
});

test('соседняя форма глагола не проходит как опечатка', () => {
  resetDeck();
  makeWord('estás', 'ти є — estar');
  makeWord('está', 'він/вона є — estar');
  makeWord('estoy', 'я є — estar');

  // «esta» — это отдельное слово колоды, а не промах пальцем по «estás».
  assert.equal(srs.judge('esta', 'estás'), 'no');
  assert.equal(srs.judge('estás', 'estás'), 'ok');
  assert.equal(srs.judge('estas', 'estás'), 'accent', 'ударение засчитывается, но с пометкой');

  // Короткие формы требуют точности: soy/son/es различаются одной буквой.
  resetDeck();
  makeWord('soy', 'я є — ser');
  assert.equal(srs.judge('son', 'soy'), 'no');
  assert.equal(srs.judge('so', 'soy'), 'no');
  assert.equal(srs.judge('soy', 'soy'), 'ok');
});


// Очередь source:'due' пересобирается сама, поэтому в тестах её всегда читаем с потолком.
function drain(limit = 60) {
  const out = [];
  for (let k = srs.nextKey(); k && out.length < limit; k = srs.nextKey()) out.push(k);
  return out;
}

test('занятие: лимит считается в словах, а не в карточках', () => {
  resetDeck();
  const words = [];
  for (let i = 0; i < 8; i++) words.push(makeWord('palabra' + i, 'слово' + i));

  srs.setSession({});
  assert.equal(srs.buildQueue(), 16, 'восемь слов — это шестнадцать карточек');

  assert.equal(srs.buildQueue({ source: 'due', size: 3, modes: new Set() }), 6);
  const limited = drain(6);
  assert.equal(new Set(limited.map((k) => k.split('|')[0])).size, 3);
  srs.setSession({});
});

test('занятие из выбранных слов берёт только их и заканчивается', () => {
  resetDeck();
  const a = makeWord('uno', 'один');
  const b = makeWord('dos', 'два');
  makeWord('tres', 'три');

  const picked = new Set([a.id, b.id]);
  srs.buildQueue({ source: 'picked', size: 0, modes: new Set(), picked });
  const got = drain();
  assert.equal(got.length, 4);
  assert.ok(got.every((k) => picked.has(k.split('|')[0])));
  // Очередь не пересобирается сама: занятие конечно по замыслу.
  assert.equal(srs.nextKey(), null);
  srs.setSession({});
});

test('занятие по списку к уроку: без выученных, сначала давно не спрошенные', () => {
  resetDeck();
  const ws = ['uno', 'dos', 'tres', 'cuatro'].map((es, i) => makeWord(es, 'число' + i));
  makeWord('fuera', 'вне списка');
  const list = ws.map((w) => w.id);

  // tres выучено — в занятие по списку не идёт; uno отвечено сегодня и уехало на неделю.
  for (const d of ['es', 'ru']) {
    state.cards[ws[2].id + '|' + d].arch = true;
    state.cards[ws[0].id + '|' + d].due = addDays(7);
  }

  srs.buildQueue({ source: 'list', size: 2, modes: new Set(), list });
  const got = new Set(drain().map((k) => k.split('|')[0]));
  assert.deepEqual([...got].sort(), [ws[1].id, ws[3].id].sort(), 'два давно не спрошенных, без выученного и без чужих');
  assert.equal(srs.nextKey(), null, 'занятие по списку конечно');
  srs.setSession({});
});

test('списки к уроку приезжают из колоды и теряют удалённые слова', async () => {
  resetDeck();
  const a = makeWord('uno', 'один');
  const b = makeWord('dos', 'два');
  const seed = { version: 99, words: [], lists: [
    { id: 'old', title: 'Старый', date: '2026-01-01', words: [a.id] },
    { id: 'new', title: 'Новый', date: '2026-02-01', words: [a.id, b.id] },
  ] };
  globalThis.fetch = async () => ({ ok: true, json: async () => seed });
  await mergeSeed();
  const { wordLists } = await import('../src/state.js');
  assert.deepEqual(wordLists().map((l) => l.id), ['new', 'old'], 'свежий список сверху');
  deleteWord(a.id);
  assert.deepEqual(wordLists().map((l) => [l.id, l.words]), [['new', [b.id]]], 'пустой список не показывается');
});

test('пары приезжают из колоды, видны с обеих сторон и теряют удалённые слова', async () => {
  resetDeck();
  const a = makeWord('abrir', 'открывать');
  const b = makeWord('cerrar', 'закрывать');
  const c = makeWord('la puerta', 'дверь');
  const seed = { version: 100, words: [], pairs: [
    { id: 'opp', kind: 'opposite', words: [a.id, b.id] },
    { id: 'sim', kind: 'similar', words: [c.id, a.id] },
  ] };
  globalThis.fetch = async () => ({ ok: true, json: async () => seed });
  await mergeSeed();
  const { pairsOf } = await import('../src/state.js');
  assert.deepEqual(pairsOf(b.id).map((p) => [p.kind, p.word.id]), [['opposite', a.id]], 'пара видна со второй стороны');
  assert.deepEqual(pairsOf(a.id).map((p) => p.kind), ['opposite', 'similar'], 'у слова может быть несколько пар');
  deleteWord(c.id);
  assert.deepEqual(pairsOf(a.id).map((p) => p.word.id), [b.id], 'удалённое слово из пар выпадает');
});

test('похожее слово из пары — первый вариант в Квизе', async () => {
  resetDeck();
  const door = makeWord('la puerta', 'дверь');
  const port = makeWord('el puerto', 'порт');
  for (let i = 0; i < 8; i++) makeWord('la cosa' + i, 'вещь' + i);
  const seed = { version: 101, words: [], pairs: [{ id: 'sim', kind: 'similar', words: [door.id, port.id] }] };
  globalThis.fetch = async () => ({ ok: true, json: async () => seed });
  await mergeSeed();
  for (let i = 0; i < 20; i++) {
    assert.ok(srs.pickDistractors(door, 'es').some((w) => w.id === port.id), 'порт среди вариантов к «двери»');
    assert.ok(srs.pickDistractors(port, 'ru').some((w) => w.id === door.id), 'и в обратную сторону');
  }
});

test('pairMixup узнаёт вторую половину пары в ответе', async () => {
  resetDeck();
  const door = makeWord('la puerta', 'дверь');
  const port = makeWord('el puerto', 'порт');
  const open = makeWord('abrir', 'открывать');
  const shut = makeWord('cerrar', 'закрывать');
  const seed = { version: 102, words: [], pairs: [
    { id: 'sim', kind: 'similar', words: [door.id, port.id] },
    { id: 'opp', kind: 'opposite', words: [open.id, shut.id] },
  ] };
  globalThis.fetch = async () => ({ ok: true, json: async () => seed });
  await mergeSeed();
  assert.equal(srs.pairMixup(door, 'puerto', 'es').word.id, port.id, 'набрано без артикля');
  assert.equal(srs.pairMixup(open, 'закрывать', 'ru').kind, 'opposite', 'выбран перевод антонима');
  assert.equal(srs.pairMixup(door, 'ventana', 'es'), null, 'посторонний промах — не путаница');
  assert.equal(srs.pairMixup(door, '', 'es'), null);
});

async function oppositeDeck(n, version) {
  resetDeck();
  const pairs = [];
  const words = [];
  for (let i = 0; i < n; i++) {
    const a = makeWord('sí' + i, 'да' + i);
    const b = makeWord('no' + i, 'нет' + i);
    words.push(a, b);
    pairs.push({ id: 'opp' + i, kind: 'opposite', words: [a.id, b.id] });
  }
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ version, words: [], pairs }) });
  await mergeSeed();
  return { words, pairs };
}

test('противоположности: только знакомые слова, каждое слово в пачке один раз', async () => {
  const { words, pairs } = await oppositeDeck(4, 103);
  srs.buildQueue({ source: 'random', size: 0, modes: new Set() });
  assert.equal(srs.pickOpposites(), null, 'из новых слов разминки нет');

  for (const w of words) srs.grade(w.id + '|es', 'flip', true);
  // levantarse-случай: первое слово стоит ещё и в паре со вторым словом третьей пары
  state.pairs.push({ id: 'extra', kind: 'opposite', words: [words[0].id, words[5].id] });
  for (let i = 0; i < 20; i++) {
    const pack = srs.pickOpposites();
    assert.ok(pack && pack.length >= 3 && pack.length <= srs.OPPOSITE_PAIRS);
    const shown = pack.flatMap((p) => [p.es, p.ru]);
    assert.equal(new Set(shown).size, shown.length, 'слово не повторяется в пачке');
  }
  state.pairs = pairs;
  srs.setSession({});
});

test('занятие «Пары слов»: только слова из пар, вторая половина идёт следом', async () => {
  const { words } = await oppositeDeck(3, 104);
  makeWord('la mesa', 'стол'); // не в паре — в занятие не попадёт
  srs.buildQueue({ source: 'pairs', size: 0, modes: new Set(['type']) });
  const ids = [];
  let key;
  while ((key = srs.nextKey())) ids.push(key.split('|')[0]);
  assert.equal(ids.length, words.length, 'по карточке на слово пары, чужих нет');
  for (let i = 0; i < ids.length; i += 2) {
    const pair = state.pairs.find((p) => p.words.includes(ids[i]));
    assert.ok(pair.words.includes(ids[i + 1]), 'вторая половина пары — сразу следом');
  }
  srs.setSession({});
});

test('pullForward поднимает карточку из очереди, но не добавляет чужую', () => {
  resetDeck();
  for (let i = 0; i < 5; i++) makeWord('palabra' + i, 'слово' + i);
  srs.buildQueue({ source: 'due', size: 0, modes: new Set() });
  const first = srs.nextKey();
  const keys = [];
  while (srs.queueLength()) keys.push(srs.nextKey());
  for (const k of keys) srs.requeue(k);
  const last = keys[keys.length - 1];
  assert.equal(srs.pullForward(last), true);
  assert.equal(srs.nextKey(), last, 'поднятая карточка идёт следующей');
  assert.equal(srs.pullForward(first), false, 'карточки вне очереди не добавляются');
  assert.equal(srs.queueLength(), keys.length - 1);
  srs.setSession({});
});

test('выбранный руками режим задаёт направление карточек', () => {
  resetDeck();
  for (let i = 0; i < 4; i++) makeWord('palabra' + i, 'слово' + i);

  srs.buildQueue({ source: 'random', size: 0, modes: new Set(['type']), picked: null });
  const typed = drain();
  assert.ok(typed.length > 0);
  assert.ok(typed.every((k) => k.endsWith('|ru')), 'ввод — это всегда RU→ES');
  assert.equal(srs.pickMode(typed[0], new Set(['type'])), 'type');

  srs.buildQueue({ source: 'random', size: 0, modes: new Set(['flip']), picked: null });
  const flipped = drain();
  assert.ok(flipped.length > 0);
  assert.ok(flipped.every((k) => k.endsWith('|es')), 'карточки — это всегда ES→RU');
  assert.equal(srs.pickMode(flipped[0], new Set(['flip'])), 'flip');

  // Веса режимов принудительный выбор не отменяет: choice остаётся узнаванием
  // из трёх вариантов и выше третьей коробки не поднимает никого.
  assert.equal(srs.MAX_BOX.choice, 3);
  srs.setSession({});
});

test('случайное занятие берёт слова независимо от срока повтора', () => {
  resetDeck();
  const w = makeWord('mañana', 'завтра');
  state.cards[w.id + '|es'].due = addDays(30);
  state.cards[w.id + '|ru'].due = addDays(30);

  srs.setSession({});
  assert.equal(srs.buildQueue(), 0, 'к повторению ничего нет');
  assert.equal(srs.buildQueue({ source: 'random', size: 0, modes: new Set() }), 2);
  srs.setSession({});
});

test('занятие по теме берёт только слова этой темы', () => {
  resetDeck();
  const a = addWord({ es: 'la madre', ru: 'мать' });
  const b = addWord({ es: 'el padre', ru: 'отец' });
  const c = addWord({ es: 'la cabeza', ru: 'голова' });
  a.cat = 'familia';
  b.cat = 'familia';
  c.cat = 'cuerpo';

  srs.buildQueue({ source: 'random', cats: new Set(['familia']), size: 0, modes: new Set() });
  const got = drain();
  assert.equal(got.length, 4, 'два слова темы — четыре карточки');
  const ids = new Set(got.map((k) => k.split('|')[0]));
  assert.ok(ids.has(a.id) && ids.has(b.id));
  assert.ok(!ids.has(c.id), 'чужая тема в занятие не попадает');

  // Тема и лимит работают вместе.
  srs.buildQueue({ source: 'random', cats: new Set(['familia']), size: 1, modes: new Set() });
  assert.equal(new Set(drain().map((k) => k.split('|')[0])).size, 1);
  srs.setSession({});
});

test('несколько форматов сразу дают оба направления карточек', () => {
  resetDeck();
  for (let i = 0; i < 4; i++) makeWord('palabra' + i, 'слово' + i);

  // Ввод (RU→ES) и карточки (ES→RU) вместе — в занятие идут оба направления.
  const modes = new Set(['type', 'flip']);
  srs.buildQueue({ source: 'random', size: 0, modes });
  const keys = drain();
  assert.equal(keys.length, 8);
  assert.ok(keys.some((k) => k.endsWith('|ru')) && keys.some((k) => k.endsWith('|es')));

  // Каждой карточке достаётся только тот режим, который подходит её направлению.
  for (const key of keys) {
    const mode = srs.pickMode(key, modes);
    assert.equal(mode, key.endsWith('|ru') ? 'type' : 'flip');
  }

  // Квиз работает в обе стороны, поэтому ничего не ограничивает.
  assert.equal(srs.allowedDirs(new Set(['choice'])), null);
  assert.equal(srs.allowedDirs(new Set(['type', 'choice'])), null);
  assert.deepEqual(srs.allowedDirs(new Set(['letters'])), new Set(['ru']));
  assert.equal(srs.allowedDirs(new Set()), null, 'пустой набор — это авто');
  srs.setSession({});
});

test('несколько тем сразу берутся вместе', () => {
  resetDeck();
  const a = addWord({ es: 'la madre', ru: 'мать' });
  const b = addWord({ es: 'la cabeza', ru: 'голова' });
  const c = addWord({ es: 'la casa', ru: 'дом' });
  a.cat = 'familia';
  b.cat = 'cuerpo';
  c.cat = 'casa';

  srs.buildQueue({ source: 'random', cats: new Set(['familia', 'casa']), size: 0, modes: new Set() });
  const ids = new Set(drain().map((k) => k.split('|')[0]));
  assert.ok(ids.has(a.id) && ids.has(c.id));
  assert.ok(!ids.has(b.id), 'невыбранная тема не попадает');
  srs.setSession({});
});

test('выученные слова подмешиваются в занятие, но не заливают его', () => {
  resetDeck();
  // Пятьсот карточек к повторению и большой архив — проверяем потолок подмешивания.
  const learned = [];
  for (let i = 0; i < 40; i++) learned.push(makeWord('viejo' + i, 'старое' + i));
  for (const w of learned) srs.archiveWord(w.id, true);
  for (let i = 0; i < 60; i++) makeWord('nuevo' + i, 'новое' + i);

  srs.setSession({});
  // Читаем ровно одну сборку очереди: nextKey пересобирает её сам, когда она кончилась,
  // и накопленное за несколько заходов о доле в одном занятии ничего не говорит.
  const size = srs.buildQueue();
  const keys = [];
  for (let i = 0; i < size; i++) keys.push(srs.nextKey());
  const archived = keys.filter((k) => learned.some((w) => k.startsWith(w.id + '|')));

  assert.ok(archived.length >= 1, 'хотя бы одно выученное слово должно попасться');
  assert.ok(
    archived.length <= srs.MAX_ARCHIVE_MIX,
    'выученных не больше потолка, иначе занятие превратится в повторение: ' + archived.length,
  );

  // Маленькая колода: одно выученное слово всё равно приходит.
  resetDeck();
  const old = makeWord('solo', 'единственное');
  srs.archiveWord(old.id, true);
  makeWord('otro', 'другое');
  const small = srs.buildQueue();
  const smallKeys = [];
  for (let i = 0; i < small; i++) smallKeys.push(srs.nextKey());
  assert.ok(
    smallKeys.some((k) => k.startsWith(old.id + '|')),
    'при живом архиве всегда подмешивается хотя бы одно слово',
  );
  srs.setSession({});
});

test('выученное слово, забытое при повторении, возвращается в оборот', () => {
  resetDeck();
  const w = makeWord('olvidado', 'забытое');
  srs.archiveWord(w.id, true);
  const key = w.id + '|es';

  // Вспомнил — остаётся в архиве и не занимает место в дневной цели.
  let res = srs.grade(key, 'flip', true);
  assert.equal(res.arch, true);
  assert.equal(res.counted, false);

  // Не вспомнил — выходит из архива во вторую коробку и приходит снова сегодня же.
  res = srs.grade(key, 'flip', false);
  assert.equal(res.arch, false);
  assert.equal(res.box, 2);
  assert.equal(state.cards[key].due, today());
  assert.equal(srs.isArchived(w.id), false, 'слово больше не считается выученным');
});

test('лимит занятия не съедает подмешанные выученные слова', () => {
  resetDeck();
  const learned = [];
  for (let i = 0; i < 5; i++) learned.push(makeWord('viejo' + i, 'старое' + i));
  for (const w of learned) srs.archiveWord(w.id, true);
  for (let i = 0; i < 40; i++) makeWord('nuevo' + i, 'новое' + i);

  // «10 слов» — это десять активных плюс повторение сверху, а не десять на всех.
  const size = srs.buildQueue({ source: 'due', size: 10, modes: new Set() });
  const keys = [];
  for (let i = 0; i < size; i++) keys.push(srs.nextKey());

  const isLearned = (k) => learned.some((w) => k.startsWith(w.id + '|'));
  const fresh = keys.filter((k) => !isLearned(k));
  const archived = keys.filter(isLearned);

  assert.equal(new Set(fresh.map((k) => k.split('|')[0])).size, 10, 'ровно десять активных слов');
  assert.ok(archived.length >= 1, 'выученное должно попасть и в короткое занятие');
  assert.ok(archived.length <= srs.MAX_ARCHIVE_MIX);
  srs.setSession({});
});

// ---------------------------------------------------------------------------
// трудные слова, лимит новых, отмена
// ---------------------------------------------------------------------------

test('трудное слово: четыре промаха в разные дни, не больше одного в день', () => {
  resetDeck();
  const w = makeWord('la trampa', 'ловушка');
  const key = w.id + '|ru';
  srs.grade(key, 'type', false);
  srs.grade(key, 'type', false);
  srs.grade(key, 'type', false);
  assert.equal(state.cards[key].lapses, 1, 'три промаха за день — один промах');
  assert.equal(srs.isHard(w.id), false);

  // Промахи в другие дни подделываем сдвигом даты последнего промаха.
  for (let i = 0; i < 3; i++) {
    state.cards[key].lapseDay = '2000-01-0' + (i + 1);
    srs.grade(key, 'type', false);
  }
  assert.equal(state.cards[key].lapses, 4);
  assert.equal(srs.isHard(w.id), true);
  assert.ok(srs.hardWordIds().has(w.id));

  // «Пары» трудным не делают: там промахи пальцем.
  const m = makeWord('el dedo', 'палец');
  for (let i = 0; i < 6; i++) {
    state.cards[m.id + '|es'].lapseDay = '';
    srs.grade(m.id + '|es', 'match', false);
  }
  assert.equal(srs.isHard(m.id), false);

  // Дошло до архива — уже не трудное.
  srs.archiveWord(w.id, true);
  assert.equal(srs.isHard(w.id), false);
});

test('занятие «трудные» берёт только трудные слова и без оглядки на срок', () => {
  resetDeck();
  const hard = makeWord('difícil', 'трудный');
  makeWord('fácil', 'лёгкий');
  state.cards[hard.id + '|es'].lapses = srs.LEECH;
  state.cards[hard.id + '|es'].due = addDays(10);
  state.cards[hard.id + '|ru'].due = addDays(10);
  const n = srs.buildQueue({ source: 'hard', size: 0, modes: new Set() });
  assert.equal(n, 2);
  for (let i = 0; i < n; i++) assert.ok(srs.nextKey().startsWith(hard.id + '|'));
  srs.setSession({});
});

test('лимит новых слов в день: в обычное занятие не больше остатка лимита', () => {
  resetDeck();
  const saved = state.settings.newPerDay;
  state.settings.newPerDay = 5;
  for (let i = 0; i < 12; i++) makeWord('nuevo' + i, 'новое' + i);
  const old = makeWord('viejo', 'старое');
  // Старое слово уже спрашивали вчера — это повторение, а не новое.
  for (const d of ['|es', '|ru']) Object.assign(state.cards[old.id + d], { seen: addDays(-1), box: 2, due: today() });

  assert.deepEqual(srs.todayCounts(), { review: 1, fresh: 5 });
  assert.equal(srs.dueWordCount(), 6, 'новые сверх лимита сегодня не ждут');

  srs.buildQueue({ source: 'due', size: 0, modes: new Set() });
  assert.equal(srs.sessionWords().length, 6, 'пять новых и одно повторение');

  // Ответил на два новых слова — лимит на сегодня уменьшился на два.
  const ids = srs.sessionWords().filter((w) => w.id !== old.id).slice(0, 2).map((w) => w.id);
  for (const id of ids) srs.grade(id + '|es', 'flip', true);
  assert.equal(srs.newLeftToday(), 3);

  // Случайные лимитом не режутся: их заказали руками.
  assert.equal(srs.buildQueue({ source: 'random', size: 0, modes: new Set() }), 26);

  state.settings.newPerDay = 0;
  assert.equal(srs.newLeftToday(), Infinity, '0 — без лимита');
  state.settings.newPerDay = saved;
  srs.setSession({});
});

test('«в архив» посреди занятия не перетасовывает очередь, а «Отменить» всё возвращает', () => {
  resetDeck();
  const words = [];
  for (let i = 0; i < 6; i++) words.push(makeWord('palabra' + i, 'слово' + i));
  srs.buildQueue({ source: 'due', size: 0, modes: new Set() });
  const first = srs.nextKey();
  const id = first.split('|')[0];
  const before = srs.sessionWords().map((w) => w.id).filter((x) => x !== id);

  const snap = srs.snapshotWord(id);
  const dropped = srs.archiveWord(id, true);
  assert.equal(dropped.length, 1, 'вторая карточка слова ушла из очереди');
  assert.deepEqual(srs.sessionWords().map((w) => w.id), before, 'остальные слова и порядок на месте');

  srs.restoreWord(id, snap);
  srs.unshiftKeys([first]);
  for (const k of dropped) srs.requeue(k);
  assert.equal(srs.isArchived(id), false);
  assert.equal(state.cards[first].box, 1);
  assert.equal(srs.nextKey(), first, 'отменённая карточка возвращается первой');
  srs.setSession({});
});

test('стадии вместо коробок: новое, имя стадии, архив', () => {
  resetDeck();
  const w = makeWord('el gato', 'кот');
  const c = state.cards[w.id + '|es'];
  assert.equal(srs.stageLabel(c), 'новое');
  srs.grade(w.id + '|es', 'flip', true);
  assert.equal(srs.stageLabel(c), srs.STAGES[1], 'вторая коробка');
  c.arch = true;
  assert.equal(srs.stageLabel(c), 'архив');
});

test('«уже знаю»: обе карточки в третью коробку, слово не новое и лимит дня не тратит', () => {
  resetDeck();
  const saved = state.settings.newPerDay;
  state.settings.newPerDay = 3;
  const words = [];
  for (let i = 0; i < 4; i++) words.push(makeWord('saber' + i, 'знать' + i));
  srs.buildQueue({ source: 'due', size: 0, modes: new Set() });
  const id = srs.sessionWords()[0].id;

  const dropped = srs.markKnown(id);
  assert.equal(dropped.length, 2, 'обе карточки слова ушли из занятия');
  for (const d of ['|es', '|ru']) {
    assert.equal(state.cards[id + d].box, srs.KNOWN_BOX);
    assert.equal(state.cards[id + d].due, addDays(srs.INTERVALS[srs.KNOWN_BOX - 1]));
  }
  assert.equal(srs.isNewWord(id), false);
  assert.equal(srs.newLeftToday(), 3, 'знакомое слово не съедает лимит новых');
  state.settings.newPerDay = saved;
  srs.setSession({});
});

test('слова одной темы не стоят подряд, если есть чем разбавить', () => {
  // spreadCats смотрит тему через wordById, поэтому слова заводим через addWord,
  // а тему ставим законным путём — updateWord.
  resetDeck();
  const keys = [];
  for (let i = 0; i < 6; i++) keys.push(updateWord(makeWord('casa' + i, 'дом' + i).id, { cat: 'casa' }).id + '|es');
  for (let i = 0; i < 6; i++) keys.push(updateWord(makeWord('cuerpo' + i, 'тело' + i).id, { cat: 'cuerpo' }).id + '|es');
  const cat = (k) => state.words.find((w) => w.id === k.split('|')[0]).cat;
  const out = srs.spreadCats(keys); // худший случай: все «дом» подряд, потом все «тело»
  assert.equal(out.length, keys.length);
  assert.deepEqual([...out].sort(), [...keys].sort(), 'ничего не потеряно и не задвоено');
  for (let i = 1; i < out.length; i++) assert.notEqual(cat(out[i]), cat(out[i - 1]), 'соседи на ' + i);
  // Одна тема — разбавлять нечем, порядок остаётся.
  assert.deepEqual(srs.spreadCats(keys.slice(0, 6)), keys.slice(0, 6));
});

test('разминка «Пары» — только из знакомых слов', () => {
  resetDeck();
  const fresh = [];
  for (let i = 0; i < 8; i++) fresh.push(makeWord('nueva' + i, 'новая' + i));
  srs.buildQueue({ source: 'due', size: 0, modes: new Set() });
  assert.equal(srs.pickMatchWords(), null, 'из одних новых пар не собираем');
  for (const w of fresh) {
    for (const d of ['|es', '|ru']) Object.assign(state.cards[w.id + d], { seen: addDays(-2), box: 2, due: today() });
  }
  srs.buildQueue({ source: 'due', size: 0, modes: new Set() });
  assert.equal(srs.pickMatchWords().length, srs.MATCH_PAIRS);
  srs.setSession({});
});

test('журнал: верные и неверные за день, «Пары» не идут', () => {
  resetDeck();
  state.log = {};
  const w = makeWord('la mesa', 'стол');
  srs.grade(w.id + '|es', 'flip', true);
  srs.grade(w.id + '|ru', 'type', false);
  srs.grade(w.id + '|es', 'match', false);
  assert.deepEqual(srs.todayLog(), { r: 1, w: 1 });
});

test('выучено за неделю: архив с занятия считается, архив руками — нет', () => {
  resetDeck();
  state.log = {};
  const w = makeWord('la silla', 'стул');
  for (const d of ['|es', '|ru']) Object.assign(state.cards[w.id + d], { seen: addDays(-30), box: 5, due: today() });
  srs.grade(w.id + '|ru', 'type', true);
  assert.ok(srs.isArchived(w.id));
  assert.equal(srs.learnedWeek(), 1);
  const m = makeWord('la lámpara', 'лампа');
  srs.archiveWord(m.id);
  assert.equal(srs.learnedWeek(), 1, '«в архив» руками — не выучено на занятии');
  state.log[addDays(-6)] = { r: 10, w: 0, a: 2 };
  state.log[addDays(-7)] = { r: 10, w: 0, a: 5 }; // восьмой день назад — за пределами недели
  assert.equal(srs.learnedWeek(), 3);
  state.peerLogs = { tablet: { [today()]: { r: 3, w: 0, a: 4 } } };
  assert.equal(srs.learnedWeek(), 7, 'выученное на других устройствах складывается');
  state.peerLogs = {};
  state.log = {};
});

test('серия дней: засчитанные дни, одна заморозка в неделю, сегодня ещё не вечер', () => {
  const t = '2026-11-11';
  const d = (n) => srs.shiftIso(t, -n);
  const on = { r: srs.STREAK_MIN, w: 0 };
  const log = (days) => Object.fromEntries(days.map((n) => [d(n), on]));

  assert.deepEqual(srs.streakFrom({}, t), { days: 0, todayDone: false, frozen: null, frozenDays: [] });
  assert.equal(srs.streakFrom(log([0, 1, 2]), t).days, 3);
  assert.equal(srs.streakFrom(log([1, 2]), t).days, 2, 'сегодня не засчитан — серия ещё жива');
  assert.equal(srs.streakFrom({ [t]: { r: srs.STREAK_MIN - 1, w: 0 } }, t).days, 0, 'девяти верных мало');
  assert.equal(srs.streakFrom({ [t]: { r: 2, w: 0, clear: true } }, t).days, 1, 'разобрал всё — день засчитан');

  // Пропуск вчера прикрыт заморозкой, но в счёт не идёт.
  const frozen = srs.streakFrom(log([0, 2, 3]), t);
  assert.equal(frozen.days, 3);
  assert.equal(frozen.frozen, d(1));
  // Два пропуска подряд — серия рвётся.
  assert.equal(srs.streakFrom(log([0, 3, 4]), t).days, 1);
  // Два пропуска в одну неделю — тоже.
  assert.equal(srs.streakFrom(log([0, 2, 4, 5]), t).days, 2);
  // Пропуски через неделю — каждый прощается.
  assert.equal(srs.streakFrom(log([0, 1, 2, 3, 4, 5, 6, 8, 9, 10, 11, 12, 13, 14, 16]), t).days, 15);
  // Пропуск перед самым первым днём истории — не заморозка.
  assert.equal(srs.streakFrom(log([0]), t).frozen, null);
  // Пропуск, за которым серия всё равно оборвалась, ничего не держит.
  assert.deepEqual(srs.streakFrom(log([0, 3]), t).frozenDays, []);
  assert.deepEqual(srs.streakFrom(log([0, 2, 3, 4, 5, 6, 7, 8, 10]), t).frozenDays, [d(1), d(9)]);
});

test('неделя: последние семь дней, сегодня справа', () => {
  const t = '2026-11-11'; // среда
  const d = (n) => srs.shiftIso(t, -n);
  const on = { r: srs.STREAK_MIN, w: 0 };
  const wk = srs.weekFrom({ [d(2)]: on, [d(3)]: on, [t]: { r: 4, w: 1 } }, t);
  assert.deepEqual(wk.map((x) => x.iso), [d(6), d(5), d(4), d(3), d(2), d(1), t]);
  assert.deepEqual(wk.map((x) => x.kind), ['missed', 'missed', 'missed', 'done', 'done', 'frozen', 'today']);
  assert.deepEqual(wk.map((x) => x.dow), [3, 4, 5, 6, 0, 1, 2], 'чт … вс, пн, вт, ср');
  assert.equal(wk[6].r, 4);
  assert.equal(srs.weekFrom({ [t]: on }, t)[6].kind, 'done', 'засчитанный сегодня — уже не кольцо');
});

test('миграция v5: коробки 5 прижимаются, пройденное с обеих сторон уходит в архив', async () => {
  const db = await import('../src/db.js');
  const old = {
    v: 4,
    deviceId: 'old',
    words: [
      { id: 'a', es: 'uno', ru: 'один' },
      { id: 'b', es: 'dos', ru: 'два' },
    ],
    cards: {
      'a|es': { box: 5, due: today(), arch: false, seen: '2026-01-01', updated: 'x' },
      'a|ru': { box: 4, due: today(), arch: false, seen: '2026-01-01', updated: 'x' },
      'b|es': { box: 5, due: today(), arch: false, seen: '2026-01-01', updated: 'x' },
      'b|ru': { box: 2, due: today(), arch: false, seen: '2026-01-01', updated: 'x' },
    },
    settings: {},
    log: {},
  };
  await db.set('state:migr', old);
  await load('state:migr');
  assert.equal(state.v, 5);
  assert.equal(state.cards['a|es'].arch, true, 'обе стороны дальше «помню» — в архиве');
  assert.equal(state.cards['a|ru'].arch, true);
  assert.equal(state.cards['b|es'].box, srs.DONE_BOX);
  assert.equal(state.cards['b|es'].arch, false, 'вторая сторона ещё учится');
  assert.notEqual(state.cards['b|es'].updated, 'x', 'изменённое уедет синхронизацией');
  assert.equal(state.cards['b|ru'].box, 2);
  assert.equal(srs.learnedWeek(), 0, 'миграция — не выучено сегодня');
  await load();
});
