// Pure Browser Agent -- Popup Script

var chatMessages = document.getElementById('chat-messages');
var chatInput = document.getElementById('chat-input');
var sendBtn = document.getElementById('send-btn');
var stopBtn = document.getElementById('stop-btn');
var statusDot = document.getElementById('status-dot');
var muteBtn = document.getElementById('mute-btn');

// ---------------------------------------------------------------------------
// Interface localization (ru / en / zh)
// ---------------------------------------------------------------------------
var I18N = {
  ru: {
    tab_chat: 'Чат', tab_tools: 'Инструменты', tab_debug: 'Отладка',
    tab_saved: 'Сохранённые', tab_settings: 'Настройки',
    mic_title: 'Начать запись команды (альтернатива триггеру)',
    mic_title_start: 'Начать запись команды', mic_title_stop: 'Завершить запись команды',
    mute_title: 'Остановить звук (ТИХО!)', mute_text: 'ТИХО!',
    chat_placeholder: 'Сообщение...', stop_title: 'Остановить агента', send_title: 'Отправить',
    add_tool_label: 'Добавить инструмент (JSON)', add_btn: 'Добавить', load_file: 'Загрузить файл',
    builtin_header: 'Встроенные', custom_header: 'Пользовательские',
    no_custom_tools: 'Нет пользовательских инструментов', delete_title: 'Удалить',
    tool_err_fields: 'Ошибка: нужны поля name, description, parameters',
    tool_err_builtin: 'Ошибка: имя совпадает с встроенным инструментом',
    tool_err_name: 'Ошибка: имя должно соответствовать ^[a-zA-Z0-9_-]{1,64}$',
    tool_err_scripts: 'Ошибка: scripts должен быть строкой или массивом строк',
    tool_added: 'Инструмент "{name}" добавлен', tool_err_json: 'Ошибка JSON: {msg}',
    tool_scripts_warning: 'Предупреждение: поле scripts выполняется как код в контексте страницы. Добавляйте только доверенный код. args доступен внутри, используйте return для результата.',
    saved_label: 'Скачать страницу (без открытия вкладки)',
    save_btn: 'Сохранить', refresh_btn: 'Обновить список',
    no_saved: 'Пока ничего не сохранено.', saved_url_required: 'Введите URL',
    saved_downloading: 'Скачиваю {url} ...', saved_saved: 'Сохранено: {title}',
    saved_error: 'Ошибка: {msg}', saved_btn: 'Сохранено ✓',
    debug_label: 'Распознанный текст (ключевое слово)', clear_btn: 'Очистить',
    http_basic_user: 'Логин HTTP Basic (все эндпоинты)', http_basic_pass: 'Пароль HTTP Basic',
    http_basic_hint: 'Если заполнено, применяется ко всем запросам (LLM, STT, Keyword, TTS, БД). API-ключи при этом отправляются в заголовке X-API-Key. Требуется HTTPS (кроме localhost).',
    http_basic_user_invalid: 'Логин HTTP Basic не должен содержать символ ":"',
    llm_url: 'LLM URL', llm_key: 'LLM API Key', llm_model: 'Модель LLM',
    stt_url: 'STT URL (серверная модель)', stt_key: 'STT API Key', stt_model: 'Модель STT',
    keyword_url: 'Keyword URL (распознавание ключевого слова)',
    keyword_key: 'Keyword API Key', keyword_model: 'Модель Keyword',
    tts_url: 'TTS URL', tts_key: 'TTS API Key', tts_model: 'Модель TTS',
    db_url: 'URL базы данных (sqld HTTP)', db_token: 'Токен базы данных (необязательно)',
    db_max_rows: 'Максимум строк в ответе (по умолчанию 100)',
    db_hint: 'Доступны только запросы на чтение (SELECT/WITH/EXPLAIN/PRAGMA).',
    trigger_word: 'Слово-триггер', listening_label: 'Непрерывное прослушивание',
    listening_hint: 'Постоянно слушать микрофон для триггер-слова',
    theme_label: 'Тема оформления', theme_dark: 'Тёмная',
    theme_light: 'Светлая (по умолчанию)', theme_green: 'Зелёная',
    language_label: 'Язык интерфейса', clear_chat_btn: 'Очистить чат',
    thinking: 'Думаю...', error_prefix: 'Ошибка: ',
    date_locale: 'ru-RU', size_b: 'Б', size_kb: 'КБ', size_mb: 'МБ'
  },
  en: {
    tab_chat: 'Chat', tab_tools: 'Tools', tab_debug: 'Debug',
    tab_saved: 'Saved', tab_settings: 'Settings',
    mic_title: 'Start recording a command (trigger word alternative)',
    mic_title_start: 'Start recording a command', mic_title_stop: 'Stop recording a command',
    mute_title: 'Stop sound (QUIET!)', mute_text: 'QUIET!',
    chat_placeholder: 'Message...', stop_title: 'Stop the agent', send_title: 'Send',
    add_tool_label: 'Add tool (JSON)', add_btn: 'Add', load_file: 'Load file',
    builtin_header: 'Built-in', custom_header: 'Custom',
    no_custom_tools: 'No custom tools', delete_title: 'Delete',
    tool_err_fields: 'Error: name, description and parameters are required',
    tool_err_builtin: 'Error: name conflicts with a built-in tool',
    tool_err_name: 'Error: name must match ^[a-zA-Z0-9_-]{1,64}$',
    tool_err_scripts: 'Error: scripts must be a string or an array of strings',
    tool_added: 'Tool "{name}" added', tool_err_json: 'JSON error: {msg}',
    tool_scripts_warning: 'Warning: the scripts field runs as code in the page context. Only add trusted code. args is available inside; use return for the result.',
    saved_label: 'Download page (without opening a tab)',
    save_btn: 'Save', refresh_btn: 'Refresh list',
    no_saved: 'Nothing saved yet.', saved_url_required: 'Enter a URL',
    saved_downloading: 'Downloading {url} ...', saved_saved: 'Saved: {title}',
    saved_error: 'Error: {msg}', saved_btn: 'Saved ✓',
    debug_label: 'Recognized text (keyword)', clear_btn: 'Clear',
    http_basic_user: 'HTTP Basic login (all endpoints)', http_basic_pass: 'HTTP Basic password',
    http_basic_hint: 'If set, it is applied to all requests (LLM, STT, Keyword, TTS, DB). API keys are then sent in the X-API-Key header. HTTPS is required (except localhost).',
    http_basic_user_invalid: 'HTTP Basic login must not contain ":"',
    llm_url: 'LLM URL', llm_key: 'LLM API Key', llm_model: 'LLM model',
    stt_url: 'STT URL (server model)', stt_key: 'STT API Key', stt_model: 'STT model',
    keyword_url: 'Keyword URL (keyword recognition)',
    keyword_key: 'Keyword API Key', keyword_model: 'Keyword model',
    tts_url: 'TTS URL', tts_key: 'TTS API Key', tts_model: 'TTS model',
    db_url: 'Database URL (sqld HTTP)', db_token: 'Database token (optional)',
    db_max_rows: 'Max rows in response (default 100)',
    db_hint: 'Only read-only queries are allowed (SELECT/WITH/EXPLAIN/PRAGMA).',
    trigger_word: 'Trigger word', listening_label: 'Continuous listening',
    listening_hint: 'Continuously listen to the microphone for the trigger word',
    theme_label: 'Theme', theme_dark: 'Dark',
    theme_light: 'Light (default)', theme_green: 'Green',
    language_label: 'Interface language', clear_chat_btn: 'Clear chat',
    thinking: 'Thinking...', error_prefix: 'Error: ',
    date_locale: 'en-US', size_b: 'B', size_kb: 'KB', size_mb: 'MB'
  },
  zh: {
    tab_chat: '聊天', tab_tools: '工具', tab_debug: '调试',
    tab_saved: '已保存', tab_settings: '设置',
    mic_title: '开始录制命令（触发词的替代方式）',
    mic_title_start: '开始录制命令', mic_title_stop: '停止录制命令',
    mute_title: '停止声音（安静！）', mute_text: '安静！',
    chat_placeholder: '消息...', stop_title: '停止代理', send_title: '发送',
    add_tool_label: '添加工具（JSON）', add_btn: '添加', load_file: '加载文件',
    builtin_header: '内置', custom_header: '自定义',
    no_custom_tools: '没有自定义工具', delete_title: '删除',
    tool_err_fields: '错误：需要 name、description、parameters 字段',
    tool_err_builtin: '错误：名称与内置工具冲突',
    tool_err_name: '错误：名称必须匹配 ^[a-zA-Z0-9_-]{1,64}$',
    tool_err_scripts: '错误：scripts 必须是字符串或字符串数组',
    tool_added: '工具 "{name}" 已添加', tool_err_json: 'JSON 错误：{msg}',
    tool_scripts_warning: '警告：scripts 字段会作为代码在页面上下文中执行。只添加可信代码。内部可使用 args，用 return 返回结果。',
    saved_label: '下载页面（不打开标签页）',
    save_btn: '保存', refresh_btn: '刷新列表',
    no_saved: '尚未保存任何内容。', saved_url_required: '请输入 URL',
    saved_downloading: '正在下载 {url} ...', saved_saved: '已保存：{title}',
    saved_error: '错误：{msg}', saved_btn: '已保存 ✓',
    debug_label: '识别文本（关键词）', clear_btn: '清除',
    http_basic_user: 'HTTP Basic 登录名（所有端点）', http_basic_pass: 'HTTP Basic 密码',
    http_basic_hint: '如果填写，将应用于所有请求（LLM、STT、Keyword、TTS、数据库）。API 密钥将通过 X-API-Key 头发送。需要 HTTPS（localhost 除外）。',
    http_basic_user_invalid: 'HTTP Basic 登录名不能包含 ":"',
    llm_url: 'LLM URL', llm_key: 'LLM API Key', llm_model: 'LLM 模型',
    stt_url: 'STT URL（服务器模型）', stt_key: 'STT API Key', stt_model: 'STT 模型',
    keyword_url: 'Keyword URL（关键词识别）',
    keyword_key: 'Keyword API Key', keyword_model: 'Keyword 模型',
    tts_url: 'TTS URL', tts_key: 'TTS API Key', tts_model: 'TTS 模型',
    db_url: '数据库 URL（sqld HTTP）', db_token: '数据库令牌（可选）',
    db_max_rows: '响应最大行数（默认 100）',
    db_hint: '仅允许只读查询（SELECT/WITH/EXPLAIN/PRAGMA）。',
    trigger_word: '触发词', listening_label: '持续监听',
    listening_hint: '持续监听麦克风以识别触发词',
    theme_label: '主题', theme_dark: '深色',
    theme_light: '浅色（默认）', theme_green: '绿色',
    language_label: '界面语言', clear_chat_btn: '清空聊天',
    thinking: '思考中...', error_prefix: '错误：',
    date_locale: 'zh-CN', size_b: '字节', size_kb: 'KB', size_mb: 'MB'
  }
};

