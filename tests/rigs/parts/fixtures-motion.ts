import { write } from './io.js';
import { ellipse, look, paint, roundedRect, type RGB } from './paint.js';

// --- draw: exact opaque interiors for blend, skin and draw-order contracts ------
export function paintDrawParts(): void {
  console.log('draw:');
  for (const [file, rgb] of [
    ['base.png', [128, 64, 192]],
    ['ink.png', [255, 0, 255]],
    ['alt.png', [0, 255, 0]],
  ] as Array<[string, RGB]>) {
    const page = new Uint8Array(64 * 64 * 4);
    for (let i = 0; i < page.length; i += 4) page.set([...rgb, 255], i);
    write('draw', file, 64, 64, page);
  }
}

// --- topology: one flat 32×32 square per attachment, so each mesh draws its own colour (#198) ---
export function paintTopologyParts(): void {
  console.log('topology:');
  for (const [file, rgb] of [
    ['base.png', [200, 60, 60]],
    ['quad.png', [60, 160, 90]],
    ['linked.png', [70, 110, 210]],
    ['linked_tri.png', [220, 180, 50]],
    ['twin.png', [160, 80, 200]],
  ] as Array<[string, RGB]>) {
    const page = new Uint8Array(32 * 32 * 4);
    for (let i = 0; i < page.length; i += 4) page.set([...rgb, 255], i);
    write('topology', file, 32, 32, page);
  }
}

