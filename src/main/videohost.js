'use strict';
// Glues mpv's own window onto the video area of the app window (Windows only).
//
// Why not embed with mpv --wid: on Windows mpv makes an embedded window input-transparent, so
// its on-screen controls, mouse and keyboard shortcuts never work (tested: Windows hit-tests the
// host window, mpv reports mouse-pos 0,0). Electron/Chromium windows also can't host another
// process's child window at all. So mpv keeps its normal top-level window and we:
//   - make it *owned* by the Electron window (stays above it, minimizes with it), and
//   - move/resize it with SetWindowPos to sit exactly over the video area.
// koffi gives us user32.dll without a native compile step.

const GWL_EXSTYLE = -20;
const GWLP_HWNDPARENT = -8; // sets the *owner* of a top-level window
const WS_EX_TOOLWINDOW = 0x00000080; // no taskbar button
const WS_EX_APPWINDOW = 0x00040000;
const SW_HIDE = 0;
const SW_SHOWNOACTIVATE = 4;
const SWP_NOACTIVATE = 0x0010;
const SWP_NOZORDER = 0x0004;

let win32 = null; // null = not tried yet, false = unavailable
let loadError = null;

function loadWin32() {
  if (win32 !== null) return win32;
  if (process.platform !== 'win32') return (win32 = false);
  try {
    const koffi = require('koffi');
    const user32 = koffi.load('user32.dll');
    win32 = {
      SetWindowPos: user32.func('int __stdcall SetWindowPos(intptr_t hwnd, intptr_t after, int x, int y, int cx, int cy, uint32_t flags)'),
      ShowWindow: user32.func('int __stdcall ShowWindow(intptr_t hwnd, int cmd)'),
      IsWindow: user32.func('int __stdcall IsWindow(intptr_t hwnd)'),
      GetWindowLongPtrW: user32.func('intptr_t __stdcall GetWindowLongPtrW(intptr_t hwnd, int idx)'),
      SetWindowLongPtrW: user32.func('intptr_t __stdcall SetWindowLongPtrW(intptr_t hwnd, int idx, intptr_t value)'),
    };
  } catch (err) {
    loadError = err;
    win32 = false;
  }
  return win32;
}

function isSupported() {
  return !!loadWin32();
}

// hwnd: mpv's window (from its `window-id` property). ownerHwnd: the Electron window.
// Returns a handle, or null if unavailable.
function attachWindow(hwnd, ownerHwnd) {
  const api = loadWin32();
  hwnd = Number(hwnd);
  if (!api || !hwnd || !api.IsWindow(hwnd)) return null;

  // Hide while changing styles so the taskbar button disappears cleanly, then show again.
  api.ShowWindow(hwnd, SW_HIDE);
  api.SetWindowLongPtrW(hwnd, GWLP_HWNDPARENT, ownerHwnd);
  const ex = api.GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
  api.SetWindowLongPtrW(hwnd, GWL_EXSTYLE, (ex | WS_EX_TOOLWINDOW) & ~WS_EX_APPWINDOW);

  return {
    hwnd,
    alive: () => !!api.IsWindow(hwnd),
    // rect in physical screen pixels
    setBounds({ x, y, width, height }) {
      if (api.IsWindow(hwnd)) api.SetWindowPos(hwnd, 0, x, y, width, height, SWP_NOACTIVATE | SWP_NOZORDER);
    },
    show() {
      if (api.IsWindow(hwnd)) api.ShowWindow(hwnd, SW_SHOWNOACTIVATE);
    },
    hide() {
      if (api.IsWindow(hwnd)) api.ShowWindow(hwnd, SW_HIDE);
    },
  };
}

module.exports = { attachWindow, isSupported, loadError: () => loadError };
