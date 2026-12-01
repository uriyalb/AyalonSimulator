// A result card: mode icon, the number (in ink), a short label, a change chip when it differs from today,
// and the longer explanation behind a "?" (tap or click, works with the keyboard).
import { icon, type IconName } from '../ui/icons';

export interface Kpi { icon: IconName; value: string; label: string; delta?: string; info?: string; bad?: boolean }

export function kpiHtml(list: Kpi[]): string {
  return list.map((k) => `<div class="${k.bad ? 'bad' : ''}">${icon(k.icon)}<b>${k.value}</b><span class="kl">${k.label}</span>${k.delta ?? ''}${k.info ? `<details class="ki"><summary aria-label="הסבר">?</summary><p>${k.info}</p></details>` : ''}</div>`).join('');
}
