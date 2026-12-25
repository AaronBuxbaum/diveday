import { useEffect, useEffectEvent } from "react";

/**
 * Asks whenever `question` changes and hands over only the newest question's answer: one that lands
 * after its question was replaced, or after the asker is gone, is dropped. A null question asks nothing.
 */
export function useNewestAnswer<Answer>({
  question,
  ask,
  onAnswer,
  onFailure,
}: {
  question: string | null;
  ask: () => Promise<Answer>;
  onAnswer: (answer: Answer) => void;
  onFailure?: () => void;
}) {
  const askNow = useEffectEvent(ask);
  const answered = useEffectEvent(onAnswer);
  const failed = useEffectEvent(() => onFailure?.());
  useEffect(() => {
    if (question === null) return;
    let newest = true;
    void askNow().then(
      (answer) => {
        if (newest) answered(answer);
      },
      () => {
        if (newest) failed();
      },
    );
    return () => {
      newest = false;
    };
  }, [question]);
}
