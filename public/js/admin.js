(function () {
  'use strict';
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var csrf = document.body.getAttribute('data-csrf');

  // mobile sidebar
  var sb = $('[data-asb]'); if (sb) sb.addEventListener('click', function () { $('#asb').classList.toggle('open'); });

  // confirm dialogs on forms / buttons
  document.addEventListener('submit', function (e) {
    var m = e.target.getAttribute && e.target.getAttribute('data-confirm');
    if (m && !window.confirm(m)) e.preventDefault();
  });

  // tabs
  $$('[data-tabs]').forEach(function (wrap) {
    var btns = $$('.tabs button', wrap), panes = $$('.pane', wrap);
    btns.forEach(function (b, i) { b.addEventListener('click', function () { btns.forEach(function (x) { x.classList.remove('on'); }); panes.forEach(function (p) { p.classList.remove('on'); }); b.classList.add('on'); panes[i].classList.add('on'); }); });
  });

  // ---------- rich text editor ----------
  function exec(cmd, val) { document.execCommand(cmd, false, val || null); }
  function embedUrl(u) {
    try {
      var x = new URL(u), h = x.hostname.replace(/^www\./, '');
      if (h === 'youtu.be') return 'https://www.youtube.com/embed/' + x.pathname.slice(1).split('/')[0];
      if ((h === 'youtube.com' || h === 'm.youtube.com') && x.pathname === '/watch' && x.searchParams.get('v')) return 'https://www.youtube.com/embed/' + x.searchParams.get('v');
      if (h === 'vimeo.com') { var m = x.pathname.match(/^\/(\d+)/); if (m) return 'https://player.vimeo.com/video/' + m[1]; }
    } catch (e) { /* invalid */ }
    return null;
  }
  var activeEd = null;
  $$('.ed[data-for]').forEach(function (ed) { // read-only articles render a plain .ed without data-for
    var ta = document.getElementById(ed.getAttribute('data-for'));
    ed.innerHTML = ta.value;
    ed.addEventListener('focus', function () { activeEd = ed; });
    ed.addEventListener('input', function () { ta.value = ed.innerHTML; });
    var tb = ed.previousElementSibling;
    tb.addEventListener('mousedown', function (e) { if (e.target.tagName === 'BUTTON') e.preventDefault(); });
    tb.addEventListener('click', function (e) {
      var b = e.target.closest('button'); if (!b) return;
      ed.focus(); activeEd = ed;
      var c = b.getAttribute('data-c');
      if (c === 'h2' || c === 'h3') exec('formatBlock', c);
      else if (c === 'p') exec('formatBlock', 'p');
      else if (c === 'quote') exec('formatBlock', 'blockquote');
      else if (c === 'link') { var u = window.prompt('URL (https://…)'); if (u && /^(https?:\/\/|mailto:)/i.test(u)) exec('createLink', u); }
      else if (c === 'unlink') exec('unlink');
      else if (c === 'img') pickAndUpload('image/*', function (m) { exec('insertHTML', '<figure><img src="/uploads/' + (m.medium || m.file) + '" alt=""><figcaption></figcaption></figure><p><br></p>'); ta.value = ed.innerHTML; });
      else if (c === 'video') { var v = window.prompt('YouTube / Vimeo URL'); var em = v && embedUrl(v); if (em) exec('insertHTML', '<div class="video"><iframe src="' + em + '" allowfullscreen></iframe></div><p><br></p>'); else if (v) window.alert('Unsupported video URL'); }
      else if (c) exec(c);
      ta.value = ed.innerHTML;
    });
  });
  // plain-text paste
  document.addEventListener('paste', function (e) {
    var t = e.target.closest && e.target.closest('.ed'); if (!t) return;
    e.preventDefault();
    var txt = (e.clipboardData || window.clipboardData).getData('text/plain');
    document.execCommand('insertText', false, txt);
  });
  // sync before submit
  $$('form[data-editor]').forEach(function (f) { f.addEventListener('submit', function () { $$('.ed[data-for]', f).forEach(function (ed) { document.getElementById(ed.getAttribute('data-for')).value = ed.innerHTML; }); }); });

  // ---------- uploading from the article form ----------
  var AR = document.body.getAttribute('data-lang') !== 'fr';
  function T(ar, fr) { return AR ? ar : fr; }
  // thumbnail of a video, drawn in the browser (the server has no video tools)
  function makePoster(file) {
    return new Promise(function (resolve) {
      var v = document.createElement('video'), url = URL.createObjectURL(file), done = false;
      function finish(b) { if (done) return; done = true; try { URL.revokeObjectURL(url); } catch (e) { /* ignore */ } resolve(b); }
      v.muted = true; v.playsInline = true; v.preload = 'metadata';
      v.addEventListener('loadedmetadata', function () { try { v.currentTime = Math.min(1, (v.duration || 2) / 2); } catch (e) { finish(null); } });
      v.addEventListener('seeked', function () {
        try {
          var w = Math.min(960, v.videoWidth || 960), h = Math.round((v.videoHeight || 540) * w / (v.videoWidth || 960));
          var c = document.createElement('canvas'); c.width = w; c.height = h; c.getContext('2d').drawImage(v, 0, 0, w, h);
          c.toBlob(function (b) { finish(b); }, 'image/jpeg', 0.8);
        } catch (e) { finish(null); }
      });
      v.addEventListener('error', function () { finish(null); });
      setTimeout(function () { finish(null); }, 10000);
      v.src = url;
    });
  }
  // uploads one file (a video travels with its thumbnail); resolves to {item} or {error}
  function uploadMedia(file) {
    var isVideo = (file.type || '').indexOf('video/') === 0;
    return (isVideo ? makePoster(file) : Promise.resolve(null)).then(function (poster) {
      var fd = new FormData(); fd.append('files', file);
      if (poster) fd.append('poster', poster, 'thumb.jpg');
      return fetch('/admin/media/upload?json=1', { method: 'POST', body: fd, credentials: 'same-origin', headers: { 'x-csrf-token': csrf } })
        .then(function (r) { return r.json().catch(function () { return { error: r.status === 413 ? 'too_large' : 'failed' }; }); })
        .then(function (j) { return j.items && j.items[0] ? { item: j.items[0], isVideo: isVideo } : { error: j.error || 'unsupported' }; });
    }).catch(function () { return { error: 'failed' }; });
  }
  function errText(code) {
    return code === 'too_large' ? T('الملف كبير جدًا', 'Fichier trop volumineux') : code === 'unsupported' ? T('نوع الملف غير مدعوم', 'Type de fichier non pris en charge') : T('تعذّر الرفع، أعد المحاولة', 'Échec de l’envoi, réessayez');
  }
  function pickAndUpload(accept, done) {
    var i = document.createElement('input'); i.type = 'file'; i.accept = accept;
    i.addEventListener('change', function () { if (!i.files[0]) return; uploadMedia(i.files[0]).then(function (r) { if (r.item) done(r.item); else window.alert(errText(r.error)); }); });
    i.click();
  }

  // The article media box: the editor only uploads. The server decides the cover (image > video thumbnail > site default).
  $$('[data-media-area]').forEach(function (box) {
    var imgIn = $('input[name=attach_image_id]', box), vidIn = $('input[name=video_id]', box), status = $('[data-media-status]', box), pick = $('[data-media-file]', box);
    var maxImg = parseFloat(box.getAttribute('data-max-image')) || 8, maxVid = parseFloat(box.getAttribute('data-max-video')) || 60;
    function slot(name) { return $('[data-slot=' + name + ']', box); }
    function show(name, item) {
      var s = slot(name), im = $('img', s);
      if (item) {
        var src = item.thumb || (name === 'image' ? item.file : '');
        if (src) { im.src = '/media-files/' + src; im.hidden = false; } else im.hidden = true;
        if (name === 'video') $('.mname', s).textContent = item.name || T('فيديو', 'Vidéo');
        s.hidden = false;
      } else s.hidden = true;
    }
    $$('[data-remove]', box).forEach(function (b) {
      b.addEventListener('click', function () { var n = b.getAttribute('data-remove'); (n === 'image' ? imgIn : vidIn).value = ''; show(n, null); });
    });
    if (!pick) return;
    pick.addEventListener('change', function () {
      var files = Array.prototype.slice.call(pick.files); pick.value = '';
      (function next() {
        var f = files.shift(); if (!f) { if (status.textContent === '✔') status.textContent = '✔ ' + T('تم الرفع', 'Envoyé'); return; }
        var isVideo = (f.type || '').indexOf('video/') === 0, isImage = (f.type || '').indexOf('image/') === 0;
        if (!isVideo && !isImage) { status.textContent = errText('unsupported'); return next(); }
        if (f.size > (isVideo ? maxVid : maxImg) * 1048576) { status.textContent = errText('too_large') + ' (' + (isVideo ? maxVid : maxImg) + ' MB)'; return next(); }
        status.textContent = T('جارٍ الرفع…', 'Envoi en cours…');
        uploadMedia(f).then(function (r) {
          if (!r.item) { status.textContent = errText(r.error); return next(); }
          if (r.isVideo) { vidIn.value = r.item.id; show('video', r.item); } else { imgIn.value = r.item.id; show('image', r.item); }
          status.textContent = '✔';
          next();
        });
      })();
    });
  });

  // ---------- media picker ----------
  var modal = $('#mediaModal'), cb = null, only = 'image';
  function openMedia(fn, kind) {
    if (!modal) return; cb = fn; only = kind || 'image'; modal.classList.add('on'); load('');
  }
  function load(q) {
    var grid = $('#mediaGrid'); grid.textContent = '…';
    fetch('/admin/media/list.json?kind=' + only + '&q=' + encodeURIComponent(q), { credentials: 'same-origin' }).then(function (r) { return r.json(); }).then(function (items) {
      grid.textContent = '';
      items.forEach(function (m) {
        var b = document.createElement('button'); b.type = 'button'; b.className = 'mi';
        var img = document.createElement('img'); img.src = '/media-files/' + (m.thumb || m.file); img.alt = ''; img.loading = 'lazy';
        var d = document.createElement('div'); d.textContent = m.original_name || m.file;
        b.appendChild(img); b.appendChild(d);
        b.addEventListener('click', function () { modal.classList.remove('on'); if (cb) cb(m); });
        grid.appendChild(b);
      });
      if (!items.length) grid.textContent = '—';
    });
  }
  if (modal) {
    $('[data-mclose]', modal).addEventListener('click', function () { modal.classList.remove('on'); });
    var ms = $('#mediaSearch'); if (ms) ms.addEventListener('input', function () { load(ms.value); });
    var up = $('#mediaUpload');
    if (up) up.addEventListener('change', function () {
      var fd = new FormData(); fd.append('_csrf', csrf); Array.prototype.forEach.call(up.files, function (f) { fd.append('files', f); });
      fetch('/admin/media/upload?json=1', { method: 'POST', body: fd, credentials: 'same-origin', headers: { 'x-csrf-token': csrf } }).then(function () { load(''); up.value = ''; });
    });
  }
  // featured image / generic pickers
  $$('[data-pick]').forEach(function (box) {
    var input = $('input[type=hidden]', box), prev = $('img', box), clear = $('[data-clear]', box);
    $('[data-open]', box).addEventListener('click', function () {
      openMedia(function (m) { input.value = m.id; prev.src = '/media-files/' + (m.thumb || m.file); prev.style.display = ''; }, box.getAttribute('data-pick'));
    });
    if (clear) clear.addEventListener('click', function () { input.value = ''; prev.style.display = 'none'; });
  });

  // ---------- settings: color preview / misc ----------
  $$('[data-slugify]').forEach(function () {});
})();
