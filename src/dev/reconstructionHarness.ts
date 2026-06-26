import { DelayedBilingualReconstructor } from "../lib/reconstruction";
import type { ReconstructionRequest } from "../types/transcription";

type Scenario = {
  name: string;
  sourceLanguage: string;
  targetLanguage: string;
  blocks: Array<{
    sourceText: string;
    translatedText: string;
  }>;
  assertions: (lines: Array<{ sourceText: string; translatedText: string }>) => void;
  progressiveAssertions?: (
    snapshots: Array<{
      committed: Array<{ sourceText: string; translatedText: string }>;
      active: { sourceText: string; translatedText: string } | null;
    }>
  ) => void;
};

function makeRequest(
  sessionId: string,
  sourceLanguage: string,
  targetLanguage: string,
  index: number,
  block: { sourceText: string; translatedText: string }
): ReconstructionRequest {
  return {
    sessionId,
    provider: "speechmatics",
    sourceLanguage,
    targetLanguage,
    sourceText: block.sourceText,
    translatedText: block.translatedText,
    startMs: index * 1000,
    endMs: index * 1000 + 900,
    isFinal: true,
    requestedAt: Date.now() + index
  };
}

function assert(condition: unknown, message: string) {
  if (!condition) {
    throw new Error(message);
  }
}

const scenarios: Scenario[] = [
  {
    name: "ingles_limpo_sem_fragmentos_soltos",
    sourceLanguage: "en",
    targetLanguage: "pt",
    blocks: [
      {
        sourceText: "This is an audio check.",
        translatedText: "Esta e uma verificacao de audio."
      },
      {
        sourceText: "If you can hear this message.",
        translatedText: "Se voce pode ouvir esta mensagem."
      },
      {
        sourceText: "Please proceed to the task.",
        translatedText: "Por favor, prossiga para a tarefa."
      }
    ],
    assertions: (lines) => {
      assert(lines.length === 3, `esperava 3 linhas, veio ${lines.length}`);
      assert(
        lines.every((line) => line.sourceText.endsWith(".") && line.translatedText.endsWith(".")),
        "todas as linhas devem terminar com ponto"
      );
    }
  },
  {
    name: "pt_en_absorve_fillers_fracos",
    sourceLanguage: "pt",
    targetLanguage: "en",
    blocks: [
      {
        sourceText: "Engracado pensar que para mim, uma casa ideal.",
        translatedText: "It's funny to think that for me, an ideal home."
      },
      {
        sourceText: "A uns anos.",
        translatedText: "A few years ago."
      },
      {
        sourceText: "Sei la.",
        translatedText: ""
      },
      {
        sourceText: "Uns dez anos ou mais.",
        translatedText: "Ten years or more."
      },
      {
        sourceText: "Teria sido uma casa grande ou ao pe da praia.",
        translatedText: "It would have been a big house or by the beach."
      },
      {
        sourceText: "Uma coisa assim.",
        translatedText: "Something like that."
      }
    ],
    assertions: (lines) => {
      assert(lines.length < 6, `nao deveria materializar todos os 6 blocos brutos; veio ${lines.length}`);
      assert(
        !lines.some((line) => line.sourceText.trim() === "Sei la."),
        'nao deveria sobrar "Sei la." como linha isolada'
      );
      assert(
        !lines.some((line) => line.sourceText.trim() === "Uma coisa assim."),
        'nao deveria sobrar "Uma coisa assim." como linha isolada'
      );
      assert(
        lines.every((line) => Boolean(line.sourceText) && Boolean(line.translatedText)),
        "cada linha bilingue consolidada deve manter origem e traducao"
      );
    },
    progressiveAssertions: (snapshots) => {
      const lastSnapshot = snapshots[snapshots.length - 1];
      assert(lastSnapshot !== undefined, "deveria haver snapshot final");
      assert(
        lastSnapshot.active !== null,
        "antes do flush final, a ultima linha deve continuar em revisao"
      );
      assert(
        !lastSnapshot.committed.some((line) =>
          line.sourceText.includes("Uma coisa assim.")
        ),
        "a ultima cauda nao deveria ter descido cedo demais para o historico"
      );
    }
  }
];

function runScenario(scenario: Scenario) {
  const reconstructor = new DelayedBilingualReconstructor();
  const sessionId = `scenario-${scenario.name}`;
  const snapshots: Array<{
    committed: Array<{ sourceText: string; translatedText: string }>;
    active: { sourceText: string; translatedText: string } | null;
  }> = [];

  scenario.blocks.forEach((block, index) => {
    const response = reconstructor.ingest(
      makeRequest(sessionId, scenario.sourceLanguage, scenario.targetLanguage, index, block)
    );
    snapshots.push({
      committed: response.committedLines,
      active: response.activeLine
        ? {
            sourceText: response.activeLine.sourceText,
            translatedText: response.activeLine.translatedText
          }
        : null
    });
  });

  scenario.progressiveAssertions?.(snapshots);

  const finalized = reconstructor.finalize({
    sessionId,
    provider: "speechmatics",
    sourceLanguage: scenario.sourceLanguage,
    targetLanguage: scenario.targetLanguage
  });

  scenario.assertions(finalized.response.committedLines);
  return finalized.response.committedLines;
}

for (const scenario of scenarios) {
  const result = runScenario(scenario);
  console.log(`OK ${scenario.name}`);
  result.forEach((line, index) => {
    console.log(`${index + 1}. ${line.sourceText}`);
    console.log(`   -> ${line.translatedText}`);
  });
}
