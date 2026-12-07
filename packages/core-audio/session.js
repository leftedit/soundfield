// Session bridge. An instrument page can run on its own, or inside the Session host (as an iframe),
// where it shares the host's audio engine, tempo/bar clock and key. Standalone, `session` is null
// and nothing changes. Plain ES module.

/** The host's session object when this page runs inside Session, else null. */
export const session = (() => {
  try { return window.parent !== window && window.parent.__session ? window.parent.__session : null; } catch { return null; }
})();

/** Which instrument this page is in the session ("drift", "pulse"…). */
export const appId = session ? (window.frameElement?.dataset.app || location.pathname) : null;

if (session) {
  document.documentElement.classList.add('in-session');
  // The host already started audio from a tap, so skip the intro and begin straight away
  // (after the page's own module has hooked up its Begin button).
  setTimeout(() => document.getElementById('begin')?.click(), 0);
}
