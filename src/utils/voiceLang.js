// Languages of the voice assistant (routes/voice.js): which ones it speaks, how to tell them apart from the
// script of what was heard, and a quick, local "yes / no" reader for confirmations. Pure; tested in voiceLang.test.js.

/** Every language the assistant speaks. `bcp` goes to speech services, `name` is in that language. */
const LANGS = {
  en: { bcp: 'en-IN', label: 'English', name: 'English' },
  te: { bcp: 'te-IN', label: 'Telugu', name: 'తెలుగు' },
  hi: { bcp: 'hi-IN', label: 'Hindi', name: 'हिन्दी' },
  ta: { bcp: 'ta-IN', label: 'Tamil', name: 'தமிழ்' },
  kn: { bcp: 'kn-IN', label: 'Kannada', name: 'ಕನ್ನಡ' },
  ml: { bcp: 'ml-IN', label: 'Malayalam', name: 'മലയാളം' },
  mr: { bcp: 'mr-IN', label: 'Marathi', name: 'मराठी' },
  bn: { bcp: 'bn-IN', label: 'Bengali', name: 'বাংলা' },
  gu: { bcp: 'gu-IN', label: 'Gujarati', name: 'ગુજરાતી' },
  pa: { bcp: 'pa-IN', label: 'Punjabi', name: 'ਪੰਜਾਬੀ' },
  od: { bcp: 'od-IN', label: 'Odia', name: 'ଓଡ଼ିଆ' },
};
const CODES = Object.keys(LANGS);

// Unicode blocks of the Indian scripts. Devanagari is shared by Hindi and Marathi: it reads as Hindi unless the
// person chose Marathi.
const SCRIPTS = [
  ['te', 0x0c00, 0x0c7f], ['kn', 0x0c80, 0x0cff], ['ta', 0x0b80, 0x0bff], ['ml', 0x0d00, 0x0d7f],
  ['hi', 0x0900, 0x097f], ['bn', 0x0980, 0x09ff], ['pa', 0x0a00, 0x0a7f], ['gu', 0x0a80, 0x0aff], ['od', 0x0b00, 0x0b7f],
];

/** 'te', 'te-IN', 'Telugu', 'తెలుగు' -> 'te'; anything else -> null. */
function normalizeLang(value) {
  const v = String(value || '').trim().toLowerCase();
  if (!v) return null;
  const head = v.split(/[-_]/)[0];
  if (head === 'or') return 'od'; // ISO 639-1 for Odia; the speech services use od-IN
  if (LANGS[head]) return head;
  for (const [code, l] of Object.entries(LANGS)) {
    if (l.label.toLowerCase() === v || l.name.toLowerCase() === v) return code;
  }
  // whisper-1 names the language in English ("telugu")
  const byLabel = Object.entries(LANGS).find(([, l]) => l.label.toLowerCase() === head);
  return byLabel ? byLabel[0] : null;
}

/** The language a piece of text is written in, from its letters: the script with the most letters wins. */
function detectScript(text, { preferred } = {}) {
  const counts = {};
  let latin = 0;
  for (const ch of String(text || '')) {
    const cp = ch.codePointAt(0);
    if ((cp >= 0x41 && cp <= 0x5a) || (cp >= 0x61 && cp <= 0x7a)) { latin += 1; continue; }
    const hit = SCRIPTS.find(([, lo, hi]) => cp >= lo && cp <= hi);
    if (hit) counts[hit[0]] = (counts[hit[0]] || 0) + 1;
  }
  const best = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  if (best && best[1] >= Math.max(2, latin * 0.25)) {
    // Marathi is written in Devanagari too.
    if (best[0] === 'hi' && preferred === 'mr') return 'mr';
    return best[0];
  }
  return latin ? 'en' : null;
}

// ---- Telugu written in other letters -------------------------------------------------------------------------
// Telugu spoken the way it is typed in English letters ("naa pending tasks enti?") can come back from the
// recogniser in English letters or in Hindi letters ("ना पेंडिंग टास्क्स एंटी"), tagged as Hindi. The words still give
// it away: soundsTelugu() looks for everyday Telugu words in either spelling, so the answer comes in Telugu.

