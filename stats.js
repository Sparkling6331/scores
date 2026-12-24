// stats.js — derive statistics from db.matches
// All functions take the db and return plain data (no DOM).

export function totalsOfMatch(match) {
  const totals = {};
  for (const r of match.rounds) {
    for (const [pid, sc] of Object.entries(r.scores)) {
      if (sc == null) continue;
      totals[pid] = (totals[pid] || 0) + Number(sc);
    }
  }
  return totals;
}

export function winnersOfMatch(match, game) {
  const totals = totalsOfMatch(match);
  const ids = match.playerIds.filter(p => p in totals);
  if (!ids.length) return [];
  const vals = ids.map(p => totals[p]);
  const best = game.scoreDir === 'low' ? Math.min(...vals) : Math.max(...vals);
  return ids.filter(p => totals[p] === best);
}

function withinPeriod(iso, days) {
  if (!days || days === 'all') return true;
  const t = new Date(iso).getTime();
  return (Date.now() - t) <= days * 86400000;
}

export function filteredMatches(db, { gameId, periodDays } = {}) {
  return db.matches.filter(m => {
    if (m.status !== 'finished') return false;
    if (gameId && m.gameId !== gameId) return false;
    if (periodDays && !withinPeriod(m.endedAt || m.startedAt, periodDays)) return false;
    return true;
  });
}

export function playerKpis(db, { gameId, periodDays } = {}) {
  const games = Object.fromEntries(db.games.map(g => [g.id, g]));
  const matches = filteredMatches(db, { gameId, periodDays });
  const stats = {}; // pid -> { played, wins, sumTotal, best, worst, history: [{date, total, won, gameId}] }

  for (const m of matches) {
    const game = games[m.gameId]; if (!game) continue;
    const totals = totalsOfMatch(m);
    const winners = winnersOfMatch(m, game);
    for (const pid of m.playerIds) {
      if (!(pid in totals)) continue;
      const t = totals[pid];
      const s = stats[pid] || (stats[pid] = {
        played: 0, wins: 0, sumTotal: 0, best: null, worst: null, history: [], byGame: {},
      });
      s.played++;
      const won = winners.includes(pid);
      if (won) s.wins++;
      s.sumTotal += t;
      const better = game.scoreDir === 'low' ? (s.best == null || t < s.best) : (s.best == null || t > s.best);
      const worse  = game.scoreDir === 'low' ? (s.worst == null || t > s.worst) : (s.worst == null || t < s.worst);
      if (better) s.best = t;
      if (worse)  s.worst = t;
      s.history.push({ date: m.endedAt || m.startedAt, total: t, won, gameId: m.gameId });
      const bg = s.byGame[m.gameId] || (s.byGame[m.gameId] = { played: 0, wins: 0 });
      bg.played++; if (won) bg.wins++;
    }
  }
  for (const s of Object.values(stats)) {
    s.avg = s.played ? s.sumTotal / s.played : 0;
    s.winRate = s.played ? s.wins / s.played : 0;
    s.history.sort((a, b) => a.date.localeCompare(b.date));
  }
  return stats;
}

export function podium(db, gameId, periodDays) {
  // Top 3 winners by # of wins for a given game
  const stats = playerKpis(db, { gameId, periodDays });
  const arr = Object.entries(stats).map(([pid, s]) => ({ pid, wins: s.wins, played: s.played, rate: s.winRate }));
  arr.sort((a, b) => b.wins - a.wins || b.rate - a.rate || b.played - a.played);
  return arr.slice(0, 3);
}

export function headToHead(db, { gameId, periodDays } = {}) {
  // pid -> pid -> { wins, ties, losses, played }
  const games = Object.fromEntries(db.games.map(g => [g.id, g]));
  const matches = filteredMatches(db, { gameId, periodDays });
  const h2h = {};
  function ensure(a, b) {
    h2h[a] = h2h[a] || {};
    h2h[a][b] = h2h[a][b] || { wins: 0, ties: 0, losses: 0, played: 0 };
    return h2h[a][b];
  }
  for (const m of matches) {
    const game = games[m.gameId]; if (!game) continue;
    const totals = totalsOfMatch(m);
    const players = m.playerIds.filter(p => p in totals);
    for (let i = 0; i < players.length; i++) {
      for (let j = i + 1; j < players.length; j++) {
        const a = players[i], b = players[j];
        const ta = totals[a], tb = totals[b];
        const ea = ensure(a, b), eb = ensure(b, a);
        ea.played++; eb.played++;
        if (ta === tb) { ea.ties++; eb.ties++; }
        else if ((game.scoreDir === 'low' && ta < tb) || (game.scoreDir === 'high' && ta > tb)) {
          ea.wins++; eb.losses++;
        } else { ea.losses++; eb.wins++; }
      }
    }
  }
  return h2h;
}

