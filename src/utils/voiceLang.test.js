const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeLang, detectScript, yesNo, looksEmpty, splitReply, listKind, mentionsThisTask, soundsTelugu, romanize, wantsAll, asksMore, phrase } = require('./voiceLang');

test('normalizeLang reads codes, BCP-47 tags and names', () => {
  assert.equal(normalizeLang('te-IN'), 'te');
  assert.equal(normalizeLang('Telugu'), 'te');
  assert.equal(normalizeLang('हिन्दी'), 'hi');
  assert.equal(normalizeLang('tamil'), 'ta');
  assert.equal(normalizeLang('or'), 'od');
  assert.equal(normalizeLang('xx'), null);
  assert.equal(normalizeLang(''), null);
});

test('detectScript tells the Indian scripts apart', () => {
  assert.equal(detectScript('ఈరోజు నా పనులు ఏమిటి'), 'te');
  assert.equal(detectScript('आज मेरे काम क्या हैं'), 'hi');
  assert.equal(detectScript('आज माझी कामे', { preferred: 'mr' }), 'mr');
  assert.equal(detectScript('இன்று என் வேலை என்ன'), 'ta');
  assert.equal(detectScript('ಇವತ್ತು ನನ್ನ ಕೆಲಸ ಏನು'), 'kn');
  assert.equal(detectScript('what are my tasks today'), 'en');
  // Mixed: a Telugu sentence with English task words is still Telugu.
  assert.equal(detectScript('నా vendor follow-up task ఏమైంది'), 'te');
  assert.equal(detectScript('12 3'), null);
});

test('Telugu written in English or Hindi letters is still Telugu', () => {
  // The demo sentence, as the recogniser may write it either way.
  assert.equal(soundsTelugu('Naa pending tasks enti?'), true);
  assert.equal(soundsTelugu('ना पेंडिंग टास्क्स एंटी?'), true);
  assert.equal(soundsTelugu('cement quotation pani ayyindi'), true);
  assert.equal(soundsTelugu('meeru repu evaru ki call cheyali'), true);
  // Hindi, English and Telugu in its own script are left alone.
  assert.equal(soundsTelugu('आज मेरे पेंडिंग काम क्या हैं'), false);
  assert.equal(soundsTelugu('mera kaam kya hai'), false);
  assert.equal(soundsTelugu('naa kaam'), false); // "naa" alone is Hindi too
  assert.equal(soundsTelugu('What are my pending tasks?'), false);
  assert.equal(soundsTelugu('నా పెండింగ్ పనులు ఏమిటి'), false);
  assert.equal(soundsTelugu(''), false);
  assert.equal(romanize('पनुलु एंटी'), 'panulu entii');
  assert.equal(romanize('ना पेंडिंग काम'), 'naa pending kaam');
  assert.equal(romanize('Block C'), 'Block C');
  // The kind of list is read from the words as heard and as spelt out.
  assert.equal(listKind('ना पेंडिंग टास्क्स एंटी'), 'open');
  assert.equal(listKind(romanize('ఈ రోజు')), null);
  assert.equal(listKind('ivala naa tasks enti'), 'today');
});

test('yesNo understands short answers in several languages', () => {
  for (const y of ['yes', 'Yes please', 'avunu', 'అవును', 'సరే అండి', 'haan ji', 'हाँ', 'ठीक है', 'சரி', 'ಹೌದು', 'ok', 'go ahead.']) {
    assert.equal(yesNo(y), 'yes', y);
  }
  for (const n of ['no', 'వద్దు', 'vaddu', 'नहीं', 'mat karo', 'வேண்டாம்', 'ಬೇಡ', 'cancel', 'no no']) {
    assert.equal(yesNo(n), 'no', n);
  }
});

test('yesNo leaves anything longer or mixed to the AI', () => {
  assert.equal(yesNo('yes but move it to Friday'), null);
  assert.equal(yesNo('yes no'), null);
  assert.equal(yesNo('what is the first task'), null);
  assert.equal(yesNo(''), null);
  // "kaani" is "but" in Telugu, not a yes.
  assert.equal(yesNo('kaani'), null);
});

test('looksEmpty catches silence and recogniser inventions', () => {
  assert.equal(looksEmpty(''), true);
  assert.equal(looksEmpty('...'), true);
  assert.equal(looksEmpty('Thank you.'), true);
  assert.equal(looksEmpty('[music]'), true);
  assert.equal(looksEmpty('ధన్యవాదాలు'), true);
  assert.equal(looksEmpty('what is my first task'), false);
  assert.equal(looksEmpty('అవును'), false);
});

test('splitReply takes the language tag and cleans the text for speaking', () => {
  assert.deepEqual(splitReply('[te] మీకు ఈరోజు **3** పనులు ఉన్నాయి (id 42).'), { text: 'మీకు ఈరోజు 3 పనులు ఉన్నాయి.', lang: 'te' });
  assert.deepEqual(splitReply('[en] You have 3 tasks.'), { text: 'You have 3 tasks.', lang: 'en' });
  // Tag says English but the words are Hindi: the words win.
  assert.equal(splitReply('[en] आपके पास तीन काम हैं').lang, 'hi');
  // No tag: from the script, else the fallback.
  assert.equal(splitReply('ఇది పూర్తయింది').lang, 'te');
  assert.equal(splitReply('', { fallback: 'hi' }).lang, 'hi');
});