var currentLang = 'en';

function t(key, vars) {
  var dict = I18N[currentLang] || I18N.ru;
  var s = dict[key] != null ? dict[key] : (I18N.en[key] != null ? I18N.en[key] : key);
  if (vars) {
    Object.keys(vars).forEach(function (k) {
      s = s.replace(new RegExp('\\{' + k + '\\}', 'g'), vars[k]);
    });
  }
  return s;
}

function applyI18n() {
  if (I18N[currentLang]) document.documentElement.lang = currentLang === 'zh' ? 'zh-CN' : currentLang;
  document.querySelectorAll('[data-i18n]').forEach(function (el) {
    el.textContent = t(el.getAttribute('data-i18n'));
  });
  document.querySelectorAll('[data-i18n-placeholder]').forEach(function (el) {
    el.setAttribute('placeholder', t(el.getAttribute('data-i18n-placeholder')));
  });
  document.querySelectorAll('[data-i18n-title]').forEach(function (el) {
    el.setAttribute('title', t(el.getAttribute('data-i18n-title')));
  });
  if (micBtn && typeof micActive === 'boolean') updateMicButton(micActive);
}

function setAgentBusy(busy) {
  if (!stopBtn) return;
  stopBtn.style.display = busy ? '' : 'none';
  // While the agent is working the stop button replaces the send button; the
  // send button is re-enabled exactly when the agent goes idle again. (Before,
  // it was disabled but never re-enabled, so after a voice turn the user could
  // no longer type text until reopening the popup.)
  sendBtn.disabled = !!busy;
}

