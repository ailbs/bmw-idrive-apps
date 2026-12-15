'use strict';
// Local display translation only. Never use this on signal names, IDs or stored settings.
const locale = require('./locale.json');
let dict = locale.strings || {};
let language = locale.language || 'en';
let folded, pattern;
const cache = new Map();
function getLanguage() { return language; }
function setHmiLanguage(value) {
    if (!locale.hmiStrings) return false;
    const mapped = locale.hmiLanguages[value];
    const next = Object.prototype.hasOwnProperty.call(locale.hmiStrings, mapped) ? mapped : 'en';
    if (next === language) return false;
    language = next;
    dict = locale.hmiStrings[next];
    indexPhrases();
    cache.clear();
    return true;
}
// Node 8 has no Intl.PluralRules. Each catalog can specify its own form index.
const PLURAL_RULES = {
    en: (n) => (n === 1 ? 0 : 1),
    'zh-CN': () => 0,
};
function plural(n, one, other, lang) {
    const key = one + '|' + other, lng = lang || language;
    const translated = lng !== 'en' && Object.prototype.hasOwnProperty.call(dict, key) && (!lang || lang === language);
    if (!translated) return n === 1 ? one : other;
    const forms = dict[key].split('|'), rule = PLURAL_RULES[lng] || PLURAL_RULES.en;
    return forms[Math.min(rule(n), forms.length - 1)];
}
// Composite labels (settings history, status messages) contain translated phrases.
function indexPhrases() {
    folded = Object.create(null);
    const phrases = Object.keys(dict).filter(key => key.indexOf('|') < 0);
    phrases.forEach(key => { folded[key.toLowerCase()] = dict[key]; });
    const escaped = phrases.sort((a, b) => b.length - a.length)
        .map(key => key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    pattern = escaped.length ? new RegExp('(^|[^A-Za-z0-9_./])(' + escaped.join('|') + ')(?=$|[^A-Za-z0-9_./])', 'gi') : null;
}
indexPhrases();

function t(value) {
    const s = String(value == null ? '' : value);
    if (!pattern || !/[A-Za-z]/.test(s)) return s;
    if (cache.has(s)) return cache.get(s);
    const out = Object.prototype.hasOwnProperty.call(dict, s) ? dict[s] :
        s.replace(pattern, (_, before, word) => before + folded[word.toLowerCase()]);
    if (cache.size >= 2048) cache.clear();
    cache.set(s, out);
    return out;
}
module.exports = { t, plural, PLURAL_RULES, get dict() { return dict; }, getLanguage, setHmiLanguage, followsHmi: !!locale.hmiStrings };
