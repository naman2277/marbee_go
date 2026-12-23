// Set-logic icons for the Union and Intersection steps: two overlapping circles, with the part each step keeps
// filled (Union: both circles; Intersection: only the overlap). Same props as a lucide icon (className, style).
import { forwardRef, type SVGProps } from 'react';
import type { LucideIcon } from 'lucide-react';

type P = SVGProps<SVGSVGElement> & { size?: number | string };

const base = (size: number | string | undefined) => ({ width: size ?? 24, height: size ?? 24, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.75 });

const VennUnionSvg = forwardRef<SVGSVGElement, P>(({ size, ...rest }, ref) => (
  <svg ref={ref} xmlns="http://www.w3.org/2000/svg" {...base(size)} {...rest}>
    {/* Both circles filled as one shape (the overlap is not darker), outlines on top. */}
    <g opacity="0.3" fill="currentColor" stroke="none"><circle cx="9" cy="12" r="6.5" /><circle cx="15" cy="12" r="6.5" /></g>
    <circle cx="9" cy="12" r="6.5" />
    <circle cx="15" cy="12" r="6.5" />
  </svg>
));
VennUnionSvg.displayName = 'VennUnion';

const VennIntersectSvg = forwardRef<SVGSVGElement, P>(({ size, ...rest }, ref) => (
  <svg ref={ref} xmlns="http://www.w3.org/2000/svg" {...base(size)} {...rest}>
    {/* The lens where the circles overlap (centres 6 apart, radius 6.5). */}
    <path d="M12 6.23 A6.5 6.5 0 0 1 12 17.77 A6.5 6.5 0 0 1 12 6.23 Z" fill="currentColor" fillOpacity="0.55" stroke="none" />
    <circle cx="9" cy="12" r="6.5" />
    <circle cx="15" cy="12" r="6.5" />
  </svg>
));
VennIntersectSvg.displayName = 'VennIntersect';

const VennExcludeSvg = forwardRef<SVGSVGElement, P>(({ size, ...rest }, ref) => (
  <svg ref={ref} xmlns="http://www.w3.org/2000/svg" {...base(size)} {...rest}>
    {/* The left circle without the overlap (A minus B). */}
    <path fillRule="evenodd" d="M2.5 12a6.5 6.5 0 1 0 13 0a6.5 6.5 0 1 0 -13 0Z M12 6.23A6.5 6.5 0 0 1 12 17.77A6.5 6.5 0 0 1 12 6.23Z" fill="currentColor" fillOpacity="0.4" stroke="none" />
    <circle cx="9" cy="12" r="6.5" />
    <circle cx="15" cy="12" r="6.5" strokeDasharray="2.2 2" />
  </svg>
));
VennExcludeSvg.displayName = 'VennExclude';

export const VennExclude = VennExcludeSvg as unknown as LucideIcon;
export const VennUnion = VennUnionSvg as unknown as LucideIcon;
export const VennIntersect = VennIntersectSvg as unknown as LucideIcon;
