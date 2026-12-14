(() => {
  if (location.origin !== 'https://gemini.google.com' || !/^\/(?:u\/\d+\/)?usage\/?$/.test(location.pathname)) {
    return null;
  }

  const labels = [...document.querySelectorAll('[aria-label]')]
    .map((element) => element.getAttribute('aria-label'))
    .filter((label) => /^Google (?:账号|帐号|帳號|Account)\s*[:：]/i.test(label));
  const emails = new Set(labels.flatMap((label) => label.match(/[\w.+%-]+@[\w.-]+\.[a-z]{2,}/gi) || [])
    .map((email) => email.toLowerCase()));
  if (emails.size !== 1) return null;

  const now = new Date();
  const cards = [...document.querySelectorAll('li')].map((element) =>
    element.innerText?.split('\n').map((line) => line.trim()).filter(Boolean) ?? []);

  function readWindow(names) {
    const matches = cards.filter((lines) => lines.some((line) => names.test(line)));
    if (matches.length !== 1) return null;
    const lines = matches[0];
    const used = lines.map((line) => line.match(/^(?:已使用\s*(\d+(?:[.,]\d+)?)\s*[%％]|(\d+(?:[.,]\d+)?)\s*%\s+used|used\s+(\d+(?:[.,]\d+)?)\s*%)$/i))
      .filter(Boolean);
    if (used.length !== 1) return null;
    const pct = Number(used[0].slice(1).find(Boolean).replace(',', '.'));
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) return null;

    const resetLabel = lines.find((line) => /^(?:重[置設]時間|重置时间|resets?\b)/i.test(line)) ?? '';
    const clock = resetLabel.replace(/^(?:重[置設]時間|重置时间|resets?\s*(?:at)?)[\s:：]*/i, '')
      .match(/^(?:(\d{1,2})月\s*(\d{1,2})日\s*)?(\d{1,2}):(\d{2})(?:\s*([ap])\.?m\.?)?$/i);
    let resetsAt = null;
    if (clock) {
      const month = clock[1] ? Number(clock[1]) - 1 : now.getMonth();
      const day = clock[2] ? Number(clock[2]) : now.getDate();
      let hours = Number(clock[3]);
      const minutes = Number(clock[4]);
      if (clock[5]) hours = (hours % 12) + (clock[5].toLowerCase() === 'p' ? 12 : 0);
      const next = new Date(now.getFullYear(), month, day, hours, minutes);
      if (hours < 24 && minutes < 60 && next.getMonth() === month && next.getDate() === day) {
        if (next.getTime() + 60_000 < now.getTime()) {
          if (!clock[1]) next.setDate(next.getDate() + 1);
          else if (now.getMonth() === 11 && month === 0) next.setFullYear(next.getFullYear() + 1);
        }
        if (next.getTime() + 60_000 >= now.getTime() && next.getTime() - now.getTime() <= 8 * 86_400_000) {
          resetsAt = next.toISOString();
        }
      }
    }
    return { remainingPct: 100 - pct, resetsAt, resetLabel };
  }

  const session = readWindow(/^(?:当前用量|目前用量|目前的用量|Current usage)$/i);
  const weekly = readWindow(/^(?:每周限额|週用量上限|每週用量上限|每週限額|Weekly limit)$/i);
  if (!session || !weekly) return null;
  return { email: [...emails][0], capturedAt: now.toISOString(), session, weekly };
})()
