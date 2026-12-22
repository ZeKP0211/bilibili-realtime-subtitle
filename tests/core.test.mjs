import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, '..');

const constants = require(path.join(ROOT, 'src/shared/constants.js'));
const md5Mod = require(path.join(ROOT, 'src/shared/md5.js'));
const subEngine = require(path.join(ROOT, 'src/shared/subtitle-engine.js'));
const ctxBooster = require(path.join(ROOT, 'src/shared/context-booster.js'));
const audioUtils = require(path.join(ROOT, 'src/shared/audio-utils.js'));

test('manifest.json is valid MV3 and all referenced files exist', () => {
  const manifestPath = path.join(ROOT, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

  assert.equal(manifest.manifest_version, 3);
  assert.ok(manifest.background?.service_worker);
  assert.ok(manifest.action?.default_popup);

  const filesToCheck = [
    ...Object.values(manifest.icons || {}),
    ...Object.values(manifest.action?.default_icon || {}),
    manifest.action.default_popup,
    manifest.background.service_worker,
    'src/offscreen/offscreen.html',
    'src/offscreen/offscreen.js',
  ];

  for (const cs of manifest.content_scripts || []) {
    for (const jsFile of cs.js || []) filesToCheck.push(jsFile);
    for (const cssFile of cs.css || []) filesToCheck.push(cssFile);
  }

  for (const rel of filesToCheck) {
    const abs = path.join(ROOT, rel);
    assert.ok(fs.existsSync(abs), `Referenced file missing: ${rel}`);
    assert.ok(fs.statSync(abs).size > 0, `Referenced file is empty: ${rel}`);
  }
});

test('all JavaScript source files have valid syntax', () => {
  const walk = (dir) => {
    const out = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) out.push(...walk(full));
      else if (entry.name.endsWith('.js')) out.push(full);
    }
    return out;
  };

  const jsFiles = walk(path.join(ROOT, 'src'));
  assert.ok(jsFiles.length >= 10, 'Expected at least 10 JS files in src/');

  for (const file of jsFiles) {
    const code = fs.readFileSync(file, 'utf8');
    assert.doesNotThrow(() => new vm.Script(code, { filename: file }), `Syntax error in ${file}`);
  }
});

test('MD5 matches Node crypto across ASCII and UTF-8 Chinese inputs', () => {
  const vectors = ['', 'a', 'abc', 'message digest', 'B站实时悬浮字幕Pro-2026!@#', 'cid=123456&bvid=BV1xx411c7mD&wts=1700000000'];
  for (const input of vectors) {
    const expected = crypto.createHash('md5').update(input, 'utf8').digest('hex');
    assert.equal(md5Mod.md5(input), expected, `MD5 mismatch for "${input}"`);
  }
});

test('Bilibili WBI key extraction and signing work deterministically', () => {
  const imgKey = md5Mod.extractWbiKey('https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png');
  const subKey = md5Mod.extractWbiKey('https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png');
  assert.equal(imgKey, '7cd084941338484aae1ad9425b84077c');
  assert.equal(subKey, '4932caff0ff746eab6f01bf08b70ac45');

  const mixin = md5Mod.getMixinKey(imgKey, subKey);
  assert.equal(mixin.length, 32);

  const signed = md5Mod.signWbiParams({ cid: '10086', bvid: 'BV1test' }, imgKey, subKey, 1700000000);
  assert.match(signed, /^bvid=BV1test&cid=10086&wts=1700000000&w_rid=[0-9a-f]{32}$/);
});

