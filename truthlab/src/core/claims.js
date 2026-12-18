// 0X_DENS TruthLab — heuristic claim spotting for transcripts.
// A rule-based *flagging* pass (not a fact checker). It highlights sentences that
// contain verifiable assertions so a human can check them against real sources.

const SMALL_TALK =
  /^(hi|hello|hey|hiya|thanks|thank you|thanks a lot|please|okay|ok|ok so|yeah|yep|yup|no|nope|sure|right|cool|great|bye|goodbye|welcome|no problem|good morning|good evening|good night|that's it|let me see|you know|i mean|um|uh|so|well|alright|all right)\b[\s,.!?…-]*$/i;

const FIRST_PERSON_OPINION =
  /^(i|i'm|i’ve|i've|i'd|i'd|we|we're|we’ve|we've|my|our)\b.{0,40}\b(think|feel|believe|guess|hope|want|need|like|love|hate|wish|suppose|prefer|enjoy|try|tried|trying|am going|going to|gonna|will|shall)\b/i;

const QUESTION_START = /^(what|how|why|who|whom|whose|where|when|which|can|could|would|should|do|does|did|is|are|was|were|will|am|may|might|have|has|had)\b/i;

const HEDGES = /\b(maybe|perhaps|probably|possibly|might|could be|i guess|kind of|sort of|in my opinion|honestly|to be honest|not sure|not certain)\b/i;

const NUMBER_RE =
  /(?:\b\d[\d,.]*\s*(?:%|percent|percentage points?|million|billion|trillion|thousand|hundred|kg|km|miles?|mph|kph|years?|months?|weeks?|days?|hours?|minutes?|seconds?|people|cases|deaths?|deaths|dollars?|euros?|pounds?|degrees?)\b)|(?:\b\d+[.,]\d+\b)|(?:\b(?:19|20)\d{2}\b)|(?:\b\d{3,}\b)/gi;

const SCIENTIFIC = /\b(scientifically|clinically|proven|proves?|proven to|studies show|study shows|research shows|research found|study found|experiment proved|peer[- ]reviewed|statistically significant)\b/i;
const CAUSAL =
  /\b(causes?|caused|causing|prevents?|prevented|reduces?|reduced|increases?|increased|improves?|improved|leads? to|led to|results? in|resulted in|responsible for|due to|because of|triggers?|triggered|linked to|associated with|correlat(?:e|es|ed|ion))\b/i;
const ATTRIBUTION = /\b(according to|experts say|scientists say|officials said|the government said|the report says|a report (?:by|from)|a survey (?:by|from)|data (?:from|shows)|statistics)\b/i;
const SUPERLATIVE_ABSOLUTE =
  /\b(best|worst|biggest|largest|smallest|highest|lowest|fastest|slowest|most|least|first ever|only|never|always|everyone|everybody|nobody|all people|100%|guaranteed|impossible)\b/i;
const LEGAL_MEDICAL = /\b(cure|cures?|cured|treats? cancer|vaccines? cause|causes? autism|terminal|lawsuit|illegal|unconstitutional|banned|arrested|convicted)\b/i;
const FACTUAL_CUE = /\b(is|are|was|were|has|have|had|will|would|does|did|do|must|should|contains?|consists? of|located in|founded in|invented (?:by|in)|belongs to|equals?|kills?|costs?)\b/i;

const FUTURE_INTENT = /\b(i will|we will|gonna|going to|i'm going to|we're going to|tomorrow|next week|next year|one day|someday)\b/i;

/** Split text into sentences, keeping short fragments attached and protecting abbreviations. */
export function splitSentences(text) {
  if (!text || typeof text !== 'string') return [];
  const cleaned = text
    .replace(/\r\n?/g, '\n')
    .replace(/\n{2,}/g, ' \u2029 ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return [];
  const protectedText = cleaned
    .replace(/\b(Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|etc|e\.g|i\.e|U\.S|U\.K|No)\./gi, (m) => m.replace('.', '\u2024'))
    .replace(/(\d)\.(\d)/g, '$1\u2024$2');
  const chunks = protectedText.split(/(?<=[.!?…\u2029])\s+/);
  const sentences = [];
  for (const chunk of chunks) {
    const s = chunk.replace(/\u2024/g, '.').replace(/\u2029/g, '').trim();
    if (!s) continue;
    const prev = sentences[sentences.length - 1];
    // Attach tiny fragments ("Yes.", "And then") to the neighbouring sentence to reduce noise.
    const fragmentLike = s.replace(/[^\p{L}\p{N}]/gu, '').length < 26;
    if (prev && fragmentLike) {
      prev.text = `${prev.text} ${s}`;
    } else if (prev && /^(and|but|so|because|which|that|or)\b/i.test(s) && prev.text.length < 160) {
      prev.text = `${prev.text} ${s}`;
    } else {
      sentences.push({ text: s });
    }
  }
  return sentences.map((s, index) => ({ index, text: s.text, words: wordCount(s.text), chars: s.text.length }));
}

export function wordCount(text) {
  const m = text.trim().match(/\S+/g);
  return m ? m.length : 0;
}

/**
 * Score a single sentence for "claim-ness" (verifiable assertion in need of checking).
 * @returns {{score:number, reasons:string[], category:string}|null}
 */
export function scoreSentence(sentence) {
  const s = (sentence || '').trim();
  if (!s) return null;
  const words = wordCount(s);
  if (words < 4) return null;
  if (SMALL_TALK.test(s)) return null;

  let score = 0;
  const reasons = [];
  let category = 'factual';

  const numbers = s.match(NUMBER_RE) || [];
  if (numbers.length) {
    score += 1.0 + Math.min(0.6, 0.3 * (numbers.length - 1));
    reasons.push(`contains numeric/measurable detail (${[...new Set(numbers.map((n) => n.trim().toLowerCase()))].slice(0, 3).join(', ')})`);
    category = 'statistic';
  }
  if (SCIENTIFIC.test(s)) {
    score += 1.1;
    reasons.push('claims scientific or proven status');
    if (category === 'factual') category = 'scientific';
  }
  if (CAUSAL.test(s)) {
    score += 0.85;
    reasons.push('asserts a cause → effect relationship');
    if (category === 'factual') category = 'causal';
  }
  if (ATTRIBUTION.test(s)) {
    score += 0.8;
    reasons.push('cites a source/authority to verify');
    if (category === 'factual') category = 'attribution';
  }
  if (SUPERLATIVE_ABSOLUTE.test(s)) {
    score += 0.6;
    reasons.push('uses an absolute or superlative claim');
    if (category === 'factual') category = 'comparative';
  }
  if (LEGAL_MEDICAL.test(s)) {
    score += 0.7;
    reasons.push('high-stakes medical/legal/health assertion');
    if (category === 'factual') category = 'high-stakes';
  }
  if (FACTUAL_CUE.test(s)) {
    score += 0.35;
    reasons.push('states a concrete fact about the world');
  }

  // Down-weight subjective, hypothetical and interrogative language.
  if (HEDGES.test(s)) {
    score *= 0.55;
    reasons.push('hedged wording weakens the claim');
  }
  if (FIRST_PERSON_OPINION.test(s) && !numbers.length && !SCIENTIFIC.test(s) && !CAUSAL.test(s)) {
    return null; // opinion/personal narration, not a checkable claim
  }
  if (FUTURE_INTENT.test(s) && !numbers.length && !SCIENTIFIC.test(s) && !CAUSAL.test(s)) {
    score *= 0.3;
    reasons.push('future intention, not a checkable fact');
  }
  if (/\?\s*$/.test(s) && QUESTION_START.test(s)) {
    if (!numbers.length && !SCIENTIFIC.test(s) && !CAUSAL.test(s)) return null; // rhetorical / information question
    score *= 0.4;
    reasons.push('phrased as a question');
  }
  if (/\b(i think|i feel|i believe|in my opinion|personally)\b/i.test(s)) {
    score *= 0.5;
    reasons.push('framed as personal belief');
  }
  // Very short exclamations carry no verifiable content.
  if (words < 6 && score < 1.0) return null;

  return { score: Number(score.toFixed(3)), reasons, category };
}

/**
 * Extract checkable claims from a transcript / text.
 * @param {string} text
 * @param {{maxClaims?:number, minScore?:number}} [options]
 */
export function extractClaims(text, options = {}) {
  const { maxClaims = 14, minScore = 0.75 } = options;
  const sentences = splitSentences(text);
  const candidates = [];
  for (const s of sentences) {
    const scored = scoreSentence(s.text);
    if (!scored || scored.score < minScore) continue;
    candidates.push({
      id: `c${candidates.length + 1}`,
      text: s.text,
      sentence: s.index,
      words: s.words,
      ...scored,
      status: 'unverified',
    });
  }
  const ranked = [...candidates].sort((a, b) => b.score - a.score || a.sentence - b.sentence);
  const keep = new Set(ranked.slice(0, maxClaims).map((c) => c.id));
  const claims = candidates.filter((c) => keep.has(c.id)).map((c, i) => ({ ...c, id: `c${i + 1}` }));
  return {
    claims,
    sentenceCount: sentences.length,
    wordCount: sentences.reduce((s, x) => s + x.words, 0),
    totalCandidates: candidates.length,
    droppedByLimit: Math.max(0, candidates.length - claims.length),
  };
}

export const CLAIM_CATEGORY_LABELS = {
  statistic: 'Statistic / measurable',
  scientific: 'Scientific claim',
  causal: 'Cause & effect',
  attribution: 'Source to check',
  comparative: 'Comparative / absolute',
  'high-stakes': 'High-stakes assertion',
  factual: 'Factual assertion',
};

export const CLAIM_GUIDE = [
  'Treat these as sentences worth verifying — the detector is a keyword/grammar heuristic, not a fact checker.',
  'Check numbers, dates and named sources against primary data (official statistics, the cited study, the cited report).',
  'Facial expressions and speech patterns are never used to label a claim true, false or deceptive.',
];

export const CLAIM_DISCLAIMER =
  'TruthLab does not decide truth. It flags sentences that contain verifiable assertions (numbers, causes, sources, absolutes) so you can check them manually.';