// ---------------------------------------------------------------------------
// Live agent status (announced by background before tool execution)
// ---------------------------------------------------------------------------
browser.runtime.onMessage.addListener(function (msg) {
  if (msg.type === 'AGENT_STATUS' && msg.text) {
    // Pick a distinct style for status lines
    removeThinking();
    var div = document.createElement('div');
    div.className = 'msg status';
    div.textContent = msg.text.replace(/^\[ai\]\s*/, '');
    chatMessages.appendChild(div);
    chatMessages.scrollTop = chatMessages.scrollHeight;
  } else if (msg.type === 'CHAT_UPDATE') {
    // Render a completed turn live (text-typed or voice dialogue).
    if (msg.user && msg.user !== pendingTypedText) {
      renderMessage('user', msg.user);
    }
    removeThinking();
    if (msg.reply) {
      var d = cleanForDisplay(msg.reply);
      if (d) renderMessage('assistant', d);
    }
    pendingTypedText = null;
    setAgentBusy(false);
  } else if (msg.type === 'KEYWORD_DEBUG_TEXT') {
    // DEBUG: keyword detection debug -- append recognized text to the debug log.
    appendKeywordDebug(msg.text, msg.time, msg.hit, msg.kind);
  } else if (msg.type === 'TOOL_DEBUG') {
    // DEBUG: tool execution -- show tool calls, results, and errors.
    appendToolDebug(msg.tool, msg.args, msg.ok, msg.text, msg.time);
  } else if (msg.type === 'COMMAND_STATE') {
    // Recording state changed (started via trigger word or mic button) ->
    // light up / dim the mic button accordingly.
    updateMicButton(!!msg.active);
  } else if (msg.type === 'ADMIN_STATE') {
    bodyAdminMode(!!msg.admin);
  } else if (msg.type === 'AGENT_BUSY') {
    // Show/hide the stop button based on the real background busy state, so it
    // appears even when the popup reopens mid-run or the turn started via voice.
    setAgentBusy(!!msg.busy);
  }
});

