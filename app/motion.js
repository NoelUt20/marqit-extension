// Motion: the small animations that make the app feel physical.
// Everything moves with transform and opacity only, so it stays smooth on a
// phone, and everything is skipped when the phone asks for reduced motion.

export const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

const SPRING = "cubic-bezier(.22,1.25,.36,1)";   // a little overshoot
const OUT = "cubic-bezier(.2,.8,.2,1)";          // fast start, soft landing

function anim(el, frames, opts) {
  if (reduced() || !el.animate) return Promise.resolve();
  return el.animate(frames, { fill: "none", ...opts }).finished.catch(() => {});
}

// A full screen (Book, Notes) slides in from the right, and back out.
export function enterView(el) {
  el.hidden = false;
  return anim(el, [{ transform: "translateX(100%)" }, { transform: "none" }], { duration: 380, easing: SPRING });
}
export async function leaveView(el) {
  await anim(el, [{ transform: "none" }, { transform: "translateX(100%)" }], { duration: 260, easing: "cubic-bezier(.5,0,.75,0)" });
  el.hidden = true;
}

// The ⋯ menu pops out of its button and folds back into it.
export function openMenu(menu) {
  menu.hidden = false;
  const card = menu.firstElementChild;
  anim(menu, [{ opacity: 0 }, { opacity: 1 }], { duration: 160 });
  anim(card, [{ transform: "scale(.6)", opacity: 0 }, { transform: "none", opacity: 1 }], { duration: 340, easing: SPRING });
  [...card.children].forEach((row, i) =>
    anim(row, [{ transform: "translateY(-6px)", opacity: 0 }, { transform: "none", opacity: 1 }],
      { duration: 260, delay: 30 + i * 28, easing: OUT, fill: "backwards" }));
}
export async function closeMenu(menu) {
  if (menu.hidden) return;
  const card = menu.firstElementChild;
  anim(menu, [{ opacity: 1 }, { opacity: 0 }], { duration: 160 });
  await anim(card, [{ transform: "none", opacity: 1 }, { transform: "scale(.7)", opacity: 0 }], { duration: 160, easing: "ease-in" });
  menu.hidden = true;
}

// A bottom card (the word fix) rises with a spring and drops away.
export function openCard(backdrop) {
  backdrop.hidden = false;
  anim(backdrop, [{ opacity: 0 }, { opacity: 1 }], { duration: 200 });
  anim(backdrop.firstElementChild, [{ transform: "translateY(100%)" }, { transform: "none" }], { duration: 420, easing: SPRING });
}
export async function closeCard(backdrop) {
  anim(backdrop, [{ opacity: 1 }, { opacity: 0 }], { duration: 200 });
  await anim(backdrop.firstElementChild, [{ transform: "none" }, { transform: "translateY(100%)" }], { duration: 220, easing: "ease-in" });
  backdrop.hidden = true;
}

// The line of live information: new words slide up into place.
let lastHint = "";
export function swapText(el, text) {
  if (text === lastHint) return;
  const changedMuch = !lastHint || lastHint.split(" ")[0] !== text.split(" ")[0];
  lastHint = text;
  el.textContent = text;
  if (changedMuch) anim(el, [{ transform: "translateY(8px)", opacity: 0 }, { transform: "none", opacity: 1 }], { duration: 240, easing: OUT });
}

// A number badge pops when it changes.
export function pop(el) {
  anim(el, [{ transform: "scale(.4)" }, { transform: "scale(1.25)", offset: .5 }, { transform: "none" }], { duration: 420, easing: OUT });
}

// A ring that spreads out of the shutter when a page is taken.
export function ripple(button) {
  if (reduced()) return;
  const r = document.createElement("i");
  r.className = "ripple";
  button.appendChild(r);
  anim(r, [{ transform: "scale(1)", opacity: .9 }, { transform: "scale(2.1)", opacity: 0 }], { duration: 600, easing: OUT })
    .then(() => r.remove());
}

// List items arrive one after another.
export function stagger(items) {
  [...items].slice(0, 14).forEach((el, i) =>
    anim(el, [{ transform: "translateY(14px)", opacity: 0 }, { transform: "none", opacity: 1 }],
      { duration: 360, delay: i * 35, easing: OUT, fill: "backwards" }));
}

// The notes drawer follows a finger dragging its top bar down, and closes
// if it is let go far enough (or fast enough) down.
export function dragToClose(sheet, handle, onClose) {
  let y0 = 0, t0 = 0, dy = 0, on = false;
  handle.addEventListener("pointerdown", (e) => {
    if (e.target.closest("button")) return;
    on = true; y0 = e.clientY; t0 = performance.now(); dy = 0;
    sheet.style.transition = "none";
    handle.setPointerCapture(e.pointerId);
  });
  handle.addEventListener("pointermove", (e) => {
    if (!on) return;
    dy = e.clientY - y0;
    // pulling up resists, pulling down follows the finger
    const y = dy < 0 ? dy / 4 : dy;
    sheet.style.transform = `translateY(${y}px)`;
  });
  const end = () => {
    if (!on) return;
    on = false;
    const v = dy / Math.max(1, performance.now() - t0);
    sheet.style.transition = "";
    sheet.style.transform = "";
    if (dy > 120 || v > 0.6) onClose();
  };
  handle.addEventListener("pointerup", end);
  handle.addEventListener("pointercancel", end);
}

// Swipe a passage to the left to remove it. It follows the finger, and if it
// is let go past a third of the way it slides off and the row closes up.
export function swipeToRemove(li, onRemove) {
  let x0 = 0, y0 = 0, dx = 0, mode = "";
  li.addEventListener("touchstart", (e) => {
    const t = e.touches[0]; x0 = t.clientX; y0 = t.clientY; dx = 0; mode = "";
  }, { passive: true });
  li.addEventListener("touchmove", (e) => {
    const t = e.touches[0];
    const mx = t.clientX - x0, my = t.clientY - y0;
    if (!mode) { if (Math.abs(mx) > 10 && Math.abs(mx) > Math.abs(my) * 1.4 && mx < 0) mode = "swipe"; else if (Math.abs(my) > 10) mode = "scroll"; }
    if (mode !== "swipe") return;
    dx = Math.min(0, mx);
    li.style.transition = "none";
    li.style.transform = `translateX(${dx}px)`;
    li.classList.toggle("armed", dx < -li.offsetWidth / 3);
  }, { passive: true });
  li.addEventListener("touchend", async () => {
    if (mode !== "swipe") return;
    li.style.transition = "";
    if (dx < -li.offsetWidth / 3) {
      li.style.transform = "translateX(-110%)";
      li.style.opacity = "0";
      await new Promise((r) => setTimeout(r, reduced() ? 0 : 220));
      const h = li.offsetHeight;
      await anim(li, [{ height: `${h}px` }, { height: "0px", marginTop: "0px", marginBottom: "0px", paddingTop: "0px", paddingBottom: "0px" }], { duration: 200, easing: "ease-in" });
      onRemove();
    } else {
      li.style.transform = "";
      li.classList.remove("armed");
    }
  });
}