const DEVA_VOWELS = { 'अ': 'a', 'आ': 'aa', 'इ': 'i', 'ई': 'ii', 'उ': 'u', 'ऊ': 'uu', 'ऋ': 'ri', 'ए': 'e', 'ऐ': 'ai', 'ओ': 'o', 'औ': 'au', 'ऍ': 'e', 'ऑ': 'o' };
const DEVA_SIGNS = { 'ा': 'aa', 'ि': 'i', 'ी': 'ii', 'ु': 'u', 'ू': 'uu', 'ृ': 'ri', 'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au', 'ॅ': 'e', 'ॉ': 'o' };
const DEVA_CONS = {
  'क': 'k', 'ख': 'kh', 'ग': 'g', 'घ': 'gh', 'ङ': 'n', 'च': 'ch', 'छ': 'chh', 'ज': 'j', 'झ': 'jh', 'ञ': 'n',
  'ट': 't', 'ठ': 'th', 'ड': 'd', 'ढ': 'dh', 'ण': 'n', 'त': 't', 'थ': 'th', 'द': 'd', 'ध': 'dh', 'न': 'n',
  'प': 'p', 'फ': 'ph', 'ब': 'b', 'भ': 'bh', 'म': 'm', 'य': 'y', 'र': 'r', 'ल': 'l', 'ळ': 'l', 'व': 'v',
  'श': 'sh', 'ष': 'sh', 'स': 's', 'ह': 'h', 'क़': 'q', 'ख़': 'kh', 'ग़': 'g', 'ज़': 'z', 'ड़': 'r', 'ढ़': 'rh', 'फ़': 'f', 'य़': 'y',
};

/** Hindi letters (Devanagari) spelt out in English letters, roughly: "पनुलु एंटी" -> "panulu entii", "पेंडिंग" -> "pending". Other text is kept. */
function romanize(text) {
  let out = '';
  let open = false; // a consonant still carrying its own "a"
  for (const ch of String(text || '').normalize('NFC')) {
    if (ch === '\u093c') continue; // nukta: the letter before it is close enough
    if (DEVA_SIGNS[ch]) { out += DEVA_SIGNS[ch]; open = false; continue; }
    if (ch === '\u094d') { open = false; continue; } // virama: no vowel
    // The "a" is said inside a word, not at its end (Hindi spelling: काम is "kaam").
    if (open) { if (/[\u0900-\u097f]/.test(ch)) out += 'a'; open = false; }
    if (DEVA_CONS[ch]) { out += DEVA_CONS[ch]; open = true; continue; }
    if (DEVA_VOWELS[ch]) { out += DEVA_VOWELS[ch]; continue; }
    if (ch === 'ं' || ch === 'ँ') { out += 'n'; continue; }
    if (ch === 'ः') { out += 'h'; continue; }
    out += ch;
  }
  return out;
}

// One spelling for the many ways a word is typed: long vowels and doubled letters made single, a final "a" dropped.
const sameSpelling = (w) => {
  let x = String(w || '').toLowerCase().replace(/w/g, 'v').replace(/ee|ii/g, 'i').replace(/oo|uu/g, 'u').replace(/(.)\1+/g, '$1');
  if (x.length > 2) x = x.replace(/a$/, '');
  return x;
};
const wordSet = (list) => new Set(list.split(/\s+/).filter(Boolean).map(sameSpelling));
// Everyday Telugu words that are not also Hindi or English words.
const TELUGU_STRONG = wordSet(`enti emiti emaindi emaina cheppu cheppandi chepandi cheppara panulu ivala ivvala eeroju iroju repu
  ayyindi aindi aipoyindi avvaledu kavali kaavali undi unnayi unnai unnaya ledu levu chesanu chesesanu cheyali cheyyali cheyandi
  cheyyandi cheyyi evaru eppudu ekkada enduku nenu meeru naaku naadi mundu modata modhata modalu tarvata taruvata ippudu bagundi
  avunu kaadu vaddu entha enni gurinchi kosam chudu chudandi chupinchu cheppandi pampu pampandi ayipoindi`);