var debugTabBtn = document.querySelector('.tab[data-tab="debug"]');
var debugTabPane = document.getElementById('tab-debug');

function bodyAdminMode(admin) {
  if (!debugTabBtn || !debugTabPane) return;
  debugTabBtn.style.display = admin ? '' : 'none';
  debugTabPane.style.display = admin ? '' : 'none';
  if (!admin && debugTabPane.classList.contains('active')) {
    // Switch away from the hidden debug pane if it was showing.
    var chatBtn = document.querySelector('.tab[data-tab="chat"]');
    if (chatBtn) chatBtn.click();
  }
}

// On popup open, sync admin state from background.
browser.runtime.sendMessage({ type: 'GET_ADMIN' }, function (resp) {
  bodyAdminMode(!!(resp && resp.admin));
});

var pendingTypedText = null;

// ===========================================================================
// DEBUG: keyword detection debug tab
// ===========================================================================
var debugLog = document.getElementById('debug-log');

function appendKeywordDebug(text, time, hit, kind) {
  var div = document.createElement('div');
  div.className = 'dbg-line';
  if (kind === 'error') div.className += ' dbg-error';
  else if (kind === 'empty') div.className += ' dbg-empty';
  else if (hit) div.className += ' dbg-hit';
  var t = time ? new Date(time).toLocaleTimeString() : '';
  div.textContent = (t ? '[' + t + '] ' : '') + text;
  debugLog.appendChild(div);
  debugLog.scrollTop = debugLog.scrollHeight;
}

function appendToolDebug(tool, args, ok, text, time) {
  var div = document.createElement('div');
  div.className = 'dbg-line dbg-tool';
  if (!ok) div.className += ' dbg-tool-error';
  else div.className += ' dbg-tool-ok';
  var t = time ? new Date(time).toLocaleTimeString() : '';
  var argStr = '';
  try { argStr = (args && Object.keys(args).length) ? ' ' + JSON.stringify(args) : ''; } catch (_) {}
  var label = (ok ? 'OK ' : 'FAIL ') + tool + argStr;
  div.textContent = (t ? '[' + t + '] ' : '') + label + ' → ' + text;
  debugLog.appendChild(div);
  debugLog.scrollTop = debugLog.scrollHeight;
}

var debugClearBtn = document.getElementById('debug-clear-btn');
if (debugClearBtn) {
  debugClearBtn.addEventListener('click', function () {
    flashButton(debugClearBtn);
    debugLog.innerHTML = '';
  });
}
// ===========================================================================
// END DEBUG
// ===========================================================================

// ---------------------------------------------------------------------------
// Listening toggle (mic button)
// ---------------------------------------------------------------------------
var micBtn = document.getElementById('mic-btn');
var micActive = false;

function updateMicButton(active) {
  micActive = active;
  micBtn.classList.toggle('active', micActive);
  micBtn.title = micActive ? t('mic_title_stop') : t('mic_title_start');
}

// Sends a command to the active tab's content script. The content script is the
// source of truth for recording state, so the mic button can stop a recording
// started by the trigger word too.
function sendMicCommand(command, cb) {
  browser.tabs.query({ active: true, currentWindow: true }, function (tabs) {
    if (tabs[0]) {
      browser.tabs.sendMessage(tabs[0].id, { type: command }, function (response) {
        cb && cb(response);
      });
    }
  });
}

micBtn.addEventListener('click', function () {
  // Toggle: if a recording is active (however it started) -> stop, else start.
  sendMicCommand('TOGGLE_COMMAND', function (response) {
    if (response && typeof response.active === 'boolean') {
      updateMicButton(response.active);
    }
  });
});

// Reflect a recording started earlier (e.g. by trigger word) in the button state.
sendMicCommand('GET_RECORDING_STATE', function (response) {
  if (response && typeof response.active === 'boolean') {
    updateMicButton(response.active);
  }
});

// ---------------------------------------------------------------------------
// Mute / stop TTS ("ТИХО!")
// ---------------------------------------------------------------------------
muteBtn.addEventListener('click', function () {
  browser.runtime.sendMessage({ type: 'STOP_TTS' });
  muteBtn.classList.add('pressed');
  setTimeout(function () { muteBtn.classList.remove('pressed'); }, 200);
});

// Restart a CSS animation on a button so the press/flash effect is visible.
function flashButton(btn) {
  if (!btn) return;
  btn.classList.remove('btn-flash');
  void btn.offsetWidth;
  btn.classList.add('btn-flash');
}

