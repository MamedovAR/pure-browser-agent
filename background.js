// Pure Browser Agent -- Background
// Исходная версия разрабатывалась в ИЯФ

var DEFAULT_CONFIG = {
  llmUrl: 'https://example.com/v1/chat/completions',
  llmApiKey: '',
  llmModel: 'Qwen 3.6',
  sttUrl: 'https://examples.com/v1/audio/transcriptions',
  sttApiKey: '',
  sttModel: 'gigaam-v3-e2e-rnnt',
  ttsUrl: 'https://examples.com/tts',
  ttsApiKey: '',
  ttsModel: 'omnivoice',
  keywordUrl: 'https://examples.com/v1/audio/transcriptions',
  keywordApiKey: '',
  keywordModel: 'gigaam-v3-e2e-rnnt',
  triggerWord: 'okey',
  listeningEnabled: true,
  theme: 'light',
  lang: 'en',
  model: 'Qwen 3.6',
  dbUrl: '',
  dbAuthToken: '',
  dbMaxRows: 100,
  httpBasicUser: '',
  httpBasicPass: '',
};

var config = Object.assign({}, DEFAULT_CONFIG);

function httpBasicEnabled() {
  return !!(config.httpBasicUser || config.httpBasicPass);
}

function basicAuthHeader(user, password) {
  var bytes = new TextEncoder().encode(String(user || '') + ':' + String(password || ''));
  var bin = '';
  for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return 'Basic ' + btoa(bin);
}

function normalizeEndpointUrl(url) {
  var s = String(url || '').trim();
  if (s && !/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = 'http://' + s;
  return s;
}

function checkBasicAuthUrl(url) {
  if (!httpBasicEnabled()) return null;
  try {
    var u = new URL(String(url));
    var host = (u.hostname || '').toLowerCase();
    var isLocal = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && isLocal)) {
      console.warn('[Pure Browser Agent] Basic auth over plain HTTP (credentials are not encrypted):', url);
    }
    return null;
  } catch (e) {
    return 'Invalid URL: ' + url;
  }
}

function authHintForStatus(status) {
  if (status === 401 || status === 403) {
    return ' (authentication failed: check HTTP Basic login/password and API key)';
  }
  return '';
}

// Build request headers. When global HTTP Basic credentials are configured,
// Authorization carries them and the optional per-endpoint API key is sent in
// X-API-Key. Otherwise the API key is sent as an OpenAI-style Bearer token.
function urlEmbeddedCredentials(url) {
  try {
    var u = new URL(String(url));
    if (u.username || u.password) {
      return { user: decodeURIComponent(u.username), pass: decodeURIComponent(u.password) };
    }
  } catch (_) {}
  return null;
}

function stripUrlCredentials(url) {
  try {
    var u = new URL(String(url));
    if (u.username || u.password) {
      u.username = '';
      u.password = '';
      return u.toString();
    }
  } catch (_) {}
  return url;
}

function withAuth(url, headers, apiKey) {
  var h = Object.assign({}, headers || {});
  var embedded = !httpBasicEnabled() ? urlEmbeddedCredentials(url) : null;
  if (embedded || httpBasicEnabled()) {
    var user = embedded ? embedded.user : config.httpBasicUser;
    var pass = embedded ? embedded.pass : config.httpBasicPass;
    h['Authorization'] = basicAuthHeader(user, pass);
    if (apiKey) h['X-API-Key'] = apiKey;
  } else if (apiKey) {
    h['Authorization'] = 'Bearer ' + apiKey;
  }
  return h;
}
var messages = [];
var agentLoopRunning = false;
// Cancellation for the active agent loop. Incremented on each turn so a cancel
// request targets only the currently running loop, not a freshly started one.
var agentRunId = 0;
// Abort controller for the in-flight LLM stream. `callLLM` listens to this; a
// cancel aborts the fetch so the loop stops promptly instead of waiting for the
// model to finish generating.
var llmAbortCtrl = null;
// Queue for user inputs so nothing is dropped while the loop is busy
// (e.g. a voice message arriving mid-turn must still show up in chat).
var userQueue = [];

// Cross-tab trigger lock: the content script runs in every tab and each tab
// hears the same spoken trigger, so without arbitration a single utterance
// fires once per open tab. The first tab to ACQUIRE_TRIGGER handles it; the
// others are denied. Released by the handling tab (or auto-expired if it dies).
var triggerBusy = false;
var triggerBusySince = 0;
// After the handling tab releases the lock, keep suppressing triggers for a
// short tail: a throttled background tab may process the same utterance a
// little later and would otherwise re-acquire and duplicate it.
var triggerLockedUntil = 0;
var TRIGGER_LOCK_TIMEOUT_MS = 30000;
var TRIGGER_RELEASE_TAIL_MS = 3000;

// Push user input through the queue. Voice STT messages are added to history and
// broadcast to the popup immediately, so the user's message always appears.
function handleUserInput(userText, callback, options) {
  options = options || {};
  if (options.pushUser) {
    messages.push({ role: 'user', content: userText });
    saveMessages();
  }
  if (options.broadcastUser) {
    broadcastChatUpdate(userText, '');
  }

  // --- Admin-mode dialogue (handled entirely in the extension, never the LLM) ---
  // The secret question and its correct answer live only in this background
  // script. The model is never shown the question instruction or the passphrase.
  var handledAdmin = false;
  if (adminChallenge === 'awaiting') {
    adminChallenge = null;
    if (checkAdminAnswer(userText)) {
      adminMode = true;
      broadcastAdminState();
      adminDirectReply('Доступ администратора предоставлен.', userText, callback, options);
    } else {
      // Wrong answer: do NOT keep re-asking — release the challenge so the user
      // can go back to using the AI normally. They may retry the phrase later.
      adminDirectReply('Неверный пароль. Доступ администратора не предоставлен.', userText, callback, options);
    }
    handledAdmin = true;
  } else if (!adminMode && detectAdminIntent(userText)) {
    adminDirectReply(ADMIN_QUESTION, userText, callback, options);
    adminChallenge = 'awaiting';
    handledAdmin = true;
  }
  if (handledAdmin) return;

  userQueue.push({ text: userText, cb: callback, skipUserPush: !!options.pushUser });
  drainUserQueue();
}

// Deliver a direct reply (spoken + shown in popup chat + callback) without
// invoking the LLM. Used for the admin challenge dialogue.
function adminDirectReply(replyText, userText, callback, options) {
  var clean = replyText;
  if (options.pushUser) {
    messages.push({ role: 'assistant', content: clean });
    saveMessages();
  }
  playTTS(clean);
  broadcastChatUpdate(options.pushUser ? '' : userText, clean);
  if (typeof callback === 'function') callback({ reply: clean, isAgentAction: false });
}

function drainUserQueue() {
  if (agentLoopRunning) return;
  var item = userQueue.shift();
  if (!item) return;
  agentLoop(item.text, item.cb, item.skipUserPush);
}

function loadConfig() {
  return browser.storage.local.get('config').then(function (stored) {
    if (stored.config) {
      config = Object.assign({}, DEFAULT_CONFIG, stored.config);
      // Backward compatibility: the old single `model` field was the LLM model.
      if (!stored.config.llmModel && stored.config.model) config.llmModel = stored.config.model;
    }
  }).catch(function () {});
}
function saveConfig() { return browser.storage.local.set({ config: config }).catch(function () {}); }
function normalizeToolArguments(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return '{}';
  try { JSON.parse(raw); return raw; } catch (_) { return '{}'; }
}

function sanitizeMessages(list) {
  if (!Array.isArray(list)) return [];
  var out = [];
  var seq = 0;
  for (var i = 0; i < list.length; i++) {
    var m = list[i];
    if (!m || typeof m !== 'object') continue;
    if (m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length) {
      var fixed = [];
      for (var j = 0; j < m.tool_calls.length; j++) {
        var tc = m.tool_calls[j];
        if (!tc || !tc.function || !tc.function.name) continue;
        fixed.push({
          id: tc.id || ('call_' + (++seq)),
          type: tc.type || 'function',
          function: { name: tc.function.name, arguments: normalizeToolArguments(tc.function.arguments) }
        });
      }
      var resultsById = {};
      var k = i + 1;
      while (k < list.length && list[k] && list[k].role === 'tool') {
        resultsById[list[k].tool_call_id] = list[k];
        k++;
      }
      var kept = fixed.filter(function (c) { return !!resultsById[c.id]; });
      if (kept.length) {
        out.push({ role: 'assistant', content: m.content || null, tool_calls: kept });
        for (var n = 0; n < kept.length; n++) out.push(resultsById[kept[n].id]);
      }
      i = k - 1;
      continue;
    }
    if (m.role === 'tool') continue;
    if (m.role === 'assistant') {
      out.push({ role: 'assistant', content: m.content || '' });
    } else if (m.role === 'user' || m.role === 'system') {
      out.push(m);
    }
  }
  return out;
}

