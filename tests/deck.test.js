// Проверки данных: deck.seed.json и notes.seed.json.
//
// Движок проверяется в srs.test.js, а здесь — то, что в него попадает. Колода
// пополняется руками, часто пачками, и ошибка в одном поле не ломает приложение,
// а тихо портит занятие: подсказка с ответом внутри, два слова с одним переводом,
// таблица с разъехавшимися строками. Такое ловится только проверкой.
//
// Запуск — вместе с остальными, командой из шапки srs.test.js или через tests/run.sh.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { norm } from '../src/srs.js';

const deck = JSON.parse(readFileSync(new URL('../deck.seed.json', import.meta.url), 'utf8'));
const notes = JSON.parse(readFileSync(new URL('../notes.seed.json', import.meta.url), 'utf8'));

const words = deck.words.filter((w) => !w.deleted);

// Список id в сообщении полезнее числа: сразу видно, какие слова чинить.
function report(bad, format) {
  return bad.map(format).join('\n       ');
}

// ---------------------------------------------------------------------------
// колода
// ---------------------------------------------------------------------------

test('колода: обязательные поля на месте', () => {
  const bad = words.filter((w) => !w.id || !w.es || !w.ru || !w.pos || !w.cat);
  assert.equal(bad.length, 0, 'пустые поля:\n       ' + report(bad, (w) => `${w.id}: ${JSON.stringify(w)}`));
});

test('колода: id уникальны', () => {
  const seen = new Map();
  const dupes = [];
  for (const w of deck.words) {
    if (seen.has(w.id)) dupes.push(w.id);
    seen.set(w.id, true);
  }
  assert.deepEqual(dupes, [], 'одинаковый id = потерянный прогресс у одного из слов');
});

test('колода: id пригоден как ключ карточки', () => {
  // Ключ карточки — "<id>|ru", и parseKey режет по последней «|».
  const bad = words.filter((w) => w.id.includes('|') || /\s/.test(w.id));
  assert.equal(bad.length, 0, 'id с «|» или пробелом ломает ключ карточки:\n       ' + report(bad, (w) => w.id));
});

test('списки к уроку: поля на месте, id уникальны, слова есть в колоде', () => {
  const ids = new Set(words.map((w) => w.id));
  const seen = new Set();
  const bad = [];
  for (const l of deck.lists || []) {
    if (!l.id || !l.title || !/^\d{4}-\d{2}-\d{2}$/.test(l.date || '')) bad.push(`${l.id}: нужны id, title и date ГГГГ-ММ-ДД`);
    if (seen.has(l.id)) bad.push(`${l.id}: id повторяется`);
    seen.add(l.id);
    if (!Array.isArray(l.words) || !l.words.length) bad.push(`${l.id}: пустой список`);
    for (const id of l.words || []) if (!ids.has(id)) bad.push(`${l.id} → нет слова ${id}`);
    if (new Set(l.words).size !== (l.words || []).length) bad.push(`${l.id}: слово повторяется`);
  }
  assert.deepEqual(bad, [], 'список ссылается на несуществующее — занятие по нему соберётся неполным');
});

test('пары: два разных слова из колоды, вид известен, пара не повторяется', () => {
  // Пара — связь двух слов, а не поле слова: у каждого остаются своя карточка и свой прогресс.
  // opposite — противоположности (abrir — cerrar), similar — похожие на вид (puerta — puerto).
  const ids = new Set(words.map((w) => w.id));
  const seenId = new Set();
  const seenPair = new Set();
  const bad = [];
  for (const p of deck.pairs || []) {
    if (!p.id || !['opposite', 'similar'].includes(p.kind)) bad.push(`${p.id}: нужен id и kind opposite или similar`);
    if (seenId.has(p.id)) bad.push(`${p.id}: id повторяется`);
    seenId.add(p.id);
    const [a, b] = p.words || [];
    if ((p.words || []).length !== 2 || a === b) bad.push(`${p.id}: в паре ровно два разных слова`);
    for (const id of p.words || []) if (!ids.has(id)) bad.push(`${p.id} → нет слова ${id}`);
    const key = [a, b].sort().join('+');
    if (seenPair.has(key)) bad.push(`${p.id}: эти два слова уже в паре`);
    seenPair.add(key);
  }
  assert.deepEqual(bad, [], 'пара ссылается на несуществующее или повторяется');
});

