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
