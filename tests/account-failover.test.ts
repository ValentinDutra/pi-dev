import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import accountFailover, {
	findSonnetModel,
	isAvailable,
	modelFamily,
	parseLimitScope,
	parseReset,
	selectBestTarget,
} from "../pi/extensions/account-failover.ts";

describe("modelFamily", () => {
	it("maps claude model ids to opus, sonnet, haiku, or other", () => {
		const cases = [
			["claude-opus-5-5", "opus"],
			["claude-fable-5-2", "opus"],
			["claude-mythos-5-1", "opus"],
			["claude-sonnet-5-5", "sonnet"],
			["claude-haiku-5-5", "haiku"],
			["gpt-5", "other"],
			[undefined, "other"],
		] as const;

		for (const [modelId, expected] of cases) {
			assert.equal(modelFamily(modelId), expected, `modelFamily(${String(modelId)})`);
		}
	});
});

describe("parseLimitScope", () => {
	it("classifies account-wide limit types and generic messages as all", () => {
		const messages = [
			"Claude quota exceeded — rate limit (five_hour) — resets 5:50:00 PM: You've hit your limit · resets 5:50pm",
			"Claude quota exceeded — rate limit (seven_day) — resets 5:00:00 AM: You've hit your limit · resets Dec 4, 5am",
			"Claude quota exceeded — rate limit (seven_day_overage_included) — resets 5:00:00 PM: You've hit your limit",
			"Claude quota exceeded — rate limit (overage) — resets 5:00:00 PM: You're out of extra usage",
			"You've hit your limit · resets 5pm",
		];

		for (const message of messages) {
			assert.equal(parseLimitScope(message, "claude-opus-5-5"), "all", message);
		}
	});

	it("classifies model-specific limit types and model mentions to their family", () => {
		const cases = [
			["Claude quota exceeded — rate limit (seven_day_opus) — resets 5:00:00 AM: You've hit your limit", "opus"],
			["Claude quota exceeded — rate limit (seven_day_fable) — resets 5:00:00 AM: You've hit your limit", "opus"],
			["Claude quota exceeded — rate limit (seven_day_sonnet) — resets 5:00:00 AM: You've hit your limit", "sonnet"],
			["Claude quota exceeded — rate limit (seven_day_haiku) — resets 5:00:00 AM: You've hit your limit", "haiku"],
			["You've hit your Opus limit · resets Dec 4, 5am", "opus"],
			["You've reached your Fable usage limit · resets Dec 4, 5am", "opus"],
			["You've hit your Sonnet limit · resets 5pm", "sonnet"],
			["You've hit your Haiku limit · resets 5pm", "haiku"],
		] as const;

		for (const [message, expected] of cases) {
			assert.equal(parseLimitScope(message), expected, message);
		}
	});

	it("falls back to currentModelId family only for unrecognized seven_day_* or model-limit types", () => {
		assert.equal(
			parseLimitScope("Claude quota exceeded — rate limit (seven_day_preview) — resets 5:00:00 AM: limit reached", "claude-opus-5-5"),
			"opus",
		);
		assert.equal(
			parseLimitScope("Claude quota exceeded — rate limit (seven_day_preview) — resets 5:00:00 AM: limit reached", "gpt-5"),
			"all",
		);
	});
});

