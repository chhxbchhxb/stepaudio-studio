/* StepAudio Studio — 前端逻辑（无依赖，原生 JS） */
'use strict';

/* ============================ helpers ============================ */

const ATTR = 'place' + 'holder';
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function escHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function escAttr(s) {
  return escHtml(s).replace(/"/g, '&quot;');
}
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(t._tm);
  t._tm = setTimeout(() => t.classList.remove('show'), 2200);
}
function fmtBytes(n) {
  if (n < 1024) return n + ' B';
  if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
  return (n / 1048576).toFixed(1) + ' MB';
}
function mmss(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}
function mmss1(ms) {
  const s = Math.max(0, ms / 1000);
  const m = Math.floor(s / 60);
  return `${m}:${(s % 60).toFixed(1).padStart(4, '0')}`;
}
function b64FromBuffer(buf) {
  const bytes = new Uint8Array(buf);
  let bin = '';
  const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
  }
  return btoa(bin);
}
function bufFromB64(b64) {
  const bin = atob(b64);
  const u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  return u8.buffer;
}
function errText(data) {
  if (!data) return '未知错误';
  if (typeof data === 'string') return data;
  const e = data.error || data;
  if (typeof e === 'string') return e;
  if (e && typeof e === 'object') {
    return e.message || e.msg || e.type || JSON.stringify(data).slice(0, 600);
  }
  return String(data).slice(0, 600);
}
async function readError(res) {
  try {
    const t = await res.text();
    try { return errText(JSON.parse(t)); } catch (_) { return t.slice(0, 500) || ('HTTP ' + res.status); }
  } catch (_) { return 'HTTP ' + res.status; }
}
function postJSON(path, body) {
  return fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}
function setBusy(btn, busy, label) {
  if (!btn) return;
  if (busy) {
    btn.dataset.label = btn.textContent;
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner"></span> ' + (label || '生成中…');
  } else {
    btn.disabled = false;
    btn.textContent = btn.dataset.label || label || '生成';
  }
}
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (_) {
    const ta = document.createElement('textarea');
    ta.value = text; document.body.appendChild(ta); ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (_) {}
    ta.remove();
    return ok;
  }
}

/* 统一的音频结果区：prefix 对应 #{prefix}Empty / {prefix}Body / {prefix}Audio / ... */
function showAudio(prefix, blob, metaText, filename) {
  const body = $('#' + prefix + 'Body');
  const empty = $('#' + prefix + 'Empty');
  const audio = $('#' + prefix + 'Audio');
  const meta = $('#' + prefix + 'Meta');
  const dl = $('#' + prefix + 'Download');
  const err = $('#' + prefix + 'Err');
  if (audio._url) { try { URL.revokeObjectURL(audio._url); } catch (_) {} }
  audio._url = URL.createObjectURL(blob);
  audio.src = audio._url;
  meta.textContent = metaText || '';
  dl.href = audio._url;
  dl.download = filename || 'audio.mp3';
  empty.classList.add('hidden');
  err.classList.add('hidden');
  body.classList.remove('hidden');
  audio.play().catch(() => {});
  loadUsage(); // 生成会扣额度，顺手刷新顶栏数字
}
function showErr(prefix, message) {
  const err = $('#' + prefix + 'Err');
  err.textContent = message;
  err.classList.remove('hidden');
}

/* ============================ voices ============================ */

const VOICES = [
  { id: 'elegantgentle-female', name: '优雅温柔女声', short: '雅', desc: '温暖、温柔的女声', gender: 'female' },
  { id: 'magnetic-voiced-male', name: '磁性男声', short: '磁', desc: '低沉磁性的男声，适合播音与有声书', gender: 'male' },
  { id: 'lively-girl', name: '活泼女孩', short: '活', desc: '明亮、活泼的女声', gender: 'female' },
  { id: 'livelybreezy-female', name: '轻快活泼女声', short: '轻', desc: '活泼、生动的女声', gender: 'female' },
  { id: 'soft-spoken-gentleman', name: '温润绅士', short: '温', desc: '柔和、均衡的男声', gender: 'male' },
  { id: 'vibrant-youth', name: '活力青年', short: '力', desc: '清朗、富有活力的男声', gender: 'male' },
];

/* ============================ shell / nav ============================ */

const VIEW_TITLES = {
  tts: 'StepAudio 3 语音合成',
  design: '声音设计',
  asr: 'StepAudio 3 语音识别',
  realtime: 'StepAudio 3 实时语音',
  gen: 'StepAudio 3 生成',
  music: 'StepAudio 3 音乐',
  voices: '声音库',
};

function showView(name) {
  if (!VIEW_TITLES[name]) name = 'tts';
  $$('.rail-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === name));
  $$('.view').forEach((v) => v.classList.toggle('active', v.id === 'view-' + name));
  $('#viewTitle').textContent = VIEW_TITLES[name];
  window.scrollTo({ top: 0 });
}
function gotoView(name) {
  if (!VIEW_TITLES[name]) name = 'tts';
  if (location.hash.slice(1) === name) return showView(name);
  location.hash = name; // 记进历史，hashchange 里切页（浏览器后退能回上一页）
}
$$('.rail-btn').forEach((b) => b.addEventListener('click', () => gotoView(b.dataset.view)));
window.addEventListener('hashchange', () => showView(location.hash.slice(1) || 'tts'));

fetch('/api/health').then((r) => r.json()).then((d) => {
  const pill = $('#healthPill');
  const dot = $('#railDot');
  if (d.key_configured) {
    pill.textContent = 'Step Plan · key …' + d.key_tail;
    pill.title = d.base;
    dot.classList.add('ok');
  } else {
    pill.textContent = '未配置 STEPFUN_API_KEY';
    dot.classList.add('bad');
  }
}).catch(() => {
  $('#healthPill').textContent = '本地服务离线';
  $('#railDot').classList.add('bad');
});

function fmtCredit(n) {
  if (!isFinite(n)) return '—';
  if (n >= 1e8) return (n / 1e8).toFixed(2).replace(/\.?0+$/, '') + '亿';
  if (n >= 1e4) return (n / 1e4).toFixed(1).replace(/\.0$/, '') + '万';
  return String(Math.round(n));
}

function usageFailed(pill) {
  pill.hidden = false;
  pill.textContent = '额度 —';
  pill.title = '额度查询失败，点击重试';
}

async function loadUsage() {
  const pill = $('#usagePill');
  if (!pill) return;
  try {
    const r = await fetch('/api/usage');
    if (!r.ok) return usageFailed(pill);
    const d = await r.json();
    const b = ((d.quota || {}).credit_buckets || [])[0];
    if (!b || b.total == null) return usageFailed(pill);
    const total = Number(b.total), remaining = Number(b.remaining);
    const pct = total > 0 ? Math.round((remaining / total) * 100) : 0;
    pill.textContent = '额度 ' + fmtCredit(remaining);
    const reset = b.resets_at_ms ? new Date(b.resets_at_ms).toLocaleDateString('zh-CN') : '';
    pill.title = `${(d.plan || {}).name || 'Step Plan'} · 剩 ${fmtCredit(remaining)} / ${fmtCredit(total)}（${pct}%）`
      + (reset ? ` · ${reset} 重置` : '') + ' · 点击刷新';
    pill.hidden = false;
  } catch (_) { usageFailed(pill); }
}

$('#usagePill').addEventListener('click', loadUsage);
loadUsage();

/* ============================ TTS ============================ */

const TTS_SEEDS = {
  story: '那年冬天，雪下得很大。老邮差踩着齐膝的积雪，把那封信塞进了村口那户人家的门缝里。',
  ad: '全新一代智能降噪耳机，安静只在你想听的时候出现。限时首发，现在下单立减两百元。',
  tutor: '我们先看这道题：一个水池同时打开进水管和出水管……别急，先画图，思路一下就出来了。',
};
const TTS_TONES = [
  ['自然聊天', '语速自然，语气亲切松弛，像在跟朋友聊天'],
  ['深夜电台', '低沉温柔，语速放慢，贴近话筒的气声'],
  ['新闻播报', '字正腔圆，庄重沉稳的新闻播报语气'],
  ['元气活力', '语速偏快，语调上扬，充满干劲'],
  ['反派冷笑', '阴冷低沉，带着讥讽和压迫感'],
];

let ttsVoice = VOICES[0];

function refreshTtsVoice() {
  $('#ttsVoiceAvatar').textContent = ttsVoice.short;
  $('#ttsVoiceName').textContent = ttsVoice.name;
  $('#ttsVoiceId').textContent = ttsVoice.id + ' · ' + ttsVoice.gender;
}

function renderTtsDialog() {
  const grid = $('#voiceGrid');
  grid.innerHTML = '';
  VOICES.forEach((v) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'voice-item' + (v.id === ttsVoice.id ? ' sel' : '');
    b.innerHTML = `<span class="avatar">${escHtml(v.short)}</span>
      <span><span class="voice-name">${escHtml(v.name)}</span>
      <div class="voice-meta">${escHtml(v.id)} · ${escHtml(v.gender)}</div></span>`;
    b.addEventListener('click', () => {
      ttsVoice = v;
      refreshTtsVoice();
      $('#voiceDialog').close();
    });
    grid.appendChild(b);
  });
}