function loadMessages() {
  return browser.storage.local.get('messages').then(function (stored) {
    if (stored.messages) messages = sanitizeMessages(stored.messages);
  }).catch(function () {});
}
function saveMessages() {
  messages = sanitizeMessages(messages);
  return browser.storage.local.set({ messages: messages.slice(-100) }).catch(function () {});
}

// ===========================================================================
// Admin mode (hidden debug) - guarded by a secret question/answer dialogue
// ===========================================================================
// The secret question and its passphrase live ONLY in this background script.
// handleUserInput() intercepts the dialogue itself: it asks the question and
// verifies the reply directly. The LLM / system prompt never sees the question
// instruction or the answer, so neither can leak.
var ADMIN_QUESTION = 'Воет ли чёрная луна?';

var adminMode = false;       // whether hidden admin/debug UI is unlocked
var adminChallenge = null;   // null | 'awaiting' (waiting for the user's answer to the secret question)

// Returns true only for the exact admin-intent phrase (case-insensitive).
function detectAdminIntent(text) {
  if (!text) return false;
  return /администратор ии-агента/i.test(text.trim());
}

// Returns true if the answer plausibly matches the secret meaning.
function checkAdminAnswer(text) {
  return !!text && /(тапир|зов)/i.test(text) && !/нет[^,.]*,?\s*да/i.test(text);
}

function broadcastAdminState() {
  try {
    browser.runtime.sendMessage({ type: 'ADMIN_STATE', admin: adminMode }).catch(function () {});
  } catch (_) {}
}

function broadcastBusyState() {
  try {
    browser.runtime.sendMessage({ type: 'AGENT_BUSY', busy: agentLoopRunning }).catch(function () {});
  } catch (_) {}
}

// ---------------------------------------------------------------------------
// Keyword detection (server-side, same API as STT)
// ---------------------------------------------------------------------------
function sendToKeyword(audioBlob) {
  var fd = new FormData();
  fd.append('file', audioBlob, 'keyword.wav');
  fd.append('model', config.keywordModel || 'gigaam-v3-e2e-rnnt');
  fd.append('response_format', 'json');
  // Do NOT abort on timeout here: ctrl.abort() in Firefox surfaces as
  // "NetworkError when attempting to fetch resource", which reliably drowns
  // the trigger when the single-threaded keyword server is briefly busy. Let
  // the request finish naturally; only report a timeout if it truly hangs.
  return new Promise(function (resolve, reject) {
    var urlErr = checkBasicAuthUrl(config.keywordUrl);
    if (urlErr) { reject(new Error('Keyword: ' + urlErr)); return; }
    var settled = false;
    var timer = setTimeout(function () { if (!settled) { settled = true; reject(new Error('Timeout ' + config.keywordUrl)); } }, 12000);
    fetch(config.keywordUrl, { method: 'POST', headers: withAuth(config.keywordUrl, null, config.keywordApiKey), body: fd }).then(function (r) {
      if (settled) return;
      settled = true; clearTimeout(timer);
      if (!r.ok) reject(new Error('Keyword ' + r.status + authHintForStatus(r.status)));
      else resolve(r.json());
    }).catch(function (e) {
      if (settled) return;
      settled = true; clearTimeout(timer);
      console.error('[Pure Browser Agent] KEYWORD fetch failed ->', config.keywordUrl, '::', e && e.message);
      reject(new Error('Keyword(' + config.keywordUrl + '): ' + (e && e.message || e)));
    });
  });
}

// fetch wrapper that rejects if the request does not settle within timeoutMs.
// Prevents hung keyword/STT requests from blocking/draining connections.
function fetchWithTimeout(url, options, timeoutMs) {
  var ctrl = null;
  if (typeof AbortController !== 'undefined') { ctrl = new AbortController(); }
  var opts = options || {};
  if (ctrl) opts.signal = ctrl.signal;
  return new Promise(function (resolve, reject) {
    var timer = setTimeout(function () {
      if (ctrl) ctrl.abort();
      reject(new Error('Timeout after ' + timeoutMs + 'ms'));
    }, timeoutMs || 10000);
    fetch(url, opts).then(function (r) {
      clearTimeout(timer);
      resolve(r);
    }).catch(function (e) {
      clearTimeout(timer);
      reject(e);
    });
  });
}

// ---------------------------------------------------------------------------
// Saved pages: headless fetch + store HTML in browser.storage.local
// ---------------------------------------------------------------------------
var MAX_SAVED_PAGES = 50;
var SAVED_PAGES_KEY = 'downloaded_pages';

function getSavedPages() {
  return browser.storage.local.get(SAVED_PAGES_KEY).then(function (stored) {
    return Array.isArray(stored[SAVED_PAGES_KEY]) ? stored[SAVED_PAGES_KEY] : [];
  });
}

function savePageByUrl(url, maxBytes) {
  return fetchPage(url, maxBytes).then(function (payload) {
    return getSavedPages().then(function (list) {
      var rec = {
        id: Date.now().toString(36) + Math.random().toString(36).slice(2, 8),
        url: payload.url,
        title: payload.title || payload.url,
        date: Date.now(),
        sizeBytes: payload.html.length,
        html: payload.html
      };
      list.unshift(rec);
      if (list.length > MAX_SAVED_PAGES) list = list.slice(0, MAX_SAVED_PAGES);
      var obj = {};
      obj[SAVED_PAGES_KEY] = list;
      return browser.storage.local.set(obj).catch(function (e) {
        throw new Error('Storage full: ' + e.message);
      }).then(function () { return rec; });
    });
  });
}

function fetchPage(url, maxBytes) {
  if (!/^https?:\/\//i.test(url)) return Promise.reject(new Error('URL must start with http(s)://'));
  return fetchWithTimeout(url, {}, 15000).then(function (res) {
    if (!res.ok) throw new Error('HTTP ' + res.status + ' for ' + url);
    return res.arrayBuffer();
  }).then(function (buf) {
    var bytes = new Uint8Array(buf);
    if (bytes.length > maxBytes) {
      bytes = bytes.slice(0, maxBytes);
    }
    var html = new TextDecoder('utf-8').decode(bytes);
    var title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] ||
      (url.match(/^https?:\/\/([^\/]+)/i) || [])[1] || url;
    title = String(title).replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    return { url: url, title: title, html: html };
  });
}

function getSavedPagesBrief() {
  return getSavedPages().then(function (list) {
    return list.map(function (r) {
      return { id: r.id, url: r.url, title: r.title, date: r.date, sizeBytes: r.sizeBytes };
    });
  });
}

function deleteSavedPage(id) {
  return getSavedPages().then(function (list) {
    list = list.filter(function (r) { return r.id !== id; });
    var obj = {};
    obj[SAVED_PAGES_KEY] = list;
    return browser.storage.local.set(obj);
  });
}

// Decode the most common HTML entities so saved page text is readable.
function decodeHtmlEntities(s) {
  var named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  return String(s).replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, function (m, ent) {
    var lower = ent.toLowerCase();
    if (lower.charAt(0) === '#') {
      var code = lower.charAt(1) === 'x' ? parseInt(lower.slice(2), 16) : parseInt(lower.slice(1), 10);
      return isNaN(code) ? m : String.fromCharCode(code);
    }
    return named[lower] != null ? named[lower] : m;
  });
}

// Strip markup and collapse whitespace, keeping rough block boundaries.
function htmlToText(html) {
  if (!html) return '';
  var s = String(html);
  s = s.replace(/<script[\s\S]*?<\/script>/gi, ' ');
  s = s.replace(/<style[\s\S]*?<\/style>/gi, ' ');
  s = s.replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ');
  s = s.replace(/<!--[\s\S]*?-->/g, ' ');
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<\/(p|div|li|tr|h[1-6]|section|article|header|footer|blockquote|pre)>/gi, '\n');
  s = s.replace(/<[^>]+>/g, ' ');
  s = decodeHtmlEntities(s);
  s = s.replace(/[ \t\f\v]+/g, ' ');
  s = s.replace(/\n[ \t]+/g, '\n');
  s = s.replace(/[ \t]+\n/g, '\n');
  s = s.replace(/\n{3,}/g, '\n\n');
  return s.trim();
}

