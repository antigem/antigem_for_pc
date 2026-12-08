// Small line icons the browser version's VS Code-like parts need and the app's icon set has not (new file / folder,
// collapse all, list / tree, branch, preview…). Drawn here (16×16, currentColor), in the style of the app's icons.
import type { JSX } from 'solid-js';

const PATHS = {
  newFile: 'M9.5 1.5H4A1.5 1.5 0 0 0 2.5 3v10A1.5 1.5 0 0 0 4 14.5h4.2M9.5 1.5l4 4v2.7M9.5 1.5v4h4M12 10v5M9.5 12.5h5',
  newFolder: 'M8.3 13.5H2.5a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1h3.6l1.6 1.8h5.8a1 1 0 0 1 1 1v3.4M12 9.5v5M9.5 12h5',
  collapseAll: 'M3 3.5h7M5.5 6.5l2.5 2.5 2.5-2.5M2.5 1.5h11a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1z',
  listFlat: 'M5.5 4h8M5.5 8h8M5.5 12h8M2.5 4h.5M2.5 8h.5M2.5 12h.5',
  listTree: 'M2.5 3h4M5 6h8.5M5 9.5h8.5M5 13h8.5M3.5 3v10M3.5 6H5M3.5 9.5H5M3.5 13H5',
  branch: 'M4.5 2.5v11M4.5 11.5c0-3 7-2.5 7-6.5M4.5 2.5a1.5 1.5 0 1 0 0 .01M11.5 3.5a1.5 1.5 0 1 0 0 .01M4.5 13.5a1.5 1.5 0 1 0 0 .01',
  preview: 'M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8 12.1 12.5 8 12.5 1.5 8 1.5 8zM8 10a2 2 0 1 0 0-4 2 2 0 0 0 0 4z',
  goToFile: 'M9.5 1.5H4A1.5 1.5 0 0 0 2.5 3v10A1.5 1.5 0 0 0 4 14.5h8a1.5 1.5 0 0 0 1.5-1.5V5.5zM9.5 1.5v4h4M5.5 10h5M8.5 8l2 2-2 2',
  pull: 'M8 2v9M4.5 7.5 8 11l3.5-3.5M3 14h10',
  push: 'M8 14V5M4.5 8.5 8 5l3.5 3.5M3 2h10',
  sync: 'M13 5.5A5.5 5.5 0 0 0 3.2 4.2M3 10.5a5.5 5.5 0 0 0 9.8 1.3M13.5 2v3.5H10M2.5 14v-3.5H6',
  openFile: 'M9.5 1.5H4A1.5 1.5 0 0 0 2.5 3v10A1.5 1.5 0 0 0 4 14.5h8a1.5 1.5 0 0 0 1.5-1.5V5.5zM9.5 1.5v4h4',
  drop: 'M8 1.5v8M5 6.5l3 3 3-3M2.5 10.5v2a2 2 0 0 0 2 2h7a2 2 0 0 0 2-2v-2',
  /** Two windows and a +: the chat again, in another tab. */
  duplicate: 'M5.5 5.5h7a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1zM2.5 10.5v-7a1 1 0 0 1 1-1h7M9 8v4M7 10h4',
} as const;

export type CodiconName = keyof typeof PATHS;

export function Codicon(props: { name: CodiconName; size?: number; class?: string; style?: JSX.CSSProperties }) {
  return (
    <svg
      class={props.class}
      style={props.style}
      width={props.size ?? 16}
      height={props.size ?? 16}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      stroke-width="1.25"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path d={PATHS[props.name]} />
    </svg>
  );
}