// Telugu, but also a Hindi word in some spelling ("naa" is Hindi "no", "pani" is Hindi "water"): only count beside another.
const TELUGU_WEAK = wordSet('naa na mee pani nadi');
const HINDI = wordSet(`hai hain kya mera meri mere mujhe karo karna kaam aaj kal nahi nahin ka ki ke ko se mein me aur kaun kab
  kaise kitne kitna wala wali hua hoga sabse pehle baad chahiye batao bataiye mere apna apne raha rahi`);

/**
 * True when Telugu was spoken but written in English or Hindi letters: an everyday Telugu word is there and the
 * Telugu words outnumber the Hindi ones. Telugu in its own script needs no help (detectScript reads it).
 */
function soundsTelugu(text) {
  const t = String(text || '');
  if (!t || detectScript(t) === 'te') return false;
  const words = new Set(romanize(t).toLowerCase().split(/[^a-z]+/).filter(Boolean).map(sameSpelling));
  let strong = 0;
  let weak = 0;
  let hindi = 0;
  for (const w of words) {
    if (TELUGU_STRONG.has(w)) strong += 1;
    else if (TELUGU_WEAK.has(w)) weak += 1;
    else if (HINDI.has(w)) hindi += 1;
  }
  return strong >= 1 && strong + weak / 2 > hindi;
}

// Short answers to "Shall I?" in the languages people mix at work (native script and the way it is typed in
// English letters). Anything longer or unclear goes to the AI, which asks again.
const YES = [
  'yes', 'yeah', 'yep', 'yup', 'ok', 'okay', 'sure', 'correct', 'right', 'confirm', 'confirmed', 'go ahead', 'do it', 'proceed', 'done', 'fine',
  'avunu', 'aunu', 'avnu', 'sare', 'sari', 'saree', 'cheyyi', 'cheyyandi', 'cheyandi', 'cheyyu', 'kaanivvu', 'kanivvu', 'ok cheyyi',
  'అవును', 'సరే', 'చెయ్యి', 'చేయండి', 'చెయ్యండి', 'కానివ్వు', 'ఓకే', 'అలాగే', 'alage',
  'haan', 'han', 'haa', 'ha', 'ji', 'haan ji', 'ji haan', 'theek hai', 'thik hai', 'theek', 'kar do', 'kardo', 'karo', 'chalega', 'bilkul',
  'हाँ', 'हां', 'हा', 'जी', 'हाँ जी', 'जी हाँ', 'ठीक है', 'कर दो', 'करो', 'बिल्कुल', 'चलेगा',
  'aama', 'aamam', 'seri', 'sari', 'pannunga', 'pannu', 'ஆமா', 'ஆமாம்', 'சரி', 'பண்ணுங்க', 'செய்யுங்கள்',
  'houdu', 'haudu', 'sari', 'madi', 'maadi', 'ಹೌದು', 'ಸರಿ', 'ಮಾಡಿ',
  'atey', 'athe', 'ശരി', 'അതെ', 'ho', 'हो', 'হ্যাঁ', 'ঠিক আছে', 'હા', 'ਹਾਂ', 'ହଁ',
];
const NO = [
  'no', 'nope', 'nah', 'cancel', 'stop', 'wait', 'dont', "don't", 'do not', 'not now', 'leave it', 'never mind', 'nevermind', 'wrong',
  'vaddu', 'vadhu', 'kaadu', 'kadu', 'aagu', 'aapu', 'aapandi', 'వద్దు', 'కాదు', 'ఆగు', 'ఆపు', 'ఆపండి', 'వద్దండి',
  'nahi', 'nahin', 'na', 'mat karo', 'ruko', 'rehne do', 'rahne do', 'नहीं', 'ना', 'मत करो', 'रुको', 'रहने दो', 'नही',
  'illa', 'illai', 'venda', 'vendam', 'இல்லை', 'வேண்டாம்', 'இல்ல',
  'beda', 'illa', 'ಬೇಡ', 'ಇಲ್ಲ', 'വേണ്ട', 'ഇല്ല', 'नको', 'না', 'ના', 'ਨਹੀਂ', 'ନା',
];

