'use strict';
// Turns mpv's "track-list" into the choices shown in the Audio and Subtitles menus.
((root, factory) => {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.WatchPartyTracks = factory();
})(this, () => {
  // "eng" / "fre" / "ja" -> "English" / "French" / "Japanese"; unknown codes are shown as they are.
  function language(code) {
    if (!code || code === 'und') return '';
    try {
      const name = new Intl.DisplayNames(['en'], { type: 'language' }).of(Intl.getCanonicalLocales(code)[0]);
      return name || code;
    } catch {
      return code;
    }
  }

  function label(t, n) {
    const parts = [language(t.lang), typeof t.title === 'string' ? t.title.slice(0, 60) : ''].filter(Boolean);
    if (!parts.length) parts.push(`Track ${n}`);
    if (t.type === 'audio' && t['demux-channel-count'] > 2) parts.push(`${t['demux-channel-count']} channels`);
    if (t.forced) parts.push('forced');
    return parts.join(' · ');
  }

  // type: 'audio' or 'sub'
  function options(list, type) {
    if (!Array.isArray(list)) return [];
    return list
      .filter((t) => t && t.type === type && Number.isInteger(t.id))
      .map((t, i) => ({ id: t.id, label: label(t, i + 1), selected: !!t.selected }));
  }

  return { options, language };
});
