import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { once } from 'node:events';
import { chromium } from 'playwright-core';
import { startRenderServer } from './server.js';

const FFMPEG = process.env.RECAP_FFMPEG ?? 'ffmpeg';
const FFPROBE = process.env.RECAP_FFPROBE ?? 'ffprobe';

export function ensureFfmpeg() {
  const result = spawnSync(FFMPEG, ['-version'], { encoding: 'utf8' });
  if (result.error || result.status !== 0) {
    throw new Error(
      `FFmpeg is required but could not be run (${result.error?.message ?? `exit ${result.status}`}). Install ffmpeg and try again.`,
    );
  }
}

export function probeVideo(filePath) {
  const result = spawnSync(
    FFPROBE,
    [
      '-v',
      'error',
      '-show_entries',
      'stream=codec_type,codec_name,width,height,r_frame_rate,pix_fmt,nb_frames,channels',
      '-show_entries',
      'format=duration,size',
      '-of',
      'json',
      filePath,
    ],
    { encoding: 'utf8' },
  );
  if (result.error || result.status !== 0) {
    throw new Error(`ffprobe failed: ${result.stderr || result.error?.message || result.status}`);
  }
  const json = JSON.parse(result.stdout);
  const streams = json.streams ?? [];
  const stream = streams.find((s) => s.codec_type === 'video') ?? {};
  const audio = streams.find((s) => s.codec_type === 'audio') ?? null;
  return {
    codec: stream.codec_name,
    width: stream.width,
    height: stream.height,
    frameRate: stream.r_frame_rate,
    pixelFormat: stream.pix_fmt,
    frames: stream.nb_frames ? Number(stream.nb_frames) : null,
    hasAudio: Boolean(audio),
    audioCodec: audio?.codec_name ?? null,
    audioChannels: audio?.channels ?? null,
    durationSec: json.format?.duration ? Number(json.format.duration) : null,
    sizeBytes: json.format?.size ? Number(json.format.size) : null,
  };
}

/** Validate an optional audio track before spending minutes on frame capture. */
export function validateMusicFile(filePath) {
  if (!filePath) return null;
  if (!fs.existsSync(filePath)) {
    throw new Error(`Music file not found: ${filePath}`);
  }
  const result = spawnSync(
    FFPROBE,
    [
      '-v',
      'error',
      '-select_streams',
      'a:0',
      '-show_entries',
      'stream=codec_name,channels,sample_rate:format=duration',
      '-of',
      'json',
      filePath,
    ],
    { encoding: 'utf8' },
  );
  if (result.error || result.status !== 0) {
    throw new Error(`Could not read music file ${filePath}: ${result.stderr || result.error?.message || result.status}`);
  }
  const json = JSON.parse(result.stdout);
  const stream = json.streams?.[0];
  if (!stream) throw new Error(`No audio stream found in ${filePath}. Use an MP3, M4A, WAV or similar audio file.`);
  return {
    codec: stream.codec_name,
    channels: stream.channels,
    sampleRate: stream.sample_rate ? Number(stream.sample_rate) : null,
    durationSec: json.format?.duration ? Number(json.format.duration) : null,
  };
}

async function launchBrowser() {
  const launchOptions = {
    headless: process.env.RECAP_HEADED === '1' ? false : true,
    args: [
      '--hide-scrollbars',
      '--force-color-profile=srgb',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows',
      '--disable-features=Translate,BackForwardCache',
      '--enable-webgl',
      '--ignore-gpu-blocklist',
    ],
  };
  if (process.env.RECAP_CHROME_PATH) {
    launchOptions.executablePath = process.env.RECAP_CHROME_PATH;
  } else {
    launchOptions.channel = process.env.RECAP_CHROME_CHANNEL ?? 'chrome';
  }
  try {
    return await chromium.launch(launchOptions);
  } catch (error) {
    throw new Error(
      `Could not launch Chrome for rendering. Install Google Chrome, or set RECAP_CHROME_PATH to a Chromium executable. (${error.message})`,
    );
  }
}

