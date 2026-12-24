/* 潮汐 × 湖心垂钓 —— 隐藏开发者命令窗口
 * 非公开入口：连续点击标题 / Logo 7 次，或按 Ctrl+Shift+Alt+D。
 * 窗口里的命令由各游戏通过 window.THTH_DEV_GAME 提供。
 */
(function () {
  'use strict';

  var CONFIG = window.THTH_DEV_CONFIG || window.THTH_AUTH_CONFIG || {};
  var GAME = CONFIG.game === 'fishing' ? 'fishing' : 'tide';
  var TITLE = GAME === 'fishing' ? 'LAKE://DEV' : 'TIDE://DEV';
  var TAP_TARGET_COUNT = 7;
  var TAP_WINDOW_MS = 2600;
  var ui = null;
  var history = [];
  var historyIndex = 0;
  var tap = { start: 0, count: 0 };

  function getHook() {
    return window.THTH_DEV_GAME || null;
  }
  function gameReady() {
    var hook = getHook();
    if (!hook) return false;
    try {
      if (typeof hook.ready === 'function' && !hook.ready()) return false;
      if (typeof hook.canOpen === 'function' && !hook.canOpen()) return false;
    } catch (e) {
      return false;
    }
    return true;
  }
  function isEditable(target) {
    if (!target) return false;
    var tag = String(target.tagName || '').toUpperCase();
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable === true;
  }
  function addLine(text, tone) {
    if (!ui || !ui.output) return;
    var line = document.createElement('div');
    line.className = 'thth-dev-line' + (tone ? ' is-' + tone : '');
    line.textContent = text === undefined || text === null ? '' : String(text);
    ui.output.appendChild(line);
    ui.output.scrollTop = ui.output.scrollHeight;
  }
  function clearOutput() {
    if (ui && ui.output) ui.output.textContent = '';
  }
  function printHelp() {
    addLine('── 系统 ──', 'dim');
    addLine('  help / ?          查看命令');
    addLine('  clear / cls       清屏');
    addLine('  exit / close      关闭窗口');
    addLine('  Ctrl+Shift+Alt+D  开关命令窗口');
    var hook = getHook();
    if (!hook || typeof hook.help !== 'function') return;
    var list = [];
    try { list = hook.help() || []; } catch (e) { list = []; }
    if (!list.length) return;
    addLine('', 'dim');
    addLine('── ' + GAME.toUpperCase() + ' ──', 'dim');
    for (var i = 0; i < list.length; i++) {
      var item = list[i];
      var cmd = Array.isArray(item) ? item[0] : item;
      var desc = Array.isArray(item) ? item[1] : '';
      addLine('  ' + String(cmd || '') + (desc ? '  ' + desc : ''));
    }
  }
  function makeApi() {
    return {
      print: function (text, tone) { addLine(text, tone); },
      ok: function (text) { addLine('✓ ' + text, 'ok'); },
      err: function (text) { addLine('✗ ' + text, 'err'); },
      info: function (text) { addLine('· ' + text, 'info'); },
      dim: function (text) { addLine(text, 'dim'); },
      clear: clearOutput,
      close: closeConsole
    };
  }
  function execute(raw) {
    var line = String(raw === undefined || raw === null ? '' : raw).trim();
    if (!line) return;
    addLine('› ' + line, 'echo');
    if (history[history.length - 1] !== line) {
      history.push(line);
      if (history.length > 100) history.shift();
    }
    historyIndex = history.length;
    var pieces = line.split(/\s+/);
    var first = (pieces[0] || '').toLowerCase();
    if (first === 'help' || first === '?') {
      printHelp();
      return;
    }
    if (first === 'clear' || first === 'cls') {
      clearOutput();
      return;
    }
    if (first === 'exit' || first === 'close' || first === 'quit') {
      closeConsole();
      return;
    }
    var hook = getHook();
    if (!hook || typeof hook.exec !== 'function') {
      addLine('当前游戏还没有接入命令窗口。', 'err');
      return;
    }
    try {
      if (typeof hook.ready === 'function' && !hook.ready()) {
        addLine('游戏还在初始化，请稍后再试。', 'err');
        return;
      }
      var result = hook.exec(line, makeApi());
      if (typeof result === 'string') addLine(result);
      else if (Array.isArray(result)) {
        for (var i = 0; i < result.length; i++) addLine(result[i]);
      }
    } catch (e) {
      addLine('命令执行出错：' + (e && e.message ? e.message : e), 'err');
    }
  }
  function ensureUI() {
    if (ui) return;
    var body = document.body;
    if (!body) return;
    var wrap = document.createElement('div');
    wrap.className = 'thth-dev-overlay thth-dev-' + GAME;
    wrap.id = 'ththDevConsole';
    wrap.hidden = true;
    wrap.innerHTML =
      '<section class="thth-dev-window" role="dialog" aria-modal="true" aria-label="开发者命令窗口">' +
        '<header class="thth-dev-head">' +
          '<span class="thth-dev-lights" aria-hidden="true"><i></i><i></i><i></i></span>' +
          '<span class="thth-dev-title" id="ththDevTitle"></span>' +
          '<button class="thth-dev-close" type="button" aria-label="关闭命令窗口">×</button>' +
        '</header>' +
        '<div class="thth-dev-output" id="ththDevOutput" role="log" aria-live="polite"></div>' +
        '<form class="thth-dev-form" id="ththDevForm" autocomplete="off">' +
          '<span class="thth-dev-prompt" aria-hidden="true">›</span>' +
          '<input class="thth-dev-input" id="ththDevInput" type="text" maxlength="200" spellcheck="false" autocomplete="off" autocapitalize="off" autocorrect="off" aria-label="开发者命令输入" placeholder="输入命令，help 查看列表">' +
          '<button class="thth-dev-run" type="submit">运行</button>' +
        '</form>' +
      '</section>';
    body.appendChild(wrap);

    ui = {
      overlay: wrap,
      title: wrap.querySelector('#ththDevTitle'),
      output: wrap.querySelector('#ththDevOutput'),
      form: wrap.querySelector('#ththDevForm'),
      input: wrap.querySelector('#ththDevInput'),
      close: wrap.querySelector('.thth-dev-close')
    };
    if (ui.title) ui.title.textContent = TITLE;

    if (ui.form) ui.form.addEventListener('submit', function (e) {
      e.preventDefault();
      var value = ui.input ? ui.input.value : '';
      if (ui.input) ui.input.value = '';
      execute(value);
      if (ui.input) ui.input.focus();
    });
    if (ui.close) ui.close.addEventListener('click', closeConsole);
    wrap.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
    wrap.addEventListener('mousedown', function (e) { e.stopPropagation(); });
    wrap.addEventListener('click', function (e) {
      e.stopPropagation();
      if (e.target === wrap) closeConsole();
    });
    wrap.addEventListener('keydown', function (e) {
      e.stopPropagation();
      if (e.key === 'Escape') {
        e.preventDefault();
        closeConsole();
      }
    });
    wrap.addEventListener('keyup', function (e) { e.stopPropagation(); });
    if (ui.input) {
      ui.input.addEventListener('keydown', function (e) {
        if (e.key === 'ArrowUp') {
          if (!history.length) return;
          e.preventDefault();
          if (historyIndex > 0) historyIndex -= 1;
          ui.input.value = history[historyIndex] || '';
          setTimeout(function () {
            try { ui.input.setSelectionRange(ui.input.value.length, ui.input.value.length); } catch (err) {}
          }, 0);
        } else if (e.key === 'ArrowDown') {
          if (!history.length) return;
          e.preventDefault();
          if (historyIndex < history.length - 1) historyIndex += 1;
          else historyIndex = history.length;
          ui.input.value = historyIndex < history.length ? (history[historyIndex] || '') : '';
        }
      });
    }
  }
  function openConsole() {
    ensureUI();
    if (!ui) return;
    var hook = getHook();
    if (hook && hook.title && ui.title) ui.title.textContent = hook.title;
    if (ui.overlay.hidden && !ui.output.children.length) {
      addLine(TITLE + ' — connected', 'ok');
      addLine('输入 help 查看命令；exit 关闭。', 'dim');
      addLine('', 'dim');
    }
    ui.overlay.hidden = false;
    document.documentElement.classList.add('thth-dev-lock');
    tap.start = 0;
    tap.count = 0;
    setTimeout(function () {
      if (ui && ui.input) {
        try { ui.input.focus(); } catch (e) {}
      }
    }, 30);
    if (ui.output) ui.output.scrollTop = ui.output.scrollHeight;
  }
  function closeConsole() {
    if (!ui) return;
    ui.overlay.hidden = true;
    document.documentElement.classList.remove('thth-dev-lock');
    if (ui.input) {
      try { ui.input.blur(); } catch (e) {}
    }
  }
  function requestOpen() {
    ensureUI();
    if (!ui) return;
    var started = Date.now();
    (function attempt() {
      var hook = getHook();
      if (hook) {
        var ready = true;
        try {
          if (typeof hook.ready === 'function' && !hook.ready()) ready = false;
        } catch (e) {
          ready = false;
        }
        if (ready) {
          if (gameReady() && ui.overlay.hidden) openConsole();
          return;
        }
      }
      if (Date.now() - started < 15000) setTimeout(attempt, 80);
    })();
  }
  function isTapTarget(target) {
    if (!target || typeof target.closest !== 'function') return false;
    if (GAME === 'fishing') return !!target.closest('.brand');
    return !!target.closest('#menu h1');
  }
  function bindTriggers() {
    if (!document || !document.addEventListener) return;
    document.addEventListener('click', function (e) {
      if (!isTapTarget(e.target)) return;
      if (ui && !ui.overlay.hidden) return;
      var now = Date.now();
      if (!tap.start || now - tap.start > TAP_WINDOW_MS || tap.count >= TAP_TARGET_COUNT) {
        tap.start = now;
        tap.count = 0;
      }
      tap.count += 1;
      if (tap.count >= TAP_TARGET_COUNT) {
        tap.start = 0;
        tap.count = 0;
        requestOpen();
      }
    }, true);

    document.addEventListener('keydown', function (e) {
      if (!e.ctrlKey || !e.shiftKey || !e.altKey || e.metaKey) return;
      if (!(e.key === 'D' || e.key === 'd' || e.code === 'KeyD')) return;
      if (e.repeat) return;
      if (isEditable(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
      if (ui && !ui.overlay.hidden) {
        closeConsole();
      } else {
        requestOpen();
      }
    }, true);
  }
  function init() {
    ensureUI();
    bindTriggers();
  }
  if (document.body) init();
  else document.addEventListener('DOMContentLoaded', init);
})();