function initTts() {
  const text = $('#ttsText');
  const count = () => { $('#ttsCount').textContent = text.value.length + ' 字符'; };
  text.addEventListener('input', count);
  count();

  $$('#view-tts .starter-row .chip').forEach((b) => b.addEventListener('click', () => {
    text.value = TTS_SEEDS[b.dataset.seed] || '';
    count();
    text.focus();
  }));

  const speed = $('#ttsSpeed'), vol = $('#ttsVolume');
  speed.addEventListener('input', () => { $('#ttsSpeedOut').textContent = Number(speed.value).toFixed(2) + '×'; });
  vol.addEventListener('input', () => { $('#ttsVolumeOut').textContent = Number(vol.value).toFixed(2) + '×'; });

  const tones = $('#ttsTones');
  TTS_TONES.forEach(([label, instruction]) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'chip tiny'; b.textContent = label;
    b.addEventListener('click', () => { $('#ttsInstruction').value = instruction; });
    tones.appendChild(b);
  });

  $('#ttsVoiceChange').addEventListener('click', () => { renderTtsDialog(); $('#voiceDialog').showModal(); });
  $('#voiceDialogClose').addEventListener('click', () => $('#voiceDialog').close());
  refreshTtsVoice();

  $('#ttsGo').addEventListener('click', async () => {
    const input = text.value.trim();
    if (!input) return toast('先写点文本');
    const btn = $('#ttsGo');
    setBusy(btn, true, '生成中…');
    $('#ttsErr').classList.add('hidden');
    const t0 = performance.now();
    const fmt = $('#ttsFormat').value;
    const payload = {
      model: $('#ttsModel').value,
      input,
      voice: ttsVoice.id,
      response_format: fmt,
      speed: Number(speed.value),
      volume: Number(vol.value),
    };
    const lang = $('#ttsLang').value;
    if (lang) payload.language = lang;
    const instr = $('#ttsInstruction').value.trim();
    if (instr) payload.instruction = instr;
    try {
      const res = await postJSON('/api/tts', payload);
      const ct = (res.headers.get('content-type') || '').toLowerCase();
      if (!res.ok || ct.includes('json')) throw new Error(await readError(res));
      const blob = await res.blob();
      const secs = ((performance.now() - t0) / 1000).toFixed(1);
      $('#ttsTook').textContent = secs + 's';
      showAudio('tts', blob,
        `${ttsVoice.name} · ${payload.model} · ${fmt.toUpperCase()} · ${fmtBytes(blob.size)} · ${secs}s`,
        `tts-${ttsVoice.id}-${Date.now()}.${fmt}`);
    } catch (e) {
      showErr('tts', e.message);
      toast('生成失败');
    } finally {
      setBusy(btn, false);
    }
  });

  $('#ttsCopyApi').addEventListener('click', async () => {
    const payload = {
      model: $('#ttsModel').value,
      input: text.value.trim() || '你好，这是 StepAudio 3 的语音合成测试。',
      voice: ttsVoice.id,
      response_format: $('#ttsFormat').value,
      speed: Number(speed.value),
      volume: Number(vol.value),
    };
    const lang = $('#ttsLang').value; if (lang) payload.language = lang;
    const instr = $('#ttsInstruction').value.trim(); if (instr) payload.instruction = instr;
    const ext = $('#ttsFormat').value || 'mp3';
    const body = JSON.stringify(payload).replace(/'/g, "'\\''"); // 文本含单引号也不弄断 shell
    const code = `curl --location 'https://api.stepfun.com/step_plan/v1/audio/speech' \\\n` +
      `  -H "Authorization: Bearer $STEPFUN_API_KEY" \\\n` +
      `  -H "Content-Type: application/json" \\\n` +
      `  -d '${body}' \\\n` +
      `  --output step.${ext}`;
    const ok = await copyText(code);
    toast(ok ? '已复制 cURL 到剪贴板' : '复制失败');
  });
}

/* ============================ 声音设计 ============================ */

const DESIGN_EXAMPLES = [
  '一位三十多岁、温柔耐心的女老师，吐字清晰、语速平缓。',
  '低沉自信的男性纪录片旁白。',
  '明亮友好、语气轻快的年轻助理。',
];