test('playback commands are understood in several languages, and real requests are not', () => {
  const { navCommand } = require('./voiceLang');
  assert.equal(navCommand('next'), 'next');
  assert.equal(navCommand('తర్వాతి పని'), 'next');
  assert.equal(navCommand('अगला काम'), 'next');
  assert.equal(navCommand('go back'), 'previous');
  assert.equal(navCommand('మళ్ళీ చెప్పు'), 'repeat');
  assert.equal(navCommand('दोबारा'), 'repeat');
  assert.equal(navCommand('pause please'), 'pause');
  assert.equal(navCommand('బస్'), null);
  assert.equal(navCommand('बस'), 'stop');
  assert.equal(navCommand('what is next for me today'), null);
  assert.equal(navCommand('stop the cement order task'), null);
});

test('listKind: the kind of task list asked for, in any language; nothing for a general question', () => {
  const cases = [
    ["What are today's tasks?", 'today'], ['ఈ రోజు పనులు ఏమిటి?', 'today'], ['आज के काम क्या हैं?', 'today'], ['இன்று என் வேலை என்ன?', 'today'],
    ['Show my pending tasks', 'open'], ['मेरे pending काम दिखाओ', 'open'], ['నా పెండింగ్ పనులు', 'open'],
    ['Show my assigned tasks', 'assigned_to_me'], ['నాకు అసైన్ చేసిన పనులు', 'assigned_to_me'],
    ['Which tasks did I assign to others?', null], ['tasks I assigned', 'given_by_me'],
    ['my overdue tasks', 'overdue'], ['నా ముఖ్యమైన పనులు ఏవి?', 'high_priority'],
    ['What are my tasks?', null], ['what should I do today', null], ['నా పనులు ఏమిటి?', null],
  ];
  for (const [text, kind] of cases) assert.equal(listKind(text), kind, text);
});

test('listKind: "what should I do first" in any language', () => {
  for (const q of ['What should I do first?', 'Which task should I start with?', 'మొదట ఏ పని చేయాలి?', 'सबसे पहले क्या करूँ?']) assert.equal(listKind(q), 'first', q);
  assert.equal(listKind('Show my pending tasks'), 'open');
  assert.equal(listKind('Which task should I complete first?'), 'first');
  assert.equal(listKind('What should I finish first today?'), 'first');
  assert.equal(listKind('Complete the first task'), null);
  assert.equal(listKind('Mark the first task as done'), null);
});

test('"this task" points at one task, never a list', () => {
  for (const q of ['Who assigned this task?', 'I will continue this work tomorrow', 'ఈ పని పూర్తయింది', 'यह काम हो गया']) {
    assert.equal(mentionsThisTask(q), true, q);
    assert.equal(listKind(q), null, q);
  }
  assert.equal(mentionsThisTask('Show my tasks for this week'), false);
});

test('asking to add or change a task is never a list request', () => {
  for (const q of ['కొత్త పని జోడించు: రేపు సైట్ సేఫ్టీ మీటింగ్', 'Add a task for tomorrow', 'आज के लिए नया काम बनाओ']) assert.equal(listKind(q), null, q);
});

test('a list asked for alone is only read; a second question or a "why" is answered too', () => {
  for (const t of ['What are my pending tasks?', 'నా పెండింగ్ పనులు ఏమిటి', 'What work is left', 'मेरे बाकी काम क्या हैं']) assert.equal(asksMore(t), false, t);
  for (const t of ['What are my pending tasks, and what comes after the cement quotation?', 'Which task first and why?', 'ముందు ఏ పని, ఎందుకు?', 'What are my tasks? Who gave the first one?']) assert.equal(asksMore(t), true, t);
  assert.equal(wantsAll('show all my pending tasks'), true);
  assert.equal(wantsAll('నా అన్ని పనులు చెప్పు'), true);
  assert.equal(wantsAll('what are my pending tasks'), false);
});

test('short confirmations in the person\'s language', () => {
  assert.equal(phrase('completed', 'en'), 'Task completed.');
  assert.equal(phrase('sent_review', 'en'), 'Submitted for review.');
  assert.equal(phrase('completed', 'te'), 'పని పూర్తయింది.');
  assert.equal(phrase('sent_review', 'mr'), 'Submitted for review.');
});

test('own-work questions are told apart from changes and department questions', () => {
  const { asksOwnNext } = require('./voiceLang');
  for (const t of ['What are my priority tasks?', 'Show my board', 'What work should I complete next?', 'Nenu next em cheyali?', 'నా పనులు చూపించు']) assert.ok(asksOwnNext(t), t);
  for (const t of ['Add a task to my board', 'I finished my task', 'What comes after my task?', 'Show electrical pending tasks', 'Mark this task done']) assert.ok(!asksOwnNext(t), t);
});
