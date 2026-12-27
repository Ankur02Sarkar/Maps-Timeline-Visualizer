import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { validateMusicFile, probeVideo } from '../src/render/capture.js';

const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { encoding: 'utf8' }).status === 0;

test('missing or non-audio music files fail before rendering', { skip: !hasFfmpeg }, async () => {
  assert.throws(() => validateMusicFile('/definitely/not/a/track.mp3'), /Music file not found/);
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'recap-music-'));
  const textFile = path.join(dir, 'not-audio.txt');
  await fs.promises.writeFile(textFile, 'hello');
  assert.throws(() => validateMusicFile(textFile), /No audio stream found|Could not read music file/);

  const wav = path.join(dir, 'tone.wav');
  const made = spawnSync(
    'ffmpeg',
    ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-c:a', 'pcm_s16le', wav],
    { encoding: 'utf8' },
  );
  assert.equal(made.status, 0, made.stderr);
  const info = validateMusicFile(wav);
  assert.equal(info.codec, 'pcm_s16le');
  assert.ok(info.durationSec >= 0.9 && info.durationSec <= 1.1);
  await fs.promises.rm(dir, { recursive: true, force: true });
});
