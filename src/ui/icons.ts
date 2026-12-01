// Mode icons: a solid circle in the mode's colour with a white glyph (our own drawings).
export type IconName = 'rail' | 'bus' | 'bike' | 'walk' | 'car' | 'park' | 'garage' | 'clock' | 'cross';
export const MODE_COLOR: Record<IconName, string> = {
  rail: 'var(--rail)', bus: 'var(--bus)', bike: 'var(--bike)', walk: 'var(--walk)', car: 'var(--car)', park: 'var(--park)', garage: 'var(--garage)', clock: 'var(--ink)', cross: 'var(--walk)',
};
const G: Record<IconName, string> = {
  rail: '<rect x="8" y="5" width="8" height="11" rx="2"/><rect x="9.5" y="7" width="5" height="3.5" rx=".8" fill="currentColor"/><circle cx="10" cy="13.2" r=".9" fill="currentColor"/><circle cx="14" cy="13.2" r=".9" fill="currentColor"/><path d="M9 17.5 7.5 19.5M15 17.5l1.5 2" stroke="#fff" stroke-width="1.4" stroke-linecap="round"/>',
  bus: '<rect x="6.5" y="5" width="11" height="12.5" rx="2"/><rect x="8" y="7" width="8" height="4.5" rx=".8" fill="currentColor"/><circle cx="9.3" cy="14.3" r=".9" fill="currentColor"/><circle cx="14.7" cy="14.3" r=".9" fill="currentColor"/><rect x="7.5" y="17.5" width="2" height="1.8" rx=".5"/><rect x="14.5" y="17.5" width="2" height="1.8" rx=".5"/>',
  bike: '<g fill="none" stroke="#fff" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="7.5" cy="15" r="3"/><circle cx="16.5" cy="15" r="3"/><path d="M7.5 15 10.5 9.5h4.5L16.5 15M10.5 9.5 12.6 15H7.5M13.5 7.5h2"/></g>',
  walk: '<circle cx="13" cy="5.8" r="1.7"/><path d="M12.6 8.6 10.2 10l-1.2 3M12.6 8.6l1 4.6 2.6 1.6M13.6 13.2l-2 3.3-1.6 2.6M14 10.7l1.9 1.3" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',
  car: '<path d="M6.5 14.5v-2.2l1.6-3.6c.3-.6.8-.9 1.4-.9h5c.6 0 1.1.3 1.4.9l1.6 3.6v2.2z"/><rect x="6.5" y="14" width="11" height="2.5" rx=".6"/><rect x="7" y="16" width="2.2" height="2" rx=".5"/><rect x="14.8" y="16" width="2.2" height="2" rx=".5"/><path d="M9 12h6l-1-2.4h-4z" fill="currentColor"/>',
  park: '<path d="M9.5 18V6h3.7a3.6 3.6 0 0 1 0 7.2H9.5" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>',
  garage: '<path d="M8 15V6h3a2.7 2.7 0 0 1 0 5.4H8" fill="none" stroke="#fff" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/><path d="M15.5 9v8m-2.3-2.3 2.3 2.3 2.3-2.3" fill="none" stroke="#fff" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>',
  clock: '<circle cx="12" cy="12" r="6" fill="none" stroke="#fff" stroke-width="1.6"/><path d="M12 8.5V12l2.4 1.6" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round"/>',
  cross: '<path d="M6 8h12M6 12h12M6 16h12" stroke="#fff" stroke-width="2" stroke-linecap="round"/>',
};
/** Inline SVG icon; size in px. */
export function icon(name: IconName, size = 28, title = ''): string {
  return `<svg class="mi" width="${size}" height="${size}" viewBox="0 0 24 24" style="color:${MODE_COLOR[name]}" aria-hidden="${title ? 'false' : 'true'}" ${title ? `role="img" aria-label="${title}"` : ''}><circle cx="12" cy="12" r="12" fill="currentColor"/><g fill="#fff">${G[name]}</g></svg>`;
}