function initDesign() {
  let designLang = 'zh';

  $$('#designTabs .seg-tab').forEach((t) => t.addEventListener('click', () => {
    $$('#designTabs .seg-tab').forEach((x) => x.classList.toggle('active', x === t));
    $('#designPane').hidden = t.dataset.dtab !== 'design';
    $('#clonePane').hidden = t.dataset.dtab !== 'clone';
  }));

  $$('#designLangRow .chip').forEach((b) => b.addEventListener('click', () => {
    designLang = b.dataset.dlang;
    $$('#designLangRow .chip').forEach((x) => x.classList.toggle('active', x === b));
  }));

  const desc = $('#designDesc'), txt = $('#designText');
  const upd = () => {
    $('#designDescCount').textContent = desc.value.length + ' / 500';
    $('#designTextCount').textContent = txt.value.length + ' / 65';
  };
  desc.addEventListener('input', upd);
  txt.addEventListener('input', upd);
  upd();

  $$('#designExamples .example-btn').forEach((b) => b.addEventListener('click', () => {
    desc.value = b.dataset.fill || b.textContent;
    upd();
  }));

  $('#designGo').addEventListener('click', async () => {
    const d = desc.value.trim(), t = txt.value.trim();
    if (!d) return toast('先写一句音色描述');
    if (t.length < 15) return toast('试听文本需 15–65 个字');
    const btn = $('#designGo');
    setBusy(btn, true, '生成中…');
    $('#designErr').classList.add('hidden');
    const t0 = performance.now();
    const payload = {
      model: 'stepaudio-3-gen',
      task: 'text_to_audio',
      roles: [{ name: '声音', description: d }],
      scripts: [{ speaker: '声音', text: t }],
      instruction: designLang === 'en' ? 'The speaker speaks English.' : '用中文说。',
      response_format: 'mp3',
    };
    try {
      const res = await postJSON('/api/gen', payload);
      const ct = (res.headers.get('content-type') || '').toLowerCase();
      if (!res.ok || ct.includes('json')) throw new Error(await readError(res));
      const blob = await res.blob();
      const secs = ((performance.now() - t0) / 1000).toFixed(1);
      $('#designTook').textContent = secs + 's';
      showAudio('design', blob, `${designLang === 'en' ? 'English' : '中文'} · stepaudio-3-gen · ${fmtBytes(blob.size)} · ${secs}s`, `voice-design-${Date.now()}.mp3`);
    } catch (e) {
      showErr('design', e.message);
      toast('生成失败');
    } finally {
      setBusy(btn, false);
    }
  });
}

/* ============================ ASR ============================ */

let asrBlob = null;
let asrName = '';
let recState = null;

function writeAscii(view, off, str) {
  for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i));
}
function encodeWav(samples, rate) {
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buf);
  writeAscii(v, 0, 'RIFF'); v.setUint32(4, 36 + samples.length * 2, true); writeAscii(v, 8, 'WAVE');
  writeAscii(v, 12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true);
  v.setUint16(22, 1, true); v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  writeAscii(v, 36, 'data'); v.setUint32(40, samples.length * 2, true);
  let o = 44;
  for (let i = 0; i < samples.length; i++, o += 2) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([buf], { type: 'audio/wav' });
}
function resampleLinear(samples, fromRate, toRate) {
  if (fromRate === toRate) return samples;
  const ratio = fromRate / toRate;
  const n = Math.max(1, Math.floor(samples.length / ratio));
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = i * ratio;
    const i0 = Math.floor(x);
    const i1 = Math.min(i0 + 1, samples.length - 1);
    const t = x - i0;
    out[i] = samples[i0] * (1 - t) + samples[i1] * t;
  }
  return out;
}

function setAsrFile(file) {
  if (!file) return;
  if (file.size > 25 * 1024 * 1024) return toast('文件超过 25 MB');
  asrBlob = file;
  asrName = file.name || 'audio.mp3';
  $('#asrFileMeta').textContent = `${asrName} · ${fmtBytes(file.size)}`;
  $('#asrDrop').classList.add('hasfile');
  $('#asrDrop').querySelector('.big').textContent = '已选择：' + asrName;
}

function initAsr() {
  const drop = $('#asrDrop');
  const fileInput = $('#asrFile');
  drop.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => setAsrFile(fileInput.files[0]));
  ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => {
    e.preventDefault(); drop.classList.add('over');
  }));
  ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => {
    e.preventDefault(); drop.classList.remove('over');
  }));
  drop.addEventListener('drop', (e) => {
    const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) setAsrFile(f);
  });

  const recBtn = $('#asrRecord');
  recBtn.addEventListener('click', async () => {
    if (recState) {
      // stop
      const st = recState; recState = null;
      recBtn.textContent = '● 开始录音';
      try {
        st.proc.onaudioprocess = null;
        st.src.disconnect(); st.proc.disconnect();
        st.stream.getTracks().forEach((t) => t.stop());
        const rate = st.rate;
        const dur = Date.now() - st.startedAt;
        let total = 0;
        st.chunks.forEach((c) => { total += c.length; });
        const merged = new Float32Array(total);
        let off = 0;
        st.chunks.forEach((c) => { merged.set(c, off); off += c.length; });
        try { await st.ctx.close(); } catch (_) {}
        const wav16 = resampleLinear(merged, rate, 16000);
        const wav = encodeWav(wav16, 16000);
        asrBlob = wav; asrName = 'recording.wav';
        $('#asrFileMeta').textContent = `录音 · ${fmtBytes(wav.size)}`;
        $('#asrDrop').classList.add('hasfile');
        $('#asrDrop').querySelector('.big').textContent = '已录音（' + mmss(dur) + '）';
        $('#asrRecHint').textContent = '录音完成，已作为待识别音频';
      } catch (e) {
        toast('录音处理失败：' + e.message);
      }
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const Ctx = window.AudioContext || window.webkitAudioContext;
      const ctx = new Ctx();
      const src = ctx.createMediaStreamSource(stream);
      const proc = ctx.createScriptProcessor(4096, 1, 1);
      const chunks = [];
      proc.onaudioprocess = (e) => { chunks.push(new Float32Array(e.inputBuffer.getChannelData(0))); };
      src.connect(proc); proc.connect(ctx.destination);
      recState = { stream, ctx, src, proc, chunks, rate: ctx.sampleRate, startedAt: Date.now() };
      recBtn.textContent = '■ 停止录音';
      $('#asrRecHint').textContent = '正在录音……再点一次停止';
    } catch (e) {
      toast('无法打开麦克风：' + e.message);
    }
  });

  $('#asrGo').addEventListener('click', async () => {
    if (!asrBlob) return toast('先选一个音频文件，或录一段');
    const btn = $('#asrGo');
    setBusy(btn, true, '识别中…');
    $('#asrErr').classList.add('hidden');
    const t0 = performance.now();
    try {
      const ab = await asrBlob.arrayBuffer();
      const b64 = b64FromBuffer(ab);
      const extRaw = (asrName.split('.').pop() || 'mp3').toLowerCase();
      const fmt = ['mp3', 'wav', 'm4a', 'ogg', 'pcm'].includes(extRaw) ? extRaw : 'mp3';
      const tr = { model: $('#asrModel').value, enable_itn: true, enable_timestamp: true };
      const lang = $('#asrLang').value;
      if (lang) tr.language = lang;
      const payload = { audio: { data: b64, input: { transcription: tr, format: { type: fmt } } } };
      const res = await postJSON('/api/asr/sse', payload);
      const data = await res.json();
      if (!res.ok || data.error) throw new Error(errText(data));
      const secs = ((performance.now() - t0) / 1000).toFixed(1);
      $('#asrTook').textContent = secs + 's';
      $('#asrResultEmpty').classList.add('hidden');
      $('#asrResult').classList.remove('hidden');
      $('#asrText').textContent = data.text || '（空）';
      const segBox = $('#asrSegs');
      segBox.innerHTML = '';
      (data.segments || []).forEach((s) => {
        const row = document.createElement('div');
        row.className = 'seg';
        const t = s.start_ms != null ? mmss1(s.start_ms) : '--:--';
        row.innerHTML = `<span class="t">[${escHtml(t)}]</span><span>${escHtml(s.text)}</span>`;
        segBox.appendChild(row);
      });
      const u = data.usage || {};
      $('#asrMeta').textContent = '模型 ' + tr.model + (u.total_tokens ? ' · ' + u.total_tokens + ' tokens' : '');
    } catch (e) {
      $('#asrErr').textContent = e.message;
      $('#asrErr').classList.remove('hidden');
    } finally {
      setBusy(btn, false);
    }
  });

  $('#asrCopy').addEventListener('click', async () => {
    const ok = await copyText($('#asrText').textContent || '');
    toast(ok ? '已复制' : '复制失败');
  });
}