// ---------------------------------------------------------------------------
// Tab switching
// ---------------------------------------------------------------------------
document.querySelectorAll('.tab').forEach(function (tab) {
  tab.addEventListener('click', function () {
    document.querySelectorAll('.tab').forEach(function (t) { t.classList.remove('active'); });
    document.querySelectorAll('.tab-content').forEach(function (c) { c.classList.remove('active'); });
    tab.classList.add('active');
    document.getElementById('tab-' + tab.dataset.tab).classList.add('active');
  });
});

// ---------------------------------------------------------------------------
// Strip agent/JSON content from text before displaying
// ---------------------------------------------------------------------------
function cleanForDisplay(text) {
  if (!text) return '';
  var s = text;
  // Remove [agent] prefix from saved messages
  s = s.replace(/^\[agent\]\s*/i, '');
  // Remove markdown code fences
  s = s.replace(/```(?:json)?\s*\n?[\s\S]*?\n?```/g, '').trim();
  // Remove lines that are pure JSON arrays/objects
  var lines = s.split('\n');
  var clean = [];
  for (var i = 0; i < lines.length; i++) {
    var l = lines[i].trim();
    if (!l) continue;
    // Skip lines that are valid JSON
    if (l[0] === '[' || l[0] === '{') {
      try { JSON.parse(l); continue; } catch (_) {}
    }
    // Skip lines containing action keywords in JSON-like format
    if (l.indexOf('"action"') >= 0 && (l.indexOf('click') >= 0 || l.indexOf('type') >= 0 ||
        l.indexOf('scroll') >= 0 || l.indexOf('read') >= 0 || l.indexOf('navigate') >= 0 ||
        l.indexOf('extract') >= 0 || l.indexOf('wait') >= 0 || l.indexOf('back') >= 0)) {
      continue;
    }
    clean.push(lines[i]);
  }
  return clean.join('\n').trim();
}

// ---------------------------------------------------------------------------
// Render messages
// ---------------------------------------------------------------------------
function renderMessage(role, content) {
  var div = document.createElement('div');
  div.className = 'msg ' + role;
  div.textContent = content;
  chatMessages.appendChild(div);
  chatMessages.scrollTop = chatMessages.scrollHeight;
  return div;
}

function showThinking() {
  return renderMessage('thinking', t('thinking'));
}

function removeThinking() {
  var el = chatMessages.querySelector('.msg.thinking');
  if (el) el.remove();
}

// ---------------------------------------------------------------------------
// Tools management
// ---------------------------------------------------------------------------
var toolsList = document.getElementById('tools-list');
var toolJsonInput = document.getElementById('tool-json-input');
var toolsStatus = document.getElementById('tools-status');

var BUILTIN_TOOL_NAMES = [
  'click_element', 'type_text', 'scroll_page', 'read_page',
  'navigate', 'go_back', 'wait', 'search_page', 'screenshot_info',
  'open_new_tab', 'take_screenshot', 'switch_tab', 'list_tabs',
  'save_page', 'list_saved_pages', 'read_saved_page',
  'db_query', 'db_list_tables', 'db_describe_table'
];

function renderTools() {
  toolsList.innerHTML = '';

  // Built-in tools (read-only)
  var header = document.createElement('div');
  header.className = 'tools-section-header';
  header.textContent = t('builtin_header') + ' (' + BUILTIN_TOOL_NAMES.length + ')';
  toolsList.appendChild(header);

  BUILTIN_TOOL_NAMES.forEach(function (name) {
    var item = document.createElement('div');
    item.className = 'tool-item builtin';
    item.textContent = name;
    toolsList.appendChild(item);
  });

  // Custom tools
  browser.storage.local.get('customTools').then(function (stored) {
    var custom = stored.customTools || [];
    var hdr = document.createElement('div');
    hdr.className = 'tools-section-header';
    hdr.textContent = t('custom_header') + ' (' + custom.length + ')';
    toolsList.appendChild(hdr);

    custom.forEach(function (tool, idx) {
      var item = document.createElement('div');
      item.className = 'tool-item';

      var info = document.createElement('span');
      info.className = 'tool-info';
      info.textContent = tool.name;
      info.title = tool.description || '';
      item.appendChild(info);

      var del = document.createElement('button');
      del.className = 'tool-delete';
      del.textContent = '\u00d7';
      del.title = t('delete_title');
      del.addEventListener('click', function () {
        custom.splice(idx, 1);
        browser.storage.local.set({ customTools: custom }).then(renderTools);
      });
      item.appendChild(del);

      toolsList.appendChild(item);
    });

    if (custom.length === 0) {
      var empty = document.createElement('div');
      empty.className = 'hint';
      empty.textContent = t('no_custom_tools');
      toolsList.appendChild(empty);
    }
  });
}