// Playback words while the tasks are being explained one by one ("next", "back", "pause"...), in the same languages.
const NAV = {
  next: ['next', 'next one', 'next task', 'skip', 'go on', 'continue', 'move on', 'tarvata', 'taruvata', 'next cheppu', 'తర్వాత', 'తరువాత', 'తర్వాతది', 'తరువాతి పని', 'తర్వాతి పని', 'ముందుకు',
    'agla', 'agla kaam', 'aage', 'aage badho', 'अगला', 'अगला काम', 'आगे', 'आगे बढ़ो', 'aduthathu', 'அடுத்தது', 'அடுத்த வேலை', 'mundina', 'ಮುಂದಿನದು', 'ಮುಂದೆ'],
  previous: ['previous', 'previous one', 'previous task', 'back', 'go back', 'last one', 'before', 'mundu', 'mundudi', 'venakki', 'ముందుది', 'ముందు పని', 'వెనక్కి', 'వెనుకటి', 'ఇంతకు ముందుది',
    'pichla', 'peeche', 'pichhla kaam', 'पिछला', 'पिछला काम', 'पीछे', 'munthaiyathu', 'முந்தையது', 'பின்னால்', 'hindina', 'ಹಿಂದಿನದು', 'ಹಿಂದೆ'],
  repeat: ['repeat', 'again', 'say again', 'say it again', 'once more', 'malli', 'malli cheppu', 'మళ్ళీ', 'మళ్లీ', 'మళ్ళీ చెప్పు', 'మళ్లీ చెప్పు', 'ఇంకోసారి',
    'phir se', 'dobara', 'fir se', 'फिर से', 'दोबारा', 'फिर से बोलो', 'meendum', 'மீண்டும்', 'matte', 'ಮತ್ತೆ', 'ಇನ್ನೊಮ್ಮೆ'],
  pause: ['pause', 'hold on', 'one minute', 'wait a minute', 'aagu', 'aagandi', 'okka nimisham', 'ఆగు', 'ఆగండి', 'ఒక్క నిమిషం', 'ఆపు కొంచెం',
    'ruko', 'ek minute', 'thoda ruko', 'रुको', 'एक मिनट', 'थोड़ा रुको', 'nillu', 'நில்லுங்கள்', 'ஒரு நிமிடம்', 'nillisi', 'ಒಂದು ನಿಮಿಷ'],
  resume: ['resume', 'play', 'carry on', 'keep going', 'go ahead', 'kaanivvu', 'konasaginchu', 'కొనసాగించు', 'చెప్పు', 'కానివ్వు',
    'chalu karo', 'jaari rakho', 'bolo', 'चालू करो', 'जारी रखो', 'बोलो', 'thodarungal', 'தொடருங்கள்', 'munduvarisi', 'ಮುಂದುವರಿಸಿ'],
  stop: ['stop', 'stop it', 'enough', 'that is enough', 'thats enough', 'chaalu', 'chalu', 'aapu', 'aapandi', 'చాలు', 'ఆపు', 'ఆపండి', 'ఇక చాలు',
    'bas', 'band karo', 'bas karo', 'बस', 'बंद करो', 'बस करो', 'pothum', 'போதும்', 'நிறுத்து', 'saaku', 'ಸಾಕು', 'ನಿಲ್ಲಿಸು'],
};

