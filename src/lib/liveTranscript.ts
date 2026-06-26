export function sanitizeText(text: string) {
  return text
    .replace(/\s+/g, " ")
    .replace(/\s+([,.!?;:])/g, "$1")
    .trim();
}

export function collapseAdjacentWordRepeats(text: string) {
  const sanitized = sanitizeText(text);
  if (!sanitized) {
    return "";
  }

  const tokens = sanitized.match(/[\p{L}\p{M}\p{N}'’´`-]+|[^\s]/gu) ?? [];
  const collapsed: string[] = [];
  let previousWord = "";

  for (const token of tokens) {
    const normalizedWord = token
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[’´`]/g, "'")
      .replace(/[^\p{L}\p{N}']/gu, "")
      .trim();

    if (normalizedWord) {
      if (normalizedWord === previousWord) {
        continue;
      }
      previousWord = normalizedWord;
      collapsed.push(token);
      continue;
    }

    collapsed.push(token);
    if (/^[.!?;:,)]$/.test(token)) {
      previousWord = "";
    }
  }

  return sanitizeText(collapsed.join(" "));
}

type TranscriptLike = {
  sourceText: string;
  translatedText?: string;
};

export type CollapsedTranscriptState = {
  draft: string;
  lines: string[];
};

type Token = {
  text: string;
  norm: string;
};

function normalizeToken(text: string) {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[’´`]/g, "'")
    .replace(/[^\p{L}\p{N}']/gu, "")
    .trim();
}

function tokenize(text: string) {
  const parts = sanitizeText(text).match(/[\p{L}\p{M}\p{N}'’´`-]+|[^\s]/gu) ?? [];
  return parts.map((part) => ({
    text: part,
    norm: normalizeToken(part)
  })) satisfies Token[];
}

function wordIndexes(tokens: Token[]) {
  const indexes: number[] = [];
  tokens.forEach((token, index) => {
    if (token.norm) {
      indexes.push(index);
    }
  });
  return indexes;
}

function untokenize(tokens: Token[]) {
  let text = "";
  for (const token of tokens) {
    if (!text) {
      text = token.text;
    } else if (/^[,.;:!?)]$/.test(token.text)) {
      text += token.text;
    } else {
      text += ` ${token.text}`;
    }
  }
  return sanitizeText(text);
}

function sentenceCase(text: string) {
  const clean = sanitizeText(text)
    .replace(/\((?:crying|music|applause|laughter|silence|noise)\)/gi, "")
    .replace(/[.!?]+$/g, "");
  if (!clean) {
    return "";
  }
  return `${clean.charAt(0).toLocaleUpperCase()}${clean.slice(1)}.`;
}

function removeNoSpeechArtifacts(text: string) {
  return sanitizeText(
    text
      .replace(/\((?:crying|music|applause|laughter|silence|noise)\)/gi, "")
      .replace(/\[(?:crying|music|applause|laughter|silence|noise)\]/gi, "")
  );
}

function mergeOverlap(previous: string, incoming: string) {
  const left = sanitizeText(previous);
  const right = removeNoSpeechArtifacts(incoming);
  if (!left) {
    return collapseAdjacentWordRepeats(right);
  }
  if (!right) {
    return collapseAdjacentWordRepeats(left);
  }

  const leftTokens = tokenize(left);
  const rightTokens = tokenize(right);
  const leftWords = wordIndexes(leftTokens);
  const rightWords = wordIndexes(rightTokens);
  const leftStart = Math.max(0, leftWords.length - 80);

  let best = { length: 0, leftWord: 0, rightWord: 0, score: Number.NEGATIVE_INFINITY };
  for (let leftWord = leftStart; leftWord < leftWords.length; leftWord += 1) {
    for (let rightWord = 0; rightWord < rightWords.length; rightWord += 1) {
      let length = 0;
      while (
        leftWord + length < leftWords.length &&
        rightWord + length < rightWords.length &&
        leftTokens[leftWords[leftWord + length]].norm === rightTokens[rightWords[rightWord + length]].norm
      ) {
        length += 1;
      }

      if (length < 2) {
        continue;
      }

      const distanceFromEnd = leftWords.length - (leftWord + length);
      const score = length * 10 - distanceFromEnd - rightWord;
      if (score > best.score) {
        best = { length, leftWord, rightWord, score };
      }
    }
  }

  if (best.length < 2) {
    return collapseAdjacentWordRepeats(sanitizeText(`${left} ${right}`));
  }

  const leftCut = leftWords[best.leftWord];
  const rightStart = rightWords[best.rightWord];
  return collapseAdjacentWordRepeats(
    untokenize([...leftTokens.slice(0, leftCut), ...rightTokens.slice(rightStart)])
  );
}

function splitSentences(text: string) {
  return (
    sanitizeText(text)
      .match(/[^.!?]+[.!?]+|[^.!?]+$/g)
      ?.map((sentence) => sentenceCase(sentence))
      .filter(Boolean) ?? []
  );
}

function visibleLinesFromDraft(draft: string) {
  return splitSentences(draft).filter((line) => {
    const words = tokenize(line).filter((token) => token.norm);
    return words.length >= 3 || line.length >= 24;
  });
}

export function collapseTranscriptEntries(entries: TranscriptLike[]) {
  const collapsed = entries.reduce(
    (current, entry) => mergeOverlap(current, entry.sourceText),
    ""
  );
  return visibleLinesFromDraft(collapsed);
}

export function mergeTranscriptFragments(previous: string, incoming: string) {
  return mergeOverlap(previous, incoming);
}

export function splitCommittedSentences(text: string) {
  const sanitized = sanitizeText(text);
  if (!sanitized) {
    return {
      committed: [] as string[],
      remainder: ""
    };
  }

  const matches = sanitized.match(/[^.!?]+[.!?]+|[^.!?]+$/g) ?? [];
  const committed: string[] = [];
  let remainder = "";

  for (const match of matches) {
    const sentence = sanitizeText(match);
    if (!sentence) {
      continue;
    }

    if (/[.!?]$/.test(sentence)) {
      committed.push(sentence);
    } else {
      remainder = sentence;
    }
  }

  return { committed, remainder };
}

export function appendCollapsedTranscriptLine(
  current: CollapsedTranscriptState,
  sourceText: string
): CollapsedTranscriptState {
  const draft = mergeOverlap(current.draft, sourceText);
  return {
    draft,
    lines: visibleLinesFromDraft(draft)
  };
}

export function collapseTranscriptState(entries: TranscriptLike[]): CollapsedTranscriptState {
  const draft = entries.reduce((current, entry) => mergeOverlap(current, entry.sourceText), "");
  return {
    draft,
    lines: visibleLinesFromDraft(draft)
  };
}