function addToolFromJSON(jsonStr) {
  try {
    var tool = JSON.parse(jsonStr);
    if (!tool.name || !tool.description || !tool.parameters) {
      toolsStatus.textContent = t('tool_err_fields');
      toolsStatus.style.color = '#e94560';
      return;
    }
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(tool.name)) {
      toolsStatus.textContent = t('tool_err_name');
      toolsStatus.style.color = '#e94560';
      return;
    }
    if (BUILTIN_TOOL_NAMES.indexOf(tool.name) >= 0) {
      toolsStatus.textContent = t('tool_err_builtin');
      toolsStatus.style.color = '#e94560';
      return;
    }
    if (tool.scripts != null) {
      var validScripts = typeof tool.scripts === 'string' ||
        (Array.isArray(tool.scripts) && tool.scripts.every(function (s) { return typeof s === 'string'; }));
      if (!validScripts) {
        toolsStatus.textContent = t('tool_err_scripts');
        toolsStatus.style.color = '#e94560';
        return;
      }
    }
    browser.storage.local.get('customTools').then(function (stored) {
      var custom = stored.customTools || [];
      // Replace if same name exists
      custom = custom.filter(function (t) { return t.name !== tool.name; });
      custom.push(tool);
      return browser.storage.local.set({ customTools: custom });
    }).then(function () {
      toolsStatus.textContent = t('tool_added', { name: tool.name });
      toolsStatus.style.color = '#00cc66';
      toolJsonInput.value = '';
      renderTools();
    });
  } catch (e) {
    toolsStatus.textContent = t('tool_err_json', { msg: e.message });
    toolsStatus.style.color = '#e94560';
  }
}

document.getElementById('add-tool-btn').addEventListener('click', function () {
  flashButton(document.getElementById('add-tool-btn'));
  addToolFromJSON(toolJsonInput.value.trim());
});

document.getElementById('tool-file-input').addEventListener('change', function (e) {
  var file = e.target.files[0];
  if (!file) return;
  var reader = new FileReader();
  reader.onload = function () {
    toolJsonInput.value = reader.result;
    addToolFromJSON(reader.result.trim());
  };
  reader.readAsText(file);
  e.target.value = '';
});

renderTools();

// ---------------------------------------------------------------------------
// Load existing messages
// ---------------------------------------------------------------------------
browser.runtime.sendMessage({ type: 'GET_MESSAGES' }, function (response) {
  if (response && response.messages) {
    response.messages.forEach(function (m) {
      if (m.role === 'user') {
        renderMessage('user', m.content);
      } else if (m.role === 'assistant') {
        var display = cleanForDisplay(m.content);
        if (display) renderMessage('assistant', display);
      }
    });
  }
});

// ---------------------------------------------------------------------------
// Send message
// ---------------------------------------------------------------------------
function sendMessage() {
  var text = chatInput.value.trim();
  if (!text) return;

  chatInput.value = '';
  chatInput.style.height = 'auto';
  setAgentBusy(true);
  sendBtn.disabled = true;
  pendingTypedText = text;
  renderMessage('user', text);
  showThinking();

  browser.runtime.sendMessage({ type: 'CHAT', text: text }, function (response) {
    // The reply is rendered live via CHAT_UPDATE. Only fall back to the
    // direct response when the broadcast did not arrive.
    if (response && response.error) {
      removeThinking();
      renderMessage('error', t('error_prefix') + response.error);
      pendingTypedText = null;
      setAgentBusy(false);
    }
  });
}

sendBtn.addEventListener('click', sendMessage);

// ---------------------------------------------------------------------------
// Stop / interrupt the running agent
// ---------------------------------------------------------------------------
if (stopBtn) {
  stopBtn.addEventListener('click', function () {
    browser.runtime.sendMessage({ type: 'CANCEL_AGENT' }, function () {
      removeThinking();
      setAgentBusy(false);
    });
  });
}

chatInput.addEventListener('keydown', function (e) {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    sendMessage();
  }
});

chatInput.addEventListener('input', function () {
  chatInput.style.height = 'auto';
  chatInput.style.height = Math.min(chatInput.scrollHeight, 80) + 'px';
});

// ---------------------------------------------------------------------------
// Theme
// ---------------------------------------------------------------------------
function applyTheme(theme) {
  var t = ['dark', 'light', 'green'].indexOf(theme) >= 0 ? theme : 'light';
  document.body.setAttribute('data-theme', t);
  var sel = document.getElementById('cfg-theme');
  if (sel) sel.value = t;
}

// ---------------------------------------------------------------------------
// Load config into settings
// ---------------------------------------------------------------------------
browser.runtime.sendMessage({ type: 'GET_AGENT_STATE' }, function (response) {
  // If a run is already in progress when the popup opens (e.g. it was reopened
  // mid-run, or the turn started via voice), surface the stop button immediately.
  if (response && response.busy) setAgentBusy(true);
});

