/** The answer, or `late` once `ms` have passed; the work itself keeps running. */
export function answerWithin<T, L>(answer: Promise<T>, ms: number, late: L): Promise<T | L> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(late), ms);
    void answer.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}
