/* Listening In: reads a Morse beacon off the page's main thread (2026-12-25), so the hall keeps moving while it works.
   The page sends { id, x: Float32Array, sr }; this answers { id, r } with sat-decode.js's result. */
importScripts('handheld-tuner.js', 'sat-decode.js');
onmessage = e => {
  const { id, x, sr } = e.data;
  let r; try { r = SatDecode.decodeCW(x, sr, { tuner: HandheldTuner }); } catch (err) { r = { ok: false, reason: 'error' }; }
  postMessage({ id, r });
};