export function evolution(db, pid, { gameId, periodDays } = {}, bucketDays = 30) {
  // Returns [{ bucket: Date(iso), avgTotal, wins, played, rate }] over time
  const matches = filteredMatches(db, { gameId, periodDays }).filter(m => m.playerIds.includes(pid));
  const games = Object.fromEntries(db.games.map(g => [g.id, g]));
  const points = [];
  for (const m of matches) {
    const totals = totalsOfMatch(m);
    if (!(pid in totals)) continue;
    const game = games[m.gameId];
    const winners = winnersOfMatch(m, game);
    points.push({
      date: m.endedAt || m.startedAt,
      total: totals[pid],
      won: winners.includes(pid),
    });
  }
  points.sort((a, b) => a.date.localeCompare(b.date));
  return points;
}

// Fun end-of-match awards derived purely from round scores (up to 3 distinct awards).
export function matchAwards(match, game) {
  if (!match?.rounds?.length || !game) return [];
  const rounds = [...match.rounds].sort((a, b) => a.n - b.n);
  if (rounds.length < 2) return [];
  const awards = [];
  const low = game.scoreDir === 'low';
  const winners = winnersOfMatch(match, game);

  // 1. Comeback: winner was NOT leading at midpoint
  const midCount = Math.floor(rounds.length / 2);
  if (winners.length === 1 && midCount >= 1) {
    const midTotals = totalsOfMatch({ ...match, rounds: rounds.slice(0, midCount) });
    const midIds = match.playerIds.filter(p => p in midTotals);
    if (midIds.length >= 2) {
      const midBest = low ? Math.min(...midIds.map(p => midTotals[p])) : Math.max(...midIds.map(p => midTotals[p]));
      const winId = winners[0];
      if (winId in midTotals && midTotals[winId] !== midBest) {
        const deficit = Number(Math.abs(midTotals[winId] - midBest).toFixed(8));
        awards.push({ type: 'comeback', pid: winId, value: deficit });
      }
    }
  }

  // Per-player round score arrays
  const byPlayer = {};
  for (const pid of match.playerIds) {
    const vals = rounds.map(r => r.scores[pid]).filter(v => v != null).map(Number);
    if (vals.length >= 2) byPlayer[pid] = vals;
  }
  const active = Object.entries(byPlayer);

  // 2. Peak round (single best round score)
  let best = null;
  for (const r of rounds) {
    for (const [pid, sc] of Object.entries(r.scores)) {
      if (sc == null) continue;
      const v = Number(sc);
      if (!best || (low ? v < best.value : v > best.value)) {
        best = { pid, value: v, roundN: r.n };
      }
    }
  }
  if (best) awards.push({ type: 'peak', pid: best.pid, value: best.value, roundN: best.roundN });

  // 3. Metronome (most consistent across >= 3 rounds) & Rollercoaster (wildest swings)
  if (active.length >= 2) {
    const spreads = active.map(([pid, vals]) => {
      const span = Math.max(...vals) - Math.min(...vals);
      const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
      const sd = Math.sqrt(vals.reduce((a, b) => a + (b - mean) ** 2, 0) / vals.length);
      return { pid, span, sd, count: vals.length };
    });
    const maxSpan = [...spreads].sort((a, b) => b.span - a.span || b.sd - a.sd)[0];
    const minSd = [...spreads].filter(x => x.count >= 3).sort((a, b) => a.sd - b.sd || a.span - b.span)[0];
    if (minSd && maxSpan && maxSpan.span > minSd.span && !awards.some(a => a.pid === minSd.pid)) {
      awards.push({ type: 'steady', pid: minSd.pid, value: Number(minSd.span.toFixed(1)) });
    } else if (maxSpan && maxSpan.span > 0 && awards.length < 3) {
      awards.push({ type: 'rollercoaster', pid: maxSpan.pid, value: Number(maxSpan.span.toFixed(1)) });
    }
  }

  return awards.slice(0, 3);
}

