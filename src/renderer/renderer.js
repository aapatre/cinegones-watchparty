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
    $('mediaInfo').textContent = loading
      ? `Loading ${label} (web links can take 10-15 seconds)...`
      : `Ready: ${label}. Use the controls on the video to play.`;
  }
  function fmtSize(bytes) {
    return bytes >= 1e9 ? (bytes / 1e9).toFixed(2) + ' GB' : (bytes / 1e6).toFixed(0) + ' MB';
  }
  function renderMembers() {
    const ul = $('members');
    ul.textContent = '';
    if (!st.channel) return;
    const all = Object.values(st.channel.presenceState()).flat();
    for (const m of all) {
      const li = document.createElement('li');
      li.textContent = (m.name || 'Guest') + (m.host ? ' (host)' : '') + (m.id === st.clientId ? ' (you)' : '');
      ul.appendChild(li);
    }
  }

  // ---------- messaging ----------
  function broadcast(event, payload) {
    if (st.channel) st.channel.send({ type: 'broadcast', event, payload });
  }
  function sendState(reason) {
    if (!st.isHost || st.local.pos == null || !st.local.path) return;
    broadcast('state', { pos: st.local.pos, pause: st.local.pause, speed: st.local.speed, reason });
  }
  function announceMedia() {
    if (!st.isHost || !st.hostMedia) return;
    const media = { ...st.hostMedia };
    if (media.kind === 'file') media.duration = st.local.duration;
    broadcast('media', media);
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
    broadcast('request-state', { hasMedia: !!st.local.path });
    const btn = $('syncNow');
    btn.disabled = true;
    btn.textContent = 'Syncing…';
    setTimeout(() => {
      btn.disabled = false;
      btn.textContent = 'Sync now';
    }, 1000);
  }

  // Host side: a guest asked for the current state (and the media, if they have none yet).
  function onStateRequest(req) {
    if (!st.isHost) return;
    if (st.hostMedia && !(req && req.hasMedia)) announceMedia();
    sendState('sync');
  }

  function onRemoteState(p) {
    if (st.isHost || !st.local.path || st.local.pos == null) return;
    if (p.reason === 'beat' && Date.now() < st.cooldownUntil) return;
    let options;
    if (p.reason === 'sync' && st.syncRequested) {
      options = FORCE_SYNC;
      st.syncRequested = false;
      clearTimeout(st.syncTimer);
    }
    const act = Sync.computeAction(st.local, p, options);
    if (act.pause !== undefined) window.api.mpvSet('pause', act.pause);
    if (act.seek !== undefined) {
      st.cooldownUntil = Date.now() + COOLDOWN_MS;
      window.api.mpvSeek(act.seek);
    }
    if (act.speed !== undefined) window.api.mpvSet('speed', act.speed);
  }

  async function onRemoteMedia(m) {
    if (st.isHost) return;
    st.remoteMedia = m;
    if (m.kind === 'url') {
      showMedia(m.url, true);
      if (st.local.path !== m.url) {
        const res = await window.api.mpvLoad(m.url);
        if (!res.ok) showWarning(res.error);
      }
    } else {
      $('mediaInfo').textContent = `Host is playing "${m.name}" (${fmtSize(m.size)}). Open your own copy of the same file.`;
      checkFileMatch();
    }
  }

  function checkFileMatch() {
    const m = st.remoteMedia;
    if (!m || m.kind !== 'file' || !st.localFile) return showWarning('');
    const sizeOk = m.size === st.localFile.size;
    const durOk = m.duration == null || st.local.duration == null || Math.abs(m.duration - st.local.duration) < 1;
    showWarning(sizeOk && durOk ? '' : 'Your file differs from the host\'s (size or duration). Playback may drift out of sync.');
  }

  // ---------- mpv events ----------
  const PROP_MAP = { 'time-pos': 'pos', pause: 'pause', speed: 'speed', duration: 'duration', path: 'path' };

  window.api.onMpv((ev) => {
    if (ev.kind === 'prop') {
      const key = PROP_MAP[ev.name];
      if (!key) return;
      st.local[key] = ev.data;
      if (st.isHost && (ev.name === 'pause' || ev.name === 'speed')) sendState(ev.name);
      if (ev.name === 'duration' && ev.data != null) {
        if (st.mediaLabel) showMedia(st.mediaLabel, false);
        if (st.isHost) announceMedia();
        else checkFileMatch();
      }
    } else if (ev.kind === 'restart') {
      if (st.isHost) setTimeout(() => sendState('seek'), 150);
    } else if (ev.kind === 'exit') {
      st.local = { pos: null, pause: true, speed: 1, duration: null, path: null };
      $('mediaInfo').textContent = 'Player closed.';
    } else if (ev.kind === 'error') {
      showWarning(ev.message);
    }
  });

  // ---------- opening media ----------
  async function loadMedia(target, hostMedia, localFile) {
    showWarning('');
    const res = await window.api.mpvLoad(target);
    if (!res.ok) return showWarning(res.error);
    st.localFile = localFile || null;
    if (st.isHost) {
      st.hostMedia = hostMedia;
      showMedia(hostMedia.kind === 'file' ? hostMedia.name : hostMedia.url, hostMedia.kind === 'url');
      // Files announce once mpv reports their duration; URLs (maybe live) announce straight away.
      if (hostMedia.kind === 'url') setTimeout(announceMedia, 1500);
    } else {
      showMedia(localFile ? localFile.name : target, /^https?:\/\//i.test(target));
      checkFileMatch();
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

  // ---------- rooms ----------
  function randomCode() {
    const bytes = crypto.getRandomValues(new Uint8Array(5));
    return Array.from(bytes, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
  }

  async function connect(code, host) {
    const cfg = await window.api.getConfig();
    if (cfg.error) return setStatus('Config error', 'err'), showWarning(cfg.error), false;

    st.name = $('name').value.trim() || 'Guest';
    st.code = code;
    st.isHost = host;
    st.client = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey);
    const ch = st.client.channel('watchparty:' + code, {
      config: { broadcast: { self: false }, presence: { key: st.clientId } },
    });
    st.channel = ch;

    ch.on('broadcast', { event: 'state' }, ({ payload }) => onRemoteState(payload));
    ch.on('broadcast', { event: 'media' }, ({ payload }) => onRemoteMedia(payload));
    ch.on('broadcast', { event: 'request-state' }, ({ payload }) => onStateRequest(payload));
    ch.on('broadcast', { event: 'chat' }, ({ payload }) => addMessage(payload.name, payload.text));
    ch.on('presence', { event: 'sync' }, renderMembers);
    ch.on('presence', { event: 'join' }, ({ key, newPresences }) => {
      if (key === st.clientId) return;
      const who = newPresences[0] && newPresences[0].name;
      addMessage('', (who || 'Someone') + ' joined', true);
      if (st.isHost) announceMedia(); // bring the newcomer up to date
    });
    ch.on('presence', { event: 'leave' }, ({ key, leftPresences }) => {
      if (key === st.clientId) return;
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
          resolve(false);
        }
      });
    });
  }

  async function enterRoom(code, host) {
    setStatus('Connecting…');
    if (!(await connect(code, host))) return;
    $('lobby').classList.add('hidden');
    $('stageHint').classList.remove('hidden');
    $('room').classList.remove('hidden');
    $('chatCard').classList.remove('hidden');
    $('roomCode').textContent = code;
    $('role').textContent = host ? 'host' : 'guest';
    $('url').disabled = !host;
    $('openUrl').disabled = !host;
    $('syncNow').classList.toggle('hidden', host); // guests only
    $('mediaInfo').textContent = host ? 'Pick a file or paste a URL to start.' : 'Waiting for the host to pick something. You can open your copy of the file once they do.';
    addMessage('', host ? 'Room created. Share the code with your friends.' : 'Joined room ' + code, true);
    if (host) st.heartbeat = setInterval(() => sendState('beat'), HEARTBEAT_MS);
  }

  $('syncNow').addEventListener('click', syncNow);
  $('create').addEventListener('click', () => enterRoom(randomCode(), true));
  $('join').addEventListener('click', () => {
    const code = $('code').value.trim().toUpperCase();
    if (code.length !== 5) return setStatus('Enter the 5-character code', 'err');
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
