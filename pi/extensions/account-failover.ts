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

type State = { limitedUntil: Record<string, number> };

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

// "resets 4:00:00 PM" / "resets 4pm" -> next occurrence of that local time.
function parseReset(msg: string): number {
	const m = msg.match(/resets\s+(\d{1,2})(?::(\d{2}))?(?::\d{2})?\s*([ap]\.?m\.?)?/i);
	if (!m) return Date.now() + FALLBACK_COOLDOWN_MS;
	let h = Number(m[1]);
	const min = Number(m[2] ?? 0);
	const ampm = m[3]?.toLowerCase();
	if (ampm?.startsWith("p") && h < 12) h += 12;
	if (ampm?.startsWith("a") && h === 12) h = 0;
	const d = new Date();
	d.setHours(h, min, 0, 0);
	if (d.getTime() <= Date.now()) d.setDate(d.getDate() + 1);
	return d.getTime() + 60_000;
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