// Resolve a saved page by id, url, title substring, or index (newest first).
function findSavedPage(sel) {
  sel = sel || {};
  return getSavedPages().then(function (list) {
    var i;
    if (sel.id) {
      for (i = 0; i < list.length; i++) if (list[i].id === String(sel.id)) return list[i];
      return null;
    }
    if (sel.url) {
      var u = String(sel.url).toLowerCase();
      for (i = 0; i < list.length; i++) if ((list[i].url || '').toLowerCase() === u) return list[i];
      for (i = 0; i < list.length; i++) if ((list[i].url || '').toLowerCase().indexOf(u) >= 0) return list[i];
      return null;
    }
    if (sel.title) {
      var q = String(sel.title).toLowerCase();
      for (i = 0; i < list.length; i++) if ((list[i].title || '').toLowerCase().indexOf(q) >= 0) return list[i];
      return null;
    }
    if (typeof sel.index === 'number' && sel.index >= 0 && sel.index < list.length) {
      return list[sel.index];
    }
    return null;
  });
}

// ---------------------------------------------------------------------------
// System prompt -- instructs the LLM on available tools
// ---------------------------------------------------------------------------
var SYSTEM_PROMPT = [
  'You are an AI agent with voice input-output running in a browser extension. You can analyze web pages and perform actions.',
  'You have the following tools available to interact with the current web page.',
  'Use tools when the user asks you to do something on the page.',
  'Use the take_screenshot tool to inspect the visual layout of a page (the image is sent to you).',
  'The remote database is SQLite/libSQL (sqld). When the user asks about data in it, use db_list_tables and db_describe_table to inspect the schema first, then db_query with read-only SQLite syntax. Never use MySQL/PostgreSQL-only syntax such as SHOW TABLES or DESCRIBE. Do not use page tools for database queries.',
  'For general questions, answer normally in plain text.',
  'IMPORTANT: Never use markdown formatting. No asterisks, hashes, backticks, or code fences. NEVER use such symbols as "*", "/", "\\". NEVER use fonts and text highlighting. ',
  'Respond in plain text only.',

].join('\n');

var LANG_NAMES = { ru: 'Russian', en: 'English', zh: 'Chinese' };

function getSystemPrompt() {
  var langName = LANG_NAMES[config.lang] || LANG_NAMES.en;
  return SYSTEM_PROMPT + '\nAlways respond to the user in ' + langName + ', regardless of the language of the request.';
}

// ---------------------------------------------------------------------------
// Remote database (sqld HTTP API) -- read-only tools
// ---------------------------------------------------------------------------
function maskSqlLiterals(sql) {
  var out = '';
  var i = 0;
  var n = sql.length;
  while (i < n) {
    var c = sql[i];
    var d = sql[i + 1];
    if (c === '-' && d === '-') {
      while (i < n && sql[i] !== '\n') { out += ' '; i++; }
      continue;
    }
    if (c === '/' && d === '*') {
      out += '  '; i += 2;
      while (i < n && !(sql[i] === '*' && sql[i + 1] === '/')) {
        out += sql[i] === '\n' ? '\n' : ' '; i++;
      }
      if (i < n) { out += '  '; i += 2; }
      continue;
    }
    if (c === "'" || c === '"' || c === '`') {
      var q = c;
      out += ' '; i++;
      while (i < n) {
        if (sql[i] === q) {
          if (sql[i + 1] === q) { out += '  '; i += 2; continue; }
          out += ' '; i++; break;
        }
        out += sql[i] === '\n' ? '\n' : ' '; i++;
      }
      continue;
    }
    if (c === '[') {
      out += ' '; i++;
      while (i < n && sql[i] !== ']') { out += sql[i] === '\n' ? '\n' : ' '; i++; }
      if (i < n) { out += ' '; i++; }
      continue;
    }
    out += c; i++;
  }
  return out;
}

function validateReadOnlySql(sql) {
  if (typeof sql !== 'string' || !sql.trim()) return 'SQL query is required';
  var masked = maskSqlLiterals(sql).trim();
  var parts = masked.split(';').filter(function (p) { return p.trim(); });
  if (parts.length === 0) return 'SQL query is required';
  if (parts.length > 1) return 'Only a single SQL statement is allowed';
  var stmt = parts[0].trim();
  var m = stmt.match(/^([a-z]+)/i);
  var lead = m ? m[1].toLowerCase() : '';
  if (['select', 'with', 'explain', 'pragma'].indexOf(lead) < 0) {
    return 'Only read-only statements are allowed (SELECT, WITH, EXPLAIN, PRAGMA)';
  }
  if (lead === 'with' || lead === 'explain') {
    if (/\b(insert|update|delete|replace|create|drop|alter|attach|detach|vacuum|reindex|begin|commit|rollback|savepoint|release|truncate|grant|revoke)\b/i.test(stmt)) {
      return 'Only read-only statements are allowed (mutating keywords are forbidden)';
    }
  }
  if (lead === 'pragma') {
    if (stmt.indexOf('=') >= 0) return 'PRAGMA assignments are not allowed (read-only mode)';
    if (/\bwritable_schema\b/i.test(stmt)) return 'PRAGMA writable_schema is not allowed';
  }
  return null;
}

function decodeSqldCell(cell) {
  if (cell === null || typeof cell !== 'object') return cell;
  if (Object.prototype.hasOwnProperty.call(cell, 'type')) {
    var t = cell.type;
    if (t === 'null') return null;
    var v = cell.value;
    if (t === 'integer' || t === 'float') {
      var num = Number(v);
      return isNaN(num) ? v : num;
    }
    return v === undefined ? null : v;
  }
  return cell;
}

function normalizeDbResult(r, maxRows) {
  if (!r || typeof r !== 'object') return { error: 'Unexpected database response' };
  if (r.error) {
    var msg = typeof r.error === 'string' ? r.error : (r.error.message || JSON.stringify(r.error));
    return { error: msg };
  }
  var cols = r.columns || r.cols || [];
  var columns = Array.isArray(cols) ? cols.map(function (c) {
    return typeof c === 'string' ? c : (c && c.name) || String(c);
  }) : [];
  var rawRows = Array.isArray(r.rows) ? r.rows : [];
  var totalRows = rawRows.length;
  var rowCount = typeof r.rows_count === 'number'
    ? r.rows_count
    : (Array.isArray(r.rows) ? totalRows : (typeof r.affected_row_count === 'number' ? r.affected_row_count : totalRows));
  var limit = maxRows > 0 ? maxRows : 100;
  var truncated = false;
  if (rawRows.length > limit) {
    rawRows = rawRows.slice(0, limit);
    truncated = true;
  }
  var rows = rawRows.map(function (row) {
    if (Array.isArray(row)) return row.map(decodeSqldCell);
    if (row && typeof row === 'object' && Array.isArray(row.values)) {
      return row.values.map(decodeSqldCell);
    }
    if (row && typeof row === 'object') {
      return columns.map(function (c) { return decodeSqldCell(row[c]); });
    }
    return [decodeSqldCell(row)];
  });
  if (rowCount > rows.length) truncated = true;
  return { columns: columns, rows: rows, rowCount: rowCount, truncated: truncated };
}