describe("parseReset", () => {
	it("parses time-of-day resets with 60s buffer and next-day rollover", () => {
		const nowAfternoon = new Date(2026, 11, 2, 14, 0, 0).getTime();
		assert.equal(
			parseReset("Claude quota exceeded — rate limit (five_hour) — resets 5:50:00 PM: You've hit your limit", nowAfternoon),
			new Date(2026, 11, 2, 17, 50, 0).getTime() + 60_000,
		);

		const nowEvening = new Date(2026, 11, 2, 18, 0, 0).getTime();
		assert.equal(
			parseReset("You've hit your limit · resets 5pm", nowEvening),
			new Date(2026, 11, 3, 17, 0, 0).getTime() + 60_000,
		);
	});

	it("parses explicit month-day resets and prefers them over time-only prefix", () => {
		const now = new Date(2026, 11, 2, 14, 0, 0).getTime();
		assert.equal(
			parseReset(
				"Claude quota exceeded — rate limit (seven_day_fable) — resets 5:00:00 AM: You've hit your limit · resets Dec 4, 5am",
				now,
			),
			new Date(2026, 11, 4, 5, 0, 0).getTime() + 60_000,
		);

		const dec30 = new Date(2026, 11, 30, 14, 0, 0).getTime();
		assert.equal(
			parseReset("You've hit your Opus limit · resets Jan 2, 5:30pm", dec30),
			new Date(2027, 0, 2, 17, 30, 0).getTime() + 60_000,
		);
	});

	it("falls back to 30m cooldown when no reset time is found or explicit date is already past", () => {
		const now = new Date(2026, 11, 2, 14, 0, 0).getTime();
		assert.equal(parseReset("Claude quota exceeded — rate limit", now), now + 30 * 60_000);
		assert.equal(parseReset("You've hit your limit · resets Dec 2, 5am", now), now + 30 * 60_000);
	});
});

describe("isAvailable", () => {
	it("treats account-wide limits as blocking all families until expiry", () => {
		const now = 1_000_000;
		const state = { limitedUntil: { team: now + 5000 } };
		assert.equal(isAvailable(state, "team", "opus", now), false);
		assert.equal(isAvailable(state, "team", "sonnet", now), false);
		assert.equal(isAvailable(state, "team", "other", now), false);
		assert.equal(isAvailable(state, "team", "opus", now + 5000), true);
	});

	it("treats family-specific limits as blocking only that family", () => {
		const now = 1_000_000;
		const state = { limitedUntil: { "team:opus": now + 5000 } };
		assert.equal(isAvailable(state, "team", "opus", now), false);
		assert.equal(isAvailable(state, "team", "sonnet", now), true);
		assert.equal(isAvailable(state, "team", "haiku", now), true);
	});
});

describe("selectBestTarget", () => {
	const order = ["team", "personal"] as const;

	it("prefers same-family failover on another account before downgrading to sonnet", () => {
		const now = 1_000_000;
		const state = { limitedUntil: { "team:opus": now + 5000 } };
		assert.deepEqual(selectBestTarget(state, order, "opus", now, "team"), {
			account: "personal",
			family: "opus",
			downgradeToSonnet: false,
		});
	});

	it("falls back to sonnet on first account with general quota when no account has opus", () => {
		const now = 1_000_000;
		const bothOpusLimited = {
			limitedUntil: { "team:opus": now + 5000, "personal:opus": now + 5000 },
		};
		assert.deepEqual(selectBestTarget(bothOpusLimited, order, "opus", now, "team"), {
			account: "team",
			family: "sonnet",
			downgradeToSonnet: true,
		});

		const teamAllPersonalOpus = {
			limitedUntil: { team: now + 5000, "personal:opus": now + 5000 },
		};
		assert.deepEqual(selectBestTarget(teamAllPersonalOpus, order, "opus", now, "personal"), {
			account: "personal",
			family: "sonnet",
			downgradeToSonnet: true,
		});
	});

	it("returns null instead of downgrading below sonnet when desired family is exhausted", () => {
		const now = 1_000_000;
		const sonnetExhausted = {
			limitedUntil: { "team:sonnet": now + 5000, personal: now + 5000 },
		};
		assert.equal(selectBestTarget(sonnetExhausted, order, "sonnet", now, "team"), null);

		const allExhausted = {
			limitedUntil: { team: now + 5000, personal: now + 5000 },
		};
		assert.equal(selectBestTarget(allExhausted, order, "opus", now), null);
	});

	it("selects first recovered account for opus restore once opus limit expires", () => {
		const now = 1_000_000;
		const state = { limitedUntil: { "team:opus": now - 1, "personal:opus": now + 5000 } };
		assert.deepEqual(selectBestTarget(state, order, "opus", now), {
			account: "team",
			family: "opus",
			downgradeToSonnet: false,
		});
	});
});

