// A short message at the bottom of the screen ("the link was copied").
let el: HTMLElement | null = null, timer = 0;
export function toast(msg: string, ms = 2200) {
  if (!el) { el = document.createElement('div'); el.className = 'toast'; el.setAttribute('role', 'status'); document.body.appendChild(el); }
  el.textContent = msg; el.classList.add('on');
  clearTimeout(timer); timer = window.setTimeout(() => el!.classList.remove('on'), ms);
}
