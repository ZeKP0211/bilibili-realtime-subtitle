(function (root) {
  'use strict';

  const BiliSub = (root.BiliSub = root.BiliSub || {});

  /**
   * 常见 B 站直播/视频分区领域词库与同音错词纠错表
   */
  const CATEGORY_PROFILES = [
    {
      id: 'kpl_hok',
      name: '王者荣耀 / KPL',
      patterns: [/王者荣耀/i, /\bKPL\b/i, /农活/, /峡谷/, /排位赛.*王者/],
      hotwords: [
        '打野', '发育路', '对抗路', '中路', '游走', '暴君', '主宰', '风暴龙王',
        '红buff', '蓝buff', '闪现', '净化', '惩击', '兵线', '开团', '团灭', '经济差', 'BP',
      ],
      corrections: [
        ['暴军', '暴君'], ['煮宰', '主宰'], ['猪仔', '主宰'], ['打夜', '打野'],
        ['发育录', '发育路'], ['对抗录', '对抗路'], ['红巴夫', '红buff'], ['蓝巴夫', '蓝buff'],
        ['闪县', '闪现'], ['成击', '惩击'], ['城击', '惩击'], ['并线', '兵线'], ['开团了', '开团了'],
      ],
    },
    {
      id: 'lol',
      name: '英雄联盟 / LPL',
      patterns: [/英雄联盟/i, /\bLOL\b/i, /\bLPL\b/i, /\bLCK\b/i, /云顶之弈/i, /金铲铲/],
      hotwords: [
        '上单', '打野', '中单', 'ADC', '辅助', '大龙', '小龙', '纳什男爵', '远古龙',
        '峡谷先锋', '巢虫', '镀层', '补刀', '闪现', '传送', '越塔', '视野', 'BP',
      ],
      corrections: [
        ['上丹', '上单'], ['中丹', '中单'], ['打夜', '打野'], ['补道', '补刀'],
        ['峡谷先峰', '峡谷先锋'], ['那什男爵', '纳什男爵'], ['度层', '镀层'],
      ],
    },
    {
      id: 'wuwa',
      name: '鸣潮',
      patterns: [/鸣潮/i, /库洛/, /漂泊者/, /声骸/],
      hotwords: [
        '鸣潮', '漂泊者', '共鸣者', '声骸', '延奏技能', '变奏技能', '共鸣解放',
        '共鸣回路', '协奏能量', '逆境深塔', '瑝珑', '今汐', '长离', '守岸人', '椿', '鸣式',
      ],
      corrections: [
        ['明朝', '鸣潮'], ['名潮', '鸣潮'], ['漂薄者', '漂泊者'], ['声海', '声骸'],
        ['生骸', '声骸'], ['共名者', '共鸣者'], ['共名解放', '共鸣解放'], ['延走技能', '延奏技能'],
      ],
    },
    {
      id: 'hsr',
      name: '崩坏：星穹铁道',
      patterns: [/星穹铁道/, /崩铁/, /崩坏.*星穹/, /翁法罗斯/, /匹诺康尼/, /仙舟/],
      hotwords: [
        '星穹铁道', '开拓者', '命途', '仙舟罗浮', '匹诺康尼', '翁法罗斯', '模拟宇宙',
        '忘却之庭', '虚构叙事', '末日幻影', '星魂', '光锥', '遗器', '击破', '追击', '终结技', '十王司',
      ],
      corrections: [
        ['星穷', '星穹'], ['开脱者', '开拓者'], ['仙周', '仙舟'], ['十王思', '十王司'],
        ['光追', '光锥'], ['仪起', '遗器'], ['翁法罗丝', '翁法罗斯'], ['匹诺康妮', '匹诺康尼'],
      ],
    },
    {
      id: 'genshin',
      name: '原神',
      patterns: [/原神/i, /提瓦特/, /派蒙/, /深境螺旋/],
      hotwords: [
        '原神', '旅行者', '派蒙', '提瓦特', '圣遗物', '命座', '元素战技', '元素爆发',
        '蒸发', '融化', '超绽放', '激化', '深境螺旋', '纳塔', '枫丹', '至冬',
      ],
      corrections: [
        ['排蒙', '派蒙'], ['圣一物', '圣遗物'], ['深镜螺旋', '深境螺旋'], ['超站放', '超绽放'],
      ],
    },
    {
      id: 'fps',
      name: 'FPS 射击游戏',
      patterns: [/\bCS2\b/i, /\bCSGO\b/i, /无畏契约/, /\bValorant\b/i, /\bAPEX\b/i, /三角洲/, /守望先锋/, /绝地求生/, /\bPUBG\b/i, /瓦罗兰特/],
      hotwords: [
        '爆头', '压枪', '架枪', '拉枪', '烟雾弹', '闪光弹', '燃烧瓶', 'A点', 'B点',
        '中路', '回防', '残局', '下包', '拆包', '经济局', '狙击', '大招', '点位',
      ],
      corrections: [
        ['报头', '爆头'], ['压强', '压枪'], ['架强', '架枪'], ['差包', '拆包'],
      ],
    },
    {
      id: 'tech',
      name: '科技 / 编程 / AI',
      patterns: [/编程/, /代码/, /算法/, /数据库/, /科技数码/, /电脑/, /硬件/, /\bAI\b/i, /\bLLM\b/i, /Python/i, /前端/, /后端/, /开发/],
      hotwords: [
        'Python', 'JavaScript', 'TypeScript', 'AI', 'GPU', 'CPU', 'API', '大模型',
        '算法', '数据库', 'B+树', '索引', '延迟', '帧率', '显存', '量化', '部署', '开源',
      ],
      corrections: [
        ['B加数', 'B+树'], ['B加树', 'B+树'], ['所引', '索引'], ['锁隐', '索引'],
        ['显层', '显存'], ['争率', '帧率'],
      ],
    },
    {
      id: 'sports',
      name: '体育赛事',
      patterns: [/\bNBA\b/i, /\bCBA\b/i, /足球/, /篮球/, /英超/, /欧冠/, /世界杯/, /体育/, /徐静雨/],
      hotwords: [
        '三分球', '篮板', '助攻', '盖帽', '抢断', '罚球', '犯规', '季后赛', '总决赛',
        'MVP', '越位', '点球', '角球', '门将', '传中', '绝杀', '防守',
      ],
      corrections: [
        ['蓝板', '篮板'], ['住攻', '助攻'], ['强断', '抢断'], ['越味', '越位'],
      ],
    },
    {
      id: 'vtuber_live',
      name: '虚拟主播 / 娱乐直播',
      patterns: [/虚拟主播/, /电台/, /聊天室/, /娱乐/, /生活/, /团播/, /助眠/],
      hotwords: [
        '舰长', '提督', '总督', 'SC', '醒目留言', '弹幕', '粉丝牌', '房管', '连麦', 'PK', '歌回', '杂谈',
      ],
      corrections: [
        ['建长', '舰长'], ['爱斯西', 'SC'], ['醒木留言', '醒目留言'],
      ],
    },
  ];

  // 常见水词/无信息弹幕过滤表（避免污染热词列表）
  const STOPWORDS = new Set([
    '哈哈', '哈哈哈', '哈哈哈哈', '呵呵', '嘿嘿', '呜呜', '啊啊', '啊啊啊',
    '确实', '还真是', '真的', '假的', '真的吗', '不是', '是的', '可以', '不错',
    '厉害', '牛逼', '牛哇', '好帅', '好看', '可爱', '来了', '打卡', '晚安', '早安',
    '主播', '谢谢', '感谢', '加油', '卧槽', '我草', '逆天', '离谱', '绷不住',
    '哈哈哈啊', '什么', '怎么', '为什么', '这个', '那个', '就是', '但是', '然后',
    '因为', '所以', '如果', '已经', '现在', '今天', '明天', '没有', '不是吧',
    '太强了', '太菜了', '太难了', '完了', '寄了', '笑了', '笑死', '无敌', '拉了',
    '拉完了', '反转了', '开始了', '结束了', '好爽', '好难', '不懂', '知道', '不知道',
    '有点', '一般', '还好', '好像', '应该', '可能', '觉得', '感觉', '其实', '不过',
    '直播间', '点点关注', '天选福袋', '参与天选', '好礼送不停', '好礼', '福袋', '弹幕',
  ]);

  // B 站直播间常见的抽奖/系统/刷屏话术，不参与高频热词挖掘
  const SPAM_DANMAKU_RE =
    /天选福袋|参与天选|点点关注|口令红包|天选时刻|进入直播间|关注了直播间|点赞了直播间|分享了直播间|投喂了|赠送了|开通了|续费了/;

  /**
   * 根据直播间/视频元数据识别所属品类与默认词库
   * 优先级：当前分区/标题（实时准确） > 父分区/主播名/历史标签（兜底，避免旧房间标签误判）
   */
  function detectRoomCategory(meta = {}) {
    const primaryHaystack = [meta.areaName || '', meta.title || ''].join(' ').trim();
    const fallbackHaystack = [meta.parentAreaName || '', meta.anchorName || '', meta.tags || '']
      .join(' ')
      .trim();

    let matched = [];
    if (primaryHaystack) {
      for (const profile of CATEGORY_PROFILES) {
        if (profile.patterns.some((re) => re.test(primaryHaystack))) {
          matched.push(profile);
        }
      }
    }
    if (matched.length === 0 && fallbackHaystack) {
      for (const profile of CATEGORY_PROFILES) {
        if (profile.patterns.some((re) => re.test(fallbackHaystack))) {
          matched.push(profile);
        }
      }
    }

    if (matched.length === 0) {
      const fallbackLabel = [meta.parentAreaName, meta.areaName].filter(Boolean).join(' · ') || '通用直播';
      return {
        id: 'general',
        name: fallbackLabel,
        hotwords: ['弹幕', '舰长', 'SC', '粉丝牌'],
        corrections: [],
      };
    }

    // 允许叠加最多 2 个匹配品类（例如：游戏 + 体育解说，或具体游戏 + 虚拟主播）
    const primary = matched[0];
    const secondary = matched[1];
    const hotwords = dedupeList([
      ...primary.hotwords,
      ...(secondary ? secondary.hotwords.slice(0, 6) : []),
    ]);
    const corrections = [
      ...primary.corrections,
      ...(secondary ? secondary.corrections : []),
    ];

    const areaSuffix =
      meta.areaName && !primary.name.includes(meta.areaName) ? ` · ${meta.areaName}` : '';

    return {
      id: primary.id,
      name: `${primary.name}${areaSuffix}`,
      hotwords,
      corrections,
    };
  }

  function dedupeList(arr) {
    const seen = new Set();
    const out = [];
    for (const item of arr) {
      const s = String(item || '').trim();
      if (!s) continue;
      const key = s.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(s);
    }
    return out;
  }

  /**
   * 从单条弹幕文本中抽取候选词条（英文缩写/编号 + 中文短词/词组）
   */
  function extractDanmakuTokens(text) {
    const clean = String(text || '')
      .replace(/\[[^\]]+\]/g, ' ') // 去掉 B 站表情占位如 [小恐龙吧唧_什么]
      .replace(/[^\u4e00-\u9fa5A-Za-z0-9.+_-]+/g, ' ')
      .trim();
    if (!clean) return [];

    const tokens = [];

    // 1. 英文/字母数字专有名词（如 KPL、UUG、SYG、ADC、4.0、GPT）
    const enMatches = clean.match(/[A-Za-z][A-Za-z0-9.+-]{1,14}/g) || [];
    for (const m of enMatches) {
      if (
        m.length >= 2 &&
        !/^(ha|he|ww|xd|ok|no|go|gg|jj|qq|aa)+$/i.test(m) &&
        !/^(vs|to|of|in|on|at|is|it|my|me|we|he|so|up|by|or|an|as|be|do)$/i.test(m)
      ) {
        tokens.push(m);
      }
    }

    // 2. 紧凑中英混合词（如 常山UUG、3.7版本、B+树、红buff）
    const mixedMatches = clean.match(/[\u4e00-\u9fa5]{1,4}[A-Za-z0-9+]{1,6}|[A-Za-z0-9+]{1,6}[\u4e00-\u9fa5]{1,4}/g) || [];
    for (const m of mixedMatches) {
      if (m.length >= 2 && m.length <= 8 && !STOPWORDS.has(m)) {
        tokens.push(m);
      }
    }

    // 3. 中文短句与 2~4 字高频词核（支持从不同句子中挖出共同的 3~4 字角色/地名/专有名词，如“沙多里斯”）
    const zhSegs = clean.match(/[\u4e00-\u9fa5]{2,}/g) || [];
    for (const seg of zhSegs) {
      if (/^(.)\1+$/.test(seg)) continue;
      if (seg.length <= 5 && !STOPWORDS.has(seg)) {
        tokens.push(seg);
      }
      if (seg.length >= 4) {
        const limit = Math.min(seg.length, 10);
        for (let i = 0; i < limit; i++) {
          for (const n of [4, 3, 2]) {
            if (i + n > limit) continue;
            const sub = seg.slice(i, i + n);
            if (!STOPWORDS.has(sub) && !/^(.)\1+$/.test(sub)) {
              tokens.push(sub);
            }
          }
        }
      }
    }

    return dedupeList(tokens);
  }

  /**
   * 滑动窗口弹幕高频词挖掘器
   * 从最近 N 条直播弹幕中自动识别当前正在讨论的角色、战队、梗、专有名词
   */
  class LiveHotwordTracker {
    constructor(options = {}) {
      this.windowSize = options.windowSize || 140;
      this.minFreq = options.minFreq || 2;
      this.maxHotwords = options.maxHotwords || 12;
      this.messages = []; // [{ tokens, ts }]
      this.titleTokens = [];
    }

    reset() {
      this.messages = [];
    }

    setRoomTitle(title, anchorName = '', tags = '') {
      // 仅提取当前标题与主播名（不强塞可能过期的历史房间 tags）
      const combined = `${title || ''} ${anchorName || ''}`;
      this.titleTokens = extractDanmakuTokens(combined).slice(0, 6);
    }

    ingestText(text, ts = Date.now()) {
      const raw = String(text || '').trim();
      if (!raw || SPAM_DANMAKU_RE.test(raw)) return;
      const tokens = extractDanmakuTokens(raw);
      if (tokens.length === 0) return;
      this.messages.push({ tokens, ts });
      if (this.messages.length > this.windowSize) {
        this.messages.shift();
      }
    }

    getTopHotwords(limit = this.maxHotwords) {
      const counts = new Map();
      const displayForm = new Map();
      const total = this.messages.length;

      for (let i = 0; i < total; i++) {
        // 越靠近最新的弹幕权重略高（1.0 ~ 1.6）
        const recencyWeight = 1.0 + (i / Math.max(1, total)) * 0.6;
        for (const tok of this.messages[i].tokens) {
          const key = tok.toLowerCase();
          counts.set(key, (counts.get(key) || 0) + recencyWeight);
          if (!displayForm.has(key)) displayForm.set(key, tok);
        }
      }

      const ranked = [];
      for (const [key, score] of counts.entries()) {
        if (score < this.minFreq) continue;
        const word = displayForm.get(key);
        // 长度 3~6 字或含大写字母的专有名词优先于泛化 2 字词
        const specificityBonus = word.length >= 3 || /[A-Z]/.test(word) ? 1.25 : 1.0;
        ranked.push({ word, score: score * specificityBonus });
      }

      ranked.sort((a, b) => b.score - a.score || b.word.length - a.word.length);

      // 去冗余子串（如果已有“时代变了”，跳过它的子串“时代”）
      const chosen = [];
      for (const item of ranked) {
        if (chosen.some((existing) => existing.includes(item.word))) continue;
        chosen.push(item.word);
        if (chosen.length >= limit) break;
      }

      return dedupeList([...chosen, ...this.titleTokens]).slice(0, limit);
    }
  }

  /**
   * 解析用户自定义词典（支持每行或逗号/顿号分隔；支持纯热词与 错词=正词 / 错词->正词 映射）
   */
  function parseCustomDictionary(rawText) {
    const hotwords = [];
    const corrections = [];
    const raw = String(rawText || '').trim();
    if (!raw) return { hotwords, corrections };

    const entries = raw
      .split(/[\r\n,，、;；]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    for (const entry of entries) {
      const m = entry.match(/^(.+?)\s*(?:=>|->|→|=)\s*(.+)$/);
      if (m) {
        const wrong = m[1].trim();
        const right = m[2].trim();
        if (wrong && right && wrong !== right) {
          corrections.push([wrong, right]);
          hotwords.push(right);
        }
      } else if (entry.length >= 2 && entry.length <= 24) {
        hotwords.push(entry);
      }
    }

    return { hotwords: dedupeList(hotwords), corrections };
  }

  /**
   * 常见 Whisper / SenseVoice 静音幻觉与提示词回声过滤
   */
  const HALLUCINATION_PATTERNS = [
    /^(谢谢观看|感谢观看|请不吝点赞|请订阅|订阅频道|字幕由|字幕提供|中文字幕|谢谢大家|感谢收看|欢迎订阅|点赞投币收藏|优优独播剧场|明镜与点点|由\s*amara|字幕制作|本视频字幕)[，,。！!.…\s]*$/i,
    /^(thank you for watching|thanks for watching|please subscribe|like and subscribe|subtitles by|captioned by|amara\.org|you|bye\.?|okay\.?)[.!?\s]*$/i,
    /^(ご視聴ありがとうございました|チャンネル登録|お疲れ様でした|字幕)[。！!\s]*$/i,
    /^(시청해 주셔서 감사합니다|구독과 좋아요|MBC\s*뉴스)[.!?\s]*$/i,
    /^[\s.,!?;:，。！？、…·~—\-_'"()（）【】\[\]]+$/,
  ];

  const PROMPT_ECHO_PATTERNS = [
    /以下是普通话(?:直播|视频)的简体中文字幕/,
    /^简体中文[，,].*(?:直播|视频).*常见词[：:]/,
    /^常见词[：:][^。]{4,}$/,
  ];

  function cleanAsrRawText(text) {
    return String(text || '')
      .replace(/<\|[^|<>]+\|>/g, '') // 清除 SenseVoice 语言/情感标签
      .replace(/\s+/g, ' ')
      .trim();
  }

  function isHallucinationText(text) {
    const cleaned = cleanAsrRawText(text);
    if (!cleaned) return true;
    if (HALLUCINATION_PATTERNS.some((re) => re.test(cleaned))) return true;
    if (PROMPT_ECHO_PATTERNS.some((re) => re.test(cleaned))) return true;
    // 纯重复单字符噪音（如 "啊啊啊啊啊啊啊" 或 "......"）
    const stripped = cleaned.replace(/[\s.,!?;:，。！？、…]/g, '');
    if (!stripped) return true;
    if (stripped.length >= 6 && /^(.)\1+$/.test(stripped)) return true;
    return false;
  }

  /**
   * 折叠 Whisper 卡死时的异常复读循环（保留自然口语 2~3 次重复，压缩 4 次以上异常复读）
   */
  function collapseRepetitions(text) {
    let out = cleanAsrRawText(text);
    if (!out) return '';
    // 1. 单字连续重复 >= 5 次压缩为 3 次（例如 "对对对对对对对" -> "对对对"）
    out = out.replace(/([\u4e00-\u9fa5A-Za-z])\1{4,}/g, '$1$1$1');
    // 2. 2~10 字短语连续重复 >= 3 次压缩为 1 次（例如 "这波这波这波这波" -> "这波"）
    out = out.replace(/([^\s，。！？,.!?]{2,10}?)(?:[\s，,、]*\1){2,}/g, '$1');
    return out.trim();
  }

  /**
   * 跨段重叠音频导致的头尾重复文本智能拼接去重
   * 例如 prev="今天打一把逆境深塔", next="逆境深塔真的太难了" -> "真的太难了"
   */
  function dedupeOverlapText(prevText, nextText) {
    const prev = cleanAsrRawText(prevText);
    const next = cleanAsrRawText(nextText);
    if (!next) return '';
    if (!prev) return next;

    const stripEdgePunct = (s) => s.replace(/^[\s，,。！!？?、；;：:…]+|[\s，,。！!？?、；;：:…]+$/g, '');
    const prevCore = stripEdgePunct(prev);
    const nextCore = stripEdgePunct(next);
    if (!nextCore) return '';
    if (!prevCore) return next;

    // 整句完全重复或完全包含在上一句末尾（常见于 0.45s 重叠尾音）
    if (prevCore.endsWith(nextCore) || (nextCore.length <= 12 && prevCore.includes(nextCore))) {
      return '';
    }

    // 寻找 prevCore 尾部与 nextCore 头部的最长重叠（至少 2 字，最多 18 字）
    const maxLen = Math.min(18, prevCore.length, nextCore.length);
    for (let len = maxLen; len >= 2; len--) {
      const suffix = prevCore.slice(prevCore.length - len);
      if (nextCore.startsWith(suffix)) {
        const rest = nextCore.slice(len).replace(/^[\s，,、]+/, '').trim();
        return rest;
      }
    }

    return next;
  }

  /**
   * 构建紧凑的 Whisper 动态智能 Prompt（严格控制在 ~145 字以内，适配 224-token 上限）
   */
  function buildSmartAsrPrompt({
    basePrompt = '',
    category = null,
    meta = {},
    customHotwords = [],
    liveHotwords = [],
    prevSentence = '',
    maxChars = 145,
  }) {
    const parts = [];
    const catName = (category && category.name) || meta.areaName || '';
    const anchor = meta.anchorName ? `(${meta.anchorName})` : '';
    const sceneWord = meta && meta.isLive === false ? '视频' : '直播';

    if (catName) {
      parts.push(`简体中文，${catName}${sceneWord}${anchor}。`);
    } else if (basePrompt) {
      parts.push(String(basePrompt).trim());
    } else {
      parts.push(`以下是普通话${sceneWord}的简体中文字幕。`);
    }

    // 合并热词优先级：用户自定义词典 > 动态弹幕/简介热词 > 品类内置领域词库
    const combinedWords = dedupeList([
      ...(Array.isArray(customHotwords) ? customHotwords.slice(0, 8) : []),
      ...liveHotwords.slice(0, 8),
      ...((category && category.hotwords) || []).slice(0, 10),
    ]);

    if (combinedWords.length > 0) {
      parts.push(`常见词：${combinedWords.slice(0, 14).join('、')}。`);
    }

    if (basePrompt && catName && !basePrompt.includes('普通话直播的简体中文字幕')) {
      parts.push(String(basePrompt).trim().slice(0, 32));
    }

    const prevTail = String(prevSentence || '').trim().slice(-28);
    if (prevTail) {
      parts.push(prevTail);
    }

    let prompt = parts.join('');
    if (prompt.length > maxChars) {
      // 保留最关键的末尾前文 + 前部热词，确保总长安全不超限
      if (prevTail) {
        const budget = Math.max(40, maxChars - prevTail.length - 1);
        prompt = prompt.slice(0, budget) + ' ' + prevTail;
      } else {
        prompt = prompt.slice(0, maxChars);
      }
    }
    return prompt;
  }

  /**
   * 识别结果后处理同音词纠错（优先执行用户自定义纠错表，再执行品类内置词表）
   */
  function applyCategoryCorrections(text, category, customCorrections = []) {
    let out = String(text || '').trim();
    if (!out) return out;
    if (Array.isArray(customCorrections)) {
      for (const [wrong, right] of customCorrections) {
        if (wrong && right && out.includes(wrong)) {
          out = out.split(wrong).join(right);
        }
      }
    }
    if (category && Array.isArray(category.corrections)) {
      for (const [wrong, right] of category.corrections) {
        if (wrong && right && out.includes(wrong)) {
          out = out.split(wrong).join(right);
        }
      }
    }
    return out;
  }

  const TERMINAL_PUNCT_RE = /[。！？!?…]+["”」』）)\s]*$/;
  const SOFT_PUNCT_END_RE = /[，,、；;：:\s]+$/;
  const LEADING_PUNCT_RE = /^[，,。！？!?、；;：:\s]+/;

  /**
   * 判断新识别片段是否应原地拼接到上一条未说完的句子中（避免频繁换行把一句话拆碎）
   */
  function shouldMergeSentenceFragments(prevText, nextText, gapMs = 0, maxMergedChars = 36) {
    const prev = cleanAsrRawText(prevText);
    const next = cleanAsrRawText(nextText);
    if (!prev || !next) return false;
    if (gapMs > 3600) return false;
    // 上一句已有明确句末标点（。！？）且长度已足够完整，则正常换行开启新句
    if (TERMINAL_PUNCT_RE.test(prev) && prev.length >= 10) return false;
    // 上一句虽然有句号但极短（如 SenseVoice 给 3~7 字短片段强加了句号，如“好的。”“我觉得。”）且间隔很短，可继续拼接成整句
    if (TERMINAL_PUNCT_RE.test(prev) && (prev.length >= 10 || gapMs > 1800)) return false;
    if (prev.length + next.length > maxMergedChars) return false;
    return true;
  }

  /**
   * 将两段连续语音片段自然合并成一句连贯字幕
   */
  function joinSentenceFragments(prevText, nextText, gapMs = 0) {
    let prev = cleanAsrRawText(prevText);
    const next = cleanAsrRawText(nextText);
    if (!prev) return next;
    if (!next) return prev;

    // 若上一段极短且被模型强加了句号，合并时将句号柔化为逗号（或直接连接）
    if (prev.length < 10 && /[。\.]+$/.test(prev)) {
      prev = prev.replace(/[。\.]+$/, '，');
    }

    if (SOFT_PUNCT_END_RE.test(prev) || LEADING_PUNCT_RE.test(next)) {
      return `${prev}${next}`;
    }

    // 英文单词间补空格
    if (/[A-Za-z0-9]$/.test(prev) && /^[A-Za-z0-9]/.test(next)) {
      return `${prev} ${next}`;
    }

    // 明显气口停顿补逗号，连续硬切直接无缝拼接
    if (gapMs >= 850 && !TERMINAL_PUNCT_RE.test(prev)) {
      return `${prev}，${next}`;
    }
    return `${prev}${next}`;
  }

  BiliSub.CATEGORY_PROFILES = CATEGORY_PROFILES;
  BiliSub.detectRoomCategory = detectRoomCategory;
  BiliSub.extractDanmakuTokens = extractDanmakuTokens;
  BiliSub.LiveHotwordTracker = LiveHotwordTracker;
  BiliSub.parseCustomDictionary = parseCustomDictionary;
  BiliSub.cleanAsrRawText = cleanAsrRawText;
  BiliSub.isHallucinationText = isHallucinationText;
  BiliSub.collapseRepetitions = collapseRepetitions;
  BiliSub.dedupeOverlapText = dedupeOverlapText;
  BiliSub.shouldMergeSentenceFragments = shouldMergeSentenceFragments;
  BiliSub.joinSentenceFragments = joinSentenceFragments;
  BiliSub.buildSmartAsrPrompt = buildSmartAsrPrompt;
  BiliSub.applyCategoryCorrections = applyCategoryCorrections;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      CATEGORY_PROFILES,
      detectRoomCategory,
      extractDanmakuTokens,
      LiveHotwordTracker,
      parseCustomDictionary,
      cleanAsrRawText,
      isHallucinationText,
      collapseRepetitions,
      dedupeOverlapText,
      shouldMergeSentenceFragments,
      joinSentenceFragments,
      buildSmartAsrPrompt,
      applyCategoryCorrections,
    };
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