export async function openRenderPage(plan, { log = () => {}, warm = false } = {}) {
  const { width, height } = plan.meta;
  const server = await startRenderServer(plan);
  const logs = [];
  const errors = [];
  const openedAt = Date.now();
  const browser = await launchBrowser();
  let page;
  try {
    const context = await browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: 1,
      colorScheme: 'light',
      locale: 'en-US',
      timezoneId: 'UTC',
      reducedMotion: 'no-preference',
    });
    page = await context.newPage();
    page.on('console', (message) => {
      const text = `[${message.type()}] ${message.text()}`;
      logs.push(text);
      if (message.type() === 'error') errors.push(text);
      if (message.type() === 'info' && message.text().startsWith('[recap]')) log(`  ${message.text()}`);
    });
    page.on('pageerror', (error) => {
      const text = `[pageerror] ${error.message}`;
      logs.push(text);
      errors.push(text);
    });
    page.on('requestfailed', (request) => {
      const failure = request.failure()?.errorText ?? 'failed';
      // Tile requests can be cancelled by MapLibre while panning; keep them as info.
      logs.push(`[requestfailed] ${request.url()} (${failure})`);
    });

    await page.goto(`${server.url}/?warm=${warm ? '1' : '0'}`, {
      waitUntil: 'domcontentloaded',
      timeout: 60_000,
    });
    try {
      await page.waitForFunction(() => window.__ready === true || window.__error, null, {
        timeout: 600_000,
      });
    } catch (error) {
      const pageError = await page.evaluate(() => window.__error).catch(() => null);
      throw new Error(
        `Renderer did not initialise: ${pageError ?? error.message}\n${logs.slice(-8).join('\n')}`,
      );
    }
    const initError = await page.evaluate(() => window.__error);
    if (initError) {
      throw new Error(`Renderer failed: ${initError}\n${logs.slice(-8).join('\n')}`);
    }
    await page.evaluate(() => document.fonts.ready);
    log(`  renderer ready in ${((Date.now() - openedAt) / 1000).toFixed(1)} s`);

    const cdp = await page.context().newCDPSession(page);
    return {
      page,
      cdp,
      logs,
      close: async () => {
        try {
          await cdp.detach();
        } catch {
          /* ignore */
        }
        await browser.close().catch(() => {});
        await server.close();
      },
    };
  } catch (error) {
    await browser.close().catch(() => {});
    await server.close();
    throw error;
  }
}

async function screenshotPng(cdp) {
  const shot = await cdp.send('Page.captureScreenshot', {
    format: 'png',
    fromSurface: true,
    captureBeyondViewport: false,
    optimizeForSpeed: true,
  });
  return Buffer.from(shot.data, 'base64');
}

/** Render a single frame to PNG. timeSec is measured from the start of the video. */
export async function captureStill(plan, { timeSec = 0, outPath, log = () => {} }) {
  await fsp.mkdir(path.dirname(path.resolve(outPath)), { recursive: true });
  const session = await openRenderPage(plan, { log });
  try {
    await session.page.evaluate((ms) => window.__renderAt(ms), timeSec * 1000);
    const buffer = await screenshotPng(session.cdp);
    await fsp.writeFile(outPath, buffer);
    return { outPath, timeSec, bytes: buffer.length, logs: session.logs };
  } finally {
    await session.close();
  }
}