describe("findSonnetModel", () => {
	it("prefers newest known sonnet model id on the same provider", () => {
		const models = [
			{ provider: "claude-bridge", id: "claude-sonnet-4-5" },
			{ provider: "claude-bridge", id: "claude-sonnet-5-5" },
			{ provider: "anthropic", id: "claude-sonnet-5-5" },
		];
		const found = findSonnetModel(
			"claude-bridge",
			(provider, id) => models.find((model) => model.provider === provider && model.id === id),
		);
		assert.deepEqual(found, { provider: "claude-bridge", id: "claude-sonnet-5-5" });
	});

	it("falls back to getAll on the same provider when preferred ids are absent", () => {
		const models = [
			{ provider: "anthropic", id: "claude-sonnet-6" },
			{ provider: "claude-bridge", id: "claude-sonnet-3-7" },
			{ provider: "claude-bridge", id: "claude-sonnet-4-20250514" },
			{ provider: "claude-bridge", id: "claude-sonnet-4-8" },
			{ provider: "claude-bridge", id: "claude-opus-5-5" },
		];
		const found = findSonnetModel(
			"claude-bridge",
			() => undefined,
			() => models,
		);
		assert.deepEqual(found, { provider: "claude-bridge", id: "claude-sonnet-4-8" });
		assert.equal(findSonnetModel("openai", () => undefined, () => models), undefined);
	});
});

type FakeModel = { provider: string; id: string };

function errorEvent(errorMessage: string) {
	return {
		messages: [{ role: "assistant", stopReason: "error", errorMessage }],
	};
}

function createHarness(
	initialAccount = "team",
	order?: readonly string[],
) {
	const dir = mkdtempSync(join(tmpdir(), "account-failover-test-"));
	const authPath = join(dir, "auth.json");
	const statePath = join(dir, "account-failover.json");
	const models: FakeModel[] = [
		{ provider: "claude-bridge", id: "claude-opus-5-5" },
		{ provider: "claude-bridge", id: "claude-sonnet-5-5" },
		{ provider: "anthropic", id: "claude-sonnet-4-5" },
	];

	const writeAccount = (account: string) => {
		writeFileSync(authPath, JSON.stringify({ "claude-bridge": { account } }));
	};
	writeAccount(initialAccount);

	const initialTime = new Date(2026, 11, 2, 14, 0, 0).getTime();
	let currentTime = initialTime;
	const switches: string[] = [];
	const modelChanges: string[] = [];
	const notifications: Array<{ message: string; type?: string }> = [];
	const sentMessages: string[] = [];
	const handlers: Record<string, Array<(event: any, context: any) => Promise<void> | void>> = {};

	const context = {
		model: models[0] as FakeModel | undefined,
		modelRegistry: {
			find: (provider: string, id: string) =>
				models.find((model) => model.provider === provider && model.id === id),
			getAll: () => models,
		},
		ui: {
			notify: (message: string, type?: string) => {
				notifications.push({ message, type });
			},
		},
	};

	const fakePi: any = {
		on: (event: string, handler: (event: any, context: any) => Promise<void> | void) => {
			(handlers[event] ??= []).push(handler);
			return () => {};
		},
		setModel: async (model: FakeModel) => {
			context.model = model;
			modelChanges.push(model.id);
			return true;
		},
		sendUserMessage: (content: string) => {
			sentMessages.push(content);
		},
	};

	accountFailover(fakePi, {
		order,
		authPath,
		statePath,
		hasSwitcher: () => true,
		switchAccount: (account: string) => {
			switches.push(account);
			writeAccount(account);
		},
		now: () => currentTime,
	});

	const emit = async (eventName: string, event: any = {}) => {
		for (const handler of handlers[eventName] ?? []) {
			await handler(event, context);
		}
	};

	return {
		now: initialTime,
		context,
		emit,
		notifications,
		modelChanges,
		sentMessages,
		switches,
		setNow: (value: number) => {
			currentTime = value;
		},
		readState: () => JSON.parse(readFileSync(statePath, "utf8")),
		writeState: (state: { limitedUntil: Record<string, number> }) => {
			writeFileSync(statePath, JSON.stringify(state));
		},
		cleanup: () => rmSync(dir, { recursive: true, force: true }),
	};
}

