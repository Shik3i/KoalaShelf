// Local preferences: everything a listener can tailor. Stored on this device only.
import type { AccentName } from '@koalashelf/design-tokens';

const KEY = 'ks.prefs';

export const SKIP_STEPS = [10, 15, 30, 45, 60] as const;
export const TEXT_SIZES = { sm: 0.9375, md: 1, lg: 1.125, xl: 1.25 } as const;
export const FONTS = [
	'standard',
	'literary',
	'vintage',
	'readable',
	'dyslexic',
	'mono',
	'system'
] as const;
export type FontChoice = (typeof FONTS)[number];

export type SoundProfile = 'off' | 'voice' | 'night' | 'commute' | 'warmth';

export interface Prefs {
	// Appearance
	/** A preset, or "custom": the listener's own color (adjusted for contrast, see accent.ts). */
	accent: AccentName | 'custom';
	customAccent: string;
	textSize: keyof typeof TEXT_SIZES;
	/** Standard, literary, vintage, readable, dyslexic, monospace or system font. */
	font: FontChoice;
	/** Follow the system setting, or reduce / keep animations regardless of it. */
	motion: 'system' | 'reduce' | 'full';
	/** The record turns while playing. */
	spin: boolean;
	coverSize: 'sm' | 'md' | 'lg';
	// Player
	skipBack: number;
	skipForward: number;
	/** Rewind a little after longer pauses, so the listener finds back into the story. */
	smartRewind: boolean;
	/** Big player clock shows the time left instead of the elapsed time. */
	remainingTime: boolean;
	/** Timeline, clock and lock screen cover the current chapter or the whole book. */
	progressScope: 'book' | 'chapter';
	/** Remaining times shrink with the playback speed. */
	speedAdjusted: boolean;
	/** Speed for books without their own: the one used last, or a fixed one. */
	defaultRate: 'last' | number;
	rememberRate: boolean;
	/** Previous / next on headsets, lock screen and media keys. */
	mediaKeys: 'chapter' | 'skip';
	/** Even out loud and quiet passages (Web Audio compressor). */
	leveling: boolean;
	/** Player volume (0–1) and extra gain on top (1 = none, up to 2). */
	volume: number;
	boost: number;
	/** Clearer voices (presence lift, rumble cut), both channels mixed into one. */
	voiceBoost: boolean;
	/** Equalizer / audio scene profile. */
	soundProfile: SoundProfile;
	mono: boolean;
	/** Speed through silent stretches. */
	skipSilence: boolean;
	/** Subtle vintage needle drop sound cue when playback starts. */
	needleDrop: boolean;
	/** Ambient vinyl surface crackle & analog warmth. */
	vinylCrackle: boolean;
	/** Vinyl crackle volume (0.01 to 0.15). */
	vinylCrackleVolume: number;
	autoQueue: boolean;
	seriesOffer: boolean;
	shortcuts: boolean;
	/** Subtle tactile haptics on mobile / touch devices. */
	haptics: boolean;
	// Sleep timer
	sleepFade: boolean;
	/** Duration of the sleep fade-out in seconds. */
	sleepFadeDuration: 10 | 30 | 60;
	/** Seconds to go back when a timer stops playback. */
	sleepRewind: 0 | 15 | 30;
	/** Last smart sleep timer window, in minutes. */
	sleepMin: number;
	sleepMax: number;
	/** Start a timer by itself when playback starts at night. */
	autoSleep: boolean;
	/** Night window in minutes after midnight (may wrap past midnight). */
	autoSleepFrom: number;
	autoSleepTo: number;
	autoSleepKind: 'minutes' | 'chapter' | 'smart';
	autoSleepMinutes: number;
	// Library & home
	startPage: 'home' | 'library';
	/** Home shelves (server ids) hidden by the listener, and their custom order. */
	hiddenShelves: string[];
	shelfOrder: string[];
	/** Library filter combinations saved under a name (URL query without view settings). */
	savedViews: { id: string; name: string; query: string }[];
	/** Daily listening goal in minutes (0 = none). */
	dailyGoal: number;
	// Downloads
	/** Delete a downloaded book from this device once it is finished. */
	removeFinished: boolean;
	/** Collapsed state of navigation groups in the sidebar. */
	navCollapsed: { discover?: boolean; personal?: boolean; library?: boolean };
	/** Hrefs of navigation items hidden by the listener (e.g. '/playlists'). */
	navHidden: string[];
	/** Width of the resizable sidebar in desktop mode in pixels (180–380, default 240). */
	sidebarWidth: number;
	/** Whether the desktop sidebar is collapsed to icon-only mode (~68px). */
	sidebarCollapsed: boolean;
}