const clean = (text) => String(text || '').toLowerCase()
  .replace(/[.,!?।॥"'`]+/g, ' ')
  .replace(/\s+/g, ' ')
  .trim();

const YES_SET = new Set(YES.map(clean));
const NAV_SETS = Object.entries(NAV).map(([cmd, list]) => [cmd, new Set(list.map(clean))]);

/**
 * A playback command ('next' | 'previous' | 'repeat' | 'pause' | 'resume' | 'stop') when the whole of what was said
 * is one (up to 4 words, polite words aside); anything else is a real request for the assistant.
 */
function navCommand(text) {
  const c = clean(text);
  if (!c) return null;
  const words = c.split(' ').filter((w) => !POLITE.has(w));
  if (!words.length || words.length > 4) return null;
  for (const joined of [c, words.join(' ')]) {
    for (const [cmd, set] of NAV_SETS) if (set.has(joined)) return cmd;
  }
  return null;
}
const NO_SET = new Set(NO.map(clean));
const POLITE = new Set(['please', 'plz', 'pls', 'ji', 'andi', 'garu', 'sir', 'madam', 'ma\'am', 'అండి', 'గారు', 'जी', 'ங்க']);

/**
 * 'yes' | 'no' | null for a reply to a confirmation question. Only short answers count (up to 4 words): a sentence
 * with more in it ("yes but move it to Friday") is for the AI to read.
 */
function yesNo(text) {
  const c = clean(text);
  if (!c) return null;
  if (YES_SET.has(c)) return 'yes';
  if (NO_SET.has(c)) return 'no';
  const words = c.split(' ').filter((w) => !POLITE.has(w));
  if (!words.length || words.length > 4) return null;
  const joined = words.join(' ');
  if (YES_SET.has(joined)) return 'yes';
  if (NO_SET.has(joined)) return 'no';
  let yes = 0;
  let no = 0;
  for (let i = 0; i < words.length; i += 1) {
    const two = i + 1 < words.length ? `${words[i]} ${words[i + 1]}` : null;
    if (two && NO_SET.has(two)) { no += 1; i += 1; continue; }
    if (two && YES_SET.has(two)) { yes += 1; i += 1; continue; }
    if (NO_SET.has(words[i])) no += 1;
    else if (YES_SET.has(words[i])) yes += 1;
    else return null; // a word we do not know: let the AI read it
  }
  if (yes && !no) return 'yes';
  if (no && !yes) return 'no';
  return null;
}

// What speech recognisers make up from silence or noise. A turn that is only this is treated as "not heard".
const HALLUCINATIONS = [
  'thank you', 'thanks for watching', 'thank you for watching', 'please subscribe', 'subscribe', 'bye', 'you',
  'music', 'applause', 'silence', 'అందరికీ ధన్యవాదాలు', 'ధన్యవాదాలు', 'धन्यवाद', 'शुक्रिया',
];
const HALLUCINATION_SET = new Set(HALLUCINATIONS.map(clean));

/** True when a transcript is empty, noise, or one of the phrases recognisers invent from silence. */
function looksEmpty(text) {
  const c = clean(String(text || '').replace(/\[[^\]]*\]|\([^)]*\)/g, ' '));
  if (!c) return true;
  if (!/[\p{L}\p{N}]/u.test(c)) return true;
  return HALLUCINATION_SET.has(c);
}

