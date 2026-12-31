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

// A view comes up from just below, and is simply gone when you leave it.
export function enterView(el) {
  return anim(el, [{ transform: "translateY(18px)", opacity: 0 }, { transform: "none", opacity: 1 }], { duration: 260, easing: OUT });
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
