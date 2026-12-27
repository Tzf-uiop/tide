(function () {
  'use strict';

  var COOKIE_TIDE_STARS = 'thx_tide_stars';
  var COOKIE_FISH_CAUGHT = 'thx_fish_caught';
  var MAX_AGE = 60 * 60 * 24 * 365;
  var host = String(window.location.hostname || '').toLowerCase();
  var isLocal = host === '' || host === '127.0.0.1' || host === 'localhost' || host === '::1';
  var sharedDomain = (!isLocal && /(^|\.)thtide\.dpdns\.org$/.test(host)) ? '; Domain=.thtide.dpdns.org' : '';

  function readCookie(name) {
    var raw = '; ' + document.cookie;
    var key = '; ' + name + '=';
    var start = raw.indexOf(key);
    if (start < 0) return '';
    start += key.length;
    var end = raw.indexOf(';', start);
    if (end < 0) end = raw.length;
    try { return decodeURIComponent(raw.slice(start, end)); } catch (e) { return raw.slice(start, end); }
  }

  function readNumber(name) {
    var value = Number(readCookie(name));
    return Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
  }

  function writeCookie(name, value) {
    var secure = window.location.protocol === 'https:' ? '; Secure' : '';
    document.cookie = name + '=' + encodeURIComponent(String(value)) +
      '; Path=/; Max-Age=' + MAX_AGE + '; SameSite=Lax' + sharedDomain + secure;
  }

  function writeMax(name, value) {
    var next = Math.max(0, Math.floor(Number(value) || 0));
    if (next > readNumber(name)) writeCookie(name, next);
  }

  window.THTH_HACK_BRIDGE = {
    read: function () {
      return {
        tideStars: readNumber(COOKIE_TIDE_STARS),
        fishCaught: readNumber(COOKIE_FISH_CAUGHT)
      };
    },
    readTideStars: function () { return readNumber(COOKIE_TIDE_STARS); },
    readFishCaught: function () { return readNumber(COOKIE_FISH_CAUGHT); },
    writeTideStars: function (total) { writeMax(COOKIE_TIDE_STARS, total); },
    writeFishCaught: function (total) { writeMax(COOKIE_FISH_CAUGHT, total); }
  };
})();