/* ============================ 实时语音 ============================ */

const rt = {
  ws: null, active: false, ctxIn: null, ctxOut: null, stream: null, proc: null,
  src: null, playHead: 0, nodes: new Set(), timer: null, startedAt: 0,
  lines: [], curAssistantBubble: null,
};

function rtSetState(text, live) {
  const el = $('#rtState');
  el.textContent = text;
  el.classList.toggle('live', !!live);
}

function rtAddLine(who, text) {
  const empty = $('#rtEmpty');
  if (empty) empty.classList.add('hidden');
  const log = $('#rtLog');
  const div = document.createElement('div');
  div.className = 'rt-line ' + (who === 'user' ? 'user' : 'ai');
  div.innerHTML = `<span class="rt-who">${who === 'user' ? '你' : 'AI'}</span><span class="rt-bubble"></span>`;
  const bubble = div.querySelector('.rt-bubble');
  bubble.textContent = text || '';
  log.appendChild(div);
  log.scrollTop = log.scrollHeight;
  rt.lines.push({ who, text: text || '' });
  return bubble;
}

function rtPlay(b64) {
  if (!b64) return;
  try {
    if (!rt.ctxOut) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      rt.ctxOut = new Ctx({ sampleRate: 24000 });
    }
    const ab = bufFromB64(b64);
    const i16 = new Int16Array(ab);
    if (!i16.length) return;
    const buf = rt.ctxOut.createBuffer(1, i16.length, 24000);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < i16.length; i++) ch[i] = i16[i] / 32768;
    const node = rt.ctxOut.createBufferSource();
    node.buffer = buf;
    node.connect(rt.ctxOut.destination);
    const now = rt.ctxOut.currentTime;
    if (rt.playHead < now + 0.03) rt.playHead = now + 0.03;
    node.start(rt.playHead);
    rt.playHead += buf.duration;
    rt.nodes.add(node);
    node.onended = () => rt.nodes.delete(node);
  } catch (e) { /* silent */ }
}

function rtSilence() {
  rt.nodes.forEach((n) => { try { n.stop(); } catch (_) {} });
  rt.nodes.clear();
  rt.playHead = 0;
}

function rtOnMessage(raw) {
  if (typeof raw !== 'string') return;
  let ev;
  try { ev = JSON.parse(raw); } catch (_) { return; }
  const t = ev.type;
  if (t === 'session.updated') {
    rtSetState('对话中', true);
    return;
  }
  if (t === 'response.created') {
    rt.curAssistantBubble = null;
    return;
  }
  if (t === 'response.audio.delta' || t === 'response.output_audio.delta') {
    rtPlay(ev.delta || ev.audio || '');
    return;
  }
  if (t === 'response.audio_transcript.delta' || t === 'response.output_audio_transcript.delta') {
    const d = ev.delta || '';
    if (!d) return;
    if (!rt.curAssistantBubble) rt.curAssistantBubble = rtAddLine('ai', '');
    rt.curAssistantBubble.textContent += d;
    rt.lines[rt.lines.length - 1].text += d;
    return;
  }
  if (t === 'conversation.item.input_audio_transcription.completed') {
    if (ev.transcript) rtAddLine('user', ev.transcript);
    return;
  }
  if (t === 'input_audio_buffer.speech_started') {
    rtSilence(); // 打断
    return;
  }
  if (t === 'error') {
    const box = $('#rtErr');
    box.textContent = errText(ev.error || ev);
    box.classList.remove('hidden');
    return;
  }
}