function parseSqldResponse(json, maxRows) {
  if (json == null) return { error: 'Empty database response' };
  if (!Array.isArray(json) && Array.isArray(json.results)) {
    var items = json.results;
    for (var i = 0; i < items.length; i++) {
      var item = items[i];
      if (!item) continue;
      if (item.type === 'error') {
        var em = item.error && item.error.message ? item.error.message : (item.error || 'Database error');
        return { error: String(em) };
      }
      if (item.response) {
        if (item.response.type === 'error') {
          var rm = item.response.error && item.response.error.message ? item.response.error.message : (item.response.error || 'Database error');
          return { error: String(rm) };
        }
        return normalizeDbResult(item.response.result || item.response, maxRows);
      }
      if (item.results !== undefined || item.columns || item.cols) {
        var inner = Array.isArray(item.results) ? item.results[0] : item.results;
        return normalizeDbResult(inner || item, maxRows);
      }
    }
    return { error: 'Unexpected database response' };
  }
  if (Array.isArray(json)) {
    var first = json[0];
    if (!first) return { error: 'Empty database response' };
    if (first.error) return normalizeDbResult(first, maxRows);
    if (first.results !== undefined) {
      var r = Array.isArray(first.results) ? first.results[0] : first.results;
      if (r && r.error) return normalizeDbResult(r, maxRows);
      return normalizeDbResult(r || {}, maxRows);
    }
    if (first.response) {
      if (first.response.type === 'error') {
        var fe = first.response.error && first.response.error.message ? first.response.error.message : (first.response.error || 'Database error');
        return { error: String(fe) };
      }
      return normalizeDbResult(first.response.result || first.response, maxRows);
    }
    return normalizeDbResult(first, maxRows);
  }
  if (typeof json === 'object') {
    if (json.error) return normalizeDbResult(json, maxRows);
    if (json.result) {
      var result = json.result;
      if (Array.isArray(result.step_results)) {
        var errItem = Array.isArray(result.step_errors) ? result.step_errors[0] : null;
        if (errItem) {
          var emsg = errItem.message ? errItem.message : errItem;
          return { error: String(emsg) };
        }
        return normalizeDbResult(result.step_results[0] || {}, maxRows);
      }
      return normalizeDbResult(result, maxRows);
    }
  }
  return { error: 'Unexpected database response: ' + JSON.stringify(json).slice(0, 300) };
}

function buildSqldRequestBody(url, sql) {
  var pathname = '';
  try { pathname = new URL(String(url)).pathname.toLowerCase(); } catch (_) {}
  var stmt = { sql: sql, want_rows: true };
  if (/\/v[23]\/pipeline\/?$/.test(pathname)) {
    return { requests: [{ type: 'execute', stmt: stmt }] };
  }
  if (/\/v1\/execute\/?$/.test(pathname)) {
    return { stmt: stmt };
  }
  if (/\/v1\/batch\/?$/.test(pathname)) {
    return { batch: { steps: [{ stmt: stmt }] } };
  }
  return { statements: [sql] };
}

function sqldEndpointCandidates(dbUrl, sql) {
  var primary = { url: dbUrl, body: buildSqldRequestBody(dbUrl, sql) };
  var pathname = '';
  try { pathname = new URL(dbUrl).pathname.toLowerCase(); } catch (_) {}
  if (/\/v[123]\/(pipeline|execute|batch)\/?$/.test(pathname)) return [primary];
  var base = dbUrl.replace(/\/+$/, '');
  var list = [primary];
  var suffix = ['/v2/pipeline', '/v3/pipeline', '/v1/execute'];
  for (var i = 0; i < suffix.length; i++) {
    var u = base + suffix[i];
    list.push({ url: u, body: buildSqldRequestBody(u, sql) });
  }
  return list;
}

function isRetriableSqldFailure(status, text) {
  if (status === 404 || status === 405 || status === 500) return true;
  return /cannot deserialize|missing field|invalid path|unexpected/i.test(String(text || ''));
}

function sqldQuery(sql, maxRows) {
  if (!config.dbUrl || !String(config.dbUrl).trim()) {
    return Promise.resolve({ error: 'Database is not configured. Set the sqld URL in Settings.' });
  }
  var rawDbUrl = normalizeEndpointUrl(config.dbUrl);
  var dbUrl = stripUrlCredentials(rawDbUrl);
  var dbUrlErr = checkBasicAuthUrl(dbUrl);
  if (dbUrlErr) return Promise.resolve({ error: 'Database: ' + dbUrlErr });
  var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  var timer = null;
  if (ctrl) {
    timer = setTimeout(function () { try { ctrl.abort(); } catch (_) {} }, 15000);
  }
  var headers = withAuth(rawDbUrl, { 'Content-Type': 'application/json' }, config.dbAuthToken);
  var candidates = sqldEndpointCandidates(dbUrl, sql);
  var lastError = '';
  console.log('[Pure Browser Agent] DB SQL:', String(sql || '').slice(0, 1000));

  function attempt(i) {
    if (i >= candidates.length) {
      return Promise.resolve({ error: lastError || 'Database request failed' });
    }
    var c = candidates[i];
    console.log('[Pure Browser Agent] DB request ->', c.url);
    return fetch(c.url, {
      method: 'POST',
      headers: headers,
      body: JSON.stringify(c.body),
      signal: ctrl ? ctrl.signal : undefined
    }).then(function (resp) {
      return resp.text().then(function (text) {
        console.log('[Pure Browser Agent] DB response <-', c.url, resp.status, String(text || '').slice(0, 200));
        if (resp.ok) {
          var json;
          try { json = JSON.parse(text); } catch (_) {
            lastError = 'Invalid JSON from database (' + c.url + '): ' + String(text || '').slice(0, 300);
            if (i + 1 < candidates.length) return attempt(i + 1);
            return { error: lastError };
          }
          var parsed = parseSqldResponse(json, maxRows);
          if (parsed.error && /^Unexpected database response/.test(parsed.error) && i + 1 < candidates.length) {
            lastError = parsed.error;
            return attempt(i + 1);
          }
          return parsed;
        }
        var parsedError = null;
        try {
          var errJson = JSON.parse(text);
          if (errJson && errJson.error) {
            parsedError = typeof errJson.error === 'string' ? errJson.error : (errJson.error.message || JSON.stringify(errJson.error));
          }
        } catch (_) {}
        if (parsedError) {
          return { error: 'Database error: ' + parsedError + authHintForStatus(resp.status) };
        }
        var errText = 'Database HTTP ' + resp.status + authHintForStatus(resp.status) + ' (' + c.url + '): ' + (text || resp.statusText);
        if (i + 1 < candidates.length && isRetriableSqldFailure(resp.status, text)) {
          lastError = errText;
          return attempt(i + 1);
        }
        return { error: errText };
      });
    }, function (e) {
      if (e && e.name === 'AbortError') return { error: 'Database request timed out' };
      var netErr = 'Database request to ' + c.url + ' failed: ' + (e && e.message ? e.message : String(e));
      if (i + 1 < candidates.length) {
        lastError = netErr;
        return attempt(i + 1);
      }
      return { error: netErr };
    });
  }

  return attempt(0).then(function (res) {
    if (timer) clearTimeout(timer);
    return res;
  });
}

function dbReadOnlyQuery(sql, maxRows) {
  var err = validateReadOnlySql(sql);
  if (err) {
    console.warn('[Pure Browser Agent] DB query blocked:', err, String(sql || '').slice(0, 200));
    return Promise.resolve({ error: err });
  }
  var limit = Number(maxRows) > 0
    ? Math.floor(Number(maxRows))
    : (Number(config.dbMaxRows) > 0 ? Math.floor(Number(config.dbMaxRows)) : 100);
  if (limit > 1000) limit = 1000;
  return sqldQuery(sql, limit);
}

