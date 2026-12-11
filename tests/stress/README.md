# Pen stress test

Simulates what the pen's camera sees while it moves along a highlighted line,
then checks how well `extension/src/stroke.js` joins and reads the pictures.

- `make_frames.py` cuts highlighted lines out of page images and turns each
  into a burst of small, overlapping, close-up pictures (20×10 mm view) at
  three levels. Easy: steady, light tilt. Medium: more tilt and keystone,
  drift, uneven light, the nib's shadow. Hard: all of that plus blur, motion
  blur, noise, strong JPEG and bigger steps between pictures. It writes
  `frames/manifest.json` with the true text of each stroke. The paths of the
  source pages at the top of the script need changing to your own.
- `run_stroke_test.js` loads the extension in Playwright's Chromium, feeds
  each burst to `readStroke`, and prints letter error rate (CER) and word
  accuracy per level. `node run_stroke_test.js [regex]` runs a subset.

Results for 0.8.0 (120 strokes): CER 0.5% easy, 1.3% medium, 6.9% hard,
2.9% overall (it was 32.5% for the first version).