function rtStartMic(ws) {
  const stream = rt.stream;
  const Ctx = window.AudioContext || window.webkitAudioContext;
  let ctx;
  try { ctx = new Ctx({ sampleRate: 24000 }); } catch (_) { ctx = new Ctx(); }
  rt.ctxIn = ctx;
  const src = ctx.createMediaStreamSource(stream);
  const proc = ctx.createScriptProcessor(4096, 1, 1);
  rt.src = src; rt.proc = proc;
  proc.onaudioprocess = (e) => {
    if (!rt.ws || ws.readyState !== 1) return;
    const f = e.inputBuffer.getChannelData(0);
    const f24 = ctx.sampleRate === 24000 ? f : resampleLinear(f, ctx.sampleRate, 24000);
    const i16 = new Int16Array(f24.length);
    for (let i = 0; i < f24.length; i++) {
      const s = Math.max(-1, Math.min(1, f24[i]));
      i16[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    ws.send(JSON.stringify({ type: 'input_audio_buffer.append', audio: b64FromBuffer(i16.buffer) }));
  };
  src.connect(proc);
  proc.connect(ctx.destination);
}

function rtCleanup() {
  rt.active = false;
  clearInterval(rt.timer);
  rt.timer = null;
  if (rt.proc) { rt.proc.onaudioprocess = null; try { rt.proc.disconnect(); } catch (_) {} rt.proc = null; }
  if (rt.src) { try { rt.src.disconnect(); } catch (_) {} rt.src = null; }
  if (rt.stream) { rt.stream.getTracks().forEach((t) => t.stop()); rt.stream = null; }
  if (rt.ctxIn) { try { rt.ctxIn.close(); } catch (_) {} rt.ctxIn = null; }
  if (rt.ctxOut) { try { rt.ctxOut.close(); } catch (_) {} rt.ctxOut = null; }
  rtSilence();
  rt.ws = null;
  rt.playHead = 0;
  rt.curAssistantBubble = null;
  $('#rtToggle').textContent = '开始说话';
  rtSetState('就绪');
}

async function rtStart() {
  $('#rtErr').classList.add('hidden');
  try {
    rtSetState('请求麦克风…');
    rt.stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    rtSetState('连接中…');
    const resp = await fetch('/api/realtime/session');
    const sess = await resp.json();
    if (!sess.url) throw new Error(sess.error ? errText(sess.error) : '会话创建失败');
    const ws = new WebSocket(sess.url, sess.protocols);
    rt.ws = ws;
    ws.onopen = () => {
      try {
        const voice = $('#rtVoice').value || 'elegantgentle-female';
        ws.send(JSON.stringify({
          type: 'session.update',
          session: {
            modalities: ['text', 'audio'],
            instructions: $('#rtInstructions').value.trim(),
            voice,
            input_audio_format: 'pcm16',
            output_audio_format: 'pcm16',
            turn_detection: { type: 'server_vad', prefix_padding_ms: 300, silence_duration_ms: 600 },
          },
        }));
        rtStartMic(ws);
        rt.active = true;
        rt.curAssistantBubble = null;
        $('#rtToggle').textContent = '停止';
        rtSetState('已连接', true);
        rt.startedAt = Date.now();
        $('#rtTimer').textContent = '0:00';
        clearInterval(rt.timer);
        rt.timer = setInterval(() => {
          $('#rtTimer').textContent = mmss(Date.now() - rt.startedAt);
        }, 500);
      } catch (e) {
        const box = $('#rtErr');
        box.textContent = '麦克风 / 会话失败：' + e.message;
        box.classList.remove('hidden');
        try { ws.close(); } catch (_) {}
        rtCleanup();
      }
    };
    ws.onmessage = (ev) => rtOnMessage(ev.data);
    ws.onerror = () => rtSetState('连接错误…');
    ws.onclose = () => { if (rt.ws === ws) rtCleanup(); };
  } catch (e) {
    const box = $('#rtErr');
    box.textContent = e.message;
    box.classList.remove('hidden');
    try { if (rt.stream) { rt.stream.getTracks().forEach((t) => t.stop()); rt.stream = null; } } catch (_) {}
    rtSetState('就绪');
  }
}

function rtStop() {
  const ws = rt.ws;
  rt.ws = null;
  try { if (ws) ws.close(); } catch (_) {}
  rtCleanup();
}

function initRealtime() {
  const sel = $('#rtVoice');
  VOICES.forEach((v) => {
    const o = document.createElement('option');
    o.value = v.id; o.textContent = v.name;
    sel.appendChild(o);
  });
  sel.value = 'elegantgentle-female';

  $('#rtToggle').addEventListener('click', () => {
    if (rt.ws) rtStop(); else rtStart();
  });

  $('#rtExport').addEventListener('click', async () => {
    if (!rt.lines.length) return toast('还没有对话内容');
    const text = rt.lines.map((l) => (l.who === 'user' ? '你：' : 'AI：') + l.text).join('\n');
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `realtime-${Date.now()}.txt`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
}

/* ============================ 生成 ============================ */

const GEN_PRESETS = {
  subway: {
    scene: '早高峰的地铁站，站台突发一阵烟雾，广播响起，人群开始躁动',
    roles: [
      { name: '站务员', desc: '三十岁出头的女性，声音干练沉稳，语速偏快' },
      { name: '乘客', desc: '二十多岁的年轻男生，声音不安，语速急促' },
    ],
    scripts: [
      { speaker: '', text: '[地铁站内人声嘈杂，远处传来警报声]' },
      { speaker: '站务员', text: '(透过广播，沉着有力)各位乘客请注意，站台出现烟雾，请听从工作人员指挥，按秩序向 A 出口疏散。' },
      { speaker: '乘客', text: '(压低声音，着急)哎，这烟哪来的？前面的人快走啊！' },
    ],
  },
  store: {
    scene: '雨夜的二十四小时便利店，只有收银员和一位躲雨的客人',
    roles: [
      { name: '店员', desc: '二十岁左右的男生，声音懒散亲切' },
      { name: '客人', desc: '三十岁的女性，带点疲惫' },
    ],
    scripts: [
      { speaker: '', text: '[雨点敲打玻璃窗，便利店自动门叮咚一声]' },
      { speaker: '店员', text: '(随口)欢迎光临，雨挺大啊。' },
      { speaker: '客人', text: '(叹气)是啊，伞都被吹翻了。' },
    ],
  },
  apron: {
    scene: '夜间的机场停机坪，一架客机正在做起飞前的最后地面检查',
    roles: [
      { name: '地勤', desc: '三十岁上下的男性，声音干练利落，语速快，带着停机坪作业的专注，需要盖过引擎噪音而略提高音量' },
      { name: '机长', desc: '中年男性，声音通过无线电传来，带航空通讯特有的电子压缩与背景电流，沉稳职业' },
      { name: '塔台', desc: '女性，声音同样经无线电传输，字正腔圆略带失真，冷静下达指令' },
    ],
    scripts: [
      { speaker: '', text: '[客机 APU 持续的高频呜鸣，混着牵引车低沉的引擎声]' },
      { speaker: '地勤', text: '(对着头戴通话器，略提高音量盖过噪音)左发进气口检查完毕，轮挡已撤，可以推出。' },
      { speaker: '机长', text: '(无线电话音，压缩失真)收到，请求后推许可，目视地面信号。' },
      { speaker: '塔台', text: '(无线电话音，冷静)同意后推，跑道两三右，地面风零九零三节，祝一路顺风。' },
      { speaker: '', text: '[无线电“嗤”的一声接通，传来带电流的话音]' },
      { speaker: '地勤', text: '(挥动荧光棒指引，大声回应)明白，牵引车开始后推，注意左侧翼尖间距！' },
    ],
  },
};

let genRoles = [];
let genScripts = [];

function genUpdateCounters() {
  const scriptLen = genScripts.reduce((n, s) => n + s.text.length, 0);
  $('#genScriptCount').textContent = scriptLen + ' / 1000';
  $('#genSceneCount').textContent = $('#genScene').value.length + ' / 500';
  $('#genRoleCount').textContent = genRoles.length + ' / 5';
}

function renderGenRoles() {
  const wrap = $('#genRoles');
  wrap.innerHTML = '';
  if (!genRoles.length) {
    wrap.innerHTML = '<div class="empty-note">还没有角色。点下面的「创建角色」。</div>';
  }
  genRoles.forEach((r, i) => {
    const el = document.createElement('div');
    el.className = 'role-card';
    el.innerHTML = `<div class="rc-head">
        <input type="text" ${ATTR}="角色名" value="${escAttr(r.name)}" data-rf="name" data-ri="${i}">
        <button class="rm" type="button" title="删除角色" data-rm-role="${i}">×</button>
      </div>
      <textarea ${ATTR}="音色 / 语气描述" data-rf="desc" data-ri="${i}">${escHtml(r.desc)}</textarea>`;
    wrap.appendChild(el);
  });
  genUpdateCounters();
  updateGenSpeakerSelects();
}

function updateGenSpeakerSelects() {
  $$('#genScripts select').forEach((sel, i) => {
    const cur = sel.value;
    sel.innerHTML = '<option value="">（音效 / BGM）</option>' + genRoles.map((r) =>
      `<option value="${escAttr(r.name)}">${escHtml(r.name || '未命名')}</option>`).join('');
    sel.value = cur;
  });
}

function renderGenScripts() {
  const wrap = $('#genScripts');
  wrap.innerHTML = '';
  if (!genScripts.length) {
    wrap.innerHTML = '<div class="empty-note">一页空白，可能无限。添加对白，或者先从音乐和音效开始。</div>';
  }
  genScripts.forEach((s, i) => {
    const row = document.createElement('div');
    row.className = 'script-row';
    const opts = '<option value="">（音效 / BGM）</option>' + genRoles.map((r) =>
      `<option value="${escAttr(r.name)}">${escHtml(r.name || '未命名')}</option>`).join('');
    row.innerHTML = `<select data-sf="speaker" data-si="${i}">${opts}</select>
      <textarea data-sf="text" data-si="${i}" ${ATTR}="台词；或用 [ ] 写音效 / BGM 描述">${escHtml(s.text)}</textarea>
      <button class="rm" type="button" title="删除" data-rm-script="${i}">×</button>`;
    wrap.appendChild(row);
    const sel = row.querySelector('select');
    sel.value = s.speaker || '';
  });
  genUpdateCounters();
}

function applyGenPreset(name) {
  const p = GEN_PRESETS[name];
  if (!p) return;
  $('#genScene').value = p.scene;
  genRoles = p.roles.map((r) => ({ ...r }));
  genScripts = p.scripts.map((s) => ({ ...s }));
  renderGenRoles();
  renderGenScripts();
  genUpdateCounters();
}

function initGen() {
  $('#genScene').addEventListener('input', genUpdateCounters);

  $$('.chip[data-gscene]').forEach((b) => b.addEventListener('click', () => applyGenPreset(b.dataset.gscene)));

  $('#genRoles').addEventListener('input', (e) => {
    const t = e.target;
    if (!t.dataset.ri) return;
    const i = +t.dataset.ri;
    if (t.dataset.rf === 'name') {
      genRoles[i].name = t.value;
      updateGenSpeakerSelects();
    } else if (t.dataset.rf === 'desc') {
      genRoles[i].desc = t.value;
    }
  });
  $('#genRoles').addEventListener('click', (e) => {
    const b = e.target.closest('[data-rm-role]');
    if (!b) return;
    genRoles.splice(+b.dataset.rmRole, 1);
    renderGenRoles();
    renderGenScripts();
  });
  $('#genScripts').addEventListener('input', (e) => {
    const t = e.target;
    if (!t.dataset.si) return;
    const i = +t.dataset.si;
    if (t.dataset.sf === 'speaker') genScripts[i].speaker = t.value;
    else genScripts[i].text = t.value;
    genUpdateCounters();
  });
  $('#genScripts').addEventListener('click', (e) => {
    const b = e.target.closest('[data-rm-script]');
    if (!b) return;
    genScripts.splice(+b.dataset.rmScript, 1);
    renderGenScripts();
  });

  $('#genAddRole').addEventListener('click', () => {
    if (genRoles.length >= 5) return toast('最多 5 个角色');
    genRoles.push({ name: '角色' + (genRoles.length + 1), desc: '' });
    renderGenRoles();
  });
  $('#genAddLine').addEventListener('click', () => {
    if (!genRoles.length) return toast('请先创建角色，再添加对白');
    genScripts.push({ speaker: genRoles[0].name, text: '' });
    renderGenScripts();
  });
  $('#genAddFx').addEventListener('click', () => {
    genScripts.push({ speaker: '', text: '' });
    renderGenScripts();
  });

  $('#genGo').addEventListener('click', async () => {
    const scene = $('#genScene').value.trim();
    const roles = genRoles
      .filter((r) => r.name.trim() || r.desc.trim())
      .map((r) => ({ name: r.name.trim() || '角色', description: r.desc.trim() }));
    const scripts = genScripts
      .filter((s) => s.text.trim())
      .map((s) => {
        const o = { text: s.text.trim() };
        if (s.speaker && s.speaker.trim()) o.speaker = s.speaker.trim();
        return o;
      });
    const totalLen = scripts.reduce((n, s) => n + s.text.length, 0);
    if (totalLen > 1000) return toast('脚本合计超过 1000 字符');
    if (!scripts.length && !scene && !roles.length) return toast('先写点东西：角色 + 台词，或者一个场景描述');

    const payload = { model: 'stepaudio-3-gen', task: 'text_to_audio', response_format: 'mp3' };
    if (roles.length) payload.roles = roles;
    if (scripts.length) payload.scripts = scripts;
    if (scene) payload.instruction = scene;

    const btn = $('#genGo');
    setBusy(btn, true, '生成中…');
    $('#genErr').classList.add('hidden');
    const t0 = performance.now();
    try {
      const res = await postJSON('/api/gen', payload);
      const ct = (res.headers.get('content-type') || '').toLowerCase();
      if (!res.ok || ct.includes('json')) throw new Error(await readError(res));
      const blob = await res.blob();
      const secs = ((performance.now() - t0) / 1000).toFixed(1);
      $('#genTook').textContent = secs + 's';
      showAudio('gen', blob, `${roles.length} 个角色 · ${scripts.length} 条脚本 · ${fmtBytes(blob.size)} · ${secs}s`, `gen-${Date.now()}.mp3`);
    } catch (e) {
      showErr('gen', e.message);
      toast('生成失败');
    } finally {
      setBusy(btn, false);
    }
  });

  renderGenRoles();
  renderGenScripts();
}

/* ============================ 音乐 ============================ */

const MUSIC_IDEAS = [
  '雨后的城市夜景，轻快的 City Pop，女声主唱，电钢琴与复古合成器，松弛但有前进感。',
  '温暖的木吉他民谣，男声，D major，中速，回忆感十足。',
  '深夜 Lo-fi，钢琴与轻度鼓点，无歌词，适合读书写字。',
  '国风女声，古筝与笛子，慢板，檐下听雨的安静。',
  '高能量的 Synthwave，男声，A minor，疾驰的合成器与鼓机。',
  '温柔的女声抒情慢歌，钢琴铺底，气声，副歌轻轻扬起。',
  '轻快的爵士摇摆，萨克斯与行走贝斯，慵懒的午后。',
];
const MUSIC_TAG_LIST = ['Verse', 'Chorus', 'Instrumental', 'Intro', 'Outro', 'Pre-Chorus', 'Bridge', 'Hook', 'Drop'];
const MUSIC_EMPTY_TEXT = '还没有作品。上面写一句描述，点「开始创作」。';

let musicTask = 'song';
let musicCoverB64 = null;
let musicVocalB64 = null;
let musicPolling = false;
let musicHistory = [];  // 服务端「我的创作」库（/api/music/library，落盘 data/music/）

async function loadMusicLibrary() {
  try {
    const res = await fetch('/api/music/library');
    if (!res.ok) return;
    const data = await res.json();
    musicHistory = data.items || [];
    updateMusicHist();
  } catch (_) { /* 离线时保留现有列表 */ }
}

function musicFileSafe(title, ext) {
  const t = String(title || 'music').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 60) || 'music';
  return t + '.' + (ext || 'mp3');
}

function showMusicLyrics(text) {
  const box = $('#musicLyricsBox');
  if (!box) return;
  let t = (text || '').trim();
  // 纯音乐：歌词只有一个 [Instrumental] 占位，不算歌词
  if (t && t.replace(/\[[^\]]*\]/g, '').trim() === '') t = '';
  if (t) {
    $('#musicLyricsText').textContent = t;
    box.classList.remove('hidden');
    box.open = true; // 生成完直接展开歌词
  } else {
    box.classList.add('hidden');
  }
}

function musicShowTask() {
  const isCover = musicTask === 'cover';
  const isVocal = musicTask === 'vocal';
  $('#musicCoverCard').hidden = !isCover;
  $('#musicVocalCard').hidden = !isVocal;
  $$('#musicTabs .seg-tab').forEach((t) => t.classList.toggle('active', t.dataset.task === musicTask));
  $('#musicHint').textContent = isCover
    ? '歌曲改编：需要参考歌曲 + 歌词；旋律跟原曲走，风格看描述。'
    : isVocal
      ? '清唱配乐：需要干声 + 歌词；保留原声色，配上完整编曲。'
      : '提交后异步生成，一般 1–3 分钟。';
}

function musicHistSig(h) {
  return [h.title || '', h.caption || '', h.size || 0, h.format || '', (h.lyrics || '').length].join('|');
}

function musicHistItem(h) {
  const url = `/api/music/library/${encodeURIComponent(h.id)}`;
  const title = h.title || '未命名';
  const item = document.createElement('div');
  item.className = 'mh-item';
  item.dataset.id = h.id;
  item.dataset.sig = musicHistSig(h);
  item.innerHTML = `<div class="mh-cap"><b>${escHtml(title)}</b> · ${escHtml((h.caption || '').slice(0, 60))}</div>
      <audio controls preload="none" src="${url}"></audio>
      <div class="result-meta"><span>${escHtml(fmtBytes(h.size || 0))} · ${escHtml((h.format || 'mp3').toUpperCase())}</span>
        <span class="mh-actions"><a class="btn ghost small" href="${url}" download="${escAttr(musicFileSafe(title, h.format || 'mp3'))}">下载</a>
        <button class="btn ghost small" type="button" data-del="${escAttr(h.id)}">删除</button></span></div>`;
  if (h.lyrics) {
    const det = document.createElement('details');
    det.className = 'lyrics-out';
    det.innerHTML = `<summary>歌词</summary><pre>${escHtml(h.lyrics)}</pre>`;
    item.appendChild(det);
  }
  return item;
}

// 按 id 就地更新：条目没变就不动 DOM，免得正在播的 audio 被销毁
function updateMusicHist() {
  const wrap = $('#musicHistory');
  if (!musicHistory.length) {
    wrap.innerHTML = '<div class="hint">还没有作品，去创作第一首吧。</div>';
    $('#musicHistCount').textContent = '';
    return;
  }
  $('#musicHistCount').textContent = musicHistory.length + ' 首';
  wrap.querySelectorAll(':scope > .hint').forEach((n) => n.remove());
  const existing = new Map($$(':scope > .mh-item', wrap).map((el) => [el.dataset.id, el]));
  const keep = new Set();
  musicHistory.forEach((h, idx) => {
    let el = existing.get(h.id);
    if (!el || el.dataset.sig !== musicHistSig(h)) el = musicHistItem(h);
    keep.add(h.id);
    const cur = wrap.children[idx];
    if (cur !== el) wrap.insertBefore(el, cur || null);
  });
  existing.forEach((el, id) => { if (!keep.has(id)) el.remove(); });
}

const MUSIC_PENDING_KEY = 'sas.music.pending';

function saveMusicPending(p) {
  try { localStorage.setItem(MUSIC_PENDING_KEY, JSON.stringify(p)); } catch (_) {}
}
function clearMusicPending() {
  try { localStorage.removeItem(MUSIC_PENDING_KEY); } catch (_) {}
}

// 轮询一个已提交的音乐任务直到出结果；成功/失败都会清掉 pending 并复位按钮状态。
async function musicPollTask(tid, cap, t0) {
  const btn = $('#musicGo');
  musicPolling = true;
  setBusy(btn, true, '生成中…');
  $('#musicErr').classList.add('hidden');
  $('#musicEmpty').classList.remove('hidden');
  $('#musicEmpty').textContent = '生成中，一般 1–3 分钟…';
  $('#musicBody').classList.add('hidden'); // 别让上一首的结果和「生成中」同时挂着
  try {
    let queryFails = 0;
    for (;;) {
      await sleep(5000);
      const elapsed = Math.round((Date.now() - t0) / 1000);
      $('#musicStatus').textContent = `生成中… 已等 ${elapsed}s`;
      let q = null, qd = null;
      try {
        q = await postJSON('/api/music/query', { task_id: tid });
        qd = await q.json();
      } catch (_) { /* 网络抖动 → 下面统一重试 */ }
      if (!q || !q.ok) {
        queryFails += 1;
        if (queryFails >= 5) throw new Error('查询连续失败 ' + queryFails + ' 次：' + (qd ? errText(qd) : '网络错误'));
        $('#musicStatus').textContent = `查询抖动，重试中（${queryFails}）… 已等 ${elapsed}s`;
        continue;
      }
      queryFails = 0;
      if (qd.status === 'SUCCESS') {
        if (!qd.audio) throw new Error('SUCCESS 但没有 audio 字段：' + Object.keys(qd).join(','));
        const bytes = new Uint8Array(bufFromB64(qd.audio));
        const blob = new Blob([bytes], { type: 'audio/mpeg' });
        const secs = Math.round((Date.now() - t0) / 1000);
        $('#musicStatus').textContent = `完成 · ${secs}s`;
        const title = qd.title || '未命名';
        const lyricsOut = qd.rewritten_lyrics || qd.lyrics || '';
        const filename = musicFileSafe(title, 'mp3');
        showAudio('music', blob, `《${title}》 · ${cap.slice(0, 40)} · ${fmtBytes(blob.size)} · ${secs}s`, filename);
        showMusicLyrics(lyricsOut);
        // 服务端已落盘（saved_id）；刷新「我的创作」即可持久化
        if (qd.saved_id) await loadMusicLibrary();
        break;
      }
      if (qd.status === 'FAILED') throw new Error(errText(qd.error || qd));
      if (elapsed > 600) throw new Error('等待超时（10 分钟）');
    }
  } catch (e) {
    showErr('music', e.message);
    $('#musicStatus').textContent = '';
    toast('生成失败');
  } finally {
    clearMusicPending();
    musicPolling = false;
    setBusy(btn, false);
    $('#musicEmpty').textContent = MUSIC_EMPTY_TEXT; // 失败时别留着「生成中…」
  }
}

// 刷新页面后接着上一首没轮询完的任务（15 分钟内有效）。
function resumeMusicPending() {
  let p = null;
  try { p = JSON.parse(localStorage.getItem(MUSIC_PENDING_KEY) || 'null'); } catch (_) {}
  if (!p || !p.tid) return;
  const t0 = Number(p.t0) || Date.now();
  if (Date.now() - t0 > 15 * 60 * 1000) { clearMusicPending(); return; }
  $('#musicStatus').textContent = '恢复轮询…';
  musicPollTask(p.tid, String(p.cap || ''), t0);
}

function initMusic() {
  loadMusicLibrary();
  $$('#musicTabs .seg-tab').forEach((t) => t.addEventListener('click', () => {
    musicTask = t.dataset.task;
    musicShowTask();
  }));
  musicShowTask();

  $('#musicHistory').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-del]');
    if (!b) return;
    const id = b.dataset.del;
    const h = musicHistory.find((x) => x.id === id);
    const name = h && h.title ? `《${h.title}》` : '这首';
    if (!confirm(`删除${name}？音频文件也会一起删掉。`)) return;
    try {
      const r = await fetch('/api/music/library/' + encodeURIComponent(id), { method: 'DELETE' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      toast('已删除');
      await loadMusicLibrary();
    } catch (err) {
      toast('删除失败：' + err.message);
    }
  });

  const caption = $('#musicCaption');
  caption.addEventListener('input', () => {
    $('#musicCaptionCount').textContent = caption.value.length + ' / 500';
  });

  $('#musicInspire').addEventListener('click', async () => {
    const btn = $('#musicInspire');
    if (btn.disabled) return;
    setBusy(btn, true, '想灵感…');
    try {
      const res = await postJSON('/api/music/idea', {});
      const d = await res.json();
      if (!res.ok || !d.idea) throw new Error(errText(d));
      caption.value = d.idea.slice(0, 500);
      toast('AI 灵感来啦');
    } catch (e) {
      caption.value = MUSIC_IDEAS[Math.floor(Math.random() * MUSIC_IDEAS.length)];
      toast('AI 灵感失败，先用本地灵感');
    } finally {
      setBusy(btn, false);
      $('#musicCaptionCount').textContent = caption.value.length + ' / 500';
    }
  });

  $('#musicOptimize').addEventListener('click', async () => {
    const btn = $('#musicOptimize');
    if (btn.disabled) return;
    const cur = caption.value.trim();
    if (!cur) return toast('先写点描述，AI 帮你优化');
    setBusy(btn, true, '优化中…');
    try {
      const res = await postJSON('/api/music/optimize', { caption: cur });
      const d = await res.json();
      if (!res.ok || !d.caption) throw new Error(errText(d));
      caption.value = d.caption.slice(0, 500);
      toast('描述已优化');
    } catch (e) {
      toast('优化失败：' + e.message);
    } finally {
      setBusy(btn, false);
      $('#musicCaptionCount').textContent = caption.value.length + ' / 500';
    }
  });

  const topicEl = $('#musicLyricsTopic');
  if (topicEl) topicEl.setAttribute(ATTR, '主题（选填，如：凌晨便利店偶遇初恋）');
  $('#musicWriteLyrics').addEventListener('click', async () => {
    const btn = $('#musicWriteLyrics');
    const cap = caption.value.trim();
    const topic = ($('#musicLyricsTopic').value || '').trim();
    if (!cap && !topic) return toast('先写音乐描述或主题');
    if ($('#musicLyrics').value.trim() && !confirm('已有歌词，AI 写词会覆盖，继续？')) return;
    setBusy(btn, true, '写词中…');
    try {
      const res = await postJSON('/api/music/lyrics', { caption: cap, topic });
      const d = await res.json();
      if (!res.ok) throw new Error(errText(d));
      $('#musicLyrics').value = d.lyrics || '';
      toast('歌词写好了，可继续改');
    } catch (e) {
      toast('写词失败：' + e.message);
    } finally {
      setBusy(btn, false);
    }
  });

  const tagRow = $('#musicTags');
  MUSIC_TAG_LIST.forEach((tag) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'chip tiny'; b.textContent = tag;
    b.addEventListener('click', () => {
      const ta = $('#musicLyrics');
      const ins = (ta.value && !ta.value.endsWith('\n') ? '\n' : '') + `[${tag}]\n`;
      ta.value += ins;
      ta.focus();
    });
    tagRow.appendChild(b);
  });

  $('#musicSongPick').addEventListener('click', () => $('#musicSongFile').click());
  $('#musicSongFile').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    if (f.size > 30 * 1024 * 1024) return toast('文件超过 30MB');
    musicCoverB64 = b64FromBuffer(await f.arrayBuffer());
    $('#musicCoverMeta').textContent = f.name + ' · ' + fmtBytes(f.size);
  });
  $('#musicVocalPick').addEventListener('click', () => $('#musicVocalFile').click());
  $('#musicVocalFile').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    if (f.size > 30 * 1024 * 1024) return toast('文件超过 30MB');
    musicVocalB64 = b64FromBuffer(await f.arrayBuffer());
    $('#musicVocalMeta').textContent = f.name + ' · ' + fmtBytes(f.size);
  });

  $('#musicGo').addEventListener('click', async () => {
    if (musicPolling) return toast('上一首还在生成中…');
    const cap = caption.value.trim();
    if (!cap) return toast('先写音乐描述');
    const lyrics = $('#musicLyrics').value.trim();
    const isInstr = document.querySelector('input[name=musicMode]:checked').value === 'instr';

    const payload = { model_id: 'stepaudio-3-music', caption: cap, response_format: 'mp3' };
    if (musicTask === 'song') {
      payload.task = 'text_to_music';
      if (isInstr) payload.instrumental = true;
      else if (lyrics) payload.lyrics = lyrics;
    } else if (musicTask === 'cover') {
      if (!musicCoverB64) return toast('先选一个参考歌曲');
      if (!lyrics) return toast('歌曲改编需要歌词（可点「歌名与歌词」填写）');
      payload.task = 'music_cover';
      payload.song_audio = musicCoverB64;
      payload.lyrics = lyrics;
    } else {
      if (!musicVocalB64) return toast('先选一个干声文件');
      if (!lyrics) return toast('清唱配乐需要歌词（可点「歌名与歌词」填写）');
      payload.task = 'vocal_to_music';
      payload.vocal_audio = musicVocalB64;
      payload.lyrics = lyrics;
    }

    const btn = $('#musicGo');
    musicPolling = true;
    setBusy(btn, true, '提交中…');
    $('#musicErr').classList.add('hidden');
    const t0 = Date.now();
    let tid = '';
    try {
      const res = await postJSON('/api/music/submit', payload);
      const data = await res.json();
      if (!res.ok) throw new Error(errText(data));
      tid = data.task_id;
      if (!tid) throw new Error('没有返回 task_id：' + JSON.stringify(data).slice(0, 200));
    } catch (e) {
      musicPolling = false;
      setBusy(btn, false);
      showErr('music', e.message);
      $('#musicStatus').textContent = '';
      toast('生成失败');
      return;
    }
    $('#musicStatus').textContent = '已提交 · 等待生成…';
    saveMusicPending({ tid, cap, t0 });
    await musicPollTask(tid, cap, t0);
  });
  resumeMusicPending();
}