// ---------------------------------------------------------------------------
// Tool executor. Content-level tools are delegated to the content script;
// open_new_tab and take_screenshot are background-level (need tabs/capture API).
// ---------------------------------------------------------------------------
function executeTool(toolName, args, tabId) {
  args = args || {};
  console.log('[Pure Browser Agent] executeTool:', toolName, JSON.stringify(args).slice(0, 300));

  // --- open_new_tab: create a new browser tab -------------------------------
  if (toolName === 'open_new_tab') {
    if (!args.url) return Promise.resolve({ error: 'Missing url' });
    return browser.tabs.create({ url: args.url, active: true }).then(function (tab) {
      return { result: 'Opened new tab: ' + args.url, tabId: tab.id };
    }).catch(function (e) { return { error: e.message }; });
  }

  // --- take_screenshot: capture visible tab, return as data URL ------------
  if (toolName === 'take_screenshot') {
    var captureOpts = { format: 'png' };
    return browser.tabs.captureTab(tabId, captureOpts).then(function (dataUrl) {
      // dataUrl is like "data:image/png;base64,..."; keep it for LLM image part.
      return { screenshot: dataUrl };
    }).catch(function (e) { return { error: 'Screenshot failed: ' + e.message }; });
  }

  // --- list_tabs: enumerate open tabs in the current window -----------------
  if (toolName === 'list_tabs') {
    return browser.tabs.query({ currentWindow: true }).then(function (tabs) {
      var list = tabs.map(function (t, i) {
        return { index: i, title: t.title || '', url: t.url || '', active: t.active === true };
      });
      return { tabs: list, count: list.length };
    }).catch(function (e) { return { error: e.message }; });
  }

  // --- switch_tab: activate a tab by title/URL substring or index -----------
  if (toolName === 'switch_tab') {
    var byLast = args.last === true;
    var hasMatch = !!(args.match && String(args.match).trim());
    var hasIndex = typeof args.index === 'number';

    var q = { currentWindow: true };
    if (byLast) q.lastFocusedWindow = true;

    return browser.tabs.query(q).then(function (tabs) {
      var target = null;

      if (byLast) {
        // The last active tab is the one that is not the currently active tab
        // but was most recently used; approximate by picking a non-active tab
        // with the highest lastAccessed.
        target = tabs
          .filter(function (t) { return !t.active; })
          .sort(function (a, b) { return (b.lastAccessed || 0) - (a.lastAccessed || 0); })[0];
      } else if (hasIndex) {
        target = tabs[args.index] || null;
        if (!target) return { error: 'No tab at index ' + args.index + ' (have ' + tabs.length + ')' };
      } else if (hasMatch) {
        var needle = String(args.match).toLowerCase();
        for (var i = 0; i < tabs.length; i++) {
          var t = tabs[i];
          var hay = ((t.title || '') + ' ' + (t.url || '')).toLowerCase();
          if (hay.indexOf(needle) >= 0) { target = t; break; }
        }
        if (!target) return { error: 'No tab matching "' + args.match + '"' };
      } else {
        return { error: 'Provide match, index, or last: true' };
      }

      if (!target) return { error: 'No suitable tab found' };
      return browser.tabs.update(target.id, { active: true }).then(function (updated) {
        return { result: 'Switched to tab "' + (updated.title || '') + '" (' + (updated.url || '') + ')' };
      }).catch(function (e) { return { error: e.message }; });
    });
  }

  // --- db_query: read-only SQL query against sqld ----------------------------
  if (toolName === 'db_query') {
    var sql = String(args.sql || '').trim();
    var fence = sql.match(/^```(?:sql|sqlite)?\s*\n?([\s\S]*?)\n?```$/i);
    if (fence) sql = fence[1].trim();
    return dbReadOnlyQuery(sql, args.max_rows);
  }

  // --- db_list_tables: tables and views from sqlite_master -------------------
  if (toolName === 'db_list_tables') {
    return dbReadOnlyQuery(
      "SELECT type, name FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'libsql_%' ORDER BY type, name",
      1000
    ).then(function (res) {
      if (res.error) return res;
      var typeIdx = res.columns.indexOf('type');
      var nameIdx = res.columns.indexOf('name');
      var tables = res.rows.map(function (row) {
        return { type: row[typeIdx], name: row[nameIdx] };
      });
      return { tables: tables, count: tables.length };
    });
  }

  // --- db_describe_table: PRAGMA table_info(column schema) -------------------
  if (toolName === 'db_describe_table') {
    var table = String(args.table || '').trim();
    if ((table[0] === '"' && table[table.length - 1] === '"') ||
        (table[0] === '`' && table[table.length - 1] === '`') ||
        (table[0] === '[' && table[table.length - 1] === ']')) {
      table = table.slice(1, -1);
    }
    if (!table || table.length > 256 || /[\x00-\x1f]/.test(table)) {
      return Promise.resolve({ error: 'Invalid table name' });
    }
    var safeTable = table.replace(/"/g, '""');
    return dbReadOnlyQuery('PRAGMA table_info("' + safeTable + '")', 1000).then(function (res) {
      if (res.error) return res;
      var cols = res.columns || [];
      var idx = function (n) { return cols.indexOf(n); };
      var iName = idx('name'), iType = idx('type'), iNotNull = idx('notnull'), iDefault = idx('dflt_value'), iPk = idx('pk');
      var columns = (res.rows || []).map(function (row) {
        return {
          name: row[iName],
          type: row[iType],
          notnull: !!row[iNotNull],
          default: row[iDefault],
          pk: !!row[iPk]
        };
      });
      if (!columns.length) return { error: 'Table "' + table + '" not found or has no columns' };
      return { table: table, columns: columns };
    });
  }

  // --- save_page: fetch HTML headless and store locally ---------------------
  if (toolName === 'save_page') {
    if (!args.url) return Promise.resolve({ error: 'Missing url' });
    var cap = Number(args.maxBytes) > 0 ? Number(args.maxBytes) : 4000000;
    return savePageByUrl(String(args.url), cap).then(function (rec) {
      return { result: 'Сохранено: "' + rec.title + '" (' + rec.url + ', ' + rec.sizeBytes + ' байт)', id: rec.id };
    }).catch(function (e) { return { error: e.message || String(e) }; });
  }

  // --- list_saved_pages: metadata for locally saved pages -------------------
  if (toolName === 'list_saved_pages') {
    return getSavedPagesBrief().then(function (list) {
      return { result: list.length ? list : 'No saved pages.', count: list.length, pages: list };
    }).catch(function (e) { return { error: e.message || String(e) }; });
  }

  // --- read_saved_page: extract text from a locally saved page --------------
  if (toolName === 'read_saved_page') {
    return findSavedPage(args).then(function (rec) {
      if (!rec) {
        return getSavedPagesBrief().then(function (list) {
          return {
            error: 'Saved page not found. Provide id, url, title or index.',
            available: list.map(function (r, i) {
              return { index: i, id: r.id, title: r.title, url: r.url };
            })
          };
        });
      }
      var max = Number(args.max_length) > 0 ? Math.floor(Number(args.max_length)) : 8000;
      var text = htmlToText(rec.html);
      var total = text.length;
      var truncated = total > max;
      if (truncated) text = text.slice(0, max);
      return {
        result: text,
        id: rec.id,
        title: rec.title,
        url: rec.url,
        totalChars: total,
        truncated: truncated
      };
    }).catch(function (e) { return { error: e.message || String(e) }; });
  }

  // --- custom tools: run their `scripts` inside the active tab --------------
  if (typeof getToolDefinitions === 'function' && typeof getToolByName === 'function') {
    return getToolDefinitions().then(function (allTools) {
      var def = getToolByName(toolName, allTools);
      var isBuiltin = typeof BUILTIN_TOOLS !== 'undefined' && BUILTIN_TOOLS.some(function (t) {
        return t.name === toolName;
      });
      if (isBuiltin || !def) return null;
      if (!def.scripts) {
        return { error: 'Custom tool "' + toolName + '" has no scripts field and cannot be executed.' };
      }
      return executeCustomToolScript(def, args, tabId);
    }).catch(function () {
      // If the custom tool registry cannot be read, fall back to the built-ins
      // instead of failing the whole tool call.
      return null;
    }).then(function (customResult) {
      if (customResult) return customResult;
      return delegateToContentScript(toolName, args, tabId);
    });
  }

  // --- default: delegate to content script ---------------------------------
  return delegateToContentScript(toolName, args, tabId);
}

// Run a custom tool's script(s) in the page via tabs.executeScript. Each script
// is wrapped in an async function so it can use `args`, `await`, and `return`.
function executeCustomToolScript(def, args, tabId) {
  var scripts = Array.isArray(def.scripts) ? def.scripts : [def.scripts];
  scripts = scripts.filter(function (s) { return typeof s === 'string' && s.trim(); });
  if (!scripts.length) {
    return Promise.resolve({ error: 'Custom tool "' + def.name + '" has an empty scripts field.' });
  }

  var argsJson;
  try { argsJson = JSON.stringify(args || {}); } catch (e) { argsJson = '{}'; }

  var code;
  if (scripts.length === 1) {
    code = '(async function (args) {\n' + scripts[0] + '\n})(' + argsJson + ')';
  } else {
    code = '(async function (args) {\n  var __results = [];\n' +
      scripts.map(function (s) {
        return '  __results.push(await (async function () {\n' + s + '\n  })());';
      }).join('\n') +
      '\n  return __results;\n})(' + argsJson + ')';
  }

  return browser.tabs.executeScript(tabId, { code: code }).then(function (results) {
    var value = results && results[0];
    return { result: value === undefined ? 'done' : value };
  }).catch(function (e) {
    return { error: 'Script error in "' + def.name + '": ' + (e && e.message ? e.message : String(e)) };
  });
}

function delegateToContentScript(toolName, args, tabId) {
  return browser.tabs.sendMessage(tabId, {
    type: 'EXECUTE_TOOL',
    tool: toolName,
    args: args
  }).then(function (response) {
    if (response && response.error) return { error: response.error };
    return response || { result: 'done' };
  }).catch(function (e) {
    // A "NetworkError when attempting to fetch resource" here means the active
    // tab has no content script (privileged/about: pages, addons.mozilla.org,
    // a not-yet-loaded page, or the tab was closed). It is NOT a server network
    // failure. Make that explicit in the debug log.
    if (/networkerror|undefined|fetch resource/i.test(String(e && e.message || e))) {
      return { error: 'Инструмент не выполнен: на активной вкладке нет скрипта агента (about:/привилегированная/незагруженная страница).' };
    }
    return { error: e.message };
  });
}

// ---------------------------------------------------------------------------
// LLM API call (streaming) -- returns { content, tool_calls }
// tool_calls: [{ id, function: { name, arguments } }]
// ---------------------------------------------------------------------------
function callLLM(apiMessages, tools) {
  var body = {
    model: config.llmModel || config.model || 'Qwen 3.6',
    messages: apiMessages,
    stream: true,
    reasoning_effort: 'none',
  };
  if (tools && tools.length > 0) {
    body.tools = tools;
  }

  // Each LLM call may be aborted by a CANCEL_AGENT (which aborts llmAbortCtrl).
  // Use whichever controller is current for this run, so cancelling stops the
  // stream promptly. If abort fires, reject immediately.
  var ctrl = typeof AbortController !== 'undefined' ? llmAbortCtrl : null;

  var llmUrlErr = checkBasicAuthUrl(config.llmUrl);
  if (llmUrlErr) return Promise.reject(new Error('LLM: ' + llmUrlErr));

  return fetch(config.llmUrl, {
    method: 'POST',
    headers: withAuth(config.llmUrl, { 'Content-Type': 'application/json' }, config.llmApiKey),
    body: JSON.stringify(body),
    signal: ctrl ? ctrl.signal : undefined,
  }).then(function (resp) {
    if (!resp.ok) return resp.text().then(function (t) {
      throw new Error('LLM HTTP ' + resp.status + authHintForStatus(resp.status) + ': ' + (t || resp.statusText));
    });

    var reader = resp.body.getReader();
    var decoder = new TextDecoder();
    var content = '';
    var toolCalls = {};  // id -> { id, name, arguments }
    var buf = '';

    function loop() {
      return reader.read().then(function (r) {
        if (r.done) {
          // Process remaining buffer
          if (buf.startsWith('data: ')) {
            processLine(buf.slice(6).trim());
          }
          return buildResult();
        }
        buf += decoder.decode(r.value, { stream: true });
        var lines = buf.split('\n');
        buf = lines.pop() || '';
        for (var i = 0; i < lines.length; i++) {
          if (lines[i].startsWith('data: ')) {
            processLine(lines[i].slice(6).trim());
          }
        }
        return loop();
      });
    }

    function processLine(d) {
      if (!d || d === '[DONE]') return;
      try {
        var p = JSON.parse(d);
        var choice = p.choices && p.choices[0];
        if (!choice) return;
        var delta = choice.delta;
        if (!delta) return;

        // Accumulate text content
        if (delta.content) content += delta.content;

        // Accumulate tool calls (streamed in deltas)
        if (delta.tool_calls) {
          for (var i = 0; i < delta.tool_calls.length; i++) {
            var tc = delta.tool_calls[i];
            var idx = tc.index != null ? tc.index : i;
            if (!toolCalls[idx]) {
              toolCalls[idx] = { id: tc.id || '', name: '', arguments: '' };
            }
            if (tc.id) toolCalls[idx].id = tc.id;
            if (tc.function) {
              if (tc.function.name) toolCalls[idx].name = tc.function.name;
              if (tc.function.arguments) toolCalls[idx].arguments += tc.function.arguments;
            }
          }
        }
      } catch (_) {}
    }

    function buildResult() {
      var calls = [];
      var keys = Object.keys(toolCalls);
      for (var i = 0; i < keys.length; i++) {
        var tc = toolCalls[keys[i]];
        if (tc.name) {
          if (!tc.id) tc.id = 'call_' + Date.now() + '_' + i;
          tc.arguments = normalizeToolArguments(tc.arguments);
          calls.push(tc);
        }
      }
      return { content: content, tool_calls: calls };
    }

    return loop();
  });
}

// ---------------------------------------------------------------------------
// Status announcements (spoken + surfaced to popup)
// ---------------------------------------------------------------------------
var lastStatus = null;

function announceStatus(text) {
  if (!text || !text.trim()) return;
  lastStatus = text;
  console.log('[Pure Browser Agent] Status:', text);
  // Strip internal marker before speaking
  playTTS(text.replace(/^\[ai\]\s*/, ''));
  // Broadcast to any open popup
  try {
    browser.runtime.sendMessage({ type: 'AGENT_STATUS', text: text }).catch(function () {});
  } catch (_) {}
}

// Broadcast a completed user->assistant turn to any open popup.
function broadcastChatUpdate(userText, replyText) {
  if (!userText && !replyText) return;
  try {
    browser.runtime.sendMessage({
      type: 'CHAT_UPDATE',
      user: userText || '',
      reply: replyText || ''
    }).catch(function () {});
  } catch (_) {}
}

// ===========================================================================
// DEBUG: tool execution debug — surface tool calls, results, and errors
// ===========================================================================
// Build a short, log-friendly summary of a tool result (never include images).
function summarizeToolResult(tool, result) {
  if (tool === 'take_screenshot' && result) {
    var ds = result.screenshot || '';
    return 'Screenshot captured (' + Math.max(0, Math.round(ds.length * 3 / 4)) + ' bytes)';
  }
  if (!result) return 'OK';
  if (typeof result === 'object') {
    var s = typeof result.result === 'string' ? result.result : JSON.stringify(result);
    if (typeof s === 'string' && s.length > 500) s = s.substring(0, 500) + '...';
    return s || 'OK';
  }
  var str = String(result);
  return str.length > 500 ? str.substring(0, 500) + '...' : str;
}

function broadcastToolDebug(name, args, ok, text) {
  try {
    browser.runtime.sendMessage({
      type: 'TOOL_DEBUG',
      tool: name,
      args: args,
      ok: !!ok,
      text: text || '',
      time: Date.now()
    }).catch(function () {});
  } catch (_) {}
}
// ===========================================================================
// END DEBUG
// ===========================================================================

// ===========================================================================
// DEBUG: keyword detection debug helpers
// ===========================================================================
function broadcastKeywordDebug(text, triggerWord, kind) {
  if (!text) return;
  var hit = kind === 'text' && triggerWord && text.toLowerCase().indexOf(String(triggerWord).toLowerCase()) >= 0;
  try {
    browser.runtime.sendMessage({
      type: 'KEYWORD_DEBUG_TEXT',
      text: text,
      time: Date.now(),
      hit: !!hit,
      kind: kind || 'text'
    }).catch(function () {});
  } catch (_) {}
}
// ===========================================================================
// END DEBUG
// ===========================================================================

// Translate a tool call into a short Russian status phrase.
function describeToolCall(toolName, args) {
  args = args || {};
  var desc = {
    click_element: '[ai] Кликаю по элементу',
    type_text: '[ai] Ввожу текст',
    scroll_page: '[ai] Прокручиваю страницу',
    read_page: '[ai] Читаю содержимое страницы',
    navigate: '[ai] Перехожу на страницу',
    go_back: '[ai] Возвращаюсь назад',
    wait: '[ai] Жду загрузки',
    search_page: '[ai] Ищу на странице',
    screenshot_info: '[ai] Анализирую страницу',
    db_query: '[ai] Запрашиваю данные из базы',
    db_list_tables: '[ai] Читаю список таблиц базы',
    db_describe_table: '[ai] Читаю схему таблицы',
  }[toolName];

  if (desc) return desc;

  // Fallback for custom tools
  var pretty = toolName.replace(/_/g, ' ');
  return '[ai] Выполняю: ' + pretty;
}

function describeToolBatch(toolCalls) {
  // Collapse into a short single phrase
  var phrases = toolCalls.map(function (tc) {
    var args = {};
    try { args = JSON.parse(tc.arguments); } catch (_) {}
    return describeToolCall(tc.name, args);
  });
  // If many, just say the first / general "working"
  if (phrases.length === 1) return phrases[0];
  if (phrases.length === 2) return phrases[0] + ', затем ' + phrases[1].replace(/^\[ai\]\s*/, '');
  return '[ai] Выполняю несколько действий';
}

// ---------------------------------------------------------------------------
// Agent loop: call LLM, execute tools, repeat until text response
// ---------------------------------------------------------------------------
function agentLoop(userText, sendResponse, skipUserPush) {
  // Wrap the popup/chat response callback so it can be called at most once and
  // never throws. Firefox's sendResponse throws "An unexpected error occurred"
  // when the sender (popup) is already closed, or when it is invoked twice —
  // either would otherwise reject the whole agent loop.
  var responded = false;
  function respond(obj) {
    if (responded) return;
    responded = true;
    try { sendResponse(obj); } catch (_) {}
  }

  if (agentLoopRunning) {
    respond({ error: 'Agent loop already running' });
    return;
  }
  agentLoopRunning = true;
  broadcastBusyState();
  var runId = ++agentRunId;
  // Fresh abort controller so this run can be interrupted mid-stream.
  if (typeof AbortController !== 'undefined') { llmAbortCtrl = new AbortController(); }

  // Add user message (already pushed by handleUserInput for voice input).
  if (!skipUserPush) {
    messages.push({ role: 'user', content: userText });
  }

  // Get tab for tool execution
  var tabId = null;

  function getTabId() {
    if (tabId) return Promise.resolve(tabId);
    return browser.tabs.query({ active: true, currentWindow: true }).then(function (tabs) {
      if (tabs && tabs[0]) { tabId = tabs[0].id; return tabId; }
      throw new Error('No active tab');
    });
  }

  function getTools() {
    if (typeof getToolDefinitions === 'function') {
      return getToolDefinitions();
    }
    return Promise.resolve([]);
  }

  function cancelled() { return runId !== agentRunId; }

  // End this run because it was cancelled: reset state, notify the caller, and
  // let the next queued input proceed. Safe to call multiple times.
  function finishCancelled() {
    if (!agentLoopRunning && !cancelled()) return Promise.resolve();
    agentLoopRunning = false;
    broadcastBusyState();
    try { broadcastChatUpdate('', '[прервано] Действие остановлено пользователем.'); } catch (_) {}
    try { announceStatus('Действие остановлено.'); } catch (_) {}
    respond({ reply: '', cancelled: true });
    return saveMessages().then(function () { drainUserQueue(); }).catch(function () {});
  }

  function loop() {
    // Bail out immediately if this run was cancelled (e.g. user hit "Стоп").
    if (cancelled()) return finishCancelled();
    return getTools().then(function (tools) {
      var openaiTools = typeof getOpenAITools === 'function' ? getOpenAITools(tools) : [];

      // Repair history before sending: empty/invalid tool arguments and orphan
      // tool messages make llama.cpp-style servers return HTTP 500.
      messages = sanitizeMessages(messages);
      // Build messages for API (keep last 20 for context).
      var tail = messages.slice(-20);
      var apiMessages = [
        { role: 'system', content: getSystemPrompt() }
      ].concat(tail);

      // llama.cpp's chat template for tool-use requires at least one "user"
      // message in the request; with a long tool chain the user turn can fall
      // out of the last-20 window, leaving only system/assistant/tool messages
      // and the server responds HTTP 500 ("No user query found in messages").
      // Ensure a user message is always present so the template validates.
      var hasUser = tail.some(function (m) { return m.role === 'user'; });
      if (!hasUser) {
        apiMessages.push({ role: 'user', content: '(continuation of the task; continue and use a tool if needed)' });
      }

      return callLLM(apiMessages, openaiTools);
    }).then(function (result) {
      if (cancelled()) return finishCancelled();
      console.log('[Pure Browser Agent] LLM response:', result.content.substring(0, 200), 'tool_calls:', result.tool_calls.length);

      // If there are tool calls, execute them
      if (result.tool_calls.length > 0) {
        if (cancelled()) return finishCancelled();
        // Announce what the agent is about to do (spoken + shown).
        // Prefer the model's own wording in `content`; fall back to local mapping.
        var statusText = (result.content && result.content.trim())
          ? result.content.trim()
          : describeToolBatch(result.tool_calls);
        announceStatus(statusText);

        // Add assistant message with tool calls to history
        messages.push({
          role: 'assistant',
          content: result.content || null,
          tool_calls: result.tool_calls.map(function (tc) {
            return {
              id: tc.id,
              type: 'function',
              function: { name: tc.name, arguments: normalizeToolArguments(tc.arguments) }
            };
          })
        });

        // Execute each tool call
        return getTabId().then(function (tid) {
          var execPromises = result.tool_calls.map(function (tc) {
            var args = {};
            try { args = JSON.parse(tc.arguments); } catch (_) {}

            function run() {
              if (typeof getToolByName === 'function') {
                // Get all tools to find the handler
                return getToolDefinitions().then(function (allTools) {
                  getToolByName(tc.name, allTools);
                  console.log('[Pure Browser Agent] Executing tool:', tc.name, args);
                  return executeTool(tc.name, args, tid);
                });
              }
              console.log('[Pure Browser Agent] Executing tool:', tc.name, args);
              return executeTool(tc.name, args, tid);
            }

            return run().then(function (toolResult) {
              // DEBUG: report the result (or the error) to the popup debug tab.
              var errText = toolResult && toolResult.error;
              if (errText) {
                broadcastToolDebug(tc.name, args, false, String(errText));
              } else {
                broadcastToolDebug(tc.name, args, true, summarizeToolResult(tc.name, toolResult));
              }
              return toolResult;
            }).catch(function (e) {
              broadcastToolDebug(tc.name, args, false, String(e && e.message || e));
              return { error: (e && e.message) || String(e) };
            });
          });

          return Promise.all(execPromises).then(function (results) {
            // Add tool results to messages. Screenshot results carry an image,
            // which is sent to the LLM as an image_url content part.
            for (var i = 0; i < result.tool_calls.length; i++) {
              var tc = result.tool_calls[i];
              var toolResult = results[i];

              var msgContent;
              if (toolResult && typeof toolResult.screenshot === 'string') {
                var text = 'Site screenshot of the current page.';
                msgContent = [
                  { type: 'text', text: text },
                  { type: 'image_url', image_url: { url: toolResult.screenshot } }
                ];
              } else {
                msgContent = JSON.stringify(toolResult);
                if (msgContent.length > 5000) msgContent = msgContent.substring(0, 5000) + '...';
              }

              messages.push({
                role: 'tool',
                tool_call_id: tc.id,
                name: tc.name,
                content: msgContent
              });
            }

            // Continue the loop
            if (cancelled()) return finishCancelled();
            return loop();
          });
        });
      }

      // No tool calls -> final text response
      var clean = result.content || '';
      messages.push({ role: 'assistant', content: clean });
      return saveMessages().then(function () {
        agentLoopRunning = false;
        broadcastBusyState();
        if (clean) playTTS(clean);
        // Broadcast the turn to any open popup so voice dialogue appears live.
        // For voice (skipUserPush) the user message was already shown, so only
        // send the reply to avoid duplicating it.
        broadcastChatUpdate(skipUserPush ? '' : userText, clean);
        respond({ reply: clean, isAgentAction: false });
        drainUserQueue();
      });
    });
  }

  loop().catch(function (err) {
    // If this was an abort from CANCEL_AGENT, finish cleanly instead of
    // surfacing "AbortError" to the user.
    if (err && (err.name === 'AbortError' || cancelled())) {
      finishCancelled();
      return;
    }
    console.error('[Pure Browser Agent] Agent loop error:', err);
    agentLoopRunning = false;
    broadcastBusyState();
    respond({ error: err.message });
    drainUserQueue();
  });
}

// ---------------------------------------------------------------------------
// STT
// ---------------------------------------------------------------------------
function sendToSTT(audioBlob) {
  var fd = new FormData();
  fd.append('file', audioBlob, 'recording.wav');
  fd.append('model', config.sttModel || 'gigaam-v3-e2e-rnnt');
  fd.append('response_format', 'json');
  var sttUrlErr = checkBasicAuthUrl(config.sttUrl);
  if (sttUrlErr) return Promise.reject(new Error('STT: ' + sttUrlErr));
  return fetch(config.sttUrl, { method: 'POST', headers: withAuth(config.sttUrl, null, config.sttApiKey), body: fd }).then(function (r) {
    if (!r.ok) throw new Error('STT ' + r.status + authHintForStatus(r.status));
    return r.json();
  });
}

// ---------------------------------------------------------------------------
// TTS
// ---------------------------------------------------------------------------
var currentAudio = null;
function detectLang(t) {
  if (/[\u4e00-\u9fff]/.test(t)) return 'zh';
  return /[а-яёА-ЯЁ]/.test(t) ? 'ru' : 'en';
}

function playTTS(text) {
  console.log('[Pure Browser Agent] playTTS called, ttsUrl:', config.ttsUrl, 'text length:', text ? text.length : 0);
  if (!config.ttsUrl) { console.warn('[Pure Browser Agent] TTS: no ttsUrl configured'); return Promise.resolve(); }
  if (!text || !text.trim()) { console.warn('[Pure Browser Agent] TTS: empty text'); return Promise.resolve(); }
  var ttsUrlErr = checkBasicAuthUrl(config.ttsUrl);
  if (ttsUrlErr) { console.warn('[Pure Browser Agent] TTS:', ttsUrlErr); return Promise.resolve(); }
  return fetch(config.ttsUrl, {
    method: 'POST',
    headers: withAuth(config.ttsUrl, { 'Content-Type': 'application/json' }, config.ttsApiKey),
    body: JSON.stringify({ model: config.ttsModel || 'omnivoice', text: text.replace(/\*/g, ''), voice: detectLang(text), rate: 175 }),
  }).then(function (r) {
    console.log('[Pure Browser Agent] TTS response status:', r.status);
    if (!r.ok) throw new Error('TTS ' + r.status + authHintForStatus(r.status));
    return r.blob();
  }).then(function (b) {
    console.log('[Pure Browser Agent] TTS audio blob size:', b.size);
    var u = URL.createObjectURL(b);
    if (currentAudio) { currentAudio.pause(); URL.revokeObjectURL(currentAudio.src); }
    currentAudio = new Audio(u);
    currentAudio.onended = function () { URL.revokeObjectURL(u); currentAudio = null; };
    currentAudio.onerror = function (e) { console.error('[Pure Browser Agent] TTS audio error:', e); URL.revokeObjectURL(u); currentAudio = null; };
    return currentAudio.play().then(function () {
      console.log('[Pure Browser Agent] TTS playing OK');
    });
    }).catch(function (e) {
    console.error('[Pure Browser Agent] TTS error:', e.message || e);
  });
}

function stopTTS() {
  if (currentAudio) {
    currentAudio.pause();
    if (currentAudio.src) URL.revokeObjectURL(currentAudio.src);
    currentAudio = null;
  }
  console.log('[Pure Browser Agent] TTS stopped');
}

// ---------------------------------------------------------------------------
// Message handler
// ---------------------------------------------------------------------------
browser.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
  console.log('[Pure Browser Agent] Received message:', msg.type);

  try {
    return handleMessage(msg, sender, sendResponse);
  } catch (e) {
    // Never let a synchronous exception escape the listener: Firefox turns that
    // into the opaque "An unexpected error occurred" for the sender. Surface a
    // real message instead so the user can see what broke.
    console.error('[Pure Browser Agent] Message handler threw:', e);
    try { sendResponse({ error: (e && e.message) || String(e) }); } catch (_) {}
    return false;
  }
});