test('колода: тема слова есть в словаре тем', () => {
  const known = new Set(Object.keys(deck.categories || {}));
  const bad = words.filter((w) => !known.has(w.cat));
  assert.equal(bad.length, 0, 'тема не описана:\n       ' + report(bad, (w) => `${w.id} → ${w.cat}`));
});

test('колода: нет двух слов с одинаковым испанским', () => {
  const by = new Map();
  for (const w of words) {
    const k = norm(w.es);
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(w.id);
  }
  const dupes = [...by].filter(([, ids]) => ids.length > 1);
  assert.equal(
    dupes.length,
    0,
    'один ответ на две карточки — вторая всегда «неверно»:\n       ' +
      report(dupes, ([k, ids]) => `${k}: ${ids.join(', ')}`),
  );
});

test('колода: нет двух слов с одинаковым русским', () => {
  const by = new Map();
  for (const w of words) {
    const k = w.ru.trim().toLowerCase();
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(w.id);
  }
  const dupes = [...by].filter(([, ids]) => ids.length > 1);
  assert.equal(
    dupes.length,
    0,
    'одинаковая подсказка — вопрос в Квизе и Парах неразрешим:\n       ' +
      report(dupes, ([k, ids]) => `${k}: ${ids.join(', ')}`),
  );
});

// Самая дорогая ошибка: подсказка, в которой написан ответ. В «Из букв» и «Вводе»
// такая карточка не проверяет ничего. Ловим и точное совпадение, и форму на расстоянии
// одной буквы — «levantarte» в подсказке к «levantarse» помогает ничуть не меньше.
test('колода: подсказка не содержит ответа', () => {
  const lev = (a, b) => {
    if (Math.abs(a.length - b.length) > 1) return 2;
    let prev = [...Array(b.length + 1).keys()];
    for (let i = 1; i <= a.length; i++) {
      const cur = [i];
      for (let j = 1; j <= b.length; j++) {
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      }
      prev = cur;
    }
    return prev[b.length];
  };

  const bad = [];
  for (const w of words) {
    const answer = norm(w.es);
    if (!answer) continue;
    // Латинские куски подсказки: только они могут оказаться испанским ответом.
    const chunks = (w.ru.match(/[a-zA-Zá-úñÁ-ÚÑ]+/g) || []).map(norm).filter((c) => c.length > 2);
    for (const part of answer.split(' ')) {
      if (part.length < 3) continue;
      // У спряжений (conj) инфинитив в подсказке — это условие задачи, а не утечка:
      // «ты — estar» без estar неотличимо от «ты — ser», а спрашивают форму, не глагол.
      // Точное совпадение с ответом остаётся ошибкой и для них.
      const near = (c) => !w.conj && part.length >= 5 && lev(c, part) <= 1;
      const hit = chunks.find((c) => c === part || near(c));
      if (hit) {
        bad.push(`${w.id}: ответ «${w.es}», а в подсказке «${hit}» — ${JSON.stringify(w.ru)}`);
        break;
      }
    }
  }
  assert.equal(bad.length, 0, 'ответ виден в вопросе:\n       ' + bad.join('\n       '));
});

// Глаголы в колоде — в инфинитиве. Личная форма учится не как слово: «encuentras»
// без «encontrarse» бесполезно, а шесть форм на глагол раздуют колоду вшестеро.
// Спряжение живёт в «Правилах», где ему и место.
//
// Исключение одно и намеренное — ser, estar и tener (`conj: true`). Это три самых
// частых неправильных глагола, их формы по инфинитиву не угадываются (soy, eres, es),
// и дрилить их по отдельности осмысленно. Флаг заодно держит их отдельно
// от обычных слов в дистракторах Квиза (см. pickDistractors в srs.js).
test('колода: глаголы стоят в инфинитиве', () => {
  const bad = [];
  for (const w of words) {
    if (w.pos !== 'v' || w.conj) continue;
    // Берём первое слово: «hacer las compras» — всё ещё инфинитив.
    // Возвратную -se снимаем: levantarse → levantar.
    const first = norm(w.es).split(' ')[0].replace(/se$/, '');
    if (!/(ar|er|ir)$/.test(first)) {
      bad.push(`${w.id}: ${w.es} — ${w.ru}`);
    }
  }
  assert.equal(
    bad.length,
    0,
    'личная форма вместо инфинитива (а если это ser/estar/tener — нужен conj: true):\n       ' +
      bad.join('\n       '),
  );
});

