export function remoteOpponent(baseUrl, token) {
  const url = new URL(baseUrl);
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Opponent must use HTTP(S)');
  if (url.pathname === '/') url.pathname = '/v1/move';
  return async request => {
    for (let attempt = 0; ; attempt++) {
      try {
        const response = await fetch(url, {
          method: 'POST',
          redirect: 'error',
          headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
          body: JSON.stringify(request),
          signal: AbortSignal.timeout(request.moveTimeoutMs + 1000),
        });
        if (response.ok) return response.json();
        await response.body?.cancel();
        if (response.status < 500 || attempt > 0) throw new Error(`${url.host} returned HTTP ${response.status}`);
      } catch (error) {
        if (attempt > 0 || !['TimeoutError', 'TypeError'].includes(error.name)) throw error;
      }
    }
  };
}