export const DEFAULTS: Prefs = {
	accent: 'vinyl',
	customAccent: '#7B4BD6',
	font: 'standard',
	textSize: 'md',
	motion: 'system',
	spin: true,
	coverSize: 'md',
	skipBack: 30,
	skipForward: 30,
	smartRewind: true,
	remainingTime: false,
	progressScope: 'book',
	speedAdjusted: true,
	defaultRate: 'last',
	rememberRate: true,
	mediaKeys: 'chapter',
	leveling: false,
	volume: 1,
	boost: 1,
	voiceBoost: false,
	soundProfile: 'off',
	mono: false,
	skipSilence: false,
	needleDrop: false,
	vinylCrackle: false,
	vinylCrackleVolume: 0.04,
	autoQueue: true,
	seriesOffer: true,
	shortcuts: true,
	haptics: true,
	sleepFade: true,
	sleepFadeDuration: 30,
	sleepRewind: 15,
	sleepMin: 20,
	sleepMax: 40,
	autoSleep: false,
	autoSleepFrom: 22 * 60,
	autoSleepTo: 6 * 60,
	autoSleepKind: 'smart',
	autoSleepMinutes: 30,
	startPage: 'home',
	hiddenShelves: [],
	shelfOrder: [],
	savedViews: [],
	dailyGoal: 0,
	removeFinished: false,
	navCollapsed: {},
	navHidden: [],
	sidebarWidth: 240,
	sidebarCollapsed: false
};

/** Only known keys with a plausible type and range survive (older versions, hand edits, imports). */
export function sanitize(saved: Record<string, unknown>): Prefs {
	const inRange = (v: unknown, min: number, max: number) =>
		typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
	const isHex = (v: unknown) => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);
	const valid = (k: string, v: unknown, fallback: unknown) => {
		switch (k) {
			case 'defaultRate':
				return v === 'last' || inRange(v, 0.5, 3.5);
			case 'accent':
				return (
					typeof v === 'string' &&
					['vinyl', 'ocean', 'teal', 'forest', 'indigo', 'plum', 'custom'].includes(v)
				);
			case 'customAccent':
				return isHex(v);
			case 'textSize':
				return typeof v === 'string' && Object.hasOwn(TEXT_SIZES, v);
			case 'motion':
				return v === 'system' || v === 'reduce' || v === 'full';
			case 'coverSize':
				return v === 'sm' || v === 'md' || v === 'lg';
			case 'progressScope':
				return v === 'book' || v === 'chapter';
			case 'mediaKeys':
				return v === 'chapter' || v === 'skip';
			case 'startPage':
				return v === 'home' || v === 'library';
			case 'autoSleepKind':
				return v === 'minutes' || v === 'chapter' || v === 'smart';
			case 'sleepRewind':
				return v === 0 || v === 15 || v === 30;
			case 'skipBack':
			case 'skipForward':
				return (SKIP_STEPS as readonly unknown[]).includes(v);
			case 'volume':
				return inRange(v, 0, 1);
			case 'boost':
				return inRange(v, 1, 2);
			case 'vinylCrackleVolume':
				return inRange(v, 0.01, 0.15);
			case 'sleepMin':
			case 'sleepMax':
			case 'autoSleepMinutes':
				return inRange(v, 5, 180);
			case 'autoSleepFrom':
			case 'autoSleepTo':
				return inRange(v, 0, 1439);
			case 'dailyGoal':
				return inRange(v, 0, 1440);
			case 'soundProfile':
				return v === 'off' || v === 'voice' || v === 'night' || v === 'commute' || v === 'warmth';
			case 'font':
				return (FONTS as readonly unknown[]).includes(v);
			case 'sleepFadeDuration':
				return v === 10 || v === 30 || v === 60;
			case 'sidebarWidth':
				return inRange(v, 160, 450);
			case 'sidebarCollapsed':
				return typeof v === 'boolean';
			case 'navCollapsed':
				return typeof v === 'object' && v !== null && !Array.isArray(v);
			case 'navHidden':
			case 'hiddenShelves':
			case 'shelfOrder':
				return Array.isArray(v) && v.every((x) => typeof x === 'string');
			case 'savedViews':
				return (
					Array.isArray(v) &&
					v.every(
						(x) =>
							typeof x === 'object' &&
							x !== null &&
							typeof (x as { id?: unknown }).id === 'string' &&
							typeof (x as { name?: unknown }).name === 'string' &&
							typeof (x as { query?: unknown }).query === 'string'
					)
				);
			default:
				return Array.isArray(fallback)
					? Array.isArray(v)
					: typeof v === typeof fallback && (typeof v !== 'number' || Number.isFinite(v));
		}
	};
	return Object.fromEntries(
		Object.entries(DEFAULTS).map(([k, v]) => [k, valid(k, saved[k], v) ? saved[k] : v])
	) as unknown as Prefs;
}

