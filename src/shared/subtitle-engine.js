(function (root) {
  'use strict';

  const BiliSub = (root.BiliSub = root.BiliSub || {});

  /**
   * 规范化 B 站字幕轨道元数据
   */
  function normalizeTrackList(rawList) {
    if (!Array.isArray(rawList)) return [];
    const seen = new Set();
    const tracks = [];
    for (const item of rawList) {
      if (!item || !item.subtitle_url) continue;
      let url = String(item.subtitle_url).trim();
      if (url.startsWith('//')) url = 'https:' + url;
      if (url.startsWith('http://')) url = 'https://' + url.slice('http://'.length);
      const id = String(item.id_str || item.id || item.lan || url);
      if (seen.has(id)) continue;
      seen.add(id);
      tracks.push({
        id,
        lan: String(item.lan || ''),
        lanDoc: String(item.lan_doc || item.lan || '未知语言'),
        isAi: Boolean(item.ai_type || String(item.lan || '').startsWith('ai-')),
        url,
      });
    }
    return tracks;
  }

  /**
   * 根据语言偏好选择默认的主/副字幕轨道
   */
  function pickDefaultTracks(tracks, prefPrimary = 'zh', prefSecondary = 'en') {
    if (!Array.isArray(tracks) || tracks.length === 0) {
      return { primaryId: '', secondaryId: '' };
    }

    const matchLang = (track, pref) => {
      if (!pref) return false;
      const lan = (track.lan || '').toLowerCase();
      const p = pref.toLowerCase();
      if (p === 'zh') return lan.includes('zh') || lan.includes('cn') || lan.includes('hans') || lan.includes('hant');
      return lan.includes(p);
    };

    // 优先非 AI 的人工字幕，其次 AI 字幕
    const scorePrimary = (track) => {
      let score = 0;
      if (matchLang(track, prefPrimary)) score += 100;
      if (!track.isAi) score += 20;
      if ((track.lan || '').toLowerCase() === 'zh-cn') score += 10;
      return score;
    };

    const sortedForPrimary = tracks.slice().sort((a, b) => scorePrimary(b) - scorePrimary(a));
    const primary = sortedForPrimary[0];

    // 如果有 2 条及以上轨道，优先挑不同语言的副轨道
    let secondary = null;
    if (tracks.length >= 2) {
      const rest = tracks.filter((t) => t.id !== primary.id);
      const scoreSecondary = (track) => {
        let score = 0;
        if (matchLang(track, prefSecondary)) score += 100;
        if (!track.isAi) score += 15;
        if (track.lan !== primary.lan) score += 10;
        return score;
      };
      rest.sort((a, b) => scoreSecondary(b) - scoreSecondary(a));
      secondary = rest[0] || null;
    }

    return {
      primaryId: primary ? primary.id : '',
      secondaryId: secondary ? secondary.id : '',
    };
  }

  /**
   * 解析 B 站字幕 JSON（body 数组）为按时间有序的 cues 数组
   */
  function parseBilibiliSubtitleJson(json) {
    const body = json && Array.isArray(json.body) ? json.body : [];
    const cues = [];
    for (let i = 0; i < body.length; i++) {
      const item = body[i];
      if (!item) continue;
      const from = Number(item.from);
      const to = Number(item.to);
      const text = String(item.content || '').replace(/\r\n/g, '\n').trim();
      if (!Number.isFinite(from) || !Number.isFinite(to) || !text) continue;
      cues.push({
        index: cues.length,
        from,
        to: Math.max(to, from + 0.05),
        text,
      });
    }
    cues.sort((a, b) => a.from - b.from || a.to - b.to);
    for (let i = 0; i < cues.length; i++) cues[i].index = i;
    return cues;
  }

  /**
   * O(log N) 二分查找给定时间点命中的字幕条（支持少量重叠条合并显示）
   */
  function findActiveCue(cues, currentTimeSec, timeOffsetSec = 0) {
    if (!Array.isArray(cues) || cues.length === 0) return null;
    const t = currentTimeSec + (Number(timeOffsetSec) || 0);
    if (!Number.isFinite(t)) return null;

    // 寻找最后一个 from <= t 的索引
    let lo = 0;
    let hi = cues.length - 1;
    let candidate = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if (cues[mid].from <= t) {
        candidate = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }

    if (candidate === -1) return null;

    // 向前检查可能覆盖当前时间点的重叠字幕（最多回看 4 条）
    const active = [];
    const startIdx = Math.max(0, candidate - 4);
    for (let i = startIdx; i <= candidate; i++) {
      if (cues[i].from <= t && t <= cues[i].to) {
        active.push(cues[i]);
      }
    }

    if (active.length === 0) return null;
    if (active.length === 1) return active[0];

    return {
      index: active[active.length - 1].index,
      from: active[0].from,
      to: active[active.length - 1].to,
      text: active.map((c) => c.text).join('\n'),
    };
  }

  /**
   * 格式化 SRT 时间戳 00:01:23,456
   */
  function formatSrtTime(sec) {
    const safe = Math.max(0, Number(sec) || 0);
    const totalMs = Math.round(safe * 1000);
    const ms = totalMs % 1000;
    const totalSec = Math.floor(totalMs / 1000);
    const s = totalSec % 60;
    const totalMin = Math.floor(totalSec / 60);
    const m = totalMin % 60;
    const h = Math.floor(totalMin / 60);
    return (
      String(h).padStart(2, '0') +
      ':' +
      String(m).padStart(2, '0') +
      ':' +
      String(s).padStart(2, '0') +
      ',' +
      String(ms).padStart(3, '0')
    );
  }

  /**
   * 导出 SRT 字符串（支持单语或主+副双语对齐导出）
   */
  function exportToSrt(primaryCues, secondaryCues = []) {
    if (!Array.isArray(primaryCues) || primaryCues.length === 0) return '';
    const hasSecondary = Array.isArray(secondaryCues) && secondaryCues.length > 0;
    const blocks = [];

    for (let i = 0; i < primaryCues.length; i++) {
      const cue = primaryCues[i];
      let text = cue.text;
      if (hasSecondary) {
        const mid = (cue.from + cue.to) / 2;
        const secCue = findActiveCue(secondaryCues, mid, 0);
        if (secCue && secCue.text && secCue.text !== cue.text) {
          text = `${cue.text}\n${secCue.text}`;
        }
      }
      blocks.push(`${i + 1}\n${formatSrtTime(cue.from)} --> ${formatSrtTime(cue.to)}\n${text}`);
    }

    return blocks.join('\n\n') + '\n';
  }

  /**
   * 导出纯文本 TXT
   */
  function exportToTxt(primaryCues, secondaryCues = []) {
    if (!Array.isArray(primaryCues) || primaryCues.length === 0) return '';
    const hasSecondary = Array.isArray(secondaryCues) && secondaryCues.length > 0;
    const lines = [];
    for (let i = 0; i < primaryCues.length; i++) {
      const cue = primaryCues[i];
      lines.push(cue.text);
      if (hasSecondary) {
        const mid = (cue.from + cue.to) / 2;
        const secCue = findActiveCue(secondaryCues, mid, 0);
        if (secCue && secCue.text && secCue.text !== cue.text) {
          lines.push(secCue.text);
        }
      }
    }
    return lines.join('\n') + '\n';
  }

  BiliSub.normalizeTrackList = normalizeTrackList;
  BiliSub.pickDefaultTracks = pickDefaultTracks;
  BiliSub.parseBilibiliSubtitleJson = parseBilibiliSubtitleJson;
  BiliSub.findActiveCue = findActiveCue;
  BiliSub.formatSrtTime = formatSrtTime;
  BiliSub.exportToSrt = exportToSrt;
  BiliSub.exportToTxt = exportToTxt;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      normalizeTrackList,
      pickDefaultTracks,
      parseBilibiliSubtitleJson,
      findActiveCue,
      formatSrtTime,
      exportToSrt,
      exportToTxt,
    };
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