export function paintMotionFixtures(): void {
  // --- cloth: a three-link physics chain hanging from an anchor (#121) ------------
  console.log('cloth:');
  write('cloth', 'link.png', 61, 169, paint(61, 169, roundedRect(61, 169, 6, 22), look([90, 160, 210], { period: 14 })));
  write('cloth', 'banner.png', 321, 81, paint(321, 81, roundedRect(321, 81, 6, 18), look([210, 120, 80], { period: 16 })));

  // --- held: the cloth chain under a turned anchor, beside every other timeline kind (#248) ---
  console.log('held:');
  write('held', 'link.png', 61, 169, paint(61, 169, roundedRect(61, 169, 6, 22), look([90, 160, 210], { period: 14 })));
  write('held', 'banner.png', 321, 81, paint(321, 81, roundedRect(321, 81, 6, 18), look([210, 120, 80], { period: 16 })));
  write('held', 'card_a.png', 91, 61, paint(91, 61, roundedRect(91, 61, 5, 14), look([70, 185, 95], { period: 10 })));
  write('held', 'card_b.png', 61, 91, paint(61, 91, roundedRect(61, 91, 5, 14), look([190, 80, 170], { period: 12 })));

  paintDrawParts();
  paintTopologyParts();

  // --- sets: two attachment sets (smile, wink), a companion _still slot and a hidden prop (#134) ---
  console.log('sets:');
  write('sets', 'body_base.png', 161, 209, paint(161, 209, roundedRect(161, 209, 6, 28), look([70, 110, 190], { period: 14 })));
  write('sets', 'body_track.png', 161, 209, paint(161, 209, roundedRect(161, 209, 6, 28), look([40, 165, 150], { period: 12 })));
  write('sets', 'face_neutral.png', 141, 141, paint(141, 141, ellipse(141, 141, 6), look([235, 195, 155], { stripe: 14, period: 12 })));
  write('sets', 'face_track.png', 141, 141, paint(141, 141, ellipse(141, 141, 6), look([225, 95, 95], { stripe: 18, period: 10 })));
  write('sets', 'face_smile.png', 141, 141, paint(141, 141, ellipse(141, 141, 6), look([245, 210, 65], { stripe: 22, period: 10 })));
  write('sets', 'face_wink.png', 141, 141, paint(141, 141, ellipse(141, 141, 6), look([155, 95, 220], { stripe: 20, period: 10 })));
  write('sets', 'face_still.png', 57, 57, paint(57, 57, ellipse(57, 57, 4), look([210, 50, 70], { stripe: 16, period: 8 })));
  write('sets', 'prop_wand.png', 65, 145, paint(65, 145, roundedRect(65, 145, 5, 16), look([70, 185, 95], { period: 10 })));
  write('sets', 'prop_star.png', 97, 97, paint(97, 97, ellipse(97, 97, 5), look([250, 150, 45], { stripe: 24, period: 8 })));

  // --- talk: a mouth viseme set and an arm gesture set active together (#168) ---
  console.log('talk:');
  write('talk', 'body.png', 161, 209, paint(161, 209, roundedRect(161, 209, 6, 28), look([70, 110, 190], { period: 14 })));
  write('talk', 'head.png', 141, 141, paint(141, 141, ellipse(141, 141, 6), look([235, 195, 155], { stripe: 14, period: 12 })));
  write('talk', 'mouth_rest.png', 57, 31, paint(57, 31, ellipse(57, 31, 4), look([190, 80, 90], { stripe: 12, period: 8 })));
  write('talk', 'mouth_track.png', 57, 31, paint(57, 31, ellipse(57, 31, 4), look([225, 95, 95], { stripe: 18, period: 10 })));
  write('talk', 'mouth_o.png', 41, 41, paint(41, 41, ellipse(41, 41, 4), look([155, 40, 60], { stripe: 16, period: 8 })));
  write('talk', 'mouth_a.png', 61, 45, paint(61, 45, ellipse(61, 45, 4), look([245, 210, 65], { stripe: 22, period: 10 })));
  write('talk', 'mouth_still.png', 37, 17, paint(37, 17, ellipse(37, 17, 3), look([210, 50, 70], { stripe: 16, period: 8 })));
  write('talk', 'mouth_still_alt.png', 37, 17, paint(37, 17, ellipse(37, 17, 3), look([60, 60, 70], { stripe: 10, period: 6 })));
  write('talk', 'arm_upper.png', 45, 105, paint(45, 105, roundedRect(45, 105, 5, 16), look([70, 185, 95], { period: 10 })));
  write('talk', 'arm_upper_raised.png', 45, 105, paint(45, 105, roundedRect(45, 105, 5, 16), look([155, 95, 220], { stripe: 20, period: 10 })));
  write('talk', 'arm_lower.png', 41, 97, paint(41, 97, roundedRect(41, 97, 5, 14), look([40, 165, 150], { period: 12 })));
  write('talk', 'arm_lower_track.png', 41, 97, paint(41, 97, roundedRect(41, 97, 5, 14), look([250, 150, 45], { stripe: 24, period: 8 })));
  write('talk', 'arm_lower_chin.png', 41, 97, paint(41, 97, roundedRect(41, 97, 5, 14), look([95, 160, 240], { stripe: 18, period: 10 })));
  write('talk', 'arm_lower_point.png', 41, 97, paint(41, 97, roundedRect(41, 97, 5, 14), look([235, 120, 180], { stripe: 14, period: 8 })));

  // --- gesture: an arm set painted at drawn bone angles, and a nod (#170) ---
  console.log('gesture:');
  write('gesture', 'body.png', 161, 209, paint(161, 209, roundedRect(161, 209, 6, 28), look([70, 110, 190], { period: 14 })));
  write('gesture', 'head.png', 121, 121, paint(121, 121, ellipse(121, 121, 6), look([235, 195, 155], { stripe: 14, period: 12 })));
  write('gesture', 'head_nod.png', 121, 121, paint(121, 121, ellipse(121, 121, 6), look([245, 210, 65], { stripe: 22, period: 10 })));
  write('gesture', 'arm_upper.png', 105, 41, paint(105, 41, roundedRect(105, 41, 5, 14), look([70, 185, 95], { period: 10 })));
  write('gesture', 'arm_upper_wave.png', 105, 41, paint(105, 41, roundedRect(105, 41, 5, 14), look([155, 95, 220], { stripe: 20, period: 10 })));
  write('gesture', 'arm_lower.png', 97, 37, paint(97, 37, roundedRect(97, 37, 5, 12), look([40, 165, 150], { period: 12 })));
  write('gesture', 'arm_lower_wave.png', 97, 37, paint(97, 37, roundedRect(97, 37, 5, 12), look([250, 150, 45], { stripe: 24, period: 8 })));

  // --- drape: cloth chains under a drawn arm and under a bone no set poses (#173) ---
  console.log('drape:');
  write('drape', 'body.png', 161, 209, paint(161, 209, roundedRect(161, 209, 6, 28), look([70, 110, 190], { period: 14 })));
  write('drape', 'arm_upper.png', 105, 41, paint(105, 41, roundedRect(105, 41, 5, 14), look([70, 185, 95], { period: 10 })));
  write('drape', 'arm_lower.png', 97, 37, paint(97, 37, roundedRect(97, 37, 5, 12), look([40, 165, 150], { period: 12 })));
  write('drape', 'sleeve.png', 81, 29, paint(81, 29, roundedRect(81, 29, 4, 10), look([90, 160, 210], { period: 10 })));
  write('drape', 'skirt.png', 81, 29, paint(81, 29, roundedRect(81, 29, 4, 10), look([210, 120, 80], { period: 10 })));
}