test('subtitle track normalization, bilingual selection, binary search, and export', () => {
  const tracks = subEngine.normalizeTrackList([
    { id_str: '1', lan: 'ai-zh', lan_doc: '中文（自动生成）', ai_type: 1, subtitle_url: '//aisubtitle.hdslb.com/a.json' },
    { id_str: '2', lan: 'zh-CN', lan_doc: '中文（简体）', ai_type: 0, subtitle_url: 'http://aisubtitle.hdslb.com/b.json' },
    { id_str: '3', lan: 'en-US', lan_doc: '英语', ai_type: 0, subtitle_url: 'https://aisubtitle.hdslb.com/c.json' },
  ]);

  assert.equal(tracks.length, 3);
  assert.equal(tracks[0].url, 'https://aisubtitle.hdslb.com/a.json');
  assert.equal(tracks[1].url, 'https://aisubtitle.hdslb.com/b.json');

  const picked = subEngine.pickDefaultTracks(tracks, 'zh', 'en');
  assert.equal(picked.primaryId, '2');   // 人工中文优于 AI 中文
  assert.equal(picked.secondaryId, '3'); // 英语副轨道

  const primaryCues = subEngine.parseBilibiliSubtitleJson({
    body: [
      { from: 1.0, to: 3.5, content: '你好，欢迎来到 B 站' },
      { from: 4.0, to: 6.0, content: '今天来测试双语字幕' },
    ],
  });
  const secondaryCues = subEngine.parseBilibiliSubtitleJson({
    body: [
      { from: 1.0, to: 3.5, content: 'Hello, welcome to Bilibili' },
      { from: 4.0, to: 6.0, content: 'Testing bilingual subtitles today' },
    ],
  });

  assert.equal(subEngine.findActiveCue(primaryCues, 0.5), null);
  assert.equal(subEngine.findActiveCue(primaryCues, 2.0)?.text, '你好，欢迎来到 B 站');
  assert.equal(subEngine.findActiveCue(primaryCues, 3.7), null);
  assert.equal(subEngine.findActiveCue(primaryCues, 3.7, 0.5)?.text, '今天来测试双语字幕');

  const srt = subEngine.exportToSrt(primaryCues, secondaryCues);
  assert.ok(srt.includes('00:00:01,000 --> 00:00:03,500'));
  assert.ok(srt.includes('你好，欢迎来到 B 站\nHello, welcome to Bilibili'));

  const txt = subEngine.exportToTxt(primaryCues, secondaryCues);
  assert.ok(txt.includes('今天来测试双语字幕\nTesting bilingual subtitles today'));
});

test('WAV 16kHz mono encoding, base64 roundtrip, and VadChunker segmentation', () => {
  // 1 second of 48kHz 440Hz sine wave -> downsampled to 16kHz WAV
  const sr = 48000;
  const sine = new Float32Array(sr);
  for (let i = 0; i < sr; i++) {
    sine[i] = Math.sin((2 * Math.PI * 440 * i) / sr) * 0.5;
  }

  const wavBuf = audioUtils.encodeWav16kMono(sine, sr);
  const view = new DataView(wavBuf);
  const ascii = (o, n) => String.fromCharCode(...new Uint8Array(wavBuf, o, n));

  assert.equal(ascii(0, 4), 'RIFF');
  assert.equal(ascii(8, 4), 'WAVE');
  assert.equal(ascii(12, 4), 'fmt ');
  assert.equal(ascii(36, 4), 'data');
  assert.equal(view.getUint16(22, true), 1);     // mono
  assert.equal(view.getUint32(24, true), 16000); // 16kHz
  assert.equal(view.getUint16(34, true), 16);    // 16-bit PCM
  assert.equal(view.getUint32(40, true), 16000 * 2);

  const b64 = audioUtils.arrayBufferToBase64(wavBuf);
  const decoded = audioUtils.base64ToUint8Array(b64);
  assert.equal(decoded.byteLength, wavBuf.byteLength);

  // VadChunker: pure silence emits nothing; speech + pause emits cleanly
  const vad = new audioUtils.VadChunker({
    sampleRate: 16000,
    vadThreshold: 0.02,
    chunkMinSec: 0.5,
    chunkMaxSec: 2.0,
    silenceMs: 250,
  });

  const silenceFrame = new Float32Array(1600); // 100ms silence
  const voiceFrame = new Float32Array(1600).fill(0.15); // 100ms voice

  for (let i = 0; i < 10; i++) {
    assert.equal(vad.push(silenceFrame), null);
  }

  let emitted = null;
  for (let i = 0; i < 6; i++) {
    emitted = vad.push(voiceFrame);
    assert.equal(emitted, null);
  }
  for (let i = 0; i < 4; i++) {
    const out = vad.push(silenceFrame);
    if (out) emitted = out;
  }
  assert.ok(emitted instanceof Float32Array, 'Expected VAD chunk emission after pause');
  assert.ok(emitted.length >= 1600 * 6, 'Emitted chunk should include speech + pre-roll');

  // 流式预览（边说边出）：持续说话 0.7s 后应产出 partial 快照且不清空当前句，切分后 utteranceId 自增
  const streamVad = new audioUtils.VadChunker({
    sampleRate: 16000,
    vadThreshold: 0.01,
    chunkMinSec: 0.65,
    chunkMaxSec: 1.6,
    silenceMs: 220,
    preRollMs: 100,
    partialMinMs: 600,
    partialIntervalMs: 700,
  });
  let partialHit = null;
  for (let i = 0; i < 8; i++) {
    const fin = streamVad.push(voiceFrame);
    assert.equal(fin, null);
    const p = streamVad.pollPartial();
    if (p) partialHit = p;
  }
  assert.ok(partialHit && partialHit.samples instanceof Float32Array, 'Expected progressive partial snapshot');
  assert.equal(partialHit.utteranceId, 1);
  // 紧接其后未满 700ms 间隔不应重复触发 partial
  assert.equal(streamVad.pollPartial(), null);
  let finalSeg = null;
  for (let i = 0; i < 4; i++) {
    const out = streamVad.push(silenceFrame);
    if (out) finalSeg = out;
  }
  assert.ok(finalSeg instanceof Float32Array);
  assert.equal(streamVad.utteranceId, 2);
});

