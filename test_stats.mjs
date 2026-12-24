// Smoke test script (Node.js). Optional, peut être supprimé.
// Usage: `node test_stats.mjs` depuis ce dossier.
import * as stats from './stats.js';
import { readFileSync } from 'node:fs';
const db = JSON.parse(readFileSync('./seed.json', 'utf-8'));
const players = Object.fromEntries(db.players.map(p => [p.id, p.name]));
const k = stats.playerKpis(db, {});
const rows = Object.entries(k).map(([pid, s]) => ({
  name: players[pid], played: s.played, wins: s.wins,
  rate: (s.winRate * 100).toFixed(0) + '%', avg: s.avg.toFixed(1),
}));
rows.sort((a, b) => b.wins - a.wins);
console.table(rows);


import assert from 'node:assert/strict';
const match = {
  status: 'finished', gameId: 'game', playerIds: ['a', 'b', 'c'],
  rounds: [{ scores: { a: 10, b: 0 } }, { scores: { a: -10, b: 0 } }],
};
assert.deepEqual(stats.totalsOfMatch(match), { a: 0, b: 0 });
assert.deepEqual(stats.winnersOfMatch(match, { scoreDir: 'low' }), ['a', 'b']);
match.rounds.push({ scores: { a: -1, b: 5 } });
assert.deepEqual(stats.winnersOfMatch(match, { scoreDir: 'low' }), ['a']);
assert.deepEqual(stats.winnersOfMatch(match, { scoreDir: 'high' }), ['b']);
const games = [{ id: 'game', scoreDir: 'low' }];
const matches = [match, { ...match, status: 'ongoing' }];
assert.equal(stats.filteredMatches({ games, matches }).length, 1);
assert.deepEqual(stats.headToHead({ games, matches }).a.b, { wins: 1, ties: 0, losses: 0, played: 1 });

// Awards: comeback + peak + steady/rollercoaster
const comebackMatch = {
  id: 'm1', status: 'finished', gameId: 'game', playerIds: ['a', 'b'],
  startedAt: '2026-01-01T10:00:00Z', endedAt: '2026-01-01T11:00:00Z',
  rounds: [
    { n: 1, scores: { a: 20, b: 2 } },
    { n: 2, scores: { a: 15, b: 3 } },
    { n: 3, scores: { a: -5, b: 25 } },
    { n: 4, scores: { a: 0, b: 20 } },
  ],
};
const awards = stats.matchAwards(comebackMatch, games[0]);
assert.ok(awards.some(a => a.type === 'comeback' && a.pid === 'a'));
assert.ok(awards.some(a => a.type === 'peak' && a.pid === 'a' && a.value === -5));

// Record breaks & streaks
const prevMatch = {
  id: 'm0', status: 'finished', gameId: 'game', playerIds: ['a', 'b'],
  startedAt: '2025-12-30T10:00:00Z', endedAt: '2025-12-30T11:00:00Z',
  rounds: [{ n: 1, scores: { a: 10, b: 30 } }, { n: 2, scores: { a: 25, b: 20 } }],
};
const testDb = { games, matches: [prevMatch, comebackMatch] };
assert.deepEqual(stats.roundRecordBreak(testDb, comebackMatch, games[0], 3), { pid: 'a', score: -5, prevBest: 10 });
assert.deepEqual(stats.matchRecordBreak(testDb, comebackMatch, games[0]), { pid: 'a', total: 30, prevBest: 35 });
const sr = stats.streaksAndRivals(testDb);
assert.equal(sr.current.a, 2);
assert.equal(sr.best.a, 2);
console.log('Stats tests: OK');
