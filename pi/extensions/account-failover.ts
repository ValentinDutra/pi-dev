import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// Accounts in order of preference; names match `claude-account add <name>`.
const ORDER = ["team", "personal"];
const AUTH = join(homedir(), ".pi/agent/auth.json");
const STATE = join(homedir(), ".pi/agent/account-failover.json");
const SWITCH = join(homedir(), ".local/bin/claude-account");
const LIMIT_RE = /quota exceeded|hit your .*limit|usage limit reached/i;
const FALLBACK_COOLDOWN_MS = 30 * 60_000;

export type ModelFamily = "opus" | "sonnet" | "haiku" | "other";
export type LimitScope = "all" | Exclude<ModelFamily, "other">;
export type FailoverState = { limitedUntil: Record<string, number> };

export type SelectionTarget = {
	account: string;
	family: ModelFamily;
	downgradeToSonnet: boolean;
};

export function modelFamily(modelId: string | undefined): ModelFamily {
	if (!modelId) return "other";
	const normalized = modelId.toLowerCase();
	if (/opus|fable|mythos/.test(normalized)) return "opus";
	if (/sonnet/.test(normalized)) return "sonnet";
	if (/haiku/.test(normalized)) return "haiku";
	return "other";
}

const ACCOUNT_WIDE_LIMIT_TYPES = new Set([
	"five_hour",
	"seven_day",
	"seven_day_overage_included",
	"overage",
]);

export function parseLimitScope(errorMessage: string, currentModelId?: string): LimitScope {
	const rateLimitTypeMatch = errorMessage.match(/rate limit\s*\(([^)]+)\)/i);
	if (rateLimitTypeMatch) {
		const rateLimitType = rateLimitTypeMatch[1].trim().toLowerCase();
		if (ACCOUNT_WIDE_LIMIT_TYPES.has(rateLimitType)) return "all";
		const typeFamily = modelFamily(rateLimitType);
		if (typeFamily !== "other") return typeFamily;
		if (rateLimitType.startsWith("seven_day_")) {
			const currentFamily = modelFamily(currentModelId);
			return currentFamily === "other" ? "all" : currentFamily;
		}
	}

	if (/\b(?:five_hour|seven_day|seven_day_overage_included|overage)\b/i.test(errorMessage)) {
		return "all";
	}

	const textMatch = errorMessage.match(/\b(?:seven_day_)?(opus|fable|mythos|sonnet|haiku)\b/i);
	if (textMatch) {
		const family = modelFamily(textMatch[1]);
		if (family !== "other") return family;
	}

	return "all";
}

type State = FailoverState;

function loadState(): State {
	try {
		return JSON.parse(readFileSync(STATE, "utf8"));
	} catch {
		return { limitedUntil: {} };
	}
}

function saveState(s: State): void {
	writeFileSync(STATE, JSON.stringify(s, null, 2));
}

function activeAccount(): string | undefined {
	try {
		return JSON.parse(readFileSync(AUTH, "utf8"))["claude-bridge"]?.account;
	} catch {
		return undefined;
	}
}

function switchTo(name: string): void {
	execFileSync(SWITCH, ["use", name], { stdio: "ignore" });
}

const RESET_SAFETY_BUFFER_MS = 60_000;
const MONTHS: Record<string, number> = {
	jan: 0,
	feb: 1,
	mar: 2,
	apr: 3,
	may: 4,
	jun: 5,
	jul: 6,
	aug: 7,
	sep: 8,
	oct: 9,
	nov: 10,
	dec: 11,
};

function to24Hour(hour: number, meridiem?: string): number {
	const lower = meridiem?.toLowerCase();
	if (lower?.startsWith("p") && hour < 12) return hour + 12;
	if (lower?.startsWith("a") && hour === 12) return 0;
	return hour;
}

// Supports both explicit dates ("resets Dec 4, 5am") and time-of-day ("resets 5:50:00 PM").
export function parseReset(errorMessage: string, now: number = Date.now()): number {
	const dateMatch = errorMessage.match(
		/resets\s+(?:at\s+)?([a-z]+)\s+(\d{1,2}),?\s+(?:at\s+)?(\d{1,2})(?::(\d{2}))?(?::(\d{2}))?\s*([ap]\.?m\.?)?/i,
	);
	if (dateMatch) {
		const monthIndex = MONTHS[dateMatch[1].slice(0, 3).toLowerCase()];
		if (monthIndex !== undefined) {
			const day = Number(dateMatch[2]);
			const hours = to24Hour(Number(dateMatch[3]), dateMatch[6]);
			const minutes = Number(dateMatch[4] ?? 0);
			const seconds = Number(dateMatch[5] ?? 0);
			const year = new Date(now).getFullYear();
			const resetDate = new Date(year, monthIndex, day, hours, minutes, seconds, 0);
			if (now - resetDate.getTime() > 7 * 86_400_000) {
				resetDate.setFullYear(year + 1, monthIndex, day);
			}
			return resetDate.getTime() + RESET_SAFETY_BUFFER_MS;
		}
	}

	const timeMatch = errorMessage.match(
		/resets\s+(?:at\s+)?(\d{1,2})(?::(\d{2}))?(?::(\d{2}))?\s*([ap]\.?m\.?)?/i,
	);
	if (!timeMatch) return now + FALLBACK_COOLDOWN_MS;

	const hours = to24Hour(Number(timeMatch[1]), timeMatch[4]);
	const minutes = Number(timeMatch[2] ?? 0);
	const seconds = Number(timeMatch[3] ?? 0);
	const resetDate = new Date(now);
	resetDate.setHours(hours, minutes, seconds, 0);
	if (resetDate.getTime() <= now) resetDate.setDate(resetDate.getDate() + 1);
	return resetDate.getTime() + RESET_SAFETY_BUFFER_MS;
}