/** The reply as spoken: the AI starts it with [te] (its language); falls back to the script it is written in. */
function splitReply(raw, { fallback = 'en', preferred } = {}) {
  let text = String(raw || '').trim();
  let lang = null;
  const m = text.match(/^\[([a-zA-Z]{2,3}(?:-[A-Za-z]{2})?)\]\s*/);
  if (m) {
    lang = normalizeLang(m[1]);
    text = text.slice(m[0].length);
  }
  // Nothing to read aloud: markdown marks, ids in brackets.
  text = text.replace(/[*_#`>]+/g, '').replace(/\s*\(\s*(?:id|#)\s*:?\s*\d+\s*\)/gi, '').replace(/\n{2,}/g, '\n').trim();
  const fromScript = detectScript(text, { preferred });
  // The tag wins unless the words are plainly in another script (the model tagged English and answered in Telugu).
  if (!lang || (fromScript && fromScript !== 'en' && fromScript !== lang)) lang = fromScript || lang;
  return { text, lang: lang || fallback };
}

// Said without asking the AI: when nothing clear was heard, or the AI is not reachable.
const PHRASES = {
  try_again: {
    en: 'Sorry, I could not catch that just now. Please tap the microphone and say it once more.',
    te: 'క్షమించండి, ఇప్పుడే సరిగ్గా అందుకోలేకపోయాను. మైక్ నొక్కి ఇంకోసారి చెప్పండి.',
    hi: 'माफ़ कीजिए, अभी ठीक से समझ नहीं पाया. माइक दबाकर एक बार फिर बोलिए.',
    ta: 'மன்னிக்கவும், இப்போது சரியாகப் பிடிக்க முடியவில்லை. மைக்கை அழுத்தி மீண்டும் சொல்லுங்கள்.',
    kn: 'ಕ್ಷಮಿಸಿ, ಈಗ ಸರಿಯಾಗಿ ಹಿಡಿಯಲಾಗಲಿಲ್ಲ. ಮೈಕ್ ಒತ್ತಿ ಮತ್ತೊಮ್ಮೆ ಹೇಳಿ.',
  },
  not_heard: {
    en: 'Sorry, I could not hear that clearly. Please say it again, a little closer to the phone.',
    te: 'క్షమించండి, నాకు సరిగ్గా వినిపించలేదు. ఫోన్ దగ్గరగా ఉండి ఇంకోసారి చెప్పండి.',
    hi: 'माफ़ कीजिए, मुझे ठीक से सुनाई नहीं दिया. फ़ोन के थोड़ा पास आकर फिर से बोलिए.',
    ta: 'மன்னிக்கவும், எனக்கு சரியாகக் கேட்கவில்லை. போனுக்கு அருகில் வந்து மீண்டும் சொல்லுங்கள்.',
    kn: 'ಕ್ಷಮಿಸಿ, ನನಗೆ ಸರಿಯಾಗಿ ಕೇಳಿಸಲಿಲ್ಲ. ಫೋನ್ ಹತ್ತಿರ ಬಂದು ಮತ್ತೊಮ್ಮೆ ಹೇಳಿ.',
    ml: 'ക്ഷമിക്കണം, എനിക്ക് വ്യക്തമായി കേട്ടില്ല. ഫോണിനടുത്ത് വന്ന് ഒന്നുകൂടി പറയൂ.',
    mr: 'माफ करा, मला नीट ऐकू आलं नाही. फोनच्या जवळ येऊन पुन्हा सांगा.',
  },
  busy: {
    en: 'Sorry, I cannot reach TaskHub right now. Please try again in a moment.',
    te: 'క్షమించండి, ఇప్పుడు TaskHub అందుబాటులో లేదు. కొద్దిసేపటి తర్వాత మళ్లీ ప్రయత్నించండి.',
    hi: 'माफ़ कीजिए, अभी TaskHub से जुड़ नहीं पा रहा. थोड़ी देर बाद फिर कोशिश कीजिए.',
    ta: 'மன்னிக்கவும், இப்போது TaskHub கிடைக்கவில்லை. சிறிது நேரம் கழித்து மீண்டும் முயற்சிக்கவும்.',
    kn: 'ಕ್ಷಮಿಸಿ, ಈಗ TaskHub ಸಿಗುತ್ತಿಲ್ಲ. ಸ್ವಲ್ಪ ಸಮಯದ ನಂತರ ಮತ್ತೆ ಪ್ರಯತ್ನಿಸಿ.',
  },
};

// Short confirmations after a change was made (said without asking the AI).
Object.assign(PHRASES, {
  completed: { en: 'Task completed.', te: 'పని పూర్తయింది.', hi: 'काम पूरा हो गया.', ta: 'வேலை முடிந்தது.', kn: 'ಕೆಲಸ ಮುಗಿದಿದೆ.' },
  sent_review: { en: 'Submitted for review.', te: 'సమీక్షకు పంపాను.', hi: 'रिव्यू के लिए भेज दिया.', ta: 'சரிபார்ப்புக்கு அனுப்பப்பட்டது.', kn: 'ಪರಿಶೀಲನೆಗೆ ಕಳುಹಿಸಲಾಗಿದೆ.' },
  added: { en: 'Task added.', te: 'పని జోడించాను.', hi: 'काम जोड़ दिया.', ta: 'வேலை சேர்க்கப்பட்டது.', kn: 'ಕೆಲಸ ಸೇರಿಸಲಾಗಿದೆ.' },
  updated: { en: 'Done.', te: 'అయిపోయింది.', hi: 'हो गया.', ta: 'முடிந்தது.', kn: 'ಆಯಿತು.' },
  nothing_changed: { en: 'Okay, nothing changed.', te: 'సరే, ఏమీ మార్చలేదు.', hi: 'ठीक है, कुछ नहीं बदला.', ta: 'சரி, எதுவும் மாற்றப்படவில்லை.', kn: 'ಸರಿ, ಏನೂ ಬದಲಾಗಿಲ್ಲ.' },
});

/** A fixed phrase in a language, English when there is no translation. */
const phrase = (key, lang) => (PHRASES[key] && (PHRASES[key][lang] || PHRASES[key].en)) || '';

// Which kind of task list was asked for, from the words themselves (any supported language, native script or
// English letters), so "today's tasks" shows only today's tasks whatever the AI would have picked. Needs a word for
// task or work: "what should I do today" stays the whole day plan.
const TASK_WORD = /\b(tasks?|works?|to-?dos?|jobs?|kaam|kam|pani|panulu|panlu|velai|kelasa)\b|పని|పనులు|పనుల|काम|कार्य|टास्क|வேலை|பணி|ಕೆಲಸ|ಕಾರ್ಯ/i;
const KINDS = [
  ['given_by_me', /\bi (have )?(assigned|gave|given)\b|\b(assigned|given) by me\b|నేను (ఇచ్చిన|అసైన్)|मैंने .*(दिए|दिया|असाइन|सौंपे)/i],
  ['assigned_to_me', /\bassigned\b|\bgiven to me\b|అసైన్|కేటాయించిన|నాకు ఇచ్చిన|असाइन|सौंपे|मुझे दिए|ஒதுக்கப்பட்ட|ನಿಯೋಜಿಸಿದ/i],
  ['overdue', /\b(overdue|late|delayed)\b|ఆలస్య|బాకీ పడిన|बकाया|देरी|लेट|தாமத|ತಡ/i],
  ['today', /\btoday'?s?\b|\b(aaj|eeroju|ivala)\b|ఈ ?రోజు|ఇవాళ|आज|இன்று|ಇಂದು/i],
  ['tomorrow', /\btomorrow'?s?\b|\b(repu)\b|రేపు|நாளை|ನಾಳೆ/i],
  ['high_priority', /\b(urgent|important|high[- ]priority|critical)\b|ముఖ్యమైన|అత్యవసర|ज़रूरी|जरूरी|महत्वपूर्ण|अर्जेंट|முக்கிய|அவசர|ಮುಖ್ಯ|ತುರ್ತು/i],
  ['open', /\b(pending|not done|unfinished|incomplete|open)\b|పెండింగ్|మిగిలిన|లంబిత|लंबित|पेंडिंग|बाकी|अधूरे|நிலுவை|ಬಾಕಿ/i],
];
// "This task", "this work", "ఈ పని", "यह काम": one task the person points at, never a list.
const THIS_TASK = /\b(this|that) (task|work|one|job)\b|ఈ పని|ఈ టాస్క్|ఆ పని|దీన్ని|यह काम|इस काम|ये काम|वह काम|इसे|இந்த வேலை|ಈ ಕೆಲಸ/i;
function mentionsThisTask(text) {
  return THIS_TASK.test(String(text || ''));
}

// "What should I do first?" (no word for task needed).
const FIRST = /\b(what|which)\b.*\b(first|start with|begin with)\b|\bwhere (do|should) i start\b|మొదట|ముందు ఏ|ముందుగా ఏ|पहले (क्या|कौन)|सबसे पहले|शुरू कहाँ|முதலில்|ಮೊದಲು/i;
// Asking to make or change something ("add a task for tomorrow"): an action, not a list to show.
const ACTION = /\b(add|create|make|new|assign|move|postpone|reschedule|remind|complete|finish|mark)\b|కొత్త|జోడించు|జోడించండి|సృష్టించు|చేర్చు|మార్చు|నయా|नया|नई|जोड़|बनाओ|बनाइए|बनाना|बदलो|याद दिला|புதிய|சேர்|ಹೊಸ|ಸೇರಿಸ/i;

// A question about the order ("which task should I complete first?") is not a request to complete one.
const ORDER_QUESTION = /^\s*(what|which)\b[^.!]*\b(should|shall|do|can|must)\s+i\s+(complete|finish|do|start|take up)\b[^.!]*\bfirst\b/i;

// "All my tasks", "every task", "అన్ని పనులు", "सारे काम": the whole list, not only the top three.
const ALL = /\b(all|every|everything|full list|whole list|entire list)\b|అన్ని|అన్నీ|మొత్తం|सारे|सभी|सब काम|पूरी लिस्ट|எல்லா|ಎಲ್ಲಾ/i;
const wantsAll = (text) => ALL.test(String(text || ''));

// Something asked besides a list ("my pending tasks, and what comes after the cement work?", "what first and why?"):
// then the AI's own words are said; otherwise the cards are read and nothing else is said before them.
const MORE = /\b(and|also|then|plus)\b[^.?!]*\b(what|which|who|whom|when|where|how|why|is|are|does|do|can|tell)\b|\bwhy\b|ఎందుకు|ఇంకా|మరియు|क्यों|और [^?]*(क्या|कौन|कब|कैसे)|ஏன்|ಯಾಕೆ|ಏಕೆ/i;
function asksMore(text) {
  const t = String(text || '');
  return (t.match(/\?/g) || []).length > 1 || MORE.test(t);
}

function listKind(text) {
  const t = String(text || '');
  if (!t || mentionsThisTask(t)) return null;
  if (ORDER_QUESTION.test(t) && t.split(/\s+/).length <= 12) return 'first';
  if (ACTION.test(t)) return null;
  if (FIRST.test(t) && t.split(/\s+/).length <= 12) return 'first';
  if (!t || !TASK_WORD.test(t)) return null;
  for (const [kind, re] of KINDS) if (re.test(t)) return kind;
  return null;
}

// A question about what work there is ("what should we do next in Construction?", "next plans in Architecture",
// "Marketing work"): with a place named in it, that place's top three is shown. Not a change, not one task, and not
// "what comes after X" (that is about the order of one task).
const WORK_QUESTION = /\b(pending|next|plans?|left|remaining|to ?do|tasks?|works?|to-?dos?|jobs?|priorit(y|ies)|focus)\b|\b(what|which)\b[^?]*\b(do|start|done)\b|పెండింగ్|తర్వాత|పని|పనులు|ఏం చేయాలి|लंबित|बाकी|अगला|अगले|आगे|काम|क्या करना|அடுத்து|வேலை|ಮುಂದೆ|ಕೆಲಸ/i;
const ORDER_OF_ONE = /\b(after|before|waits? for|depends? on)\b|తర్వాత ఏ|ముందు ఏ|के बाद|से पहले/i;
function asksAboutPlace(text) {
  const t = String(text || '');
  if (!t || mentionsThisTask(t) || ACTION.test(t) || ORDER_OF_ONE.test(t)) return false;
  return WORK_QUESTION.test(t);
}

// A question about the speaker's own work as a whole ("my priority tasks", "show my board", "what work should I
// complete next?", "nenu next em cheyali?"): answered from their own live top three before the AI speaks.
const OWN_NEXT = /\bmy (priorit(y|ies)|tasks?|work|board|to-?dos?|to-?do list)\b|\b(what|which)\b[^?]*\bshould i\b[^?]*\b(next|now)\b|\bnenu\b.*\b(next|em|cheyali|cheyyali)\b|\bnaa (pani|panulu|tasks?|board)\b|నేను.*(ఏం|ఏమి|తర్వాత)|నా (పని|పనులు|టాస్క్|బోర్డ్)/i;
const NOT_ASKING = /\b(add|create|assign|move|postpone|reschedule|remind|mark|delete|finished|completed|done)\b|జోడించు|మార్చు|అయిపోయింది|పూర్తయింది/i;
function asksOwnNext(text) {
  const t = String(text || '');
  return !!t && !mentionsThisTask(t) && !NOT_ASKING.test(t) && !ORDER_OF_ONE.test(t) && OWN_NEXT.test(t);
}

module.exports = { asksOwnNext, LANGS, CODES, normalizeLang, detectScript, romanize, soundsTelugu, wantsAll, asksMore, yesNo, navCommand, listKind, mentionsThisTask, asksAboutPlace, looksEmpty, splitReply, phrase, PHRASES };