// Check if a round in `match` sets a new best-round record for this game across prior matches.
export function roundRecordBreak(db, match, game, roundN) {
  if (!db || !match || !game) return null;
  const round = match.rounds.find(r => r.n === roundN);
  if (!round) return null;
  const low = game.scoreDir === 'low';
  let prevBest = null;
  for (const m of db.matches) {
    if (m.gameId !== game.id || m.id === match.id || m.status !== 'finished') continue;
    for (const r of m.rounds) {
      for (const sc of Object.values(r.scores)) {
        if (sc == null) continue;
        const v = Number(sc);
        if (prevBest === null || (low ? v < prevBest : v > prevBest)) prevBest = v;
      }
    }
  }
  if (prevBest === null) return null;
  let broken = null;
  for (const [pid, sc] of Object.entries(round.scores)) {
    if (sc == null) continue;
    const v = Number(sc);
    if (low ? v < prevBest : v > prevBest) {
      if (!broken || (low ? v < broken.score : v > broken.score)) broken = { pid, score: v, prevBest };
    }
  }
  return broken;
}

// Check if a finished match breaks the all-time best match total for this game.
export function matchRecordBreak(db, match, game) {
  if (!db || !match || !game || match.status !== 'finished') return null;
  const low = game.scoreDir === 'low';
  let prevBest = null;
  for (const m of db.matches) {
    if (m.gameId !== game.id || m.id === match.id || m.status !== 'finished') continue;
    for (const total of Object.values(totalsOfMatch(m))) {
      if (prevBest === null || (low ? total < prevBest : total > prevBest)) prevBest = total;
    }
  }
  if (prevBest === null) return null;
  const totals = totalsOfMatch(match);
  let broken = null;
  for (const [pid, total] of Object.entries(totals)) {
    if (low ? total < prevBest : total > prevBest) {
      if (!broken || (low ? total < broken.total : total > broken.total)) broken = { pid, total, prevBest };
    }
  }
  return broken;
}

// Compute active win streaks, best streaks, and top rivalries over filtered finished matches.
export function streaksAndRivals(db, filt = {}) {
  const games = Object.fromEntries(db.games.map(g => [g.id, g]));
  const matches = filteredMatches(db, filt)
    .slice()
    .sort((a, b) => (a.endedAt || a.startedAt).localeCompare(b.endedAt || b.startedAt));
  const current = {};
  const best = {};
  for (const m of matches) {
    const game = games[m.gameId];
    if (!game) continue;
    const totals = totalsOfMatch(m);
    const winners = winnersOfMatch(m, game);
    for (const pid of m.playerIds) {
      if (!(pid in totals)) continue;
      if (winners.includes(pid)) {
        current[pid] = (current[pid] || 0) + 1;
        best[pid] = Math.max(best[pid] || 0, current[pid]);
      } else {
        current[pid] = 0;
      }
    }
  }
  const h2h = headToHead(db, filt);
  const rivalries = [];
  const seen = new Set();
  for (const [a, vs] of Object.entries(h2h)) {
    for (const [b, rec] of Object.entries(vs)) {
      const key = [a, b].sort().join(':');
      if (seen.has(key) || rec.played < 3) continue;
      seen.add(key);
      const diff = Math.abs(rec.wins - rec.losses);
      rivalries.push({
        a: rec.wins >= rec.losses ? a : b,
        b: rec.wins >= rec.losses ? b : a,
        winsA: Math.max(rec.wins, rec.losses),
        winsB: Math.min(rec.wins, rec.losses),
        ties: rec.ties,
        played: rec.played,
        tight: diff <= 1,
      });
    }
  }
  rivalries.sort((x, y) => y.played - x.played || Number(y.tight) - Number(x.tight));
  return { current, best, rivalries: rivalries.slice(0, 3) };
}