describe("account-failover hooks", () => {
	it("records family-specific limits under <account>:<family> and switches to another account for opus", async () => {
		const harness = createHarness("team");
		try {
			await harness.emit(
				"agent_end",
				errorEvent("Claude quota exceeded — rate limit (seven_day_fable) — resets 5:00:00 AM: You've hit your limit · resets Dec 4, 5am"),
			);
			await harness.emit("agent_settled", { aborted: false });

			const state = harness.readState();
			assert.equal(typeof state.limitedUntil["team:opus"], "number");
			assert.equal(state.limitedUntil.team, undefined);
			assert.deepEqual(harness.switches, ["personal"]);
			assert.deepEqual(harness.modelChanges, []);
			assert.deepEqual(harness.sentMessages, ["Continue exactly where you left off."]);
		} finally {
			harness.cleanup();
		}
	});

	it("falls back to sonnet via setModel and retries when both accounts hit opus limits", async () => {
		const harness = createHarness("team");
		try {
			await harness.emit(
				"agent_end",
				errorEvent("Claude quota exceeded — rate limit (seven_day_opus) — resets 5:00:00 AM: You've hit your limit · resets Dec 4, 5am"),
			);
			await harness.emit("agent_settled", { aborted: false });
			await harness.emit("before_agent_start");

			await harness.emit(
				"agent_end",
				errorEvent("Claude quota exceeded — rate limit (seven_day_fable) — resets 5:00:00 AM: You've hit your limit · resets Dec 4, 5am"),
			);
			await harness.emit("agent_settled", { aborted: false });

			assert.deepEqual(harness.switches, ["personal", "team"]);
			assert.deepEqual(harness.modelChanges, ["claude-sonnet-5-5"]);
			assert.equal(harness.sentMessages.length, 2);
		} finally {
			harness.cleanup();
		}
	});

	it("keeps sonnet while opus is still limited and restores preferredModel in before_agent_start once an account recovers", async () => {
		const harness = createHarness("team");
		try {
			harness.writeState({ limitedUntil: { "personal:opus": harness.now + 3_600_000 } });

			await harness.emit(
				"agent_end",
				errorEvent("Claude quota exceeded — rate limit (seven_day_opus) — resets 5:00:00 AM: You've hit your limit · resets Dec 4, 5am"),
			);
			await harness.emit("agent_settled", { aborted: false });
			assert.equal(harness.context.model?.id, "claude-sonnet-5-5");

			// Still limited on both accounts -> stay on Sonnet
			await harness.emit("before_agent_start");
			assert.equal(harness.context.model?.id, "claude-sonnet-5-5");

			// Personal Opus limit expires while team Opus is still limited -> switch to personal & restore Opus
			harness.setNow(harness.now + 3_600_000);
			await harness.emit("before_agent_start");
			assert.deepEqual(harness.switches, ["personal"]);
			assert.deepEqual(harness.modelChanges, ["claude-sonnet-5-5", "claude-opus-5-5"]);

			// Cleared preferredModel does not re-trigger setModel on next prompt
			await harness.emit("before_agent_start");
			assert.equal(harness.modelChanges.length, 2);
		} finally {
			harness.cleanup();
		}
	});

	it("proactively falls back to sonnet in before_agent_start when no account can serve opus, and restores later", async () => {
		const harness = createHarness("personal");
		try {
			harness.writeState({
				limitedUntil: { "team:opus": harness.now + 3_600_000, "personal:opus": harness.now + 7_200_000 },
			});

			await harness.emit("before_agent_start");
			assert.deepEqual(harness.switches, ["team"]);
			assert.equal(harness.context.model?.id, "claude-sonnet-5-5");

			harness.setNow(harness.now + 3_600_000);
			await harness.emit("before_agent_start");
			assert.equal(harness.context.model?.id, "claude-opus-5-5");
		} finally {
			harness.cleanup();
		}
	});

	it("records account-wide limits under <account> and notifies error when all accounts are exhausted", async () => {
		const harness = createHarness("team");
		try {
			const fiveHourError = errorEvent("Claude quota exceeded — rate limit (five_hour) — resets 5:00:00 PM: You've hit your limit · resets 5pm");

			await harness.emit("agent_end", fiveHourError);
			await harness.emit("agent_settled", { aborted: false });
			assert.equal(typeof harness.readState().limitedUntil.team, "number");
			assert.equal(harness.readState().limitedUntil["team:opus"], undefined);
			assert.equal(harness.sentMessages.length, 1);

			await harness.emit("agent_end", fiveHourError);
			await harness.emit("agent_settled", { aborted: false });
			assert.equal(harness.notifications.at(-1)?.type, "error");
			assert.equal(harness.sentMessages.length, 1);
		} finally {
			harness.cleanup();
		}
	});

	it("resets retry budget after prompt settles so a later prompt can fail over again", async () => {
		const harness = createHarness("team", ["team"]);
		try {
			const opusError = errorEvent("Claude quota exceeded — rate limit (seven_day_opus) — resets 5:00:00 PM: hit limit");
			const fiveHourError = errorEvent("Claude quota exceeded — rate limit (five_hour) — resets 5:00:00 PM: hit limit");

			await harness.emit("agent_end", opusError);
			await harness.emit("agent_settled", { aborted: false });
			assert.equal(harness.sentMessages.length, 1);

			await harness.emit("agent_end", fiveHourError);
			await harness.emit("agent_settled", { aborted: false });
			assert.equal(harness.sentMessages.length, 1);

			// After both limits expire, the next prompt can fall back again.
			harness.setNow(harness.now + 4 * 3_600_000);
			await harness.emit("before_agent_start");
			await harness.emit("agent_end", opusError);
			await harness.emit("agent_settled", { aborted: false });
			assert.equal(harness.sentMessages.length, 2);
		} finally {
			harness.cleanup();
		}
	});

	it("ignores non-claude-bridge models in before_agent_start and agent_end", async () => {
		const harness = createHarness("personal");
		try {
			harness.context.model = { provider: "anthropic", id: "claude-opus-4-5" };
			harness.writeState({
				limitedUntil: { "team:opus": harness.now + 3_600_000, "personal:opus": harness.now + 3_600_000 },
			});

			await harness.emit("before_agent_start");
			await harness.emit("agent_end", {
				messages: [
					{
						role: "assistant",
						provider: "anthropic",
						model: "claude-opus-4-5",
						stopReason: "error",
						errorMessage: "Claude quota exceeded — rate limit (five_hour) — resets 5:00:00 PM: hit limit",
					},
				],
			});
			await harness.emit("agent_settled", { aborted: false });

			assert.equal(harness.readState().limitedUntil.personal, undefined);
			assert.deepEqual(harness.switches, []);
			assert.deepEqual(harness.modelChanges, []);
			assert.deepEqual(harness.sentMessages, []);
		} finally {
			harness.cleanup();
		}
	});

	it("clears preferredModel when the user manually switches away from the fallback model", async () => {
		const harness = createHarness("team");
		try {
			harness.writeState({
				limitedUntil: { "team:opus": harness.now + 3_600_000, "personal:opus": harness.now + 3_600_000 },
			});

			await harness.emit("before_agent_start");
			assert.equal(harness.context.model?.id, "claude-sonnet-5-5");

			// User manually switches to another model.
			harness.context.model = { provider: "claude-bridge", id: "claude-haiku-5-5" };
			harness.setNow(harness.now + 3_600_000);
			await harness.emit("before_agent_start");

			assert.equal(harness.context.model?.id, "claude-haiku-5-5");
			assert.deepEqual(harness.modelChanges, ["claude-sonnet-5-5"]);
		} finally {
			harness.cleanup();
		}
	});
});
