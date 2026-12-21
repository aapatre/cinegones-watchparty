'use strict';
// Wire format for streaming a file from the host to a guest over a WebRTC data channel.
//   guest -> host (text, JSON):  { t:'get', id, start, end }  (inclusive byte range)   |  { t:'cancel', id }
//   host -> guest (binary frame): [u32 request id][u8 type][payload]   type: DATA, END or ERROR
// The channel is ordered and reliable, and the host answers requests one after the other, so
// the frames of one request always arrive in order and in the order the requests were made.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.WatchPartyStreamProto = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const HEADER = 5;
  const DATA = 0;
  const END = 1;
  const ERROR = 2;
  const CHUNK = 64 * 1024; // size of one data-channel message (safe for every browser)
  const MAX_REQUEST = 8 * 1024 * 1024; // the most bytes one request may ask for

  function encodeFrame(id, type, payload) {
    const len = payload ? payload.byteLength : 0;
    const out = new Uint8Array(HEADER + len);
    new DataView(out.buffer).setUint32(0, id >>> 0);
    out[4] = type;
    if (len) out.set(payload instanceof Uint8Array ? payload : new Uint8Array(payload), HEADER);
    return out;
  }

  // buf: ArrayBuffer or Uint8Array. Returns null for anything too short to be a frame.
  function decodeFrame(buf) {
    const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    if (u8.byteLength < HEADER) return null;
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    return { id: dv.getUint32(0), type: u8[4], payload: u8.subarray(HEADER) };
  }

  const isId = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff;

  // Is this a request the host should answer for a file of `size` bytes?
  function validGet(msg, size) {
    return !!msg && msg.t === 'get' && isId(msg.id) && Number.isSafeInteger(msg.start) && Number.isSafeInteger(msg.end) &&
      msg.start >= 0 && msg.end >= msg.start && msg.end < size && msg.end - msg.start + 1 <= MAX_REQUEST;
  }

  return { HEADER, DATA, END, ERROR, CHUNK, MAX_REQUEST, encodeFrame, decodeFrame, validGet, isId };
});
