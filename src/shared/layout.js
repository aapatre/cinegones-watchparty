'use strict';
// Sidebar sizing rules, shared by the main process (which places mpv's window) and the page
// (which draws the sidebar), so the two can never disagree about where the video area ends.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.WatchPartyLayout = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const DEFAULT_SIDE = 340; // sidebar width in CSS pixels
  const MIN_SIDE = 280;
  const MAX_SIDE = 640;
  const MIN_VIDEO = 400; // the movie never gets narrower than this
  const HANDLE_W = 6; // draggable strip between the video and the sidebar
  const RAIL_W = 40; // what is left of the sidebar when it is collapsed

  // The width actually used: within the limits, and always leaving room for the video.
  function clampSidebar(width, windowWidth) {
    const room = Number.isFinite(windowWidth) ? windowWidth - MIN_VIDEO - HANDLE_W : MAX_SIDE;
    const max = Math.max(MIN_SIDE, Math.min(MAX_SIDE, room));
    const w = Number.isFinite(width) ? Math.round(width) : DEFAULT_SIDE;
    return Math.min(max, Math.max(MIN_SIDE, w));
  }

  // Everything to the right of the video area: sidebar (or rail) plus the drag handle.
  function sideTotal(width, collapsed, windowWidth) {
    return collapsed ? RAIL_W : clampSidebar(width, windowWidth) + HANDLE_W;
  }

  return { DEFAULT_SIDE, MIN_SIDE, MAX_SIDE, MIN_VIDEO, HANDLE_W, RAIL_W, clampSidebar, sideTotal };
});
