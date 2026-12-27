import test from 'node:test';
import assert from 'node:assert/strict';
import { parseArgs, parseSize, parseIntOption } from '../src/cli/args.js';

test('parseArgs handles options, equals syntax, shortcuts and positionals', () => {
  const { opts, input } = parseArgs([
    'Timeline.json',
    '--period=week',
    '--week',
    '2026-W11',
    '--no-labels',
    '--out',
    'clip.mp4',
    '-o',
    'later.mp4',
  ]);
  assert.equal(input, 'Timeline.json');
  assert.equal(opts.period, 'week');
  assert.equal(opts.week, '2026-W11');
  assert.equal(opts.labels, false);
  assert.equal(opts.out, 'later.mp4');
  assert.equal(parseArgs(['Timeline.json', '--plan']).opts.inspect, true);
  assert.equal(parseArgs(['Timeline.json', '--inspect']).opts.inspect, true);
  const extra = parseArgs([
    'Timeline.json',
    '--near',
    'Bengaluru',
    '--radius',
    '30',
    '--music',
    'track.mp3',
    '--basemap',
    'carto',
  ]);
  assert.equal(extra.opts.near, 'Bengaluru');
  assert.equal(extra.opts.radius, '30');
  assert.equal(extra.opts.music, 'track.mp3');
  assert.equal(extra.opts.basemap, 'carto');
});

test('parseArgs rejects unknown flags, missing values and extra inputs', () => {
  assert.throws(() => parseArgs(['--bogus']), /Unknown option/);
  assert.throws(() => parseArgs(['--month', '--preview']), /Missing value for --month/);
  assert.throws(() => parseArgs(['a.json', 'b.json']), /one Timeline.json path/);
  assert.throws(() => parseArgs(['--preview=maybe']), /does not take a value/);
});

test('output is restricted to 9:16', () => {
  assert.deepEqual(parseSize('1080x1920'), { width: 1080, height: 1920 });
  assert.deepEqual(parseSize('540x960'), { width: 540, height: 960 });
  assert.throws(() => parseSize('1920x1080'), /always 9:16/);
  assert.throws(() => parseSize('1080x1080'), /always 9:16/);
  assert.throws(() => parseSize('541x962'), /even numbers/);
  assert.throws(() => parseSize('wide'), /Invalid --size/);
});

test('integer options are validated', () => {
  assert.equal(parseIntOption('30', '--fps', { min: 12, max: 60 }), 30);
  assert.throws(() => parseIntOption('6', '--fps', { min: 12, max: 60 }), /Invalid --fps/);
  assert.throws(() => parseIntOption('abc', '--fps', { min: 12, max: 60 }), /Invalid --fps/);
});
