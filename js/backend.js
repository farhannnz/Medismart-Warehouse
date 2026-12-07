/* Chooses the backend before the app starts:
   - on the Medismart VPS (host ends with .sslip.io or is listed in MS_VPS_HOSTS below): own server (js/vps-firebase.js)
   - anywhere else (Vercel, localhost): Firebase, exactly as before.
   Force one for testing: add ?backend=vps or ?backend=firebase once (it is remembered in this browser). */
(function () {
  var SEG = (location.pathname.split('/')[1] || '').match(/^(shop|warehouse)$/) ? '_' + RegExp.$1 : '';
  var VPS_HOSTS = [/\.sslip\.io$/i];                 /* add your own domain here later, e.g. /(^|\.)mydomain\.com$/i */
  var q = (location.search.match(/[?&]backend=(vps|firebase)/) || [])[1], mode = null;
  try { if (q) localStorage.setItem('ms_backend' + SEG, q); mode = localStorage.getItem('ms_backend' + SEG); } catch (e) { }
  var vps = mode ? mode === 'vps' : VPS_HOSTS.some(function (r) { return r.test(location.hostname); });
  if (vps) document.write('<script src="js/vps-firebase.js?v=2"><\/script>');
  else ['app', 'auth', 'firestore'].forEach(function (n) { document.write('<script src="https://www.gstatic.com/firebasejs/10.14.1/firebase-' + n + '-compat.js"><\/script>'); });
})();
