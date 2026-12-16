'use strict';

/**
 * ══════════════════════════════════════════════════════════════════════
 * Social Media Vertical Reel Renderer (1080x1920, 9:16, 30fps, H.264 MP4)
 * Uses local headless Google Chrome + HTML5 Canvas + Web Audio API
 * (zero external paid assets, CC0 original calm ambient soundtrack).
 *
 * Outputs per reel in marketing/videos/<slug>/:
 *   - reel-1080x1920.mp4   (Instagram Reels, TikTok, Facebook Reels, X)
 *   - cover-1080x1920.png  (Crisp cover thumbnail)
 *   - captions.srt         (English SRT subtitle track)
 *   - post-copy.md         (Ready-to-post copy for IG/TikTok/FB/X)
 * ══════════════════════════════════════════════════════════════════════
 */

const fs = require('fs');
const http = require('http');
const path = require('path');
const puppeteer = require(require.resolve('puppeteer-core', { paths: [path.resolve(__dirname, '../../..')] }));
const REELS = require('./reels');

const PROJECT_ROOT = path.resolve(__dirname, '../../..');
const SCREENSHOTS_DIR = path.join(PROJECT_ROOT, 'public', 'images', 'screenshots');
const FONTS_DIR = path.join(PROJECT_ROOT, 'marketing', 'materials', '_generator', 'fonts');
const LOGO_PATH = path.join(PROJECT_ROOT, 'public', 'icons', 'icon-512x512.png');
const VIDEOS_OUT_ROOT = path.join(PROJECT_ROOT, 'marketing', 'videos');

const ALLOWED_CHROME_PATHS = [
  '/usr/bin/google-chrome-stable',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium-browser',
  '/usr/bin/chromium',
];

function resolveChrome() {
  for (const p of ALLOWED_CHROME_PATHS) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error('Google Chrome not found in allowed paths.');
}

function fmtSrtTime(sec) {
  const msTotal = Math.max(0, Math.round(sec * 1000));
  const hrs = Math.floor(msTotal / 3600000);
  const mins = Math.floor((msTotal % 3600000) / 60000);
  const secs = Math.floor((msTotal % 60000) / 1000);
  const ms = msTotal % 1000;
  return (
    String(hrs).padStart(2, '0') + ':' +
    String(mins).padStart(2, '0') + ':' +
    String(secs).padStart(2, '0') + ',' +
    String(ms).padStart(3, '0')
  );
}

function buildSrt(reel) {
  const lines = [];
  let idx = 1;
  let offset = 0;
  for (const scene of reel.scenes) {
    for (const cap of scene.captions || []) {
      lines.push(String(idx++));
      lines.push(`${fmtSrtTime(offset + cap.start)} --> ${fmtSrtTime(offset + cap.end)}`);
      lines.push(cap.text);
      lines.push('');
    }
    offset += scene.duration;
  }
  return lines.join('\n');
}

function buildPostCopyMd(reel) {
  return `# ${reel.title}

- **Format:** 1080×1920 (9:16 vertical MP4, H.264 + Opus, 30fps)
- **Audio license:** 100% original procedural ambient track generated locally (CC0 / royalty-free for organic & paid social ads)
- **Subtitles:** Burnt-in English captions + \`captions.srt\` included

## Instagram Reels & TikTok
${reel.socialCopy.instagramTiktok}

## Facebook Reels
${reel.socialCopy.facebook}

## X (Twitter)
${reel.socialCopy.twitterX}
`;
}

