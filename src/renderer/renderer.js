'use strict';
(() => {
  const $ = (id) => document.getElementById(id);
  const Sync = window.WatchPartySync;
  const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const HEARTBEAT_MS = 2000;
  const COOLDOWN_MS = 1500; // ignore heartbeat corrections right after we seeked

  const st = {
    client: null,
    channel: null,
    clientId: crypto.randomUUID(),
    name: '',
    code: null,
    isHost: false,
    local: { pos: null, pause: true, speed: 1, duration: null, path: null },
    localFile: null, // { name, size } of a file this user opened
    hostMedia: null, // host only: what we announce to the room
    remoteMedia: null, // guest only: what the host announced
    cooldownUntil: 0,
    heartbeat: null,
    guestControl: true, // host setting: may guests pause / seek / change speed for everyone?
    applied: {}, // guest: changes we made ourselves while following the host (not user actions)
    progSeekUntil: 0, // guest: restarts before this time come from our own sync seeks
    controlHoldUntil: 0, // guest: ignore host heartbeats right after sending a control
    playbackStarted: false, // guest: first restart after a load is not a user seek
  };

  // ---------- small UI helpers ----------
  function setStatus(text, kind) {
    const el = $('status');
    el.textContent = text;
    el.className = 'chip' + (kind ? ' ' + kind : '');
  }
  function addMessage(author, text, system) {
    const div = document.createElement('div');
    if (system) {
      div.className = 'sys';
      div.textContent = text;
    } else {
      const b = document.createElement('b');
      b.textContent = author + ': ';
      div.append(b, document.createTextNode(text));
    }
    const box = $('messages');
    box.appendChild(div);
    box.scrollTop = box.scrollHeight;
  }
  function showWarning(text) {
    const el = $('warning');
    el.textContent = text || '';
    el.classList.toggle('hidden', !text);
  }
  // Web links (YouTube etc.) take 10-15 s to resolve while mpv's window stays empty.
  function showMedia(label, loading) {
    st.mediaLabel = label;
    if (st.isHost) st.changeOpen = false; // picked: fold the picker away again
    $('mediaInfo').textContent = loading
      ? `Loading ${label} (web links can take 10-15 seconds)...`
      : label;
    updateMediaUi();
  }
  // ---------- "the video is changing" ----------
  // Switching takes a few seconds (longer for web links), so everyone is told straight away: a line
  // in the sidebar and a message on the video itself, until the new video is actually playing.
  const NOTICE_MAX_MS = 90000;
  function showNotice(name) {
    clearTimeout(st.changing && st.changing.timer);
    st.changing = { name, expect: null, timer: setTimeout(clearNotice, NOTICE_MAX_MS) };
    $('notice').textContent = st.isHost ? 'Changing the video…' : 'The host is changing the video…';
    $('notice').classList.remove('hidden');
    window.api.mpvNotice(st.isHost ? 'host' : 'guest');
    updateMediaUi();
  }
  function clearNotice() {
    if (!st.changing) return;
    clearTimeout(st.changing.timer);
    st.changing = null;
    $('notice').classList.add('hidden');
    window.api.mpvNotice(null);
    updateMediaUi();
  }
  // The new video is being loaded: keep the notice until that one starts playing.
  function noticeExpects(target) {
    if (!st.changing) return;
    st.changing.expect = target;
    window.api.mpvNotice(st.isHost ? 'host' : 'guest'); // the player may only just have opened
  }
  // Before a video is open, the picker is the big card in the middle of the window. Afterwards it
  // lives in the sidebar, behind "Change video". The elements move, so their handlers stay.
  function updateMediaUi() {
    const inRoom = !!st.inRoom;
    const loaded = !!st.mediaLabel;
    document.body.classList.toggle('has-media', loaded);
    const slot = $(loaded ? 'changeSlot' : 'pickerSlot');
    if ($('mediaPicker').parentElement !== slot) slot.appendChild($('mediaPicker'));
    const streamSlot = $(loaded || !inRoom ? 'streamSlot' : 'pickerStream');
    if ($('streamRow').parentElement !== streamSlot) streamSlot.appendChild($('streamRow'));
    $('pickerCard').classList.toggle('hidden', !inRoom || loaded);
    $('mediaActions').classList.toggle('hidden', !loaded);
    if (st.local) renderTracks();
    $('changeSlot').classList.toggle('hidden', !loaded || !st.changeOpen);
    $('changeBtn').setAttribute('aria-expanded', String(!!st.changeOpen));
    $('changeBtn').textContent = st.changeOpen ? 'Cancel' : 'Change video';
    $('urlRow').classList.toggle('hidden', !st.isHost); // only the host picks links
    const m = st.isHost ? null : st.remoteMedia;
    const file = !!m && m.kind === 'file';
    $('openFile').textContent = st.isHost ? 'Choose a video file' : 'Open my copy of the file';
    $('openFile').classList.toggle('secondary', file && !!m.stream);
    $('mediaPicker').classList.toggle('hidden', !st.isHost && !file && !loaded);
    $('pickerTitle').textContent = st.isHost ? 'What are we watching?' : st.changing ? 'The host is changing the video…' : file ? 'Movie time' : st.hostOverdue && !hostId() ? 'No host in this room' : 'Waiting for the host to pick a video';
    $('pickerHint').textContent = file ? `The host is playing "${m.name}" (${fmtSize(m.size)}).` : '';
    $('pickerHint').classList.toggle('hidden', !file);
  }
  function fmtTime(s) {
    s = Math.max(0, Math.floor(s));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    const mm = String(m).padStart(h ? 2 : 1, '0'), ss = String(sec).padStart(2, '0');
    return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
  }
  function fmtSize(bytes) {
    return bytes >= 1e9 ? (bytes / 1e9).toFixed(2) + ' GB' : (bytes / 1e6).toFixed(0) + ' MB';
  }
  function renderMembers() {
    const line = $('members');
    line.textContent = '';
    if (!st.channel) return;
    const all = Object.values(st.channel.presenceState()).flat();
    const others = all.filter((m) => m.id !== st.clientId).map((m) => (m.name || 'Guest') + (m.host ? ' (host)' : ''));
    line.textContent = others.length ? 'With ' + others.join(', ') : 'Just you so far';
    if (st.call) st.call.onPresence(all); // who is in the video chat follows the same list
  }

  // ---------- sidebar: resize, collapse ----------
  // The page draws the sidebar, the main process places mpv's window; both use shared/layout.js.
  // The main process has the final say on the width (a small window forces it narrower).
  const Layout = window.WatchPartyLayout;
  const SIDE_W_KEY = 'wp.sidebarW';
  const SIDE_HIDDEN_KEY = 'wp.sidebarHidden';
  const savedW = localStorage.getItem(SIDE_W_KEY); // null on a first run: Number(null) would be 0 and clamp to the minimum
  const sidebar = {
    width: Layout.clampSidebar(savedW === null ? Layout.DEFAULT_SIDE : Number(savedW), window.innerWidth),
    collapsed: localStorage.getItem(SIDE_HIDDEN_KEY) === '1',
    dragging: false,
  };
  function applySidebar() {
    document.documentElement.style.setProperty('--side-w', sidebar.width + 'px');
    document.body.classList.toggle('collapsed', sidebar.collapsed);
    $('rail').classList.toggle('hidden', !sidebar.collapsed);
  }
  function pushSidebar(save) {
    window.api.layoutSet({ width: sidebar.width, collapsed: sidebar.collapsed });
    if (save) {
      localStorage.setItem(SIDE_W_KEY, String(sidebar.width));
      localStorage.setItem(SIDE_HIDDEN_KEY, sidebar.collapsed ? '1' : '0');
    }
  }
  function setCollapsed(on) {
    sidebar.collapsed = on;
    applySidebar();
    pushSidebar(true);
  }
  window.api.onLayout((l) => {
    if (sidebar.dragging || !l) return; // our own drag is the newest word
    sidebar.width = l.width;
    sidebar.collapsed = l.collapsed;
    applySidebar();
  });
  $('sideHide').onclick = () => setCollapsed(true);
  $('railShow').onclick = () => setCollapsed(false);
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'b') {
      e.preventDefault();
      setCollapsed(!sidebar.collapsed);
    }
  });
  $('resizer').addEventListener('pointerdown', (e) => {
    if (sidebar.collapsed) return;
    e.preventDefault();
    sidebar.dragging = true;
    $('resizer').classList.add('dragging');
    $('resizer').setPointerCapture(e.pointerId);
  });
  $('resizer').addEventListener('pointermove', (e) => {
    if (!sidebar.dragging) return;
    // distance from the window's right edge to the pointer = new sidebar width
    sidebar.width = Layout.clampSidebar(window.innerWidth - e.clientX - Layout.HANDLE_W / 2, window.innerWidth);
    applySidebar();
    pushSidebar(false);
  });
  const endDrag = () => {
    if (!sidebar.dragging) return;
    sidebar.dragging = false;
    $('resizer').classList.remove('dragging');
    pushSidebar(true);
  };
  $('resizer').addEventListener('pointerup', endDrag);
  $('resizer').addEventListener('pointercancel', endDrag);
  $('resizer').addEventListener('dblclick', () => {
    sidebar.width = Layout.DEFAULT_SIDE;
    applySidebar();
    pushSidebar(true);
  });
  applySidebar();
  pushSidebar(false);
  // Long status texts are cut after a few lines; the full text stays available as a tooltip.
  new MutationObserver(() => { $('mediaInfo').title = $('mediaInfo').textContent; }).observe($('mediaInfo'), { childList: true, characterData: true, subtree: true });

  // ---------- messaging ----------
  function broadcast(event, payload) {
    if (st.channel) st.channel.send({ type: 'broadcast', event, payload });
  }
  // ---------- sync messages: direct to each other when possible, through Supabase when not ----------
  const DirectUtil = window.WatchPartyDirectUtil;
  const roomMembers = () => (st.channel ? Object.values(st.channel.presenceState()).flat() : []);
  const guestIds = () => roomMembers().filter((m) => !m.host && m.id !== st.clientId).map((m) => m.id);
  const hostId = () => (roomMembers().find((m) => m.host) || {}).id;

  function sync(event, payload) {
    if (!st.channel || !st.direct) return;
    if (!st.isHost) {
      if (!st.direct.send(hostId(), event, payload)) broadcast(event, payload);
      return;
    }
    const ids = guestIds();
    const route = DirectUtil.hostRoute(ids, st.direct.isOpen);
    if (route === 'direct') for (const id of ids) st.direct.send(id, event, payload);
    else if (route === 'cloud') broadcast(event, payload);
  }

  // Which way updates are going right now, shown as the tooltip of the "Connected" chip.
  function showRoute() {
    const ids = st.isHost ? guestIds() : [hostId()].filter(Boolean);
    const direct = ids.filter((id) => st.direct && st.direct.isOpen(id)).length;
    $('status').title = !ids.length ? '' : direct === ids.length ? 'Sync: direct' : direct ? `Sync: direct with ${direct} of ${ids.length}` : 'Sync: through Supabase';
  }

  // A message that arrived over the direct connection. Each side accepts only what the other may send.
  function onDirect(from, event, payload) {
    if (st.isHost) {
      if (event === 'request-state') onStateRequest(payload, from);
      else if (event === 'control' && payload) {
        onControl(payload);
        relayControl(payload, from);
      }
      return;
    }
    if (from !== hostId()) return;
    if (event === 'state') onRemoteState(payload);
    else if (event === 'media') onRemoteMedia(payload);
    else if (event === 'changing') onRemoteChanging(payload);
    else if (event === 'settings') onRemoteSettings(payload);
    else if (event === 'control') onControl(payload);
  }

  // Friends only talk to the host directly, so the host passes "who did what" on to the others.
  function relayControl(c, from) {
    if (!st.guestControl) return;
    const others = guestIds().filter((id) => id !== from);
    const msg = { ...c, from };
    const route = DirectUtil.hostRoute(others, st.direct.isOpen);
    if (route === 'direct') for (const id of others) st.direct.send(id, 'control', msg);
    else if (route === 'cloud') broadcast('control', msg);
  }

  function sendState(reason, pos = st.local.pos) {
    if (!st.isHost || pos == null || !st.local.path) return;
    sync('state', { pos, pause: st.local.pause, speed: st.local.speed, reason });
  }
  // A seek is passed on the moment it starts, not after the player has finished it.
  const hostSeeked = DirectUtil.throttle((pos) => sendState('seek', pos), 250);
  const guestSeeked = DirectUtil.throttle((pos) => sendControl({ seek: pos }), 400);
  function announceMedia() {
    if (!st.isHost || !st.hostMedia) return;
    const media = { ...st.hostMedia };
    if (media.kind === 'file') media.duration = st.local.duration;
    sync('media', media);
    sendState('media');
  }

  // ---------- guest: follow the host ----------
  // "Sync now": snap to the host immediately, even for small drift (normal sync tolerates ~0.3 s).
  const FORCE_SYNC = { softThreshold: 0.15, hardThreshold: 0.15 };

  function syncNow() {
    if (st.isHost || !st.channel) return;
    st.syncRequested = true;
    clearTimeout(st.syncTimer);
    st.syncTimer = setTimeout(() => {
      if (st.syncRequested) addMessage('', 'No answer from the host. Are they still in the room?', true);
      st.syncRequested = false;
    }, 3000);
    sync('request-state', { hasMedia: !!st.local.path });
    const btn = $('syncNow');
    btn.disabled = true;
    btn.textContent = 'Syncing…';
    setTimeout(() => {
      btn.disabled = false;
      btn.textContent = 'Sync now';
    }, 1000);
  }

  // Host side: a guest asked for the current state (and the media, if they have none yet).
  // "from" is set when the request came over the direct connection; the answer goes back the same way.
  function onStateRequest(req, from) {
    if (!st.isHost) return;
    const reply = (event, payload) => (from ? st.direct.send(from, event, payload) : broadcast(event, payload));
    if (st.hostMedia && !(req && req.hasMedia)) {
      const media = { ...st.hostMedia };
      if (media.kind === 'file') media.duration = st.local.duration;
      reply('media', media);
    }
    if (st.local.path && st.local.pos != null) reply('state', { pos: st.local.pos, pause: st.local.pause, speed: st.local.speed, reason: 'sync' });
  }

  function onRemoteState(p) {
    if (st.isHost || !st.local.path || st.local.pos == null) return;
    const now = Date.now();
    // Right after we sent a control, the host's next heartbeat is still the old state.
    if (p.reason === 'beat' && (now < st.cooldownUntil || now < st.controlHoldUntil)) return;
    let options;
    if (p.reason === 'sync' && st.syncRequested) {
      options = FORCE_SYNC;
      st.syncRequested = false;
      clearTimeout(st.syncTimer);
    }
    const act = Sync.computeAction(st.local, p, options);
    // Offer "Sync now" only when we stay out of step for two updates in a row.
    const off = st.local.pause !== p.pause || Math.abs(st.local.pos - p.pos) > 1.5;
    st.offBeats = off ? (st.offBeats || 0) + 1 : 0;
    $('syncNow').classList.toggle('hidden', st.offBeats < 2);
    // Remember what we change ourselves, so it is not mistaken for the user's own action.
    if (act.pause !== undefined) {
      st.applied.pause = { value: act.pause, until: now + APPLIED_MS };
      window.api.mpvSet('pause', act.pause);
    }
    if (act.seek !== undefined) {
      st.cooldownUntil = now + COOLDOWN_MS;
      st.progSeekUntil = now + PROG_SEEK_MS;
      st.syncSeekTo = act.seek;
      window.api.mpvSeek(act.seek);
    }
    if (act.speed !== undefined) {
      st.applied.speed = { value: act.speed, until: now + APPLIED_MS };
      window.api.mpvSet('speed', act.speed);
    }
  }

  // ---------- shared control: anyone may pause / seek / change speed ----------
  const APPLIED_MS = 1500;
  const PROG_SEEK_MS = 3000;
  const CONTROL_HOLD_MS = 2500;

  // A guest used mpv's own controls: tell the room. The host applies it and everyone follows.
  function sendControl(change) {
    if (st.isHost || !st.guestControl) return;
    st.controlHoldUntil = Date.now() + CONTROL_HOLD_MS;
    sync('control', { name: st.name, ...change });
  }

  // Everyone sees who did what; the host also carries it out (if it allows guest control).
  function onControl(c) {
    if (!c || typeof c !== 'object' || c.from === st.clientId) return; // my own, passed back
    if (st.isHost && !st.guestControl) return;
    const who = String(c.name || 'Someone').slice(0, 24);
    if (typeof c.pause === 'boolean') addMessage('', `${who} ${c.pause ? 'paused' : 'resumed'} the video`, true);
    if (typeof c.seek === 'number' && Number.isFinite(c.seek)) addMessage('', `${who} jumped to ${fmtTime(c.seek)}`, true);
    if (typeof c.speed === 'number' && Number.isFinite(c.speed)) addMessage('', `${who} set the speed to ${c.speed.toFixed(2)}x`, true);
    if (!st.isHost || !st.local.path) return;
    if (typeof c.pause === 'boolean') window.api.mpvSet('pause', c.pause);
    if (typeof c.speed === 'number' && Number.isFinite(c.speed)) window.api.mpvSet('speed', c.speed);
    if (typeof c.seek === 'number' && Number.isFinite(c.seek)) window.api.mpvSeek(c.seek);
  }

  // Guest side: decide whether an mpv change was the user's own doing.
  function detectGuestChange(name, data) {
    if (st.isHost || !st.guestControl || !st.local.path || !st.playbackStarted) return;
    const a = st.applied[name];
    if (a && Date.now() < a.until && Math.abs(Number(a.value) - Number(data)) < 0.001) return; // our own change
    if (name === 'pause') sendControl({ pause: data === true });
    else if (name === 'speed' && typeof data === 'number') sendControl({ speed: data });
  }

  function onSeeking(pos) {
    if (!st.playbackStarted || typeof pos !== 'number') return; // loading a file also seeks
    const jumped = st.local.pos == null || Math.abs(pos - st.local.pos) > 1; // switching tracks also seeks, in place
    st.local.pos = pos; // known at once, so an update about this same jump doesn't seek again
    if (st.isHost) return hostSeeked(pos);
    // Only the seek that matches our own correction is ignored; any other is the user's.
    if (Date.now() < st.progSeekUntil && Math.abs(pos - st.syncSeekTo) < 1.5) return;
    if (jumped && st.guestControl && st.local.path) guestSeeked(pos);
  }

  function sendSettings() {
    if (st.isHost) sync('settings', { guestControl: st.guestControl });
  }

  function updateControlUi() {
    $('controlInfo').textContent = st.guestControl
      ? 'Everyone can pause, seek and change the speed.'
      : 'Only the host controls playback.';
  }

  function onRemoteSettings(s) {
    if (st.isHost || !s) return;
    const next = s.guestControl !== false;
    if (next !== st.guestControl) {
      addMessage('', next ? 'The host lets everyone control playback.' : 'The host turned off guest control: only the host controls playback.', true);
    }
    st.guestControl = next;
    updateControlUi();
  }

  // The host is picking another video: sent before anything is loaded.
  function onRemoteChanging(c) {
    if (st.isHost || !c) return;
    if (c.failed) return clearNotice();
    showNotice(String(c.name || ''));
  }

  async function onRemoteMedia(m) {
    if (st.isHost) return;
    st.remoteMedia = m;
    if (m.kind === 'url') {
      showMedia(m.url, true);
      if (st.local.path !== m.url) {
        st.playbackStarted = false; // loading resets the player; don't read that as a user action
        if (!st.changing) showNotice(m.url);
        noticeExpects(m.url);
        await stopStream(); // a link replaces a stream from the host
        const res = await window.api.mpvLoad(m.url);
        if (!res.ok) {
          if (res.needTools) openTools();
          showWarning(res.error);
          st.mediaLabel = null;
          clearNotice();
          updateMediaUi();
        } else {
          noticeExpects(m.url);
        }
      } else if (st.changing && !st.changing.expect) {
        clearNotice(); // already on that video
      }
    } else {
      $('mediaInfo').textContent = `Host is playing "${m.name}" (${fmtSize(m.size)}).`;
      updateMediaUi();
      checkFileMatch();
      // The host picked something else while we were streaming: follow along if it can be streamed too.
      const wasStreaming = !!st.streamingKey && st.streamingKey !== mediaKey(m);
      if (wasStreaming) await stopStream(false);
      updateStreamOffer();
      if (wasStreaming && m.stream && !st.localFile) startStream(m);
      else if (st.changing && st.changing.name === m.name) clearNotice(); // nothing to load here
    }
  }

  // ---------- subtitles ----------
  // Anyone can add a subtitle file to their own player. A copy (up to 150 KB) can also go to the
  // room: everyone who accepts it gets it as an extra subtitle track, switched on. The host keeps
  // the latest one and sends it again to friends who join later.
  const Subs = window.WatchPartySubs;
  st.pendingSubs = []; // received before our video was open
  let lastSubAt = 0;

  async function applySub(p, from) {
    const r = await window.api.subAdd(p);
    if (r.ok) return addMessage('', `${from} shared subtitles: ${p.name}`, true);
    if (/No video/.test(r.error || '')) {
      st.pendingSubs.push({ p, from });
      return addMessage('', `${from} shared subtitles (${p.name}). They load as soon as your video opens.`, true);
    }
    showWarning('Could not load the shared subtitles: ' + (r.error || 'unknown error'));
  }

  function flushSubs() {
    const todo = st.pendingSubs.splice(0);
    for (const { p, from } of todo) applySub(p, from);
  }

  function onRemoteSub(p) {
    if (!Subs.validShare(p)) return;
    if (st.isHost) st.sharedSub = { name: p.name, data: p.data }; // for friends who join later
    if (!$('subAccept').checked) return;
    const now = Date.now();
    if (now - lastSubAt < 3000) return; // a friend can't flood us
    lastSubAt = now;
    applySub({ name: p.name, data: p.data }, String(p.from || 'A friend').slice(0, 24));
  }

  async function addSubtitleFile() {
    const r = await window.api.subPick();
    if (r.canceled) return;
    if (!r.ok) return showWarning(r.error || 'Could not add the subtitles.');
    showWarning('');
    addMessage('', `Subtitles added for you: ${r.name}`, true);
    if (!$('subShare').checked || !st.channel) return;
    if (!r.data) return addMessage('', 'That file is over 150 KB, so it was not shared. Only you see it.', true);
    const payload = { name: r.name, data: r.data };
    if (st.isHost) st.sharedSub = payload;
    broadcast('sub', { from: st.name, ...payload });
    addMessage('', 'You shared them with the room.', true);
  }

  // ---------- audio and subtitle menus (your own choice, never sent to the room) ----------
  const Tracks = window.WatchPartyTracks;
  const TIP_KEY = 'wp.playerTipSeen';
  function fillSelect(el, choices) {
    el.textContent = '';
    for (const c of choices) {
      const o = document.createElement('option');
      o.value = String(c.id);
      o.textContent = c.label;
      o.selected = !!c.selected;
      el.appendChild(o);
    }
  }
  function renderTracks() {
    const audio = Tracks.options(st.local.tracks, 'audio');
    const subs = Tracks.options(st.local.tracks, 'sub');
    const loaded = !!st.mediaLabel && Array.isArray(st.local.tracks) && st.local.tracks.length > 0;
    $('tracks').classList.toggle('hidden', !loaded);
    $('playerTip').classList.toggle('hidden', !loaded || !!localStorage.getItem(TIP_KEY));
    fillSelect($('audioSel'), audio.length ? audio : [{ id: 'no', label: 'No sound' }]);
    $('audioSel').disabled = audio.length < 2;
    fillSelect($('subSel'), [
      { id: 'no', label: 'Off', selected: !subs.some((s) => s.selected) },
      ...subs,
      { id: 'add', label: 'Add a subtitle file…' },
    ]);
  }
  const trackValue = (v) => (v === 'no' ? 'no' : Number(v));
  $('audioSel').addEventListener('change', (e) => window.api.mpvSet('aid', trackValue(e.target.value)));
  $('subSel').addEventListener('change', (e) => {
    if (e.target.value !== 'add') return window.api.mpvSet('sid', trackValue(e.target.value));
    renderTracks(); // keep showing what is selected while the file picker is open
    addSubtitleFile();
  });
  $('tipOk').addEventListener('click', () => {
    localStorage.setItem(TIP_KEY, '1');
    $('playerTip').classList.add('hidden');
  });

  // ---------- streaming a file from the host ----------
  // Host: friends who don't have the file can stream it from this PC (peer to peer, original quality).
  // Guest: a button appears when the host's file can be streamed and you haven't opened your own copy.
  const mediaKey = (m) => m.name + '|' + m.size;
  const speed = (bps) => (bps >= 1e6 ? (bps / 1e6).toFixed(1) + ' MB/s' : Math.round(bps / 1e3) + ' KB/s');

  function applyShare() {
    if (!st.isHost || !st.stream) return;
    const m = st.hostMedia;
    const on = !!m && m.kind === 'file' && $('streamHost').checked;
    if (m && m.kind === 'file') m.stream = on;
    st.stream.setShare(on ? { name: m.name, size: m.size } : null);
  }

  function updateStreamOffer() {
    const m = st.remoteMedia;
    const offer = !st.isHost && !!m && m.kind === 'file' && !!m.stream && !st.localFile && !st.streamStarting;
    $('streamRow').classList.toggle('hidden', !offer);
    if (offer) $('watchStream').textContent = `Watch the host's stream (${fmtSize(m.size)})`;
    $('watchStream').disabled = false;
    updateMediaUi();
  }

  async function startStream(m) {
    const host = Object.values(st.channel.presenceState()).flat().find((p) => p.host);
    if (!host) return showWarning('The host is not in the room right now.');
    st.streamStarting = true;
    st.lostShown = false;
    showWarning('');
    $('streamRow').classList.add('hidden');
    $('streamInfo').textContent = 'Connecting to the host…';
    $('streamInfo').classList.remove('hidden');
    const ok = await st.stream.startWatching(host.id, { name: m.name, size: m.size });
    if (!ok) {
      clearNotice();
      st.streamStarting = false;
      $('streamInfo').classList.add('hidden');
      if (!st.lostShown) showWarning('Could not connect to the host. Their network may block direct connections (a relay server would fix that), or they turned streaming off.');
      return updateStreamOffer();
    }
    st.playbackStarted = false; // loading resets the player; don't read that as a user action
    const res = await window.api.streamPlay({ name: m.name, size: m.size });
    st.streamStarting = false;
    if (!res.ok) {
      clearNotice();
      st.stream.stopWatching();
      $('streamInfo').classList.add('hidden');
      if (res.needTools) openTools();
      showWarning(res.error);
      return updateStreamOffer();
    }
    window.WatchPartyStream.lastUrl = res.url; // for tests
    noteGlue(res);
    noticeExpects(res.url);
    if (st.local.path === res.url && st.local.duration != null) clearNotice(); // already playing
    st.localFile = { name: m.name, size: m.size };
    st.streamingKey = mediaKey(m);
    showMedia(m.name, false);
    checkFileMatch();
    updateStreamOffer();
    addMessage('', `Streaming "${m.name}" from the host.`, true);
  }

  // Stop streaming (we're loading something else, or the host moved on).
  async function stopStream(clearInfo = true) {
    if (!st.streamingKey && !st.stream.isWatching()) return;
    st.streamingKey = null;
    st.localFile = null;
    st.stream.stopWatching();
    await window.api.streamStop();
    if (clearInfo) $('streamInfo').classList.add('hidden');
  }

  function showStreamStats(s) {
    if (!st.streamingKey) return;
    const el = $('streamInfo');
    el.classList.remove('hidden');
    if (s.reconnecting || !s.connected) return void (el.textContent = 'Connection to the host dropped. Reconnecting…');
    const cache = typeof st.local.cache === 'number' ? ` · ${Math.round(st.local.cache)} s buffered ahead` : '';
    el.textContent = `Streaming from the host: ${speed(s.rate)}${cache}`;
  }

  function showHostStats(list) {
    const el = $('streamHostInfo');
    el.classList.toggle('hidden', !list.length);
    el.textContent = list.length ? 'Streaming to ' + list.map((v) => `${v.name} (${speed(v.rate)})`).join(', ') : '';
  }

  $('watchStream').addEventListener('click', () => {
    if (st.remoteMedia && st.remoteMedia.stream) startStream(st.remoteMedia);
  });
  $('streamHost').addEventListener('change', () => {
    applyShare();
    if (st.isHost && st.hostMedia && st.hostMedia.kind === 'file') {
      announceMedia();
      addMessage('', $('streamHost').checked ? 'Friends can now stream this file from you.' : 'Streaming from you is off.', true);
    }
  });

  function checkFileMatch() {
    const m = st.remoteMedia;
    if (!m || m.kind !== 'file' || !st.localFile) return showWarning('');
    const sizeOk = m.size === st.localFile.size;
    const durOk = m.duration == null || st.local.duration == null || Math.abs(m.duration - st.local.duration) < 1;
    showWarning(sizeOk && durOk ? '' : 'Your file differs from the host\'s (size or duration). Playback may drift out of sync.');
  }

  // ---------- mpv events ----------
  const PROP_MAP = { 'time-pos': 'pos', pause: 'pause', speed: 'speed', duration: 'duration', path: 'path', 'video-params/h': 'videoHeight', 'demuxer-cache-duration': 'cache', 'track-list': 'tracks' };

  window.api.onMpv((ev) => {
    if (ev.kind === 'prop') {
      const key = PROP_MAP[ev.name];
      if (!key) return;
      st.local[key] = ev.data;
      if (key === 'tracks') renderTracks();
      if (st.isHost && (ev.name === 'pause' || ev.name === 'speed')) sendState(ev.name);
      if (ev.name === 'path') st.playbackStarted = false; // a new file: its first restart is not a user seek
      if (ev.name === 'video-params/h') showPicture(ev.data);
      if (ev.name === 'pause' || ev.name === 'speed') detectGuestChange(ev.name, ev.data);
      if (ev.name === 'duration' && ev.data != null && st.pendingSubs.length) flushSubs();
      if (ev.name === 'duration' && ev.data != null) {
        if (st.mediaLabel) showMedia(st.mediaLabel, false);
        if (st.isHost) announceMedia();
        else checkFileMatch();
      }
    } else if (ev.kind === 'restart') {
      if (st.changing && st.changing.expect && st.local.path === st.changing.expect) clearNotice();
      if (st.isHost) setTimeout(() => sendState('seek'), 150);
      else st.playbackStarted = true; // the load's own restart; later seeks are the user's
    } else if (ev.kind === 'seeking') {
      onSeeking(ev.pos);
    } else if (ev.kind === 'exit') {
      st.local = { pos: null, pause: true, speed: 1, duration: null, path: null };
      $('mediaInfo').textContent = '';
      st.mediaLabel = null;
      clearNotice();
      updateMediaUi();
      stopStream().then(updateStreamOffer); // a closed player ends the stream; the button comes back
    } else if (ev.kind === 'error') {
      if (st.changing) {
        if (st.isHost) sync('changing', { failed: true });
        clearNotice();
      }
      showWarning(ev.message);
    }
  });

  // ---------- video quality (personal: never sent to the room) ----------
  const QUALITY_KEY = 'wp.quality';

  function showPicture(height) {
    const el = $('qualityNow');
    const web = /^https?:\/\//i.test(st.local.path || '') && !st.streamingKey;
    el.textContent = web && height > 0 ? `Playing at ${height}p` : '';
    el.classList.toggle('hidden', !(web && height > 0));
  }

  $('quality').addEventListener('change', async () => {
    const height = Number($('quality').value);
    localStorage.setItem(QUALITY_KEY, String(height));
    const webLink = !st.streamingKey && /^https?:\/\//i.test(st.local.path || '');
    if (webLink) {
      // The reload pauses and restarts the player; that must not look like the user's own actions.
      st.playbackStarted = false;
      showMedia(st.mediaLabel || st.local.path, true);
    }
    const res = await window.api.mpvQuality(height);
    if (!res.ok) return showWarning(res.error || 'Could not change the quality.');
    if (res.reloaded) {
      const label = height === 0 ? 'the best available quality' : height + 'p';
      addMessage('', `Switching your video to ${label}. It starts paused at the same spot${st.isHost ? '' : '; the host\'s next update resumes it'}.`, true);
    }
  });

  // Restore this person's last choice (the main process starts at 1080p).
  (() => {
    const saved = Number(localStorage.getItem(QUALITY_KEY));
    const select = $('quality');
    if (localStorage.getItem(QUALITY_KEY) !== null && [...select.options].some((o) => Number(o.value) === saved)) {
      select.value = String(saved);
      window.api.mpvQuality(saved);
    }
  })();

  // ---------- helper programs: mpv, yt-dlp, Deno ----------
  // Nothing is downloaded until the user clicks "Download and install". Downloads are handled
  // (and checked) by the main process; this only asks, shows progress and reports.
  const tl = { status: null, plans: {}, busy: false };
  const mb = (n) => (n / 1048576).toFixed(n >= 1e8 ? 0 : 1) + ' MB';

  function toolInfo(t) {
    if (t.found) {
      const how = t.source === 'managed' ? 'Installed by CinéGones' + (t.version ? ` (${t.version})` : '')
        : t.source === 'config' ? 'Found (the path in your config)' : 'Found on this PC';
      return { text: how, cls: 'ok' };
    }
    const p = tl.plans[t.id];
    if (p && p.size) return { text: `Not installed. Will download ${mb(p.size)} (version ${p.version}).`, cls: 'bad' };
    if (p && p.error) return { text: 'Not installed. ' + p.error, cls: 'bad' };
    return { text: 'Not installed.', cls: 'bad' };
  }

  function renderTools() {
    const s = tl.status;
    if (!s) return;
    const ul = $('toolsList');
    ul.textContent = '';
    for (const t of s.tools) {
      const li = document.createElement('li');
      li.dataset.id = t.id;
      const b = document.createElement('b');
      b.textContent = t.name;
      const info = toolInfo(t);
      const st2 = document.createElement('span');
      st2.className = 'st ' + info.cls;
      st2.textContent = info.text;
      const bar = document.createElement('progress');
      bar.className = 'hidden';
      li.append(b, document.createTextNode(' - ' + t.purpose), st2, bar);
      ul.appendChild(li);
    }
    const missing = s.tools.filter((t) => !t.found);
    const managed = s.tools.filter((t) => t.source === 'managed');
    const mac = s.platform === 'darwin';
    $('toolsIntro').textContent = !s.supported && missing.length
      ? mac
        ? 'CinéGones needs a few free helper programs. Install them with Homebrew: paste this command into Terminal, then click Check again.'
        : 'Install mpv, yt-dlp and Deno with your system\'s package manager, then click Check again.'
      : missing.length
        ? 'CinéGones needs a few free helper programs. With your OK, it downloads the ones that are not installed yet.'
        : 'Everything CinéGones needs is installed.';
    $('toolsNote').textContent = s.supported
      ? `Downloaded only from the projects' official GitHub releases into ${s.dir}. No administrator rights needed, and each file is checked against its published SHA-256 before it is used.`
      : '';
    $('toolsInstall').classList.toggle('hidden', !s.supported || !missing.length);
    $('toolsInstall').disabled = tl.busy;
    $('toolsUpdate').classList.toggle('hidden', !s.supported || !managed.length || tl.busy);
    // Setup screen: while a helper is missing, this card covers the window and no room can be
    // opened. If a download fails but the player itself is there, offer to carry on without links.
    const gate = missing.length > 0 && !tl.skipped;
    // Where CinéGones cannot download them itself, show how to.
    const manual = !s.supported && missing.length > 0;
    $('toolsManual').classList.toggle('hidden', !manual);
    const names = { mpv: 'mpv', ytdlp: 'yt-dlp', deno: 'deno' };
    $('toolsCommand').textContent = mac ? `brew install ${missing.map((t) => names[t.id]).join(' ')}` : '';
    $('toolsCommand').classList.toggle('hidden', !mac);
    $('toolsCopy').classList.toggle('hidden', !mac);
    document.querySelector('[data-link="brew"]').classList.toggle('hidden', !mac);
    if (gate) {
      $('toolsCard').classList.remove('hidden');
      document.body.classList.add('setup');
    }
    $('create').disabled = gate;
    $('join').disabled = gate;
    const canSkip = gate && (tl.failed || manual) && !missing.some((t) => t.id === 'mpv');
    $('toolsLater').textContent = tl.busy ? 'Cancel' : canSkip ? 'Continue without web links' : 'Close';
    $('toolsLater').classList.toggle('hidden', gate && !tl.busy && !canSkip);
    $('toolsInstall').textContent = tl.failed ? 'Try again' : 'Download and install';
  }

  function toolsMessage(text) {
    $('toolsMsg').textContent = text || '';
    $('toolsMsg').classList.toggle('hidden', !text);
  }

  async function refreshTools() {
    tl.status = await window.api.toolsStatus();
    renderTools();
    return tl.status;
  }

  async function openTools() {
    $('toolsCard').classList.remove('hidden');
    toolsMessage('');
    const s = await refreshTools();
    const missing = s.tools.filter((t) => !t.found).map((t) => t.id);
    if (s.supported && missing.length) {
      const r = await window.api.toolsPlan(missing); // sizes and versions only
      if (r.ok) for (const p of r.plans) tl.plans[p.id] = p;
      else toolsMessage(r.error);
      renderTools();
    }
  }

  function closeTools() {
    $('toolsCard').classList.add('hidden');
    document.body.classList.remove('setup');
  }

  window.api.onTools((ev) => {
    if (ev.phase === 'updated') return addMessage('', ev.message, true);
    const li = document.querySelector(`#toolsList li[data-id="${ev.id}"]`);
    if (!li) return;
    const label = li.querySelector('.st');
    const bar = li.querySelector('progress');
    if (ev.phase === 'download') {
      bar.classList.remove('hidden');
      bar.max = ev.total || 1;
      bar.value = ev.received || 0;
      label.className = 'st';
      label.textContent = `Downloading ${mb(ev.received || 0)}${ev.total ? ' of ' + mb(ev.total) : ''}`;
    } else if (ev.phase === 'install' || ev.phase === 'check') {
      bar.removeAttribute('value'); // busy, no percentage
      label.textContent = ev.phase === 'install' ? 'Installing...' : 'Checking that it starts...';
    } else if (ev.phase === 'done') {
      bar.classList.add('hidden');
      label.className = 'st ok';
      label.textContent = 'Installed. ' + (ev.message || '');
    } else if (ev.phase === 'error') {
      bar.classList.add('hidden');
      label.className = 'st bad';
      label.textContent = ev.message;
    }
  });

  async function runInstall(ids) {
    tl.busy = true;
    tl.failed = false;
    renderTools();
    toolsMessage('');
    const res = await window.api.toolsInstall(ids);
    tl.busy = false;
    if (!res.results) {
      tl.failed = true;
      await refreshTools();
      return toolsMessage(res.error || 'Could not install.');
    }
    tl.status = { ...tl.status, tools: res.tools };
    const failed = res.results.filter((r) => !r.ok);
    tl.failed = failed.length > 0;
    // Keep the per-tool outcome visible: re-render, then restore the failure texts.
    renderTools();
    for (const r of failed) {
      const l = document.querySelector(`#toolsList li[data-id="${r.id}"] .st`);
      if (l) l.textContent = 'Not installed. ' + r.error;
    }
    if (failed.length) toolsMessage('Some downloads did not finish. You can try again.');
    else {
      toolsMessage('All set. You can play videos now.');
      setTimeout(() => !tl.busy && closeTools(), 2500);
    }
  }

  $('toolsInstall').addEventListener('click', () => {
    runInstall(tl.status.tools.filter((t) => !t.found).map((t) => t.id));
  });

  $('toolsUpdate').addEventListener('click', async () => {
    tl.busy = true;
    renderTools();
    toolsMessage('Checking for newer versions...');
    const notes = [];
    const managed = tl.status.tools.filter((t) => t.source === 'managed');
    if (managed.some((t) => t.id === 'ytdlp')) {
      const r = await window.api.toolsUpdateYtdlp();
      notes.push(r.ok ? `yt-dlp ${r.version}` : 'yt-dlp: ' + r.message);
    }
    const others = managed.filter((t) => t.id !== 'ytdlp').map((t) => t.id);
    const plans = others.length ? await window.api.toolsPlan(others) : { ok: true, plans: [] };
    const outdated = plans.ok ? plans.plans.filter((p) => p.version && p.version !== (managed.find((t) => t.id === p.id) || {}).version).map((p) => p.id) : [];
    tl.busy = false;
    await refreshTools();
    if (outdated.length) return runInstall(outdated);
    toolsMessage(`Up to date. ${notes.join('. ')}`.trim());
  });

  $('toolsCopy').addEventListener('click', async () => {
    await window.api.copyText($('toolsCommand').textContent);
    toolsMessage('Copied. Paste it into Terminal.');
  });
  $('toolsRecheck').addEventListener('click', async () => {
    const s = await refreshTools();
    const left = s.tools.filter((t) => !t.found).map((t) => t.name);
    toolsMessage(left.length ? `Still missing: ${left.join(', ')}` : 'All set. You can play videos now.');
    if (!left.length) setTimeout(closeTools, 2500);
  });

  $('toolsLater').addEventListener('click', () => {
    if (tl.busy) return window.api.toolsCancel();
    if (document.body.classList.contains('setup')) {
      tl.skipped = true; // only for this run: the setup screen returns next time
      renderTools();
    }
    closeTools();
  });

  $('toolsBtn').addEventListener('click', () => {
    if ($('toolsCard').classList.contains('hidden')) openTools();
    else closeTools();
  });

  // Every launch: if anything is missing, show the setup screen before a room can be opened.
  refreshTools().then((s) => {
    if (s.tools.some((t) => !t.found)) openTools();
  });

  // ---------- opening media ----------
  // If Windows access is blocked (an antivirus can quarantine the helper library), mpv still plays,
  // just in its own window next to the app. Say so once instead of leaving people puzzled.
  function noteGlue(res) {
    if (!res || res.glued !== false || st.glueNoted) return;
    st.glueNoted = true;
    addMessage('', tl.status && tl.status.platform !== 'win32'
      ? 'The video plays in its own window. Its controls work for the room as usual.'
      : 'The video opened in its own window because the app could not attach it. If you use an antivirus, it may have blocked a file in CinéGones\'s folder (koffi): allow it and restart. Everything else works as usual.', true);
  }

  async function loadMedia(target, hostMedia, localFile) {
    showWarning('');
    st.playbackStarted = false; // loading resets the player; don't read that as a user action
    const wasStreaming = !!st.streamingKey;
    if (st.isHost) {
      const name = hostMedia.kind === 'file' ? hostMedia.name : hostMedia.url;
      sync('changing', { name });
      showNotice(name);
      noticeExpects(target);
    }
    const res = await window.api.mpvLoad(target);
    if (!res.ok) {
      if (st.isHost) sync('changing', { failed: true });
      clearNotice();
      if (res.needTools) openTools();
      return showWarning(res.error);
    }
    noteGlue(res);
    noticeExpects(target);
    if (wasStreaming) await stopStream(); // your own copy (or a link) replaces the stream
    st.localFile = localFile || null;
    if (st.isHost) {
      if (hostMedia.kind === 'file') hostMedia.stream = $('streamHost').checked;
      st.hostMedia = hostMedia;
      st.sharedSub = null; // subtitles belong to the previous video
      if (hostMedia.kind === 'url') {
        st.stream.setShare(null);
        window.api.streamUnshare();
      } else {
        applyShare();
      }
      showMedia(hostMedia.kind === 'file' ? hostMedia.name : hostMedia.url, hostMedia.kind === 'url');
      // Files announce once mpv reports their duration; URLs (maybe live) announce straight away.
      if (hostMedia.kind === 'url') setTimeout(announceMedia, 1500);
      // Start playing straight away. Guests copy the host's play / pause state, so they follow.
      await window.api.mpvSet('pause', false);
    } else {
      showMedia(localFile ? localFile.name : target, /^https?:\/\//i.test(target));
      checkFileMatch();
      updateStreamOffer();
    }
  }

  $('openFile').addEventListener('click', async () => {
    const f = await window.api.openFileDialog();
    if (!f) return;
    loadMedia(f.path, { kind: 'file', name: f.name, size: f.size }, { name: f.name, size: f.size });
  });
  $('openUrl').addEventListener('click', () => {
    const url = $('url').value.trim();
    if (!/^https?:\/\//i.test(url)) return showWarning('Enter a full http(s) URL.');
    if (!st.isHost) return showWarning('Only the host picks the URL; guests load it automatically.');
    loadMedia(url, { kind: 'url', url }, null);
  });

  // ---------- update check ----------
  // Once at start, and from Settings. It only tells; installing stays in the user's hands.
  const UPDATE_SKIP_KEY = 'wp.updateDismissed';
  let latestSeen = null;
  async function checkForUpdate(asked) {
    if (asked) $('updateInfo').textContent = 'Checking…';
    const r = await window.api.checkUpdate();
    $('updateInfo').textContent = !r.ok
      ? `You have ${r.current}. Could not check just now.`
      : r.newer ? `${r.latest} is out (you have ${r.current}).` : `You have ${r.current}, the latest.`;
    if (!r.ok || !r.newer) return;
    latestSeen = r.latest;
    $('updateText').textContent = `CinéGones ${r.latest} is out. Ask whoever sent you the app for the new installer.`;
    $('updateBar').classList.toggle('hidden', !asked && localStorage.getItem(UPDATE_SKIP_KEY) === r.latest);
  }
  $('updateCheck').addEventListener('click', () => checkForUpdate(true));
  window.api.appVersion().then((v) => { $('aboutVersion').textContent = v; $('lobbyVersion').textContent = 'v' + v; });
  for (const b of document.querySelectorAll('[data-link]')) b.addEventListener('click', () => window.api.openAboutLink(b.dataset.link));
  $('updateOpen').addEventListener('click', () => window.api.openUpdatePage());
  $('updateLater').addEventListener('click', () => {
    localStorage.setItem(UPDATE_SKIP_KEY, latestSeen); // quiet until an even newer one
    $('updateBar').classList.add('hidden');
  });
  setTimeout(() => checkForUpdate(false), 3000);

  // ---------- rooms ----------
  function randomCode() {
    const bytes = crypto.getRandomValues(new Uint8Array(5));
    return Array.from(bytes, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
  }

  // ---------- whose server ----------
  const Invite = window.WatchPartyInvite;
  async function showServerState() {
    const info = await window.api.serverInfo();
    const ref = Invite.refOf(info.url);
    const text = info.own ? `Your server (${ref})` : info.builtIn ? 'Built-in server' : 'No server yet';
    $('serverLine').textContent = text + ' ·';
    $('serverState').textContent = st.inRoom ? `${st.serverName}. Restart the app to change it.` : text;
    $('serverChange').classList.toggle('hidden', !!st.inRoom);
    $('serverReset').classList.toggle('hidden', !(info.own && info.builtIn));
    return info;
  }
  async function openServerCard(message) {
    await showServerState();
    showSettings(false);
    $('serverMsg').textContent = message || '';
    $('lobby').classList.add('hidden');
    $('serverCard').classList.remove('hidden');
  }
  function closeServerCard() {
    $('serverCard').classList.add('hidden');
    $('lobby').classList.remove('hidden');
    showServerState();
  }
  // Can a room actually be opened there? Join a throwaway channel and see.
  async function testServer(url, key) {
    let client;
    try {
      client = window.supabase.createClient(url, key);
      const channel = client.channel('watchparty:test-' + crypto.randomUUID().slice(0, 8));
      return await new Promise((resolve) => {
        const timer = setTimeout(() => resolve(false), 10000);
        channel.subscribe((status) => {
          if (status !== 'SUBSCRIBED' && status !== 'CHANNEL_ERROR' && status !== 'TIMED_OUT') return;
          clearTimeout(timer);
          resolve(status === 'SUBSCRIBED');
        });
      });
    } catch {
      return false;
    } finally {
      if (client) client.removeAllChannels();
    }
  }
  $('serverOpen').addEventListener('click', () => openServerCard());
  $('serverChange').addEventListener('click', () => openServerCard());
  $('serverCancel').addEventListener('click', closeServerCard);
  $('serverReset').addEventListener('click', async () => {
    await window.api.serverClear();
    closeServerCard();
  });
  $('serverSave').addEventListener('click', async () => {
    const url = $('serverUrl').value.trim().replace(/\/$/, '');
    const key = $('serverKey').value.trim();
    const bad = window.WatchPartyConfigCheck.problems({ supabaseUrl: url, supabaseAnonKey: key });
    const kind = window.WatchPartyConfigCheck.keyKind(key);
    if (bad.length) {
      $('serverMsg').textContent = kind === 'secret' ? 'That is a secret key. Never share it: paste the publishable key.' : !window.WatchPartyConfigCheck.validUrl(url) ? 'The URL should look like https://abcdefgh.supabase.co' : 'That does not look like a publishable key.';
      return;
    }
    $('serverSave').disabled = true;
    $('serverMsg').textContent = 'Testing…';
    const works = await testServer(url, key);
    const res = works ? await window.api.serverSave(url, key) : { error: 'Could not connect. Check both values, and that the project is not paused.' };
    $('serverSave').disabled = false;
    if (res.error) {
      $('serverMsg').textContent = res.error;
      return;
    }
    $('serverKey').value = '';
    closeServerCard();
    setStatus('Server saved', 'ok');
  });
  showServerState();

  function showConnectHelp(which) {
    $('connectHelpText').textContent = {
      builtin: "Could not reach the built-in server. Check your internet, and allow CinéGones in your antivirus or firewall. If it still fails, the server may be full or offline: you can use your own.",
      own: 'Could not reach your server. Check your internet and firewall, and that the Supabase project is not paused.',
      invite: "Could not reach the host's server. Check your internet and firewall, and ask the host whether their project is paused.",
    }[which];
    $('connectHelpServer').classList.toggle('hidden', which === 'invite');
    $('connectHelp').classList.remove('hidden');
  }
  $('connectHelpServer').addEventListener('click', () => {
    $('connectHelp').classList.add('hidden');
    openServerCard();
  });

  // A friend who typed only a code, while the host uses another server, ends up alone in an empty
  // room. Say so, after giving the host a moment to show up in the member list.
  const HOST_WAIT_MS = 5000;
  function updateHostNotice() {
    if (st.isHost || !st.hostOverdue) return;
    const there = !!hostId();
    if (there) st.sawHost = true;
    $('noHost').textContent = st.sawHost
      ? 'The host has left the room.'
      : "No host found. Check the code. If your friend uses their own server, restart the app and paste their whole invite instead.";
    $('noHost').classList.toggle('hidden', there);
    updateMediaUi(); // the card in the middle must agree
  }

  // "server" comes from a friend's invite and is used for this room only.
  async function connect(code, host, server) {
    const base = await window.api.getConfig();
    const cfg = server ? { ...server, iceServers: base.iceServers, own: true } : base;
    if (cfg.error) return setStatus('Not connected'), openServerCard('Set up a server to create a room, or join with a friend\'s invite.'), false;
    st.inviteText = cfg.own ? Invite.make(code, cfg.supabaseUrl, cfg.supabaseAnonKey) : null;
    st.serverName = server ? "The host's server" : cfg.own ? 'Your server' : 'Built-in server';

    st.name = $('name').value.trim() || 'Guest';
    st.code = code;
    st.isHost = host;
    st.client = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey);
    const ch = st.client.channel('watchparty:' + code, {
      config: { broadcast: { self: false }, presence: { key: st.clientId } },
    });
    st.channel = ch;
    st.seen = new Set(); // people already announced as joined (a camera/mic change is an update, not a join)
    st.call = window.WatchPartyCall.create({
      myId: st.clientId,
      myName: st.name,
      send: (payload) => broadcast('rtc', payload),
      setPresence: (call) => ch.track({ id: st.clientId, name: st.name, host, call: call || undefined }).catch(() => {}),
      members: () => Object.values(ch.presenceState()).flat(),
      iceServers: [...window.WatchPartyCallUtil.DEFAULT_ICE, ...(cfg.iceServers || [])],
      notify: (text) => addMessage('', text, true),
    });

    st.stream = window.WatchPartyStream.create({
      myId: st.clientId,
      send: (payload) => broadcast('fs', payload),
      members: () => Object.values(ch.presenceState()).flat(),
      iceServers: [...window.WatchPartyCallUtil.DEFAULT_ICE, ...(cfg.iceServers || [])],
      onHostStats: showHostStats,
      onGuestStats: showStreamStats,
      onLost: (text) => {
        st.lostShown = true;
        showWarning(text);
        st.streamStarting = false;
        if (st.streamingKey) {
          // the stream broke for good: mpv's connection to the host is gone; offer to start again
          st.streamingKey = null;
          st.localFile = null;
          window.api.streamStop();
          $('streamInfo').classList.add('hidden');
        }
        updateStreamOffer();
      },
    });

    st.direct = window.WatchPartyDirect.create({
      myId: st.clientId,
      isHost: host,
      members: roomMembers,
      iceServers: [...window.WatchPartyCallUtil.DEFAULT_ICE, ...(cfg.iceServers || [])],
      signal: (payload) => broadcast('ds', payload),
      onMessage: onDirect,
      onChange: showRoute,
    });
    ch.on('broadcast', { event: 'ds' }, ({ payload }) => st.direct.onSignal(payload));
    ch.on('broadcast', { event: 'fs' }, ({ payload }) => st.stream.onSignal(payload));
    ch.on('broadcast', { event: 'sub' }, ({ payload }) => onRemoteSub(payload));
    ch.on('broadcast', { event: 'rtc' }, ({ payload }) => st.call.onSignal(payload));
    ch.on('broadcast', { event: 'state' }, ({ payload }) => onRemoteState(payload));
    ch.on('broadcast', { event: 'media' }, ({ payload }) => onRemoteMedia(payload));
    ch.on('broadcast', { event: 'changing' }, ({ payload }) => onRemoteChanging(payload));
    ch.on('broadcast', { event: 'request-state' }, ({ payload }) => onStateRequest(payload));
    ch.on('broadcast', { event: 'control' }, ({ payload }) => onControl(payload));
    ch.on('broadcast', { event: 'settings' }, ({ payload }) => onRemoteSettings(payload));
    ch.on('broadcast', { event: 'chat' }, ({ payload }) => addMessage(payload.name, payload.text));
    ch.on('presence', { event: 'sync' }, () => {
      renderMembers();
      st.direct.refresh();
      showRoute();
      if (hostId()) st.sawHost = true;
      updateHostNotice();
    });
    ch.on('presence', { event: 'join' }, ({ key, newPresences }) => {
      if (key === st.clientId || st.seen.has(key)) return;
      st.seen.add(key);
      const who = newPresences[0] && newPresences[0].name;
      addMessage('', (who || 'Someone') + ' joined', true);
      if (st.isHost) { // bring the newcomer up to date
        announceMedia();
        sendSettings();
        if (st.sharedSub) broadcast('sub', { from: st.name, ...st.sharedSub });
      }
    });
    ch.on('presence', { event: 'leave' }, ({ key, leftPresences }) => {
      if (key === st.clientId) return;
      if ((ch.presenceState()[key] || []).length) return; // still here: an update replaced the old entry
      st.seen.delete(key);
      const who = leftPresences[0] && leftPresences[0].name;
      addMessage('', (who || 'Someone') + ' left', true);
    });

    return new Promise((resolve) => {
      ch.subscribe(async (status) => {
        if (status === 'SUBSCRIBED') {
          await ch.track({ id: st.clientId, name: st.name, host: host });
          setStatus('Connected', 'ok');
          resolve(true);
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          setStatus('Connection problem', 'err');
          st.client.removeAllChannels(); // stop retrying: the next click starts afresh
          showConnectHelp(server ? 'invite' : cfg.own ? 'own' : 'builtin');
          resolve(false);
        }
      });
    });
  }

  async function enterRoom(code, host, server) {
    setStatus('Connecting…');
    $('connectHelp').classList.add('hidden');
    if (!(await connect(code, host, server))) return;

    $('lobby').classList.add('hidden');
    $('room').classList.remove('hidden');
    $('chatCard').classList.remove('hidden');
    $('callCard').classList.remove('hidden');
    $('roomCode').textContent = code;
    st.inRoom = true;
    showServerState();
    $('url').disabled = !host;
    $('openUrl').disabled = !host;
    $('hostSettings').classList.toggle('hidden', !host); // only the host decides these
    $('controlInfo').classList.toggle('hidden', host); // ... guests are told
    updateControlUi();
    updateMediaUi();
    addMessage('', host ? 'Room created. Share the code with your friends.' : 'Joined room ' + code, true);
    if (host) st.heartbeat = setInterval(() => sendState('beat'), HEARTBEAT_MS);
    else setTimeout(() => { st.hostOverdue = true; updateHostNotice(); }, HOST_WAIT_MS);
  }

  $('syncNow').addEventListener('click', syncNow);
  $('changeBtn').addEventListener('click', () => {
    st.changeOpen = !st.changeOpen;
    updateMediaUi();
    if (st.changeOpen) $('changeSlot').scrollIntoView({ block: 'nearest' });
  });
  function showSettings(on) {
    document.body.classList.toggle('settings', on);
    $('settings').classList.toggle('hidden', !on);
    // While Settings is open the gear becomes a cross: the way back to chat and video.
    $('settingsBtn').textContent = on ? '✕' : '⚙';
    $('settingsBtn').title = on ? 'Close settings and go back' : 'Settings';
    $('settingsBtn').setAttribute('aria-label', $('settingsBtn').title);
    $('settingsBtn').setAttribute('aria-pressed', String(on));
  }
  $('settingsBtn').addEventListener('click', () => showSettings(!document.body.classList.contains('settings')));
  $('toolsBtn').addEventListener('click', () => showSettings(false)); // the tools card opens in the sidebar
  $('aboutOpen').addEventListener('click', () => {
    if (sidebar.collapsed) setCollapsed(false); // About lives in the sidebar
    showSettings(true);
    document.querySelector('.about').scrollIntoView({ block: 'center' });
  });
  $('copyInvite').addEventListener('click', async () => {
    await window.api.copyText(st.inviteText
      ? `Join my CinéGones room: copy this whole message into "Room code or invite" and click Join.\n${st.inviteText}`
      : `Join my CinéGones room with the code ${st.code}`);
    $('copyInvite').textContent = 'Copied';
    setTimeout(() => { $('copyInvite').textContent = 'Invite'; }, 1500);
  });
  $('layoutCycle').addEventListener('click', () => {
    const all = [...$('layoutBtns').querySelectorAll('button')];
    const next = all[(all.findIndex((b) => b.classList.contains('active')) + 1) % all.length];
    next.click();
    addMessage('', `Video chat layout: ${next.textContent}`, true);
  });
  $('guestControl').addEventListener('change', (e) => {
    st.guestControl = e.target.checked;
    sendSettings();
    addMessage('', st.guestControl ? 'Everyone can now control playback.' : 'Guest control is off: only you control playback.', true);
  });
  $('create').addEventListener('click', () => enterRoom(randomCode(), true));
  $('join').addEventListener('click', () => {
    const invite = Invite.parse($('code').value);
    if (invite) return enterRoom(invite.code, false, invite.server);
    const code = $('code').value.trim().toUpperCase();
    if (code.length !== 5) return setStatus('Check the code or invite', 'err');
    enterRoom(code, false);
  });

  // ---------- chat ----------
  function sendChat() {
    const input = $('chatInput');
    const text = input.value.trim();
    if (!text) return;
    broadcast('chat', { name: st.name, text });
    addMessage(st.name, text);
    input.value = '';
  }
  $('send').addEventListener('click', sendChat);
  $('chatInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') sendChat();
  });
})();