browser.runtime.sendMessage({ type: 'GET_CONFIG' }, function (response) {
  if (response && response.config) {
    var c = response.config;
    document.getElementById('cfg-http-user').value = c.httpBasicUser || '';
    document.getElementById('cfg-http-pass').value = c.httpBasicPass || '';
    document.getElementById('cfg-llm-url').value = c.llmUrl || '';
    document.getElementById('cfg-llm-api-key').value = c.llmApiKey || '';
    document.getElementById('cfg-llm-model').value = c.llmModel || c.model || '';
    document.getElementById('cfg-stt-url').value = c.sttUrl || '';
    document.getElementById('cfg-stt-api-key').value = c.sttApiKey || '';
    document.getElementById('cfg-stt-model').value = c.sttModel || '';
    document.getElementById('cfg-keyword-url').value = c.keywordUrl || '';
    document.getElementById('cfg-keyword-api-key').value = c.keywordApiKey || '';
    document.getElementById('cfg-keyword-model').value = c.keywordModel || '';
    document.getElementById('cfg-tts-url').value = c.ttsUrl || '';
    document.getElementById('cfg-tts-api-key').value = c.ttsApiKey || '';
    document.getElementById('cfg-tts-model').value = c.ttsModel || '';
    document.getElementById('cfg-db-url').value = c.dbUrl || '';
    document.getElementById('cfg-db-token').value = c.dbAuthToken || '';
    document.getElementById('cfg-db-max-rows').value = c.dbMaxRows || 100;
    document.getElementById('cfg-trigger').value = c.triggerWord || '';
    document.getElementById('cfg-listening').checked = !!c.listeningEnabled;
    applyTheme(c.theme);

    currentLang = I18N[c.lang] ? c.lang : 'en';
    var langSel = document.getElementById('cfg-lang');
    if (langSel) langSel.value = currentLang;
    applyI18n();
    // Re-render dynamic lists so their translated labels match the language.
    renderTools();
    refreshSavedPages();

    if (c.listeningEnabled) {
      statusDot.classList.add('active');
    }
  }
});

// ---------------------------------------------------------------------------
// Save settings
// ---------------------------------------------------------------------------
document.getElementById('save-btn').addEventListener('click', function () {
  var httpBasicUser = document.getElementById('cfg-http-user').value.trim();
  if (httpBasicUser.indexOf(':') >= 0) {
    alert(t('http_basic_user_invalid'));
    return;
  }
  var newConfig = {
    httpBasicUser: httpBasicUser,
    httpBasicPass: document.getElementById('cfg-http-pass').value,
    llmUrl: document.getElementById('cfg-llm-url').value.trim(),
    llmApiKey: document.getElementById('cfg-llm-api-key').value.trim(),
    llmModel: document.getElementById('cfg-llm-model').value.trim(),
    sttUrl: document.getElementById('cfg-stt-url').value.trim(),
    sttApiKey: document.getElementById('cfg-stt-api-key').value.trim(),
    sttModel: document.getElementById('cfg-stt-model').value.trim(),
    keywordUrl: document.getElementById('cfg-keyword-url').value.trim(),
    keywordApiKey: document.getElementById('cfg-keyword-api-key').value.trim(),
    keywordModel: document.getElementById('cfg-keyword-model').value.trim(),
    ttsUrl: document.getElementById('cfg-tts-url').value.trim(),
    ttsApiKey: document.getElementById('cfg-tts-api-key').value.trim(),
    ttsModel: document.getElementById('cfg-tts-model').value.trim(),
    dbUrl: document.getElementById('cfg-db-url').value.trim(),
    dbAuthToken: document.getElementById('cfg-db-token').value.trim(),
    dbMaxRows: Number(document.getElementById('cfg-db-max-rows').value) || 100,
    triggerWord: document.getElementById('cfg-trigger').value.trim(),
    listeningEnabled: document.getElementById('cfg-listening').checked,
    theme: document.getElementById('cfg-theme').value,
    lang: document.getElementById('cfg-lang').value,
  };

  browser.runtime.sendMessage({ type: 'SET_CONFIG', config: newConfig }, function () {
    flashButton(document.getElementById('save-btn'));
    var saveBtn = document.getElementById('save-btn');
    if (saveBtn) {
      var orig = saveBtn.textContent;
      saveBtn.textContent = t('saved_btn');
      setTimeout(function () { saveBtn.textContent = orig; }, 1200);
    }
    if (newConfig.listeningEnabled) {
      statusDot.classList.add('active');
      browser.tabs.query({ active: true, currentWindow: true }, function (tabs) {
        if (tabs[0]) {
          browser.tabs.sendMessage(tabs[0].id, { type: 'START_LISTENING' });
        }
      });
    } else {
      statusDot.classList.remove('active');
      browser.tabs.query({ active: true, currentWindow: true }, function (tabs) {
        if (tabs[0]) {
          browser.tabs.sendMessage(tabs[0].id, { type: 'STOP_LISTENING' });
        }
      });
    }
  });
});

