/** Beat on a held-open stream until its age limit ends it. Returns the stop, for a stream that ends sooner. */
export function keepStreamAlive({
  beat,
  beatEveryMs,
  retire,
  retireAfterMs,
}: {
  beat: () => void;
  beatEveryMs: number;
  retire: () => void;
  retireAfterMs: number;
}): () => void {
  const heartbeat = setInterval(beat, beatEveryMs);
  const retirement = setTimeout(retire, retireAfterMs);
  return () => {
    clearInterval(heartbeat);
    clearTimeout(retirement);
  };
}
