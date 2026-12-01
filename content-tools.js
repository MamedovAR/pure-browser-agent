// Pure Browser Agent -- Content Tool Executor
// Runs tools on the page when called from background

(function () {
  'use strict';

  // Resolve a (possibly jQuery-style) selector to a single element.
  // Falls back to matching by text content for :contains("...") selectors,
  // which document.querySelector does not understand.
  function resolveSelector(selector) {
    if (arguments.length > 1) {
      // Allow the helper to be reused with a pre-built array of candidates.
      return arguments[1];
    }
    var s = String(selector || '').trim();
    if (!s) return null;

    // Try a plain CSS query first.
    try {
      var el = document.querySelector(s);
      if (el) return el;
    } catch (_) {
      // Ignore invalid CSS and try the jQuery-style fallback below.
    }

    // jQuery/Playwright-style :contains("text") and :has-text("text") support.
    // Split the selector into a tag/base part and the text filter.
    var textMatch = s.match(/(?::contains|:has-text)\(\s*(["'])(.*?)\1\s*\)/i);
    if (textMatch) {
      var needle = textMatch[2];
      var base = s.replace(/(?::contains|:has-text)\(\s*(["']).*?\1\s*\)/gi, '').trim();
      // Collect candidates matching the base part (default: all elements).
      var candidates = [];
      try {
        candidates = base
          ? Array.prototype.slice.call(document.querySelectorAll(base))
          : Array.prototype.slice.call(document.querySelectorAll('*'));
      } catch (_) {
        candidates = Array.prototype.slice.call(document.querySelectorAll('*'));
      }

      var lowerNeedle = needle.toLowerCase();
      // Prefer the deepest element whose own text matches, then any matching.
      var best = null;
      for (var i = 0; i < candidates.length; i++) {
        var c = candidates[i];
        if ((c.textContent || '').toLowerCase().indexOf(lowerNeedle) >= 0) {
          if (!best) best = c;
        }
      }
      return best || null;
    }

    return null;
  }

  var TOOL_HANDLERS = {
    click_element: function (args) {
      var el = resolveSelector(args.selector);
      if (!el) throw new Error('Element not found: ' + args.selector);
      highlightElement(el);
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      el.click();
      return { result: 'Clicked ' + args.selector };
    },

    type_text: function (args) {
      var el = resolveSelector(args.selector);
      if (!el) throw new Error('Element not found: ' + args.selector);
      highlightElement(el);
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      el.focus();
      if (args.clear) el.value = '';
      el.value = (el.value || '') + args.text;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return { result: 'Typed text into ' + args.selector };
    },

    scroll_page: function (args) {
      var amount = args.amount || 500;
      switch (args.direction) {
        case 'down': window.scrollBy({ top: amount, behavior: 'smooth' }); break;
        case 'up': window.scrollBy({ top: -amount, behavior: 'smooth' }); break;
        case 'top': window.scrollTo({ top: 0, behavior: 'smooth' }); break;
        case 'bottom': window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' }); break;
      }
      return { result: 'Scrolled ' + args.direction };
    },

    read_page: function (args) {
      var sel = args.selector || 'body';
      var el = resolveSelector(sel);
      if (!el) throw new Error('Element not found: ' + sel);
      var maxLen = args.max_length || 5000;
      var text = (el.innerText || el.textContent || '').substring(0, maxLen);
      return { result: text, selector: sel, length: text.length };
    },

    navigate: function (args) {
      window.location.href = args.url;
      return { result: 'Navigating to ' + args.url };
    },

    go_back: function () {
      window.history.back();
      return { result: 'Going back' };
    },

    wait: function (args) {
      return new Promise(function (resolve) {
        setTimeout(function () { resolve({ result: 'Waited ' + (args.ms || 1000) + 'ms' }); }, args.ms || 1000);
      });
    },

    search_page: function (args) {
      var maxResults = args.max_results || 10;
      var results = [];

      if (args.type === 'text') {
        // Search by text content (case insensitive)
        var all = document.querySelectorAll('*');
        var query = args.query.toLowerCase();
        for (var i = 0; i < all.length && results.length < maxResults; i++) {
          var el = all[i];
          if (el.children.length === 0 && el.textContent.toLowerCase().indexOf(query) >= 0) {
            results.push({
              tag: el.tagName.toLowerCase(),
              text: el.textContent.substring(0, 100),
              id: el.id || null,
              className: el.className || null
            });
          }
        }
      } else {
        // CSS selector search
        var els = document.querySelectorAll(args.query);
        for (var i = 0; i < els.length && results.length < maxResults; i++) {
          var el = els[i];
          results.push({
            tag: el.tagName.toLowerCase(),
            text: (el.innerText || el.textContent || '').substring(0, 100),
            id: el.id || null,
            className: el.className || null,
            href: el.href || null,
            type: el.type || null,
            placeholder: el.placeholder || null
          });
        }
      }

      return { results: results, count: results.length };
    },

    screenshot_info: function () {
      var forms = document.querySelectorAll('form');
      var buttons = document.querySelectorAll('button, input[type=submit], input[type=button], a.btn, [role=button]');
      var inputs = document.querySelectorAll('input, textarea, select');
      var links = document.querySelectorAll('a[href]');

      var info = {
        title: document.title,
        url: window.location.href,
        forms: [],
        buttons: [],
        inputs: [],
        important_links: []
      };

      forms.forEach(function (f) {
        info.forms.push({ action: f.action, method: f.method, id: f.id });
      });

      buttons.forEach(function (b) {
        if (info.buttons.length < 15) {
          info.buttons.push({
            tag: b.tagName.toLowerCase(),
            text: (b.textContent || b.value || '').substring(0, 50).trim(),
            id: b.id || null,
            type: b.type || null,
            disabled: b.disabled
          });
        }
      });

      inputs.forEach(function (inp) {
        if (info.inputs.length < 15) {
          info.inputs.push({
            tag: inp.tagName.toLowerCase(),
            type: inp.type || 'text',
            name: inp.name || null,
            id: inp.id || null,
            placeholder: inp.placeholder || null,
            value: (inp.value || '').substring(0, 50)
          });
        }
      });

      links.forEach(function (a) {
        if (info.important_links.length < 15) {
          var text = (a.textContent || '').substring(0, 50).trim();
          if (text) {
            info.important_links.push({ text: text, href: a.href });
          }
        }
      });

      return info;
    }
  };

  function highlightElement(el) {
    el.classList.add('ai-agent-highlight');
    setTimeout(function () { el.classList.remove('ai-agent-highlight'); }, 2000);
  }

  // Message listener for tool execution
  browser.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    if (msg.type === 'EXECUTE_TOOL') {
      var handler = TOOL_HANDLERS[msg.tool];
      if (!handler) {
        sendResponse({ error: 'Unknown tool: ' + msg.tool });
        return false;
      }

      var result;
      try {
        result = handler(msg.args || {});
      } catch (e) {
        // Never let a synchronous tool error escape the listener: an uncaught
        // throw here could kill the content script's message handling for this
        // page (silently breaking voice/listening until the tab is reloaded).
        sendResponse({ error: e.message || String(e) });
        return false;
      }
      if (result && typeof result.then === 'function') {
        result.then(function (r) { sendResponse(r); }).catch(function (e) {
          sendResponse({ error: e.message });
        });
        return true;
      }

      sendResponse(result);
      return false;
    }

    if (msg.type === 'EXECUTE_ACTIONS') {
      executeLegacyActions(msg.actions).then(function () {
        sendResponse({ ok: true });
      });
      return true;
    }
  });

  // Legacy action executor (for backwards compatibility)
  function executeLegacyActions(actions) {
    var i = 0;
    function next() {
      if (i >= actions.length) return Promise.resolve();
      var a = actions[i++];
      var toolName = a.action === 'click' ? 'click_element' :
                     a.action === 'type' ? 'type_text' :
                     a.action === 'scroll' ? 'scroll_page' :
                     a.action === 'read' ? 'read_page' :
                     a.action === 'navigate' ? 'navigate' :
                     a.action === 'wait' ? 'wait' :
                     a.action === 'back' ? 'go_back' : null;

      if (!toolName) return next();

      var args = {};
      if (a.selector) args.selector = a.selector;
      if (a.text) args.text = a.text;
      if (a.direction) { args.direction = a.direction; args.amount = a.amount; }
      if (a.url) args.url = a.url;
      if (a.ms) args.ms = a.ms;

      var handler = TOOL_HANDLERS[toolName];
      if (!handler) return next();

      var result = handler(args);
      if (result && typeof result.then === 'function') {
        return result.then(function () {
          return new Promise(function (r) { setTimeout(r, 300); });
        }).then(next);
      }
      return new Promise(function (r) { setTimeout(r, 300); }).then(next);
    }
    return next();
  }
})();