function load(): Prefs {
	try {
		return sanitize(JSON.parse(localStorage.getItem(KEY) ?? '{}'));
	} catch {
		return { ...DEFAULTS };
	}
}

function save(p: Prefs) {
	try {
		localStorage.setItem(KEY, JSON.stringify(p));
	} catch {
		/* storage blocked: the choice lasts for this visit */
	}
}

type PrefsStore = Prefs & {
	set<K extends keyof Prefs>(key: K, value: Prefs[K]): void;
	/** Everything back to the defaults. */
	reset(): void;
};

export const prefs: PrefsStore = $state({
	...(typeof localStorage === 'undefined' ? DEFAULTS : load()),
	set<K extends keyof Prefs>(this: PrefsStore, key: K, value: Prefs[K]) {
		this[key] = value as PrefsStore[K];
		save(this);
	},
	reset(this: PrefsStore) {
		Object.assign(this, structuredClone(DEFAULTS));
		save(this);
	}
});

const BOOK_RATES = 'ks.bookRates';

/** Speed remembered per book (e.g. a fast narrator), falls back to the global default. */
export function bookRate(itemId: string): number | null {
	try {
		const all = JSON.parse(localStorage.getItem(BOOK_RATES) ?? '{}') as Record<string, unknown>;
		if (!Object.hasOwn(all, itemId)) return null;
		const v = all[itemId];
		return typeof v === 'number' && Number.isFinite(v) ? Math.min(3.5, Math.max(0.5, v)) : null;
	} catch {
		return null;
	}
}

export function setBookRate(itemId: string, rate: number) {
	if (itemId === '__proto__' || itemId === 'constructor' || itemId === 'prototype') return;
	if (!Number.isFinite(rate) || rate < 0.5 || rate > 3.5) return;
	try {
		const all = JSON.parse(localStorage.getItem(BOOK_RATES) ?? '{}') as Record<string, unknown>;
		all[itemId] = rate;
		localStorage.setItem(BOOK_RATES, JSON.stringify(all));
	} catch {
		/* ignore */
	}
}

/** Seconds to rewind after a pause of `pausedMs`. */
export function smartRewindSeconds(pausedMs: number) {
	if (pausedMs > 60 * 60_000) return 30;
	if (pausedMs > 10 * 60_000) return 15;
	if (pausedMs > 60_000) return 5;
	return 0;
}

/** True when `now` lies in the night window (which may wrap past midnight). */
export function inNightWindow(now: Date, from: number, to: number) {
	const m = now.getHours() * 60 + now.getMinutes();
	return from <= to ? m >= from && m < to : m >= from || m < to;
}
