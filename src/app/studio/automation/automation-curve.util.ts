/**
 * Value-range helpers for the automation curve editor.
 *
 * Automation lanes store raw parameter values (volume 0–1, pan -1–1,
 * cutoff in Hz, CC lanes 0–127). The curve editor needs a normalized 0–1
 * axis for every parameter family, so this module owns the mapping in both
 * directions — including the log scale a filter sweep needs to look right.
 */

export interface AutomationRange {
  min: number;
  max: number;
  /** Log-scaled display (filter cutoffs). */
  logarithmic?: boolean;
}

/** Resolve the display/edit range for a lane's parameter. */
export function laneRange(
  parameter: string,
  min?: number,
  max?: number,
): AutomationRange {
  if (typeof min === 'number' && typeof max === 'number' && max > min) {
    return { min, max };
  }
  if (parameter.startsWith('cc_')) {
    return {
      min: typeof min === 'number' ? min : 0,
      max: typeof max === 'number' ? max : 127,
    };
  }
  if (parameter === 'pan' || parameter === 'stereoWidth') return { min: -1, max: 1 };
  if (parameter === 'vca') return { min: 0, max: 1.5 };
  if (parameter === 'makeup') return { min: -12, max: 12 };
  if (parameter === 'compressorThreshold') return { min: -60, max: 0 };
  if (parameter === 'compressorRatio') return { min: 1, max: 20 };
  if (parameter === 'limiterThreshold') return { min: -6, max: -0.01 };
  if (parameter === 'lowShelf' || parameter === 'lowMid' || parameter === 'highShelf') {
    return { min: -18, max: 18 };
  }
  const bandMatch = /^band([1-5])(Threshold|Ratio|Attack|Release|Knee)$/.exec(parameter);
  if (bandMatch) {
    if (bandMatch[2] === 'Threshold') return { min: -60, max: 0 };
    if (bandMatch[2] === 'Ratio') return { min: 1, max: 20 };
    if (bandMatch[2] === 'Attack') return { min: 0.001, max: 1 };
    if (bandMatch[2] === 'Release') return { min: 0.005, max: 3 };
    return { min: 0, max: 40 };
  }
  if (/cutoff|freq|filter/i.test(parameter)) {
    return { min: 20, max: 20_000, logarithmic: true };
  }
  return { min: 0, max: 1 };
}

/** Map a raw parameter value onto the 0–1 axis, clamped to the range. */
export function valueToNorm(value: number, range: AutomationRange): number {
  const span = range.max - range.min;
  if (!(span > 0)) return 0;
  const clamped = Math.max(range.min, Math.min(range.max, value));
  if (range.logarithmic && range.min > 0) {
    return Math.log(clamped / range.min) / Math.log(range.max / range.min);
  }
  return (clamped - range.min) / span;
}

/** Inverse of `valueToNorm`: map a 0–1 axis position back to a raw value. */
export function normToValue(norm: number, range: AutomationRange): number {
  const n = Math.max(0, Math.min(1, norm));
  if (range.logarithmic && range.min > 0) {
    return range.min * Math.pow(range.max / range.min, n);
  }
  return range.min + n * (range.max - range.min);
}

/** Human label for a lane parameter (used by the editor + tests). */
export function laneParameterLabel(parameter: string): string {
  if (parameter.startsWith('plugin:')) {
    const [, pluginId = '', paramId = ''] = parameter.split(':');
    const pluginName = pluginId
      .split('.')
      .filter((part) => part && part !== 'smuve' && part !== 'v2')
      .join(' ');
    return `${pluginName || pluginId} · ${paramId}`
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .replace(/_/g, ' ')
      .toUpperCase();
  }
  if (parameter.startsWith('cc_')) {
    return `CC ${parameter.slice(3).trim().toUpperCase()}`;
  }
  if (parameter === 'reverb') return 'REVERB SEND';
  if (parameter === 'sendA') return 'SEND A';
  if (parameter === 'sendB') return 'SEND B';
  if (parameter === 'sendC') return 'SEND C';
  if (parameter === 'sendD') return 'SEND D';
  if (parameter === 'sendE') return 'SEND E';
  if (parameter === 'sendF') return 'SEND F';
  if (parameter === 'sendG') return 'SEND G';
  if (parameter === 'sendH') return 'SEND H';
  if (parameter === 'cutoff') return 'CHANNEL CUTOFF';
  if (parameter === 'stereoWidth') return 'STEREO WIDTH';
  if (parameter === 'vca') return 'VCA LEVEL';
  if (parameter === 'filterHz') return 'MASTER FILTER';
  const bandMatch = /^band([1-5])(Threshold|Ratio|Attack|Release|Knee)$/.exec(parameter);
  if (bandMatch) return `BAND ${bandMatch[1]} ${bandMatch[2].toUpperCase()}`;
  return parameter
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/_/g, ' ')
    .toUpperCase();
}
