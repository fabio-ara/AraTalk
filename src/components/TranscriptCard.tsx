import { IonIcon } from "@ionic/react";
import { languageOutline, micOutline } from "ionicons/icons";

type TranscriptCardState = "stable" | "reviewing" | "live" | "plain";

type TranscriptCardProps = {
  sourceText: string;
  translatedText?: string;
  state?: TranscriptCardState;
  liveMode?: "rascunho" | "revisando" | "estavel";
  metaLabel?: string;
};

const stateLabels: Record<TranscriptCardState, string> = {
  stable: "Consolidado",
  reviewing: "Em revisão",
  live: "Ao vivo",
  plain: ""
};

export function TranscriptCard({
  sourceText,
  translatedText,
  state = "plain",
  liveMode = "rascunho",
  metaLabel
}: TranscriptCardProps) {
  const stateClass = state === "plain" ? "" : state;
  const modeClass = state === "live" ? `mode-${liveMode}` : "";
  const label = stateLabels[state];

  return (
    <article
      className={`entry-card ${stateClass} ${modeClass}`.trim()}
      data-state={state}
      aria-label={label || "Trecho transcrito"}
    >
      {(label || metaLabel) && (
        <div className="entry-meta">
          {label && (
            <span className={`entry-chip ${stateClass}`} aria-label={label} title={label} />
          )}
          {metaLabel && (
            <span className="entry-time" aria-label={metaLabel} title={metaLabel}>
              {metaLabel}
            </span>
          )}
        </div>
      )}

      <div className="entry-lane source-lane">
        <span className="lane-label lane-source" aria-label="Original" title="Original">
          <IonIcon icon={micOutline} />
        </span>
        <p className="entry-source" tabIndex={0}>
          {sourceText || "…"}
        </p>
      </div>

      {translatedText && (
        <div className="entry-lane target-lane">
          <span className="lane-label lane-target" aria-label="Tradução" title="Tradução">
            <IonIcon icon={languageOutline} />
          </span>
          <p className="entry-target" tabIndex={0}>
            {translatedText}
          </p>
        </div>
      )}
    </article>
  );
}