/* ============================ 声音库 ============================ */

function initVoices() {
  const grid = $('#voicesGrid');
  VOICES.forEach((v) => {
    const el = document.createElement('div');
    el.className = 'voice-card';
    el.innerHTML = `<div class="vc-top">
        <span class="avatar">${escHtml(v.short)}</span>
        <div><div class="vc-name">${escHtml(v.name)}</div>
          <div class="hint">${escHtml(v.gender)}</div></div>
        <span class="badge realtime" style="margin-left:auto">实时</span>
      </div>
      <div class="vc-desc">${escHtml(v.desc)}</div>
      <div class="vc-id"><code>${escHtml(v.id)}</code>
        <button class="btn ghost small" data-copy="${escAttr(v.id)}">复制 ID</button></div>`;
    grid.appendChild(el);
  });
  grid.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-copy]');
    if (!b) return;
    const ok = await copyText(b.dataset.copy);
    toast(ok ? '已复制 ' + b.dataset.copy : '复制失败');
  });
}

/* ============================ boot ============================ */

initTts();
initDesign();
initAsr();
initRealtime();
initGen();
initMusic();
initVoices();

showView(VIEW_TITLES[location.hash.slice(1)] ? location.hash.slice(1) : 'tts');
if (!VIEW_TITLES[location.hash.slice(1)]) history.replaceState(null, '', '#tts');