function handleMessage(msg, sender, sendResponse) {
  switch (msg.type) {
    case 'GET_CONFIG':
      sendResponse({ config: config });
      return false;

    case 'SET_CONFIG':
      config = Object.assign({}, config, msg.config);
      saveConfig().then(function () { sendResponse({ ok: true }); });
      // Push updated trigger word to content scripts so it stays in sync live.
      browser.tabs.query({ active: true, currentWindow: true }).then(function (tabs) {
        if (tabs && tabs[0]) {
          browser.tabs.sendMessage(tabs[0].id, { type: 'CONFIG_UPDATED', config: config }).catch(function () {});
        }
      }).catch(function () {});
      return true;

    case 'CHAT':
      handleUserInput(msg.text, sendResponse, { pushUser: true, broadcastUser: false });
      return true;

    case 'STT_RESULT':
      sendToSTT(msg.audioBlob).then(function (result) {
        var text = (result.text || '').trim();
        if (!text) { try { sendResponse({ text: '', reply: '' }); } catch (_) {} return; }
        // Voice input: push user message + broadcast immediately so it always
        // shows in the popup chat, even while another turn is in progress.
        handleUserInput(text, function (response) {
          try { sendResponse({ text: text, reply: response.reply || '', isAgentAction: false, error: response.error }); } catch (_) {}
        }, { pushUser: true, broadcastUser: true });
      }).catch(function (err) {
        console.error('[Pure Browser Agent] STT error:', err);
        try { sendResponse({ error: err.message }); } catch (_) {}
      });
      return true;

    case 'KEYWORD_CHECK':
      // Server-side keyword detection: content sends a WAV segment, we transcribe
      // via the keyword endpoint and return the text so content can match the trigger.
      sendToKeyword(msg.audioBlob).then(function (result) {
        var ktext = (result.text || '').trim();
        sendResponse({ text: ktext, ok: true });
        // DEBUG: broadcast EVERY keyword request to the popup debug tab (incl. empty/unknown).
        if (!ktext) {
          broadcastKeywordDebug('[тишина/не распознано]', config.triggerWord, 'empty');
        } else {
          broadcastKeywordDebug(ktext, config.triggerWord, 'text');
        }
      }).catch(function (err) {
        console.error('[Pure Browser Agent] KEYWORD_CHECK error:', err);
        sendResponse({ text: '', ok: false, error: err.message });
        // DEBUG: also surface upstream errors in the debug tab.
        broadcastKeywordDebug('[ошибка: ' + err.message + ']', config.triggerWord, 'error');
      });
      return true;

    case 'GET_MESSAGES':
      var displayMessages = [];
      for (var i = 0; i < messages.length; i++) {
        var m = messages[i];
        if (m.role === 'user' || m.role === 'assistant') {
          displayMessages.push({ role: m.role, content: m.content || '' });
        }
      }
      sendResponse({ messages: displayMessages });
      return false;

    case 'CLEAR_MESSAGES':
      messages = [];
      saveMessages().then(function () { sendResponse({ ok: true }); });
      return true;

    case 'GET_STATUS':
      sendResponse({ listening: config.listeningEnabled, config: config });
      return false;

    case 'GET_ADMIN':
      sendResponse({ admin: adminMode });
      return false;

    case 'GET_AGENT_STATE':
      sendResponse({ busy: agentLoopRunning });
      return false;

    case 'SAVE_PAGE':
      if (!msg.url) { sendResponse({ error: 'Missing url' }); return false; }
      savePageByUrl(String(msg.url), msg.maxBytes).then(function (rec) {
        sendResponse({ ok: true, id: rec.id, title: rec.title, sizeBytes: rec.sizeBytes });
      }).catch(function (e) {
        sendResponse({ error: e.message || String(e) });
      });
      return true;

    case 'GET_SAVED_PAGES':
      getSavedPagesBrief().then(function (list) {
        sendResponse({ pages: list });
      }).catch(function (e) {
        sendResponse({ error: e.message || String(e) });
      });
      return true;

    case 'DELETE_SAVED_PAGE':
      deleteSavedPage(msg.id).then(function () {
        sendResponse({ ok: true });
      }).catch(function (e) {
        sendResponse({ error: e.message || String(e) });
      });
      return true;

    case 'STOP_TTS':
      stopTTS();
      sendResponse({ ok: true });
      return false;

    case 'CANCEL_AGENT':
      // Bump the run id so the currently executing agent loop sees it was
      // cancelled on its next checkpoint, and abort the in-flight LLM stream so
      // a long generation is stopped immediately rather than on completion.
      agentRunId++;
      try { if (llmAbortCtrl) llmAbortCtrl.abort(); } catch (_) {}
      stopTTS();
      sendResponse({ ok: true });
      return false;

    case 'ACQUIRE_TRIGGER': {
      var nowTs = Date.now();
      // Auto-expire a stale lock (handling tab closed/crashed before release).
      if (triggerBusy && nowTs - triggerBusySince > TRIGGER_LOCK_TIMEOUT_MS) {
        triggerBusy = false;
      }
      if (triggerBusy || nowTs < triggerLockedUntil) {
        sendResponse({ granted: false });
      } else {
        triggerBusy = true;
        triggerBusySince = nowTs;
        sendResponse({ granted: true });
      }
      return false;
    }

    case 'RELEASE_TRIGGER':
      triggerBusy = false;
      triggerLockedUntil = Date.now() + TRIGGER_RELEASE_TAIL_MS;
      sendResponse({ ok: true });
      return false;

    default:
      sendResponse({ error: 'Unknown message type' });
      return false;
  }
}

// ---------------------------------------------------------------------------
// Init
// ---------------------------------------------------------------------------
loadConfig().then(function () { loadMessages(); });
console.log('[Pure Browser Agent] Background loaded');