// Live preview the theme as soon as the user picks it (applied on save).
var themeSelect = document.getElementById('cfg-theme');
if (themeSelect) {
  themeSelect.addEventListener('change', function () {
    applyTheme(themeSelect.value);
  });
}

// Live preview the interface language as soon as the user picks it (applied on save).
var langSelect = document.getElementById('cfg-lang');
if (langSelect) {
  langSelect.addEventListener('change', function () {
    currentLang = I18N[langSelect.value] ? langSelect.value : 'en';
    applyI18n();
    renderTools();
    refreshSavedPages();
  });
}

// ---------------------------------------------------------------------------
// Clear chat
// ---------------------------------------------------------------------------
document.getElementById('clear-btn').addEventListener('click', function () {
  flashButton(document.getElementById('clear-btn'));
  browser.runtime.sendMessage({ type: 'CLEAR_MESSAGES' }, function () {
    chatMessages.innerHTML = '';
  });
});

// ---------------------------------------------------------------------------
// Saved pages (headless fetch + local storage)
// ---------------------------------------------------------------------------
var savedUrlInput = document.getElementById('saved-url');
var savedSaveBtn = document.getElementById('saved-save-btn');
var savedRefreshBtn = document.getElementById('saved-refresh-btn');
var savedStatus = document.getElementById('saved-status');
var savedList = document.getElementById('saved-list');

function savedStatusMsg(text, isError) {
  savedStatus.textContent = text;
  savedStatus.style.color = isError ? '#c62828' : 'var(--text)';
}

function renderSavedPages(pages) {
  savedList.innerHTML = '';
  if (!pages || pages.length === 0) {
    savedList.textContent = t('no_saved');
    return;
  }
  pages.forEach(function (p) {
    var row = document.createElement('div');
    row.className = 'saved-item';

    var info = document.createElement('div');
    info.className = 'saved-info';
    var title = document.createElement('div');
    title.className = 'saved-title';
    title.textContent = p.title || p.url || '';
    title.title = p.url || '';
    var meta = document.createElement('div');
    meta.className = 'saved-meta';
    meta.textContent = (p.url || '') + ' — ' + toSize(p.sizeBytes) + ' — ' + new Date(p.date).toLocaleString(t('date_locale'));
    info.appendChild(title);
    info.appendChild(meta);

    var del = document.createElement('button');
    del.className = 'btn-secondary saved-del';
    del.textContent = t('delete_title');
    del.addEventListener('click', function () {
      browser.runtime.sendMessage({ type: 'DELETE_SAVED_PAGE', id: p.id }, function () {
        refreshSavedPages();
      });
    });

    row.appendChild(info);
    row.appendChild(del);
    savedList.appendChild(row);
  });
}

function toSize(n) {
  if (n < 1024) return n + ' ' + t('size_b');
  if (n < 1048576) return (n / 1024).toFixed(1) + ' ' + t('size_kb');
  return (n / 1048576).toFixed(1) + ' ' + t('size_mb');
}

function refreshSavedPages() {
  browser.runtime.sendMessage({ type: 'GET_SAVED_PAGES' }, function (resp) {
    if (resp && resp.pages) renderSavedPages(resp.pages);
  });
}

if (savedSaveBtn) {
  savedSaveBtn.addEventListener('click', function () {
    var url = (savedUrlInput.value || '').trim();
    if (!url) { savedStatusMsg(t('saved_url_required'), true); return; }
    savedSaveBtn.disabled = true;
    savedStatusMsg(t('saved_downloading', { url: url }));
    browser.runtime.sendMessage({ type: 'SAVE_PAGE', url: url }, function (resp) {
      savedSaveBtn.disabled = false;
      if (resp && resp.ok) {
        savedStatusMsg(t('saved_saved', { title: resp.title || url }));
        savedUrlInput.value = '';
        refreshSavedPages();
        flashButton(savedSaveBtn);
      } else {
        savedStatusMsg(t('saved_error', { msg: (resp && resp.error) || '' }), true);
      }
    });
  });
}
if (savedRefreshBtn) {
  savedRefreshBtn.addEventListener('click', function () { refreshSavedPages(); });
}

// Load the saved list when the popup opens (and when the tab is actually shown).
refreshSavedPages();

// ---------------------------------------------------------------------------
// Tabs: refresh the saved list whenever it is opened.
// ---------------------------------------------------------------------------
var savedTabBtn = document.querySelector('.tab[data-tab="saved"]');
if (savedTabBtn) {
  savedTabBtn.addEventListener('click', function () {
    setTimeout(refreshSavedPages, 0);
  });
}

// Apply the default interface language immediately so the popup never shows a
// flash of untranslated (Russian) labels before the stored config arrives.
applyI18n();
