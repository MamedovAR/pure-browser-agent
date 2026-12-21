// Pure Browser Agent -- Tool Registry
// Each tool: { name, description, parameters (JSON Schema), execute(args, tabId) }

var BUILTIN_TOOLS = [
  {
    name: 'click_element',
    description: 'Click on a page element by CSS selector. Use this to press buttons, links, or interact with any clickable element.',
    parameters: {
      type: 'object',
      properties: {
        selector: { type: 'string', description: 'CSS selector of the element to click, e.g. "#submit-btn", ".nav-link", "button[type=submit]"' }
      },
      required: ['selector']
    }
  },
  {
    name: 'type_text',
    description: 'Type text into an input field, textarea, or contenteditable element.',
    parameters: {
      type: 'object',
      properties: {
        selector: { type: 'string', description: 'CSS selector of the input element' },
        text: { type: 'string', description: 'Text to type into the field' },
        clear: { type: 'boolean', description: 'Clear the field first before typing', default: false }
      },
      required: ['selector', 'text']
    }
  },
  {
    name: 'scroll_page',
    description: 'Scroll the page up or down.',
    parameters: {
      type: 'object',
      properties: {
        direction: { type: 'string', enum: ['down', 'up', 'top', 'bottom'], description: 'Direction to scroll' },
        amount: { type: 'number', description: 'Pixels to scroll (default 500). Ignored for top/bottom.' }
      },
      required: ['direction']
    }
  },
  {
    name: 'read_page',
    description: 'Read the text content of a page element or the entire page. Use this to gather information before acting.',
    parameters: {
      type: 'object',
      properties: {
        selector: { type: 'string', description: 'CSS selector to read. Omit or use "body" for the entire page.' },
        max_length: { type: 'number', description: 'Maximum characters to return (default 5000)' }
      }
    }
  },
  {
    name: 'navigate',
    description: 'Navigate the browser to a URL.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Full URL to navigate to' }
      },
      required: ['url']
    }
  },
  {
    name: 'go_back',
    description: 'Navigate back in browser history.',
    parameters: { type: 'object', properties: {} }
  },
  {
    name: 'wait',
    description: 'Wait for a specified number of milliseconds.',
    parameters: {
      type: 'object',
      properties: {
        ms: { type: 'number', description: 'Milliseconds to wait (default 1000)' }
      }
    }
  },
  {
    name: 'search_page',
    description: 'Find all elements matching a text query or CSS selector. Returns element info (tag, text, attributes).',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'CSS selector or text to search for' },
        type: { type: 'string', enum: ['css', 'text'], description: 'Search by CSS selector or text content', default: 'css' },
        max_results: { type: 'number', description: 'Maximum results (default 10)' }
      },
      required: ['query']
    }
  },
  {
    name: 'screenshot_info',
    description: 'Get basic info about the current page: title, URL, and a summary of visible elements (forms, buttons, links).',
    parameters: { type: 'object', properties: {} }
  },
  {
    name: 'open_new_tab',
    description: 'Open a new browser tab with the given URL. The new tab becomes the active tab.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Full URL to open in a new tab' }
      },
      required: ['url']
    }
  },
  {
    name: 'take_screenshot',
    description: 'Capture a screenshot of the visible area of the current tab and send it to the LLM as an image. Use this to inspect the visual layout, colors, or what is currently on screen.',
    parameters: { type: 'object', properties: {} }
  },
  {
    name: 'switch_tab',
    description: 'Switch to another browser tab. Can target a tab by its title/URL text (contains a substring), or by its index/position in the window. After switching, subsequent tools operate on that tab.',
    parameters: {
      type: 'object',
      properties: {
        match: { type: 'string', description: 'Substring to find in the tab title or URL, e.g. "github", "mail", "gmail.com"' },
        index: { type: 'number', description: '0-based position of the tab in the current window to activate' },
        last: { type: 'boolean', description: 'Set true to switch to the most recently active tab' }
      }
    }
  },
  {
    name: 'list_tabs',
    description: 'List all open tabs in the current window with their index, title, and URL. Use this to figure out which tab to switch to.',
    parameters: { type: 'object', properties: {} }
  },
  {
    name: 'save_page',
    description: 'Download a page by URL via fetch without opening a browser tab, and save its HTML locally in the extension. Works by fetching the raw HTML. Note: JS-rendered pages (SPA) will contain little content. maxBytes caps the stored size (default 4000000).',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Full URL of the page to download and save' },
        maxBytes: { type: 'number', description: 'Optional max HTML bytes to store (default 4000000)' }
      },
      required: ['url']
    }
  },
  {
    name: 'list_saved_pages',
    description: 'List pages previously saved locally with save_page. Returns id, url, title, date and size for each, so you can pick one to read.',
    parameters: { type: 'object', properties: {} }
  },
  {
    name: 'read_saved_page',
    description: 'Read the text content of a page previously saved locally with save_page (no network or tab needed). Identify the page by id (best), url, title substring, or index from list_saved_pages. Returns extracted plain text, truncated to max_length characters.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Saved page id returned by save_page or list_saved_pages' },
        url: { type: 'string', description: 'URL of the saved page (exact or substring match)' },
        title: { type: 'string', description: 'Substring of the saved page title' },
        index: { type: 'number', description: '0-based index in the saved pages list (newest first)' },
        max_length: { type: 'number', description: 'Maximum characters of text to return (default 8000)' }
      }
    }
  },
  {
    name: 'db_query',
    description: 'Run a read-only SQL query against the remote SQLite/libSQL database (sqld). Use SQLite syntax (SELECT/WITH/EXPLAIN/PRAGMA), not MySQL/PostgreSQL syntax such as SHOW TABLES or DESCRIBE. Returns columns and rows as JSON. Use db_list_tables and db_describe_table to inspect the schema first.',
    parameters: {
      type: 'object',
      properties: {
        sql: { type: 'string', description: 'Read-only SQL query, e.g. "SELECT id, name FROM users LIMIT 10"' },
        max_rows: { type: 'number', description: 'Maximum number of rows to return (defaults to the configured limit)' }
      },
      required: ['sql']
    }
  },
  {
    name: 'db_list_tables',
    description: 'List all tables and views in the remote database (sqld). Use this to discover the schema before querying.',
    parameters: { type: 'object', properties: {} }
  },
  {
    name: 'db_describe_table',
    description: 'Describe the columns of a table in the remote database (sqld): name, type, notnull, default value and primary key flag.',
    parameters: {
      type: 'object',
      properties: {
        table: { type: 'string', description: 'Table name, e.g. "users"' }
      },
      required: ['table']
    }
  }
];

// ---------------------------------------------------------------------------
// Tool executor -- sends tool calls to content script for execution
// ---------------------------------------------------------------------------
function executeTool(toolName, args, tabId) {
  return browser.tabs.sendMessage(tabId, {
    type: 'EXECUTE_TOOL',
    tool: toolName,
    args: args || {}
  }).then(function (response) {
    if (response && response.error) throw new Error(response.error);
    return response || { result: 'done' };
  });
}

// ---------------------------------------------------------------------------
// Tool definitions for the LLM (OpenAI function calling format)
// ---------------------------------------------------------------------------
function getToolDefinitions() {
  var allTools = BUILTIN_TOOLS.slice();

  // Add custom tools from storage
  return browser.storage.local.get('customTools').then(function (stored) {
    var custom = stored.customTools || [];
    for (var i = 0; i < custom.length; i++) {
      allTools.push(custom[i]);
    }
    return allTools;
  });
}

function getOpenAITools(tools) {
  return tools.map(function (t) {
    return {
      type: 'function',
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parameters
      }
    };
  });
}

function getToolByName(name, tools) {
  for (var i = 0; i < tools.length; i++) {
    if (tools[i].name === name) return tools[i];
  }
  return null;
}