function spawnFfmpeg(outPath, fps, { crf = 18, preset = 'fast', musicPath = null, durationSec = 0 } = {}) {
  const args = [
    '-y',
    '-hide_banner',
    '-loglevel',
    'error',
    '-f',
    'image2pipe',
    '-vcodec',
    'png',
    '-framerate',
    String(fps),
    '-i',
    '-',
  ];
  if (musicPath) {
    args.push('-stream_loop', '-1', '-i', musicPath);
  }
  args.push(
    '-vf',
    'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709',
    '-c:v',
    'libx264',
    '-preset',
    preset,
    '-crf',
    String(crf),
    '-pix_fmt',
    'yuv420p',
    '-colorspace',
    'bt709',
    '-color_primaries',
    'bt709',
    '-color_trc',
    'bt709',
  );
  if (musicPath) {
    const fadeOut = Math.min(2.0, Math.max(0.4, durationSec * 0.2));
    const fadeIn = Math.min(1.2, Math.max(0.2, durationSec * 0.1));
    const fadeOutStart = Math.max(0, durationSec - fadeOut);
    args.push(
      '-map',
      '0:v:0',
      '-map',
      '1:a:0',
      '-filter:a',
      `volume=0.55,afade=t=in:st=0:d=${fadeIn.toFixed(2)},afade=t=out:st=${fadeOutStart.toFixed(2)}:d=${fadeOut.toFixed(2)}`,
      '-c:a',
      'aac',
      '-b:a',
      '160k',
      '-ar',
      '44100',
      '-ac',
      '2',
      '-t',
      durationSec.toFixed(3),
      '-shortest',
    );
  } else {
    args.push('-an');
  }
  args.push('-movflags', '+faststart', outPath);
  const child = spawn(FFMPEG, args, { stdio: ['pipe', 'ignore', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString();
    if (stderr.length > 20_000) stderr = stderr.slice(-20_000);
  });
  const exited = new Promise((resolve) => {
    child.on('close', (code, signal) => resolve({ code, signal }));
    child.on('error', (error) => resolve({ code: -1, signal: null, error }));
  });
  return { child, exited, getStderr: () => stderr };
}

/**
 * Render every frame deterministically and pipe PNGs into FFmpeg.
 */
export async function captureVideo(
  plan,
  { outPath, log = () => {}, onProgress = () => {}, musicPath = null },
) {
  ensureFfmpeg();
  const audio = validateMusicFile(musicPath);
  await fsp.mkdir(path.dirname(path.resolve(outPath)), { recursive: true });
  const { fps, frameCount, width, height, durationMs } = plan.meta;
  const session = await openRenderPage(plan, { log, warm: true });
  const startedAt = Date.now();
  const ff = spawnFfmpeg(outPath, fps, {
    crf: plan.meta.preview ? 21 : 18,
    preset: 'fast',
    musicPath,
    durationSec: durationMs / 1000,
  });
  let stdinError = null;
  ff.child.stdin.on('error', (error) => {
    stdinError = error;
  });

  try {
    let lastReported = -1;
    for (let frame = 0; frame < frameCount; frame += 1) {
      if (stdinError) throw new Error(`FFmpeg closed its input early: ${stdinError.message}`);
      const ms = (frame / fps) * 1000;
      await session.page.evaluate((t) => window.__renderAt(t), ms);
      const png = await screenshotPng(session.cdp);
      if (!ff.child.stdin.write(png)) {
        await once(ff.child.stdin, 'drain');
      }
      const pct = Math.floor(((frame + 1) / frameCount) * 100);
      if (pct >= lastReported + 10 || frame === frameCount - 1) {
        lastReported = pct;
        onProgress({
          frame,
          frameCount,
          percent: pct,
          elapsedSec: (Date.now() - startedAt) / 1000,
        });
      }
    }
    ff.child.stdin.end();
    const exit = await ff.exited;
    if (exit.code !== 0) {
      throw new Error(`FFmpeg failed (exit ${exit.code}): ${ff.getStderr() || exit.error?.message || ''}`);
    }
    const probe = probeVideo(outPath);
    if (probe.width !== width || probe.height !== height) {
      throw new Error(`Unexpected video size: got ${probe.width}x${probe.height}, expected ${width}x${height}`);
    }
    if (probe.pixelFormat !== 'yuv420p') {
      throw new Error(`Unexpected pixel format: ${probe.pixelFormat}`);
    }
    if (musicPath && !probe.hasAudio) {
      throw new Error('Music was requested but the encoded video has no audio stream.');
    }
    return {
      outPath,
      elapsedSec: (Date.now() - startedAt) / 1000,
      probe,
      durationMs,
      fps,
      frameCount,
      music: audio,
    };
  } catch (error) {
    try {
      ff.child.kill('SIGKILL');
    } catch {
      /* ignore */
    }
    await fsp.rm(outPath, { force: true }).catch(() => {});
    throw error;
  } finally {
    await session.close();
  }
}
