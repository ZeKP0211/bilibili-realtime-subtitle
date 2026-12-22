(function () {
  'use strict';

  if (window.__biliSubPageBridgeLoaded) return;
  window.__biliSubPageBridgeLoaded = true;

  const BRIDGE_SOURCE = 'bili-sub-bridge';
  const CONTENT_SOURCE = 'bili-sub-content';

  function postToContent(type, payload) {
    try {
      window.postMessage({ source: BRIDGE_SOURCE, type, payload }, '*');
    } catch (_) {
      // ignore
    }
  }

  function isPlayerV2Url(url) {
    if (!url || typeof url !== 'string') return false;
    return (
      url.includes('/x/player/wbi/v2') ||
      url.includes('/x/player/v2') ||
      url.includes('/x/player/so')
    );
  }

  function handlePlayerV2Json(url, data) {
    try {
      if (!data || data.code !== 0 || !data.data) return;
      const d = data.data;
      const subtitles = d.subtitle && Array.isArray(d.subtitle.subtitles) ? d.subtitle.subtitles : [];
      postToContent('PLAYER_V2_DATA', {
        url,
        aid: d.aid || null,
        bvid: d.bvid || null,
        cid: d.cid || null,
        subtitles,
        capturedAt: Date.now(),
      });
    } catch (_) {
      // ignore
    }
  }

  // 1. Hook window.fetch passively (read-only clone)
  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = function (...args) {
      let reqUrl = '';
      try {
        const first = args[0];
        if (typeof first === 'string') reqUrl = first;
        else if (first && typeof first.url === 'string') reqUrl = first.url;
        else if (first instanceof URL) reqUrl = first.href;
      } catch (_) {}

      const promise = origFetch.apply(this, args);
      if (isPlayerV2Url(reqUrl)) {
        promise
          .then((resp) => {
            if (!resp || !resp.ok) return;
            resp
              .clone()
              .json()
              .then((json) => handlePlayerV2Json(reqUrl, json))
              .catch(() => {});
          })
          .catch(() => {});
      }
      return promise;
    };
  }

  // 2. Hook XMLHttpRequest passively
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    try {
      this.__biliSubUrl = typeof url === 'string' ? url : String(url || '');
    } catch (_) {
      this.__biliSubUrl = '';
    }
    return origOpen.call(this, method, url, ...rest);
  };

  XMLHttpRequest.prototype.send = function (...args) {
    try {
      if (isPlayerV2Url(this.__biliSubUrl)) {
        this.addEventListener('load', function () {
          try {
            if (this.status >= 200 && this.status < 300) {
              const raw = this.responseType === '' || this.responseType === 'text' ? this.responseText : null;
              const json = raw ? JSON.parse(raw) : this.response;
              if (json && typeof json === 'object') {
                handlePlayerV2Json(this.__biliSubUrl, json);
              }
            }
          } catch (_) {}
        });
      }
    } catch (_) {}
    return origSend.apply(this, args);
  };

  // 3. Extract current video meta (bvid, aid, cid, title, part) from window.__INITIAL_STATE__ or URL
  function getVideoMeta() {
    const meta = {
      url: location.href,
      bvid: '',
      aid: '',
      cid: '',
      title: document.title || '',
      p: 1,
    };

    try {
      const urlObj = new URL(location.href);
      const pParam = Number(urlObj.searchParams.get('p') || '1');
      if (Number.isFinite(pParam) && pParam >= 1) meta.p = Math.floor(pParam);

      const bvMatch = location.pathname.match(/\/video\/(BV[0-9A-Za-z]+)/i);
      if (bvMatch) meta.bvid = bvMatch[1];

      const avMatch = location.pathname.match(/\/video\/av(\d+)/i);
      if (avMatch) meta.aid = avMatch[1];

      // 直播间信息提取（live.bilibili.com）
      if (location.hostname === 'live.bilibili.com') {
        meta.isLive = true;
        const roomMatch = location.pathname.match(/\/(?:blanc\/)?(\d+)/);
        if (roomMatch) meta.roomId = roomMatch[1];
        const neptune = window.__NEPTUNE_IS_MY_WAIFU__;
        if (neptune && typeof neptune === 'object') {
          const initRoomId = neptune.roomInitRes?.data?.room_id;
          const roomInfo = neptune.roomInfoRes?.data?.room_info;
          const anchorInfo = neptune.roomInfoRes?.data?.anchor_info?.base_info;
          if (initRoomId || roomInfo?.room_id) meta.roomId = String(initRoomId || roomInfo.room_id);
          if (roomInfo?.title) meta.title = roomInfo.title;
          if (anchorInfo?.uname) meta.anchorName = anchorInfo.uname;
          if (roomInfo?.parent_area_name) meta.parentAreaName = roomInfo.parent_area_name;
          if (roomInfo?.area_name) meta.areaName = roomInfo.area_name;
          if (roomInfo?.tags) meta.tags = String(roomInfo.tags);
        }
        // DOM 兜底补充直播间标题、分区、主播名
        if (!meta.title) {
          const titleEl = document.querySelector('.live-title .text, .header-info-ctnr .live-title, .room-title');
          if (titleEl && titleEl.textContent) meta.title = titleEl.textContent.trim();
        }
        if (!meta.areaName) {
          const areaEl = document.querySelector('.live-area-link, .area-link, a[href*="area-tags"]');
          if (areaEl && areaEl.textContent) meta.areaName = areaEl.textContent.trim();
        }
        if (!meta.anchorName) {
          const anchorEl = document.querySelector('.room-owner-username, .anchor-name');
          if (anchorEl && anchorEl.textContent) meta.anchorName = anchorEl.textContent.trim();
        }
      }

      const urlBvid = bvMatch ? bvMatch[1] : '';
      const urlAid = avMatch ? avMatch[1] : '';
      const epMatch = location.pathname.match(/\/bangumi\/play\/(ep\d+|ss\d+)/i);
      const urlEpId = epMatch ? epMatch[1] : '';

      const state = window.__INITIAL_STATE__;
      if (state && typeof state === 'object') {
        // 普通视频页：必须校验 __INITIAL_STATE__.videoData 与当前 URL 的 BV/AV 一致，防止 B 站 SPA 切换视频后读到上个视频的旧 cid/bvid
        if (state.videoData) {
          const vd = state.videoData;
          const bvidMatches = !urlBvid || (vd.bvid && vd.bvid.toLowerCase() === urlBvid.toLowerCase());
          const aidMatches = !urlAid || (vd.aid && String(vd.aid) === urlAid);
          meta.isLive = false;
          if (bvidMatches && aidMatches) {
            meta.bvid = vd.bvid || meta.bvid;
            meta.aid = vd.aid ? String(vd.aid) : meta.aid;
            meta.title = vd.title || meta.title;
            if (vd.desc) meta.desc = String(vd.desc).slice(0, 260);
            if (vd.tname) meta.areaName = vd.tname;
            if (vd.owner && vd.owner.name) meta.anchorName = vd.owner.name;
            if (Array.isArray(state.tags)) {
              meta.tags = state.tags.map((t) => t && t.tag_name).filter(Boolean).join(',');
            }
            if (Array.isArray(vd.pages) && vd.pages.length > 0) {
              const pageObj = vd.pages.find((pg) => Number(pg.page) === meta.p) || vd.pages[meta.p - 1] || vd.pages[0];
              if (pageObj && pageObj.cid) meta.cid = String(pageObj.cid);
              if (pageObj && pageObj.part && pageObj.part !== meta.title) meta.partTitle = String(pageObj.part);
            } else if (vd.cid) {
              meta.cid = String(vd.cid);
            }
          } else {
            // SPA 切到新视频但 __INITIAL_STATE__ 尚未刷新：保留新 URL 的 bvid/aid，清空旧 cid 让后台按新 bvid 解析，同时从 DOM 读新标题
            const h1 = document.querySelector('h1.video-title, .video-title');
            if (h1 && h1.textContent) meta.title = h1.textContent.trim();
          }
        }
        // 番剧 / 影视页
        if (!meta.cid && state.epInfo) {
          const ep = state.epInfo;
          const epMatches = !urlEpId || !urlEpId.toLowerCase().startsWith('ep') || `ep${ep.id}` === urlEpId.toLowerCase();
          if (epMatches) {
            meta.aid = ep.aid ? String(ep.aid) : meta.aid;
            meta.cid = ep.cid ? String(ep.cid) : meta.cid;
            meta.bvid = ep.bvid || meta.bvid;
            meta.title = ep.share_copy || ep.long_title || ep.title || meta.title;
          }
        }
        // 播单 / 稍后再看页
        if (!meta.cid && state.resourceList && state.cid) {
          const listBvidMatches = !urlBvid || (state.bvid && state.bvid.toLowerCase() === urlBvid.toLowerCase());
          if (listBvidMatches) {
            meta.cid = String(state.cid);
            meta.aid = state.aid ? String(state.aid) : meta.aid;
            meta.bvid = state.bvid || meta.bvid;
          }
        }
      }

      // 兜底：仅当当前 URL 不含新 bvid 或 __playinfo__ 与之不冲突时采用
      if (!meta.cid && !urlBvid && window.__playinfo__ && window.__playinfo__.data && window.__playinfo__.data.cid) {
        meta.cid = String(window.__playinfo__.data.cid);
      }
    } catch (_) {}

    return meta;
  }

  // 4. Hook SPA history navigation
  function notifyRouteChange() {
    setTimeout(() => {
      postToContent('ROUTE_CHANGED', getVideoMeta());
    }, 120);
  }

  const origPushState = history.pushState;
  history.pushState = function (...args) {
    const ret = origPushState.apply(this, args);
    notifyRouteChange();
    return ret;
  };

  const origReplaceState = history.replaceState;
  history.replaceState = function (...args) {
    const ret = origReplaceState.apply(this, args);
    notifyRouteChange();
    return ret;
  };

  window.addEventListener('popstate', notifyRouteChange);

  // 5. Respond to content script requests
  window.addEventListener('message', (event) => {
    if (event.source !== window || !event.data || event.data.source !== CONTENT_SOURCE) return;
    if (event.data.type === 'REQUEST_VIDEO_META') {
      postToContent('VIDEO_META', getVideoMeta());
    }
  });
})();
