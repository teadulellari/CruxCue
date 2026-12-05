export const MAXIMUM_REVIEW_QUESTION_WORDS = 32;
export const MAXIMUM_REVIEW_CONCEPT_WORDS = 12;
export const MAXIMUM_REVEALED_ANSWER_WORDS = 45;

const INTERNAL_ANALYZER_LANGUAGE =
  /\b(?:universal hunk(?: analysis)?|captured staged evidence|exact staged evidence|unresolved assumption|semantic(?:ally)? resolved|lexical caller|analy[sz]er (?:finding|output|uncertainty|limitation)|change map|confidence score|runtime graph)\b/iu;

export function reviewWordCount(value: string): number {
  return value.trim().split(/\s+/u).filter(Boolean).length;
}

export function containsInternalAnalyzerLanguage(value: string): boolean {
  return INTERNAL_ANALYZER_LANGUAGE.test(value);
}

export function isLightweightReviewConcept(value: string): boolean {
  const text = value.trim();
  return (
    text.length > 0 &&
    text.length <= 120 &&
    reviewWordCount(text) <= MAXIMUM_REVIEW_CONCEPT_WORDS &&
    !containsInternalAnalyzerLanguage(text) &&
    !/^(?:describe|explain|identify|list|enumerate|trace|connect|separate|distinguish)\b/iu.test(
      text,
    )
  );
}

export function isLightweightReviewQuestion(value: string): boolean {
  const text = value.trim();
  const questionMarks = [...text].filter((character) => character === "?").length;
  return (
    text.length > 0 &&
    text.length <= 240 &&
    reviewWordCount(text) <= MAXIMUM_REVIEW_QUESTION_WORDS &&
    questionMarks === 1 &&
    !containsInternalAnalyzerLanguage(text) &&
    !/^(?:list|enumerate|rank|order|trace|catalog|distinguish|separate)\b/iu.test(
      text,
    )
  );
}

export function isLightweightRevealedAnswer(value: string): boolean {
  const text = value.trim();
  const sentenceCount = text
    .split(/[.!?]+(?:\s|$)/u)
    .map((sentence) => sentence.trim())
    .filter(Boolean).length;
  return (
    text.length > 0 &&
    reviewWordCount(text) <= MAXIMUM_REVEALED_ANSWER_WORDS &&
    sentenceCount <= 2 &&
    !containsInternalAnalyzerLanguage(text)
  );
}

export function isLightweightCoachingCopy(
  value: string,
  maximumWords: number,
): boolean {
  const text = value.trim();
  return (
    text.length > 0 &&
    reviewWordCount(text) <= maximumWords &&
    !containsInternalAnalyzerLanguage(text)
  );
}

export function simpleConceptExplanation(concept: string): string {
  const normalized = concept.trim().replace(/[.!?]+$/u, "");
  const safeConcept = isLightweightReviewConcept(normalized)
    ? normalized
    : "the main behavior introduced by this change";
  return `The main idea is that ${safeConcept}. Check the cited code, then explain that behavior in your own words.`;
}
