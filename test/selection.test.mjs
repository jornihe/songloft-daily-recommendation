import assert from 'node:assert/strict';
import test from 'node:test';
import { chooseSongs, isDailyCommand, recommendationDay } from '../src/selection.mjs';

test('the default voice instruction leaves named songs and control commands alone', () => {
  for (const spelling of ['放歌', ' 小爱同学，放歌！ ', '放歌。']) {
    assert.equal(isDailyCommand(spelling), true);
  }
  for (const spelling of ['播放陈升的南风', '放歌曲南风', '放歌单', '继续放歌', '别放歌', '请问怎么放歌']) {
    assert.equal(isDailyCommand(spelling), false);
  }
});

test('the recommendation changes days at 06:00 in Shanghai', () => {
  assert.equal(recommendationDay(Date.parse('2026-11-30T05:59:59+08:00')), '2026-11-29');
  assert.equal(recommendationDay(Date.parse('2026-11-30T06:00:00+08:00')), '2026-11-30');
});

test('daily recommendations are stable, local, diverse and refresh on the next day', () => {
  const tracks = Array.from({ length: 90 }, (_, n) => ({
    id: n + 1, title: '歌 ' + n, artist: '陈升', album: '专辑 ' + Math.floor(n / 3),
    type: n % 8 ? 'local' : 'remote',
  }));
  tracks.push({ ...tracks[2], id: 100, artist: '陳昇' });
  const now = Date.parse('2026-11-30T09:30:00+08:00');
  const first = chooseSongs(tracks, new Set(), {}, [], '2026-11-30', now);
  const tomorrow = chooseSongs(tracks, new Set(), {}, first, '2026-12-01', now + 86400000);
  assert.equal(first.length, 30);
  assert.ok(!first.some(id => id !== 100 && (id - 1) % 8 === 0));
  assert.ok(!(first.includes(3) && first.includes(100)));
  assert.deepEqual(chooseSongs(tracks.slice().reverse(), new Set(), {}, [], '2026-11-30', now), first);
  assert.ok(first.filter(id => tomorrow.includes(id)).length < 20);
});