test('deepMerge and liveSubtitle latency presets work cleanly', () => {
  const merged = constants.deepMerge(constants.DEFAULT_SETTINGS, {
    style: { fontSize: 30, bgOpacity: 0.5, boxWidthPct: 64, boxMinHeightPx: 96, boxPadding: 14 },
    asr: { language: 'en' },
    liveSubtitle: { latencyPreset: 'fast', autoStartOnLive: true },
  });
  assert.equal(merged.style.fontSize, 30);
  assert.equal(merged.style.bgOpacity, 0.5);
  assert.equal(merged.style.boxWidthPct, 64);
  assert.equal(merged.style.boxMinHeightPx, 96);
  assert.equal(merged.style.boxPadding, 14);
  assert.equal(merged.style.primaryColor, '#FFFFFF');
  assert.equal(merged.asr.language, 'en');
  assert.equal(merged.asr.engine, constants.ASR_ENGINE.OPENAI_COMPAT);
  assert.equal(constants.DEFAULT_SETTINGS.asr.preset, 'local_sensevoice');
  assert.equal(constants.DEFAULT_SETTINGS.liveSubtitle.fallbackToWebSpeech, false);
  assert.equal(constants.DEFAULT_SETTINGS.liveSubtitle.silentWatch, false);
  assert.equal(merged.liveSubtitle.latencyPreset, 'fast');
  assert.equal(merged.liveSubtitle.autoStartOnLive, true);
  assert.equal(merged.liveSubtitle.showPrevLine, true);

  // 验证低延迟分片预设严格递进（含新增 ultra_fast 闪电档）
  const { ultra_fast, fast, balanced, accurate } = constants.LIVE_LATENCY_PRESETS;
  assert.ok(ultra_fast.chunkMinSec < fast.chunkMinSec && fast.chunkMinSec < balanced.chunkMinSec && balanced.chunkMinSec < accurate.chunkMinSec);
  assert.ok(ultra_fast.chunkMaxSec < fast.chunkMaxSec && fast.chunkMaxSec < balanced.chunkMaxSec && balanced.chunkMaxSec < accurate.chunkMaxSec);
  assert.ok(ultra_fast.silenceMs < fast.silenceMs && fast.silenceMs < balanced.silenceMs && balanced.silenceMs < accurate.silenceMs);
});

