// Types for contrast.mjs, so the unit tests can use the same checker as `npm run contrast`.
export declare const PAIRS: readonly (readonly [string, string, number, string])[];
export declare const REQUIRED: readonly string[];
export declare function parseThemes(css: string): Map<string, Record<string, string>>;
export declare function luminance(hex: string): number;
export declare function contrast(a: string, b: string): number;
export declare function checkTheme(vars: Record<string, string>): string[];
export declare function readThemes(): Map<string, Record<string, string>>;
