const { createHash } = require('node:crypto');
const model = require('./model.json');
const sources = require('./sources.json').map(({ phrases, ...source }) => ({
    ...source, phrases: new Set(phrases)
}));

function scoreStyle(text, count) {
    const words = text.match(/[a-z]+/g) || [];
    if (words.length < 60 || words.length < count * 0.85) return null;
    const counts = new Map();
    function countTerm(term) {
        if (Object.hasOwn(model.terms, term)) counts.set(term, (counts.get(term) || 0) + 1);
    }
    words.forEach((word, i) => {
        countTerm(word);
        if (i) countTerm(words[i - 1] + ' ' + word);
    });
    const familiar = words.filter(w => Object.hasOwn(model.terms,w)).length;
    // Abstain for inadequate vocabulary coverage, repetitions and unsupported languages.
    if (counts.size < 20 || familiar / words.length < 0.45) return null;
    let dot = 0, norm = 0;
    for (const [word, n] of counts) {
        const [idf, weight] = model.terms[word];
        dot += n * idf * weight;
        norm += (n * idf) ** 2;
    }
    return Math.round(100 / (1 + Math.exp(-(model.intercept + dot / Math.sqrt(norm)))));
}

function analyze(value) {
    const text = value.normalize('NFKC').toLowerCase();
    const words = text.match(/[\p{L}\p{N}]+/gu) || [];
    const covered = new Set();
    const matches = new Map();
    for (let start = 0; start <= words.length - 8; start++) {
        const key = createHash('sha256').update(words.slice(start, start + 8).join(' ')).digest('hex').slice(0,20);
        for (const source of sources) {
            if (!source.phrases.has(key)) continue;
            if (!matches.has(source)) matches.set(source, new Set());
            for (let j = start; j < start + 8; j++) {
                covered.add(j);
                matches.get(source).add(j);
            }
        }
    }
    return {
        words: words.length, aiStyle: scoreStyle(text, words.length),
        overlap: words.length < 8 ? null : Math.round(covered.size * 100 / words.length),
        matches: Array.from(matches, ([source, indexes]) => ({
            name: source.name, url: source.url, matchedWords: indexes.size
        })),
        sourceCount: sources.length, version: 'lsr-1'
    };
}
function report(answers) {
    return JSON.stringify(Object.fromEntries(Object.entries(answers).map(([key,text]) => [key, analyze(text)])));
}
module.exports = { analyze, report };