function buildStudioHtml(reel) {
  const reelJson = JSON.stringify(reel).replace(/</g, '\\u003c');
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Reel Studio</title>
  <link rel="stylesheet" href="/fonts/fonts.css">
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { background: #111; display: flex; align-items: center; justify-content: center; overflow: hidden; }
    canvas { width: 1080px; height: 1920px; display: block; }
  </style>
</head>
<body>
  <canvas id="stage" width="1080" height="1920"></canvas>
  <script>
  (function () {
    'use strict';
    const REEL = ${reelJson};
    const W = 1080;
    const H = 1920;
    const FPS = 30;
    const canvas = document.getElementById('stage');
    const ctx = canvas.getContext('2d', { alpha: false });

    const C = {
      bg: '#fbfaf8',
      surface: '#ffffff',
      subtle: '#f2efe9',
      border: '#dedad2',
      ink: '#16181d',
      muted: '#4a505a',
      primary: '#c85206',
      primarySoft: '#fdf3ec',
    };

    const easeOutCubic = (t) => 1 - Math.pow(1 - Math.min(1, Math.max(0, t)), 3);
    const easeInOut = (t) => {
      const x = Math.min(1, Math.max(0, t));
      return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2;
    };

    function roundRectPath(x, y, w, h, r) {
      const rad = Math.min(r, w / 2, h / 2);
      ctx.beginPath();
      ctx.moveTo(x + rad, y);
      ctx.arcTo(x + w, y, x + w, y + h, rad);
      ctx.arcTo(x + w, y + h, x, y + h, rad);
      ctx.arcTo(x, y + h, x, y, rad);
      ctx.arcTo(x, y, x + w, y, rad);
      ctx.closePath();
    }

    function wrapLines(text, maxWidth, font) {
      ctx.font = font;
      const words = String(text || '').split(/\\s+/);
      const lines = [];
      let cur = '';
      for (const word of words) {
        const test = cur ? cur + ' ' + word : word;
        if (ctx.measureText(test).width > maxWidth && cur) {
          lines.push(cur);
          cur = word;
        } else {
          cur = test;
        }
      }
      if (cur) lines.push(cur);
      return lines;
    }

    function loadImage(url) {
      return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('Failed to load ' + url));
        img.src = url;
      });
    }

    // Build scene timeline offsets
    let totalDuration = 0;
    const timeline = REEL.scenes.map((sc) => {
      const start = totalDuration;
      totalDuration += sc.duration;
      return { ...sc, start, end: totalDuration };
    });

    const images = {};
    let logoImg = null;

    async function preload() {
      if (document.fonts && document.fonts.ready) {
        await document.fonts.ready;
      }
      logoImg = await loadImage('/logo.png');
      const uniqueShots = [...new Set(REEL.scenes.map((s) => s.screenshot).filter(Boolean))];
      for (const name of uniqueShots) {
        images[name] = await loadImage('/shots/' + encodeURIComponent(name));
      }
    }

    function drawTopProgressBar(t) {
      const barY = 128;
      const padX = 64;
      const gap = 10;
      const count = timeline.length;
      const segW = (W - padX * 2 - gap * (count - 1)) / count;
      for (let i = 0; i < count; i++) {
        const sc = timeline[i];
        const x = padX + i * (segW + gap);
        roundRectPath(x, barY, segW, 6, 3);
        ctx.fillStyle = '#e4dfd7';
        ctx.fill();

        let fill = 0;
        if (t >= sc.end) fill = 1;
        else if (t > sc.start) fill = (t - sc.start) / sc.duration;
        if (fill > 0) {
          roundRectPath(x, barY, Math.max(6, segW * fill), 6, 3);
          ctx.fillStyle = C.primary;
          ctx.fill();
        }
      }
    }

    function drawBrandHeader() {
      const y = 166;
      const x = 64;
      if (logoImg) {
        ctx.save();
        roundRectPath(x, y, 48, 48, 10);
        ctx.clip();
        ctx.drawImage(logoImg, x, y, 48, 48);
        ctx.restore();
      }
      ctx.font = '600 28px "IBM Plex Sans", sans-serif';
      ctx.fillStyle = C.ink;
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      ctx.fillText('PM & ERP SaaS', x + 64, y + 25);
    }

    function drawCaption(scene, localT) {
      const active = (scene.captions || []).find((c) => localT >= c.start && localT <= c.end);
      if (!active) return;

      const fadeIn = Math.min(1, (localT - active.start) / 0.18);
      const fadeOut = Math.min(1, (active.end - localT) / 0.16);
      const alpha = Math.max(0, Math.min(1, Math.min(fadeIn, fadeOut)));
      const rise = (1 - easeOutCubic(fadeIn)) * 14;

      // Positioned comfortably inside 9:16 safe zone (above bottom 340px social UI)
      const capFont = '600 38px "IBM Plex Sans", sans-serif';
      const maxTextW = W - 180;
      const lines = wrapLines(active.text, maxTextW, capFont);
      const lineH = 50;
      const padX = 34;
      const padY = 22;

      ctx.font = capFont;
      let widest = 0;
      for (const l of lines) widest = Math.max(widest, ctx.measureText(l).width);
      const boxW = Math.min(W - 112, widest + padX * 2);
      const boxH = lines.length * lineH + padY * 2 - 8;
      const boxX = (W - boxW) / 2;
      const boxY = 1410 + rise;

      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.shadowColor = 'rgba(22, 24, 29, 0.18)';
      ctx.shadowBlur = 24;
      ctx.shadowOffsetY = 8;
      roundRectPath(boxX, boxY, boxW, boxH, 18);
      ctx.fillStyle = 'rgba(22, 24, 29, 0.94)';
      ctx.fill();
      ctx.shadowColor = 'transparent';

      ctx.font = capFont;
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      lines.forEach((line, idx) => {
        ctx.fillText(line, W / 2, boxY + padY + idx * lineH);
      });
      ctx.restore();
    }

    function drawScreenshotCard(scene, localT, availTop, availBottom) {
      const img = images[scene.screenshot];
      if (!img) return;
      const p = easeInOut(localT / scene.duration);
      const enter = easeOutCubic(Math.min(1, localT / 0.45));
      const yOffset = (1 - enter) * 26;

      const cardX = 48;
      const cardW = W - 96;
      const barH = 50;
      const maxCardH = availBottom - availTop;
      const naturalH = Math.round(cardW * (img.height / img.width));
      const cardH = scene.isPortraitAsset
        ? Math.min(maxCardH, 820)
        : Math.min(maxCardH, naturalH + barH);
      const cardY = availTop + Math.max(0, Math.round((maxCardH - cardH) / 2));

      ctx.save();
      ctx.globalAlpha = Math.min(1, localT / 0.22);

      // Soft card shadow
      ctx.shadowColor = 'rgba(22, 24, 29, 0.12)';
      ctx.shadowBlur = 32;
      ctx.shadowOffsetY = 14;
      roundRectPath(cardX, cardY + yOffset, cardW, cardH, 20);
      ctx.fillStyle = C.surface;
      ctx.fill();
      ctx.shadowColor = 'transparent';

      // Hairline border
      roundRectPath(cardX, cardY + yOffset, cardW, cardH, 20);
      ctx.strokeStyle = C.border;
      ctx.lineWidth = 2;
      ctx.stroke();

      // Clip interior
      ctx.save();
      roundRectPath(cardX, cardY + yOffset, cardW, cardH, 20);
      ctx.clip();

      // Subtle hairline top bar
      ctx.fillStyle = C.bg;
      ctx.fillRect(cardX, cardY + yOffset, cardW, barH);
      ctx.fillStyle = C.border;
      ctx.fillRect(cardX, cardY + yOffset + barH - 1, cardW, 1);

      ctx.font = '500 20px "IBM Plex Mono", monospace';
      ctx.fillStyle = C.muted;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(scene.cardLabel || scene.step || 'Workspace', cardX + 22, cardY + yOffset + barH / 2);

      // Image viewport inside card (full-width fit, zero left/right UI clipping)
      const vpX = cardX;
      const vpY = cardY + yOffset + barH;
      const vpW = cardW;
      const vpH = cardH - barH;

      ctx.fillStyle = scene.isPortraitAsset ? '#eef1f5' : '#ffffff';
      ctx.fillRect(vpX, vpY, vpW, vpH);

      ctx.save();
      ctx.beginPath();
      ctx.rect(vpX, vpY, vpW, vpH);
      ctx.clip();

      const z0 = scene.zoomFrom || 1.0;
      const z1 = scene.zoomTo || 1.04;
      const zoom = z0 + (z1 - z0) * p;

      if (scene.isPortraitAsset) {
        const pad = 24;
        const baseScale = Math.min((vpW - pad * 2) / img.width, (vpH - pad * 2) / img.height);
        const dw = img.width * baseScale * zoom;
        const dh = img.height * baseScale * zoom;
        const dx = vpX + (vpW - dw) / 2;
        const dy = vpY + (vpH - dh) / 2;
        ctx.drawImage(img, dx, dy, dw, dh);
      } else {
        const baseScale = Math.min(vpW / img.width, vpH / img.height);
        const dw = img.width * baseScale * zoom;
        const dh = img.height * baseScale * zoom;
        const dx = vpX + (vpW - dw) / 2;
        const dy = vpY + (vpH - dh) / 2;
        ctx.drawImage(img, dx, dy, dw, dh);
      }

      ctx.restore();
      ctx.restore();
      ctx.restore();
    }

    function drawFrame(t) {
      // Flat warm parchment background matching platform UI
      ctx.fillStyle = C.bg;
      ctx.fillRect(0, 0, W, H);

      // Subtle architectural grid lines
      ctx.strokeStyle = 'rgba(222, 218, 210, 0.45)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(64, 236);
      ctx.lineTo(W - 64, 236);
      ctx.stroke();

      drawTopProgressBar(t);
      drawBrandHeader();

      let active = timeline[timeline.length - 1];
      for (const sc of timeline) {
        if (t >= sc.start && t < sc.end) {
          active = sc;
          break;
        }
      }
      const localT = Math.max(0, t - active.start);

      if (active.type === 'cta') {
        const enter = easeOutCubic(Math.min(1, localT / 0.55));
        const shift = (1 - enter) * 28;

        ctx.save();
        ctx.globalAlpha = enter;

        // Clean centered CTA card
        const bx = 76;
        const by = 430 + shift;
        const bw = W - 152;
        const bh = 860;
        ctx.shadowColor = 'rgba(22, 24, 29, 0.1)';
        ctx.shadowBlur = 40;
        ctx.shadowOffsetY = 18;
        roundRectPath(bx, by, bw, bh, 28);
        ctx.fillStyle = C.surface;
        ctx.fill();
        ctx.shadowColor = 'transparent';
        roundRectPath(bx, by, bw, bh, 28);
        ctx.strokeStyle = C.border;
        ctx.lineWidth = 2;
        ctx.stroke();

        // App icon
        if (logoImg) {
          ctx.save();
          roundRectPath(W / 2 - 64, by + 76, 128, 128, 26);
          ctx.clip();
          ctx.drawImage(logoImg, W / 2 - 64, by + 76, 128, 128);
          ctx.restore();
        }

        // Kicker label (plain mono text, no filler pill)
        ctx.font = '600 24px "IBM Plex Mono", monospace';
        ctx.fillStyle = C.primary;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillText(active.step || 'START FREE TODAY', W / 2, by + 240);

        // Headline
        const hFont = '600 58px "IBM Plex Sans", sans-serif';
        const hLines = wrapLines(active.headline, bw - 96, hFont);
        ctx.font = hFont;
        ctx.fillStyle = C.ink;
        hLines.forEach((line, idx) => {
          ctx.fillText(line, W / 2, by + 294 + idx * 72);
        });

        // Subline
        const subY = by + 314 + hLines.length * 72;
        ctx.font = '400 32px "IBM Plex Sans", sans-serif';
        ctx.fillStyle = C.muted;
        ctx.fillText(active.subline || '', W / 2, subY);

        // CTA button
        const btnW = bw - 120;
        const btnH = 88;
        const btnX = (W - btnW) / 2;
        const btnY = subY + 84;
        roundRectPath(btnX, btnY, btnW, btnH, 14);
        ctx.fillStyle = C.primary;
        ctx.fill();
        ctx.font = '600 32px "IBM Plex Sans", sans-serif';
        ctx.fillStyle = '#ffffff';
        ctx.textBaseline = 'middle';
        ctx.fillText('Start 30-day free trial  →', W / 2, btnY + btnH / 2);

        // Domain
        ctx.font = '500 25px "IBM Plex Mono", monospace';
        ctx.fillStyle = C.ink;
        ctx.textBaseline = 'top';
        ctx.fillText(active.url || REEL.url, W / 2, btnY + btnH + 36);

        ctx.restore();
      } else {
        const enter = easeOutCubic(Math.min(1, localT / 0.45));
        const shift = (1 - enter) * 20;

        ctx.save();
        ctx.globalAlpha = Math.min(1, localT / 0.22);

        // Step label (plain mono accent text — no filler badge!)
        ctx.font = '600 24px "IBM Plex Mono", monospace';
        ctx.fillStyle = C.primary;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillText(active.step || active.label || '', 64, 272 + shift);

        // Headline
        const hFont = '600 56px "IBM Plex Sans", sans-serif';
        const hLines = wrapLines(active.headline, W - 128, hFont);
        ctx.font = hFont;
        ctx.fillStyle = C.ink;
        hLines.forEach((line, idx) => {
          ctx.fillText(line, 64, 318 + shift + idx * 68);
        });
        ctx.restore();

        // Big crisp real screenshot card (vertically centered between headline and caption)
        const cardTop = 318 + hLines.length * 68 + 30;
        drawScreenshotCard(active, localT, cardTop, 1368);
      }

      // Burnt-in English captions inside 9:16 safe area
      drawCaption(active, localT);

      // Subtle footer domain watermark above bottom edge (safe margin)
      ctx.font = '500 22px "IBM Plex Mono", monospace';
      ctx.fillStyle = 'rgba(74, 80, 90, 0.72)';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.fillText(REEL.url, W / 2, H - 110);
    }

    // ─── Warm Ambient Calm Background Music (100% Original CC0 Web Audio) ───
    function createAmbientSoundtrack(durationSec) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      const audioCtx = new AudioCtx({ sampleRate: 48000 });
      const dest = audioCtx.createMediaStreamDestination();

      const master = audioCtx.createGain();
      master.gain.setValueAtTime(0.0001, audioCtx.currentTime);
      master.gain.exponentialRampToValueAtTime(0.42, audioCtx.currentTime + 1.4);
      master.gain.setValueAtTime(0.42, audioCtx.currentTime + Math.max(1.5, durationSec - 2.2));
      master.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + durationSec);

      // Warm low-pass mastering filter
      const lp = audioCtx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 1850;
      lp.Q.value = 0.7;

      // Algorithmic smooth stereo reverb impulse (2.4s warm tail)
      const irLen = Math.floor(audioCtx.sampleRate * 2.4);
      const ir = audioCtx.createBuffer(2, irLen, audioCtx.sampleRate);
      for (let ch = 0; ch < 2; ch++) {
        const data = ir.getChannelData(ch);
        for (let i = 0; i < irLen; i++) {
          const decay = Math.pow(1 - i / irLen, 2.8);
          data[i] = (Math.random() * 2 - 1) * decay * 0.25;
        }
      }
      const convolver = audioCtx.createConvolver();
      convolver.buffer = ir;
      const wetGain = audioCtx.createGain();
      wetGain.gain.value = 0.36;

      lp.connect(master);
      lp.connect(convolver);
      convolver.connect(wetGain);
      wetGain.connect(master);
      master.connect(dest);

      // Uplifting calm progression: Fmaj9 -> G6 -> Em7 -> Am9 (Hz)
      const chords = [
        { bass: 87.31, notes: [174.61, 220.0, 261.63, 329.63, 392.0], arp: [523.25, 659.25, 587.33, 440.0] },
        { bass: 98.0,  notes: [196.0, 246.94, 293.66, 329.63, 392.0], arp: [587.33, 659.25, 783.99, 493.88] },
        { bass: 82.41, notes: [164.81, 196.0, 246.94, 293.66, 392.0], arp: [493.88, 587.33, 659.25, 392.0] },
        { bass: 110.0, notes: [220.0, 261.63, 329.63, 392.0, 493.88], arp: [523.25, 659.25, 783.99, 587.33] },
      ];

      const barDur = 3.2; // Calm ~75 BPM
      const t0 = audioCtx.currentTime + 0.05;
      const totalBars = Math.ceil(durationSec / barDur) + 1;

      for (let b = 0; b < totalBars; b++) {
        const ch = chords[b % chords.length];
        const barStart = t0 + b * barDur;
        if (barStart > t0 + durationSec) break;

        // Warm sub bass pad
        const sub = audioCtx.createOscillator();
        const subGain = audioCtx.createGain();
        sub.type = 'sine';
        sub.frequency.value = ch.bass;
        subGain.gain.setValueAtTime(0.0001, barStart);
        subGain.gain.linearRampToValueAtTime(0.22, barStart + 0.35);
        subGain.gain.setValueAtTime(0.18, barStart + barDur - 0.5);
        subGain.gain.linearRampToValueAtTime(0.0001, barStart + barDur + 0.1);
        sub.connect(subGain);
        subGain.connect(lp);
        sub.start(barStart);
        sub.stop(barStart + barDur + 0.15);

        // Rhodes-like warm electric piano chord (gentle staggered voicing)
        ch.notes.forEach((freq, idx) => {
          const noteStart = barStart + idx * 0.035;
          const osc1 = audioCtx.createOscillator();
          const osc2 = audioCtx.createOscillator();
          const g = audioCtx.createGain();
          osc1.type = 'sine';
          osc2.type = 'triangle';
          osc1.frequency.value = freq;
          osc2.frequency.value = freq * 2;
          osc2.detune.value = idx % 2 === 0 ? 3 : -3;

          const g2 = audioCtx.createGain();
          g2.gain.value = 0.08; // very soft 2nd harmonic warmth

          g.gain.setValueAtTime(0.0001, noteStart);
          g.gain.linearRampToValueAtTime(0.085, noteStart + 0.08);
          g.gain.exponentialRampToValueAtTime(0.038, noteStart + barDur * 0.72);
          g.gain.linearRampToValueAtTime(0.0001, barStart + barDur + 0.25);

          osc1.connect(g);
          osc2.connect(g2);
          g2.connect(g);
          g.connect(lp);
          osc1.start(noteStart);
          osc2.start(noteStart);
          osc1.stop(barStart + barDur + 0.3);
          osc2.stop(barStart + barDur + 0.3);
        });

        // Soft ambient pluck notes on light 8th/quarter pulses
        ch.arp.forEach((freq, idx) => {
          const stepT = barStart + 0.4 + idx * (barDur / 4);
          if (stepT > t0 + durationSec - 0.6) return;
          const osc = audioCtx.createOscillator();
          const g = audioCtx.createGain();
          osc.type = 'sine';
          osc.frequency.value = freq;
          g.gain.setValueAtTime(0.0001, stepT);
          g.gain.linearRampToValueAtTime(0.045, stepT + 0.025);
          g.gain.exponentialRampToValueAtTime(0.0001, stepT + 1.15);
          osc.connect(g);
          g.connect(lp);
          osc.start(stepT);
          osc.stop(stepT + 1.2);
        });
      }

      return { audioCtx, stream: dest.stream };
    }

    window.__renderCoverFrame = async function (timeSec) {
      await preload();
      drawFrame(timeSec);
      return canvas.toDataURL('image/png');
    };

    window.__recordReel = async function () {
      await preload();
      drawFrame(0);

      const videoStream = canvas.captureStream(FPS);
      const { audioCtx, stream: audioStream } = createAmbientSoundtrack(totalDuration);
      if (audioCtx.state === 'suspended') {
        await audioCtx.resume();
      }

      const combined = new MediaStream([
        ...videoStream.getVideoTracks(),
        ...audioStream.getAudioTracks(),
      ]);

      const mimeType = MediaRecorder.isTypeSupported('video/mp4;codecs=avc1,opus')
        ? 'video/mp4;codecs=avc1,opus'
        : (MediaRecorder.isTypeSupported('video/mp4') ? 'video/mp4' : 'video/webm;codecs=vp9,opus');

      const recorder = new MediaRecorder(combined, {
        mimeType,
        videoBitsPerSecond: 6500000,
        audioBitsPerSecond: 192000,
      });

      const pendingWrites = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          const p = ev.data.arrayBuffer().then((buf) => {
            const u8 = new Uint8Array(buf);
            let bin = '';
            const step = 0x8000;
            for (let i = 0; i < u8.length; i += step) {
              bin += String.fromCharCode.apply(null, u8.subarray(i, i + step));
            }
            return window.__writeVideoChunk(btoa(bin));
          });
          pendingWrites.push(p);
        }
      };

      const stopped = new Promise((resolve) => {
        recorder.onstop = async () => {
          await Promise.all(pendingWrites);
          try { await audioCtx.close(); } catch (_) {}
          resolve({ mimeType, durationSec: totalDuration });
        };
      });

      recorder.start(500);
      const startPerf = performance.now();
      const durationMs = totalDuration * 1000;

      await new Promise((resolve) => {
        function tick(now) {
          const elapsed = now - startPerf;
          const t = Math.min(totalDuration, elapsed / 1000);
          drawFrame(t);
          if (elapsed < durationMs) {
            requestAnimationFrame(tick);
          } else {
            resolve();
          }
        }
        requestAnimationFrame(tick);
      });

      recorder.stop();
      return await stopped;
    };
  })();
  </script>