export function isAvailable(
	state: FailoverState,
	account: string,
	family: ModelFamily,
	now: number = Date.now(),
): boolean {
	if ((state.limitedUntil[account] ?? 0) > now) return false;
	if (family !== "other" && (state.limitedUntil[`${account}:${family}`] ?? 0) > now) return false;
	return true;
}

export function selectBestTarget(
	state: FailoverState,
	order: readonly string[],
	desiredFamily: ModelFamily,
	now: number = Date.now(),
	excludeAccountForSameFamily?: string,
): SelectionTarget | null {
	const sameFamilyAccount = order.find(
		(account) => account !== excludeAccountForSameFamily && isAvailable(state, account, desiredFamily, now),
	);
	if (sameFamilyAccount) {
		return { account: sameFamilyAccount, family: desiredFamily, downgradeToSonnet: false };
	}

	if (desiredFamily === "opus") {
		const sonnetAccount = order.find((account) => isAvailable(state, account, "sonnet", now));
		if (sonnetAccount) {
			return { account: sonnetAccount, family: "sonnet", downgradeToSonnet: true };
		}
	}

	return null;
}

const PREFERRED_SONNET_IDS = [
	"claude-sonnet-5-5",
	"claude-sonnet-5",
	"claude-sonnet-4-6",
	"claude-sonnet-4-5",
] as const;

function sonnetVersionTuple(id: string): [number, number, number] {
	const match = id.match(/^claude-sonnet-(\d+)(?:-(\d{1,3}))?/);
	if (!match) return [0, 0, 0];
	const nonDatedPriority = /-20\d{6}$/.test(id) ? 0 : 1;
	return [Number(match[1]), Number(match[2] ?? 0), nonDatedPriority];
}

export function findSonnetModel<T extends { provider: string; id: string }>(
	provider: string,
	find: (provider: string, modelId: string) => T | undefined,
	getAll?: () => readonly T[],
): T | undefined {
	for (const candidateId of PREFERRED_SONNET_IDS) {
		const found = find(provider, candidateId);
		if (found) return found;
	}
	if (!getAll) return undefined;

	const candidates = getAll().filter(
		(model) => model.provider === provider && model.id.startsWith("claude-sonnet-"),
	);
	candidates.sort((left, right) => {
		const leftVersion = sonnetVersionTuple(left.id);
		const rightVersion = sonnetVersionTuple(right.id);
		for (let index = 0; index < 3; index++) {
			if (leftVersion[index] !== rightVersion[index]) return rightVersion[index] - leftVersion[index];
		}
		return right.id.localeCompare(left.id);
	});
	return candidates[0];
}

function available(s: State, name: string): boolean {
	return (s.limitedUntil[name] ?? 0) <= Date.now();
}

export default function (pi: ExtensionAPI) {
	if (!existsSync(SWITCH)) return;
	let pendingRetry = false;
	let retriesThisPrompt = 0;

	// Before each new prompt, go back to the most preferred account that has usage left.
	pi.on("before_agent_start", async () => {
		if (pendingRetry) return;
		const s = loadState();
		const best = ORDER.find((n) => available(s, n));
		if (best && best !== activeAccount()) switchTo(best);
	});

	pi.on("agent_end", async (event, ctx) => {
		const last = [...event.messages].reverse().find((m: any) => m.role === "assistant") as any;
		if (!last || last.stopReason !== "error" || !LIMIT_RE.test(last.errorMessage ?? "")) {
			retriesThisPrompt = 0;
			return;
		}
		const s = loadState();
		const current = activeAccount() ?? ORDER[0];
		s.limitedUntil[current] = parseReset(last.errorMessage);
		saveState(s);
		const next = ORDER.find((n) => n !== current && available(s, n));
		if (!next || retriesThisPrompt >= ORDER.length - 1) {
			ctx.ui.notify("All Claude accounts are at their usage limit.", "error");
			return;
		}
		switchTo(next);
		retriesThisPrompt++;
		pendingRetry = true;
		ctx.ui.notify(`Claude account '${current}' hit its limit; switched to '${next}'.`, "warning");
	});

	pi.on("agent_settled", async (event) => {
		if (!pendingRetry) return;
		pendingRetry = false;
		if (event.aborted) return;
		pi.sendUserMessage("Continue exactly where you left off.");
	});
}
