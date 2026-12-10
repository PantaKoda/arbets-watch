// Run with: node --test "tests/web/*.test.mjs"
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  TABS, actionsFor, bytesText, conceptChoices, deadlineText, emptyProfile, isConceptId, linesToList, listToLines, normalizeProfile,
  planLines, profileFileName, profileProblems, retentionProblems, stateLabel, toggleConcept, worktimeBits, worktimeList,
} from '../../src/ArbetsWatch.Web/wwwroot/js/inbox-logic.js';

const NOW = Date.parse('2026-12-10T09:00:00Z');

test('the tabs are the five the server knows', () => {
  assert.deepEqual(TABS.map((t) => t.id), ['review', 'progress', 'applied', 'rejected', 'filtered']);
});

test('actions follow the state and never offer what the server refuses', () => {
  assert.deepEqual(actionsFor({ state: 'new' }), ['prepare', 'skip']);
  assert.deepEqual(actionsFor({ state: 'pending' }), []);
  assert.deepEqual(actionsFor({ state: 'rejected', canUndo: false }), ['prepare']);
  assert.deepEqual(actionsFor({ state: 'approved', docStatus: 'failed' }), ['retry', 'applied', 'skip']);
  assert.deepEqual(actionsFor({ state: 'ready' }), ['applied', 'skip']);
  assert.deepEqual(actionsFor({ state: 'filtered', corrected: false }), ['keep', 'prepare']);
  assert.deepEqual(actionsFor({ state: 'filtered', corrected: true, canUndo: true }), ['prepare', 'undo']);
  assert.deepEqual(actionsFor({ state: 'applied', canUndo: true }), ['undo']);
  assert.equal(stateLabel('duplicate'), 'Repost');
});

test('keyword lines are trimmed, de-duplicated ignoring case, and survive a round trip', () => {
  assert.deepEqual(linesToList(' Lärare \n\nlärare\nFörskola\r\n  '), ['Lärare', 'Förskola']);
  assert.deepEqual(linesToList(listToLines(['a', 'b'])), ['a', 'b']);
  assert.deepEqual(linesToList(undefined), []);
});

test('working hours convert between the page filter bits and the profile list', () => {
  assert.equal(worktimeBits(['full', 'none']), 5);
  assert.deepEqual(worktimeList(5), ['full', 'none']);
  assert.deepEqual(worktimeList(worktimeBits(['part', 'unknown'])), ['part']);
});

test('a stored or imported profile is normalized to the form shape and loses unknown fields', () => {
  const p = normalizeProfile({
    schema: 1,
    places: { municipalities: ['PVZL_BQT_XtL'] },
    occupationFields: { mode: 'keepOnly', concepts: [{ id: 'apaJ_2ja_LuF', label: 'Data/IT' }, { label: 'no id' }], active: true },
    repost: { enabled: false, days: 14 },
    surprise: '<img src=x>',
  });
  assert.equal(p.places.allSweden, false);
  assert.deepEqual(p.places.municipalities, ['PVZL_BQT_XtL']);
  assert.deepEqual(p.occupationFields, { mode: 'keepOnly', concepts: [{ id: 'apaJ_2ja_LuF', label: 'Data/IT' }] });
  assert.equal(p.surprise, undefined);
  assert.deepEqual(p.repost, { enabled: false, days: 14 });
  assert.deepEqual(p.worktime, ['full', 'part', 'none']);
  assert.deepEqual(normalizeProfile('nonsense'), emptyProfile());
  assert.equal(normalizeProfile({ occupationGroups: { mode: 'sometimes' } }).occupationGroups.mode, 'off');
});

test('the form flags what the server would refuse', () => {
  assert.deepEqual(profileProblems(emptyProfile()), []);
  const bad = {
    ...emptyProfile(),
    places: { allSweden: false, regions: [], municipalities: [] },
    worktime: [],
    title: { require: ['x'.repeat(81)], exclude: [] },
    occupationGroups: { mode: 'exclude', concepts: [] },
    repost: { enabled: true, days: 0 },
  };
  const problems = profileProblems(bad).join(' ');
  for (const part of ['place', 'working hours', '80 characters', 'Occupation groups', '1 to 365']) {
    assert.ok(problems.includes(part), part);
  }
});

test('concepts: chosen ones never vanish from the choices, and toggling keeps the observed label', () => {
  const observed = [{ id: 'A', label: 'Alpha', count: 5 }];
  const chosen = [{ id: 'B', label: 'Beta' }];
  assert.deepEqual(conceptChoices(observed, chosen).map((c) => [c.id, c.count]), [['A', 5], ['B', 0]]);
  const rule = toggleConcept({ mode: 'keepOnly', concepts: chosen }, { id: 'A', label: 'Alpha' }, true);
  assert.deepEqual(rule.concepts.map((c) => c.id), ['B', 'A']);
  assert.deepEqual(toggleConcept(rule, { id: 'B' }, false).concepts.map((c) => c.id), ['A']);
  assert.ok(isConceptId('apaJ_2ja_LuF'));
  assert.ok(!isConceptId('x y'));
  assert.ok(!isConceptId('<b>'));
});

test('deadlines read as days left and flag the urgent ones', () => {
  assert.deepEqual(deadlineText('2026-12-10T20:00:00Z', NOW), { text: 'Apply today', urgent: true });
  assert.deepEqual(deadlineText('2026-12-12T20:00:00Z', NOW), { text: 'Apply within 3 days', urgent: true });
  assert.deepEqual(deadlineText('2026-12-30T20:00:00Z', NOW), { text: 'Apply within 21 days', urgent: false });
  assert.deepEqual(deadlineText('2026-12-01T00:00:00Z', NOW), { text: 'Deadline passed', urgent: true });
  assert.equal(deadlineText(null, NOW), null);
  assert.equal(deadlineText('garbage', NOW), null);
});

test('sizes and the clear plan read as words', () => {
  assert.equal(bytesText(512), '512 B');
  assert.equal(bytesText(null), 'unknown');
  assert.ok(bytesText(200 * 1024 * 1024).endsWith('MB'));
  const lines = planLines({ droppedRows: 3, rejectedRows: 0, unpublishedRows: 0, appliedRows: 0, textsDropped: 12, corrections: 0 });
  assert.equal(lines.length, 2);
  assert.ok(lines[0].startsWith('3 '));
});

test('retention periods are 1 to 3650 days each', () => {
  const ok = { droppedDays: 30, rejectedDays: 30, unpublishedDays: 30, textDays: 14, appliedRowDays: 180, correctionDays: 365 };
  assert.deepEqual(retentionProblems(ok), []);
  assert.equal(retentionProblems({ ...ok, textDays: 0, appliedRowDays: Number.NaN }).length, 2);
});

test('the rules file name carries the version and the date', () => {
  assert.equal(profileFileName(4, NOW), 'arbetswatch-rules-v4-2026-12-10.json');
});
