import type {
  EngineId,
  ReconstructionLine,
  ReconstructionRequest,
  ReconstructionResponse
} from "../types/transcription";

export type TranscriptBlock = {
  sourceText: string;
  translatedText: string;
  startMs: number;
  endMs: number;
};

type SessionState = {
  finalBlocks: TranscriptBlock[];
};

export function sanitizeReconstructionText(text: string) {
  return text
    .replace(/\s+/g, " ")
    .replace(/\s+([,.!?;:])/g, "$1")
    .trim();
}

function normalizeText(text: string) {
  return sanitizeReconstructionText(text)
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[’´`]/g, "'")
    .replace(/[^\p{L}\p{N}\s']/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function sameNormalized(left: string, right: string) {
  return normalizeText(left) === normalizeText(right);
}

function isLikelyContained(container: string, candidate: string) {
  const normalizedContainer = ` ${normalizeText(container)} `;
  const normalizedCandidate = normalizeText(candidate);
  return normalizedCandidate.length > 0 && normalizedContainer.includes(` ${normalizedCandidate} `);
}

function normalizeToken(text: string) {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[’´`]/g, "'")
    .replace(/[^\p{L}\p{N}']/gu, "")
    .trim();
}

type TextToken = {
  text: string;
  norm: string;
};

type WordToken = {
  norm: string;
  textIndex: number;
};

function tokenizeText(text: string) {
  const tokens = sanitizeReconstructionText(text).match(/[\p{L}\p{M}\p{N}'’´`-]+|[^\s]/gu) ?? [];
  return tokens.map((token) => ({
    text: token,
    norm: normalizeToken(token)
  })) satisfies TextToken[];
}

function getWordTokens(tokens: TextToken[]) {
  const words: WordToken[] = [];
  tokens.forEach((token, textIndex) => {
    if (token.norm) {
      words.push({ norm: token.norm, textIndex });
    }
  });
  return words;
}

function untokenize(tokens: TextToken[]) {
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
  return sanitizeReconstructionText(text);
}

export function mergeByLocalAgreement(previous: string, incoming: string) {
  const cleanPrevious = sanitizeReconstructionText(previous);
  const cleanIncoming = sanitizeReconstructionText(incoming);

  if (!cleanPrevious) {
    return cleanIncoming;
  }
  if (!cleanIncoming) {
    return cleanPrevious;
  }
  if (sameNormalized(cleanPrevious, cleanIncoming)) {
    return cleanIncoming.length >= cleanPrevious.length ? cleanIncoming : cleanPrevious;
  }
  if (isLikelyContained(cleanPrevious, cleanIncoming)) {
    return cleanPrevious;
  }
  if (isLikelyContained(cleanIncoming, cleanPrevious)) {
    return cleanIncoming;
  }

  const previousTokens = tokenizeText(cleanPrevious);
  const incomingTokens = tokenizeText(cleanIncoming);
  const previousWords = getWordTokens(previousTokens);
  const incomingWords = getWordTokens(incomingTokens);
  const previousOffset = Math.max(0, previousWords.length - 80);
  const previousTail = previousWords.slice(previousOffset);

  let best = {
    length: 0,
    previousWordIndex: 0,
    incomingWordIndex: 0,
    score: Number.NEGATIVE_INFINITY
  };

  for (let left = 0; left < previousTail.length; left += 1) {
    for (let right = 0; right < incomingWords.length; right += 1) {
      let length = 0;
      while (
        left + length < previousTail.length &&
        right + length < incomingWords.length &&
        previousTail[left + length].norm === incomingWords[right + length].norm
      ) {
        length += 1;
      }

      if (length < 2) {
        continue;
      }

      const absolutePrevious = previousOffset + left;
      const distanceFromTail = previousWords.length - (absolutePrevious + length);
      const score = length * 10 - distanceFromTail - right;
      if (score > best.score) {
        best = {
          length,
          previousWordIndex: absolutePrevious,
          incomingWordIndex: right,
          score
        };
      }
    }
  }

  if (best.length >= 2) {
    const incomingOverlapEndWord = best.incomingWordIndex + best.length - 1;
    const incomingOverlapEndToken = incomingWords[incomingOverlapEndWord]?.textIndex ?? 0;
    const tokenAfterIncomingOverlap = incomingTokens[incomingOverlapEndToken + 1]?.text ?? "";

    if (
      best.incomingWordIndex === 0 &&
      best.previousWordIndex > 0 &&
      /^[.!?]$/.test(tokenAfterIncomingOverlap)
    ) {
      const incomingSuffixStart = incomingOverlapEndToken + 2;
      return untokenize([...previousTokens, ...incomingTokens.slice(incomingSuffixStart)]);
    }

    const previousCut = previousWords[best.previousWordIndex].textIndex;
    const incomingStart = incomingWords[best.incomingWordIndex].textIndex;
    return untokenize([...previousTokens.slice(0, previousCut), ...incomingTokens.slice(incomingStart)]);
  }

  return sanitizeReconstructionText(`${cleanPrevious} ${cleanIncoming}`);
}

function isClosedSentence(text: string) {
  return /[.!?]["')\]]*$/.test(sanitizeReconstructionText(text));
}

function wordCount(text: string) {
  return tokenizeText(text).filter((token) => token.norm).length;
}

function isWeakStandalone(text: string) {
  const clean = sanitizeReconstructionText(text);
  if (!clean) {
    return true;
  }

  const words = wordCount(clean);
  if (words <= 3) {
    return true;
  }

  if (clean.length < 16 && words <= 4) {
    return true;
  }

  return false;
}

function splitTrailingSentenceFragment(text: string) {
  const clean = sanitizeReconstructionText(text);
  if (!clean) {
    return {
      head: "",
      tail: ""
    };
  }

  const boundary = Math.max(clean.lastIndexOf("."), clean.lastIndexOf("!"), clean.lastIndexOf("?"));
  if (boundary < 0 || boundary >= clean.length - 1) {
    return {
      head: "",
      tail: clean
    };
  }

  return {
    head: sanitizeReconstructionText(clean.slice(0, boundary + 1)),
    tail: sanitizeReconstructionText(clean.slice(boundary + 1))
  };
}

function shouldMergeBoundary(previous: ReconstructionLine, current: ReconstructionLine) {
  const previousSource = splitTrailingSentenceFragment(previous.sourceText);
  const previousTarget = splitTrailingSentenceFragment(previous.translatedText);
  const sourceTailWeak = previousSource.tail ? isWeakStandalone(previousSource.tail) : false;
  const targetTailWeak = previousTarget.tail ? isWeakStandalone(previousTarget.tail) : false;
  const currentWeak = isWeakStandalone(current.sourceText);

  return sourceTailWeak || targetTailWeak || currentWeak;
}

function shouldCommitLine(line: ReconstructionLine) {
  const sourceClosed = isClosedSentence(line.sourceText);
  const targetClosed = !line.translatedText || isClosedSentence(line.translatedText);
  const sourceWeak = isWeakStandalone(line.sourceText);
  const targetWeak = line.translatedText ? isWeakStandalone(line.translatedText) : false;
  return sourceClosed && targetClosed && !sourceWeak && !targetWeak;
}

function appendFinalBlock(session: SessionState, request: ReconstructionRequest) {
  const sourceText = sanitizeReconstructionText(request.sourceText);
  const translatedText = sanitizeReconstructionText(request.translatedText);

  if (!sourceText && !translatedText) {
    return;
  }

  const lastBlock = session.finalBlocks[session.finalBlocks.length - 1];
  if (
    lastBlock &&
    sameNormalized(lastBlock.sourceText, sourceText) &&
    sameNormalized(lastBlock.translatedText, translatedText)
  ) {
    return;
  }

  session.finalBlocks.push({
    sourceText,
    translatedText,
    startMs: request.startMs,
    endMs: request.endMs
  });
}

function mergeLine(current: ReconstructionLine | null, block: TranscriptBlock): ReconstructionLine {
  if (!current) {
    return {
      sourceText: sanitizeReconstructionText(block.sourceText),
      translatedText: sanitizeReconstructionText(block.translatedText),
      startMs: block.startMs,
      endMs: block.endMs
    };
  }

  return {
    sourceText: mergeByLocalAgreement(current.sourceText, block.sourceText),
    translatedText: mergeByLocalAgreement(current.translatedText, block.translatedText),
    startMs: current.startMs || block.startMs,
    endMs: Math.max(current.endMs, block.endMs)
  };
}

function postProcessCommittedLines(lines: ReconstructionLine[]) {
  const merged: ReconstructionLine[] = [];

  for (const line of lines) {
    const previous = merged[merged.length - 1];
    const currentIsWeak =
      isWeakStandalone(line.sourceText) ||
      (line.translatedText && isWeakStandalone(line.translatedText));

    if (
      previous &&
      (isWeakStandalone(previous.sourceText) ||
        (previous.translatedText && isWeakStandalone(previous.translatedText)) ||
        currentIsWeak ||
        shouldMergeBoundary(previous, line))
    ) {
      merged[merged.length - 1] = {
        sourceText: mergeByLocalAgreement(previous.sourceText, line.sourceText),
        translatedText: mergeByLocalAgreement(previous.translatedText, line.translatedText),
        startMs: previous.startMs,
        endMs: Math.max(previous.endMs, line.endMs)
      };
      continue;
    }

    merged.push(line);
  }

  return merged;
}

export function buildProjectionFromBlocks(blocks: TranscriptBlock[], flushTail: boolean) {
  const committedLines: ReconstructionLine[] = [];
  let activeLine: ReconstructionLine | null = null;

  blocks.forEach((block, index) => {
    activeLine = mergeLine(activeLine, block);
    const hasLookahead = index < blocks.length - 1;

    if (activeLine && (flushTail || (hasLookahead && shouldCommitLine(activeLine)))) {
      committedLines.push(activeLine);
      activeLine = null;
    }
  });

  return {
    committedLines: postProcessCommittedLines(committedLines),
    activeLine: flushTail ? null : activeLine
  };
}

export class DelayedBilingualReconstructor {
  private sessions = new Map<string, SessionState>();

  reset(sessionId: string) {
    this.sessions.delete(sessionId);
  }

  private getSession(sessionId: string) {
    const existing = this.sessions.get(sessionId);
    if (existing) {
      return existing;
    }

    const created: SessionState = {
      finalBlocks: []
    };
    this.sessions.set(sessionId, created);
    return created;
  }

  ingest(request: ReconstructionRequest): ReconstructionResponse {
    const session = this.getSession(request.sessionId);
    if (request.isFinal) {
      appendFinalBlock(session, request);
    }

    const projection = buildProjectionFromBlocks(session.finalBlocks, false);
    return {
      activeLine: projection.activeLine,
      committedLines: projection.committedLines,
      detectedSourceLanguage: request.sourceLanguage,
      detectedTargetLanguage: request.targetLanguage,
      requestedAt: request.requestedAt
    };
  }

  finalize(args: {
    sessionId: string;
    provider: EngineId;
    sourceLanguage: string;
    targetLanguage: string;
  }) {
    const session = this.getSession(args.sessionId);
    const projection = buildProjectionFromBlocks(session.finalBlocks, true);
    return {
      sessionId: args.sessionId,
      provider: args.provider,
      response: {
        activeLine: null,
        committedLines: projection.committedLines,
        detectedSourceLanguage: args.sourceLanguage,
        detectedTargetLanguage: args.targetLanguage,
        requestedAt: Date.now()
      }
    };
  }
}