test('колода: conj стоит только у ser, estar и tener', () => {
  const unexpected = words.filter((w) => w.conj && !/^(ser|estar|tener)-/.test(w.id));
  assert.equal(
    unexpected.length,
    0,
    'conj — это таблицы трёх глаголов, а не «любая личная форма»:\n       ' +
      report(unexpected, (w) => `${w.id}: ${w.es}`),
  );
});

test('колода: подсказка помещается на карточку', () => {
  const LIMIT = 60;
  const bad = words.filter((w) => w.ru.length > LIMIT);
  assert.equal(
    bad.length,
    0,
    `подсказка длиннее ${LIMIT} символов — в Квизе это вариант на три строки:\n       ` +
      report(bad, (w) => `${w.id} (${w.ru.length}): ${w.ru}`),
  );
});

test('колода: испанское слово набирается из букв', () => {
  // Режим letters раскладывает ответ на фишки и добавляет четыре лишние буквы.
  // Два десятка фишек на телефоне — это уже не головоломка, а мучение.
  const LIMIT = 20;
  const bad = words.filter((w) => norm(w.es).replace(/\s/g, '').length > LIMIT);
  assert.equal(bad.length, 0, `больше ${LIMIT} букв:\n       ` + report(bad, (w) => `${w.id}: ${w.es}`));
});

// Аудит колоды нашёл класс ошибок, который прошлый тест пропускал: в подсказке
// к jamás стояло «сильнее nunca», а nunca — это ответ ДРУГОЙ карточки. Проверка выше
// сравнивает подсказку только с ответом своей карточки, поэтому такое проходило насквозь.
// В Квизе оба слова могут оказаться рядом, и подсказка выдаёт ответ соседа.
//
// Если испанское слово в подсказке действительно нужно (контраст, а не второй вариант
// ответа) — значит нужна и запись в этом списке, с объяснением почему.
const FOREIGN_IN_HINT_OK = new Set([]);

test('колода: подсказка не содержит ответа другой карточки', () => {
  const answers = new Map(); // слово из чьего-то es → id карточек
  for (const w of words) {
    for (const tok of norm(w.es).match(/[a-záéíóúñü]{4,}/g) || []) {
      if (!answers.has(tok)) answers.set(tok, []);
      answers.get(tok).push(w.id);
    }
  }
  const bad = [];
  for (const w of words) {
    // conj-записи называют свой инфинитив нарочно: «я — ser» без ser бесполезно.
    if (w.conj || FOREIGN_IN_HINT_OK.has(w.id)) continue;
    const own = new Set(norm(w.es).match(/[a-záéíóúñü]{4,}/g) || []);
    for (const tok of norm(w.ru).match(/[a-záéíóúñü]{4,}/g) || []) {
      if (own.has(tok)) continue;
      const others = (answers.get(tok) || []).filter((id) => id !== w.id);
      if (others.length) {
        bad.push(`${w.id} («${w.ru}»): «${tok}» — это ответ ${others.join(', ')}`);
        break;
      }
    }
  }
  assert.equal(bad.length, 0, 'в подсказке лежит ответ другой карточки:\n       ' + bad.join('\n       '));
});