</body>
</html>`;
}

function startAssetServer(reel) {
  const html = buildStudioHtml(reel);
  const server = http.createServer((req, res) => {
    const reqPath = (req.url || '/').split('?')[0];
    if (reqPath === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }
    if (reqPath === '/logo.png') {
      res.writeHead(200, { 'Content-Type': 'image/png' });
      fs.createReadStream(LOGO_PATH).pipe(res);
      return;
    }
    if (reqPath.startsWith('/shots/')) {
      const fname = path.basename(decodeURIComponent(reqPath.slice('/shots/'.length)));
      const full = path.join(SCREENSHOTS_DIR, fname);
      if (full.startsWith(SCREENSHOTS_DIR + path.sep) && fs.existsSync(full)) {
        const ext = path.extname(fname).toLowerCase();
        const mime = ext === '.png' ? 'image/png' : 'image/webp';
        res.writeHead(200, { 'Content-Type': mime });
        fs.createReadStream(full).pipe(res);
        return;
      }
    }
    if (reqPath.startsWith('/fonts/')) {
      const fname = path.basename(decodeURIComponent(reqPath.slice('/fonts/'.length)));
      const full = path.join(FONTS_DIR, fname);
      if (full.startsWith(FONTS_DIR + path.sep) && fs.existsSync(full)) {
        const mime = fname.endsWith('.css') ? 'text/css' : 'font/woff2';
        res.writeHead(200, { 'Content-Type': mime });
        fs.createReadStream(full).pipe(res);
        return;
      }
    }
    res.writeHead(404);
    res.end('Not found');
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

async function renderOne(reel) {
  const outDir = path.join(VIDEOS_OUT_ROOT, path.basename(reel.slug));
  if (!outDir.startsWith(VIDEOS_OUT_ROOT + path.sep)) {
    throw new Error('Invalid reel slug');
  }
  fs.mkdirSync(outDir, { recursive: true });

  const { server, baseUrl } = await startAssetServer(reel);
  let browser = null;
  const videoPath = path.join(outDir, 'reel-1080x1920.mp4');
  const writeStream = fs.createWriteStream(videoPath);

  try {
    browser = await puppeteer.launch({
      executablePath: resolveChrome(),
      headless: true,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--autoplay-policy=no-user-gesture-required',
        '--use-gl=angle',
        '--use-angle=swiftshader',
      ],
    });

    const page = await browser.newPage();
    await page.setViewport({ width: 1080, height: 1920, deviceScaleFactor: 1 });
    await page.exposeFunction('__writeVideoChunk', (b64) => {
      writeStream.write(Buffer.from(b64, 'base64'));
    });

    await page.goto(baseUrl + '/', { waitUntil: 'networkidle0', timeout: 20000 });

    // Save crisp cover PNG (hook frame at 1.4s) + verification preview frames
    const coverDataUrl = await page.evaluate(() => window.__renderCoverFrame(1.4));
    fs.writeFileSync(
      path.join(outDir, 'cover-1080x1920.png'),
      Buffer.from(coverDataUrl.replace(/^data:image\/png;base64,/, ''), 'base64')
    );

    // Record full 1080x1920 30fps video + calm ambient audio
    const meta = await page.evaluate(() => window.__recordReel());
    await new Promise((resolve) => writeStream.end(resolve));

    // Write SRT subtitles and ready-to-post copy
    fs.writeFileSync(path.join(outDir, 'captions.srt'), buildSrt(reel), 'utf8');
    fs.writeFileSync(path.join(outDir, 'post-copy.md'), buildPostCopyMd(reel), 'utf8');

    const sizeMb = (fs.statSync(videoPath).size / (1024 * 1024)).toFixed(2);
    console.log(JSON.stringify({
      slug: reel.slug,
      videoPath,
      sizeMb: Number(sizeMb),
      durationSec: meta.durationSec,
      mimeType: meta.mimeType,
    }));
  } finally {
    if (browser) await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
}

(async () => {
  const arg = process.argv[2];
  const targets = arg ? REELS.filter((r) => r.slug === arg) : REELS;
  if (!targets.length) {
    console.error('No matching reel found:', arg);
    process.exit(1);
  }
  for (const reel of targets) {
    await renderOne(reel);
  }
})().catch((err) => {
  console.error('Reel render failed:', err);
  process.exit(1);
});
