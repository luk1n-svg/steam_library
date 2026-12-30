export async function runWishlistEstimateRefresh(games, handlers = {}) {
  const {
    onProgress,
    onGameUpdated,
    concurrency = 2,
    delayMs = 450,
    signal,
  } = handlers;

  const queue = Array.isArray(games) ? [...games] : [];
  const total = queue.length;
  let done = 0;

  const stats = {
    total,
    updated: 0,
    skipped: 0,
    failed: 0,
  };

  async function worker() {
    while (queue.length > 0) {
      if (signal?.aborted) break;
      const game = queue.shift();
      if (!game) break;

      onProgress?.({ done, total, game, status: 'running' });

      try {
        const res = await fetch('/api/estimate-platinum', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            gameName: game.name,
            appId: game.app_id,
          }),
          signal,
        });

        const data = await res.json();
        if (!res.ok || data?.error) {
          stats.failed += 1;
        } else if (typeof data.hours === 'number' && data.hours > 0) {
          stats.updated += 1;
          await onGameUpdated?.(game, data);
        } else {
          stats.skipped += 1;
        }
      } catch (err) {
        if (signal?.aborted) break;
        stats.failed += 1;
      } finally {
        done += 1;
        onProgress?.({ done, total, game, status: 'done' });
      }

      if (delayMs > 0 && queue.length > 0 && !signal?.aborted) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
  }

  const workersCount = Math.min(Math.max(1, concurrency), Math.max(1, total));
  await Promise.all(Array.from({ length: workersCount }, worker));
  return stats;
}