test('live room category detection, danmaku hotword mining, smart prompt, and homophone correction', () => {
  const kplCat = ctxBooster.detectRoomCategory({
    parentAreaName: '游戏赛事',
    areaName: '王者荣耀',
    title: '30日14点直播 KPL常规赛第一周',
    anchorName: '哔哩哔哩王者荣耀赛事',
  });
  assert.equal(kplCat.id, 'kpl_hok');
  assert.ok(kplCat.hotwords.includes('暴君'));
  assert.ok(kplCat.hotwords.includes('主宰'));

  const wuwaCat = ctxBooster.detectRoomCategory({
    areaName: '鸣潮',
    title: '4k鸣潮4.0！好礼送不停',
    anchorName: '棉花大哥哥',
  });
  assert.equal(wuwaCat.id, 'wuwa');
  assert.equal(ctxBooster.applyCategoryCorrections('明朝的声海和漂薄者很强', wuwaCat), '鸣潮的声骸和漂泊者很强');

  // 弹幕高频词挖掘：过滤水词，提炼高价值专有名词
  const tracker = new ctxBooster.LiveHotwordTracker({ windowSize: 50, minFreq: 2, maxHotwords: 6 });
  tracker.setRoomTitle('KPL常规赛 常山UUG vs SYG', '官方赛事');
  for (const dm of [
    '哈哈哈', '哈哈哈', '哈哈哈', '确实', '还真是',
    '常山UUG太强了', '常山UUG加油', '常山UUG稳了',
    'SYG反打', 'SYG有机会', '沙多里斯是谁', '沙多里斯太帅了',
  ]) {
    tracker.ingestText(dm);
  }
  const top = tracker.getTopHotwords(6);
  assert.ok(top.includes('常山UUG'), `Expected 常山UUG in ${top}`);
  assert.ok(top.includes('SYG'), `Expected SYG in ${top}`);
  assert.ok(top.includes('沙多里斯'), `Expected 沙多里斯 in ${top}`);
  assert.ok(!top.includes('哈哈哈'), 'Stopword 哈哈哈 should be filtered');

  // 回归校验：旧房间 tags 不应覆盖当前 areaName/title，且天选福袋抽奖弹幕应被过滤
  const wuwaWithStaleTag = ctxBooster.detectRoomCategory({
    parentAreaName: '手游',
    areaName: '鸣潮',
    title: '4k鸣潮4.0！好礼送不停',
    anchorName: '棉花大哥哥',
    tags: '王者荣耀,搞笑,单机',
  });
  assert.equal(wuwaWithStaleTag.id, 'wuwa');
  assert.equal(wuwaWithStaleTag.name, '鸣潮');

  const spamTracker = new ctxBooster.LiveHotwordTracker({ windowSize: 50, minFreq: 2, maxHotwords: 6 });
  for (let i = 0; i < 6; i++) spamTracker.ingestText('点点关注，参与天选福袋啦！');
  spamTracker.ingestText('拉比卢剧情太刀了');
  spamTracker.ingestText('拉比卢也是灰色人物');
  const cleanTop = spamTracker.getTopHotwords(6);
  assert.ok(cleanTop.includes('拉比卢'), `Expected 拉比卢 in ${cleanTop}`);
  assert.ok(!cleanTop.some((w) => w.includes('福袋') || w.includes('天选')), `Spam leaked into ${cleanTop}`);

  const prompt = ctxBooster.buildSmartAsrPrompt({
    category: kplCat,
    meta: { areaName: '王者荣耀', anchorName: '官方赛事' },
    customHotwords: ['自定义战队X'],
    liveHotwords: top,
    prevSentence: '这波暴君团战非常关键',
  });
  assert.ok(prompt.length <= 145, `Prompt too long: ${prompt.length}`);
  assert.ok(prompt.includes('自定义战队X'));
  assert.ok(prompt.includes('常山UUG'));
  assert.ok(prompt.includes('这波暴君团战非常关键'));
});

test('accuracy booster: custom dictionary, hallucination filter, repetition collapse, overlap dedupe', () => {
  const dict = ctxBooster.parseCustomDictionary('拉比卢, 棉棉子\n拉比利=拉比卢，明朝->鸣潮');
  assert.ok(dict.hotwords.includes('拉比卢'));
  assert.ok(dict.hotwords.includes('棉棉子'));
  assert.ok(dict.hotwords.includes('鸣潮'));
  assert.equal(dict.corrections.length, 2);

  const corrected = ctxBooster.applyCategoryCorrections('拉比利在明朝剧情里太刀了', null, dict.corrections);
  assert.equal(corrected, '拉比卢在鸣潮剧情里太刀了');

  // 幻觉与 Prompt 回声拦截
  assert.equal(ctxBooster.isHallucinationText('谢谢观看！'), true);
  assert.equal(ctxBooster.isHallucinationText('以下是普通话直播的简体中文字幕。'), true);
  assert.equal(ctxBooster.isHallucinationText('啊啊啊啊啊啊啊'), true);
  assert.equal(ctxBooster.isHallucinationText('这波团战打得真漂亮'), false);

  // 复读折叠
  assert.equal(ctxBooster.collapseRepetitions('对对对对对对对对'), '对对对');
  assert.equal(ctxBooster.collapseRepetitions('这波这波这波这波稳了'), '这波稳了');

  // 0.45s 音频重叠导致跨段重复文本智能去重
  assert.equal(ctxBooster.dedupeOverlapText('我们今天打一把逆境深塔', '逆境深塔真的太难了'), '真的太难了');
  assert.equal(ctxBooster.dedupeOverlapText('这个角色剧情很感人', '剧情很感人'), '');
  assert.equal(ctxBooster.dedupeOverlapText('完全不相关的一句话', '下一句新内容'), '下一句新内容');

  // 智能整句合并（避免短停顿频繁换行）
  assert.equal(ctxBooster.shouldMergeSentenceFragments('我们今天先看一下', '这个新角色的机制。', 500), true);
  assert.equal(
    ctxBooster.joinSentenceFragments('我们今天先看一下', '这个新角色的机制。', 500),
    '我们今天先看一下这个新角色的机制。'
  );
  assert.equal(
    ctxBooster.joinSentenceFragments('我觉得。', '这个机制挺强的。', 1000),
    '我觉得，这个机制挺强的。'
  );
  // 已完整结束的长句应正常换行开启新句
  assert.equal(
    ctxBooster.shouldMergeSentenceFragments('我们今天先看一下这个新角色的机制。', '接下来测试一下实战伤害。', 600),
    false
  );
});