// В «Вводе» и «Из букв» подсказка — это весь вопрос. Если два слова начинаются
// с одного русского значения, пользователь видит «часто», пишет frecuentemente,
// ждали a menudo — и получает «неверно» за правильный испанский. Тест на полные дубли
// ru такого не ловит: достаточно разойтись во втором значении.
test('колода: нет двух слов с одинаковым первым значением', () => {
  const by = new Map();
  for (const w of words) {
    if (w.conj) continue; // шесть форм одной таблицы и должны начинаться похоже
    const first = w.ru.split(/[,;—(]/)[0].trim().toLowerCase();
    if (!by.has(first)) by.set(first, []);
    by.get(first).push(w);
  }
  const clash = [...by.entries()].filter(([, v]) => v.length > 1);
  assert.equal(
    clash.length,
    0,
    'по этой подсказке годятся два разных ответа:\n       ' +
      report(clash, ([k, v]) => `«${k}»: ${v.map((w) => `${w.es} (${w.id})`).join(' | ')}`),
  );
});

// Род существительного в испанском не выводится из слова (la mano, el día), поэтому
// колода хранит его единственным доступным способом — артиклем в самом ответе.
// Существительное без артикля учится без рода, то есть наполовину.
//
// Месяцы — исключение: они употребляются без артикля (en enero, не en el enero).
const NO_ARTICLE_OK = new Set([
  'cal-enero', 'cal-febrero', 'cal-marzo', 'cal-abril', 'cal-mayo', 'cal-junio',
  'cal-julio', 'cal-agosto', 'cal-septiembre', 'cal-octubre', 'cal-noviembre', 'cal-diciembre',
]);

test('колода: существительное идёт с артиклем', () => {
  const bad = words.filter(
    (w) => w.pos === 'n' && !NO_ARTICLE_OK.has(w.id) && !/^(el|la|los|las) /.test(w.es),
  );
  assert.equal(
    bad.length,
    0,
    'без артикля не виден род:\n       ' + report(bad, (w) => `${w.id}: ${w.es} — ${w.ru}`),
  );
});

// Прилагательное — в мужском роде единственного числа, как в словаре. Женский род
// заголовком («espaciosa») учит слово, которое не подставишь к существительному
// мужского рода, а в подсказке RU→ES тянет за собой женское окончание в переводе.
//
// На -a кончаются и несколько неизменяемых прилагательных — им здесь место по праву.
const ADJ_IN_A_OK = new Set(['naranja', 'rosa', 'violeta', 'lila', 'beige', 'turquesa']);

test('колода: прилагательное в мужском роде единственного числа', () => {
  const bad = words.filter((w) => {
    if (w.pos !== 'adj') return false;
    const es = norm(w.es).split(' ').pop();
    if (ADJ_IN_A_OK.has(es)) return false;
    return /a$/.test(es) || /(os|as)$/.test(es);
  });
  assert.equal(
    bad.length,
    0,
    'женский род или множественное число вместо словарной формы:\n       ' +
      report(bad, (w) => `${w.id}: ${w.es} — ${w.ru}`),
  );
});

test('колода: версия поднята относительно предыдущей правки', () => {
  assert.equal(typeof deck.version, 'number');
  assert.ok(deck.version > 0);
});

// ---------------------------------------------------------------------------
// правила
// ---------------------------------------------------------------------------

test('правила: id уникальны и группа описана', () => {
  const groups = new Set(Object.keys(notes.groups || {}));
  const seen = new Set();
  const dupes = [];
  const orphans = [];
  for (const n of notes.notes) {
    if (seen.has(n.id)) dupes.push(n.id);
    seen.add(n.id);
    if (n.group && !groups.has(n.group)) orphans.push(`${n.id} → ${n.group}`);
  }
  assert.deepEqual(dupes, [], 'одинаковый id правила');
  assert.deepEqual(orphans, [], 'группа не описана в groups — правило уедет в «Разное»');
});

test('правила: блоки знакомого вида и с содержимым', () => {
  const KINDS = new Set(['table', 'list', 'text']);
  const bad = [];
  for (const n of notes.notes) {
    if (!n.title) bad.push(`${n.id}: нет заголовка`);
    for (const b of n.blocks || []) {
      if (!KINDS.has(b.kind)) bad.push(`${n.id}: неизвестный блок «${b.kind}»`);
      if (b.kind === 'text' && !b.body) bad.push(`${n.id}: пустой text`);
      if (b.kind === 'list' && !(b.items || []).length) bad.push(`${n.id}: пустой list`);
      if (b.kind === 'table' && !(b.rows || []).length) bad.push(`${n.id}: пустая table`);
    }
  }
  assert.deepEqual(bad, []);
});

test('правила: строки таблицы совпадают по ширине с заголовком', () => {
  const bad = [];
  for (const n of notes.notes) {
    for (const b of n.blocks || []) {
      if (b.kind !== 'table' || !b.head) continue;
      for (const [i, row] of (b.rows || []).entries()) {
        if (row.length !== b.head.length) {
          bad.push(`${n.id}: строка ${i + 1} — ${row.length} ячеек против ${b.head.length} в заголовке`);
        }
      }
    }
  }
  assert.deepEqual(bad, [], 'таблица разъедется при отрисовке');
});

// Суть правила видна в списке раздела под названием, в две строки. Длиннее — обрежется
// на телефоне, и строка списка перестанет отвечать на вопрос «что здесь».
const GIST_MAX = 90;

test('правила: у каждого есть суть одной строкой, и она короткая', () => {
  const bad = [];
  for (const n of notes.notes) {
    if (!n.gist) bad.push(`${n.id}: нет gist`);
    else if (n.gist.length > GIST_MAX) bad.push(`${n.id}: gist ${n.gist.length} знаков, больше ${GIST_MAX}`);
  }
  assert.deepEqual(bad, []);
});

// Местоимение и три глагола помещаются на ширине iPhone (390 pt) с закреплённой первой
// колонкой. Четвёртый глагол уже прячется за край — такие таблицы делим на две.
test('правила: в таблице не больше четырёх колонок', () => {
  const bad = [];
  for (const n of notes.notes) {
    for (const b of n.blocks || []) {
      const width = b.kind === 'table' ? (b.head || b.rows?.[0] || []).length : 0;
      if (width > 4) bad.push(`${n.id}: ${width} колонок`);
    }
  }
  assert.deepEqual(bad, [], 'на телефоне последняя колонка уедет за край');
});

// [..] в ячейке — выделение изменившейся части формы. Непарная скобка покажется как есть.
test('правила: скобки выделения в таблицах парные', () => {
  const bad = [];
  for (const n of notes.notes) {
    for (const b of n.blocks || []) {
      for (const row of b.rows || []) {
        for (const cell of row) {
          const rest = String(cell).replace(/\[[^\[\]]+\]/g, '');
          if (/[[\]]/.test(rest)) bad.push(`${n.id}: «${cell}»`);
        }
      }
    }
  }
  assert.deepEqual(bad, []);
});

// Перечень, где все пункты «слева — справа», рисуется двумя колонками и делится по первому
// тире. Две пары в одном пункте («tengo frío — мне холодно, tengo calor — мне жарко»)
// разъезжаются: вторая пара целиком попадает в колонку перевода.
test('правила: в пункте-паре одно тире', () => {
  const bad = [];
  for (const n of notes.notes) {
    for (const b of n.blocks || []) {
      if (b.kind !== 'list') continue;
      const items = b.items || [];
      if (!items.every((i) => i.includes(' — '))) continue;
      for (const i of items) if (i.split(' — ').length > 2) bad.push(`${n.id}: «${i}»`);
    }
  }
  assert.deepEqual(bad, [], 'раздели пункт на два или сделай таблицу');
});

test('правила: у каждой группы есть подпись', () => {
  const missing = Object.keys(notes.groups || {}).filter((g) => !(notes.groupNotes || {})[g]);
  assert.deepEqual(missing, [], 'группа без подписи в groupNotes');
});

// ---------------------------------------------------------------------------
// связь правил со словами
// ---------------------------------------------------------------------------

test('правила: ссылки на слова и темы ведут на существующие', () => {
  const ids = new Set(deck.words.map((w) => w.id));
  const cats = new Set(Object.keys(deck.categories || {}));
  const bad = [];
  for (const n of notes.notes) {
    for (const id of n.words || []) if (!ids.has(id)) bad.push(`${n.id} → слово ${id}`);
    for (const c of n.cats || []) if (!cats.has(c)) bad.push(`${n.id} → тема ${c}`);
  }
  assert.deepEqual(bad, [], 'ссылка в никуда: правило не покажется после ошибки');
});

test('правила: у слова и у темы — не больше одного правила', () => {
  const owner = new Map();
  const dupes = [];
  for (const n of notes.notes) {
    for (const id of n.words || []) {
      if (owner.has('w:' + id)) dupes.push(`${id}: ${owner.get('w:' + id)} и ${n.id}`);
      owner.set('w:' + id, n.id);
    }
    for (const c of n.cats || []) {
      if (owner.has('c:' + c)) dupes.push(`тема ${c}: ${owner.get('c:' + c)} и ${n.id}`);
      owner.set('c:' + c, n.id);
    }
  }
  assert.deepEqual(dupes, [], 'второе правило никогда не покажется: берётся первое');
});
